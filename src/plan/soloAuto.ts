import { pickupsOf } from "../core/collision.ts";
import type { Collision } from "../core/collision.ts";
import { laserOrderOpen } from "../core/clockwork.ts";
import { TILE_ENTITY_WEAPON_GRENADE, TILE_ENTITY_WEAPON_LASER, TILE_ENTITY_WEAPON_SHOTGUN, TILE_JETPACK_ENABLE, TILE_TELEIN, TILE_TELEINEVIL } from "../core/tuning.ts";
import { WEAPON_GRENADE, WEAPON_LASER, WEAPON_SHOTGUN } from "../core/types.ts";
import { FLAT_JETPACK, FLAT_WEAPON_GOT } from "../core/world.ts";
import { TILE_CP_FIRST, TILE_CP_LAST, front } from "./goresCourse.ts";
import type { Course } from "./goresCourse.ts";
import type { CourseSource, MapSolution, SolverOpts } from "./goresMap.ts";
import { COURSE_TOUCH_SETS } from "./goresMap.ts";
import { TILE_START } from "./race.ts";
import { LAUNCH_SPAN_MAX_TILES, LAUNCH_SPAN_TILES, anchoredAlong, anchorlessSpans } from "./launch.ts";
import { shotgunTilesOf } from "./pathfind.ts";
import { shotgunNearCourse, weaponGatesOf } from "./raceCourse.ts";
import type { CourseFlags, WeaponGates } from "./raceCourse.ts";
import { SWING_RUNUP_TILES, SWING_SPAN_TILES, swingSpans, throwAnchoredAlong } from "./swing.ts";
import type { SwingSearchOpts } from "./swing.ts";

export type SoloRungName = "plain" | "explore" | "look2" | "fly" | "carry" | "far" | "short";

export type SoloFlight = "off" | "spans" | "short";

export type SoloNeed = "flightSpan" | "shortSpan" | "doorLeg" | "unfrozen";

export type SoloRung = { name: SoloRungName; opts: Partial<SolverOpts>; flight: SoloFlight; needs: readonly SoloNeed[]; stall: number; weapons: boolean };

export const SOLO_TELE_LOOPS = 1;
export const SOLO_TELE_NEAR_TILES = 2;
export const SOLO_LAUNCH_TICKS = 20_000_000;
export const SOLO_SWING_TICKS = 150_000_000;

export const SOLO_SHORT_SPAN_TILES = 40;
export const SOLO_SHORT_RUNUP_TILES = 320;
export const SOLO_SHORT_AHEAD = 3;
export const SOLO_SHORT_SWING_OPTS: SwingSearchOpts = { freeLet: true, saveJump: true, order: "goal" };

export const SOLO_CARRY_TICKS = 40_000_000;
export const SOLO_RUNUP_TICKS = 20_000_000;
export const SOLO_RUNUP_OPTS = { longShot: true };
export const SOLO_CARRY_OPTS: SwingSearchOpts = { passJump: true, passLoose: true, keepJump: true };

export const SOLO_LAUNCH_RUNUP_TILES = 48;

export const SOLO_SPAN_AFTER_TILES = 32;
export const SOLO_SHORT_AFTER_TILES = SOLO_SHORT_AHEAD * SOLO_SPAN_AFTER_TILES;

export const SOLO_FROZEN_TILES = 48;

export const SOLO_WALL_TICKS = 1_500_000_000;

export const SOLO_QUICK_WALL_STARTS = 3;

export class SoloQuickWall {
  private readonly dead = new Set<object>();
  private found = false;
  private readonly need: number;
  constructor(need: number = SOLO_QUICK_WALL_STARTS) {
    this.need = need;
  }
  get starts(): number {
    return this.dead.size;
  }
  reset(): void {
    this.dead.clear();
    this.found = false;
  }
  searched(rec: { quick: boolean; found: boolean }): boolean {
    if (rec.found) this.found = true;
    else if (rec.quick) this.dead.add(rec);
    return !this.found && this.dead.size >= this.need;
  }
}

const EXPLORE: Partial<SolverOpts> = { explore: true };
const LOOK2: Partial<SolverOpts> = { explore: true, exploreLook: 2, exploreBack: 2, exploreChain: true };
const CARRY: Partial<SolverOpts> = { explore: true, exploreLook: 2, exploreBack: 3, exploreChain: true, exploreBackDeeper: true, exploreTicks: 20_000_000, carry: SOLO_CARRY_TICKS, carryAhead: 0, carryOpts: SOLO_CARRY_OPTS, runup: SOLO_RUNUP_TICKS, runupOpts: SOLO_RUNUP_OPTS };
const FAR: Partial<SolverOpts> = { explore: true, exploreLook: 4, exploreBack: 4, exploreChain: true, exploreTicks: 40_000_000 };

