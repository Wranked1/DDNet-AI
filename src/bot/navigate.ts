import type { Collision } from "../core/collision.ts";
import type { PlayerInput, TeeState } from "../core/types.ts";
import { emptyInput } from "../core/types.ts";
import type { Vec2 } from "../core/vmath.ts";
import { vdistance } from "../core/vmath.ts";
import type { HazardField } from "../plan/planner.ts";
import { travelField } from "../plan/planner.ts";
import { findRoute, RouteRunner } from "../plan/route.ts";
import type { RouteResult } from "../plan/route.ts";
import { TUNING } from "../core/tuning.ts";
import type { Crossing, TileBox, WalkLeg } from "./crossing.ts";
import { inAnyBox, SwingCrosser } from "./crossing.ts";
import { DEFAULT_SEGMENT, PathWalker, grounded, prepareSearch } from "../plan/pathfind.ts";
import type { PathGoal, PathSearchOpts, SegmentOpts } from "../plan/pathfind.ts";
import type { SegmentLibrary } from "../plan/segmentLibrary.ts";
import { autoSpotUse, autoWalkKnown, autoWalkUse, libraryFor, shippedLibraryHas } from "../plan/segmentLibrary.ts";
import { gridHash, shippedChoice, walkerChosen, walkerVeto } from "../plan/routeChoice.ts";
import type { ChoiceTable } from "../plan/routeChoice.ts";

const TILE_PX = 32;

const UNREACHABLE = 0x3fffffff;

const LOOKAHEAD_TILES = 4;

const CENTRE_PX = 8;

export const GROUND_JUMP_RISE_PX = 182;
export const DOUBLE_JUMP_RISE_PX = 330;

const RISING_VEL = -0.1;

const STALL_TICKS = 150;

const PROBE_TICKS = 100;

const TELEPORT_JUMP_PX = 96;

const MAX_HONEST_PX_PER_TICK = 12;

const MAX_TELE_GOALS = 8;

const MAX_ROUTE_REPLANS = 3;

const MAX_ROUTE_DROPS = 3;

const MAX_ALTERNATIVE_ROUTES = 4;

const MOVED_NOTE_TICKS = 1500;
const MOVED_DROP_AFTER = 5;
const MAX_CROSS_TRIES = 4;

const MAX_LEG_FAILS = 8;

const STARVED_WAIT_MAX_TICKS = 250;

const CAPPED_BACKOFF_TICKS = 50;
const CAPPED_BACKOFF_DOUBLINGS = 2;

const WALK_ON_ARRIVAL = process.env.WALK_ON !== "0";

export type PathfindMode = "on" | "table" | "off" | "all";

const walkerGaveUpOn = new Set<string>();
const REMEMBER_GAVE_UP = process.env.PATHFIND_REMEMBER !== "0";
export function pathfindModeOf(v: string | undefined): PathfindMode | undefined {
  const w = (v ?? "").trim().toLowerCase();
  if (["1", "on", "true", "yes", "always"].includes(w)) return "on";
  if (w === "table") return "table";
  if (w === "all" || w === "everywhere") return "all";
  if (["0", "off", "false", "no"].includes(w)) return "off";
  return undefined;
}
const PATHFIND_ENV = pathfindModeOf(process.env.PATHFIND);
export const PATHFIND_DEFAULT: PathfindMode = PATHFIND_ENV ?? "on";

export function crowdedOn(c: Crossing, others: readonly TeeState[]): boolean {
  for (const t of others) {
    if (!t.alive) continue;
    const tx = tileOf(t.pos.x);
    const ty = tileOf(t.pos.y);
    if (inAnyBox(c.from, tx, ty) || inAnyBox(c.landing, tx, ty) || inAnyBox(c.exit, tx, ty)) return true;
  }
  return false;
}

function walkerGoal(spot: { tx: number; ty: number }): PathGoal {
  return { zone: [{ x0: spot.tx - 1, y0: spot.ty - 1, x1: spot.tx + 1, y1: spot.ty + 1 }], spots: [{ tx: spot.tx, ty: spot.ty }], stop: false };
}

const boxKey = (b: TileBox): string => `${b.x0},${b.y0},${b.x1},${b.y1}`;
const ROUTE_MEMO = new WeakMap<Collision, { revision: number; routes: Map<string, RouteResult> }>();

const MAX_WALK_ASKS = 8;

function walkCrossing(from: { tx: number; ty: number }): Crossing {
  const box = { x0: from.tx - 2, y0: from.ty - 2, x1: from.tx + 2, y1: from.ty + 2 };
  return { label: "the walk", from: [box], chamber: box, start: from, anchors: [], landing: [], exit: [], exitTile: from, toward: 1 };
}

const PREPARE_MAX = 6;

