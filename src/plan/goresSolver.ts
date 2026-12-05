import { float32 } from "../core/float.ts";
import { HOOK_FLYING, HOOK_GRABBED, HOOK_IDLE } from "../core/characterCore.ts";
import type { CharacterCore } from "../core/characterCore.ts";
import { WEAPON_GRENADE, WEAPON_LASER, WEAPON_SHOTGUN, emptyInput } from "../core/types.ts";
import type { Collision } from "../core/collision.ts";
import { clockDependent, clockworkFull, clockworkOf } from "../core/clockwork.ts";
import { FLAT_ALIVE, FLAT_FREEZE_LEFT, FLAT_HOOK_STATE, FLAT_HOOK_X, FLAT_HOOK_Y, FLAT_JETPACK, FLAT_JUMPED, FLAT_POS_X, FLAT_POS_Y, FLAT_STRIDE, FLAT_VEL_X, FLAT_VEL_Y, FLAT_WEAPON, FLAT_WEAPON_GOT, SimWorld, flatStrideOf, gunCountOf, ninjaFlatOffsetOf } from "../core/world.ts";
import type { Section } from "./goresCourse.ts";
import { GRACE_TICKS, JITTER_COPIES, freezeOkFor, jitterHolds, judgeStates, loopsOnLoneExits } from "./goresJudge.ts";
import { JOIN_POS_PX, JOIN_VEL_PX, PHYSICS_VERSION, SHOTS_VERSION, SOLUTION_VERSION, clockBaseMismatch, clockOutMismatch, courseRecipe, shotsRefusal, goresCourseHash, isPreNinjaRoute, joined, raceCourseHash, sectionsWithStates, solutionMismatch, stateGap, stitch } from "./goresMap.ts";
import type { CourseSource, MapSolution, SolvedSection, SolverEvent, SolverOpts, Stitched } from "./goresMap.ts";
import { cutRoute, firstCrossing } from "./goresSolve.ts";
import type { Solved } from "./goresSolve.ts";
import { acceptProgram, solveSectionGen } from "./goresSolveGen.ts";
import { LAUNCH_SPAN_TILES, anchoredAlong, anchorlessSpans, launchCut } from "./launch.ts";
import { SWING_RUNUP_TILES, SWING_SPAN_TILES, swingCut, swingGen, swingSpans, throwAnchoredAlong } from "./swing.ts";
import { WEAPON_NEAR_TILES } from "./raceCourse.ts";
import { runupGen } from "./runup.ts";
import type { RunupResult, RunupSeed } from "./runup.ts";
import type { SolveGenOpts, SolveMany } from "./goresSolveGen.ts";
import { SOUND_TICKS, continuationOf, exploreSectionGen, soundState } from "./soloExplore.ts";
import type { ExploreSectionOpts, ExploredSection } from "./soloExplore.ts";
import { ARM_FLAG, DEFAULT_SEARCH, FIRE_FLAG, MACRO_TICKS, MACRO_WAIT, NINJA_KEY_FIELDS, PathSearcher, decodeMacro, encodeMacro, laserTilesOf, macroInput, ninjaKeyInto, replayProgram, shotLiveMask, shotgunTilesOf, weaponTilesOf } from "./pathfind.ts";
import type { PathGoal, PathSearchOpts, Route } from "./pathfind.ts";
import type { SwingOpts } from "./swing.ts";

export const DEFAULT_SOLVER_OPTS: SolverOpts = { cutEvery: [24, 16, 32, 12], search: {}, lookahead: 1, keep: 4, retryGrowth: 4, maxLevels: 5, maxBack: 6, fieldV: DEFAULT_SEARCH.v, momentumFirst: true, handoff: true };

export { POLISH_PASSES } from "./goresMap.ts";

export const DRILL_SEARCH: Partial<PathSearchOpts> = { maxExpansions: 40_000, improveExpansions: 4_000, maxNodes: DEFAULT_SEARCH.maxNodes, timeLimitMs: Number.POSITIVE_INFINITY };

export const MAX_NODES = 1_200_000;

export const STALL_FACTOR = 2;

export const ATTEMPTS_PER_SECTION = 40;

export const STALL_SIM_TICKS = 150_000_000;

export const FIELDV_LEVELS = 2;

export const SPEED_FIELD_CAP = 32;
export const SPEED_FIELD_STEP = 4;

export const CHEAP_LEVELS = 2;

export const WALL_STARTS = 8;

export const MOMENTUM_LEVEL = CHEAP_LEVELS + 2;

const GREEDY: Partial<PathSearchOpts> = { w: 1.5 };
const PROGRESS: Partial<PathSearchOpts> = { w: 2, anchorOrder: "progress" };
const JUMPING: Partial<PathSearchOpts> = { w: 1.5, anchorOrder: "progress", throwJump: true };

export const MOMENTUM_CAP = 64;
const MOMENTUM: Partial<PathSearchOpts> = { ...JUMPING, halfStep: true, bucketCap: MOMENTUM_CAP };
const MORE_THROWS: Partial<PathSearchOpts> = { ...JUMPING, maxAnchors: 9 };
export const PERSONALITIES: readonly { search: Partial<PathSearchOpts>; lookahead?: number }[] = [
  { search: GREEDY },
  { search: PROGRESS },
  { search: JUMPING },
  { search: MOMENTUM },
  { search: MORE_THROWS },
  { search: MORE_THROWS, lookahead: 2 },
  { search: MORE_THROWS, lookahead: 0 },
];
if (PERSONALITIES[MOMENTUM_LEVEL - 1].search !== MOMENTUM) throw new Error("goresSolver: PERSONALITIES[MOMENTUM_LEVEL - 1] is not MOMENTUM");

export const EXPLORE_TICKS = 10_000_000;
export const EXPLORE_STARTS = 3;
export const EXPLORE_RANGE_BATCHES = 9;

export const SHIELD_NEAR_TILES = WEAPON_NEAR_TILES;
export const EXPLORE_LEVEL = CHEAP_LEVELS;

export const EXPLORE_ENDS_PER_KEEP = 2;

export const CARRY_AHEAD = 2;
export const CARRY_STARTS = 3;
const CARRY_CELLS = 1_500_000;
const CARRY_SEARCH = { energy: true, eliteGain: 24, fineLedge: 4, rehook: true, letOrder: "field", order: "goal", halfLet: true } as const;

export const RUNUP_AHEAD = 0;
export const RUNUP_BACK = 6;
export const RUNUP_STARTS = 3;

export type SectionSolver = (col: Collision, source: CourseSource, sections: readonly Section[], k: number, start: Float64Array, o: SolveGenOpts) => Generator<number, SolveMany, void>;

export type SectionExplorer = (col: Collision, source: CourseSource, sections: readonly Section[], k: number, start: Float64Array, o: ExploreSectionOpts) => Generator<number, ExploredSection, void>;

export type SectionCarrier = (col: Collision, goal: PathGoal, start: Float64Array, o: SwingOpts) => Generator<number, Route[], void>;
export type MapSolverOpts = Partial<SolverOpts> & { solveFn?: SectionSolver; exploreFn?: SectionExplorer; carryFn?: SectionCarrier };

type Frame = {
  start: Float64Array;
  startKey: string;
  level: number;
  cands: SolvedSection[] | null;
  next: number;

  quick: boolean;

  outOfStates: boolean;
  chosen: SolvedSection | null;

  redone: boolean;

  jumpingLeft: boolean;

  found: boolean;
  explored: boolean;
  exploredFound: boolean;

  sound?: boolean;

  lookedBack: boolean;

  armedQuick?: boolean;

  armedRunUp?: "due" | "done";

  chain: Chain | null;
  chainPending: boolean;
};

type Chain = { codes: readonly number[]; edgeTicks: readonly number[]; at: number; left: number };

export function programUpTo(codes: readonly number[], edgeTicks: readonly number[], at: number): { codes: number[]; edgeTicks: number[] } {
  const out: { codes: number[]; edgeTicks: number[] } = { codes: [], edgeTicks: [] };
  let t = 0;
  for (let e = 0; e < codes.length && t < at; e++) {
    const n = Math.min(edgeTicks[e], at - t);
    out.codes.push(codes[e]);
    out.edgeTicks.push(n);
    t += n;
  }
  return out;
}

export function programFrom(codes: readonly number[], edgeTicks: readonly number[], at: number, idleAt = false): { codes: number[]; edgeTicks: number[] } | null {
  const out = { codes: [] as number[], edgeTicks: [] as number[] };
  let t = 0;
  for (let e = 0; e < codes.length; e++) {
    const len = edgeTicks[e];
    if (t + len <= at) {
      t += len;
      continue;
    }
    const into = at - t;
    if (into > 0) {
      if (into % 2 === 1) return null;
      const m = codes[e] >= 0 && (codes[e] & (FIRE_FLAG | ARM_FLAG)) === 0 ? decodeMacro(codes[e]) : null;
      const rethrow = into === 2 && idleAt && m !== null && m.hook === 2;
      out.codes.push(codes[e] < 0 ? codes[e] : rethrow && m !== null ? encodeMacro({ ...m, jump: 0 }) : continuationOf(codes[e]));
      out.edgeTicks.push(len - into);
    } else {
      out.codes.push(codes[e]);
      out.edgeTicks.push(len);
    }
    t += len;
  }
  return out.codes.length === 0 ? null : out;
}

type Searched = { built: SolvedSection[]; quick: boolean; exhausted: boolean; sim: number };

type SegmentEnd = { kind: "finished" } | { kind: "healed" } | { kind: "exhausted"; deepest: number };

const NINJA_KEY_SCRATCH = new Int32Array(NINJA_KEY_FIELDS);