export const SOLO_LADDER: readonly SoloRung[] = [
  { name: "plain", opts: {}, flight: "off", needs: [], stall: 40_000_000, weapons: false },
  { name: "explore", opts: EXPLORE, flight: "off", needs: ["unfrozen"], stall: 60_000_000, weapons: true },
  { name: "look2", opts: LOOK2, flight: "off", needs: [], stall: 100_000_000, weapons: true },
  { name: "fly", opts: LOOK2, flight: "spans", needs: ["flightSpan"], stall: 150_000_000, weapons: true },
  { name: "carry", opts: CARRY, flight: "off", needs: ["doorLeg"], stall: 200_000_000, weapons: true },
  { name: "far", opts: FAR, flight: "spans", needs: [], stall: 300_000_000, weapons: true },
  { name: "short", opts: FAR, flight: "short", needs: ["shortSpan"], stall: 400_000_000, weapons: true },
];

export const SOLO_AUTO_KEYS: readonly (keyof SolverOpts)[] = ["explore", "exploreTicks", "exploreLook", "exploreBack", "exploreBackDeeper", "exploreChain", "carry", "carryAhead", "carryOpts", "teleLoops", "launch", "launchSpan", "swing", "swingSpan", "swingRunup", "swingAhead", "swingOpts", "runup", "runupAhead", "runupBack", "runupOpts"];

export const SOLO_WHY: Record<SoloNeed, string> = {
  flightSpan: `no launch span (${LAUNCH_SPAN_TILES} to ${LAUNCH_SPAN_MAX_TILES} tiles with nothing to hook) or swing span (${SWING_SPAN_TILES} tiles and more with no throw that holds) at the wall`,
  shortSpan: `no launch span (${SOLO_SHORT_SPAN_TILES} to ${LAUNCH_SPAN_MAX_TILES} tiles with nothing to hook) or swing span (${SOLO_SHORT_SPAN_TILES} tiles and more with no throw that holds) at the wall`,
  doorLeg: "no door leg or timed pass on the course: tried last at the wall",
  unfrozen: `a frozen wall (freeze on the path or a thaw wait within ${SOLO_FROZEN_TILES} tiles after it): look2 first, explore tried last`,
};

export type SoloShapers = {
  teleLoops: number;
  lone: number[];
  weaponGates: boolean;
  shotgun: boolean;

  laserOrder?: boolean;

  shotgunLevel?: boolean;
  gates: number;
  shotgunGates: number;
  wg?: WeaponGates;
  doorLeg: boolean;
  freeze: Uint8Array;
  launchSpans: [number, number][];
  swingSpans: [number, number][];
  shortLaunchSpans: [number, number][];
  shortSwingSpans: [number, number][];
};