export function prepareWalks(mapName: string, col: Collision, spots: readonly { tx: number; ty: number }[], crossings: readonly Crossing[] = []): number {
  let n = 0;
  for (const c of crossings) {
    for (const leg of c.legs ?? []) {
      if (leg.to === undefined) continue;
      libraryFor(mapName, col, leg.to.spot);
      prepareSearch(col, legGoal(leg, leg.to.spot, leg.to.spot));
      n++;
    }
  }
  const seen = new Set<string>();
  for (const s of spots) {
    if (n >= PREPARE_MAX) break;
    const k = `${s.tx},${s.ty}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (!(walkerVeto(mapName, col) === null && shippedLibraryHas(mapName, col, s)) && !autoSpotUse(mapName, col, s)) continue;
    libraryFor(mapName, col, s);
    prepareSearch(col, walkerGoal(s));
    n++;
  }
  return n;
}

function processCpuMs(): number {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
}

function legGoal(leg: WalkLeg, aim: { tx: number; ty: number }, goal: { tx: number; ty: number }): PathGoal {
  const to = leg.to;
  if (to === undefined) return { ...walkerGoal(goal), stop: true };
  return { zone: to.zone, spots: [aim], stop: false, ...(to.tele === true ? { tele: true } : {}), ...(to.minSpeed !== undefined ? { minSpeed: to.minSpeed } : {}) };
}

const PLANNED_FREEZE_STEPS = 16;

const CLIMB_MIN_RISE_TILES = 3;
const CLIMB_ARC_RAYS = 13;
const CLIMB_RAY_STEP_PX = 12;
const CLIMB_GIVE_UP_TICKS = 120;
const CLIMB_ARRIVE_PX = 40;

const CLIMB_BRAKE_TICKS = 6;

export const WALK_BRAKE_TICKS = 3;

export const LAG_MARGIN_TICKS = 2;
const HOOK_LENGTH = TUNING.hookLength;

export function hazardWithinPx(collision: Collision, x0: number, y0: number, direction: number, px: number): boolean {
  const offsets: number[] = [];
  for (let a = Math.min(24, px); a < px; a += TILE_PX) offsets.push(a);
  offsets.push(px);
  for (const ahead of offsets) {
    const x = x0 + direction * ahead;
    if (collision.isSolid(x, y0)) return false;
    for (let dy = 0; dy <= 4; dy++) {
      const y = y0 + dy * TILE_PX;
      if (collision.isAnyFreeze(x, y) || collision.isDeath(x, y)) return true;
      if (collision.isSolid(x, y)) break;
    }
  }
  return false;
}

export type NavGoal = {
  tx: number;
  ty: number;

  label: string;

  tele: { type: number; number: number } | null;
};

export type NavPhase = "walking" | "probing" | "arrived" | "blocked";

function tileOf(px: number): number {
  return Math.trunc(px / TILE_PX);
}

function centreOf(tile: number): number {
  return tile * TILE_PX + TILE_PX / 2;
}

function distAt(field: HazardField, tx: number, ty: number): number {
  if (tx < 0 || ty < 0 || tx >= field.width || ty >= field.height) return UNREACHABLE;
  return field.dist[ty * field.width + tx];
}

function fieldTo(collision: Collision, tx: number, ty: number): HazardField {
  const live = travelField(collision, centreOf(tx), centreOf(ty));
  return { width: live.width, height: live.height, dist: new Int32Array(live.dist) };
}

const NEIGHBOURS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export function traceRoute(field: HazardField, tx: number, ty: number, maxSteps: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  let cx = tx;
  let cy = ty;
  let d = distAt(field, cx, cy);
  if (d >= UNREACHABLE) return out;
  let lastDx = 0;
  let lastDy = 0;
  for (let step = 0; step < maxSteps && d > 0; step++) {
    let bestX = -1;
    let bestY = -1;
    let bestScore = -1;
    for (const [dx, dy] of NEIGHBOURS) {
      const nd = distAt(field, cx + dx, cy + dy);
      if (nd >= d) continue;
      const score = (dx === lastDx && dy === lastDy ? 4 : 0) + (dy === 0 ? 2 : 0) + (dy > 0 ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestX = cx + dx;
        bestY = cy + dy;
      }
    }
    if (bestScore < 0) break;
    lastDx = bestX - cx;
    lastDy = bestY - cy;
    cx = bestX;
    cy = bestY;
    d = distAt(field, cx, cy);
    out.push({ x: cx, y: cy });
  }
  return out;
}

export function teleGoals(collision: Collision, fromX: number, fromY: number, limit = MAX_TELE_GOALS): NavGoal[] {
  if (!collision.hasTele()) return [];
  const types = collision.teleType;
  const numbers = collision.teleNumber;
  if (types === undefined) return [];

  const field = travelField(collision, fromX, fromY);
  const best = new Map<string, { goal: NavGoal; dist: number }>();
  for (let i = 0; i < types.length; i++) {
    const type = types[i];
    if (type === 0) continue;
    const tx = i % collision.width;
    const ty = (i - tx) / collision.width;
    const d = distAt(field, tx, ty);
    if (d >= UNREACHABLE) continue;
    const num = numbers === undefined ? 0 : numbers[i];
    const key = `${type}/${num}`;
    const prev = best.get(key);
    if (prev !== undefined && prev.dist <= d) continue;
    best.set(key, {
      dist: d,
      goal: { tx, ty, label: `teleporter ${type}#${num} at (${tx},${ty})`, tele: { type, number: num } },
    });
  }
  return [...best.values()]
    .sort((a, b) => a.dist - b.dist)
    .slice(0, limit)
    .map((e) => e.goal);
}

export function tileGoal(collision: Collision, tx: number, ty: number): NavGoal {
  const t = collision.teleAt(centreOf(tx), centreOf(ty));
  return {
    tx,
    ty,
    label: `(${tx},${ty})`,
    tele: t.type === 0 ? null : { type: t.type, number: t.number },
  };
}

export class Navigator {
  readonly goals: readonly NavGoal[];
  readonly collision: Collision;

  private readonly stallTicks: number;
  private readonly probeTicks: number;
  private index = 0;
  private field: HazardField | null = null;
  private phaseValue: NavPhase = "walking";
  private reason = "";
  private readonly notes: string[] = [];

  private windowBest = Infinity;
  private windowRef = Infinity;
  private windowStart = 0;
  private probeUntil = -1;
  private lastPos: Vec2 | null = null;
  private aim = 0;
  private climbAnchor: Vec2 | null = null;
  private climbStart = -1;
  private climbBestY = Infinity;
  private startTick = -1;

  private walkStart: { tx: number; ty: number } | null = null;
  private lastTick = 0;
  private steps = 0;

  private runner: RouteRunner | null = null;
  private replans = 0;

  private drops = 0;
  private dropGiveUp: string | null = null;

  private avoid = new Set<number>();
  private alternatives = 0;
  private walkRouted = false;

  private killWanted = false;

  private othersNow: readonly TeeState[] = [];

  private readonly crossings: readonly Crossing[];

  private readonly noRoute: readonly TileBox[];

  crossBudgetMs = 0;

  wallRoute = false;
  private toCrossing: Crossing | null = null;
  private crosser: SwingCrosser | null = null;

  private readonly pathfind: "off" | "table" | "always" | "all";

  private readonly walkAsks: { from: { tx: number; ty: number }; goal: { tx: number; ty: number } }[] = [];
  private readonly asked = new Set<string>();

  private readonly askWalks: boolean;

  private readonly walkOnly = new WeakSet<Crossing>();
  private readonly mapName: string | undefined;
  private readonly choice: ChoiceTable | null;

  private readonly walkerOpts: { segment?: Partial<SegmentOpts>; search?: Partial<PathSearchOpts>; clock?: () => number; library?: SegmentLibrary | null; trace?: (msg: string) => void; maxTicks?: number };
  private walker: PathWalker | null = null;

  private walkerFailed = false;

  private walkerOut = false;

  private walkerGaveUp = false;

  private legWalker: PathWalker | null = null;
  private legIndex = -1;
  private legFails = 0;

  private legRetries = new Map<number, number>();

  private legsDone = false;

  private legOut = false;
  private legCapsInRow = 0;
  private legBackoffUntil = -1;
  private starvedWaited = 0;
  private starvedLast = -1;
  private starvedSaid = false;

  starved = false;

  private movedTo = new Map<string, { n: number; said: number }>();
  private movedOut: string | null = null;
  private crossTries = 0;

  private crossingReach = new Map<Crossing, boolean>();
  private lag = 0;

  private readonly throughFreeze: boolean;

  private readonly killAllowed: () => boolean;

  private readonly memoRoutes: boolean;

  private readonly gate: (() => void) | undefined;