export function startKeyOf(sec: Section, st: Float64Array, ninjaAt: number): string {
  return `${sec.from}-${sec.to}|${stateKeyOf(st, true, ninjaAt)}`;
}

export function stateKeyOf(st: Float64Array, weapons = false, ninjaAt = -1): string {
  const hs = st[FLAT_HOOK_STATE];
  const rope = hs === HOOK_GRABBED ? 2 : hs === HOOK_FLYING ? 1 : 0;
  const anchor = rope === 2 ? `${st[FLAT_HOOK_X] >> 5}:${st[FLAT_HOOK_Y] >> 5}` : "";
  const left = st[FLAT_FREEZE_LEFT];
  const freeze = left > 0 ? Math.min(7, 1 + (left >> 5)) : 0;
  return [Math.floor(st[FLAT_POS_X] / 8), Math.floor(st[FLAT_POS_Y] / 8), Math.round(st[FLAT_VEL_X]), Math.round(st[FLAT_VEL_Y] / 1.5), rope, anchor, st[FLAT_JUMPED] & 3, freeze, ...(weapons ? [st[FLAT_WEAPON_GOT], st[FLAT_JETPACK], st[FLAT_WEAPON], ...(ninjaAt >= 0 ? ninjaKeyOf(st, ninjaAt) : [])] : [])].join(",");
}

function ninjaKeyOf(st: Float64Array, ninjaAt: number): number[] {
  ninjaKeyInto(st, 0, ninjaAt, NINJA_KEY_SCRATCH);
  return Array.from(NINJA_KEY_SCRATCH);
}

const deadId = (every: number, sec: Section, key: string): string => `${every}|${sec.from}-${sec.to}|${key}`;

const rangeId = (every: number, sec: Section): string => `${every}|${sec.from}-${sec.to}`;

const reachOf = (path: readonly SolvedSection[]): number => (path.length === 0 ? -1 : path[path.length - 1].to);

const firesIn = (x: { codes: readonly number[] }): boolean => x.codes.some((c) => c >= 0 && (c & (FIRE_FLAG | ARM_FLAG)) !== 0);

export function prefixOnCourse(col: Collision, source: CourseSource, sol: MapSolution): { sections: SolvedSection[]; why: string } {
  const course = source.course;
  const last = course.path.length - 1;
  const S = flatStrideOf(col);
  const forced = source.cut(1_000_000, 0);
  const sim = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
  sim.addTee(0, { x: 0, y: 0 });
  const kept: SolvedSection[] = [];
  for (let i = 0; i < sol.sections.length; i++) {
    const s = sol.sections[i];
    const stop = (why: string): { sections: SolvedSection[]; why: string } => ({ sections: kept, why: `section ${i} ${s.from}-${s.to}: ${why}` });
    if (s.from < 0 || s.from > s.to || s.to > last) return stop("off this course's path");
    if (s.startState.length !== S || s.endState.length !== S) return stop("its states are not this map's length");
    if (i === 0 && (forced.length === 0 || s.from !== forced[0].from)) return stop("the route does not begin at this course's first section");
    if (i > 0) {
      const before = kept[i - 1];
      if (s.from !== before.to) return stop("not joined to the section before");
      for (let j = 0; j < S; j++) if (!(s.startState[j] === before.endState[j])) return stop("its start is not the section before's end");
    }
    const f = forced.find((x) => x.from <= s.from && s.to <= x.to);
    if (f === undefined) return stop("a forced cut of this course lies inside it");

    if ((course.vias ?? []).some((w) => w.passTo !== undefined && ((s.from <= w.at && w.at < s.to && s.to < w.passTo) || (w.at < s.from && s.from < w.passTo)))) return stop("it splits a timed button's pass through its door");
    if ((f.tele === true || s.tele === true) && (f.tele !== true || s.tele !== true || f.from !== s.from || f.to !== s.to)) return stop("not this course's teleport section");
    const live = shotLiveMask(s.codes, s.edgeTicks);
    const r = replayProgram(sim, s.startState, s.codes, s.edgeTicks, live);
    if (r.ticks !== s.ticks) return stop(`its program replays ${r.ticks} ticks, it stores ${s.ticks}`);
    for (let j = 0; j < S; j++) if (!(r.states[r.ticks * S + j] === s.endState[j])) return stop("its program does not replay to its stored end");
    const sec: Section = { idx: i, label: `p${i}`, from: s.from, to: s.to, tiles: course.along[s.to] - course.along[s.from], ...(f.tele === true ? { tele: true as const } : {}) };
    const goal = source.goal(sec);
    const route: Route = { ...r, expanded: 0, nodes: 0, ms: 0, simTicks: r.ticks };
    const fc = firstCrossing(col, goal, route, live);
    if (fc < 0) return stop(`its replay never meets this course's goal at path ${s.to}`);
    const frozenThere = r.states[fc * S + FLAT_FREEZE_LEFT] > 0;
    if (fc < r.ticks - 1 && !frozenThere) return stop(`its replay meets this course's goal ${r.ticks - fc} ticks before its end`);

    if (fc < r.ticks - 1) {
      if (r.states[r.ticks * S + FLAT_FREEZE_LEFT] > 0) return stop("it ends frozen");
      let t = 0;
      for (let e = 0; e < s.codes.length; e++) {
        if (t >= fc && s.codes[e] !== MACRO_WAIT) return stop("after its frozen crossing it plays more than the thaw's wait");
        t += s.edgeTicks[e];
      }
    }
    kept.push(s);
  }
  return { sections: kept, why: "every section" };
}

export class MapSolver {
  private readonly col: Collision;
  private readonly source: CourseSource;
  private readonly opts: SolverOpts;
  private readonly solveFn: SectionSolver;

  private readonly exploreFn: SectionExplorer;
  private readonly carryFn: SectionCarrier;
  private readonly explores = new Map<string, number>();
  private readonly rangeBatches = new Map<string, number>();

  private readonly backLooked = new Set<string>();

  private readonly backDeaths = new Map<string, number>();
  private readonly chainOf = new WeakMap<SolvedSection, Chain>();

  private softChain: { codes: number[]; edgeTicks: number[]; base: number; to: number } | null = null;
  private readonly wallRanges = new Set<string>();

  private soundWorld: SimWorld | null = null;
  private readonly soundOf = new WeakMap<SolvedSection, boolean>();
  private soundRolled = 0;
  private readonly baseSearch: Partial<PathSearchOpts>;

  private readonly weaponLevel: boolean;

  private readonly ninjaAt: number;

  private readonly openAt: ReadonlySet<string>;

  private readonly plasma: boolean;
  plasmaRejected = 0;

  private readonly loops: number;

  private readonly launch: number;
  private spans: [number, number][] | null = null;

  private readonly swing: number;
  private swingSpans: [number, number][] | null = null;

  private readonly carry: number;
  private readonly carried = new Set<string>();
  private readonly carries = new Map<number, number>();

  private readonly runup: number;
  private readonly ranUp = new Set<string>();
  private readonly runups = new Map<number, number>();

  private readonly longShot: boolean;

  private weaponsOn = false;
  private readonly resume: MapSolution | null;
  private readonly gate: () => void;
  private readonly events: SolverEvent[] = [];

  private settled: SolvedSection[] = [];

  private announced: SolvedSection[] = [];

  private best: SolvedSection[] = [];
  private attempts = 0;
  private totalSections = 0;
  private readonly dead = new Set<string>();

  constructor(col: Collision, source: CourseSource, opts: MapSolverOpts = {}, resume: MapSolution | null = null, gate: () => void = () => {}) {

    if (!float32) throw new Error("the gores solver needs the float physics: setFloat32(true) (core/float.ts)");
    this.col = col;
    this.source = source;
    this.gate = gate;
    this.resume = resume;
    const { solveFn, exploreFn, carryFn, ...given } = opts;
    this.solveFn = solveFn ?? solveSectionGen;
    this.exploreFn = exploreFn ?? exploreSectionGen;
    this.carryFn = carryFn ?? swingGen;
    const defined = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as Partial<SolverOpts>;
    this.opts = { ...DEFAULT_SOLVER_OPTS, ...defined };

    this.opts.cutEvery = this.opts.cutEvery.filter((e) => Number.isInteger(e) && e >= 4);
    if (this.opts.cutEvery.length === 0) this.opts.cutEvery = DEFAULT_SOLVER_OPTS.cutEvery;
    this.opts.keep = Math.max(1, Math.floor(this.opts.keep));
    this.opts.maxLevels = Math.max(1, Math.floor(this.opts.maxLevels));
    this.opts.maxBack = Math.max(0, Math.floor(this.opts.maxBack));

    if (source.kind === "race") this.opts.momentumFirst = false;

    if (source.kind === "race" && defined.handoff === undefined) this.opts.handoff = false;
    this.baseSearch = { ...DRILL_SEARCH, ...source.search, ...this.opts.search };
    this.weaponLevel = source.kind === "race" && source.weapons === true;
    this.ninjaAt = ninjaFlatOffsetOf(col);
    this.openAt = new Set(this.opts.openAt ?? []);
    this.plasma = gunCountOf(col) > 0;
    this.loops = source.kind === "race" ? Math.max(0, Math.floor(this.opts.teleLoops ?? 0)) : 0;
    this.launch = source.kind === "race" ? Math.max(0, Math.floor(this.opts.launch ?? 0)) : 0;
    this.swing = source.kind === "race" ? Math.max(0, Math.floor(this.opts.swing ?? 0)) : 0;
    this.carry = source.kind === "race" ? Math.max(0, Math.floor(this.opts.carry ?? 0)) : 0;
    this.runup = source.kind === "race" ? Math.max(0, Math.floor(this.opts.runup ?? 0)) : 0;

    this.longShot = this.runup > 0 && this.weaponLevel && this.opts.runupOpts?.longShot === true;
  }