export function loopTeleporters(col: Collision, course: Pick<Course, "path" | "along">, near = SOLO_TELE_NEAR_TILES): number[] {
  const W = col.width;
  const H = col.height;
  const path = course.path;

  const entrance = new Map<number, { k: number; d: number }>();
  for (let k = 0; k < path.length; k++) {
    const tx = path[k] % W;
    const ty = Math.floor(path[k] / W);
    for (let y = Math.max(0, ty - near); y <= Math.min(H - 1, ty + near); y++) {
      for (let x = Math.max(0, tx - near); x <= Math.min(W - 1, tx + near); x++) {
        const i = y * W + x;
        const type = col.teleTypeAtIndex(i);
        if (type !== TILE_TELEIN && type !== TILE_TELEINEVIL) continue;
        const d = (x - tx) * (x - tx) + (y - ty) * (y - ty);
        const e = entrance.get(i);
        if (e === undefined || d < e.d) entrance.set(i, { k, d });
      }
    }
  }
  const nearest = (tx: number, ty: number): number => {
    let best = -1;
    let bestD = Infinity;
    for (let k = 0; k < path.length; k++) {
      const dx = (path[k] % W) - tx;
      const dy = Math.floor(path[k] / W) - ty;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    return best;
  };
  const exitAt = new Map<number, number>();
  const out = new Set<number>();
  for (const [i, e] of entrance) {
    const n = col.teleNumberAtIndex(i);
    if (n <= 0 || out.has(n)) continue;
    const outs = col.teleOutsFor(n);
    if (outs.length !== 1) continue;
    let x = exitAt.get(n);
    if (x === undefined) {
      x = nearest(Math.floor(outs[0].x / 32), Math.floor(outs[0].y / 32));
      exitAt.set(n, x);
    }
    if (x >= 0 && course.along[x] < course.along[e.k]) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

export function soloShapers(col: Collision, source: CourseSource, opts: { shotgunLevel?: boolean } = {}): SoloShapers {
  const course = source.course;
  const lone = loopTeleporters(col, course);

  const wg = weaponGatesOf(col, course, undefined, { shotgun: true });
  const shotguns = new Set(shotgunTilesOf(col));
  const shotgunGates = [...wg.gates.values()].filter((tile) => shotguns.has(tile)).length;
  const anchored = anchoredAlong(col, course.path);
  const thrown = throwAnchoredAlong(col, course.path);
  const W = col.width;
  const freeze = Uint8Array.from(course.path, (t) => (col.isAnyFreeze((t % W) * 32 + 16, Math.floor(t / W) * 32 + 16) ? 1 : 0));
  const vias = course.vias ?? [];
  const level = opts.shotgunLevel === true && shotgunGates === 0 && shotgunNearCourse(col, course);
  return {
    teleLoops: lone.length > 0 ? SOLO_TELE_LOOPS : 0,
    lone,
    weaponGates: wg.gates.size > 0,
    shotgun: shotgunGates > 0 || level,
    ...(level ? { shotgunLevel: true } : {}),
    ...(shotguns.size > 0 && laserOrderOpen(col) ? { laserOrder: true } : {}),
    gates: wg.gates.size,
    shotgunGates,
    wg,
    doorLeg: (course.legs ?? "").includes("d") || vias.some((w) => w.door !== undefined || w.passTo !== undefined),
    freeze,
    launchSpans: anchorlessSpans(anchored, course.along, LAUNCH_SPAN_TILES),
    swingSpans: swingSpans(thrown, course.along, SWING_SPAN_TILES),
    shortLaunchSpans: anchorlessSpans(anchored, course.along, SOLO_SHORT_SPAN_TILES),
    shortSwingSpans: swingSpans(thrown, course.along, SOLO_SHORT_SPAN_TILES),
  };
}

export function shaperOpts(sh: SoloShapers, flight: SoloFlight): Partial<SolverOpts> {
  const out: Partial<SolverOpts> = sh.teleLoops > 0 ? { teleLoops: sh.teleLoops } : {};
  if (flight === "spans") {
    if (sh.launchSpans.length > 0) out.launch = SOLO_LAUNCH_TICKS;
    if (sh.swingSpans.length > 0) out.swing = SOLO_SWING_TICKS;
  } else if (flight === "short") {
    if (sh.shortLaunchSpans.length > 0) Object.assign(out, { launch: SOLO_LAUNCH_TICKS, launchSpan: SOLO_SHORT_SPAN_TILES });
    if (sh.shortSwingSpans.length > 0) Object.assign(out, { swing: SOLO_SWING_TICKS, swingSpan: SOLO_SHORT_SPAN_TILES, swingRunup: SOLO_SHORT_RUNUP_TILES, swingAhead: SOLO_SHORT_AHEAD, swingOpts: SOLO_SHORT_SWING_OPTS });
  }
  return out;
}

export function gatesFor(sh: SoloShapers, shotgun: boolean, col: Collision): WeaponGates | null {
  if (sh.wg === undefined) return null;
  if (shotgun) return sh.wg;
  if (sh.shotgunGates > 0) return null;
  const shotguns = new Set(shotgunTilesOf(col));
  return { gates: sh.wg.gates, zones: sh.wg.zones, skipped: sh.wg.skipped.filter((x) => !shotguns.has(x.tile)) };
}

export function hasTimeCps(col: Collision): boolean {
  for (let i = 0; i < col.width * col.height; i++) {
    const t = col.tiles[i];
    const f = front(col, i);
    if ((t >= TILE_CP_FIRST && t <= TILE_CP_LAST) || (f >= TILE_CP_FIRST && f <= TILE_CP_LAST)) return true;
  }
  return false;
}

export function soloCourseFlags<S extends { course: Course }>(col: Collision, given: Partial<CourseFlags>, build: (flags: Partial<CourseFlags>) => S | { why: string }, first: S): { flags: Partial<CourseFlags>; source: S | null; said: string[] } {
  const samePath = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((t, i) => t === b[i]);
  const viasOf = (s: S): string => (s.course.vias ?? []).map((w) => `${w.door ?? "c"}:${w.tiles.join(",")}`).join("|");
  const changes = (s: S): boolean => viasOf(s) !== viasOf(first) || !samePath(s.course.path, first.course.path);
  const said: string[] = [];

  const off: Partial<CourseFlags> = {};
  const kept: { key: "doors" | "timeCps"; source: S }[] = [];
  const tries: { key: "doors" | "timeCps"; word: string; has: boolean; none: string }[] = [
    { key: "doors", word: "doors", has: col.hasDoors, none: "no door on the map" },
    { key: "timeCps", word: "time checkpoints", has: hasTimeCps(col), none: "no time checkpoint on the map" },
  ];
  for (const t of tries) {
    if (given[t.key] !== undefined) {
      said.push(`${t.word} ${given[t.key] === true ? "on" : "off"} (asked for)`);
      continue;
    }
    if (!t.has) {
      said.push(`${t.word} off (${t.none})`);
      continue;
    }
    const s = build({ ...given, [t.key]: true });
    if ("why" in s) said.push(`${t.word} off (no course with the flag: ${s.why})`);
    else if (s.course.legs === undefined) said.push(`${t.word} off (the flag makes no leg: the default course)`);
    else if (!changes(s)) said.push(`${t.word} off (no waypoint and the same path: the default course)`);
    else {
      said.push(`${t.word} on (${(s.course.vias ?? []).length} waypoints${samePath(s.course.path, first.course.path) ? "" : ", another path"})`);
      kept.push({ key: t.key, source: s });
      continue;
    }
    off[t.key] = false;
  }
  if (kept.length === 0) return { flags: { ...given, ...off }, source: null, said };
  const flags: Partial<CourseFlags> = { ...given, ...off, ...Object.fromEntries(kept.map((k) => [k.key, true])) };
  if (kept.length === 1) return { flags, source: kept[0].source, said };
  const both = build(flags);
  if (!("why" in both) && both.course.legs !== undefined && changes(both)) return { flags, source: both, said };
  said.push(`both together make no course of legs: doors only`);
  const doors = kept.find((k) => k.key === "doors") ?? kept[0];
  const other = kept.find((k) => k !== doors) as (typeof kept)[number];
  return { flags: { ...given, ...off, [doors.key]: true, [other.key]: false }, source: doors.source, said };
}

export function shapersSaid(sh: SoloShapers): string {
  const spans = (s: readonly [number, number][]): string => (s.length === 0 ? "none" : s.map(([a, b]) => `${a}-${b}`).join(","));
  return [
    sh.teleLoops > 0 ? `teleloops ${sh.teleLoops} (${sh.lone.length} teleporter numbers with one exit by the path)` : "teleloops off (no teleporter with one exit by the path)",
    sh.weaponGates ? `weapon gates on from the second rung (${sh.gates})` : "weapon gates off (no weapon tile by the path)",
    sh.shotgun ? `shotgun on from the second rung (${sh.shotgunLevel === true ? "the shotgun level: a pickup by the course, no gate" : `${sh.shotgunGates} shotgun gates`})` : sh.laserOrder === true ? "shotgun off (draggers or turrets: the laser order is not ported)" : "shotgun off (no shotgun by the path)",
    `launch spans ${spans(sh.launchSpans)}`,
    `swing spans ${spans(sh.swingSpans)}`,
    `short launch spans ${spans(sh.shortLaunchSpans)}`,
    `short swing spans ${spans(sh.shortSwingSpans)}`,
  ].join(" | ");
}

export function spanAt(spans: readonly (readonly [number, number])[], along: ArrayLike<number>, at: number, before: number, after: number): [number, number] | null {
  for (const [s0, s1] of spans) if (along[at] >= along[s0] - before && along[at] <= along[s1] + after) return [s0, s1];
  return null;
}

export type SpanHit = { span: [number, number]; swing: boolean };

export function spansAtWall(sh: SoloShapers, along: ArrayLike<number>, at: number, short: boolean): SpanHit[] {
  const out: SpanHit[] = [];
  at = Math.max(0, at);
  const launch = spanAt(short ? sh.shortLaunchSpans : sh.launchSpans, along, at, SOLO_LAUNCH_RUNUP_TILES, short ? SOLO_SHORT_AFTER_TILES : SOLO_SPAN_AFTER_TILES);
  if (launch !== null) out.push({ span: launch, swing: false });
  const swing = spanAt(short ? sh.shortSwingSpans : sh.swingSpans, along, at, short ? SOLO_SHORT_RUNUP_TILES : SWING_RUNUP_TILES, short ? SOLO_SHORT_AFTER_TILES : SOLO_SPAN_AFTER_TILES);
  if (swing !== null) out.push({ span: swing, swing: true });
  return out;
}

export function frozenWall(sh: SoloShapers, course: Pick<Course, "along" | "thawAlong">, at: number, tiles = SOLO_FROZEN_TILES): boolean {
  const a = Math.max(0, at);
  const n = course.along.length;
  if (a >= n) return false;
  const thaw = course.thawAlong;
  const base = thaw === undefined ? 0 : thaw[a];
  for (let k = a; k < n && course.along[k] - course.along[a] <= tiles; k++) {
    if (k < sh.freeze.length && sh.freeze[k] === 1) return true;
    if (thaw !== undefined && thaw[k] > base) return true;
  }
  return false;
}

export function soloNeedAt(sh: SoloShapers, course: Pick<Course, "along" | "thawAlong">, at: number, need: SoloNeed): boolean {
  const a = Math.max(0, at);
  if (need === "doorLeg") return sh.doorLeg;
  if (need === "unfrozen") return !frozenWall(sh, course, a);
  return spansAtWall(sh, course.along, a, need === "shortSpan").length > 0;
}

export function rungAtWall(rung: SoloRung, sh: SoloShapers, along: ArrayLike<number>, at: number): SoloRung {
  if (rung.flight === "off" || spansAtWall(sh, along, Math.max(0, at), rung.flight === "short").length > 0) return rung;
  return { ...rung, flight: "off" };
}

export const SOLO_DEFERRED_NEEDS: readonly SoloNeed[] = ["doorLeg", "unfrozen"];

export type SoloFacts = { current: number; tried: (name: SoloRungName) => boolean; passed?: (name: SoloRungName) => boolean; has: (need: SoloNeed) => boolean };

export type SoloPick = { rung: SoloRung | null; skipped: { name: SoloRungName; why: string }[] };

export function nextSoloRung(f: SoloFacts, ladder: readonly SoloRung[] = SOLO_LADDER): SoloPick {
  const skipped: SoloPick["skipped"] = [];
  const order = [...ladder.slice(f.current + 1), ...ladder.slice(0, Math.max(0, f.current)).reverse()];
  const passed = f.passed ?? (() => false);
  for (const rung of order) {
    if (f.tried(rung.name) || passed(rung.name)) continue;
    const miss = rung.needs.find((need) => !f.has(need));
    if (miss !== undefined) {
      skipped.push({ name: rung.name, why: SOLO_WHY[miss] });
      continue;
    }
    return { rung, skipped };
  }
  for (const rung of order) {
    if (f.tried(rung.name)) continue;
    const miss = rung.needs.filter((need) => !f.has(need));
    if (miss.length > 0 && miss.every((need) => SOLO_DEFERRED_NEEDS.includes(need))) return { rung, skipped };
  }
  return { rung: null, skipped };
}

export function stallTicks(rung: SoloRung, scale: number): number {
  return Math.max(1, Math.round(rung.stall * scale));
}

export type SoloAutoGiven = Partial<SolverOpts> & { auto?: boolean };
export function soloAutoOptions(given: SoloAutoGiven, rung: SoloRung = SOLO_LADDER[0], sh: SoloShapers | null = null): Partial<SolverOpts> {
  if (given.auto !== true) return given;
  const own = new Set<string>([...SOLO_AUTO_KEYS, "auto"]);
  const base = Object.fromEntries(Object.entries(given).filter(([k]) => !own.has(k))) as Partial<SolverOpts>;
  return { ...base, ...(sh === null ? {} : shaperOpts(sh, rung.flight)), ...rung.opts, search: { wasm: true, ...(given.search ?? {}), ...(sh !== null && sh.shotgun && rung.weapons ? { shotgun: true } : {}) } };
}

export function softTail(ends: readonly number[], along: ArrayLike<number>, rung: SoloRung, hits: readonly SpanHit[], least: number, back = -1): number {
  let n = Math.max(0, Math.floor(least));
  if (back >= 0) {
    let k = 0;
    while (k < ends.length && ends[ends.length - 1 - k] >= back) k++;
    n = Math.max(n, k);
  }
  if (rung.flight !== "off") {
    for (const h of hits) {
      const runup = !h.swing ? SOLO_LAUNCH_RUNUP_TILES : rung.flight === "short" ? SOLO_SHORT_RUNUP_TILES : SWING_RUNUP_TILES;
      const from = along[h.span[0]] - runup;
      let k = 0;
      while (k < ends.length && along[ends[ends.length - 1 - k]] > from) k++;
      n = Math.max(n, k);
    }
  }
  return Math.min(n, ends.length);
}

export function holdsGateWeapon(col: Collision, tile: number, st: ArrayLike<number>): boolean {
  if (shotgunTilesOf(col).includes(tile)) return ((st[FLAT_WEAPON_GOT] >> WEAPON_SHOTGUN) & 1) === 1;
  const t = col.rawTileAtIndex(tile);
  const f = front(col, tile);
  if (t === TILE_JETPACK_ENABLE || f === TILE_JETPACK_ENABLE) return st[FLAT_JETPACK] === 1;
  return ((st[FLAT_WEAPON_GOT] >> WEAPON_GRENADE) & 1) === 1;
}

export function gateToFetch(sh: SoloShapers, col: Collision, sections: readonly { to: number; endState: ArrayLike<number> }[], at: number): number {
  let best = -1;
  for (const [k, tile] of sh.wg?.gates ?? []) {
    if (k > at || (best >= 0 && k >= best)) continue;
    const i = sections.findIndex((x) => x.to >= k);
    if (i < 0) continue;
    const held = [sections[i], sections[i + 1]].some((x) => x !== undefined && holdsGateWeapon(col, tile, x.endState));
    if (!held) best = k;
  }
  return best;
}

export function armedRung(rung: SoloRung, armed: boolean): SoloRung {
  return rung.weapons || !armed ? rung : { ...rung, weapons: true };
}

export type SoloRunEnd = "complete" | "cap" | "budget" | "stall" | "own" | "ended";

export type SoloWallState = { at: number; tried: ReadonlySet<SoloRungName>; passed: ReadonlySet<SoloRungName> };

export type SoloStep =
  | { kind: "done" }
  | { kind: "stop" }
  | { kind: "stands"; wall: SoloWallState; budget: boolean; skipped: SoloPick["skipped"] }
  | { kind: "next"; wall: SoloWallState; next: number; skipped: SoloPick["skipped"] };

export function soloWalkStep(end: SoloRunEnd, at: number, wall: SoloWallState | null, current: number, has: (need: SoloNeed) => boolean, ladder: readonly SoloRung[] = SOLO_LADDER, past: (at: number, wallAt: number) => boolean = (a, w) => a > w): SoloStep {
  if (end === "complete") return { kind: "done" };
  if (end === "cap") return { kind: "stop" };
  const fresh = wall === null || past(at, wall.at);
  const tried = new Set<SoloRungName>(fresh ? [] : wall.tried);
  const passed = new Set<SoloRungName>(fresh ? [] : wall.passed);
  tried.add(ladder[current].name);
  const w = { at: fresh ? at : wall.at, tried, passed };
  if (end === "budget") return { kind: "stands", wall: w, budget: true, skipped: [] };
  const pick = nextSoloRung({ current, tried: (n) => tried.has(n), passed: (n) => passed.has(n), has }, ladder);
  for (const x of pick.skipped) passed.add(x.name);
  if (pick.rung === null) return { kind: "stands", wall: w, budget: false, skipped: pick.skipped };
  return { kind: "next", wall: w, next: ladder.indexOf(pick.rung), skipped: pick.skipped };
}

export const SOLO_TOUR_TRIES = 4;
export const SOLO_TOUR_AHEAD = 24;
export const SOLO_TOUR_MAX = 3;
export const SOLO_TOUR_TICKS = 200_000_000;
export type SoloTourWeapon = "grenade" | "shotgun" | "laser";
export type SoloTourPickup = { tile: number; weapon: SoloTourWeapon };
const SOLO_TOUR_WEAPON: Record<SoloTourWeapon, number> = { grenade: WEAPON_GRENADE, shotgun: WEAPON_SHOTGUN, laser: WEAPON_LASER };

export function soloTourPickups(col: Collision, laser = false): SoloTourPickup[] {
  const grenadeOnly = laserOrderOpen(col);
  const out = new Map<number, SoloTourWeapon>();
  for (const p of pickupsOf(col).list) {
    const weapon: SoloTourWeapon | null = p.tile === TILE_ENTITY_WEAPON_GRENADE ? "grenade" : grenadeOnly ? null : p.tile === TILE_ENTITY_WEAPON_SHOTGUN ? "shotgun" : p.tile === TILE_ENTITY_WEAPON_LASER && laser ? "laser" : null;
    if (weapon === null || p.moving || p.number > 0) continue;
    const tile = Math.floor(p.y / 32) * col.width + Math.floor(p.x / 32);
    if (!out.has(tile)) out.set(tile, weapon);
  }
  return [...out].sort((a, b) => a[0] - b[0]).map(([tile, weapon]) => ({ tile, weapon }));
}

export function soloTourDue(next: SoloRung | null, ladder: readonly SoloRung[] = SOLO_LADDER): boolean {
  if (next === null) return true;
  const first = ladder.findIndex((r) => r.flight !== "off");
  const at = ladder.findIndex((r) => r.name === next.name);
  return first >= 0 && at >= first;
}

export type SoloTour<S extends SoloTourCourse = CourseSource> = { touch: number[][]; source: S; pickup: SoloTourPickup; leaves: number; at: number; cross: number; said: string };

export type SoloTourCourse = { course: Pick<Course, "path" | "vias"> };

export function soloTourWeaponLost(col: Collision, path: readonly number[], from: number, to: number): string | null {
  const r = col.rules;
  if (!r.teleportLoseWeapons && !r.resetPickups) return null;
  const W = col.width;
  for (let i = Math.max(0, from); i <= Math.min(path.length - 1, to); i++) {
    const px = (path[i] % W) * 32 + 16;
    const py = Math.floor(path[i] / W) * 32 + 16;
    const tele = r.teleportLoseWeapons ? col.teleAt(px, py).type : 0;
    if (tele === TILE_TELEIN || tele === TILE_TELEINEVIL) return `the server takes it at the teleporter at path ${i} (sv_teleport_lose_weapons)`;
    if (r.resetPickups && (col.getTileIndex(px, py) === TILE_START || col.getFrontTileIndex(px, py) === TILE_START)) return `the server takes it on the start tile at path ${i} (sv_reset_pickups)`;
  }
  return null;
}

export function soloTourPick<S extends SoloTourCourse = CourseSource>(col: Collision, course: Pick<Course, "path" | "width">, end: ArrayLike<number> | null, wallAt: number, touch: readonly (readonly number[])[], build: (touch: number[][]) => S | { why: string }, opts: { laser?: boolean; banned?: ReadonlySet<number> } = {}): SoloTour<S> | { why: string } {
  const W = course.width;
  const at = (t: number): string => `(${t % W},${Math.floor(t / W)})`;
  const got = end === null ? 0 : end[FLAT_WEAPON_GOT];
  const touched = new Set(touch.flat());
  const wt = course.path[Math.max(0, Math.min(course.path.length - 1, wallAt))];
  const far = (t: number): number => Math.max(Math.abs((t % W) - (wt % W)), Math.abs(Math.floor(t / W) - Math.floor(wt / W)));
  const free = soloTourPickups(col, opts.laser === true).filter((p) => ((got >> SOLO_TOUR_WEAPON[p.weapon]) & 1) === 0 && !touched.has(p.tile) && opts.banned?.has(p.tile) !== true);
  if (free.length === 0) return { why: "no weapon pickup that the route does not hold and no tour has touched or given up" };
  const cands = free.sort((a, b) => far(a.tile) - far(b.tile) || a.tile - b.tile).slice(0, SOLO_TOUR_TRIES);

  const left = course.path.length - Math.max(0, wallAt) - SOLO_TOUR_AHEAD;
  let best: SoloTour<S> | null = null;
  let bestDetour = Infinity;
  const whys: string[] = [];
  for (const p of cands) {
    const name = `the ${p.weapon} at ${at(p.tile)}`;
    const sets = [...touch.map((set) => [...set]), [p.tile]];
    const s = build(sets);
    if ("why" in s) {
      whys.push(`${name}: no course (${String(s.why)})`);
      continue;
    }
    const path = s.course.path;
    const via = (s.course.vias ?? []).find((w) => path[w.at] === p.tile);
    if (via === undefined) {
      whys.push(`${name}: no way to its tile`);
      continue;
    }
    let leaves = 0;
    while (leaves < path.length && leaves < course.path.length && path[leaves] === course.path[leaves]) leaves++;
    if (leaves > wallAt + SOLO_TOUR_AHEAD) {
      whys.push(`${name}: behind the wall (its course is the old one up to path ${leaves})`);
      continue;
    }
    const detour = Math.max(0, via.at - leaves);
    if (best !== null && bestDetour <= detour) continue;
    const said = `the pickup tour: ${name}, ${far(p.tile)} tiles from the wall's tile ${at(wt)}: its course leaves the path at ${leaves} and touches the pickup at ${via.at} (path ${course.path.length} -> ${path.length})`;
    const crossAt = Math.max(via.at + 1, path.length - left);
    const cross = left > 0 && crossAt < path.length ? crossAt : -1;
    const lost = soloTourWeaponLost(col, path, via.at, cross >= 0 ? cross : path.length - 1);
    if (lost !== null) {
      whys.push(`${name}: ${lost}`);
      continue;
    }
    best = { touch: sets, source: s, pickup: p, leaves, at: via.at, cross, said };
    bestDetour = detour;
  }
  return best ?? { why: whys.join("; ") };
}

export const SOLO_TOUR_ROCKET_P = 0.05;
export type SoloLocal = { exploreOpts?: NonNullable<SolverOpts["exploreOpts"]>; frozenPass?: boolean; said: string };
export class SoloTourPlan<S extends SoloTourCourse = CourseSource> {
  touch: number[][];
  tours = 0;

  private at = -1;
  private toured = false;

  private readonly banned = new Set<number>();
  private open: { touch: number[][]; at: number; toured: boolean; tile: number; cross: number; sim0: number } | null = null;
  private spent = 0;
  private readonly budget: number;
  private readonly none = new Set<number>();
  private next: SoloTour<S> | null = null;
  private readonly col: Collision;
  private readonly build: (touch: number[][]) => S | { why: string };
  private readonly o: { laser?: boolean; onNone?: (wallAt: number, why: string) => void };
  constructor(col: Collision, build: (touch: number[][]) => S | { why: string }, opts: { touch?: readonly (readonly number[])[]; course?: Pick<Course, "path" | "vias">; laser?: boolean; ticks?: number; scale?: number; onNone?: (wallAt: number, why: string) => void } = {}) {
    this.col = col;
    this.build = build;
    this.o = opts;
    this.budget = (opts.ticks ?? SOLO_TOUR_TICKS) * (opts.scale ?? 1);
    this.touch = (opts.touch ?? []).map((set) => [...set]);

    const lastSet = this.touch[this.touch.length - 1];
    if (lastSet !== undefined && opts.course !== undefined) {
      const path = opts.course.path;
      const via = (opts.course.vias ?? []).filter((w) => lastSet.includes(path[w.at])).pop();
      if (via !== undefined) {
        this.at = via.at;
        this.toured = true;
      }
    }
  }

  turn(course: Pick<Course, "path" | "width">, wall: SoloWallState, route: MapSolution, next: SoloRung | null): string {
    if (this.tours >= SOLO_TOUR_MAX || this.none.has(wall.at) || !soloTourDue(next)) return "";
    const last = route.sections[route.sections.length - 1];
    const reach = last === undefined ? -1 : last.to;
    const no = (why: string): string => {
      this.none.add(wall.at);
      this.o.onNone?.(wall.at, why);
      return "";
    };
    if (reach < this.at) return no(`the route has not reached the last tour's pickup at path ${this.at}`);

    if (this.open !== null && this.open.cross >= 0 && reach >= this.open.cross) this.open = null;
    if (this.open !== null) return no("the tour the run is on has not crossed the wall it was taken at");
    if (this.spent >= this.budget) return no(`the tours' ${(this.budget / 1e6).toFixed(1)}M counted ticks are spent`);
    if (this.touch.length >= COURSE_TOUCH_SETS) return no(`the course has ${this.touch.length} touched sets, as many as a stored recipe holds`);
    const t = soloTourPick(this.col, course, last === undefined ? null : last.endState, Math.max(wall.at, reach), this.touch, this.build, { laser: this.o.laser === true, banned: this.banned });
    if ("why" in t) return no(t.why);
    this.next = t;
    return t.said;
  }

  local(at: number, frozen: boolean): SoloLocal | null {
    if (!this.toured || this.at < 0 || at < this.at) return null;
    return { exploreOpts: { rocketP: SOLO_TOUR_ROCKET_P }, ...(frozen ? { frozenPass: true } : {}), said: `the tour's own: rocket jumps${frozen ? ", the frozen pass" : ""}` };
  }

  get pickupAt(): number {
    return this.at;
  }

  over(sim: number, reach: number): string {
    const o = this.open;
    if (o === null) return "";
    if (o.cross >= 0 && reach >= o.cross) {
      this.open = null;
      return "";
    }
    return this.spent + sim - o.sim0 > this.budget ? `the pickup tour has not crossed the wall it was taken at and the tours' ${(this.budget / 1e6).toFixed(1)}M counted ticks are spent` : "";
  }

  back(sim: number, route: Pick<MapSolution, "complete" | "sections">): boolean {
    const o = this.open;
    if (o === null) return false;
    this.open = null;
    const last = route.sections[route.sections.length - 1];
    if (route.complete || (o.cross >= 0 && last !== undefined && last.to >= o.cross)) return false;
    this.spent += Math.max(0, sim - o.sim0);
    this.banned.add(o.tile);
    this.touch = o.touch;
    this.at = o.at;
    this.toured = o.toured;
    this.none.clear();
    this.next = null;
    return true;
  }

  take(sim = 0): SoloTour<S> | null {
    const t = this.next;
    this.next = null;
    if (t === null) return null;
    this.open = { touch: this.touch, at: this.at, toured: this.toured, tile: t.pickup.tile, cross: t.cross, sim0: sim };
    this.tours++;
    this.toured = true;
    this.touch = t.touch;
    this.at = t.at;
    this.none.clear();
    return t;
  }
}

export type SoloTourLeg<S extends SoloTourCourse> = { source: S; resume: MapSolution | null; prefix: boolean; tour: SoloTour<S> | null };
export type SoloTourEnd<S extends SoloTourCourse> = { sol: MapSolution; source: S; capped: boolean };
export type SoloTourHooks<S extends SoloTourCourse> = { sim?: () => number; capped?: () => boolean; onBack?: (tour: SoloTour<S>, route: MapSolution, to: S) => void };
const tourLeg = <S extends SoloTourCourse>(t: SoloTour<S>, route: MapSolution): SoloTourLeg<S> => ({ source: t.source, resume: route.sections.length > 0 ? { ...route, ladder: undefined } : null, prefix: true, tour: t });
export function* soloTourRun<S extends SoloTourCourse, Y>(plan: SoloTourPlan<S> | null, first: { source: S; resume: MapSolution | null }, walk: (leg: SoloTourLeg<S>) => Generator<Y, MapSolution, void>, hooks: SoloTourHooks<S> = {}): Generator<Y, SoloTourEnd<S>, void> {
  const sim = (): number => hooks.sim?.() ?? 0;
  let leg: SoloTourLeg<S> = { source: first.source, resume: first.resume, prefix: false, tour: null };

  let before: { leg: SoloTourLeg<S>; route: MapSolution; tour: SoloTour<S> } | null = null;
  const asked = plan === null || first.resume === null ? null : plan.take(sim());
  if (asked !== null && first.resume !== null) {
    before = { leg, route: first.resume, tour: asked };
    leg = tourLeg(asked, first.resume);
  }
  for (;;) {
    const sol: MapSolution = yield* walk(leg);
    const next = plan === null ? null : plan.take(sim());
    if (next !== null) {
      before = { leg, route: sol, tour: next };
      leg = tourLeg(next, sol);
      continue;
    }
    if (plan === null || before === null || !plan.back(sim(), sol)) return { sol, source: leg.source, capped: false };
    const b: { leg: SoloTourLeg<S>; route: MapSolution; tour: SoloTour<S> } = before;
    before = null;
    hooks.onBack?.(b.tour, sol, b.leg.source);
    if (hooks.capped?.() === true) return { sol: b.route, source: b.leg.source, capped: true };

    leg = { source: b.leg.source, resume: b.route.sections.length > 0 ? b.route : b.leg.resume, prefix: b.leg.prefix, tour: null };
  }
}

export function soloPastWall(along: ArrayLike<number>, tiles: number): (at: number, wallAt: number) => boolean {
  if (!(tiles > 0)) return (a, w) => a > w;
  return (a, w) => a > w && (along[a] ?? Infinity) - (along[w] ?? 0) >= tiles;
}

export type SoloTally = Record<SoloRungName, { runs: number; ticks: number; crossed: number; skipped: number }>;
export function newSoloTally(): SoloTally {
  const one = (): SoloTally[SoloRungName] => ({ runs: 0, ticks: 0, crossed: 0, skipped: 0 });
  return { plain: one(), explore: one(), look2: one(), fly: one(), carry: one(), far: one(), short: one() };
}

export function soloTallyText(tally: SoloTally, ladder: readonly SoloRung[] = SOLO_LADDER): string {
  return ladder
    .map((r) => {
      const t = tally[r.name];
      return `${r.name} ${t.crossed}/${t.runs} ${(t.ticks / 1e6).toFixed(2)}M${t.skipped > 0 ? ` skipped ${t.skipped}` : ""}`;
    })
    .join(", ");
}