  constructor(
    collision: Collision,
    goals: readonly NavGoal[],
    opts?: { stallTicks?: number; probeTicks?: number; throughFreeze?: boolean; crossings?: readonly Crossing[]; pathfind?: boolean | "table" | "all"; mapName?: string; choice?: ChoiceTable | null; allowKill?: () => boolean; memoRoutes?: boolean; askWalks?: boolean; gate?: () => void; walker?: { segment?: Partial<SegmentOpts>; search?: Partial<PathSearchOpts>; clock?: () => number; library?: SegmentLibrary | null; trace?: (msg: string) => void; maxTicks?: number } },
  ) {
    this.collision = collision;
    this.goals = goals;
    const pf = opts?.pathfind ?? (PATHFIND_ENV === "on" ? true : PATHFIND_ENV === "table" ? "table" : PATHFIND_ENV === "all" ? "all" : false);
    this.pathfind = pf === "table" ? "table" : pf === "all" ? "all" : pf ? "always" : "off";
    this.mapName = opts?.mapName;
    this.walkerOpts = opts?.walker ?? {};
    this.choice = this.pathfind !== "table" ? null : opts?.choice === undefined ? shippedChoice() : opts.choice;
    this.throughFreeze = opts?.throughFreeze !== false;
    this.killAllowed = opts?.allowKill ?? (() => true);
    this.memoRoutes = opts?.memoRoutes === true;
    this.askWalks = opts?.askWalks !== false;
    this.gate = opts?.gate;

    this.crossings = this.throughFreeze ? (opts?.crossings ?? []) : [];

    this.noRoute = [...new Map(this.crossings.flatMap((c) => c.noRoute ?? []).map((b) => [boxKey(b), b] as const)).values()];
    this.stallTicks = opts?.stallTicks ?? STALL_TICKS;
    this.probeTicks = opts?.probeTicks ?? PROBE_TICKS;
    if (goals.length === 0) {
      this.phaseValue = "blocked";
      this.reason = "nowhere to go";
    }
  }

  get phase(): NavPhase {
    return this.phaseValue;
  }

  get done(): boolean {
    return this.phaseValue === "arrived" || this.phaseValue === "blocked";
  }

  get outcome(): string {
    return this.reason;
  }

  get goal(): NavGoal | null {
    return this.goals[this.index] ?? null;
  }

  takeNotes(): string[] {
    if (this.notes.length === 0) return [];
    return this.notes.splice(0, this.notes.length);
  }

  takeKill(): boolean {
    const k = this.killWanted;
    this.killWanted = false;
    return k;
  }

  vetoed(): void {
    this.runner?.vetoed();
  }

  progress(self: TeeState | null): string {
    const goal = this.goal;
    if (goal === null) return this.reason.length > 0 ? this.reason : "nowhere to go";
    const left = self === null || this.field === null ? -1 : distAt(this.field, tileOf(self.pos.x), tileOf(self.pos.y));
    const far = left < 0 ? "" : left >= UNREACHABLE ? ", no route from where it is standing" : `, ${left} tiles to go`;
    const which = this.goals.length > 1 ? ` (candidate ${this.index + 1} of ${this.goals.length})` : "";
    return `${this.phaseValue === "probing" ? "standing on" : "walking to"} ${goal.label}${far}${which}`;
  }

  brief(self: TeeState | null, name?: string): string {
    const goal = this.goal;
    if (goal === null) return "goto ✗";
    const left = self === null || this.field === null ? -1 : distAt(this.field, tileOf(self.pos.x), tileOf(self.pos.y));
    const far = left < 0 ? "" : left >= UNREACHABLE ? " ??" : ` ${left}t`;
    return `${this.phaseValue === "probing" ? "on" : "goto"} ${name ?? `(${goal.tx},${goal.ty})`}${far}`;
  }

  tilesLeft(self: TeeState | null): number {
    if (self === null || this.field === null) return -1;
    const left = distAt(this.field, tileOf(self.pos.x), tileOf(self.pos.y));
    return left >= UNREACHABLE ? -1 : left;
  }

  private movedNote(here: string, tick: number): boolean {
    const e = this.movedTo.get(here) ?? { n: 0, said: -Infinity };
    this.movedTo.set(here, e);
    e.n++;
    const say = tick < e.said || tick - e.said >= MOVED_NOTE_TICKS;
    if (say) e.said = tick;
    if (e.n >= MOVED_DROP_AFTER) this.movedOut = here;
    return say;
  }

  private note(text: string): void {
    this.notes.push(text);
  }

  private finish(phase: "arrived" | "blocked", reason: string): void {
    this.phaseValue = phase;
    this.reason = reason;
    this.note(reason);
  }

  private nextGoal(why: string, tick: number): void {
    this.note(why);
    this.index++;
    this.field = null;
    this.runner = null;
    this.replans = 0;
    this.drops = 0;
    this.dropGiveUp = null;
    this.avoid = new Set();
    this.alternatives = 0;
    this.walkRouted = false;
    this.toCrossing = null;
    this.crosser = null;
    this.walker = null;
    this.walkerFailed = false;
    this.walkerGaveUp = false;
    this.legWalker = null;
    this.legIndex = -1;
    this.legFails = 0;
    this.legRetries = new Map();
    this.legsDone = false;
    this.legOut = false;
    this.legCapsInRow = 0;
    this.legBackoffUntil = -1;
    this.starvedWaited = 0;
    this.starvedLast = -1;
    this.starvedSaid = false;
    this.crossTries = 0;
    this.crossingReach = new Map();
    this.windowBest = Infinity;
    this.windowRef = Infinity;
    this.windowStart = tick;
    this.probeUntil = -1;
    this.movedTo.clear();
    this.movedOut = null;
    if (this.index >= this.goals.length) {

      this.phaseValue = "blocked";
      this.reason = this.goals.length > 1 ? `${why}; nothing else to try` : why;
      if (this.goals.length > 1) this.note("no route to any of them");
    }
  }