  takeEvents(): SolverEvent[] {
    return this.events.splice(0, this.events.length);
  }

  get reach(): number {
    return reachOf(this.best);
  }

  get bestRoute(): readonly SolvedSection[] {
    return this.best;
  }

  *run(): Generator<number, MapSolution, void> {
    const lastPath = this.source.course.path.length - 1;
    this.adoptResume();
    let cutIx = 0;

    let healTo: number | null = null;
    let failure = "";
    while (!(this.settled.length > 0 && this.settled[this.settled.length - 1].to >= lastPath)) {
      const end: SegmentEnd = yield* this.segment(cutIx, healTo);
      if (end.kind === "finished") break;
      if (this.attempts > ATTEMPTS_PER_SECTION * Math.max(1, this.totalSections)) {
        failure = `gave up after ${this.attempts} searches (course tile ${reachOf(this.best)} of ${lastPath}): kept the verified prefix`;
        break;
      }
      if (end.kind === "healed") {
        cutIx = 0;
        healTo = null;
        this.progress(this.settled.length, 0, `past the dead end, back to cuts of ${this.opts.cutEvery[0]} tiles`);
        continue;
      }
      healTo = Math.max(healTo ?? -1, end.deepest);
      if (cutIx + 1 < this.opts.cutEvery.length) {
        cutIx++;
        this.progress(this.settled.length, 0, `backing up is used up at section ${this.settled.length}: re-cutting every ${this.opts.cutEvery[cutIx]} tiles`);
        continue;
      }
      failure = `no cut passes beyond section ${this.settled.length} (course tile ${end.deepest} of ${lastPath}): kept the verified prefix`;
      break;
    }
    return this.finish(failure);
  }

  stop(why: string): MapSolution {
    return this.finish(why);
  }

  private finish(failure: string): MapSolution {
    const lastPath = this.source.course.path.length - 1;
    const path = reachOf(this.best) >= reachOf(this.settled) ? this.best : this.settled;
    const complete = path.length > 0 && path[path.length - 1].to >= lastPath;
    this.announce(path);
    const clock = clockworkOf(this.col);
    const sol: MapSolution = {
      version: SOLUTION_VERSION,
      physicsVersion: PHYSICS_VERSION,
      ...(this.source.kind === "race" ? { kind: "race" as const, courseHash: raceCourseHash(this.source.course), ...courseRecipe(this.source.course) } : { courseHash: goresCourseHash(this.source.course) }),
      key: "",

      ...(clock !== null ? { clockBase: clock.base } : {}),

      ...(clockDependent(this.col) ? { clockOut: !clockworkFull } : {}),
      cutEvery: this.opts.cutEvery[0],
      sections: path.slice(),
      solvedPrefix: path.length,
      total: Math.max(path.length, this.totalSections),
      complete,
      bestTicks: path.reduce((a, s) => a + s.ticks, 0),
      attempts: this.attempts,

      shots: SHOTS_VERSION,
    };
    if (complete) this.events.push({ t: "done", sol });
    else this.events.push({ t: "failed", why: failure === "" ? "the route stops before the finish" : failure });
    return sol;
  }

  private announce(path: readonly SolvedSection[]): void {
    let i = 0;
    while (i < this.announced.length && i < path.length && this.announced[i] === path[i]) i++;
    for (let j = i; j < path.length; j++) this.events.push({ t: "section", idx: j, sec: path[j] });
    this.announced = path.slice();
  }

  private progress(section: number, level: number, note: string): void {
    this.events.push({ t: "progress", done: this.best.length, total: Math.max(this.best.length, this.totalSections), section, level, note });
  }