  step(self: TeeState, tick: number, others?: readonly TeeState[], lag = 0): PlayerInput {
    this.lag = lag;
    this.othersNow = others ?? [];
    const sinceLast = this.startTick < 0 ? 1 : Math.max(1, tick - this.lastTick);

    const tickReset = this.startTick >= 0 && tick < this.lastTick;
    this.lastTick = tick;
    this.steps++;
    if (this.startTick < 0) {
      this.startTick = tick;
      this.windowStart = tick;
      this.walkStart = { tx: tileOf(self.pos.x), ty: tileOf(self.pos.y) };
    }

    if (tick < this.windowStart) this.windowStart = tick;

    if (tickReset && this.walker !== null) {
      this.walker = null;
      this.walkerFailed = true;
      this.field = null;
      this.note("server tick reset in the middle of the path walk; the swing from here");
    }

    if (tickReset && this.legWalker !== null) {
      this.legWalker = null;
      this.note("server tick reset in the middle of a leg; the leg again from here");
    }

    if (this.climbStart > tick) this.climbStart = tick;
    if (this.probeUntil > tick + this.probeTicks) this.probeUntil = tick + this.probeTicks;

    const was = this.lastPos;
    const moved = was !== null ? vdistance(was, self.pos) : 0;
    this.lastPos = { x: self.pos.x, y: self.pos.y };
    if (was !== null && moved >= Math.max(TELEPORT_JUMP_PX, sinceLast * MAX_HONEST_PX_PER_TICK) && !this.done) {
      const goal = this.goal;
      const here = `tile (${tileOf(self.pos.x)},${tileOf(self.pos.y)})`;
      const fromGoal = goal === null ? Infinity : vdistance(was, { x: centreOf(goal.tx), y: centreOf(goal.ty) });
      if (goal !== null && goal.tele !== null && fromGoal <= TILE_PX * 1.5) {
        this.finish("arrived", `teleported to ${here} -- type ${goal.tele.type} is an entrance`);
        return emptyInput();
      }
      this.windowBest = Infinity;
      this.windowRef = Infinity;
      this.windowStart = tick;
      if (this.runner?.awaitingKill === true) {

        this.runner.respawned();
        this.note(`respawned at ${here}`);
      } else if (this.legWalker !== null) {

        const legs = this.toCrossing?.legs ?? [];
        const leg = legs[this.legIndex];
        const ltx = tileOf(self.pos.x);
        const lty = tileOf(self.pos.y);
        if (leg?.to === undefined || !inAnyBox(leg.to.zone, ltx, lty)) {

          const along = (x: number, y: number): number => {
            let a = -1;
            for (let i = legs.length - 1; i >= 0 && a < 0; i--) if (inAnyBox(legs[i].from, x, y)) a = i;
            return leg?.to !== undefined && inAnyBox(leg.to.zone, x, y) ? Math.max(a, this.legIndex + 0.5) : a;
          };
          const now = along(ltx, lty);
          const onWay = now >= 0 && now >= along(tileOf(was.x), tileOf(was.y));
          this.legWalker = null;
          if (!onWay) {
            this.legFails++;
            this.legIndex = -1;
          }
          this.note(`moved to ${here} in the middle of ${leg?.label ?? "a leg"}; going on from here${onWay ? "" : ` (${this.legFails} failed)`}`);
        }
      } else if (this.crosser !== null || this.walker !== null) {

        this.crossTries++;
        this.crosser = null;
        if (this.walker !== null) this.walkerFailed = true;
        this.walker = null;
        this.field = null;
        this.note(`moved to ${here} in the middle of the swing; starting over from here`);
      } else if (this.runner?.current?.tele === true) {

        this.note(`teleported to ${here}`);
      } else if (this.runner !== null) {

        this.dropRoute(`moved to ${here} off it`);
        if (this.movedNote(here, tick)) this.note(`something moved us to ${here} (not the doorway we were walking to); planning again from here`);
      } else if (this.movedNote(here, tick)) {
        this.note(`something moved us to ${here} (not the doorway we were walking to); carrying on`);
      }
      if (this.movedOut !== null && this.goal !== null) {
        const out = this.movedOut;
        this.nextGoal(`something kept moving us to ${out} (${MOVED_DROP_AFTER} times): giving up on ${this.goal.label}`, tick);
        return emptyInput();
      }
    }
    if (this.done) return emptyInput();

    const goal = this.goal;
    if (goal === null) {
      this.finish("blocked", "nowhere to go");
      return emptyInput();
    }
    if (this.dropGiveUp !== null) {
      this.nextGoal(`route to ${goal.label} broke off: ${this.dropGiveUp}`, tick);
      return emptyInput();
    }
    if (this.crossTries >= MAX_CROSS_TRIES && this.crosser === null && this.walker === null && this.legWalker === null) {
      this.nextGoal(`no way through to ${goal.label}: ${this.crossTries} tries failed (the last ended by a death or a move)`, tick);
      return emptyInput();
    }

    if (this.toCrossing?.legs !== undefined && this.legWalker === null && this.legFails >= MAX_LEG_FAILS) {
      this.nextGoal(`no way to ${goal.label} by the path search: ${this.legFails} leg walks failed or died`, tick);
      return emptyInput();
    }

    const crossed = this.stepCrossing(self, tick, goal);
    if (crossed !== null) return crossed;

    if (this.field === null && self.frozen) return emptyInput();

    if (this.field === null && this.toCrossing === null && !this.legsDone) {
      const tx = tileOf(self.pos.x);
      const ty = tileOf(self.pos.y);
      const way = this.crossings.find((c) => c.legs !== undefined && inAnyBox(c.from, tx, ty) && inAnyBox(c.exit, goal.tx, goal.ty));
      if (way !== undefined && (Math.abs(tx - goal.tx) > 1 || Math.abs(ty - goal.ty) > 1)) {
        this.toCrossing = way;

        const first = this.stepCrossing(self, tick, goal);
        if (first !== null) return first;
      }
    }

    if (this.field === null) {
      this.field = fieldTo(this.collision, goal.tx, goal.ty);
      this.windowBest = Infinity;
      this.windowRef = Infinity;
      this.windowStart = tick;
      const here = distAt(this.field, tileOf(self.pos.x), tileOf(self.pos.y));

      if (here >= UNREACHABLE || this.walkRouted) {

        const route = this.routeOf(self.pos, { x: centreOf(goal.tx), y: centreOf(goal.ty) }, { nearTiles: 2, allowKill: this.killAllowed(), throughFreeze: this.throughFreeze, avoid: this.avoid });
        if (route !== null && this.walkInsteadOfRoute(self, goal, route)) return emptyInput();
        if (route !== null && route.steps.length > 0) {
          this.runner = new RouteRunner(route.steps, this.collision, { earlyFreeze: this.crossings.length > 0 });
          const hooks = route.steps.filter((s) => s.kind === "hook").length;
          this.note(`no walk to ${goal.label}; going by route: ${route.steps.length} steps${hooks > 0 ? `, ${hooks} on the rope` : ""}`);
        } else if (this.startCrossing(self, goal)) {
          return emptyInput();
        } else {

          this.nextGoal(`no route to ${goal.label}: it is walled off from here`, tick);
          return emptyInput();
        }
      } else {
        this.note(`heading for ${goal.label}, ${here} tiles away`);
      }
    }

    const runner = this.runner;
    if (runner !== null) {
      if (runner.state === "running") {
        const out = runner.step(self, tick, others);
        if (runner.takeKill()) this.killWanted = true;
        this.steps++;
        return out;
      }
      this.runner = null;
      if (runner.state === "arrived") {

        if (this.toCrossing !== null) {
          this.field = null;
          return emptyInput();
        }
        this.finish("arrived", `walked the route to ${goal.label}`);
        return emptyInput();
      }

      if (runner.state === "replan" && this.replans < MAX_ROUTE_REPLANS) {
        this.replans++;
        this.note(`route to ${goal.label}: ${runner.reason}; planning again from here`);
        this.field = null;
        return emptyInput();
      }

      const failed = runner.failedMove;
      if (failed !== undefined && this.alternatives < MAX_ALTERNATIVE_ROUTES) {
        this.alternatives++;
        this.avoid.add(failed);
        this.note(`route to ${goal.label}: ${runner.reason}; looking for another way (${this.alternatives}/${MAX_ALTERNATIVE_ROUTES})`);
        this.field = null;
        return emptyInput();
      }
      this.nextGoal(`route to ${goal.label} broke off: ${runner.reason}`, tick);
      return emptyInput();
    }

    const field = this.field;
    const tx = tileOf(self.pos.x);
    const ty = tileOf(self.pos.y);
    const here = distAt(field, tx, ty);

    if (tx === goal.tx && ty === goal.ty) {
      if (goal.tele === null) {
        this.finish("arrived", `arrived at ${goal.label}`);

        const dir = Math.sign(self.vel.x);
        const brakePx = 24 + Math.max(0, self.vel.x * dir) * (this.lag + WALK_BRAKE_TICKS);
        if (dir !== 0 && Math.abs(self.vel.x) > 0.5 && this.hazardWithin(self, dir, brakePx)) {
          const brake = emptyInput();
          brake.direction = -dir;
          return brake;
        }
        return emptyInput();
      }

      if (this.probeUntil < 0) {
        this.probeUntil = tick + this.probeTicks;
        this.phaseValue = "probing";
        this.note(`standing on ${goal.label} to see whether it moves us`);
      }
    }

    if (this.probeUntil >= 0 && tick >= this.probeUntil) {
      this.phaseValue = "walking";
      const dead = goal.label;
      if (this.index + 1 >= this.goals.length) {
        this.finish("arrived", `reached ${dead}; it did not move us, and there is no other doorway from here`);
        return emptyInput();
      }
      this.nextGoal(`${dead} did not move us; trying the next one`, tick);
      return emptyInput();
    }

    if (here < this.windowBest) this.windowBest = here;
    if (this.probeUntil < 0 && tick - this.windowStart >= this.stallTicks) {
      if (this.windowBest >= this.windowRef && !this.walkRouted) {

        this.walkRouted = true;
        const route = this.routeOf(self.pos, { x: centreOf(goal.tx), y: centreOf(goal.ty) }, { nearTiles: 2, allowKill: this.killAllowed(), throughFreeze: this.throughFreeze, avoid: this.avoid });
        if (route !== null && this.walkInsteadOfRoute(self, goal, route)) return emptyInput();
        if (route !== null && route.steps.length > 0) {
          this.runner = new RouteRunner(route.steps, this.collision, { earlyFreeze: this.crossings.length > 0 });
          const hooks = route.steps.filter((st) => st.kind === "hook").length;
          this.note(`walking to ${goal.label} stalled ${here >= UNREACHABLE ? "off the flood" : `${here} tiles away`}; going by route: ${route.steps.length} steps${hooks > 0 ? `, ${hooks} on the rope` : ""}`);
          return emptyInput();
        }
      }
      if (this.windowBest >= this.windowRef) {
        this.nextGoal(
          `stuck ${here >= UNREACHABLE ? "off the route" : `${here} tiles from ${goal.label}`}: ` +
            `no closer in ${((tick - this.windowStart) / 50).toFixed(0)}s -- the rest of that route needs more than walking`,
          tick,
        );
        return emptyInput();
      }
      this.windowRef = this.windowBest;
      this.windowBest = here;
      this.windowStart = tick;
    }

    return this.follow(self, field, tx, ty, here, tick);
  }

  private follow(self: TeeState, field: HazardField, tx: number, ty: number, here: number, tick: number): PlayerInput {
    const input = emptyInput();

    let route = traceRoute(field, tx, ty, LOOKAHEAD_TILES);
    if (here >= UNREACHABLE || route.length === 0) {

      const rescue = this.nearestOnRoute(field, tx, ty);
      if (rescue === null) return input;
      route = [rescue];
    }

    const wp = route[Math.min(LOOKAHEAD_TILES, route.length) - 1];
    const next = route[0];

    const wantX = centreOf(wp.x);
    let direction = 0;
    if (self.pos.x < wantX - CENTRE_PX) direction = 1;
    else if (self.pos.x > wantX + CENTRE_PX) direction = -1;

    let wantUp = next.y < ty;

    const brakePx = 24 + Math.max(0, self.vel.x * direction) * (this.lag + WALK_BRAKE_TICKS);
    if (direction !== 0 && this.hazardWithin(self, direction, brakePx)) {
      direction = self.vel.x * direction > 0.5 ? -direction : 0;
      wantUp = false;
    } else {

      const target = this.goals[this.index];
      if (direction !== 0 && target !== undefined && target.tele === null) {
        const carried = Math.max(0, self.vel.x * direction);
        const toGoal = (centreOf(target.tx) - self.pos.x) * direction;
        const brakeTicks = this.lag + WALK_BRAKE_TICKS + LAG_MARGIN_TICKS;
        if (carried > 0.5 && toGoal > 0 && toGoal <= carried * brakeTicks + TILE_PX && this.hazardWithin(self, direction, toGoal + 24 + carried * brakeTicks)) {
          direction = -direction;
          wantUp = false;
        }
      }
    }

    const riseTiles = (ty - route[route.length - 1].y);
    const wantClimb = riseTiles >= CLIMB_MIN_RISE_TILES && !this.hazardAhead(self, direction);

    if (this.climbAnchor !== null || wantClimb) {
      const climb = this.climb(self, tick, direction, wantX);
      if (climb !== null) {
        this.aimAt(climb.aimX, climb.aimY, self, input);
        input.direction = climb.direction;
        input.jump = climb.jump ? 1 : 0;
        input.hook = climb.hook ? 1 : 0;
        return input;
      }
    }

    input.direction = direction;
    input.jump = wantUp && (self.vel.y < RISING_VEL || this.steps % 2 === 0) ? 1 : 0;
    input.hook = 0;
    input.fire = 0;

    this.aimAt(wantX, centreOf(wp.y), self, input);
    return input;
  }

  private aimAt(x: number, y: number, self: TeeState, input: PlayerInput): void {
    const want = Math.atan2(y - self.pos.y, x - self.pos.x);
    let d = want - this.aim;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    this.aim += Math.max(-0.12, Math.min(0.12, d));
    const ax = Math.round(Math.cos(this.aim) * 300);
    const ay = Math.round(Math.sin(this.aim) * 300);
    input.targetX = ax === 0 && ay === 0 ? 300 : ax;
    input.targetY = ay;
  }

  private climb(
    self: TeeState,
    tick: number,
    direction: number,
    wantX: number,
  ): { aimX: number; aimY: number; direction: number; jump: boolean; hook: boolean } | null {
    if (this.climbAnchor === null) {
      const anchor = this.findAnchor(self, direction);
      if (anchor === null) return null;
      this.climbAnchor = anchor;
      this.climbStart = tick;
      this.climbBestY = self.pos.y;
      this.note(`climbing to (${Math.round(anchor.x / TILE_PX)}, ${Math.round(anchor.y / TILE_PX)})`);
    }
    const anchor = this.climbAnchor;

    if (self.pos.y < this.climbBestY - 1) this.climbBestY = self.pos.y;
    const stalled = tick - this.climbStart > CLIMB_GIVE_UP_TICKS;
    const arrived = self.pos.y <= anchor.y + CLIMB_ARRIVE_PX;
    if (arrived || stalled) {
      this.climbAnchor = null;
      if (stalled) this.note("climb stalled, back to walking");

      return { aimX: wantX, aimY: self.pos.y - 200, direction, jump: arrived, hook: false };
    }

    const lean = direction !== 0 && this.hazardWithin(self, direction, 24 + Math.abs(self.vel.x) * CLIMB_BRAKE_TICKS) ? (self.vel.x * direction > 0.5 ? -direction : 0) : direction;
    return { aimX: anchor.x, aimY: anchor.y, direction: lean, jump: false, hook: true };
  }