  private adoptResume(): void {
    const S = flatStrideOf(this.col);
    let r = this.resume;
    if (r === null || r.physicsVersion !== PHYSICS_VERSION || r.version !== SOLUTION_VERSION || r.sections.length === 0) return;

    const clockWhy = clockBaseMismatch(r, this.col);
    if (clockWhy !== null) {
      this.progress(0, 0, `stored route refused: ${clockWhy}: starting over`);
      return;
    }

    const outWhy = clockOutMismatch(r, this.col, clockworkFull);
    if (outWhy !== null) {
      this.progress(0, 0, `stored route refused: ${outWhy}: starting over`);
      return;
    }

    const shotsWhy = shotsRefusal(r);
    if (shotsWhy !== null) {
      this.progress(0, 0, `stored route refused: ${shotsWhy}: starting over`);
      return;
    }

    const why = solutionMismatch(r, this.source);
    let prefixed = false;
    if (why !== null) {
      const race = this.source.kind === "race" && (r.kind ?? "gores") === "race";

      const kept = race && this.opts.resumePrefix === true ? prefixOnCourse(this.col, this.source, r) : null;
      if (kept === null || kept.sections.length === 0) {
        if (race) this.progress(0, 0, `${why}: starting over${kept !== null ? ` (no section of it is this course's: ${kept.why})` : ""}`);
        return;
      }
      this.progress(0, 0, `${why}: ${kept.sections.length} of its ${r.sections.length} sections are this course's, to be resumed (then ${kept.why})`);
      r = { ...r, sections: kept.sections, solvedPrefix: kept.sections.length, complete: false, courseHash: raceCourseHash(this.source.course) };

      delete r.recipe;
      delete r.touch;
      Object.assign(r, courseRecipe(this.source.course));
      prefixed = true;
    }
    const secs = r.sections;

    const older = isPreNinjaRoute(this.col, secs, 1);
    const odd = older ? undefined : secs.find((x) => x.startState.length !== S || x.endState.length !== S);
    if (odd !== undefined) {
      this.progress(0, 0, `stored route refused: its states take ${odd.startState.length} / ${odd.endState.length} numbers, this map's take ${S}: starting over`);
      return;
    }

    if (!this.weaponLevel && secs.some((x) => firesIn(x))) return;
    const lastPath = this.source.course.path.length - 1;
    let tape: Stitched;
    try {
      for (let i = 0; i < secs.length; i++) {
        const s = secs[i];
        if (s.idx !== i || (!older && (s.startState.length !== S || s.endState.length !== S)) || s.from > s.to || s.to > lastPath) return;
        if (i > 0 && joined(secs[i - 1], s)) {
          const g = stateGap(secs[i - 1].endState, s.startState);
          if (g.pos > JOIN_POS_PX || g.vel > JOIN_VEL_PX) return;
        }
        if (i > 0 && s.from < secs[i - 1].to) return;
      }

      const first = this.source.cut(this.opts.cutEvery[0], 0)[0];
      if (first === undefined || secs[0].from !== first.from) return;
      const g = stateGap(this.source.spawn, secs[0].startState);
      if (g.pos > JOIN_POS_PX || g.vel > JOIN_VEL_PX) return;

      tape = stitch(this.col, r, older ? this.source.spawn : undefined);
    } catch {
      return;
    }
    const own = (older ? sectionsWithStates(secs, tape.states, tape.gateAt, S) : secs).map((x) => ({ ...x, startState: x.startState.slice(), endState: x.endState.slice() }));

    if (tape.endOverflow === true && own[own.length - 1].to < lastPath) {
      own.pop();
      this.progress(own.length, 0, `the stored route's last section ends with more plasma bullets in flight than its state keeps: resumed without it`);
      if (own.length === 0) return;
    }

    const soft = Math.max(0, Math.min(own.length - (prefixed ? 1 : 0), Math.max(Math.floor(this.opts.resumeSoft ?? 0), prefixed ? this.opts.maxBack : 0)));
    this.settled = own.slice(0, own.length - soft);
    if (soft > 0) {
      const tail = own.slice(own.length - soft);
      this.softChain = { codes: tail.flatMap((x) => x.codes), edgeTicks: tail.flatMap((x) => x.edgeTicks), base: this.settled.length, to: tail[tail.length - 1].to };
      this.progress(own.length, 0, `the last ${soft} resumed sections (path ${tail[0].from}-${this.softChain.to}) are not settled: their play goes first`);
    }
    this.best = own.slice();
    this.announced = own.slice();

    if (this.weaponLevel && own.some((x) => this.latches(x))) this.weaponsOn = true;
    this.totalSections = Math.max(r.total, secs.length);
    this.progress(own.length, 0, `resumed with ${own.length} sections`);
  }

  private newFrame(start: Float64Array, sec: Section): Frame {
    const level = this.openAt.size > 0 && this.openAt.has(startKeyOf(sec, start, this.ninjaAt)) ? this.exploreLevel() : 0;
    return { start, startKey: stateKeyOf(start, this.weaponLevel, this.ninjaAt), level, cands: null, next: 0, quick: false, outOfStates: true, chosen: null, redone: false, jumpingLeft: false, found: false, explored: false, exploredFound: false, lookedBack: false, chain: null, chainPending: false };
  }

  private *segment(cutIx: number, healTo: number | null): Generator<number, SegmentEnd, void> {
    const baseCount = this.settled.length;
    const base = baseCount === 0 ? null : this.settled[baseCount - 1];
    const basePath = base === null ? 0 : base.to;
    const baseState = base === null ? this.source.spawn : base.endState;
    const every = this.opts.cutEvery[cutIx];
    const sections = this.cutOf(every, basePath);

    let stalled = 0;
    let stalledSim = 0;
    const stallCap = STALL_FACTOR * this.opts.keep * this.levelCount() * (this.opts.maxBack + 1);
    this.totalSections = baseCount + sections.length;
    if (sections.length === 0) return { kind: "exhausted", deepest: basePath };
    const frames: Frame[] = [this.newFrame(baseState, sections[0])];

    const soft = this.softChain;

    if (soft !== null && baseCount === soft.base) frames[0].chain = { codes: soft.codes, edgeTicks: soft.edgeTicks, at: 0, left: Math.max(1, sections.filter((x) => x.from < soft.to).length) };

    const walled = new Map<number, number>();

    let settledIn = 0;
    let deepest = 0;
    let k = 0;
    for (;;) {
      const fr = frames[k];

      if (fr.cands === null && fr.chain !== null) {
        const piece = this.chainPiece(fr, sections, k, baseCount + k);
        fr.chain = null;
        stalledSim += piece.sim;
        if (piece.sim > 0) {
          this.gate();
          yield piece.sim;
        }

        if (piece.made !== null && this.weaponLevel && this.latches(piece.made)) this.weaponsOn = true;
        if (piece.made !== null) {
          fr.cands = [piece.made];
          fr.next = 0;
          fr.chainPending = true;
          this.progress(baseCount + k, fr.level, `section ${baseCount + k}: the proven play goes on through it (${piece.made.ticks} ticks)`);
        } else this.progress(baseCount + k, fr.level, `section ${baseCount + k}: the proven play's piece is not kept (${piece.why})`);
      }
      if (fr.cands === null) {
        if (++stalled > stallCap || stalledSim > STALL_SIM_TICKS) return { kind: "exhausted", deepest: sections[deepest].to };
        const work = this.solveFrame(fr, sections, k, baseCount + k);
        for (;;) {
          const r = work.next();
          if (r.done === true) break;
          stalledSim += r.value;
          yield r.value;
        }

        stalledSim = Math.max(0, stalledSim - this.refund);
        this.refund = 0;
      }
      const cands = fr.cands as SolvedSection[];
      let pick: SolvedSection | null = null;
      while (fr.next < cands.length) {
        const c = cands[fr.next++];
        if (k + 1 < sections.length && this.dead.has(deadId(every, sections[k + 1], stateKeyOf(c.endState, this.weaponLevel, this.ninjaAt)))) continue;
        pick = c;
        break;
      }
      if (pick !== null) {
        fr.chosen = pick;
        walled.delete(k);
        const path = this.settled.concat(frames.slice(settledIn, k + 1).map((f) => f.chosen as SolvedSection));

        if (k + 1 === sections.length || reachOf(path) > reachOf(this.best)) this.best = path;

        this.progress(baseCount + k, fr.level, `solved ${this.best.length} of ${Math.max(this.best.length, this.totalSections)} sections`);
        this.announce(path);
        if (k + 1 === sections.length) return { kind: "finished" };
        frames.push(this.newFrame(pick.endState, sections[k + 1]));

        const chain = this.chainOf.get(pick);
        if (chain !== undefined) frames[frames.length - 1].chain = chain;
        k++;
        if (k > deepest) {
          deepest = k;
          stalled = 0;
          stalledSim = 0;
          const floor = Math.max(0, deepest - this.opts.maxBack);
          while (settledIn < floor) this.settled.push(frames[settledIn++].chosen as SolvedSection);
        }
        if (healTo !== null && this.settled.length > baseCount && this.settled[this.settled.length - 1].to > healTo) return { kind: "healed" };
        continue;
      }

      if (fr.chainPending) {
        fr.chainPending = false;
        fr.cands = null;
        fr.next = 0;
        continue;
      }

      const before = k > 0 && k - 1 >= settledIn ? frames[k - 1] : null;
      if (this.opts.handoff === true && fr.level === 0 && fr.armedRunUp !== "done" && (fr.cands as SolvedSection[]).length === 0 && before !== null && this.handoffFor(before, sections[k - 1], sections[k])) {
        before.redone = true;
        this.progress(baseCount + k - 1, MOMENTUM_LEVEL, `section ${baseCount + k}: no way on from section ${baseCount + k - 1}'s end: searching section ${baseCount + k - 1} again with its look at the momentum personality`);
        this.attempts++;
        stalled++;
        const work = this.searchFrame(before, sections, k - 1, baseCount + k - 1, MOMENTUM_LEVEL, true, 1);
        let again: Searched;
        for (;;) {
          const r = work.next();
          if (r.done === true) {
            again = r.value;
            break;
          }
          stalledSim += r.value;
          yield r.value;
        }

        let fresh = again.built;

        if (!fresh.some((c) => c.ahead > 0) && !(this.opts.momentumFirst !== true && before.level === MOMENTUM_LEVEL - 1 && this.levelOptions(MOMENTUM_LEVEL - 1, false, true).lookahead >= 1)) {
          this.progress(baseCount + k - 1, MOMENTUM_LEVEL - 1, `section ${baseCount + k - 1}: no program that looks through at the momentum personality, searching again with its look at the jumping one`);
          this.attempts++;
          stalled++;
          const jumping = this.searchFrame(before, sections, k - 1, baseCount + k - 1, MOMENTUM_LEVEL - 1, false, 1, true);
          for (;;) {
            const r = jumping.next();
            if (r.done === true) {
              fresh = fresh.concat(r.value.built);
              break;
            }
            stalledSim += r.value;
            yield r.value;
          }

          fresh = fresh.filter((c) => c.ahead > 0).concat(fresh.filter((c) => c.ahead === 0));
        }

        fresh = this.soundFirst(fresh, false);
        stalledSim += yield* this.rolledWork();
        if (fresh.length > 0) {
          before.found = true;

          const old = before.cands as SolvedSection[];
          before.cands = old.slice(0, before.next).concat(fresh, old.slice(before.next));
          frames.pop();
          k--;
          continue;
        }
      }

      if (fr.jumpingLeft) {
        fr.jumpingLeft = false;
        this.attempts++;
        stalled++;
        this.progress(baseCount + k, fr.level, `section ${baseCount + k}: searching again at level ${fr.level} without the momentum personality`);
        const work = this.searchFrame(fr, sections, k, baseCount + k, fr.level, false, 0);
        let more: Searched;
        for (;;) {
          const r = work.next();
          if (r.done === true) {
            more = r.value;
            break;
          }
          stalledSim += r.value;
          yield r.value;
        }
        fr.cands = this.soundFirst(rankBuilt(more.built, this.source.recValue), k + 1 === sections.length);
        fr.next = 0;
        if (more.built.length > 0) fr.found = true;
        stalledSim += yield* this.rolledWork();
        continue;
      }

      const due = this.exploreDue(fr, every, sections[k], k - 1 >= settledIn);

      stalledSim += yield* this.rolledWork();
      let exploredNothing = false;
      if (due) {
        fr.explored = true;
        this.attempts++;
        stalled++;
        const work = this.exploreFrame(fr, sections, k, baseCount + k, every);
        let made: SolvedSection[];
        for (;;) {
          const r = work.next();
          if (r.done === true) {
            made = r.value;
            break;
          }
          stalledSim += r.value;
          yield r.value;
        }
        if (made.length > 0) {
          fr.exploredFound = true;
          fr.cands = made;
          fr.next = 0;
          continue;
        }
        exploredNothing = true;
      }

      const doomed = !fr.quick && !fr.found && k - 1 >= settledIn && fr.level >= this.exploreLevel() && this.soundOn() && !this.weaponsAhead(fr, sections[k]) && !this.startSound(fr);
      if (doomed) this.progress(baseCount + k, fr.level, `section ${baseCount + k}: no program up to level ${fr.level} from a start the tee does not live on from: given up`);
      stalledSim += yield* this.rolledWork();

      if (this.opts.explore === true && (this.opts.exploreBack ?? 0) > 0 && !fr.lookedBack && !fr.quick && !fr.found && (exploredNothing || doomed)) {
        fr.lookedBack = true;
        const back = this.lookBack(frames, sections, k, settledIn, baseCount, every);
        let at: { at: number; batches: number };
        for (;;) {
          const r = back.next();
          if (r.done === true) {
            at = r.value;
            break;
          }
          stalledSim += r.value;
          yield r.value;
        }
        stalled += at.batches;
        if (at.at >= 0) {

          if (doomed || fr.level + 1 >= this.levelsOf(fr)) this.dead.add(deadId(every, sections[k], fr.startKey));
          frames.length = at.at + 1;
          k = at.at;
          continue;
        }
      }

      if (!fr.quick && !doomed && fr.level + 1 < this.levelsOf(fr)) {

        if (fr.armedRunUp === undefined && fr.level + 1 < this.plainLevels() && this.armedRunUpFor(fr, sections[k])) {
          fr.armedRunUp = "due";
          fr.cands = null;
          fr.next = 0;
          this.progress(baseCount + k, fr.level, `section ${baseCount + k}: searching again at the weapons level (the armed run-up)`);
          continue;
        }
        fr.level++;
        fr.cands = null;
        fr.next = 0;
        this.progress(baseCount + k, fr.level, `section ${baseCount + k}: searching again at level ${fr.level}`);
        continue;
      }

      if (this.carry > 0 && k === deepest && !fr.found) {
        const carried = this.carryBack(frames, sections, k, settledIn, baseCount, every);
        let at: { at: number; batches: number };
        for (;;) {
          const r = carried.next();
          if (r.done === true) {
            at = r.value;
            break;
          }
          stalledSim += r.value;
          yield r.value;
        }
        stalled += at.batches;
        if (at.at >= 0) {
          frames.length = at.at + 1;
          k = at.at;
          continue;
        }
      }

      if (this.runup > 0 && k === deepest && !fr.found) {
        const ran = this.runupBack(frames, sections, k, settledIn, baseCount, every);
        let at: { at: number; batches: number };
        for (;;) {
          const r = ran.next();
          if (r.done === true) {
            at = r.value;
            break;
          }
          stalledSim += r.value;
          yield r.value;
        }
        stalled += at.batches;
        if (at.at >= 0) {
          frames.length = at.at + 1;
          k = at.at;
          continue;
        }
      }
      this.dead.add(deadId(every, sections[k], fr.startKey));

      if (this.opts.explore === true && !fr.found && !fr.exploredFound && !fr.quick && !doomed) this.wallRanges.add(rangeId(every, sections[k]));

      if (this.source.kind === "race" && !fr.quick && !doomed && !fr.exploredFound && fr.outOfStates) {
        const starts = (walled.get(k) ?? 0) + 1;
        walled.set(k, starts);
        if (starts >= WALL_STARTS) {
          this.progress(baseCount + k, fr.level, `section ${baseCount + k} is a wall: ${starts} starts ran out of states at every level, giving up this cut`);
          return { kind: "exhausted", deepest: sections[deepest].to };
        }
      }
      frames.pop();

      if (k > 0 && sections[k].from !== sections[k - 1].to) return { kind: "exhausted", deepest: sections[deepest].to };
      if (k - 1 < settledIn) return { kind: "exhausted", deepest: sections[deepest].to };
      k--;
      this.progress(baseCount + k, frames[k].level, `section ${baseCount + k + 1} is a dead end: backing up to section ${baseCount + k}`);
    }
  }

  private cutOf(every: number, from: number): Section[] {
    let cut = this.source.cut(every, from);
    const course = this.source.course;

    const keep = this.launch > 0 || this.swing > 0 ? this.source.cut(1_000_000, from).map((x) => x.to) : [];
    if (this.launch > 0) {
      this.spans ??= anchorlessSpans(anchoredAlong(this.col, course.path), course.along, this.opts.launchSpan ?? LAUNCH_SPAN_TILES);
      if (this.spans.length > 0) cut = launchCut(course, cut, this.spans, keep);
    }

    if (this.swing > 0) {
      this.swingSpans ??= swingSpans(throwAnchoredAlong(this.col, course.path), course.along, this.opts.swingSpan ?? SWING_SPAN_TILES);
      if (this.swingSpans.length > 0) cut = swingCut(course, cut, this.swingSpans, this.opts.swingRunup ?? SWING_RUNUP_TILES, this.opts.swingAhead ?? 0, keep);
    }
    return cut;
  }

  private exploreDue(fr: Frame, every: number, sec: Section, canBack: boolean): boolean {
    if (this.opts.explore !== true || fr.explored || fr.quick || sec.tele === true) return false;

    if (fr.armedQuick === true && fr.level < this.plainLevels()) return false;
    const id = rangeId(every, sec);
    if ((this.explores.get(`${id}|${fr.startKey}`) ?? 0) >= Math.max(0, Math.floor(this.opts.exploreStarts ?? EXPLORE_STARTS))) return false;
    if ((this.rangeBatches.get(id) ?? 0) >= Math.max(0, Math.floor(this.opts.exploreRangeBatches ?? EXPLORE_RANGE_BATCHES))) return false;
    if (!fr.found && canBack && this.soundOn() && !this.weaponsAhead(fr, sec) && !this.startSound(fr)) return false;

    if (fr.level >= Math.min(this.exploreLevel(), this.levelsOf(fr) - 1)) return true;
    if (!fr.found) return this.wallRanges.has(id);

    const cs = fr.cands ?? [];
    return this.soundOn() && cs.length > 0 && cs.every((c) => !this.endSound(c));
  }

  private weaponsAhead(fr: Frame, sec: Section): boolean {
    if (fr.armedRunUp === "done" && !this.weaponsOn) return false;
    if (!(this.weaponLevel && !this.weaponsOn && fr.level < this.plainLevels())) return false;
    return this.opts.shieldArmed !== true || this.armedFor(fr.start, sec);
  }

  private armedFor(start: Float64Array, sec: Section): boolean {
    const got = start[FLAT_WEAPON_GOT];
    if (((got >> WEAPON_GRENADE) & 1) === 1 || start[FLAT_JETPACK] === 1) return true;
    if (this.baseSearch.shotgun === true && ((got >> WEAPON_SHOTGUN) & 1) === 1) return true;
    if (this.baseSearch.laser === true && ((got >> WEAPON_LASER) & 1) === 1) return true;
    const near = (this.shieldNear ??= this.shieldNearOf());
    for (let k = Math.max(0, sec.from); k <= sec.to && k < near.length; k++) if (near[k] === 1) return true;
    return false;
  }

  private armedRunUpFor(fr: Frame, sec: Section): boolean {
    if (this.opts.armedRunUp !== true || !this.weaponLevel || this.weaponsOn || this.source.kind !== "race") return false;
    const line = this.source.course.cuts?.[0];
    return line !== undefined && sec.to <= line && this.armedFor(fr.start, sec);
  }

  private latches(x: { to: number; codes: readonly number[] }): boolean {
    if (!firesIn(x)) return false;
    if (this.opts.armedRunUp !== true || this.source.kind !== "race") return true;
    const line = this.source.course.cuts?.[0];
    return line === undefined || x.to > line;
  }

  private shieldNear: Uint8Array | null = null;
  private shieldNearOf(): Uint8Array {
    const path = this.source.course.path;
    const W = this.col.width;
    const tiles = [...weaponTilesOf(this.col), ...(this.baseSearch.shotgun === true ? shotgunTilesOf(this.col) : []), ...(this.baseSearch.laser === true ? laserTilesOf(this.col) : [])];
    const near = new Uint8Array(path.length);
    if (tiles.length === 0) return near;
    const mark = new Uint8Array(W * this.col.height);
    for (const t of tiles) {
      const tx = t % W;
      const ty = Math.floor(t / W);
      for (let y = Math.max(0, ty - SHIELD_NEAR_TILES); y <= Math.min(this.col.height - 1, ty + SHIELD_NEAR_TILES); y++) mark.fill(1, y * W + Math.max(0, tx - SHIELD_NEAR_TILES), y * W + Math.min(W - 1, tx + SHIELD_NEAR_TILES) + 1);
    }
    for (let k = 0; k < path.length; k++) near[k] = mark[path[k]];
    return near;
  }

  private soundOn(): boolean {
    return this.opts.explore === true && this.opts.exploreSound !== false;
  }

  private isSound(st: Float64Array): boolean {
    if (this.soundWorld === null) {
      this.soundWorld = new SimWorld(this.col, { respawnDelayTicks: 1_000_000, pickups: true });
      this.soundWorld.addTee(0, { x: 0, y: 0 });
    }
    const rolled = { ticks: 0 };

    const sound = soundState(this.soundWorld, st, SOUND_TICKS, rolled, freezeOkFor(this.source.kind, 1, this.col), this.source.recValue !== undefined);
    this.soundRolled += rolled.ticks;
    return sound;
  }

  private startSound(fr: Frame): boolean {
    fr.sound ??= this.isSound(fr.start);
    return fr.sound;
  }

  private endSound(c: SolvedSection): boolean {
    let sound = this.soundOf.get(c);
    if (sound === undefined) {
      sound = this.isSound(c.endState);
      this.soundOf.set(c, sound);
    }
    return sound;
  }

  private *rolledWork(): Generator<number, number, void> {
    const rolled = this.soundRolled;
    if (rolled <= 0) return 0;
    this.soundRolled = 0;
    this.gate();
    yield rolled;
    return rolled;
  }

  private soundFirst(cands: SolvedSection[], last: boolean): SolvedSection[] {
    if (!this.soundOn() || last || cands.length === 0) return cands;
    return [...cands.filter((c) => this.endSound(c)), ...cands.filter((c) => !this.endSound(c))];
  }

  private exploreLevel(): number {
    return Math.min(this.levelCount() - 1, Math.max(0, Math.floor(this.opts.exploreLevel ?? EXPLORE_LEVEL)));
  }

  private *exploreFrame(fr: Frame, sections: readonly Section[], k: number, position: number, every: number, back: { look: number; dead: number } | null = null): Generator<number, SolvedSection[], void> {
    const sec = sections[k];
    const id = rangeId(every, sec);
    const startId = `${id}|${fr.startKey}`;

    if (back === null) {
      this.explores.set(startId, (this.explores.get(startId) ?? 0) + 1);
      this.rangeBatches.set(id, (this.rangeBatches.get(id) ?? 0) + 1);
    }

    const freezeOk = freezeOkFor(this.source.kind, 1, this.col);
    const ticks = Math.max(0, Math.floor(this.opts.exploreTicks ?? EXPLORE_TICKS));
    if (back !== null) this.progress(position, fr.level, `section ${position}: section ${back.dead} has no way on from the ends before it: looking back (${ticks} ticks, a look of ${back.look} gates)`);
    else this.progress(position, fr.level, `section ${position}: ${fr.found ? `its ends up to level ${fr.level} all lead nowhere${fr.level < this.exploreLevel() ? " and none is sound" : ""}` : `no program up to level ${fr.level}${fr.level < this.exploreLevel() ? " of a range known to be a wall" : ""}`}: exploring (${ticks} ticks, batch ${this.rangeBatches.get(id)} of its range, ${this.explores.get(startId)} of this start)`);

    const search = this.weaponLevel ? { ...this.baseSearch, weapons: true } : this.baseSearch;
    const gen = this.exploreFn(this.col, this.source, sections, k, fr.start, { search, fieldV: this.opts.fieldV, freezeOk, keep: EXPLORE_ENDS_PER_KEEP * this.opts.keep, ticks, seed: this.opts.exploreSeed ?? 0, look: back !== null ? back.look : (this.opts.exploreLook ?? 0), explore: this.opts.exploreOpts, loops: this.loops });
    let result: ExploredSection;
    for (;;) {
      const r = gen.next();
      if (r.done === true) {
        result = r.value;
        break;
      }
      this.gate();
      yield r.value;
    }
    const built: SolvedSection[] = [];
    let jitterTicks = 0;

    for (const c of result.cands) {
      if (built.length >= this.opts.keep) break;
      if (c.route === null) continue;
      const made = this.sectionOf(sec, position, fr.start, c, k + 1 === sections.length, freezeOk);
      if (made === null) continue;
      built.push(made);

      if (this.opts.exploreChain === true && c.whole !== undefined && c.ahead > 0) this.chainOf.set(made, { codes: c.whole.codes, edgeTicks: c.whole.edgeTicks, at: made.ticks, left: c.ahead });
      jitterTicks += JITTER_COPIES * (made.ticks + GRACE_TICKS);
    }
    this.gate();
    yield jitterTicks;

    if (this.weaponLevel && built.some((x) => this.latches(x))) this.weaponsOn = true;
    this.progress(position, fr.level, `section ${position} ${sec.from}-${sec.to} ${back !== null ? "look-back" : "explore"}: ${built.length} sections of ${result.note}`);

    return built;
  }

  private *lookBack(frames: Frame[], sections: readonly Section[], k: number, settledIn: number, baseCount: number, every: number): Generator<number, { at: number; batches: number }, void> {
    const n = Math.max(0, Math.floor(this.opts.exploreBack ?? 0));
    let batches = 0;

    const deadRange = rangeId(every, sections[k]);
    const extra = this.opts.exploreBackDeeper === true ? (this.backDeaths.get(deadRange) ?? 0) : 0;
    if (this.opts.exploreBackDeeper === true) this.backDeaths.set(deadRange, extra + 1);
    for (let d = 1; d <= n && k - d >= settledIn; d++) {
      const j = k - d;
      if (sections[j].tele === true || sections[j + 1].from !== sections[j].to || sections[j + 1].tele === true) break;
      const fb = frames[j];

      let avail = 0;
      const checks = this.source.course.checks ?? [];
      while (j + avail + 1 < sections.length && sections[j + avail + 1].from === sections[j + avail].to && sections[j + avail + 1].tele !== true && (avail === 0 || !checks.includes(sections[j + avail].to))) avail++;

      const timed = (this.source.course.vias ?? []).some((w) => w.delay !== undefined && w.cut === sections[k].to) ? 1 : 0;
      const look = Math.min(d + extra + timed, Math.max(d, avail));

      if (look > avail) continue;
      const id = `${rangeId(every, sections[j])}|${fb.startKey}|${look}`;
      if (this.backLooked.has(id)) continue;

      if (this.source.goal(sections[j], this.opts.fieldV).enter === true) continue;
      this.backLooked.add(id);
      this.attempts++;
      batches++;
      const made = yield* this.exploreFrame(fb, sections, j, baseCount + j, every, { look, dead: baseCount + k });
      const proven = made.filter((c) => c.ahead >= look);
      if (proven.length === 0) continue;
      const old = (fb.cands ?? []) as SolvedSection[];
      fb.cands = [...proven, ...old.slice(fb.next)];
      fb.next = 0;
      fb.found = true;
      this.progress(baseCount + j, fb.level, `section ${baseCount + j}: the look-back proved ${proven.length} crossing${proven.length === 1 ? "" : "s"} of section ${baseCount + k}'s gate: going on from ${proven.length === 1 ? "it" : "them"}`);
      return { at: j, batches };
    }
    return { at: -1, batches };
  }

  private chainPiece(fr: Frame, sections: readonly Section[], k: number, position: number): { made: SolvedSection | null; sim: number; why: string } {
    const ch = fr.chain as Chain;
    const sec = sections[k];
    if (sec.tele === true || ch.left <= 0) return { made: null, sim: 0, why: sec.tele === true ? "a teleport section" : "no gate of the play left" };
    const rest = programFrom(ch.codes, ch.edgeTicks, ch.at, fr.start[FLAT_HOOK_STATE] === HOOK_IDLE);
    if (rest === null) return { made: null, sim: 0, why: `the play cannot be taken up at its tick ${ch.at}` };

    const live = shotLiveMask(rest.codes, rest.edgeTicks);
    const r = replayProgram(this.padSim(), fr.start, rest.codes, rest.edgeTicks, live);
    const goal = this.source.goal(sec, this.opts.fieldV);
    const route: Route = { ...r, expanded: 0, nodes: 0, ms: 0, simTicks: r.ticks };
    const replayed = r.ticks;
    const cut = firstCrossing(this.col, goal, route, live);
    if (cut < 0) return { made: null, sim: replayed, why: `its ${r.ticks} ticks do not cross the gate at path ${sec.to}${live !== null ? " with no shot in flight" : ""}` };
    const freezeOk = freezeOkFor(this.source.kind, 1, this.col);
    const exitTile = this.source.course.path[sec.to];
    const exitX = (exitTile % this.col.width) * 32 + 16;
    const exitY = Math.floor(exitTile / this.col.width) * 32 + 16;
    let rejected = "";
    const program = acceptProgram(this.col, this.source, sec, fr.start, cutRoute(route, cut), { freezeOk, loops: this.loops, onRejected: (w) => (rejected = w) }, { wait: null }, exitX, exitY);
    if (program === null) return { made: null, sim: replayed, why: `refused at the gate (${rejected})` };
    const made = this.sectionOf(sec, position, fr.start, { route: program, goal, ahead: ch.left - 1, sim: replayed, expanded: 0, ms: 0, searcher: null }, k + 1 === sections.length, freezeOk);
    if (made !== null && ch.left - 1 > 0) this.chainOf.set(made, { codes: rest.codes, edgeTicks: rest.edgeTicks, at: made.ticks, left: ch.left - 1 });
    return { made, sim: replayed + (made === null ? 0 : JITTER_COPIES * (made.ticks + GRACE_TICKS)), why: made === null ? "its padding tick kills or freezes the tee, or its copies do not hold" : "" };
  }

  private *carryBack(frames: Frame[], sections: readonly Section[], k: number, settledIn: number, baseCount: number, every: number): Generator<number, { at: number; batches: number }, void> {
    const ahead = Math.max(0, Math.floor(this.opts.carryAhead ?? CARRY_AHEAD));
    let batches = 0;
    for (let j = k; j >= settledIn; j--) {
      if (sections[j].tele === true || (j < k && (sections[j + 1].from !== sections[j].to || sections[j + 1].tele === true))) break;
      const fb = frames[j];
      if (fb.start[FLAT_HOOK_STATE] !== HOOK_GRABBED) continue;

      let m = j;
      while (m < k + ahead && m + 1 < sections.length && sections[m + 1].from === sections[m].to && sections[m + 1].tele !== true) m++;
      const farTo = sections[m].to;
      const id = `${rangeId(every, sections[j])}|${fb.startKey}|${farTo}`;
      if (this.carried.has(id) || (this.carries.get(farTo) ?? 0) >= CARRY_STARTS) continue;
      this.carried.add(id);
      this.carries.set(farTo, (this.carries.get(farTo) ?? 0) + 1);
      this.attempts++;
      batches++;
      const made = yield* this.carryFrame(fb, sections, j, m, baseCount + j, baseCount + k);
      if (made.length === 0) continue;
      const old = (fb.cands ?? []) as SolvedSection[];
      fb.cands = [...made, ...old.slice(fb.next)];
      fb.next = 0;
      fb.found = true;
      this.progress(baseCount + j, fb.level, `section ${baseCount + j}: the carry holds its rope through section ${baseCount + m}'s gate (${made.length} program${made.length === 1 ? "" : "s"}): going on from ${made.length === 1 ? "it" : "them"}`);
      return { at: j, batches };
    }
    return { at: -1, batches };
  }

  private *carryFrame(fb: Frame, sections: readonly Section[], j: number, m: number, position: number, dead: number): Generator<number, SolvedSection[], void> {
    const sec = sections[j];
    const far = this.source.goal(sections[m], this.opts.fieldV);
    this.progress(position, fb.level, `section ${position}: section ${dead} has no way on: carrying section ${position}'s rope to section ${position + m - j}'s gate ${sections[m].to} (${this.carry} ticks)`);
    let note = "";

    const gen = this.carryFn(this.col, far, fb.start, { budget: this.carry, cells: Math.floor((CARRY_CELLS * FLAT_STRIDE) / flatStrideOf(this.col)), before: Infinity, toFinish: this.source.course.toFinish, v: this.opts.fieldV, max: this.opts.keep, loops: this.loops, ...CARRY_SEARCH, ...(this.opts.carryOpts ?? {}), log: (line) => (note = line) });
    let routes: Route[];
    let sim = 0;
    for (;;) {
      const r = gen.next();
      if (r.done === true) {
        routes = r.value;
        break;
      }
      this.gate();
      sim += r.value;
      yield r.value;
    }
    const own = this.source.goal(sec, this.opts.fieldV);
    const freezeOk = freezeOkFor(this.source.kind, 1, this.col);
    const exitTile = this.source.course.path[sec.to];
    const exitX = (exitTile % this.col.width) * 32 + 16;
    const exitY = Math.floor(exitTile / this.col.width) * 32 + 16;
    const built: SolvedSection[] = [];
    let jitterTicks = 0;
    for (const route of routes) {
      const cut = firstCrossing(this.col, own, route);
      if (cut < 0) continue;
      const program = acceptProgram(this.col, this.source, sec, fb.start, cutRoute(route, cut), { freezeOk, loops: this.loops }, { wait: null }, exitX, exitY);
      if (program === null) continue;
      const made = this.sectionOf(sec, position, fb.start, { route: program, goal: own, ahead: m - j, sim, expanded: 0, ms: 0, searcher: null }, j + 1 === sections.length, freezeOk);
      if (made === null) continue;
      if (m > j) this.chainOf.set(made, { codes: route.codes, edgeTicks: route.edgeTicks, at: made.ticks, left: m - j });
      built.push(made);
      jitterTicks += JITTER_COPIES * (made.ticks + GRACE_TICKS);
    }
    this.gate();
    yield jitterTicks;
    this.progress(position, fb.level, `section ${position} ${sec.from}-${sec.to} carry: ${built.length} sections of ${routes.length} programs (${note})`);
    return built;
  }

  private *runupBack(frames: Frame[], sections: readonly Section[], k: number, settledIn: number, baseCount: number, every: number): Generator<number, { at: number; batches: number }, void> {
    const ahead = Math.max(0, Math.floor(this.opts.runupAhead ?? RUNUP_AHEAD));
    const back = Math.max(0, Math.floor(this.opts.runupBack ?? RUNUP_BACK));
    if (sections[k].tele === true) return { at: -1, batches: 0 };
    let m = k;
    while (m < k + ahead && m + 1 < sections.length && sections[m + 1].from === sections[m].to && sections[m + 1].tele !== true) m++;
    let j0 = k;
    while (j0 - 1 >= settledIn && k - (j0 - 1) <= back && sections[j0 - 1].tele !== true && sections[j0].from === sections[j0 - 1].to && frames[j0 - 1].chosen !== null) j0--;
    const id = `${rangeId(every, sections[k])}|${frames[k].startKey}|${sections[m].to}`;
    if (this.ranUp.has(id) || (this.runups.get(sections[m].to) ?? 0) >= RUNUP_STARTS) return { at: -1, batches: 0 };
    this.ranUp.add(id);
    this.runups.set(sections[m].to, (this.runups.get(sections[m].to) ?? 0) + 1);
    this.attempts++;
    const position = baseCount + k;
    this.progress(position, frames[k].level, `section ${position}: no way on: the run-up from the play of sections ${baseCount + j0}-${position} to section ${baseCount + m}'s gate ${sections[m].to} (${this.runup} ticks)`);

    const S = flatStrideOf(this.col);
    const seeds: RunupSeed[] = [];
    let clock = 0;
    let replayed = 0;
    const w = this.padSim();
    const inp = emptyInput();
    for (let j = j0; j < k; j++) {
      const ch = frames[j].chosen as SolvedSection;
      w.loadFlat(0, frames[j].start, 0, S);
      if (w.entityCount() > 0) w.clearEntities();
      w.clearInputEdges(0);
      const core = w.coreOf(0) as CharacterCore;
      seeds.push({ st: frames[j].start.slice(), t: clock, tag: j, at: 0 });
      let t = 0;
      for (let e = 0; e < ch.codes.length; e++) {
        const startIdle = core.hookState === HOOK_IDLE;
        for (let i = 0; i < ch.edgeTicks[e]; i++) {
          macroInput(ch.codes[e], i, startIdle, inp);
          w.setInput(0, inp);
          w.step();
          t++;
          if (t % 2 === 0 && t < ch.ticks && inp.fire === 0 && w.liveShotCount() === 0) {
            const st = new Float64Array(S);
            w.saveFlat(0, st, 0, S);
            seeds.push({ st, t: clock + t, tag: j, at: t, zone: w.tuneZoneOf(0) });
          }
        }
      }
      replayed += t;
      clock += t;
    }
    seeds.push({ st: frames[k].start.slice(), t: clock, tag: k, at: 0 });
    this.gate();
    yield replayed;
    const far = this.source.goal(sections[m], this.opts.fieldV);
    const freezeOk = freezeOkFor(this.source.kind, 1, this.col);
    const first = seeds[0].st;
    const guide = new PathSearcher(this.col, far, { ...this.baseSearch, ...(this.weaponLevel ? { weapons: true } : {}), shotgunLead: true, wasm: false }, { tx: Math.floor(first[FLAT_POS_X] / 32), ty: Math.floor(first[FLAT_POS_Y] / 32) });
    const gen = runupGen(this.col, far, guide, seeds, { budget: this.runup, freezeOk, ...(this.opts.runupOpts ?? {}), longShot: this.longShot });
    let res: RunupResult;
    let sim = replayed;
    for (;;) {
      const r = gen.next();
      if (r.done === true) {
        res = r.value;
        break;
      }
      this.gate();
      sim += r.value;
      yield r.value;
    }

    let at = -1;
    let mismatch = 0;
    const built: SolvedSection[] = [];
    let jitterTicks = 0;
    let replayTicks = 0;
    for (const hit of res.hits) {
      if (at >= 0 && hit.tag !== at) continue;
      const j = hit.tag;
      const fb = frames[j];
      const pre = j < k ? programUpTo((fb.chosen as SolvedSection).codes, (fb.chosen as SolvedSection).edgeTicks, hit.at) : { codes: [], edgeTicks: [] };
      const codes = [...pre.codes, ...hit.codes];
      const edgeTicks = [...pre.edgeTicks, ...hit.edgeTicks];

      const live = shotLiveMask(codes, edgeTicks);
      const r = replayProgram(this.padSim(), fb.start, codes, edgeTicks, live);
      replayTicks += r.ticks;
      const whole: Route = { ...r, expanded: 0, nodes: 0, ms: 0, simTicks: r.ticks };
      const reach = firstCrossing(this.col, far, whole, live);
      if (reach < 0) {
        mismatch++;
        continue;
      }
      const sec = sections[j];
      const own = this.source.goal(sec, this.opts.fieldV);
      const cut = firstCrossing(this.col, own, whole, live);
      if (cut < 0) continue;
      const exitTile = this.source.course.path[sec.to];
      const exitX = (exitTile % this.col.width) * 32 + 16;
      const exitY = Math.floor(exitTile / this.col.width) * 32 + 16;
      const program = acceptProgram(this.col, this.source, sec, fb.start, cutRoute(whole, cut), { freezeOk, loops: this.loops }, { wait: null }, exitX, exitY);
      if (program === null) continue;
      const made = this.sectionOf(sec, baseCount + j, fb.start, { route: program, goal: own, ahead: m - j, sim, expanded: 0, ms: 0, searcher: null }, j + 1 === sections.length, freezeOk);
      if (made === null) continue;
      if (m > j) this.chainOf.set(made, { codes, edgeTicks, at: made.ticks, left: m - j });
      at = j;
      built.push(made);
      jitterTicks += JITTER_COPIES * (made.ticks + GRACE_TICKS);
    }
    if (this.weaponLevel && built.some((x) => this.latches(x))) this.weaponsOn = true;
    this.gate();
    yield replayTicks + jitterTicks;
    this.progress(position, frames[k].level, `section ${position} ${sections[k].from}-${sections[k].to} run-up: ${built.length} sections${at >= 0 ? ` from section ${baseCount + at}` : ""} (${res.note}${mismatch > 0 ? `; ${mismatch} hits did not replay into the gate` : ""})`);
    if (at < 0) return { at: -1, batches: 1 };
    const fb = frames[at];
    const old = (fb.cands ?? []) as SolvedSection[];
    fb.cands = [...built, ...old.slice(fb.next)];
    fb.next = 0;
    fb.found = true;
    this.progress(baseCount + at, fb.level, `section ${baseCount + at}: the run-up goes through section ${baseCount + m}'s gate (${built.length} program${built.length === 1 ? "" : "s"}): going on from ${built.length === 1 ? "it" : "them"}`);
    return { at, batches: 1 };
  }

  private levelsOf(fr: Frame): number {
    return fr.armedRunUp === "done" && !this.weaponsOn ? this.plainLevels() : this.levelCount();
  }

  private levelCount(): number {
    return this.plainLevels() + (this.weaponLevel ? 1 : 0);
  }

  private plainLevels(): number {
    return this.opts.maxLevels - (this.opts.momentumFirst === true && this.opts.maxLevels > MOMENTUM_LEVEL ? 1 : 0);
  }

  private isWeaponLevel(level: number, momentum: boolean): boolean {
    return this.weaponLevel && !momentum && level >= this.plainLevels();
  }

  private momentumTried(level: number): boolean {
    return level >= MOMENTUM_LEVEL || (this.opts.momentumFirst === true && level === MOMENTUM_LEVEL - 1);
  }

  private handoffFor(before: Frame, sec: Section, next: Section): boolean {
    return !before.redone && before.chosen !== null && before.chosen.ahead === 0 && !this.momentumTried(before.level) && sec.tele !== true && next.tele !== true && next.from === sec.to;
  }

  private levelOptions(level: number, momentum = false, plain = false): { search: Partial<PathSearchOpts>; lookahead: number; keep: number } {

    if (this.isWeaponLevel(level, momentum || plain)) {
      const search: Partial<PathSearchOpts> = { ...this.baseSearch, weapons: true };
      return { search, lookahead: this.opts.lookahead, keep: this.opts.keep };
    }
    const got = this.weaponsOn ? { weapons: true } : {};
    const at = momentum ? MOMENTUM_LEVEL : this.opts.momentumFirst === true && level >= MOMENTUM_LEVEL ? level + 1 : level;

    const grown = at - (at >= MOMENTUM_LEVEL ? 1 : 0);
    const growth = this.opts.retryGrowth ** Math.max(0, grown - CHEAP_LEVELS);
    const base = this.baseSearch;
    const nodes = base.maxNodes ?? DEFAULT_SEARCH.maxNodes;
    const search: Partial<PathSearchOpts> = {
      ...base,
      ...got,
      maxExpansions: Math.round((base.maxExpansions ?? DEFAULT_SEARCH.maxExpansions) * growth),
      maxNodes: Math.min(Math.max(nodes, Math.floor(MAX_NODES / Math.max(1, base.particles ?? 1))), Math.round(nodes * growth)),
    };
    let lookahead = this.opts.lookahead;
    if (at > 0) {
      const p = PERSONALITIES[Math.min(at - 1, PERSONALITIES.length - 1)];
      Object.assign(search, p.search);
      if (p.lookahead !== undefined) lookahead = p.lookahead;
    }
    return { search, lookahead, keep: this.opts.keep * (grown + 1) };
  }

  private refund = 0;

  private *solveFrame(fr: Frame, sections: readonly Section[], k: number, position: number): Generator<number, void, void> {
    this.attempts++;

    const armedRunUp = fr.armedRunUp === "due";
    if (armedRunUp) fr.armedRunUp = "done";
    const level = armedRunUp ? this.plainLevels() : fr.level;
    const merged = !armedRunUp && this.opts.momentumFirst === true && fr.level === MOMENTUM_LEVEL - 1 && !this.isWeaponLevel(fr.level, false);
    let found = yield* this.searchFrame(fr, sections, k, position, level, merged, 0);
    fr.jumpingLeft = false;
    if (merged) {
      if (found.built.length === 0) {
        this.refund += found.sim;
        found = yield* this.searchFrame(fr, sections, k, position, fr.level, false, 0);
      } else fr.jumpingLeft = true;
    }
    fr.cands = this.soundFirst(rankBuilt(found.built, this.source.recValue), k + 1 === sections.length);
    fr.next = 0;
    if (found.built.length > 0) fr.found = true;

    yield* this.rolledWork();

    const quick = found.quick && found.built.length === 0 && fr.level === 0 && !armedRunUp;

    const armed = quick && fr.level < this.plainLevels() && ((this.opts.quickArmed === true && this.weaponLevel && !this.weaponsOn && this.armedFor(fr.start, sections[k])) || this.armedRunUpFor(fr, sections[k]));
    fr.quick = quick && !armed;
    if (armed) {
      fr.armedQuick = true;
      fr.level = this.plainLevels() - 1;
    }

    fr.outOfStates = fr.outOfStates && found.exhausted && found.built.length === 0;
  }

  private levelFieldV(fr: Frame, sec: Section, level: number, momentum: boolean): number {
    const sf = this.opts.speedField;
    const weapons = this.isWeaponLevel(level, momentum);
    if (sf === undefined) return level < FIELDV_LEVELS || weapons ? this.opts.fieldV : DEFAULT_SEARCH.v;
    return level < FIELDV_LEVELS || weapons ? this.startFieldV(fr, sec, sf) : DEFAULT_SEARCH.v;
  }

  private startFieldV(fr: Frame, sec: Section, sf: NonNullable<SolverOpts["speedField"]>): number {
    const raw = this.source.recSpeed?.(sec.from, sec.to, fr.start) ?? 0;
    const v = Math.round(raw / SPEED_FIELD_STEP) * SPEED_FIELD_STEP;
    return Math.max(this.opts.fieldV, Math.min(sf.cap ?? SPEED_FIELD_CAP, v));
  }

  private *searchFrame(fr: Frame, sections: readonly Section[], k: number, position: number, level: number, momentum: boolean, minLook: number, plain = false): Generator<number, Searched, void> {
    const lv = this.levelOptions(level, momentum, plain);
    const lookahead = Math.max(minLook, lv.lookahead);
    const freezeOk = freezeOkFor(this.source.kind, level, this.col);

    const gen = this.solveFn(this.col, this.source, sections, k, fr.start, { search: lv.search, lookahead, keep: lv.keep, fieldV: this.levelFieldV(fr, sections[k], level, momentum || plain), freezeOk, ...(this.loops > 0 ? { loops: this.loops } : {}), ...(this.opts.lookProof === true ? { lookProof: true } : {}), ...(this.opts.exitProof === true ? { exitProof: true } : {}), ...(this.launch > 0 && level === 0 && !momentum ? { launch: this.launch } : {}), ...(this.swing > 0 && level === 0 && !momentum ? { swing: this.swing, ...(this.opts.swingOpts !== undefined ? { swingOpts: this.opts.swingOpts } : {}) } : {}) });
    let result: SolveMany;
    let sim = 0;
    for (;;) {
      const r = gen.next();
      if (r.done === true) {
        result = r.value;
        break;
      }
      this.gate();
      sim += r.value;
      yield r.value;
    }
    const built: SolvedSection[] = [];
    let jitterTicks = 0;
    for (const c of result.cands) {
      if (c.route === null) continue;
      const sec = this.sectionOf(sections[k], position, fr.start, c, k + 1 === sections.length, freezeOk);
      if (sec === null) continue;
      built.push(sec);
      jitterTicks += JITTER_COPIES * (sec.ticks + GRACE_TICKS);
    }
    this.gate();
    sim += jitterTicks;
    yield jitterTicks;
    if (this.isWeaponLevel(level, momentum || plain) && built.some((x) => this.latches(x))) this.weaponsOn = true;
    return { built, quick: result.quick, exhausted: result.exhausted === true, sim };
  }

  private sectionOf(sec: Section, position: number, start: Float64Array, c: Solved, last: boolean, freezeOk: number): SolvedSection | null {
    const route = c.route as NonNullable<Solved["route"]>;
    const S = flatStrideOf(this.col);

    const teleports = sec.tele === true ? 1 : this.loops;
    let codes = [...route.codes];
    let edgeTicks = [...route.edgeTicks];
    let inputs = route.inputs.slice(0, route.ticks);
    let end = route.states.slice(route.ticks * S, (route.ticks + 1) * S);
    let padded = false;

    if (inputs.length % 2 === 1 && codes.length > 0) {
      const e = codes.length - 1;
      const longer = codes[e] === MACRO_WAIT || edgeTicks[e] < MACRO_TICKS;

      const again = codes[e] >= 0 && (codes[e] & FIRE_FLAG) !== 0 ? codes[e] & (FIRE_FLAG - 1) & ~4 : codes[e];
      const padCodes = longer && again === codes[e] ? codes : [...codes, again];
      const padTicks = longer && again === codes[e] ? [...edgeTicks.slice(0, e), edgeTicks[e] + 1] : [...edgeTicks, 1];
      const r = replayProgram(this.padSim(), start, padCodes, padTicks);
      const padEnd = r.states.slice(r.ticks * S, (r.ticks + 1) * S);

      const fine = r.ticks === inputs.length + 1 && padEnd[FLAT_ALIVE] === 1 && (padEnd[FLAT_FREEZE_LEFT] <= 0 || sec.tele === true) && judgeStates(this.col, r.states, r.ticks, teleports, freezeOk).ok && (sec.tele === true || this.loops === 0 || loopsOnLoneExits(this.col, r.states, r.ticks, S));
      if (fine) {
        codes = padCodes;
        edgeTicks = padTicks;
        inputs = r.inputs.slice(0, r.ticks);
        end = padEnd;
        padded = true;
      } else if (!last) return null;
    }

    if (!last && this.plasma) {
      const w = this.padSim();
      if (!padded) replayProgram(w, start, codes, edgeTicks);
      if (w.plasmaOverflow()) {
        this.plasmaRejected++;
        return null;
      }
    }
    return {
      idx: position,
      from: sec.from,
      to: sec.to,
      startState: start.slice(0, S),
      codes,
      edgeTicks,
      inputs,
      endState: end,
      ticks: inputs.length,
      ahead: c.ahead,
      copiesHeld: jitterHolds(this.col, c.goal, start, inputs, JITTER_COPIES, teleports, freezeOk),
      ...(sec.tele === true ? { tele: true as const } : {}),
    };
  }

  private padWorld: SimWorld | null = null;
  private padSim(): SimWorld {
    if (this.padWorld === null) {
      this.padWorld = new SimWorld(this.col, { respawnDelayTicks: 1_000_000, pickups: true });
      this.padWorld.addTee(0, { x: 0, y: 0 });
    }
    return this.padWorld;
  }
}

export function rankBuilt(built: readonly SolvedSection[], value?: CourseSource["recValue"]): SolvedSection[] {
  if (value !== undefined) {
    const by = built.map((s, i) => ({ s, i, v: value(s.from, s.to, s.startState, s.endState, s.ticks) })).sort((p, q) => p.v - q.v || p.s.ticks - q.s.ticks || p.i - q.i);
    if (by.length === 0) return [];
    const top = by[0].v + 0.05 * by[0].s.ticks;
    const nearV = by.filter((x) => x.v <= top).sort((p, q) => q.s.copiesHeld - p.s.copiesHeld || p.v - q.v || p.i - q.i);
    return [...nearV, ...by.filter((x) => x.v > top)].map((x) => x.s);
  }
  const order = built.map((s, i) => ({ s, i })).sort((p, q) => p.s.ticks - q.s.ticks || p.i - q.i);
  if (order.length === 0) return [];
  const limit = order[0].s.ticks * 1.05;
  const near = order.filter((x) => x.s.ticks <= limit).sort((p, q) => q.s.copiesHeld - p.s.copiesHeld || p.s.ticks - q.s.ticks || p.i - q.i);
  const rest = order.filter((x) => x.s.ticks > limit);
  return [...near, ...rest].map((x) => x.s);
}