  private findAnchor(self: TeeState, direction: number): Vec2 | null {
    let best: Vec2 | null = null;
    let bestScore = -Infinity;
    for (let r = 0; r < CLIMB_ARC_RAYS; r++) {

      const angle = -Math.PI + (Math.PI * (r + 0.5)) / CLIMB_ARC_RAYS;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      for (let t = TILE_PX; t <= HOOK_LENGTH; t += CLIMB_RAY_STEP_PX) {
        const x = self.pos.x + dx * t;
        const y = self.pos.y + dy * t;
        if (!this.collision.isSolid(x, y)) continue;
        if (this.collision.isNoHook(x, y)) break;
        const rise = self.pos.y - y;
        if (rise < TILE_PX) break;

        const score = rise + (direction !== 0 && Math.sign(x - self.pos.x) === direction ? 40 : 0);
        if (score > bestScore) {
          bestScore = score;
          best = { x, y };
        }
        break;
      }
    }
    return best;
  }

  private hazardAhead(self: TeeState, direction: number): boolean {
    return this.hazardWithin(self, direction, 24);
  }

  private hazardWithin(self: TeeState, direction: number, px: number): boolean {
    return hazardWithinPx(this.collision, self.pos.x, self.pos.y, direction, px);
  }

  private stepCrossing(self: TeeState, tick: number, goal: NavGoal): PlayerInput | null {
    const c = this.toCrossing;
    if (c === null) return null;
    if (c.legs !== undefined) return this.stepLegs(self, tick, goal, c, c.legs);
    if (this.walker !== null || (this.pathfind !== "off" && this.crosser === null && this.walkerFor(self, goal))) return this.stepWalker(self, tick, goal, c);

    if (this.walkOnly.has(c)) {
      this.toCrossing = null;
      this.field = null;
      this.walkerFailed = true;
      return null;
    }
    if (this.crosser === null) {
      if (self.frozen || !inAnyBox(c.from, tileOf(self.pos.x), tileOf(self.pos.y))) return null;
      this.askWalk(self, goal);
      this.runner = null;
      this.crosser = new SwingCrosser(this.collision, c);
      this.note(`at the start of ${c.label}: swinging through on the rope (try ${this.crossTries + 1} of ${MAX_CROSS_TRIES})`);
    }
    const crosser = this.crosser;
    crosser.budgetMs = this.crossBudgetMs;
    crosser.useWall = this.wallRoute;
    crosser.goal = { x: centreOf(goal.tx), y: centreOf(goal.ty) };
    const was = crosser.doing;
    const out = crosser.step(self, tick, this.lag);
    if (crosser.doing !== was && !crosser.done && crosser.phase !== "approach") this.note(`${c.label}: ${crosser.doing} (lag ${this.lag})`);
    if (crosser.phase === "arrived") {
      this.note(`${crosser.reason}; on to ${goal.label}`);
      this.crosser = null;
      this.toCrossing = null;
      this.field = null;
      this.runner = null;
      this.walkRouted = false;
      this.windowBest = Infinity;
      this.windowRef = Infinity;
      this.windowStart = tick;

      return WALK_ON_ARRIVAL ? null : emptyInput();
    }
    if (crosser.phase === "failed") {
      this.crosser = null;
      this.crossTries++;
      if (this.crossTries >= MAX_CROSS_TRIES) {
        this.nextGoal(`no way through ${c.label} to ${goal.label}: ${crosser.reason}, ${this.crossTries} times`, tick);
        return emptyInput();
      }

      this.note(`${c.label}: ${crosser.reason}; trying again from the spawn`);
      this.field = null;
      return emptyInput();
    }
    this.windowStart = tick;
    return out;
  }

  private stepLegs(self: TeeState, tick: number, goal: NavGoal, c: Crossing, legs: readonly WalkLeg[]): PlayerInput | null {
    const tx = tileOf(self.pos.x);
    const ty = tileOf(self.pos.y);
    let at = -1;
    for (let i = legs.length - 1; i >= 0 && at < 0; i--) if (inAnyBox(legs[i].from, tx, ty)) at = i;

    if (this.legWalker !== null && at >= 0 && at !== this.legIndex) {
      const cur = legs[this.legIndex];
      if (cur === undefined || !(inAnyBox(cur.from, tx, ty) || (cur.to !== undefined && inAnyBox(cur.to.zone, tx, ty)))) this.legWalker = null;
    }

    const still = !self.frozen && grounded(this.collision, self.pos.x, self.pos.y) && Math.abs(self.vel.x) < 1;
    if (!this.starved) this.starvedSaid = false;
    const waitStarved = this.starved && still && this.starvedWaited < STARVED_WAIT_MAX_TICKS;
    if (this.legWalker === null) {
      this.legOut = false;
      if (at < 0) {

        if (this.legIndex >= 0) {
          this.legIndex = -1;
          this.field = null;
          this.runner = null;
          this.note(`off the way of ${c.label} at (${tx},${ty}); planning from here`);
        }
        return null;
      }

      if (!this.killAllowed()) return null;
      if (self.frozen) return emptyInput();
      if (waitStarved) {
        if (this.starvedLast >= 0 && tick > this.starvedLast) this.starvedWaited += Math.min(tick - this.starvedLast, 50);
        this.starvedLast = tick;
        if (!this.starvedSaid) {
          this.starvedSaid = true;
          this.note(`${c.label}, ${legs[at].label}: the PC is behind; waiting at (${tx},${ty}) before the path search`);
        }
        return emptyInput();
      }
      if (still && tick < this.legBackoffUntil && tick >= this.legBackoffUntil - CAPPED_BACKOFF_TICKS * 2 ** CAPPED_BACKOFF_DOUBLINGS) return emptyInput();

      if (this.legIndex >= 0 && at < this.legIndex) {
        this.legFails++;
        this.note(`${c.label}: back on ${legs[at].label} (${this.legFails} failed)`);
        if (this.legFails >= MAX_LEG_FAILS) {
          this.nextGoal(`no way to ${goal.label} by the path search: ${this.legFails} leg walks failed or died`, tick);
          return emptyInput();
        }
      }
      const leg = legs[at];
      const to = leg.to;
      const aims = to === undefined ? [] : [to.spot, ...(to.alt ?? [])];
      const aim = to === undefined ? { tx: goal.tx, ty: goal.ty } : aims[(this.legRetries.get(at) ?? 0) % aims.length];
      const library = this.walkerOpts.library !== undefined ? this.walkerOpts.library : this.mapName === undefined ? null : libraryFor(this.mapName, this.collision, aim);

      const planWork = leg.planWork === undefined ? undefined : Math.max(leg.planWork, this.walkerOpts.segment?.planWork ?? DEFAULT_SEGMENT.planWork);
      const segment = leg.brake === true || planWork !== undefined ? { ...this.walkerOpts.segment, ...(leg.brake === true ? { coast: "brake" as const } : {}), ...(planWork !== undefined ? { planWork } : {}) } : this.walkerOpts.segment;

      const cpuClock = this.legCapsInRow > 0 && still && this.walkerOpts.clock === undefined;
      this.legWalker = new PathWalker(this.collision, legGoal(leg, aim, goal), { tx, ty }, { ...this.walkerOpts, ...(segment !== undefined ? { segment } : {}), ...(cpuClock ? { clock: processCpuMs } : {}), library });
      this.legIndex = at;
      this.runner = null;
      this.note(`${c.label}, ${leg.label}: the path search walks it from (${tx},${ty})${to === undefined ? "" : ` toward (${aim.tx},${aim.ty})`} (${this.legFails} failed so far)`);
    }
    const walker = this.legWalker;
    const out = walker.step(self, tick, this.lag);
    if (walker.phase === "arrived") {
      this.legWalker = null;
      this.legOut = false;
      this.legCapsInRow = 0;
      const last = this.legIndex === legs.length - 1;
      this.note(`${legs[this.legIndex]?.label ?? "a leg"}: ${walker.reason}${last ? `; on to ${goal.label}` : ""}`);
      if (!last) return emptyInput();
      this.legsDone = true;
      this.toCrossing = null;
      this.field = null;
      this.runner = null;
      this.walkRouted = false;
      this.windowBest = Infinity;
      this.windowRef = Infinity;
      this.windowStart = tick;
      return WALK_ON_ARRIVAL ? null : emptyInput();
    }
    if (walker.phase === "failed") {
      this.legWalker = null;
      this.legOut = false;
      this.legFails++;
      this.legRetries.set(this.legIndex, (this.legRetries.get(this.legIndex) ?? 0) + 1);

      if (walker.capped) {
        this.legBackoffUntil = tick + CAPPED_BACKOFF_TICKS * 2 ** Math.min(CAPPED_BACKOFF_DOUBLINGS, this.legCapsInRow);
        this.legCapsInRow++;
      } else this.legCapsInRow = 0;
      if (this.legFails >= MAX_LEG_FAILS) {
        this.nextGoal(`no way to ${goal.label} by the path search: ${walker.reason}, ${this.legFails} times`, tick);
        return emptyInput();
      }
      this.note(`${legs[this.legIndex]?.label ?? "a leg"}: ${walker.reason}; again from here`);
      return emptyInput();
    }

    this.legOut = walker.onPlan && !inAnyBox(legs[this.legIndex]?.from ?? [], tx, ty);
    this.windowStart = tick;
    return out;
  }

  private walkInsteadOfRoute(self: TeeState, goal: NavGoal, route: { steps: readonly { freeze?: boolean }[] }): boolean {
    if (route.steps.length === 0 || !route.steps.some((s) => s.freeze === true)) return false;
    if ((this.pathfind !== "always" && this.pathfind !== "all") || this.mapName === undefined || !this.throughFreeze || self.frozen || this.walkerFailed || this.walkerGaveUp || !this.killAllowed()) return false;
    const here = { tx: tileOf(self.pos.x), ty: tileOf(self.pos.y) };

    if (process.env.PATHFIND_VETO === "0" || this.pathfind === "all" || autoWalkUse(this.mapName, this.collision, this.walkStart ?? here, { tx: goal.tx, ty: goal.ty })) {
      const c = walkCrossing(here);
      this.walkOnly.add(c);
      this.toCrossing = c;
      this.note(`no walk to ${goal.label}; the path search walks it from (${here.tx},${here.ty})`);
      return true;
    }
    this.askWalk(self, goal);
    return false;
  }

  private routeOf(from: { x: number; y: number }, to: { x: number; y: number }, opts0: NonNullable<Parameters<typeof findRoute>[3]>): RouteResult {

    const inside = this.noRoute.length > 0 && inAnyBox(this.noRoute, tileOf(from.x), tileOf(from.y));
    const opts = this.noRoute.length > 0 && !inside ? { ...opts0, noEnter: this.noRoute } : opts0;
    if (!this.memoRoutes) {
      this.gate?.();
      const found = findRoute(this.collision, from, to, opts);
      this.gate?.();
      return found;
    }
    let memo = ROUTE_MEMO.get(this.collision);
    if (memo === undefined || memo.revision !== this.collision.revision) {
      memo = { revision: this.collision.revision, routes: new Map() };
      ROUTE_MEMO.set(this.collision, memo);
    }
    const avoid = opts.avoid === undefined || opts.avoid.size === 0 ? "" : [...opts.avoid].sort((a, b) => a - b).join(",");
    const key = `${tileOf(from.x)},${tileOf(from.y)}>${tileOf(to.x)},${tileOf(to.y)}|${opts.nearTiles}|${opts.maxCost}|${opts.partial}|${opts.allowKill}|${opts.maxNodes}|${opts.throughFreeze}|${avoid}|${opts.noEnter === undefined ? "" : opts.noEnter.map(boxKey).join(";")}`;
    let r = memo.routes.get(key);
    if (r === undefined) {
      this.gate?.();
      r = findRoute(this.collision, from, to, opts);
      memo.routes.set(key, r);
      this.gate?.();
    }

    return r === null ? null : { steps: r.steps.map((st) => ({ ...st })), cost: r.cost };
  }

  private askWalk(self: TeeState, goal: NavGoal): void {
    if (!this.askWalks || (this.pathfind !== "always" && this.pathfind !== "all") || this.mapName === undefined || this.walkerFailed || this.walkerGaveUp || !this.killAllowed()) return;
    const from = this.walkStart ?? { tx: tileOf(self.pos.x), ty: tileOf(self.pos.y) };
    const to = { tx: goal.tx, ty: goal.ty };
    const id = `${from.tx},${from.ty}>${to.tx},${to.ty}`;
    if (this.asked.has(id) || autoWalkKnown(this.mapName, this.collision, from, to)) return;

    if (this.walkerLibrary(goal) && walkerVeto(this.mapName, this.collision) === null) return;
    this.asked.add(id);
    if (this.walkAsks.length < MAX_WALK_ASKS) this.walkAsks.push({ from, goal: to });
  }

  takeWalkAsks(): { from: { tx: number; ty: number }; goal: { tx: number; ty: number } }[] {
    return this.walkAsks.length === 0 ? [] : this.walkAsks.splice(0, this.walkAsks.length);
  }

  private walkKey(self: TeeState, goal: NavGoal): string {
    return `${this.mapName ?? ""}|${gridHash(this.collision)}|${tileOf(self.pos.x)},${tileOf(self.pos.y)}|${goal.tx},${goal.ty}`;
  }

  private walkerFor(self: TeeState, goal: NavGoal): boolean {
    if (this.walkerGaveUp || !this.killAllowed() || walkerGaveUpOn.has(this.walkKey(self, goal))) return false;

    if (this.walkerFailed) return false;
    if (this.pathfind === "all") return true;
    if (this.pathfind === "always") {
      if (this.mapName === undefined || (walkerVeto(this.mapName, this.collision) === null && this.walkerLibrary(goal))) return true;

      return autoWalkUse(this.mapName, this.collision, this.walkStart ?? { tx: tileOf(self.pos.x), ty: tileOf(self.pos.y) }, { tx: goal.tx, ty: goal.ty });
    }
    if (this.mapName === undefined || self.frozen) return false;
    return walkerChosen(this.mapName, this.collision, { tx: tileOf(self.pos.x), ty: tileOf(self.pos.y) }, { tx: goal.tx, ty: goal.ty }, this.choice);
  }

  private walkerLibrary(goal: NavGoal): boolean {
    if (this.walkerOpts.library !== undefined || process.env.PATHFIND_VETO === "0" || this.pathfind === "all" || this.mapName === undefined) return true;
    return shippedLibraryHas(this.mapName, this.collision, goal);
  }

  private stepWalker(self: TeeState, tick: number, goal: NavGoal, c: Crossing): PlayerInput | null {
    if (this.walker === null) {
      if (self.frozen || !inAnyBox(c.from, tileOf(self.pos.x), tileOf(self.pos.y))) return null;
      this.runner = null;
      this.walkerOut = false;
      this.walker = new PathWalker(this.collision, walkerGoal(goal), { tx: tileOf(self.pos.x), ty: tileOf(self.pos.y) }, { ...this.walkerOpts, entry: c.hall, ...(process.env.PATHFIND_TRACE === "1" ? { trace: (m: string) => this.note(`walker: ${m}`) } : {}), library: this.walkerOpts.library !== undefined ? this.walkerOpts.library : this.mapName === undefined ? null : libraryFor(this.mapName, this.collision, { tx: goal.tx, ty: goal.ty }) });
      this.note(`at the start of ${c.label}: the path search walks it from (${tileOf(self.pos.x)},${tileOf(self.pos.y)}) to ${goal.label} (try ${this.crossTries + 1} of ${MAX_CROSS_TRIES})`);
    }
    const walker = this.walker;
    if (!inAnyBox(c.from, tileOf(self.pos.x), tileOf(self.pos.y))) this.walkerOut = true;
    walker.crowded = crowdedOn(c, this.othersNow);
    const out = walker.step(self, tick, this.lag);
    if (walker.phase === "arrived") {
      this.note(`${walker.reason} (${walker.doing}); on to ${goal.label}`);
      this.walker = null;
      this.toCrossing = null;
      this.field = null;
      this.runner = null;
      this.walkRouted = false;
      this.windowBest = Infinity;
      this.windowRef = Infinity;
      this.windowStart = tick;
      return WALK_ON_ARRIVAL ? null : emptyInput();
    }
    if (walker.phase === "failed") {
      this.walker = null;
      this.walkerFailed = true;

      if (!walker.overTime) {
        this.walkerGaveUp = true;
        if (REMEMBER_GAVE_UP) walkerGaveUpOn.add(`${this.mapName ?? ""}|${gridHash(this.collision)}|${walker.startTile.tx},${walker.startTile.ty}|${goal.tx},${goal.ty}`);
      }
      this.crossTries++;
      if (this.crossTries >= MAX_CROSS_TRIES) {
        this.nextGoal(`no way to ${goal.label} by the path search: ${walker.reason}, ${this.crossTries} times`, tick);
        return emptyInput();
      }
      this.note(`${c.label}: ${walker.reason}; ${walker.overTime ? "the swing from here" : "trying again from the spawn"}`);
      this.field = null;
      return emptyInput();
    }
    this.windowStart = tick;
    return out;
  }

  private startCrossing(self: TeeState, goal: NavGoal): boolean {
    if (this.crossings.length === 0) return false;
    const tx = tileOf(self.pos.x);
    const ty = tileOf(self.pos.y);
    let best: Crossing | null = null;
    let bestRoute: ReturnType<typeof findRoute> = null;
    for (const c of this.crossings) {
      let reach = this.crossingReach.get(c);
      if (reach === undefined) {
        const far = c.hallTile ?? c.exitTile;

        if (c.legs !== undefined) reach = inAnyBox(c.exit, goal.tx, goal.ty);
        else {
          const on = this.routeOf({ x: centreOf(far.tx), y: centreOf(far.ty) }, { x: centreOf(goal.tx), y: centreOf(goal.ty) }, { nearTiles: 2, throughFreeze: this.throughFreeze });
          reach = on !== null;
        }
        this.crossingReach.set(c, reach);
      }
      if (!reach) continue;
      if (inAnyBox(c.from, tx, ty)) {
        best = c;
        bestRoute = null;
        break;
      }
      const way = this.routeOf(self.pos, { x: centreOf(c.start.tx), y: centreOf(c.start.ty) }, { nearTiles: 1, allowKill: this.killAllowed(), throughFreeze: this.throughFreeze, avoid: this.avoid });
      if (way === null || way.steps.length === 0) continue;
      if (bestRoute === null || way.cost < bestRoute.cost) {
        best = c;
        bestRoute = way;
      }
    }
    if (best === null) return false;
    this.toCrossing = best;
    if (bestRoute !== null) {
      this.runner = new RouteRunner(bestRoute.steps, this.collision, { earlyFreeze: this.crossings.length > 0 });
      this.note(`no way to ${goal.label} but through ${best.label}; going to its start first: ${bestRoute.steps.length} steps`);
    }
    return true;
  }

  private nearestOnRoute(field: HazardField, tx: number, ty: number): { x: number; y: number } | null {
    let best: { x: number; y: number } | null = null;
    let bestD = UNREACHABLE;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const d = distAt(field, tx + dx, ty + dy);
        if (d < bestD) {
          bestD = d;
          best = { x: tx + dx, y: ty + dy };
        }
      }
    }
    return best;
  }

  respawned(): void {

    if (this.crosser !== null || this.walker !== null) this.crossTries++;
    this.crosser = null;
    if (this.walker !== null) this.walkerFailed = true;
    this.walker = null;

    if (this.legWalker !== null || (this.toCrossing?.legs !== undefined && !this.legsDone)) {
      this.legFails++;

      this.legIndex = -1;
    }
    this.legWalker = null;
    this.legOut = false;
    this.legsDone = false;

    if (this.runner?.awaitingKill === true) this.runner.respawned();
    else if (this.runner !== null) this.dropRoute("died on it");
    this.climbAnchor = null;
    this.climbStart = -1;
    this.climbBestY = Infinity;
    this.lastPos = null;
    this.windowBest = Infinity;
    this.windowRef = Infinity;
    this.windowStart = this.lastTick;
  }

  private dropRoute(why: string): void {
    this.runner = null;
    this.field = null;
    if (++this.drops > MAX_ROUTE_DROPS) this.dropGiveUp = `${why} ${this.drops} times`;
  }

  cancel(why: string): void {
    this.climbAnchor = null;
    this.climbStart = -1;
    this.climbBestY = Infinity;
    if (this.done) return;
    this.finish("blocked", why);
  }

  get crossing(): boolean {
    return this.crosser !== null || this.walker !== null || this.legWalker !== null;
  }

  get walkerActive(): boolean {
    return this.walker !== null || this.legWalker !== null;
  }

  get walkerOnPlan(): boolean {
    return (this.walker !== null && this.walker.onPlan) || (this.legWalker !== null && this.legWalker.onPlan);
  }

  get crossingState(): { crossing: Crossing; thrown: boolean } | null {
    const c = this.toCrossing;
    if (c === null) return null;
    const x = this.crosser;

    return { crossing: c, thrown: (x !== null && x.thrown) || (this.walker !== null && this.walkerOut) || (this.legWalker !== null && this.legOut) };
  }

  get crossFails(): number {
    return this.crossTries;
  }

  get plannedFreeze(): boolean {
    return this.crossings.length > 0 && this.runner !== null && this.runner.freezeAhead(PLANNED_FREEZE_STEPS);
  }

  get elapsedTicks(): number {
    return this.startTick < 0 ? 0 : this.lastTick - this.startTick;
  }
}
