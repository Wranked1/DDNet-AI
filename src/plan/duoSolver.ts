import { float32 } from "../core/float.ts";
import { clockworkOf } from "../core/clockwork.ts";
import type { Collision } from "../core/collision.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { DD_FLAT_SOLO, FLAT_ALIVE, FLAT_DEEP_FROZEN, FLAT_FREEZE_LEFT, FLAT_HOOKED_PLAYER, FLAT_POS_X, FLAT_POS_Y, FLAT_RELOAD, FLAT_STRIDE, FLAT_TICK, FLAT_VEL_X, FLAT_VEL_Y, FLAT_WEAPON, HIDDEN_SOLO, ninjaFlatOffsetOf } from "../core/world.ts";
import type { SimWorld } from "../core/world.ts";
import { PHYSICAL_SIZE, TILE_DFREEZE, TILE_DUNFREEZE, TILE_SOLO_DISABLE, TILE_SWITCHCLOSE } from "../core/tuning.ts";
import { SPAWN_TILES } from "./goresCourse.ts";
import type { Course, Section } from "./goresCourse.ts";
import { freezeOkFor, thawWaitTicks } from "./goresJudge.ts";
import { DUO_DEATH_VERSION, DUO_SOLUTION_VERSION, DUO_TAPE_VERSION, DUO_WALKOFF_VERSION, DuoStitchError, MAX_SECTION_TICKS, duoVersionOf, tapeRunsOf, PHYSICS_VERSION, courseStartOf, duoMismatch, duoStitch, duoTapesOf, holdsPreNinjaState, isPreNinjaRoute, programInputs, raceCourseHash, sectionsWithStates, soloWorld, spawnRest } from "./goresMap.ts";
import type { CourseSource, CutPrint, DuoSection, DuoSolution } from "./goresMap.ts";
import { CHEAP_LEVELS, DEFAULT_SOLVER_OPTS, DRILL_SEARCH, MAX_NODES, MOMENTUM_LEVEL, PERSONALITIES, stateKeyOf } from "./goresSolver.ts";
import { solveSectionGen } from "./goresSolveGen.ts";
import { raceGoalCost } from "./raceCourse.ts";
import { DEFAULT_SEARCH, MACRO_TICKS, MACRO_WAIT, NINJA_KEY_FIELDS, PathSearcher, TELEPORT_PX, decodeMacro, encodeMacro, ninjaKeyInto, replayProgram, speedAlong } from "./pathfind.ts";
import { DEFAULT_CLIMB, climbJoint, portfolioTry } from "./duoClimb.ts";
import type { ClimbFound } from "./duoClimb.ts";
import { AUTO_STAGES, autoDummy, autoOptions, autoPartnerTee, cargoTeeOf, doomedStart, newAutoTally, nextRung, rungTicks } from "./duoAuto.ts";
import type { AutoEnded, AutoRung, AutoRungName, AutoStage, AutoTally } from "./duoAuto.ts";
import { HELPER_PHASE, exploreJoint } from "./duoExplore.ts";
import { HELPER_V, hasWayRound, roundAt, stretchVantage, wayRound } from "./duoHelper.ts";
import type { WayRound } from "./duoHelper.ts";
import { cargoLedgesOf, cargoPairOf, ledgeIndexOf, planCargo } from "./cargoPlan.ts";
import type { CargoPlanOpts } from "./cargoPlan.ts";
import { AnchorMap, carrierStands, carryCut, corridorCut, doorCut, flyCut, ledgeGoal, parkCut, planCut } from "./carryCut.ts";
import { swingCarrier } from "./carrySwing.ts";
import { sweepSwing } from "./swingSweep.ts";
import type { CarryCutNote, CorridorNote, DoorNote, FlyNote, ParkNote, PlanEntry, PlanNote } from "./carryCut.ts";
import { cemChain, mpcCarry, targetField } from "./carryCem.ts";
import type { CemOpts, TargetField } from "./carryCem.ts";
import { landCarry } from "./carryLand.ts";
import { RecGuide, anchorCut, courseIndexOf, farIndices, recPlanOf, recWindowAt, recWindowOf, teeIndices } from "./recGuide.ts";
import type { RecGuideOpts, RecTrack } from "./recGuide.ts";
import { tossCarry } from "./carryToss.ts";
import type { TossOpts } from "./carryToss.ts";
import type { LandOpts } from "./carryLand.ts";
import type { ExploreOpts } from "./duoExplore.ts";
import type { PathGoal, PathSearchOpts, Route } from "./pathfind.ts";
import { duoWorld, jointFlagsOf, playTapes, pressCounted, replayJoint } from "./duoReplay.ts";
import { CARGO_REST_V, DUO_END_PX, JointSearch, LONG_HOLD_TICKS, ROPE_REACH_PX, goalMetFlat, partnerPassMetFlat, liveFrozenMask, liveFrozenTees, sacrificeDoorsOf, sacrificeSwitchOk, sameJointEnd, soundJointEnd, stationDoorsOf, switchActiveIn, wallClockMs } from "./duoSearch.ts";
import type { StationOpts } from "./duoSearch.ts";
import { duoSpawns, jointRestStart, spawnGiven, spawnPointsOf, walkOffStart } from "./duoStart.ts";
import type { WalkOff } from "./duoStart.ts";

const TILE = 32;

const DD_FLAGS = 3;

export const DUO_CUT_EVERY = 24;

export const DUO_KEEP = 3;
export const DUO_MAX_BACK = 2;

export const SPLIT_MIN_TILES = 8;

export const DUO_SOLO_KEEP = 2;
export const DUO_SOLO_LEVELS = CHEAP_LEVELS + 1;

export const DUO_BEAM = 200;
export const DUO_BEAM_PLAYS = 4_000_000;
export const DUO_BEAM_MS = 900_000;
export const DUO_BEAM2 = 500;
export const DUO_BEAM2_PLAYS = 7_000_000;
export const DUO_BEAM2_MS = 1_600_000;

export const DUO_CLIMB_TICKS = 40_000_000;

const EXPLORE_EARLY_SALT = 0x5bd1e995;

export function helperWindowTicks(base: number, extra: number): number {
  return extra > 0 ? Math.min(MAX_SECTION_TICKS, base + extra) : base;
}

type HelperPlan = { tee: number; field: (x: number, y: number) => number; window: number; start: number; round: WayRound };
export const DUO_HELPER_TICKS = 20_000_000;
const HELPER_SALT = 0x3c6ef372;
export const DUO_HELPER_WINDOW = 5;
export const DUO_CLIMB_STARTS = 2;
export const DUO_CLIMB_TRIES = 2;

export const DUO_CARGO_TICKS = 20_000_000;
export const CARGO_BOX_TILES = 48;
export const CARGO_GATE_SLACK = 2;

export const DUO_CEM_TICKS = 20_000_000;
export const CEM_BOX_TILES = 60;

const GROUND_PROBE_PX = 5;

export const SACRIFICE_WEIGHT = 4;

export const DUO_LAND_TICKS = 24_000_000;

export const DUO_TOSS_TICKS = 20_000_000;

export const SLIDE_MARGIN = 4;
export const SLIDE_REACH = 13;
export const SLIDE_SHARE = 1 / 8;

export const CEM_REST_SPAN = 12;
export const CEM_REST_BOX = 16;

export function restTargetEnds<T extends { sound: boolean }>(ends: readonly T[], rest: boolean): { kept: T[]; dropped: number } {
  if (!rest) return { kept: ends.slice(), dropped: 0 };
  const kept = ends.filter((x) => x.sound);
  return { kept, dropped: ends.length - kept.length };
}

export function restSpans(rests: readonly { tx: number; ty: number }[]): { row: number; x0: number; x1: number }[] {
  const sorted = [...rests].sort((a, b) => a.ty - b.ty || a.tx - b.tx);
  const out: { row: number; x0: number; x1: number }[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && last.row === r.ty && last.x1 + 1 === r.tx) last.x1 = r.tx;
    else if (last === undefined || last.row !== r.ty || r.tx > last.x1) out.push({ row: r.ty, x0: r.tx, x1: r.tx });
  }
  return out;
}

export const DUO_STALL_TICKS = 0;

export const DUO_SPEED_V = 13;

export const DUO_SPEED_PROBE = 20;

export const DUO_SPEED_STARTS = 4;

export const DUO_SPEED_LOOK = 4;

export const DUO_SPEED_BACK = 8;

const RUN_ON_NEAR_VERTICAL = 0.3;

export const DUO_JOINT_DEPTH = 150;
export const DUO_JOINT_TICKS = 600;

export const EXPLORE_MIN_WINDOW = 400;

export const DUO_ANCHORS = 6;

export const DUO_STAND_MOVE = 72;
export const DUO_STAND_ROWS = 3;

const SOLO_SLACK_TICKS = 60;

export type DuoSolverOpts = {
  cutEvery: number;
  keep: number;
  maxBack: number;
  soloKeep: number;
  soloLevels: number;
  beam: number;

  jointPlays: number;

  beamMs: number;
  beam2: number;
  jointPlays2: number;
  beam2Ms: number;
  jointDepth: number;
  jointTicks: number;

  endPx: number;

  reopen: boolean;

  doors: boolean;

  freeEnds: boolean;

  sacrificeSkip: boolean;

  anchors: number;

  joint: boolean;

  carry: boolean;

  split: boolean;

  sacrificeEnd: boolean;

  station: boolean;

  parkOk: boolean;

  standGates: boolean;

  leanMerged: boolean;

  soloSkip: boolean;

  longHold: number[];

  climb: boolean;

  climbTicks: number;
  climbStarts: number;

  climbTries: number;

  climbLast: boolean;

  explore: boolean;
  exploreTicks: number;

  exploreEarly: boolean;
  exploreEarlyTicks: number;

  exploreHalves: boolean;

  helper: boolean;
  helperTicks: number;

  auto: boolean;
  autoScale: number;

  autoLadder?: readonly AutoRung[];

  category?: string;

  exploreOpts: Partial<ExploreOpts>;

  exploreHammerHit: boolean;

  exploreWindow: number;

  cargo: boolean;
  cargoTicks: number;
  cargoOpts: Partial<CargoPlanOpts>;

  carryCut: boolean;

  park: boolean;

  corridor: boolean;

  flyAnchor: boolean;

  noPerch: boolean;

  carrierWay: boolean;

  chainedRun: boolean;

  door: boolean;

  plan: PlanEntry[] | null;

  recGuide: RecGuideRun | null;

  ropedRejoin: boolean;

  cem: boolean;
  cemTicks: number;
  cemOpts: Partial<CemOpts>;

  cemRest: boolean;

  land: boolean;
  landTicks: number;
  landOpts: Partial<LandOpts>;

  toss: boolean;
  tossTicks: number;
  tossOpts: Partial<TossOpts>;
  stallRescue: boolean;

  stallTicks: number;

  hammerHeld: boolean;

  fly: boolean;

  speedBack: number;

  speedV: number;

  hammerHit: boolean;

  naturalStart: boolean;

  walkOffStart: boolean;

  sentBack: boolean;

  teleStretch: boolean;

  wallMs: number;

  startMs?: number;

  clock: () => number;

  limit: number;

  stopAt: number;

  log: boolean;

  partnerKeys: number;

  windowCap: number;

  hint: DuoSolution | null;

  skipBatch?: (k: number, batch: "solo" | "joint", tries: number, sec: Section, J: Float64Array) => boolean;
};

export type RecGuideRun = { track: RecTrack; ticks: number; plan: readonly { after: number; upto: number; on?: boolean; rest?: boolean }[]; guide?: Partial<RecGuideOpts>; cut?: boolean; look?: number };
export const DUO_RECGUIDE_TICKS = 20_000_000;
const RECGUIDE_SALT = 0x7f4a7c15;
export const HH_DEFAULT_ON = false;
export const DEFAULT_DUO_OPTS: DuoSolverOpts = {
  cutEvery: DUO_CUT_EVERY,
  keep: DUO_KEEP,
  maxBack: DUO_MAX_BACK,
  soloKeep: DUO_SOLO_KEEP,
  soloLevels: DUO_SOLO_LEVELS,
  beam: DUO_BEAM,
  jointPlays: DUO_BEAM_PLAYS,
  beamMs: DUO_BEAM_MS,
  beam2: DUO_BEAM2,
  jointPlays2: DUO_BEAM2_PLAYS,
  beam2Ms: DUO_BEAM2_MS,
  jointDepth: DUO_JOINT_DEPTH,
  jointTicks: DUO_JOINT_TICKS,
  endPx: DUO_END_PX,
  anchors: DUO_ANCHORS,
  reopen: true,
  doors: true,
  freeEnds: true,
  sacrificeSkip: true,
  joint: true,
  carry: true,
  split: true,
  longHold: [...LONG_HOLD_TICKS],
  climb: false,
  climbTicks: DUO_CLIMB_TICKS,
  climbStarts: DUO_CLIMB_STARTS,
  climbTries: DUO_CLIMB_TRIES,
  climbLast: true,
  explore: false,
  exploreTicks: DUO_CLIMB_TICKS,
  exploreEarly: false,
  exploreEarlyTicks: 10_000_000,
  exploreHalves: false,
  helper: false,
  helperTicks: DUO_HELPER_TICKS,
  auto: false,
  autoScale: 1,
  exploreOpts: {},
  exploreHammerHit: true,
  exploreWindow: 0,
  cargo: false,
  cargoTicks: DUO_CARGO_TICKS,
  cargoOpts: {},
  carryCut: false,
  park: false,
  corridor: false,
  flyAnchor: false,
  noPerch: false,
  carrierWay: false,
  chainedRun: false,
  door: false,
  plan: null,
  recGuide: null,
  ropedRejoin: false,
  cem: false,
  cemTicks: DUO_CEM_TICKS,
  cemRest: false,
  cemOpts: {},
  land: false,
  landTicks: DUO_LAND_TICKS,
  landOpts: {},
  toss: false,
  tossTicks: DUO_TOSS_TICKS,
  tossOpts: {},
  stallRescue: true,
  stallTicks: DUO_STALL_TICKS,
  hammerHeld: true,
  fly: true,
  hammerHit: HH_DEFAULT_ON,
  sacrificeEnd: true,
  standGates: true,
  leanMerged: true,
  soloSkip: true,
  station: true,
  parkOk: false,
  speedBack: DUO_SPEED_BACK,
  speedV: DUO_SPEED_V,
  naturalStart: true,
  walkOffStart: false,
  sentBack: false,
  teleStretch: false,
  wallMs: 0,
  clock: wallClockMs,
  limit: 0,
  stopAt: 0,
  log: false,
  partnerKeys: -1,
  windowCap: 0,
  hint: null,
};

export const SENT_BACK_FALL = 12;
export function sentBackIn(col: Collision, goal: PathGoal, states: Float64Array, S: number, i: number, metAt: number, end: number, carry: boolean, cost?: Float64Array, W = col.width): boolean {
  if (metAt <= 0 || metAt >= end) return false;
  const at = (t: number): number => t * 2 * S + i * S;
  if (states[at(end) + FLAT_ALIVE] !== 1) return false;
  if (goalMetFlat(col, goal, states, end * 2 * S, S, i, carry)) return false;
  const tile = (t: number): number => Math.floor(states[at(t) + FLAT_POS_Y] / 32) * W + Math.floor(states[at(t) + FLAT_POS_X] / 32);
  const was = cost?.[tile(metAt)] ?? Infinity;
  const now = cost?.[tile(end)] ?? Infinity;
  for (let t = metAt + 1; t <= end; t++) {
    if (Math.abs(states[at(t) + FLAT_POS_X] - states[at(t - 1) + FLAT_POS_X]) > TELEPORT_PX || Math.abs(states[at(t) + FLAT_POS_Y] - states[at(t - 1) + FLAT_POS_Y]) > TELEPORT_PX) {

      return cost === undefined || !Number.isFinite(was) || !Number.isFinite(now) || now > was;
    }
  }
  if (cost === undefined) return false;
  return Number.isFinite(was) && (!Number.isFinite(now) || now > was + SENT_BACK_FALL);
}

export type DuoSolverEvent =

  | { t: "progress"; done: number; total: number; section: number; level: number; note: string; work: number }

  | { t: "section"; idx: number; sec: DuoSection }
  | { t: "done"; sol: DuoSolution }

  | { t: "failed"; why: string; lost?: true; sol: DuoSolution };

type Prog = { codes: number[]; edgeTicks: number[] };

type Window = { ticks: number; metAt: [number, number]; end: Float64Array; carried: boolean };

type Cand = { sec: DuoSection; sound: boolean; rescue?: boolean; rope?: true; flags: number };

type Level = { k: number; J: Float64Array; flags: number; cands: Cand[]; idx: number; batch: 0 | 1 | 2 | 3; split?: true; lean?: true; whole?: Section; leanCut?: true; merged?: true; full?: true; climbed?: true; explored?: true; cargoed?: true; cemmed?: true; earlyExplored?: true; helped?: true; earlyEnds?: number; hammered?: number; rescueStart?: true; rescueOrigin?: true; speed?: number; run?: true; auto?: Set<AutoRungName>; autoPassed?: Set<AutoRungName>; hinted?: true; hintOnly?: true; recGuided?: true };

const NO_COUNTS: Map<string, number> = new Map();

export function soloLevelOptions(level: number, source: CourseSource, grow = 1): { search: Partial<PathSearchOpts>; lookahead: number } {
  const base: Partial<PathSearchOpts> = { ...DRILL_SEARCH, ...source.search };
  const grown = level - (level >= MOMENTUM_LEVEL ? 1 : 0);
  const growth = DEFAULT_SOLVER_OPTS.retryGrowth ** Math.max(0, grown - CHEAP_LEVELS);
  const nodes = base.maxNodes ?? DEFAULT_SEARCH.maxNodes;
  const search: Partial<PathSearchOpts> = {
    ...base,
    maxExpansions: Math.round((base.maxExpansions ?? DEFAULT_SEARCH.maxExpansions) * growth * grow),
    maxNodes: Math.min(Math.max(nodes, Math.floor(MAX_NODES / Math.max(1, base.particles ?? 1))), Math.round(nodes * growth)),
  };
  let lookahead = DEFAULT_SOLVER_OPTS.lookahead;
  if (level > 0) {
    const p = PERSONALITIES[Math.min(level - 1, PERSONALITIES.length - 1)];
    Object.assign(search, p.search);
    if (p.lookahead !== undefined) lookahead = p.lookahead;
  }
  return { search, lookahead };
}

const COURSE_WAY_TILES = 8;

export function duoStart(col: Collision, source: CourseSource, natural = true, out?: { flags: number; walk?: WalkOff }, walkOff = false): Float64Array {
  if (natural) {
    const start = courseStartOf(source.course);
    const points = spawnPointsOf(col).sort((p, q) => Math.hypot(p.x - start.x, p.y - start.y) - Math.hypot(q.x - start.x, q.y - start.y));
    for (const p of points) {
      const sp = duoSpawns(col, p);

      if (sp === null || !spawnGiven(col, points, sp.a, sp.b)) continue;
      const rest = jointRestStart(col, sp.a, sp.b, out);
      if (rest !== null) return rest;
    }
    if (walkOff) {

      const path = source.course.path;
      const W = source.course.width;
      const ahead = path.length === 0 ? 0 : (path[Math.min(path.length - 1, COURSE_WAY_TILES)] % W) - (path[0] % W);
      const dir: 1 | -1 = ahead < 0 ? -1 : 1;
      const got = walkOffStart(col, points, [dir, dir === 1 ? -1 : 1], out);
      if (got !== null) {
        if (out !== undefined) out.walk = got.walk;
        return got.J;
      }
    }
  }
  const S = source.spawn.length;
  const J = new Float64Array(2 * S);
  J.set(source.spawn, 0);
  const W = col.width;
  const start = courseStartOf(source.course);
  const first = Math.floor(start.y / TILE) * W + Math.floor(start.x / TILE);
  const ax = start.x;
  const ay = start.y;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < col.tiles.length; i++) {
    if (!SPAWN_TILES.includes(col.tiles[i]) || i === first) continue;
    const d = Math.hypot((i % W) * TILE + TILE / 2 - ax, Math.floor(i / W) * TILE + TILE / 2 - ay);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }

  const hidden0 = { hidden: 0 };
  const hidden1 = { hidden: 0 };
  if (out !== undefined) spawnRest(col, start, true, true, hidden0);
  J.set(best < 0 ? source.spawn : spawnRest(col, { x: (best % W) * TILE + TILE / 2, y: Math.floor(best / W) * TILE + TILE / 2 }, true, true, hidden1), S);
  if (out !== undefined) out.flags = hidden0.hidden | ((best < 0 ? hidden0.hidden : hidden1.hidden) << 3);
  const tick = Math.max(J[FLAT_TICK], J[S + FLAT_TICK]);
  J[FLAT_TICK] = tick;
  J[S + FLAT_TICK] = tick;
  return J;
}

export function evenChanges(tape: readonly PlayerInput[]): boolean {
  for (let t = 1; t < tape.length; t += 2) {
    const a = tape[t];
    const b = tape[t - 1];
    if (a.direction !== b.direction || a.jump !== b.jump || a.hook !== b.hook || a.fire !== b.fire || a.targetX !== b.targetX || a.targetY !== b.targetY || a.wantedWeapon !== b.wantedWeapon) return false;
  }
  return true;
}

export function hasUndeep(col: Collision): boolean {
  for (let i = 0; i < col.tiles.length; i++) {
    if (col.tiles[i] === TILE_DUNFREEZE || (col.frontIndex !== undefined && col.frontIndex[i] === TILE_DUNFREEZE) || col.getSwitchType(i) === TILE_DUNFREEZE) return true;
  }
  return false;
}

const sameNumbers = (a: Float64Array, b: Float64Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const sumTicks = (e: readonly number[]): number => e.reduce((a, b) => a + b, 0);

function firstDifference(a: Float64Array, b: Float64Array): number {
  if (a.length !== b.length) return Math.min(a.length, b.length);
  for (let i = 0; i < a.length; i++) if (!(a[i] === b[i])) return i;
  return -1;
}

const reachOf = (path: readonly DuoSection[]): number => (path.length === 0 ? -1 : path[path.length - 1].to);

function cutSection(course: Course, secs: Section[], k: number, mid: number): void {
  const sk = secs[k];
  secs.splice(k, 1, { ...sk, label: `${sk.label}a`, to: mid, tiles: course.along[mid] - course.along[sk.from] }, { ...sk, label: `${sk.label}b`, from: mid, tiles: course.along[sk.to] - course.along[mid] });
  for (let j = k; j < secs.length; j++) secs[j] = { ...secs[j], idx: j };
}

export function splitPoint(course: Course, sk: Section, standable?: (k: number) => boolean, looseStandable?: (k: number) => boolean): number {
  if (sk.tele === true || sk.to - sk.from < SPLIT_MIN_TILES) return -1;
  const mid = sk.from + Math.floor((sk.to - sk.from) / 2);

  for (const stands of [standable, looseStandable]) {
    if (stands === undefined) continue;
    for (let d = 0; d <= Math.floor((sk.to - sk.from) / 4); d++) {
      if (mid + d < sk.to && course.free[mid + d] === 1 && stands(mid + d)) return mid + d;
      if (mid - d > sk.from && course.free[mid - d] === 1 && stands(mid - d)) return mid - d;
    }
  }
  for (let d = 0; d < sk.to - sk.from; d++) {
    if (mid + d < sk.to && course.free[mid + d] === 1) return mid + d;
    if (mid - d > sk.from && course.free[mid - d] === 1) return mid - d;
  }
  return -1;
}

export function sectionGrowth(cutEvery: number, tiles: number, lean = false): number {
  return lean ? 1 : Math.max(1, tiles / (2 * cutEvery));
}

export function teleStretchOf(cutEvery: number, sec: Pick<Section, "tele" | "tiles">): boolean {
  return sec.tele === true && sec.tiles > cutEvery;
}

export function longSection(cutEvery: number, tiles: number): boolean {
  return tiles > 2 * cutEvery;
}

export function capped(ticks: number, cap: number): number {
  return cap > 0 ? Math.min(ticks, cap) : ticks;
}

export const HINT_SLACK_MIN = 40;
export function hintSlack(ticks: number): number {
  return Math.max(HINT_SLACK_MIN, Math.ceil(ticks / 8) * 2);
}

export function jointCaps(opts: Pick<DuoSolverOpts, "jointDepth" | "jointTicks" | "cutEvery">, tiles: number, lean = false): { maxDepth: number; maxTicks: number } {
  const grow = sectionGrowth(opts.cutEvery, tiles, lean);
  return { maxDepth: Math.ceil(opts.jointDepth * grow), maxTicks: Math.ceil(opts.jointTicks * grow) };
}

export function bothTeesSolo(J: Float64Array, flags: number, S: number): boolean {
  if (S > FLAT_STRIDE) return J[DD_FLAT_SOLO] === 1 && J[S + DD_FLAT_SOLO] === 1;
  return (flags & HIDDEN_SOLO) !== 0 && ((flags >> 3) & HIDDEN_SOLO) !== 0;
}

export function soloOffOnPath(col: Collision, path: readonly number[]): boolean {
  const W = col.width;
  const H = col.height;
  for (const t of path) {
    const x = t % W;
    const y = Math.floor(t / W);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (x + dx < 0 || x + dx >= W || y + dy < 0 || y + dy >= H) continue;
        const i = (y + dy) * W + x + dx;
        if (col.tiles[i] === TILE_SOLO_DISABLE || (col.frontIndex !== undefined && col.frontIndex[i] === TILE_SOLO_DISABLE)) return true;
      }
    }
  }
  return false;
}

export function skipJointBothSolo(col: Collision, path: readonly number[], J: Float64Array, flags: number, S: number): boolean {
  return bothTeesSolo(J, flags, S) && !soloOffOnPath(col, path);
}

export function jointSkippable(col: Collision, path: readonly number[], J: Float64Array, flags: number, S: number, frozenStart: boolean, lastChance: boolean): boolean {
  return !frozenStart && !lastChance && !col.hasDoors && col.switchButtonNumbers.length === 0 && skipJointBothSolo(col, path, J, flags, S);
}

export function freezeNearPath(col: Collision, path: readonly number[], reachPx: number): boolean {
  const W = col.width;
  const H = col.height;
  const r = Math.ceil(reachPx / TILE);
  for (const t of path) {
    const x = t % W;
    const y = Math.floor(t / W);
    for (let ty = Math.max(0, y - r); ty <= Math.min(H - 1, y + r); ty++) {
      for (let tx = Math.max(0, x - r); tx <= Math.min(W - 1, x + r); tx++) {
        if (Math.hypot((tx - x) * TILE, (ty - y) * TILE) < reachPx && col.isAnyFreeze(tx * TILE + TILE / 2, ty * TILE + TILE / 2)) return true;
      }
    }
  }
  return false;
}

export function leanAttempt(opts: Pick<DuoSolverOpts, "leanMerged" | "cutEvery">, tiles: number, tries: number, ends: number, splittable: boolean): boolean {
  return opts.leanMerged && tries === 0 && ends === 0 && longSection(opts.cutEvery, tiles) && splittable;
}

export function standableGate(col: Collision, course: Course, k: number, loose = false): boolean {
  if (course.free[k] !== 1) return false;
  const W = col.width;
  const H = col.height;
  const t = course.path[k];
  const x = t % W;
  const y = Math.floor(t / W);
  const bad = (tx: number, ty: number): boolean => {
    const px = tx * TILE + TILE / 2;
    const py = ty * TILE + TILE / 2;
    return col.isAnyFreeze(px, py) || col.isDeepFreeze(px, py) || col.isDeath(px, py);
  };
  if (bad(x, y)) return false;
  for (const dx of [0, -1, 1]) {
    const cx = x + dx;
    if (cx < 0 || cx >= W) continue;

    if (!loose && dx !== 0 && col.isSolid(cx * TILE + TILE / 2, y * TILE + TILE / 2)) continue;
    for (let dy = 1; dy <= DUO_STAND_ROWS && y + dy < H; dy++) {
      if (!col.isSolid(cx * TILE + TILE / 2, (y + dy) * TILE + TILE / 2)) continue;
      if (!bad(cx, y + dy - 1)) return true;
      break;
    }
  }
  return false;
}

export function standGateSections(col: Collision, course: Course, secs: readonly Section[], maxMove = DUO_STAND_MOVE): Section[] {
  const last = course.path.length - 1;
  const fixed = new Set<number>([...(course.cuts ?? []), ...(course.checks ?? []), last]);
  for (const sec of secs) {
    if (sec.tele === true) {
      fixed.add(sec.from);
      fixed.add(sec.to);
    }
  }
  const out: Section[] = secs.map((sec) => ({ ...sec }));
  const at = (k: number): number => course.along[k];
  for (let i = 0; i + 1 < out.length; i++) {
    const b = out[i].to;
    if (fixed.has(b) || standableGate(col, course, b)) continue;

    let barrier = last;
    for (const f of fixed) if (f > b && f < barrier) barrier = f;
    const limit = Math.min(b + maxMove, barrier === last ? last - 1 : barrier);
    let to = -1;
    for (const loose of [false, true]) {

      for (let c = loose ? b : b + 1; c <= limit && to < 0; c++) if (standableGate(col, course, c, loose)) to = c;
      if (to >= 0) break;
    }
    if (to < 0 || to === b) continue;
    out[i] = { ...out[i], to, tiles: at(to) - at(out[i].from) };

    while (i + 1 < out.length && out[i + 1].to <= to) out.splice(i + 1, 1);
    out[i + 1] = { ...out[i + 1], from: to, tiles: at(out[i + 1].to) - at(to) };
  }
  return out.map((sec, idx) => ({ ...sec, idx }));
}

function runOn(p: Prog, extra: number, dx: number): Prog {
  const lastCode = p.codes.length > 0 ? p.codes[p.codes.length - 1] : MACRO_WAIT;
  const dir = Math.abs(dx) > RUN_ON_NEAR_VERTICAL ? Math.sign(dx) : lastCode >= 0 ? decodeMacro(lastCode).dir : 0;
  const run = encodeMacro({ dir, jump: 0, hook: 0, ang: 0 });
  const codes = [...p.codes];
  const edgeTicks = [...p.edgeTicks];
  for (let left = extra; left > 0; left -= MACRO_TICKS) {
    codes.push(run);
    edgeTicks.push(Math.min(MACRO_TICKS, left));
  }
  return { codes, edgeTicks };
}

function lengthened(codes: readonly number[], edgeTicks: readonly number[], e: number): Prog {
  const c = [...codes];
  const t = [...edgeTicks];
  if (c[e] === MACRO_WAIT || t[e] < MACRO_TICKS) t[e]++;
  else {
    c.splice(e + 1, 0, c[e]);
    t.splice(e + 1, 0, 1);
  }
  return { codes: c, edgeTicks: t };
}

export class DuoSolver {
  private readonly col: Collision;
  private readonly source: CourseSource;
  private readonly opts: DuoSolverOpts;
  private readonly resume: DuoSolution | null;
  private readonly gate: () => void;
  private readonly events: DuoSolverEvent[] = [];
  private readonly world: SimWorld;
  private readonly soundWorld: SimWorld;
  private readonly solo: SimWorld;
  private readonly S: number;

  private readonly ninjaAt: number;

  private readonly ninjaKeyOut = new Int32Array(NINJA_KEY_FIELDS);
  private secs: Section[] = [];

  private work = 0;

  private announced: DuoSection[] = [];
  private best: DuoSection[] = [];
  private readonly dead = new Set<string>();
  private readonly started = new Map<string, number>();

  private readonly climbs = new Map<string, number>();

  private readonly explores = new Map<string, number>();

  private readonly helps = new Map<string, number>();

  private readonly cargos = new Map<string, number>();
  private cargoWorld: SimWorld | null = null;

  private readonly cems = new Map<string, number>();

  private carryMemo: Section[] | null = null;

  private readonly autoCarry: boolean;

  private readonly stretchGoals = new Map<string, PathGoal>();
  private carryWhy = "";
  private carryLog: CarryCutNote[] = [];
  private parkLog: ParkNote[] = [];
  private corridorLog: CorridorNote[] = [];
  private flyLog: FlyNote[] = [];
  private doorLog: DoorNote[] = [];
  private planLog: PlanNote[] = [];

  private recIdx: Int32Array | null = null;
  private recFar: Int32Array | null = null;
  private readonly recGuides = new Map<string, number>();
  private recPlanLog: string[] = [];

  private anchorMap: AnchorMap | null = null;

  private readonly hammerPasses = new Map<string, number>();

  private readonly autoCounts = new Map<string, number>();
  private readonly autoMade = new Map<DuoSection, AutoRungName>();
  private autoPlan: { J: Float64Array; from: number; to: number; plan: HelperPlan | { why: string } } | null = null;
  private autoWon: AutoRungName | null = null;

  private readonly autoDoom = new WeakMap<Float64Array, { doomed: boolean; ticks: number; tee: number }>();

  private readonly rescueSecs = new Set<DuoSection>();

  private readonly heldEnds = new Map<string, { J: Float64Array; cands: Cand[] }>();

  private gainWork = 0;

  private lastGain = 0;
  private attempts = 0;

  private splits: number[] = [];

  private pendingWholes: Section[] = [];
  private t0 = 0;

  private startFlags = 0;

  private walkOff: WalkOff | null = null;
  private resumeFlags: number[] = [];

  private undeep: boolean | null = null;

  private campaign: { failTo: number; jFrom: number; furthestFrom: number; startWork: number; tookEnd?: boolean; origin?: { stack: Level[]; pending: Section[]; furthest: number; secs: { from: number; to: number }[] } } | null = null;

  private campaignSpan: { from: number; to: number } | null = null;
  private readonly campaigned = new Set<number>();

  private J0: Float64Array | null = null;

  private blocker: { from: number; to: number; starts: Float64Array[] } | null = null;

  private standMemo: Uint8Array | null = null;

  readonly autoTally: AutoTally = newAutoTally();
  autoEnded: AutoEnded[] = [];

  autoDoomedStarts = 0;
  backups = 0;

  deadSkips = 0;

  furthestPath = 0;
  simTicks = 0;

  maxGainGap = 0;

  get workSinceGain(): number {
    return this.workDone - this.lastGain;
  }
  oddRejected = 0;
  heldRejected = 0;

  carryRejected = 0;

  partnerRejected = 0;

  plasmaRejected = 0;

  get partnerTee(): number {
    return this.opts.partnerKeys;
  }

  readonly autoPartner: number;

  resumedSections = 0;

  verdict = "";

  constructor(col: Collision, source: CourseSource, opts: Partial<DuoSolverOpts> = {}, resume: DuoSolution | null = null, gate: () => void = () => {}) {

    if (!float32) throw new Error("the duo solver needs the float physics: setFloat32(true) (core/float.ts)");
    if (source.kind !== "race") throw new Error("the duo solver needs a race source (raceCourse.ts)");
    this.col = col;
    this.source = source;
    this.gate = gate;
    this.resume = resume;
    const defined = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) as Partial<DuoSolverOpts>;

    this.opts = { ...DEFAULT_DUO_OPTS, ...autoOptions(defined) };
    this.autoPartner = this.opts.auto && autoDummy(this.opts) ? autoPartnerTee(resume) : -1;

    if (this.opts.auto && this.opts.autoScale !== 1) {
      const f = (v: number): number => Math.max(1, Math.round(v * this.opts.autoScale));
      this.opts.tossTicks = f(this.opts.tossTicks);
      this.opts.landTicks = f(this.opts.landTicks);
      this.opts.cemTicks = f(this.opts.cemTicks);
    }
    this.autoCarry = defined.auto === true && defined.carryCut === undefined;

    if ((this.opts.park || this.opts.corridor || this.opts.flyAnchor || this.opts.door) && (!this.opts.carryCut || this.autoCarry)) throw new Error("the duo solver: opts.park, opts.corridor, opts.flyAnchor and opts.door need the caller's carry cut (opts.carryCut)");

    if (this.opts.plan !== null && (!this.opts.carryCut || this.autoCarry)) throw new Error("the duo solver: opts.plan needs the caller's carry cut (opts.carryCut)");

    if ((this.opts.door || this.opts.plan !== null) && !this.opts.cem && !this.opts.land && !this.opts.toss && !this.opts.auto) throw new Error("the duo solver: opts.door and opts.plan need opts.cem, opts.land or opts.toss (or opts.auto): their sections' batches are the CEM batch's");
    if (this.opts.recGuide !== null && this.opts.recGuide.plan.length > 0 && (!this.opts.carryCut || this.autoCarry)) throw new Error("the duo solver: the record plan needs the caller's carry cut (opts.carryCut)");
    if ((this.opts.corridor || this.opts.flyAnchor) && !this.opts.park) throw new Error("the duo solver: opts.corridor and opts.flyAnchor need opts.park");
    if ((this.opts.noPerch || this.opts.carrierWay || this.opts.chainedRun) && !this.opts.carryCut) throw new Error("the duo solver: opts.noPerch, opts.carrierWay and opts.chainedRun need a carry cut (opts.carryCut, or opts.auto)");
    if (this.opts.ropedRejoin && !this.opts.land && !this.opts.toss && !this.opts.auto) throw new Error("the duo solver: opts.ropedRejoin needs opts.land or opts.toss (or opts.auto)");
    this.opts.keep = Math.max(1, Math.floor(this.opts.keep));
    this.opts.maxBack = Math.max(0, Math.floor(this.opts.maxBack));
    this.opts.speedBack = Math.max(0, Math.floor(this.opts.speedBack));
    this.opts.soloLevels = Math.max(1, Math.floor(this.opts.soloLevels));
    this.opts.wallMs = Math.max(0, this.opts.wallMs);
    this.world = duoWorld(col);
    this.soundWorld = duoWorld(col);
    this.solo = soloWorld(col);
    this.S = this.world.flatStride;
    this.ninjaAt = ninjaFlatOffsetOf(col);
  }

  takeEvents(): DuoSolverEvent[] {
    return this.events.splice(0, this.events.length);
  }

  private progress(section: number, level: number, note: string): void {
    this.events.push({ t: "progress", done: this.best.length, total: Math.max(this.best.length, this.secs.length), section, level, note, work: this.workDone });
  }

  private announce(path: readonly DuoSection[]): void {
    let i = 0;
    while (i < this.announced.length && i < path.length && this.announced[i] === path[i]) i++;
    for (let j = i; j < path.length; j++) this.events.push({ t: "section", idx: j, sec: path[j] });
    this.announced = path.slice();
  }

  get workDone(): number {
    return this.simTicks + this.work;
  }

  private gained(): void {
    this.maxGainGap = Math.max(this.maxGainGap, this.workDone - this.lastGain);
    this.lastGain = this.workDone;
    this.gainWork = this.workDone;
  }

  private *flush(): Generator<number, void, void> {
    if (this.work <= 0) return;
    const w = this.work;
    this.work = 0;
    this.simTicks += w;
    this.gate();
    yield w;
  }

  private half(J: Float64Array, i: number): Float64Array {
    return J.slice(i * this.S, (i + 1) * this.S);
  }

  private fmt(J: Float64Array, i: number): string {
    const o = i * this.S;
    return `${(J[o + FLAT_POS_X] / TILE).toFixed(1)},${(J[o + FLAT_POS_Y] / TILE).toFixed(1)}${J[o + FLAT_FREEZE_LEFT] > 0 ? `F${J[o + FLAT_FREEZE_LEFT]}` : ""}`;
  }

  private sacrificeLine(sec: Section): boolean {
    if (this.undeep === null) this.undeep = hasUndeep(this.col);
    if (this.undeep) return false;
    const W = this.col.width;
    for (let i = sec.from; i <= sec.to; i++) {
      const t = this.source.course.path[i];
      if (this.col.isDeepFreeze((t % W) * TILE + TILE / 2, Math.floor(t / W) * TILE + TILE / 2)) return true;
      if (this.col.getSwitchType(t) === TILE_DFREEZE) {
        const n = this.col.getSwitchNumber(t);

        if (n === 0 || this.col.switchActiveByDefault(n)) return true;
      }
    }
    return false;
  }

  private standable(k: number): boolean {
    if (this.standMemo === null) this.standMemo = new Uint8Array(this.source.course.path.length);
    if (this.standMemo[k] === 0) this.standMemo[k] = standableGate(this.col, this.source.course, k) ? 1 : 2;
    return this.standMemo[k] === 1;
  }

  private mainCut(): Section[] {
    if (this.carryMemo !== null) return this.carryMemo.slice();
    const cut = this.source.cut(this.opts.cutEvery, 0);
    const secs = this.opts.standGates ? standGateSections(this.col, this.source.course, cut) : cut;
    if (!this.opts.carryCut) return secs;

    const line = secs.find((x) => this.sacrificeLine(x));
    const after = line === undefined ? -1 : line.to;
    this.carryLog = [];
    if (!this.autoCarry || after < 0) {

      const shaped = (launch: boolean): Section[] => {
        this.carryLog = [];
        let s = carryCut(this.col, this.source.course, secs, after, this.opts.cutEvery, this.carryLog, launch, this.opts.noPerch, this.opts.carrierWay, this.opts.chainedRun);

        if (this.opts.park) {
          this.parkLog = [];
          s = parkCut(this.col, this.source.course, s, after, this.opts.cutEvery, this.parkLog);

          if (this.opts.corridor) {
            this.corridorLog = [];
            s = corridorCut(this.col, this.source.course, s, after, this.opts.cutEvery, this.corridorLog);
          }

          if (this.opts.flyAnchor) {
            this.flyLog = [];
            s = flyCut(this.col, this.source.course, s, after, this.opts.cutEvery, this.flyLog);
          }
        }

        if (this.opts.door) {
          this.doorLog = [];
          s = doorCut(this.col, this.source.course, s, after, this.doorLog);
        }

        if (this.opts.plan !== null) {
          this.planLog = [];
          s = planCut(s, this.opts.plan, this.planLog);
        }

        if (this.opts.recGuide !== null && this.opts.recGuide.plan.length > 0) s = this.recPlanCut(s);
        return s;
      };
      this.carryMemo = shaped(this.opts.land || this.opts.auto);

      if (this.opts.auto && !this.opts.land && !this.resumeLiesOn(this.carryMemo)) {
        const old = shaped(false);
        if (this.resumeLiesOn(old)) {
          this.carryMemo = old;
          this.carryWhy = "auto: the caller's carry cut without the launch rule, the resumed route's";
        } else this.carryMemo = shaped(true);
      }
      return this.carryMemo.slice();
    }

    const variant = (launch: boolean | null): { secs: Section[]; log: CarryCutNote[]; why: string } => {
      const log: CarryCutNote[] = [];
      if (launch === null) return { secs: secs.slice(), log, why: "auto: no carry cut, the resumed route's" };
      return { secs: carryCut(this.col, this.source.course, secs, after, this.opts.cutEvery, log, launch, this.opts.noPerch, this.opts.carrierWay, this.opts.chainedRun), log, why: launch ? "" : "auto: the carry cut without the launch rule, the resumed route's" };
    };
    const first = variant(true);
    let pick = first;
    if (!this.resumeLiesOn(first.secs)) pick = [variant(false), variant(null)].find((v) => this.resumeLiesOn(v.secs)) ?? first;
    this.carryMemo = pick.secs;
    this.carryLog = pick.log;
    this.carryWhy = pick.why;
    return this.carryMemo.slice();
  }

  private resumeLiesOn(base: readonly Section[]): boolean {
    const r = this.resume;
    if (r === null || r.sections.length === 0) return true;
    const cut = this.splitsOn(base.slice(), r.splits ?? []);
    return cut !== null && r.sections.length <= cut.length && r.sections.every((x, i) => x.from === cut[i].from && x.to === cut[i].to);
  }

  carryCutNotes(): string[] {
    this.mainCut();
    const sp = (l: { row: number; x0: number; x1: number; stop?: true }): string => `r${l.row} x${l.x0}-${l.x1}${l.stop === true ? " stop" : ""}`;
    return [
      ...(this.carryWhy === "" ? [] : [`carry cut ${this.carryWhy}`]),
      ...this.carryLog.map((n) => `carry cut ${n.from}-${n.to}: ${n.chained !== undefined ? `(chained on from ${n.chained}) ` : ""}${n.chain === null ? `left as it was (${n.why})` : `${n.way === true ? "(the carrier's way) " : ""}${n.wayCapped === true ? "(the carrier's way gave up at its state cap: the plain chain) " : ""}${n.chain.map((c, i) => `${i === 0 ? (n.chained !== undefined ? "resting on " : "start area from ") : ""}r${c.ledge.row} x${c.ledge.x0}-${c.ledge.x1}`).join(" -> ")}`}`),
      ...this.parkLog.map((n) => `cargo park ${n.s}-${n.e}: ${n.why !== undefined ? `left as it was (${n.why})${n.chain === null ? "" : `; chain ${n.chain.map((c) => sp(c.ledge)).join(" -> ")}`}` : `chain ${n.chain!.map((c) => sp(c.ledge)).join(" -> ")}, crossing to ${n.zone!.map((b) => `${b.x0},${b.y0}`).join(" ")}, pull-out ${n.pull!.map((c) => sp(c.ledge)).join(" -> ")}`}`),
      ...this.corridorLog.map((n) => `corridor ${n.a}-${n.b}: ${n.why !== undefined ? `left as it was (${n.why})` : ""}${n.park !== undefined ? `${n.why !== undefined ? "; " : ""}park ${n.park.x},${n.park.row}` : ""}${n.chain !== undefined ? `, chain ${n.chain.map((c) => sp(c.ledge)).join(" -> ")}` : ""}${n.zone !== undefined ? `, crossing to ${n.zone.map((b) => `${b.x0},${b.y0}`).join(" ")}` : ""}${n.pull !== undefined ? `, pull-out ${n.pull.map((c) => sp(c.ledge)).join(" -> ")}` : ""}`),
      ...this.flyLog.map((n) => `flying anchor ${n.s}-${n.e}: ${n.why !== undefined ? `left as it was (${n.why})` : ""}${n.mouth !== undefined ? `${n.why !== undefined ? "; " : ""}mouth ${sp(n.mouth)}` : ""}${n.zone !== undefined ? `, zone ${n.zone} tiles` : ""}${n.box !== undefined ? `, box x${n.box.x0}-${n.box.x1} r${n.box.y0}-${n.box.y1}` : ""}${n.pull !== undefined ? `, pull-out ${n.pull.map(sp).join(" ")}${n.took !== undefined ? ` (takes ${n.took})` : ""}` : ""}`),
      ...this.planLog.map((n) => `plan ${n.after}-${n.upto}: ${n.why !== undefined ? `left out (${n.why})` : `${n.made} sections`}`),
      ...this.recPlanLog,
      ...this.doorLog.map((n) => `door after s${n.k} (ledge ${sp(n.ledge)}): column x${n.column}${n.notch !== undefined ? `, notch ${sp(n.notch)}` : ""}${n.pocket !== undefined ? `, pocket ${n.pocket} stands` : ""}${n.drag !== undefined ? `, drag zone ${n.drag} tiles` : ""}${n.why !== undefined ? `: left as it was (${n.why})` : ""}`),
    ];
  }

  private goalOf(sec: Section): PathGoal {

    if (sec.plan?.sacrifice !== undefined && sec.ledge !== undefined) return { ...ledgeGoal(sec.ledge), ...(sec.cross !== undefined ? { carrierZone: sec.cross } : {}), cargoAlone: true, switchOff: sec.plan.sacrifice };

    if (sec.plan !== undefined && sec.ledge !== undefined) return { ...ledgeGoal(sec.ledge), ...(sec.cross !== undefined ? { carrierZone: sec.cross } : {}), ...(sec.alone === true ? { cargoAlone: true } : {}), ...(sec.cross !== undefined && sec.plan.rec?.stand === true ? { carrierStop: true as const } : {}) };

    if (sec.ledge !== undefined && sec.cross !== undefined && sec.fly !== undefined) return { ...ledgeGoal(sec.ledge), carrierZone: sec.cross, cargoHeld: true };

    if (sec.ledge !== undefined && sec.cross !== undefined) return { ...ledgeGoal(sec.ledge), carrierZone: sec.cross };

    if (sec.ledge !== undefined && sec.alone === true) return { ...ledgeGoal(sec.ledge), cargoAlone: true };
    if (sec.ledge !== undefined) return ledgeGoal(sec.ledge);

    if (this.opts.teleStretch && teleStretchOf(this.opts.cutEvery, sec)) {
      const key = `${sec.from}-${sec.to}`;
      let g = this.stretchGoals.get(key);
      if (g === undefined) {
        g = { ...this.source.goal(sec), enter: true, partnerPass: true };
        this.stretchGoals.set(key, g);
      }
      return g;
    }
    return this.source.goal(sec);
  }

  private splitAt(k: number): number {
    const course = this.source.course;

    if (this.secs[k].ledge !== undefined) return -1;
    return this.opts.split ? splitPoint(course, this.secs[k], this.opts.standGates ? (i) => this.standable(i) : undefined, this.opts.standGates ? (i) => standableGate(this.col, course, i, true) : undefined) : -1;
  }

  cutPreview(n: number): string[] {
    return this.mainCut().slice(0, n).map((x) => `${x.from}-${x.to}`);
  }

  get deadStarts(): number {
    return this.dead.size;
  }

  private deadKey(k: number, J: Float64Array, flags: number, run: boolean): string {
    const sec = this.secs[k];
    const S = this.S;
    const tee = (i: number): string => {
      const o = i * S;
      return `${stateKeyOf(J.subarray(o, o + S))};${J[o + FLAT_DEEP_FROZEN]}${J[o + FLAT_HOOKED_PLAYER]}${J[o + FLAT_WEAPON]}${J[o + FLAT_RELOAD] > 0 ? 1 : 0}${J[o + FLAT_ALIVE] === 1 ? "" : "D"}`;
    };

    const nj = this.ninjaAt;
    let ninja = "";
    if (nj >= 0) {
      const out = this.ninjaKeyOut;
      ninjaKeyInto(J, 0, nj, out);
      const b = out.join(",");
      ninjaKeyInto(J, S, nj, out);
      ninja = `|n${b}|n${out.join(",")}`;
    }
    return `${sec.from}-${sec.to}|${tee(0)}|${tee(1)}|${S > FLAT_STRIDE ? `${J.subarray(FLAT_STRIDE, nj >= 0 ? nj : S).join(",")}|${J.subarray(S + FLAT_STRIDE, S + FLAT_STRIDE + DD_FLAGS).join(",")}` : ""}${ninja}|${flags}${run ? "|run" : ""}`;
  }

  *run(): Generator<number, DuoSolution, void> {
    this.secs = this.mainCut();

    this.t0 = this.opts.startMs ?? this.opts.clock();
    const f0: { flags: number; walk?: WalkOff } = { flags: 0 };
    const J0 = duoStart(this.col, this.source, this.opts.naturalStart, f0, this.opts.walkOffStart);
    this.J0 = J0;
    this.startFlags = f0.flags;
    this.walkOff = f0.walk ?? null;
    const end = yield* this.walk(J0);
    return this.finish(J0, end);
  }

  private finish(J0: Float64Array, end: { complete: boolean; why: string }): DuoSolution {
    let path = this.best.slice();
    let complete = end.complete;

    if (!complete) while (path.length > 0 && this.rescueSecs.has(path[path.length - 1])) path.pop();
    let why = end.why;

    let stitched: ReturnType<typeof duoStitch> | null = null;
    let died: DuoSolution["died"];
    while (path.length > 0) {
      const draft = this.solutionOf(path, complete);
      try {

        stitched = duoStitch(this.col, draft, this.startFlags, false);
        died = undefined;
        if (stitched.deaths.length > 1 || stitched.deaths.some((d) => d.respawned || d.tick < 1)) throw new DuoStitchError(stitched.sectionAt[Math.max(0, stitched.deaths[0].tick - 1)] ?? 0, `the route has more than one death, or a tee that comes back (${stitched.deaths.map((d) => `tee ${d.tee} at tick ${d.tick}`).join(", ")})`);
        if (stitched.deaths.length === 1) {
          died = { tee: stitched.deaths[0].tee, tick: stitched.deaths[0].tick };
          duoStitch(this.col, { ...draft, version: duoVersionOf(draft.sections, died, this.walkOff ?? undefined), died }, this.startFlags);
        }
        const total = stitched.tapes[0].length;
        const S2 = 2 * this.S;
        const sectionOf = (diff: number): number => stitched === null ? 0 : stitched.sectionAt[Math.max(0, Math.min(total - 1, Math.floor(diff / S2) - 1))] ?? 0;
        const replay = playTapes(duoWorld(this.col), J0, stitched.tapes, total, this.startFlags);
        let diff = firstDifference(replay, stitched.states);
        if (diff >= 0) throw new DuoStitchError(sectionOf(diff), `the whole route replays to another state at tick ${Math.floor(diff / S2)} (number ${diff % S2})`);

        const counted = playTapes(duoWorld(this.col), J0, [pressCounted(stitched.tapes[0]), pressCounted(stitched.tapes[1])], total, this.startFlags);
        diff = firstDifference(counted, replay);
        if (diff >= 0) throw new DuoStitchError(sectionOf(diff), `the route with the fire as a press counter plays another state at tick ${Math.floor(diff / S2)} (number ${diff % S2})`);
        this.verdict = `byte-exact (${total} ticks x 2 tees), the same with the fire as a press counter`;
        break;
      } catch (err) {
        if (!(err instanceof DuoStitchError)) throw err;
        const bad = err.section < 0 ? 0 : Math.min(err.section, path.length);
        this.verdict = `DIFFERS: ${err.message}; kept ${bad} sections`;
        why = `the route did not replay (${err.message}): kept the verified prefix`;
        path = path.slice(0, Math.min(bad, path.length - 1));
        complete = false;
        stitched = null;
      }
    }
    if (path.length === 0) this.verdict = "no sections";
    const sol = this.solutionOf(path, complete, path.length > 0 ? died : undefined);
    if (stitched !== null) sol.sections.forEach((sec, i) => (sec.inputs = (stitched as NonNullable<typeof stitched>).sectionTapes[i]));

    this.autoEnded = path.flatMap((sec, i) => {
      const rung = this.autoMade.get(sec);
      return rung === undefined ? [] : [{ idx: i, from: sec.from, to: sec.to, rung }];
    });
    this.announce(path);
    if (complete) this.events.push({ t: "done", sol });
    else this.events.push({ t: "failed", why: why === "" ? "the route stops before the finish" : why, sol });
    return sol;
  }

  private cutsFor(path: readonly DuoSection[]): number[] {
    const main = new Set(this.mainCut().map((x) => x.to));
    const reach = reachOf(path);
    const out = new Set<number>();
    for (const sec of path) if (!main.has(sec.to)) out.add(sec.to);

    for (const mid of this.splits) if (mid > reach && !this.pendingWholes.some((w) => w.from < mid && mid < w.to)) out.add(mid);
    return [...out].sort((a, b) => a - b);
  }

  cutPrintOf(): CutPrint {
    const o = this.opts;
    const on: [string, boolean][] = [["carryCut", o.carryCut], ["park", o.park], ["corridor", o.corridor], ["flyAnchor", o.flyAnchor], ["noPerch", o.noPerch], ["carrierWay", o.carrierWay], ["chainedRun", o.chainedRun], ["door", o.door], ["plan", o.plan !== null], ["recPlan", (o.recGuide?.plan.length ?? 0) > 0], ["recPlanCut", o.recGuide?.cut === true], ["autoCarry", this.autoCarry]];
    return {
      cut: hex32(this.mainCut().map((s) => `${s.from}-${s.to}`).join(",")),
      shapers: on.filter(([, v]) => v).map(([k]) => k),
      ...(o.plan !== null ? { plan: hex32(JSON.stringify(o.plan)) } : {}),
    };
  }

  resumeWhy = "";

  private cutWhyOf(r: DuoSolution): string {
    const cut = this.cutWith(r.splits ?? []);
    const i = cut === null ? -1 : r.sections.findIndex((x, q) => q >= cut.length || x.from !== cut[q].from || x.to !== cut[q].to);
    const where = cut === null ? " (its splits fall in no section of this run's cut)" : i >= 0 ? ` (its section ${i} ${r.sections[i].from}-${r.sections[i].to}, this cut's ${i < cut.length ? `${cut[i].from}-${cut[i].to}` : "none"})` : "";
    const was = r.cutPrint;
    if (was === undefined) return `cut differs: the stored sections do not lie on this run's cut${where}`;
    const now = this.cutPrintOf();
    const sw: Record<string, string> = { carryCut: "--carrycut", park: "--park", corridor: "--corridor", flyAnchor: "--flyanchor", noPerch: "--noperch", carrierWay: "--carrierway", chainedRun: "--chainedrun", door: "--door", plan: "--plan", recPlan: "--recplan", recPlanCut: "--recplancut", autoCarry: "--auto's own carry cut" };
    const named = (xs: string[], print: CutPrint): string => xs.map((x) => (x === "plan" && print.plan !== undefined ? `--plan ${print.plan}` : (sw[x] ?? x))).join(" ");
    if ((was.plan ?? "") !== (now.plan ?? "") && was.shapers.includes("plan") && now.shapers.includes("plan")) return `cut differs: the store was made with --plan ${was.plan}, this run's --plan is ${now.plan}${where}`;
    const gone = was.shapers.filter((x) => !now.shapers.includes(x));
    const added = now.shapers.filter((x) => !was.shapers.includes(x));
    if (gone.length + added.length > 0) return `cut differs: the store was made${gone.length > 0 ? ` with ${named(gone, was)}` : ""}${gone.length > 0 && added.length > 0 ? " and" : ""}${added.length > 0 ? ` without ${named(added, now)}` : ""}${where}`;
    return `cut differs: the store's cut ${was.cut}, this run's ${now.cut} (the same switches: another map version, cut length or code)${where}`;
  }

  private solutionOf(path: DuoSection[], complete: boolean, died?: DuoSolution["died"]): DuoSolution {
    const lastPath = this.source.course.path.length - 1;
    const cuts = this.cutsFor(path);
    return {
      version: duoVersionOf(path, died, this.walkOff ?? undefined),
      physicsVersion: PHYSICS_VERSION,
      kind: "duo",
      courseHash: raceCourseHash(this.source.course),
      order: "tee1First",
      key: "",
      cutEvery: this.opts.cutEvery,
      ...(cuts.length > 0 ? { splits: cuts } : {}),
      ...(this.startFlags !== 0 ? { startFlags: this.startFlags } : {}),
      ...(this.walkOff !== null ? { walkOff: { spawn: { ...this.walkOff.spawn }, dir: this.walkOff.dir, ticks: this.walkOff.ticks } } : {}),
      ...(died === undefined ? {} : { died }),
      cutPrint: this.cutPrintOf(),
      sections: path.map((s) => ({ ...s })),
      solvedPrefix: path.length,
      total: Math.max(path.length, this.cutWith(cuts)?.length ?? this.secs.length),
      complete: complete && path.length > 0 && path[path.length - 1].to >= lastPath,
      bestTicks: path.reduce((a, s) => a + s.ticks, 0),
      attempts: this.attempts,
    };
  }

  private hintCands(k: number, J: Float64Array, flags: number): Cand[] {
    const hint = this.opts.hint;
    const sec = this.secs[k];
    const h = hint?.sections.find((x) => x.from === sec.from && x.to === sec.to);
    if (hint === null || h === undefined || h.startState.length !== J.length) return [];
    const ts = this.opts.clock();
    const goal = this.goalOf(sec);
    const limit = h.ticks + hintSlack(h.ticks);
    const pad = (tape: readonly PlayerInput[]): PlayerInput[] => {
      const out = tape.slice(0, limit);
      while (out.length < limit) out.push(emptyInput());
      return out;
    };
    const same = h.startState.every((v, j) => v === J[j]);
    const tries: { rec: Pick<DuoSection, "mode" | "solo" | "joint" | "tape">; tapes: [PlayerInput[], PlayerInput[]]; macroTicks: number; label: string }[] = [];
    try {
      if (h.mode === "joint" && h.joint !== undefined) {
        const total = h.joint.stepTicks.reduce((a, b) => a + b, 0);
        const r = replayJoint(this.world, J, h.joint.codes, h.joint.stepTicks, Math.min(total, limit), flags);
        tries.push({ rec: { mode: "joint", joint: h.joint }, tapes: [pad(r.inputs[0]), pad(r.inputs[1])], macroTicks: r.ticks, label: "macros" });
      } else if ((h.mode === "solo" || h.mode === "seq") && h.solo !== undefined) {
        const t = duoTapesOf(this.world, this.solo, { mode: h.mode, ticks: limit, startState: J, solo: h.solo }, flags);
        tries.push({ rec: { mode: h.mode, solo: h.solo }, tapes: [t[0], t[1]], macroTicks: Infinity, label: "programs" });
      }
    } catch {

    }
    tries.push({ rec: { mode: "tape" }, tapes: [pad(h.inputs[0]), pad(h.inputs[1])], macroTicks: Infinity, label: "inputs" });
    const out: Cand[] = [];
    let made = 0;
    for (const tr of tries) {
      const early = this.check(J, goal, tr.tapes, limit, undefined, flags, undefined, undefined, k);
      if (early === null) continue;
      const ends = [early];
      if (h.ticks > early.ticks && h.ticks <= limit) {
        const own = this.check(J, goal, tr.tapes, limit, h.ticks, flags, undefined, undefined, k);
        if (own !== null) ends.push(own);
      }
      for (const w of ends) {

        const rec = tr.rec.mode === "joint" && w.ticks > tr.macroTicks ? { mode: "tape" as const } : tr.rec;
        const cut: [PlayerInput[], PlayerInput[]] = [tr.tapes[0].slice(0, w.ticks), tr.tapes[1].slice(0, w.ticks)];
        const c = this.candOf(k, J, w, rec.mode === "tape" ? { mode: "tape", tape: { runs: [tapeRunsOf(cut[0]), tapeRunsOf(cut[1])] } } : rec, flags);
        made++;
        if (c !== null && c.sound) out.push(c);
      }
    }

    if (same) {
      const endFlags = this.hintFlags(h, J, flags);
      const e = h.endState;
      const snd = soundJointEnd(this.col, this.soundWorld, e, endFlags, (e[FLAT_ALIVE] !== 1 ? 1 : 0) | (e[this.S + FLAT_ALIVE] !== 1 ? 2 : 0), false, this.opts.partnerKeys);
      this.work += snd.ticks;
      if (snd.sound) out.push({ sec: { ...h, idx: k, startState: J.slice(), endState: e.slice(), inputs: [h.inputs[0].slice(), h.inputs[1].slice()] }, sound: true, flags: endFlags, ...(snd.rope === true ? { rope: true as const } : {}) });
    }
    const kept = this.ranked(out);
    this.progress(k, 0, `s${k} ${sec.from}-${sec.to} hint (${h.mode} ${h.ticks}t${same ? ", its own start" : ""}): ${kept.length} ends [${kept.map((c) => `${c.sec.mode} ${c.sec.ticks}t`).join(", ")}] of ${made} windows (${((this.opts.clock() - ts) / 1000).toFixed(1)}s)`);
    return kept;
  }

  private hintFlags(h: DuoSection, J: Float64Array, flags: number): number {
    playTapes(this.world, J, h.inputs, h.ticks, flags);
    this.work += h.ticks;
    return jointFlagsOf(this.world);
  }

  polishBatch(secs: readonly Section[], k: number, J: Float64Array, flags: number, kind: "solo" | "joint" | "explore" | "helper", salt = 0, over?: Partial<ExploreOpts>): { cands: { sec: DuoSection; sound: boolean; flags: number }[]; ticks: number; notes: string[] } {
    this.secs = secs.slice();
    this.t0 = this.opts.clock();
    this.takeEvents();
    const before = this.workDone;
    const frozen = J[FLAT_FREEZE_LEFT] > 0 || J[this.S + FLAT_FREEZE_LEFT] > 0 || J[FLAT_ALIVE] !== 1 || J[this.S + FLAT_ALIVE] !== 1;
    const o = over === undefined ? undefined : { opts: over, window: 0 };
    const helper = (): Generator<number, Cand[], void> => {
      const h = this.helperOf(k, J);
      if ("why" in h) {
        this.progress(k, 1, `s${k} helper: none (${h.why})`);
        return (function* (): Generator<number, Cand[], void> {
          return [];
        })();
      }
      return this.exploreBatch(k, J, flags, this.opts.helperTicks, "helper (polish)", (HELPER_SALT ^ salt) >>> 0, h, o);
    };
    const gen = kind === "solo" ? (frozen ? null : this.soloBatch(k, J, flags, false, undefined, this.runOnAt(k))) : kind === "joint" ? this.jointBatch(k, J, flags) : kind === "helper" ? helper() : this.exploreBatch(k, J, flags, this.opts.exploreTicks, "explore (polish)", salt, undefined, o);
    let made: Cand[] = [];
    if (gen !== null) {
      let r = gen.next();
      while (r.done !== true) r = gen.next();
      made = r.value;
    }

    const cap = this.opts.windowCap;
    return { cands: made.filter((c) => cap <= 0 || c.sec.ticks <= cap).map((c) => ({ sec: c.sec, sound: c.sound, flags: c.flags })), ticks: this.workDone - before, notes: this.takeEvents().flatMap((e) => (e.t === "progress" ? [e.note] : [])) };
  }

  judgeTapes(secs: readonly Section[], k: number, J: Float64Array, flags: number, tapes: readonly [readonly PlayerInput[], readonly PlayerInput[]], limit = Math.max(tapes[0].length, tapes[1].length), endAt?: number): { sec: DuoSection; sound: boolean; flags: number } | null {
    this.secs = secs.slice();
    const goal = this.goalOf(this.secs[k]);
    const pad = (tape: readonly PlayerInput[]): PlayerInput[] => {
      const out = tape.slice(0, limit);
      while (out.length < limit) out.push(emptyInput());
      return out;
    };
    const tp: [PlayerInput[], PlayerInput[]] = [pad(tapes[0]), pad(tapes[1])];
    const w = this.check(J, goal, tp, limit, endAt, flags, goal.switchOff, undefined, k);
    if (w === null) return null;
    const cut: [PlayerInput[], PlayerInput[]] = [tp[0].slice(0, w.ticks), tp[1].slice(0, w.ticks)];
    const c = this.candOf(k, J, w, { mode: "tape", tape: { runs: [tapeRunsOf(cut[0]), tapeRunsOf(cut[1])] } }, flags);
    return c === null ? null : { sec: c.sec, sound: c.sound, flags: c.flags };
  }

  private cutWith(splits: readonly number[]): Section[] | null {
    return this.splitsOn(this.mainCut(), splits);
  }

  private splitsOn(secs: Section[], splits: readonly number[]): Section[] | null {
    const course = this.source.course;
    for (const mid of [...splits].sort((a, b) => a - b)) {
      const k = secs.findIndex((x) => x.from < mid && mid < x.to);
      if (k < 0 || secs[k].tele === true || course.free[mid] !== 1) return null;
      cutSection(course, secs, k, mid);
    }
    return secs;
  }

  sectionsFor(splits: readonly number[] = []): Section[] | null {
    return this.cutWith(splits);
  }

  wallBatch(secs: readonly Section[], k: number, J: Float64Array, flags: number, kind: "solo" | "joint" | "climb" | "explore" | "helper" | "cargo" | "cem" | "auto"): { ends: { ticks: number; mode: string; sound: boolean }[]; ticks: number; notes: string[]; skipped?: string; rung?: AutoRungName } {
    this.secs = secs.slice();
    this.t0 = this.opts.clock();
    this.takeEvents();
    const before = this.workDone;
    if (kind === "solo" && (J[FLAT_FREEZE_LEFT] > 0 || J[this.S + FLAT_FREEZE_LEFT] > 0 || J[FLAT_ALIVE] !== 1 || J[this.S + FLAT_ALIVE] !== 1)) return { ends: [], ticks: 0, notes: [], skipped: "a tee starts frozen" };
    const gen = kind === "solo" ? this.soloBatch(k, J, flags, false, undefined, this.runOnAt(k)) : kind === "joint" ? this.jointBatch(k, J, flags) : kind === "climb" ? this.climbBatch(k, J, flags) : kind === "helper" ? this.helperBatch(k, J, flags) : kind === "cargo" ? this.cargoBatch(k, J, flags) : kind === "cem" ? this.cemBatch(k, J, flags) : kind === "auto" ? this.autoWall(k, J, flags) : this.exploreBatch(k, J, flags);
    let r = gen.next();
    while (r.done !== true) r = gen.next();
    return { ends: r.value.map((c) => ({ ticks: c.sec.ticks, mode: c.sec.mode, sound: c.sound })), ticks: this.workDone - before, notes: this.takeEvents().flatMap((e) => (e.t === "progress" ? [e.note] : [])), ...(kind === "auto" && this.autoWon !== null ? { rung: this.autoWon } : {}) };
  }

  private adoptResume(J0: Float64Array): DuoSection[] {
    const r = this.resume;
    if (r === null) return [];
    const refuse = (why: string): DuoSection[] => {
      this.resumeWhy = why;
      return [];
    };
    if ((r.version !== DUO_SOLUTION_VERSION && r.version !== DUO_DEATH_VERSION && r.version !== DUO_TAPE_VERSION && r.version !== DUO_WALKOFF_VERSION) || r.physicsVersion !== PHYSICS_VERSION || r.kind !== "duo" || r.order !== "tee1First") return refuse("another record or physics version");
    const mis = duoMismatch(r, this.source);
    if (mis !== null) return refuse(mis);

    const S2 = 2 * this.S;
    const older = isPreNinjaRoute(this.col, r.sections, 2);
    const odd = older ? undefined : r.sections.find((s) => s.startState.length !== S2 || s.endState.length !== S2);
    if (odd !== undefined) {
      this.progress(0, 0, `stored route refused: its states take ${odd.startState.length} / ${odd.endState.length} numbers, this map's take ${S2}: starting over`);
      return refuse(`its states take ${odd.startState.length} / ${odd.endState.length} numbers, this map's take ${S2}`);
    }

    if ((r.startFlags ?? 0) !== this.startFlags) return refuse(`it starts with flags ${r.startFlags ?? 0}, this run's start has ${this.startFlags}`);
    const cut = this.cutWith(r.splits ?? []);
    if (cut === null) return refuse(this.cutWhyOf(r));
    if (r.sections.length === 0) {
      this.secs = cut;
      this.splits = [...(r.splits ?? [])];
      return [];
    }
    if (r.sections.length > cut.length) return refuse(this.cutWhyOf(r));
    for (const [i, s] of r.sections.entries()) if (s.idx !== i || s.from !== cut[i].from || s.to !== cut[i].to) return refuse(this.cutWhyOf(r));
    if (older ? !holdsPreNinjaState(this.col, J0, r.sections[0].startState, 2) : !J0.every((v, j) => v === r.sections[0].startState[j])) return refuse("its first section starts in another state than this run's start (another start: the natural start, the walk-off)");
    try {
      const st = duoStitch(this.col, r, this.startFlags);
      this.resumeFlags = st.flags;
      this.secs = cut;
      this.splits = [...(r.splits ?? [])];
      const out = (older ? sectionsWithStates(r.sections, st.states, st.gateAt, S2) : r.sections).map((s, i) => ({ ...s, startState: s.startState.slice(), endState: s.endState.slice(), inputs: st.sectionTapes[i] }));

      if (st.endOverflow === true && out.length < cut.length) {
        out.pop();
        this.progress(out.length, 0, `the stored route's last section ends with more plasma bullets in flight than its state keeps: resumed without it`);
      }
      this.resumedSections = out.length;
      return out;
    } catch (err) {
      return refuse(`it does not replay (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  private newLevel(k: number, J: Float64Array, flags: number, rescueStart = false): Level {

    const range = k < this.secs.length ? `${this.secs[k].from}-${this.secs[k].to}` : "end";
    this.started.set(range, (this.started.get(range) ?? 0) + 1);
    return { k, J, flags, cands: [], idx: 0, batch: 0, ...(rescueStart ? { rescueStart: true as const, rescueOrigin: true as const } : {}) };
  }

  private rejudge(prefix: DuoSection[]): { prefix: DuoSection[]; rescueEnd: boolean } {
    let rescueEnd = false;
    for (const [i, sec] of prefix.entries()) {
      const e = sec.endState;
      const dead = (e[FLAT_ALIVE] !== 1 ? 1 : 0) | (e[this.S + FLAT_ALIVE] !== 1 ? 2 : 0);
      const flags = this.resumeFlags[sec.idx + 1] ?? 0;
      const masks = [dead];
      if (this.opts.parkOk && this.opts.station && this.col.hasDoors) for (const h of [0, 1]) if ((dead & (1 << h)) === 0) masks.push(dead | (1 << h));
      const verdicts = masks.map((m) => soundJointEnd(this.col, this.soundWorld, e, flags, m, this.opts.hammerHit, this.opts.partnerKeys));
      if (verdicts.every((v) => v.lost === true)) {
        this.progress(sec.idx, 3, `resume: the end of section ${sec.idx} ${sec.from}-${sec.to} has a lost tee: the stored prefix is cut to ${i} sections`);
        return { prefix: prefix.slice(0, i), rescueEnd: false };
      }
      rescueEnd = verdicts[0].rescue === true;
    }
    return { prefix, rescueEnd };
  }

  private *walk(J0: Float64Array): Generator<number, { complete: boolean; why: string }, void> {
    const S = this.S;
    const stack: Level[] = [];
    const judged = this.rejudge(this.adoptResume(J0));
    const prefix = judged.prefix;
    if (judged.rescueEnd) this.rescueSecs.add(prefix[prefix.length - 1]);
    const secs = this.secs;
    for (const sec of prefix) {

      if (this.opts.reopen) this.started.set(`${sec.from}-${sec.to}`, (this.started.get(`${sec.from}-${sec.to}`) ?? 0) + 1);
      stack.push({ k: sec.idx, J: sec.startState, flags: this.resumeFlags[sec.idx] ?? 0, cands: [{ sec, sound: true, flags: this.resumeFlags[sec.idx + 1] ?? 0, ...(judged.rescueEnd && sec === prefix[prefix.length - 1] ? { rescue: true } : {}) }], idx: 1, batch: this.opts.reopen ? 0 : 3, ...(this.opts.auto ? { earlyEnds: 1 } : {}) });
    }
    if (prefix.length > 0) {
      this.best = prefix.slice();
      this.announce(prefix);
      this.progress(prefix.length, 0, `resumed with ${prefix.length} sections`);
    }
    if (secs.length === 0) return { complete: false, why: "the course has no sections" };
    stack.push(this.newLevel(prefix.length, prefix.length === 0 ? J0.slice() : prefix[prefix.length - 1].endState, prefix.length === 0 ? this.startFlags : (this.resumeFlags[prefix.length] ?? 0), judged.rescueEnd));

    let furthest = prefix.length;
    this.gainWork = this.lastGain = this.workDone;
    for (;;) {
      const top = stack[stack.length - 1];
      if (top === undefined) {
        const g = yield* this.giveUp(stack, furthest, this.blocker, "no level left");
        if (g >= 0) {
          furthest = g;
          continue;
        }
        return this.giveUpEnd("no section has an end");
      }
      if (top.k >= secs.length) return { complete: true, why: "" };
      if (this.opts.limit > 0 && top.k >= this.opts.limit) return { complete: false, why: `stopped at the section limit (${this.opts.limit})` };
      if (this.opts.stopAt > 0 && top.k < secs.length && secs[top.k].from >= this.opts.stopAt) return { complete: false, why: `stopped at the label ${this.opts.stopAt} (section ${top.k} starts at ${secs[top.k].from})` };
      if (this.opts.wallMs > 0 && this.opts.clock() - this.t0 > this.opts.wallMs) return { complete: false, why: `stopped at the wall-time cap (${(this.opts.wallMs / 1000).toFixed(0)} s)` };

      if (this.opts.climb && this.opts.stallRescue && this.opts.stallTicks > 0 && this.workDone - this.gainWork > this.opts.stallTicks && (!this.campaignActive() || (this.campaign !== null && this.workDone - this.campaign.startWork > 2 * this.opts.stallTicks))) {
        const rescued = yield* this.stallRescue(stack, this.furthestBefore(furthest), `no gain for ${((this.workDone - this.gainWork) / 1e6).toFixed(1)}M ticks`);
        this.gainWork = this.workDone;
        if (rescued >= 0) {
          furthest = rescued;
          this.campaign = null;
        }
        continue;
      }
      if (top.idx >= top.cands.length) {

        if (top.hintOnly === true) {
          top.cands = [];
          top.idx = 0;
          delete top.hintOnly;
        } else if (this.opts.hint !== null && top.hinted !== true && top.batch === 0 && top.cands.length === 0 && top.speed === undefined) {
          top.hinted = true;
          const made = this.hintCands(top.k, top.J, top.flags);
          if (made.length > 0) {
            top.cands = made;
            top.idx = 0;
            top.hintOnly = true;
            continue;
          }
        }

        if (top.batch === 0 || top.batch === 1) {
          const ts = this.opts.clock();

          const sacrificeFirst = this.opts.sacrificeSkip && this.sacrificeLine(secs[top.k]);
          const kind = (top.batch === 0) !== sacrificeFirst ? "solo" : "joint";
          const tries = (this.started.get(`${secs[top.k].from}-${secs[top.k].to}`) ?? 1) - 1;
          top.batch = top.batch === 0 ? 1 : 2;
          this.attempts++;
          let made: Cand[] = [];
          let soloSkipped = false;
          const sec = secs[top.k];

          const cuttable = top.split !== true && this.splitAt(top.k) >= 0;
          const lean = leanAttempt(this.opts, sec.tiles, tries, top.cands.length, cuttable);
          if (lean) top.lean = true;

          const frozenStart = top.J[FLAT_FREEZE_LEFT] > 0 || top.J[S + FLAT_FREEZE_LEFT] > 0 || top.J[FLAT_ALIVE] !== 1 || top.J[S + FLAT_ALIVE] !== 1;
          if (this.opts.skipBatch?.(top.k, kind, tries, secs[top.k], top.J) === true) made = [];
          else if (kind === "solo") {
            const run = top.speed !== undefined || this.runOnAt(top.k);
            if (run) top.run = true;
            if (!frozenStart) made = yield* this.soloBatch(top.k, top.J, top.flags, lean, top.speed, run);
          } else if (this.opts.joint && top.speed === undefined) {

            soloSkipped = this.opts.soloSkip && jointSkippable(this.col, this.source.course.path.slice(sec.from, sec.to + 1), top.J, top.flags, S, frozenStart, top.cands.length === 0 && !cuttable);
            if (!soloSkipped) {

              const fromRescue = (this.opts.hammerHit || this.opts.auto) && top.rescueStart === true;
              made = yield* this.jointBatch(top.k, top.J, top.flags, lean, fromRescue);
              if (fromRescue) delete top.rescueStart;
            }
          }
          yield* this.flush();

          top.cands = top.cands.concat(made.filter((c) => !top.cands.some((o) => o.flags === c.flags && sameJointEnd(o.sec.endState, c.sec.endState, S, this.opts.endPx))));
          const ends = top.cands.slice(top.idx).map((c) => `${c.sec.mode} ${c.sec.ticks}t${c.sound ? "" : " UNSOUND"}${c.rescue === true ? " RESCUE" : ""}${c.rope === true ? " ROPE" : ""}`).join(", ");
          this.progress(top.k, top.batch === 1 ? 0 : 1, `s${top.k} ${sec.from}-${sec.to} ${kind}${top.speed !== undefined ? ` (speed ${top.speed})` : kind === "solo" && this.runOnAt(top.k) ? " (run on)" : ""}${lean && !soloSkipped && !(kind === "solo" && frozenStart) ? " (lean)" : ""}${kind === "solo" && frozenStart ? " (skipped: a tee starts frozen)" : ""}${soloSkipped ? " (skipped: both tees solo)" : ""}${sacrificeFirst ? (kind === "joint" ? " (first: a sacrifice start line)" : " (after the joint beams: a sacrifice start line)") : ""} from A ${this.fmt(top.J, 0)} B ${this.fmt(top.J, 1)}: ${top.cands.length - top.idx} ends [${ends}] (${((this.opts.clock() - ts) / 1000).toFixed(1)}s)`);
          continue;
        }

        if (top.speed !== undefined && top.cands.length === 0) {
          stack.pop();
          const g = yield* this.giveUp(stack, furthest, null, "a speed level with no end");
          if (g >= 0) {
            furthest = g;
            continue;
          }
          return this.giveUpEnd(`section ${this.blockedRange(top)} has no end from any kept end of the sections before it (back-up limit ${this.opts.maxBack}), nor from a speed back-up to path ${this.campaignSpan?.to ?? this.blocker?.to ?? "?"}: kept the verified prefix`);
        }

        const autoHalf = this.autoHalf(top);
        if (this.opts.auto && top.speed === undefined && ((top.split !== true && top.whole === undefined) || autoHalf) && top.cands.length === (top.earlyEnds ?? 0) && (yield* this.autoStep(top, "suspect", false))) continue;

        const halfOk = this.opts.exploreHalves && top.split === true && top.merged !== true;
        if (this.opts.explore && this.opts.exploreEarly && top.earlyExplored !== true && top.explored !== true && top.speed === undefined && ((top.split !== true && top.whole === undefined) || halfOk) && top.cands.length === 0 && this.climbOk(top, false, this.explores, halfOk)) {
          top.earlyExplored = true;
          const range = `${secs[top.k].from}-${secs[top.k].to}`;
          this.explores.set(range, (this.explores.get(range) ?? 0) + 1);
          this.attempts++;
          const made = yield* this.exploreBatch(top.k, top.J, top.flags, this.opts.exploreEarlyTicks, "explore (early)", EXPLORE_EARLY_SALT);
          yield* this.flush();

          top.earlyEnds = made.length;
          top.cands = top.cands.concat(made);
          continue;
        }

        if (this.opts.helper && top.helped !== true && top.speed === undefined && top.split !== true && top.whole === undefined && top.cands.length === (top.earlyEnds ?? 0) && this.climbOk(top, false, this.helps)) {
          top.helped = true;
          const range = `${secs[top.k].from}-${secs[top.k].to}`;
          this.helps.set(range, (this.helps.get(range) ?? 0) + 1);
          this.attempts++;
          const made = yield* this.helperBatch(top.k, top.J, top.flags);
          yield* this.flush();
          top.earlyEnds = (top.earlyEnds ?? 0) + made.length;
          top.cands = top.cands.concat(made);
          continue;
        }

        if (top.lean === true && top.cands.some((c) => c.sec.mode !== "tape") && top.full !== true) {
          top.full = true;
          top.batch = 0;
          this.progress(top.k, 0, `section ${top.k}: the lean attempt's ends led nowhere: searched again in full`);
          continue;
        }

        const splitHelps = this.opts.split && top.split !== true && this.splitAt(top.k) >= 0;

        if (!(this.opts.climb && this.opts.climbLast) && this.hammerOk(top, splitHelps)) {
          yield* this.hammerPass(top);
          continue;
        }

        if (this.opts.recGuide !== null && top.recGuided !== true && top.cands.length === (top.hammered ?? 0) + (top.earlyEnds ?? 0) && top.whole === undefined && (top.merged === true || (!splitHelps && top.split !== true)) && this.climbOk(top, false, this.recGuides, true)) {
          top.recGuided = true;
          const range = `${secs[top.k].from}-${secs[top.k].to}`;
          this.recGuides.set(range, (this.recGuides.get(range) ?? 0) + 1);
          this.attempts++;
          const made = yield* this.recGuideBatch(top.k, top.J, top.flags);
          yield* this.flush();
          top.cands = top.cands.concat(made);
          continue;
        }

        if (this.opts.cargo && top.cargoed !== true && top.cands.length === (top.hammered ?? 0) + (top.earlyEnds ?? 0) && top.whole === undefined && (top.merged === true || (!splitHelps && top.split !== true)) && cargoPairOf(top.J, this.S) !== null && this.climbOk(top, false, this.cargos)) {
          top.cargoed = true;
          const range = `${secs[top.k].from}-${secs[top.k].to}`;
          this.cargos.set(range, (this.cargos.get(range) ?? 0) + 1);
          this.attempts++;
          const made = yield* this.cargoBatch(top.k, top.J, top.flags);
          yield* this.flush();
          top.cands = top.cands.concat(made);
          continue;
        }

        if ((this.opts.cem || ((this.opts.land || this.opts.toss) && secs[top.k].ledge !== undefined)) && top.cemmed !== true && top.cands.length === (top.hammered ?? 0) + (top.earlyEnds ?? 0) && top.whole === undefined && (top.merged === true || (!splitHelps && top.split !== true)) && cargoPairOf(top.J, this.S) !== null && this.climbOk(top, false, this.cems)) {
          top.cemmed = true;
          const range = `${secs[top.k].from}-${secs[top.k].to}`;
          this.cems.set(range, (this.cems.get(range) ?? 0) + 1);
          this.attempts++;
          const made = yield* this.cemBatch(top.k, top.J, top.flags);
          yield* this.flush();
          top.cands = top.cands.concat(made);
          continue;
        }

        if (this.opts.auto && top.speed === undefined && top.cands.length === (top.hammered ?? 0) + (top.earlyEnds ?? 0) && ((top.whole === undefined && (top.merged === true || (!splitHelps && top.split !== true))) || autoHalf) && (yield* this.autoStep(top, "carry", splitHelps))) continue;

        if (this.opts.climb && this.opts.climbLast && top.climbed !== true && top.cands.length === (top.hammered ?? 0) + (top.earlyEnds ?? 0) && top.whole === undefined && (top.merged === true || (!splitHelps && top.split !== true)) && this.climbOk(top) && !this.autoDoomed(top)) {

          const sk = secs[top.k];
          const mayStep = this.campaign === null || sk.to > this.campaign.failTo;

          const origin = mayStep ? { stack: stack.slice(), pending: this.pendingWholes.slice(), furthest, secs: secs.map((x) => ({ from: x.from, to: x.to })) } : undefined;
          if (mayStep && (yield* this.speedStep(stack, { from: sk.from, to: sk.to, starts: [top.J] }, furthest))) {
            if (this.campaign !== null && origin !== undefined) this.campaign.origin = origin;
            furthest = stack[stack.length - 1].k;
            continue;
          }
          if (this.hammerOk(top, splitHelps)) {
            yield* this.hammerPass(top);
            continue;
          }
          top.climbed = true;
          const range = `${secs[top.k].from}-${secs[top.k].to}`;
          this.climbs.set(range, (this.climbs.get(range) ?? 0) + 1);
          this.attempts++;
          const w0 = this.workDone;
          const made = yield* this.climbBatch(top.k, top.J, top.flags);
          yield* this.flush();

          if (this.opts.auto) {
            this.autoBook("climb", w0, made);
            top.earlyEnds = (top.earlyEnds ?? 0) + made.length;
          }
          top.cands = top.cands.concat(made);
          continue;
        }

        if (this.opts.auto && (top.climbed === true || !(this.opts.climb && this.opts.climbLast) || autoHalf || (this.climbs.get(`${secs[top.k].from}-${secs[top.k].to}`) ?? 0) >= this.opts.climbStarts || (this.opts.teleStretch && teleStretchOf(this.opts.cutEvery, secs[top.k]))) && top.cands.length === (top.hammered ?? 0) + (top.earlyEnds ?? 0) && ((top.whole === undefined && (top.merged === true || (!splitHelps && top.split !== true))) || autoHalf) && (yield* this.autoStep(top, "walled", splitHelps))) continue;

        const lateHalf = this.opts.exploreHalves && top.split === true && top.merged !== true;
        if (this.opts.explore && top.explored !== true && (top.climbed === true || !(this.opts.climb && this.opts.climbLast)) && top.cands.length === (top.hammered ?? 0) + (top.earlyEnds ?? 0) && ((top.whole === undefined && (top.merged === true || (!splitHelps && top.split !== true))) || lateHalf) && this.climbOk(top, false, this.explores, lateHalf)) {
          top.explored = true;
          const range = `${secs[top.k].from}-${secs[top.k].to}`;
          this.explores.set(range, (this.explores.get(range) ?? 0) + 1);
          this.attempts++;
          const made = yield* this.exploreBatch(top.k, top.J, top.flags);
          yield* this.flush();
          top.cands = top.cands.concat(made);
          continue;
        }

        if (this.opts.split && top.split !== true && top.cands.every((c) => c.sec.mode === "tape")) {
          const mid = this.splitAt(top.k);
          if (mid >= 0) {
            const sk = secs[top.k];
            cutSection(this.source.course, secs, top.k, mid);
            this.splits.push(mid);

            const waits = top.lean === true || this.opts.climb;
            if (waits) this.pendingWholes.push(sk);
            if (top.k < furthest) furthest++;

            const half = `${sk.from}-${mid}`;
            this.started.set(half, (this.started.get(half) ?? 0) + 1);
            stack[stack.length - 1] = { k: top.k, J: top.J, flags: top.flags, cands: [], idx: 0, batch: 0, split: true, ...(top.rescueOrigin === true ? { rescueStart: true as const, rescueOrigin: true as const } : {}), ...(waits ? { whole: sk } : {}), ...(top.lean === true ? { leanCut: true as const } : {}) };
            this.progress(top.k, 0, `section ${top.k} ${sk.from}-${sk.to} has no end: cut at ${mid}, now ${secs.length} sections`);
            continue;
          }
        }

        if (top.whole !== undefined) {
          const whole = top.whole;
          let n = 0;
          while (top.k + n < secs.length && secs[top.k + n].to <= whole.to) n++;
          if (n >= 2 && secs[top.k].from === whole.from && secs[top.k + n - 1].to === whole.to) {
            secs.splice(top.k, n, { ...whole, idx: top.k });
            for (let j = top.k; j < secs.length; j++) secs[j] = { ...secs[j], idx: j };
            this.splits = this.splits.filter((m) => m <= whole.from || m >= whole.to);
            this.pendingWholes = this.pendingWholes.filter((w) => w.from !== whole.from || w.to !== whole.to);
            if (furthest > top.k) furthest = Math.max(top.k, furthest - (n - 1));
            stack[stack.length - 1] = { k: top.k, J: top.J, flags: top.flags, cands: [], idx: 0, batch: top.leanCut === true ? 0 : 3, split: true, merged: true, ...(top.rescueOrigin === true ? { rescueStart: true as const, rescueOrigin: true as const } : {}) };
            this.progress(top.k, 0, `section ${top.k}: the halves of ${whole.from}-${whole.to} have no way on: merged back, ${secs.length} sections`);
            continue;
          }
        }
        top.batch = 3;

        if (top.speed === undefined) this.dead.add(this.deadKey(top.k, top.J, top.flags, top.run === true));
        if (top.cands.length === (top.hammered ?? 0) + (top.earlyEnds ?? 0) && (this.blocker === null || secs[top.k].to >= this.blocker.to)) {
          const b = this.blocker;
          if (b !== null && b.from === secs[top.k].from && b.to === secs[top.k].to) b.starts = [top.J, ...b.starts].slice(0, DUO_SPEED_STARTS);
          else this.blocker = { from: secs[top.k].from, to: secs[top.k].to, starts: [top.J] };
        }

        if (top.whole !== undefined) {
          const whole = top.whole;
          this.pendingWholes = this.pendingWholes.filter((w) => w.from !== whole.from || w.to !== whole.to);
        }

        if (top.cands.length > 0 && this.opts.climb && this.opts.stallRescue) this.heldEnds.set(`${secs[top.k].from}-${secs[top.k].to}`, { J: top.J, cands: top.cands });
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent === undefined || parent.k < furthest - 1 - this.opts.maxBack) {

          const g = yield* this.giveUp(stack, furthest, this.blocker, "the walk's failed exit");
          if (g >= 0) {
            furthest = g;
            continue;
          }
          return this.giveUpEnd(parent === undefined ? `section ${this.blockedRange(top)} has no end from any start` : `section ${this.blockedRange(top)} has no end from any kept end of the sections before it (back-up limit ${this.opts.maxBack}): kept the verified prefix`);
        }
        this.backups++;
        this.progress(parent.k, parent.batch, `section ${top.k} has no end: backing up to section ${parent.k} (${parent.idx < parent.cands.length ? `its end ${parent.idx + 1} of ${parent.cands.length}` : parent.batch < 2 ? "its joint batch next" : "spent"})`);
        continue;
      }
      const c = top.cands[top.idx++];
      if (top.speed !== undefined && this.campaign !== null) this.campaign.tookEnd = true;
      if (top.k + 1 < secs.length && this.dead.has(this.deadKey(top.k + 1, c.sec.endState, c.flags, this.runOnAt(top.k + 1)))) {
        this.deadSkips++;
        continue;
      }
      this.furthestPath = Math.max(this.furthestPath, c.sec.to);
      const path = stack.slice(0, stack.length - 1).map((l) => l.cands[l.idx - 1].sec);
      path.push(c.sec);
      if (reachOf(path) > reachOf(this.best)) {
        this.best = path;
        this.progress(top.k, top.batch === 1 ? 0 : 1, `gain: reach ${reachOf(path)}, ${((this.workDone - this.lastGain) / 1e6).toFixed(2)}M ticks since the last gain`);
        this.gained();
      }
      this.progress(top.k, top.batch === 1 ? 0 : 1, `s${top.k} takes end ${top.idx}/${top.cands.length}: ${c.sec.mode} ${c.sec.ticks}t met ${c.sec.metAt.join("/")}${c.sound ? "" : " UNSOUND"}${c.rescue === true ? " RESCUE" : ""}${c.rope === true ? " ROPE" : ""} -> A ${this.fmt(c.sec.endState, 0)} B ${this.fmt(c.sec.endState, 1)}`);
      this.announce(path);
      if (c.rescue === true) this.rescueSecs.add(c.sec);
      stack.push(this.newLevel(top.k + 1, c.sec.endState, c.flags, c.rescue === true));
      furthest = Math.max(furthest, top.k + 1);
    }
  }

  private campaignActive(): boolean {
    return this.campaign !== null && reachOf(this.best) < this.campaign.failTo;
  }

  private furthestBefore(furthest: number): number {
    if (this.campaign === null || !this.campaignActive()) return furthest;
    const p = this.campaign.furthestFrom;
    const at = this.secs.findIndex((x) => x.from <= p && p < x.to);
    return at >= 0 ? at : furthest;
  }

  private *giveUp(stack: Level[], furthest: number, blocker: { from: number; to: number; starts: Float64Array[] } | null, why: string): Generator<number, number, void> {
    const before = this.furthestBefore(furthest);
    const o = this.campaign?.origin;
    const tookEnd = this.campaign?.tookEnd === true;
    if (yield* this.speedStep(stack, blocker, furthest)) return stack[stack.length - 1].k;

    if (o !== undefined && !tookEnd && o.secs.length === this.secs.length && o.secs.every((x, i) => x.from === this.secs[i].from && x.to === this.secs[i].to)) {
      stack.splice(0, stack.length, ...o.stack);
      this.pendingWholes = o.pending;
      this.campaign = null;
      this.progress(o.furthest, 0, `the speed back-up found no end: back to the climb of section ${stack[stack.length - 1].k}`);
      return o.furthest;
    }
    if (this.opts.climb && this.opts.stallRescue) {
      const rescued = yield* this.stallRescue(stack, before, why);
      if (rescued >= 0) {
        this.campaign = null;
        this.gainWork = this.workDone;
        return rescued;
      }
    }
    return -1;
  }

  private giveUpEnd(why: string): { complete: false; why: string } {
    if (this.opts.wallMs > 0 && this.opts.clock() - this.t0 > this.opts.wallMs) return { complete: false, why: `stopped at the wall-time cap (${(this.opts.wallMs / 1000).toFixed(0)} s)` };
    return { complete: false, why };
  }

  private blockedRange(top: Level): string {
    const b = this.blocker;

    const c = this.campaignSpan;
    if (c !== null && (b === null || c.to >= b.to)) return `${c.from}-${c.to}`;
    return b !== null ? `${b.from}-${b.to}` : `${this.secs[top.k].from}-${this.secs[top.k].to}`;
  }

  private courseDir(k: number): { dx: number; dy: number } {
    const path = this.source.course.path;
    const W = this.col.width;
    const at = Math.max(0, Math.min(k, path.length - 1));
    let a = path[at];
    let b = path[Math.min(at + DUO_SPEED_LOOK, path.length - 1)];
    if (a === b) {
      a = path[Math.max(0, at - DUO_SPEED_LOOK)];
      b = path[at];
    }
    const dx = (b % W) - (a % W);
    const dy = Math.floor(b / W) - Math.floor(a / W);
    const n = Math.hypot(dx, dy);
    return n === 0 ? { dx: 0, dy: 0 } : { dx: dx / n, dy: dy / n };
  }

  private runOnAt(k: number): boolean {
    const c = this.campaign;
    return c !== null && k < this.secs.length && this.secs[k].from > c.jFrom && this.secs[k].to <= c.failTo;
  }

  private speedSource(v: number): CourseSource {
    const base = this.source;
    return { ...base, goal: (sec: Section, fv?: number): PathGoal => ({ ...base.goal(sec, fv), minSpeed: { ...this.courseDir(sec.to), v } }) };
  }

  private *speedProbe(k: number, J: Float64Array): Generator<number, boolean, void> {
    const S = this.S;
    if (k < 0 || k >= this.secs.length || this.secs[k].tele === true) return false;
    for (let i = 0; i < 2; i++) if (J[i * S + FLAT_ALIVE] !== 1 || J[i * S + FLAT_FREEZE_LEFT] > 0) return false;
    const sec = this.secs[k];
    const d = this.courseDir(sec.from);
    if (d.dx === 0 && d.dy === 0) return false;
    const probeV = Math.max(DUO_SPEED_PROBE, this.opts.speedV);
    let slow = 0;
    for (let i = 0; i < 2; i++) {
      const o = i * S;
      if (speedAlong(d, J[o + FLAT_VEL_X], J[o + FLAT_VEL_Y]) >= this.opts.speedV) continue;
      slow++;

      if (this.opts.wallMs > 0 && this.opts.clock() - this.t0 > this.opts.wallMs) return false;
      const st = J.slice(o, o + S);
      st[FLAT_VEL_X] = probeV * d.dx;
      st[FLAT_VEL_Y] = probeV * d.dy;
      const r = yield* this.soloRoutes(k, st, 0, 1, false, undefined, i);
      if (r.routes.length === 0) {
        this.progress(k, 0, `section ${k} ${sec.from}-${sec.to} from A ${this.fmt(J, 0)} B ${this.fmt(J, 1)}: no program for tee ${i} at ${probeV} px/tick either`);
        return false;
      }
    }
    if (slow > 0) this.progress(k, 0, `section ${k} ${sec.from}-${sec.to}: ${slow === 2 ? "both tees start" : "a tee starts"} slow, and at ${probeV} px/tick along the course it has a program`);
    return slow > 0;
  }

  private speedTarget(stack: Level[], failK: number, last: number): { j: number; J: Float64Array; flags: number; at: number } | null {
    const top = stack[stack.length - 1];
    if (top === undefined) {
      if (last <= 0 || failK - this.opts.speedBack > 0 || this.J0 === null) return null;
      return { j: 0, J: this.J0.slice(), flags: this.startFlags, at: 0 };
    }
    let j = last - 1;
    if (j > top.k + 1) j = top.k + 1;
    if (j < 0 || j < failK - this.opts.speedBack) return null;
    const at = stack.findIndex((l) => l.k === j);
    if (at >= 0) return { j, J: stack[at].J, flags: stack[at].flags, at };

    if (j === top.k + 1 && top.idx > 0) {
      const e = top.cands[top.idx - 1];
      return { j, J: e.sec.endState, flags: e.flags, at: stack.length };
    }
    return null;
  }

  private *speedStep(stack: Level[], blocker: { from: number; to: number; starts: Float64Array[] } | null, furthest: number): Generator<number, boolean, void> {
    if (this.opts.speedBack <= 0) return false;
    let c = this.campaign;
    if (blocker !== null && (c === null || blocker.to > c.failTo)) {
      if (this.campaigned.has(blocker.to)) return false;
      const k = this.secs.findIndex((x) => x.from === blocker.from && x.to === blocker.to);

      if (k < 0 || this.secs[k].ledge !== undefined || this.speedTarget(stack, k, k) === null) return false;
      this.campaigned.add(blocker.to);
      let wants = false;
      for (const J of blocker.starts) if (!wants) wants = yield* this.speedProbe(k, J);
      if (!wants) return false;
      c = { failTo: blocker.to, jFrom: blocker.from, furthestFrom: this.secs[furthest]?.from ?? this.source.course.path.length - 1, startWork: this.workDone };
      this.campaign = c;
      this.campaignSpan = { from: blocker.from, to: blocker.to };
    }
    if (c === null) return false;
    const failK = this.secs.findIndex((x) => x.to === c.failTo);
    const last = this.secs.findIndex((x) => x.from === c.jFrom);
    const t0 = failK < 0 || last < 0 ? null : this.speedTarget(stack, failK, last);

    const t = t0 !== null && this.secs[t0.j].ledge !== undefined ? null : t0;
    if (t === null) {
      this.campaign = null;
      return false;
    }

    for (const l of stack.slice(t.at)) {
      const w = l.whole;
      if (w !== undefined) this.pendingWholes = this.pendingWholes.filter((x) => x.from !== w.from || x.to !== w.to);
    }
    stack.length = t.at;
    stack.push({ k: t.j, J: t.J, flags: t.flags, cands: [], idx: 0, batch: 0, split: true, climbed: true, speed: this.opts.speedV });
    c.jFrom = this.secs[t.j].from;

    this.gainWork = this.workDone;
    this.backups++;
    this.progress(t.j, 0, `the section to path ${c.failTo} needs speed: speed back-up to section ${t.j} ${this.secs[t.j].from}-${this.secs[t.j].to} (its ends at ${this.opts.speedV} px/tick along the course)`);
    return true;
  }

  private sacrificeOks = new Map<number, boolean>();
  private sacrificeOk(n: number): boolean {
    let ok = this.sacrificeOks.get(n);
    if (ok === undefined) {
      ok = sacrificeSwitchOk(this.col, n);
      this.sacrificeOks.set(n, ok);
    }
    return ok;
  }

  private check(J: Float64Array, goal: PathGoal, tapes: [PlayerInput[], PlayerInput[]], limit: number, endAt: number | undefined, flags: number, sacrifice?: number, goals?: [PathGoal | null, PathGoal | null], k?: number): Window | null {
    const S = this.S;
    const states = playTapes(this.world, J, tapes, limit, flags);
    this.work += limit;
    const metAt: [number, number] = [-1, -1];
    let carried = false;
    const deadAtJ = [J[FLAT_ALIVE] !== 1, J[S + FLAT_ALIVE] !== 1];
    for (let i = 0; i < 2; i++) if (deadAtJ[i]) metAt[i] = 0;

    const deadOk = (t: number, i: number): boolean => {
      if (deadAtJ[i]) return true;
      if (sacrifice === undefined || t < 1 || !this.sacrificeOk(sacrifice)) return false;
      const now = t * 2 * S + (1 - i) * S;
      const before = (t - 1) * 2 * S + (1 - i) * S;
      return states[now + FLAT_ALIVE] === 1 && switchActiveIn(this.col, states, before, sacrifice) === false;
    };
    for (let t = 1; t <= limit; t++) {
      for (let i = 0; i < 2; i++) {
        const o = t * 2 * S + i * S;
        if (states[o + FLAT_ALIVE] !== 1) {
          if (!deadOk(t, i)) return null;
          if (metAt[i] < 0) metAt[i] = t;
          continue;
        }
        const g = goals?.[i] ?? goal;
        if (metAt[i] < 0 && goalMetFlat(this.col, g, states, t * 2 * S, S, i, this.opts.carry)) {
          metAt[i] = t;
          if (this.opts.carry && !goalMetFlat(this.col, g, states, t * 2 * S, S, i, false)) carried = true;
        }
      }

      if (goal.partnerPass === true && goals === undefined && (metAt[0] < 0) !== (metAt[1] < 0)) {
        const i = metAt[0] < 0 ? 0 : 1;
        if (partnerPassMetFlat(this.col, states, t * 2 * S, S, i)) {
          metAt[i] = t;
          carried = true;
        }
      }
      if (metAt[0] >= 0 && metAt[1] >= 0 && (endAt === undefined || t >= endAt)) {
        const m = Math.max(metAt[0], metAt[1]);
        const end = endAt ?? m + (m % 2);
        if (end > limit) return null;
        for (let i = 0; i < 2; i++) if (states[end * 2 * S + i * S + FLAT_ALIVE] !== 1 && !deadOk(end, i)) return null;

        if (this.opts.sentBack && k !== undefined) {
          const cost = raceGoalCost(this.source.course, this.secs[k]);
          for (let i = 0; i < 2; i++) if (sentBackIn(this.col, goals?.[i] ?? goal, states, S, i, metAt[i], end, this.opts.carry, cost)) return null;
        }
        return { ticks: end, metAt, end: states.slice(end * 2 * S, (end + 1) * 2 * S), carried };
      }
    }
    return null;
  }

  private candOf(k: number, J: Float64Array, w: Window, rec: Pick<DuoSection, "mode" | "solo" | "joint" | "tape">, flags: number, ignore = 0, rescue = false): Cand | null {
    const sec: DuoSection = {
      idx: k,
      from: this.secs[k].from,
      to: this.secs[k].to,
      mode: rec.mode,
      ticks: w.ticks,
      metAt: w.metAt,
      startState: J.slice(),
      endState: w.end,
      ...(rec.solo === undefined ? {} : { solo: rec.solo }),
      ...(rec.joint === undefined ? {} : { joint: rec.joint }),
      ...(rec.tape === undefined ? {} : { tape: rec.tape }),
      inputs: duoTapesOf(this.world, this.solo, { ...rec, ticks: w.ticks, startState: J }, flags),
    };
    if (!evenChanges(sec.inputs[0]) || !evenChanges(sec.inputs[1])) {
      this.oddRejected++;
      return null;
    }

    if (sec.inputs.some((tape) => tape.length > 0 && tape[tape.length - 1].fire !== 0)) {
      this.heldRejected++;
      return null;
    }

    const pk = this.opts.partnerKeys;
    if (pk >= 0 && sec.inputs[pk].some((x) => x.hook !== 0 || x.fire !== 0)) {
      this.partnerRejected++;
      return null;
    }

    playTapes(this.world, J, sec.inputs, sec.ticks, flags);
    this.work += sec.ticks;

    if (k + 1 < this.secs.length && this.world.plasmaOverflow()) {
      this.plasmaRejected++;
      return null;
    }
    const endFlags = jointFlagsOf(this.world);

    const snd = soundJointEnd(this.col, this.soundWorld, sec.endState, endFlags, ignore | (sec.endState[FLAT_ALIVE] !== 1 ? 1 : 0) | (sec.endState[this.S + FLAT_ALIVE] !== 1 ? 2 : 0), rescue, this.opts.partnerKeys);
    this.work += snd.ticks;

    if (w.carried && !snd.sound) {
      this.carryRejected++;
      return null;
    }
    return { sec, sound: snd.sound, rescue: snd.rescue === true, ...(snd.rope === true ? { rope: true as const } : {}), flags: endFlags };
  }

  private ranked(cands: Cand[]): Cand[] {
    const S = this.S;
    const frozenAt = (c: Cand): number => (this.opts.freeEnds ? liveFrozenTees(c.sec.endState, S) : 0);

    const order = [...cands].sort((p, q) => Number(q.sound) - Number(p.sound) || Number(p.rescue === true) - Number(q.rescue === true) || Number(p.rope === true) - Number(q.rope === true) || frozenAt(p) - frozenAt(q) || p.sec.ticks - q.sec.ticks);
    const out: Cand[] = [];
    for (const c of order) {
      if (out.length >= this.opts.keep) break;
      if (out.some((o) => o.flags === c.flags && (!this.opts.freeEnds || liveFrozenMask(o.sec.endState, S) === liveFrozenMask(c.sec.endState, S)) && sameJointEnd(o.sec.endState, c.sec.endState, S, this.opts.endPx))) continue;
      out.push(c);
    }
    return out;
  }

  private evenProgram(start: Float64Array, route: Route): Prog | null {
    let codes = [...route.codes];
    let edgeTicks = [...route.edgeTicks];
    const e = codes.length - 1;
    if (e < 0 || sumTicks(edgeTicks) % 2 === 0) return { codes, edgeTicks };
    if (e >= 1 && codes[e] === MACRO_WAIT && (sumTicks(edgeTicks) - edgeTicks[e]) % 2 === 1) {
      const pre = lengthened(codes.slice(0, e), edgeTicks.slice(0, e), e - 1);
      const r = replayProgram(this.solo, start, pre.codes, pre.edgeTicks);
      const end = r.states.slice(r.ticks * this.S, (r.ticks + 1) * this.S);
      if (end[FLAT_ALIVE] !== 1) return null;
      const wait = thawWaitTicks(this.solo, end);
      if (wait === null) return null;
      codes = pre.codes;
      edgeTicks = pre.edgeTicks;
      if (wait > 0) {
        codes.push(MACRO_WAIT);
        edgeTicks.push(wait);
      }
      return { codes, edgeTicks };
    }
    return lengthened(codes, edgeTicks, e);
  }

  private *soloRoutes(k: number, start: Float64Array, level: number, keep: number, lean = false, speed?: number, tee = -1): Generator<number, { routes: Route[]; quick: boolean }, void> {

    const lv = soloLevelOptions(level, this.source, sectionGrowth(this.opts.cutEvery, this.secs[k].tiles, lean));

    const partner = tee >= 0 && tee === this.opts.partnerKeys;
    const gen = solveSectionGen(this.col, speed === undefined ? this.source : this.speedSource(speed), this.secs, k, start, { search: partner ? { ...lv.search, maxAnchors: 0, weapons: false } : lv.search, lookahead: lv.lookahead, keep, freezeOk: freezeOkFor(this.source.kind, level, this.col), ropeSave: !partner });
    for (;;) {
      const r = gen.next();
      if (r.done === true) return { routes: r.value.cands.map((c) => c.route).filter((x): x is Route => x !== null), quick: r.value.quick };
      this.gate();
      this.simTicks += r.value;
      yield r.value;
    }
  }

  private *soloBatch(k: number, J: Float64Array, flags: number, lean = false, speed?: number, run = speed !== undefined): Generator<number, Cand[], void> {
    const goal = speed === undefined ? this.goalOf(this.secs[k]) : this.speedSource(speed).goal(this.secs[k]);
    const S = this.S;
    const out: Cand[] = [];

    const dir = speed === undefined && !run ? null : this.courseDir(this.secs[k].to);
    const fastEnd = (w: Window): boolean => {
      if (dir === null || speed === undefined) return true;
      for (let i = 0; i < 2; i++) {
        const o = i * S;
        if (w.end[o + FLAT_ALIVE] !== 1) continue;
        if (speedAlong(dir, w.end[o + FLAT_VEL_X], w.end[o + FLAT_VEL_Y]) < speed) return false;
      }
      return true;
    };

    const push = (J0: Float64Array, w: Window | null, rec: Pick<DuoSection, "mode" | "solo">): Cand | null => {
      if (w === null || !fastEnd(w)) return null;
      const c = this.candOf(k, J0, w, rec, flags);
      if (c !== null) out.push(c);
      return c;
    };
    for (let level = 0; level < (speed === undefined ? this.opts.soloLevels : 1); level++) {
      const a = yield* this.soloRoutes(k, this.half(J, 0), level, this.opts.soloKeep, lean, speed, 0);
      if (a.routes.length === 0) {

        if (a.quick && level === 0) break;
        continue;
      }
      const b = yield* this.soloRoutes(k, this.half(J, 1), level, this.opts.soloKeep, lean, speed, 1);
      for (const ra of a.routes) {
        const pa = this.evenProgram(J.subarray(0, S), ra);
        if (pa === null) continue;
        for (const rb of b.routes) {
          const pb0 = this.evenProgram(J.subarray(S, 2 * S), rb);
          if (pb0 === null) continue;

          let pa1: Prog = pa;
          let pb: Prog = pb0;
          if (dir !== null) {
            const la = sumTicks(pa.edgeTicks);
            const lb = sumTicks(pb0.edgeTicks);
            if (la < lb) pa1 = runOn(pa, lb - la, dir.dx);
            else if (lb < la) pb = runOn(pb0, la - lb, dir.dx);
          }
          const limit = Math.max(sumTicks(pa1.edgeTicks), sumTicks(pb.edgeTicks)) + SOLO_SLACK_TICKS;
          const rec: Pick<DuoSection, "mode" | "solo"> = { mode: "solo", solo: [{ wait: 0, ...pa1 }, { wait: 0, ...pb }] };
          const tapes = duoTapesOf(this.world, this.solo, { ...rec, ticks: limit, startState: J }, flags);
          const made = push(J, this.check(J, goal, tapes, limit, undefined, flags, undefined, undefined, k), rec);
          yield* this.flush();

          if (speed === undefined && dir !== null && (pa1 !== pa || pb !== pb0) && (made === null || !made.sound)) {
            const idle: Pick<DuoSection, "mode" | "solo"> = { mode: "solo", solo: [{ wait: 0, ...pa }, { wait: 0, ...pb0 }] };
            const limit0 = Math.max(sumTicks(pa.edgeTicks), sumTicks(pb0.edgeTicks)) + SOLO_SLACK_TICKS;
            const tapes0 = duoTapesOf(this.world, this.solo, { ...idle, ticks: limit0, startState: J }, flags);
            push(J, this.check(J, goal, tapes0, limit0, undefined, flags, undefined, undefined, k), idle);
            yield* this.flush();
          }
        }

        if (speed !== undefined) continue;
        const tape0 = programInputs(this.solo, J.subarray(0, S), pa.codes, pa.edgeTicks);
        const lim0 = tape0.length + 4;
        const st = playTapes(this.world, J, [tape0, []], lim0, flags);
        this.work += lim0;
        let at = -1;
        for (let t = 1; t <= lim0 && at < 0; t++) {
          if (goalMetFlat(this.col, goal, st, t * 2 * S, S, 0, this.opts.carry)) at = t + (t % 2);
        }
        if (at < 0 || at > lim0) continue;
        const start1 = st.slice(at * 2 * S + S, (at + 1) * 2 * S);
        const second = (yield* this.soloRoutes(k, start1, level, 1, lean, speed, 1)).routes[0];
        if (second === undefined) continue;
        const pb2 = this.evenProgram(start1, second);
        if (pb2 === null) continue;
        const rec: Pick<DuoSection, "mode" | "solo"> = { mode: "seq", solo: [{ wait: 0, ...pa }, { wait: at, ...pb2 }] };
        const limit = at + sumTicks(pb2.edgeTicks) + SOLO_SLACK_TICKS;
        const tapes = duoTapesOf(this.world, this.solo, { ...rec, ticks: limit, startState: J }, flags);
        push(J, this.check(J, goal, tapes, limit, undefined, flags, undefined, undefined, k), rec);
        yield* this.flush();
      }
      if (out.length > 0) break;
    }
    return this.ranked(out);
  }

  private *stallRescue(stack: Level[], furthest: number, why: string): Generator<number, number, void> {
    const secs = this.secs;
    if (furthest >= secs.length) return -1;

    const before = secs.slice();
    const start = secs[furthest].from;
    const main = this.mainCut();
    const m = main.find((x) => x.from <= start && start < x.to);
    if (m === undefined) return -1;
    const from = longSection(this.opts.cutEvery, m.tiles) ? start : m.from;
    const to = m.to;
    const best = this.best;
    const j = best.findIndex((x) => x.to === from);
    if (j < 0) return -1;

    let flags: number[];
    try {
      flags = duoStitch(this.col, this.solutionOf(best.slice(0, j + 1), false), this.startFlags, false).flags;
    } catch {
      return -1;
    }
    const byRange = (a: number, b: number): Section | undefined => secs.find((x) => x.from === a && x.to === b) ?? main.find((x) => x.from === a && x.to === b);
    const course = this.source.course;
    const sectionOf = (a: number, b: number, idx: number): Section => {
      const known = byRange(a, b);
      return known !== undefined ? { ...known, idx } : { idx, label: `r${a}`, from: a, to: b, tiles: course.along[b] - course.along[a] };
    };

    const liveOf = (sec: DuoSection, f: number): Level | undefined => stack.find((l) => secs[l.k] !== undefined && secs[l.k].from === sec.from && secs[l.k].to === sec.to && l.flags === f && sameNumbers(l.J, sec.startState));
    const lives = best.slice(0, j + 1).map((sec, i) => liveOf(sec, flags[i]));
    const heldOf = (sec: DuoSection): Cand[] | undefined => {
      const h = this.heldEnds.get(`${sec.from}-${sec.to}`);
      return h !== undefined && sameNumbers(h.J, sec.startState) ? h.cands : undefined;
    };
    const level = lives[j];
    const held = level?.cands ?? heldOf(best[j]) ?? [{ sec: best[j], sound: true, flags: flags[j + 1] }];
    const ends = held.filter((c, q) => held.findIndex((o) => o.flags === c.flags && sameJointEnd(o.sec.endState, c.sec.endState, this.S, this.opts.endPx)) === q);

    const cut: Section[] = [];
    for (let i = 0; i <= j; i++) cut.push(sectionOf(best[i].from, best[i].to, i));
    cut.push(sectionOf(from, to, j + 1));
    for (const x of main) if (x.from >= to) cut.push({ ...x, idx: cut.length });
    const kR = j + 1;
    const range = `${from}-${to}`;
    for (const [q, c] of ends.entries()) {
      if ((this.climbs.get(range) ?? 0) >= this.opts.climbStarts) break;
      secs.splice(0, secs.length, ...cut.map((x) => ({ ...x })));
      const probe: Level = { k: kR, J: c.sec.endState, flags: c.flags, cands: [], idx: 0, batch: 3, split: true, climbed: true };
      if (!this.climbOk(probe, true)) continue;
      this.climbs.set(range, (this.climbs.get(range) ?? 0) + 1);
      this.attempts++;
      this.progress(kR, 1, `stall rescue (${why}): s${kR} ${from}-${to} climbed from end ${q + 1} of ${ends.length} of s${j} ${best[j].from}-${best[j].to}`);
      const made = yield* this.climbBatch(kR, c.sec.endState, c.flags);
      yield* this.flush();
      if (made.length === 0) continue;

      this.splits = [...new Set([...best.slice(0, j + 1).map((x) => x.to).filter((x) => !main.some((y) => y.to === x)), ...(from === m.from ? [] : [from])])].sort((a, b) => a - b);
      this.pendingWholes = [];
      stack.length = 0;

      for (let i = 0; i < j; i++) {
        const own: Cand = { sec: best[i], sound: true, flags: flags[i + 1] };
        const live = lives[i];
        const list = live?.cands ?? heldOf(best[i]);
        if (list === undefined) {
          stack.push({ k: i, J: best[i].startState, flags: flags[i], cands: [own], idx: 1, batch: 3 });
          continue;
        }
        const at = list.findIndex((x) => x.sec === best[i]);
        const cands = at >= 0 ? list : [own, ...list];
        stack.push({ ...(live ?? { J: best[i].startState, flags: flags[i], batch: 3 as const }), k: i, cands, idx: at >= 0 ? at + 1 : 1 });
      }

      if (level !== undefined) {
        const cs = level.cands.slice();
        const ci = cs.indexOf(c);
        if (ci >= 0) cs.splice(ci, 1);
        const at = ci >= 0 && ci < level.idx ? level.idx - 1 : Math.min(level.idx, cs.length);
        cs.splice(at, 0, c);
        stack.push({ ...level, k: j, cands: cs, idx: at + 1 });
      }
      else stack.push({ k: j, J: best[j].startState, flags: flags[j], cands: ends, idx: q + 1, batch: 3 });
      stack.push({ ...probe, cands: made });
      return kR;
    }
    secs.splice(0, secs.length, ...before);
    return -1;
  }

  private hammerOk(top: Level, splitHelps: boolean, force = false): boolean {
    if ((!this.opts.hammerHit && !force) || !this.opts.joint || top.hammered !== undefined || top.cands.length !== (top.earlyEnds ?? 0) || top.whole !== undefined) return false;
    if (!(top.merged === true || (!splitHelps && top.split !== true))) return false;
    const sec = this.secs[top.k];
    if (top.J[FLAT_ALIVE] !== 1 || top.J[this.S + FLAT_ALIVE] !== 1 || sec.tele === true || longSection(this.opts.cutEvery, sec.tiles)) return false;
    if ((this.hammerPasses.get(`${sec.from}-${sec.to}`) ?? 0) >= this.opts.climbStarts) return false;
    return freezeNearPath(this.col, this.source.course.path.slice(sec.from, sec.to + 1), ROPE_REACH_PX);
  }

  private *hammerPass(top: Level): Generator<number, void, void> {
    const sk = this.secs[top.k];
    const range = `${sk.from}-${sk.to}`;
    this.hammerPasses.set(range, (this.hammerPasses.get(range) ?? 0) + 1);
    this.attempts++;
    const ts = this.opts.clock();
    const skip = this.opts.skipBatch?.(top.k, "joint", (this.started.get(range) ?? 1) - 1, sk, top.J) === true;
    const made = skip ? [] : yield* this.jointBatch(top.k, top.J, top.flags, false, true);
    yield* this.flush();
    top.hammered = made.length;
    top.cands = top.cands.concat(made);
    this.progress(top.k, 1, `s${top.k} ${range} hammerhit last resort (pass ${this.hammerPasses.get(range)}): ${made.length} ends [${made.map((c) => `${c.sec.mode} ${c.sec.ticks}t${c.rescue === true ? " RESCUE" : ""}`).join(", ")}] (${((this.opts.clock() - ts) / 1000).toFixed(1)}s)`);
  }

  private climbOk(top: Level, rescue = false, counts: Map<string, number> = this.climbs, long = false): boolean {
    const sec = this.secs[top.k];

    const stretch = this.opts.teleStretch && counts !== this.climbs && teleStretchOf(this.opts.cutEvery, sec);
    if ((sec.tele === true && !stretch) || top.J[FLAT_ALIVE] !== 1 || top.J[this.S + FLAT_ALIVE] !== 1) return false;

    if (!rescue && !long && !stretch && longSection(this.opts.cutEvery, sec.tiles)) return false;

    const stuck = (i: number): boolean =>
      top.J[i * this.S + FLAT_DEEP_FROZEN] === 1 ||
      (top.J[i * this.S + FLAT_FREEZE_LEFT] > 0 && this.col.isAnyFreeze(top.J[i * this.S + FLAT_POS_X], top.J[i * this.S + FLAT_POS_Y]) && Math.hypot(top.J[i * this.S + FLAT_VEL_X], top.J[i * this.S + FLAT_VEL_Y]) < 0.5);
    if (stuck(0) && stuck(1)) return false;
    if ((counts.get(`${sec.from}-${sec.to}`) ?? 0) >= this.opts.climbStarts) return false;
    return this.opts.wallMs <= 0 || this.opts.wallMs - (this.opts.clock() - this.t0) > 0;
  }

  private *climbBatch(k: number, J: Float64Array, flags: number): Generator<number, Cand[], void> {
    const sec = this.secs[k];
    const goal = this.goalOf(sec);
    const ts = this.opts.clock();
    const searcher = new PathSearcher(this.col, goal, { ...this.source.search, regionMargin: 40 }, { tx: Math.floor(J[FLAT_POS_X] / TILE), ty: Math.floor(J[FLAT_POS_Y] / TILE) });
    let seed = Math.imul(sec.from + 1, 0x9e3779b1) ^ Math.imul(sec.to + 1, 0x85ebca6b);

    const words = new Uint32Array(Float64Array.from(J, (v) => v + 0).buffer);
    for (let i = 0; i < words.length; i++) seed = Math.imul(seed ^ words[i], 0x01000193) >>> 0;

    const tries = Math.max(1, this.opts.climbTries);

    const slots = longSection(this.opts.cutEvery, sec.tiles) ? Math.max(DEFAULT_CLIMB.slots, Math.ceil(jointCaps(this.opts, sec.tiles).maxTicks / 2)) : DEFAULT_CLIMB.slots;
    let found: ReturnType<typeof climbJoint>["found"] = null;
    let ticks = 0;

    let wasmRefused = 0;
    let wasmAnomaly = 0;
    for (let tr = 0; tr < tries && found === null; tr++) {
      const left = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
      if (left <= 0) break;
      const r = climbJoint(this.col, J, flags, goal, (x, y) => searcher.fieldAt(x, y), { ...portfolioTry(seed >>> 0, tr), maxTicks: Math.floor(this.opts.climbTicks / tries), slots, carry: this.opts.carry, wasm: this.opts.exploreOpts.wasm === true, clock: this.opts.clock, timeLimitMs: left, partner: this.opts.partnerKeys });
      ticks += r.counters.simTicks;
      wasmRefused += r.counters.wasmRefused;
      wasmAnomaly += r.counters.wasmAnomaly;
      found = r.found;
    }
    this.work += ticks;
    const out = found === null ? [] : this.tapeCands(k, J, goal, found, flags, "climb");
    yield* this.flush();
    this.progress(k, 1, `s${k} ${sec.from}-${sec.to} climb: ${out.length} ends (${((this.opts.clock() - ts) / 1000).toFixed(0)}s, ${ticks} ticks${wasmRefused > 0 ? ", wasm refused (played in TS)" : wasmAnomaly > 0 ? `, wasm ${wasmAnomaly} anomalies (played on in TS)` : ""})`);
    return out;
  }

  private tapeCands(k: number, J: Float64Array, goal: PathGoal, foundIn: ClimbFound, flags: number, label: string, whole = false, sacrifice?: number): Cand[] {
    const out: Cand[] = [];
    let found = foundIn;

    if (goal.cargoRest !== undefined && !whole) {
      const early = this.check(J, goal, found.tapes, found.ticks, undefined, flags, goal.switchOff, undefined, k);
      if (early !== null && early.ticks < found.ticks && found.tapes.every((t) => t[early.ticks - 1].fire === 0)) found = { ...found, tapes: [found.tapes[0].slice(0, early.ticks), found.tapes[1].slice(0, early.ticks)], ticks: early.ticks };
    }

    if (found.ticks > MAX_SECTION_TICKS) {
      this.progress(k, 1, `s${k} ${label}: an end of ${found.ticks} ticks is longer than a section may be (${MAX_SECTION_TICKS}): dropped`);
      return out;
    }

    const w = this.check(J, goal, found.tapes, found.ticks, found.ticks, flags, sacrifice ?? goal.switchOff, undefined, k);
    if (w === null || w.ticks !== found.ticks) this.progress(k, 1, `s${k} ${label}: an end of ${found.ticks} ticks failed its check`);
    else if (firstDifference(playTapes(this.world, J, found.tapes, found.ticks, flags), playTapes(this.world, J, [pressCounted(found.tapes[0]), pressCounted(found.tapes[1])], found.ticks, flags)) >= 0) {

      this.progress(k, 1, `s${k} ${label}: an end of ${found.ticks} ticks plays differently with the press counter: dropped`);
    } else {
      const c = this.candOf(k, J, w, { mode: "tape", tape: { runs: [tapeRunsOf(found.tapes[0]), tapeRunsOf(found.tapes[1])] } }, flags);
      if (c !== null) out.push(c);
      else this.progress(k, 1, `s${k} ${label}: an end of ${found.ticks} ticks was not a candidate`);
    }
    return out;
  }

  private helperOf(k: number, J: Float64Array): HelperPlan | { why: string } {
    const sec = this.secs[k];
    if (sec.tele === true) return { why: "a teleporter's section" };
    const r = wayRound(this.col, this.source.course, sec.from, sec.to, this.goalOf(sec), HELPER_V);
    if (r === null) return { why: "the section is too short for a way round" };
    let tee = -1;
    let best = Infinity;
    for (let i = 0; i < 2; i++) {
      const x = J[i * this.S + FLAT_POS_X];
      const y = J[i * this.S + FLAT_POS_Y];
      if (J[i * this.S + FLAT_ALIVE] !== 1 || !hasWayRound(r, x, y)) continue;
      const f = roundAt(r.field, r.width, r.step, x, y);
      if (f < best) {
        best = f;
        tee = i;
      }
    }
    if (tee < 0) return { why: "no way round the section's stretch from its start" };
    return { tee, field: (x, y) => roundAt(r.field, r.width, r.step, x, y), window: Math.ceil(DUO_HELPER_WINDOW * best), start: best, round: r };
  }

  private *helperBatch(k: number, J: Float64Array, flags: number): Generator<number, Cand[], void> {
    const sec = this.secs[k];
    const h = this.helperOf(k, J);
    if ("why" in h) {
      this.progress(k, 1, `s${k} ${sec.from}-${sec.to} helper: none (${h.why})`);
      return [];
    }
    this.progress(k, 1, `s${k} ${sec.from}-${sec.to} helper: tee ${h.tee} goes round, ${h.start.toFixed(0)} ticks of way to the gate, the window ${h.window} ticks longer`);
    return yield* this.exploreBatch(k, J, flags, this.opts.helperTicks, "helper", HELPER_SALT, h);
  }

  private autoHelper(top: Level): HelperPlan | { why: string } {
    const sec = this.secs[top.k];
    const p = this.autoPlan;
    if (p !== null && p.J === top.J && p.from === sec.from && p.to === sec.to) return p.plan;
    const plan = this.helperOf(top.k, top.J);
    this.autoPlan = { J: top.J, from: sec.from, to: sec.to, plan };
    return plan;
  }

  private autoNext(top: Level, stage: AutoStage, splitHelps: boolean, wall = false): AutoRung | null {

    if (stage === "carry" && cargoPairOf(top.J, this.S) === null) return null;

    if (!this.climbOk(top, false, NO_COUNTS, this.autoHalf(top)) || this.autoDoomed(top)) return null;
    const sec = this.secs[top.k];
    const range = `${sec.from}-${sec.to}`;
    const done = (top.auto ??= new Set<AutoRungName>());

    const passed = (top.autoPassed ??= new Set<AutoRungName>());
    const S = this.S;

    const carrying = (): boolean => {
      const pair = cargoPairOf(top.J, S);
      return pair !== null && pair.carrier !== this.opts.partnerKeys;
    };
    const pick = nextRung({
      stage,
      done: (n) => done.has(n) || (n === "climb" && (!wall || top.climbed === true)) || (n === "partner" && this.autoPartner < 0),
      count: (n) => (n === "climb" ? this.climbs.get(range) : n === "hammerhit" ? this.hammerPasses.get(range) : this.autoCounts.get(`${n}|${range}`)) ?? 0,
      starts: this.opts.climbStarts,
      passed: (n) => passed.has(n),
      has: (need) =>
        need === "climb"
          ? this.opts.climb && this.opts.climbLast
          : need === "freeze"
            ?
              top.J[FLAT_FREEZE_LEFT] > 0 || top.J[S + FLAT_FREEZE_LEFT] > 0 || clockworkOf(this.col) !== null || freezeNearPath(this.col, this.source.course.path.slice(sec.from, sec.to + 1), ROPE_REACH_PX)
            : need === "wayRound"
              ? !("why" in this.autoHelper(top))
              : need === "cargo"
                ? carrying()
                : need === "rest"
                  ? carrying() && (sec.ledge !== undefined || (this.opts.cemRest && this.restSpots(sec, top.J).length > 0))
                  : need === "dummy"
                    ? this.autoPartner >= 0 && cargoTeeOf(top.J) < 0
                    : this.hammerOk(top, splitHelps, true),
    }, this.opts.autoLadder);
    for (const s of pick.skipped) {
      if (s.deferred === true) {

        if (!passed.has(s.name)) this.progress(top.k, 1, `s${top.k} ${range} auto ${s.name}: deferred (${s.why}): made last at its stage`);
        passed.add(s.name);
        continue;
      }
      done.add(s.name);
      this.autoTally[s.name].skipped++;
      this.progress(top.k, 1, `s${top.k} ${range} auto ${s.name}: skipped (${s.why})`);
    }
    return pick.rung;
  }

  private autoDoomed(top: Level): boolean {
    if (!this.opts.auto || this.col.hasDoors) return false;
    let d = this.autoDoom.get(top.J);
    if (d === undefined) {
      d = doomedStart(this.soundWorld, top.J, top.flags);
      this.autoDoom.set(top.J, d);
      this.work += d.ticks;
      if (d.doomed) {
        this.autoDoomedStarts++;
        const sec = this.secs[top.k];
        this.progress(top.k, 1, `s${top.k} ${sec.from}-${sec.to} auto: no rung and no climb, the start is doomed (both tees frozen, tee ${d.tee} dies at tick ${d.ticks} of the no-keys roll before either thaws)`);
      }
    }
    return d.doomed;
  }

  private autoHalf(top: Level): boolean {
    if (!this.opts.auto || top.merged === true || top.speed !== undefined) return false;
    if (top.split === true) return this.opts.exploreHalves || (top.whole !== undefined && longSection(this.opts.cutEvery, top.whole.tiles));
    const sec = this.secs[top.k];
    return sec !== undefined && this.pendingWholes.some((w) => w.from < sec.from && sec.to <= w.to && longSection(this.opts.cutEvery, w.tiles));
  }

  private *autoRung(top: Level, rung: AutoRung): Generator<number, Cand[], void> {
    const sec = this.secs[top.k];
    const range = `${sec.from}-${sec.to}`;
    (top.auto ??= new Set<AutoRungName>()).add(rung.name);
    const w0 = this.workDone;
    let made: Cand[] = [];
    if (rung.kind === "hammer") {
      const n = top.cands.length;
      yield* this.hammerPass(top);
      made = top.cands.slice(n);
      this.progress(top.k, 1, `s${top.k} ${range} auto ${rung.name}: ${made.length} ends (the hammerhit last resort above)`);
    } else if (rung.kind === "climb") {
      top.climbed = true;
      this.climbs.set(range, (this.climbs.get(range) ?? 0) + 1);
      this.attempts++;
      made = yield* this.climbBatch(top.k, top.J, top.flags);
    } else if (rung.kind === "carry") {

      const key = `${rung.name}|${range}`;
      this.autoCounts.set(key, (this.autoCounts.get(key) ?? 0) + 1);
      this.attempts++;
      made = yield* this.cemBatch(top.k, top.J, top.flags, rung.carry ?? { toss: false, land: false, cem: true });
      this.progress(top.k, 1, `s${top.k} ${range} auto ${rung.name}: ${made.length} ends (the cem batch above)`);
    } else {
      const key = `${rung.name}|${range}`;
      this.autoCounts.set(key, (this.autoCounts.get(key) ?? 0) + 1);
      this.attempts++;
      const h = rung.kind === "helper" ? this.autoHelper(top) : undefined;

      if (h === undefined || !("why" in h)) {
        if (h !== undefined) this.progress(top.k, 1, `s${top.k} ${range} auto ${rung.name}: tee ${h.tee} goes round, ${h.start.toFixed(0)} ticks of way to the gate, the window ${h.window} ticks longer`);

        const ex = rung.partner === true ? { ...rung.explore, partner: this.autoPartner } : rung.explore;
        made = yield* this.exploreBatch(top.k, top.J, top.flags, rungTicks(rung, this.opts.autoScale), `auto ${rung.name}`, (h === undefined ? 0 : HELPER_SALT) ^ rung.salt, h, { opts: ex, window: rung.window });
      }
    }
    yield* this.flush();
    this.autoBook(rung.name, w0, made);
    return made;
  }

  private autoBook(name: AutoRungName, w0: number, made: readonly Cand[]): void {
    const t = this.autoTally[name];
    t.runs++;
    t.ticks += this.workDone - w0;
    if (made.length > 0) t.found++;
    for (const c of made) this.autoMade.set(c.sec, name);
  }

  private *autoStep(top: Level, stage: AutoStage, splitHelps: boolean): Generator<number, boolean, void> {
    const rung = this.autoNext(top, stage, splitHelps);
    if (rung === null) return false;
    const made = yield* this.autoRung(top, rung);
    if (rung.kind !== "hammer") {
      top.earlyEnds = (top.earlyEnds ?? 0) + made.length;
      top.cands = top.cands.concat(made);
    }
    return true;
  }

  private *autoWall(k: number, J: Float64Array, flags: number): Generator<number, Cand[], void> {
    this.autoWon = null;
    const sec = this.secs[k];
    const mid = longSection(this.opts.cutEvery, sec.tiles) ? this.splitAt(k) : -1;
    if (mid >= 0) {
      cutSection(this.source.course, this.secs, k, mid);
      this.progress(k, 0, `s${k} ${sec.from}-${sec.to} auto: a long section, cut at ${mid} as the walk cuts it: the rungs on its first half`);
    }
    const top = this.newLevel(k, J, flags);
    top.batch = 3;
    if (mid >= 0) {
      top.split = true;
      top.whole = sec;
    }
    for (const stage of AUTO_STAGES) {
      for (;;) {
        const rung = this.autoNext(top, stage, false, true);
        if (rung === null) break;
        const made = yield* this.autoRung(top, rung);
        if (made.length > 0) {
          this.autoWon = rung.name;
          return made;
        }
      }
    }
    return [];
  }

  private *exploreBatch(k: number, J: Float64Array, flags: number, maxTicks: number = this.opts.exploreTicks, label = "explore", salt = 0, helper?: HelperPlan, over?: { opts: Partial<ExploreOpts>; window: number }): Generator<number, Cand[], void> {
    const sec = this.secs[k];
    const goal = this.goalOf(sec);
    const ts = this.opts.clock();
    const searcher = new PathSearcher(this.col, goal, { ...this.source.search, regionMargin: 40 }, { tx: Math.floor(J[FLAT_POS_X] / TILE), ty: Math.floor(J[FLAT_POS_Y] / TILE) });
    let seed = Math.imul(sec.from + 1, 0x9e3779b1) ^ Math.imul(sec.to + 1, 0x85ebca6b) ^ 0x2545f491 ^ salt;
    const words = new Uint32Array(Float64Array.from(J, (v) => v + 0).buffer);
    for (let i = 0; i < words.length; i++) seed = Math.imul(seed ^ words[i], 0x01000193) >>> 0;
    const left = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
    let found: ClimbFound | null = null;
    let ticks = 0;
    let cells = "";
    if (left > 0) {

      const vantage = helper === undefined ? null : stretchVantage(this.col, this.source.course, sec.from, sec.to, helper.round, (x, y) => searcher.fieldAt(x, y), HELPER_V, helper.start);

      const r = exploreJoint(this.col, J, flags, goal, (x, y) => searcher.fieldAt(x, y), { ...this.opts.exploreOpts, ...over?.opts, seed: seed >>> 0, maxTicks, windowTicks: capped(helperWindowTicks(Math.max(EXPLORE_MIN_WINDOW, this.opts.exploreWindow, over?.window ?? 0, jointCaps(this.opts, sec.tiles).maxTicks), helper?.window ?? 0), this.opts.windowCap), ...(helper === undefined || vantage === null ? {} : { helper: helper.tee, helperField: helper.field, ...(vantage.tiles > 0 ? { helperBack: vantage.back, helperThrough: vantage.through } : {}) }), sectionTiles: sec.tiles, carry: this.opts.carry, anchors: this.opts.anchors, anchorsFrom: (x, y) => searcher.anchorsFrom(x, y), anchorsOwn: searcher.anchorSpec().spread ? searcher.anchorSpec().maxAnchors : 0, longHold: this.opts.longHold, hammerHeld: this.opts.hammerHeld, fly: this.opts.fly, hammerHit: this.opts.exploreHammerHit, clock: this.opts.clock, timeLimitMs: left, partner: this.opts.partnerKeys >= 0 ? this.opts.partnerKeys : (over?.opts.partner ?? -1) });
      ticks = r.counters.simTicks;
      cells = `${r.counters.maxCells} cells (${r.counters.created} made, ${r.counters.replaced} bettered, ${r.counters.dropped} dropped, ${r.counters.maxSlots} states, ${r.counters.classes} classes, bucket ${r.counters.progBucket.toFixed(1)}), best progress ${helper !== undefined && r.counters.bestScore >= HELPER_PHASE ? `${(r.counters.bestScore - HELPER_PHASE).toFixed(0)} past the helper's` : r.counters.bestScore.toFixed(0)}, ${r.counters.macroChunks}/${r.counters.chunks} macro chunks, special picks hammerhit ${r.counters.decHH} fly ${r.counters.decFly} hold ${r.counters.decHold}${r.counters.decDrag + r.counters.decCatch + r.counters.decFling > 0 ? ` drag ${r.counters.decDrag} catch ${r.counters.decCatch} fling ${r.counters.decFling}` : ""}${r.counters.catchTicks + r.counters.catchSkips > 0 ? `, catch searches ${r.counters.catchTicks} ticks ${r.counters.catchSkips} skipped` : ""}${r.counters.stretchSlots > 0 ? `, frozen stretch ${r.counters.stretchSlots} slots` : ""}${r.found !== null && r.counters.endOps !== 0 ? `, end ops ${(["drag", "catch", "fling"] as const).filter((_, k) => ((r.counters.endOps >> k) & 1) === 1).join("+")}` : ""}${r.found === null ? "" : `, end ${r.counters.endHH ? "has" : "has no"} hammerhit step`}, ${r.counters.mismatch} replay mismatches${helper === undefined ? "" : `, helper tee ${helper.tee}: ${r.counters.helperLeft.toFixed(0)} of its ${r.counters.helperStart.toFixed(0)} ticks of way round left${vantage === null ? "" : `, ${vantage.tiles} vantage tiles`}${r.counters.helperMet ? `, it met the goal (first at tick ${r.counters.helperMetTick}, after ${(r.counters.helperMetWork / 1e6).toFixed(2)}M ticks of the batch)` : ` (at ${(r.counters.helperAt[0] / TILE).toFixed(1)},${(r.counters.helperAt[1] / TILE).toFixed(1)})`}${r.counters.bestAt.length === 7 ? `, the best state at tick ${r.counters.bestAt[0]}: A ${(r.counters.bestAt[1] / TILE).toFixed(1)},${(r.counters.bestAt[2] / TILE).toFixed(1)}${r.counters.bestAt[3] > 0 ? "F" : ""} B ${(r.counters.bestAt[4] / TILE).toFixed(1)},${(r.counters.bestAt[5] / TILE).toFixed(1)}${r.counters.bestAt[6] > 0 ? "F" : ""}` : ""}`}${r.counters.guideBest > 0 ? `, guide best ${r.counters.guideBest.toFixed(0)} at A ${(r.counters.guideAt[0] / TILE).toFixed(1)},${(r.counters.guideAt[1] / TILE).toFixed(1)} B ${(r.counters.guideAt[2] / TILE).toFixed(1)},${(r.counters.guideAt[3] / TILE).toFixed(1)}` : ""}${r.counters.wasmAnomaly > 0 || r.counters.wasmRefused > 0 ? `, wasm ${r.counters.wasmRefused > 0 ? "refused (played in TS)" : `${r.counters.wasmAnomaly} anomalies`}` : ""}`;
      found = r.found;
    }
    this.work += ticks;
    const out = found === null ? [] : this.tapeCands(k, J, goal, found, flags, label, false, over?.opts.sacrifice ?? undefined);
    yield* this.flush();
    this.progress(k, 1, `s${k} ${sec.from}-${sec.to} ${label}: ${out.length} ends (${((this.opts.clock() - ts) / 1000).toFixed(0)}s, ${ticks} ticks, ${cells})`);
    return out;
  }

  private recCourse(): { idx: Int32Array; far: Int32Array } {
    const course = this.source.course;
    if (this.recIdx === null) this.recIdx = courseIndexOf(this.col, course);
    if (this.recFar === null) this.recFar = farIndices(this.opts.recGuide!.track, this.recIdx, course.width, course.height);
    return { idx: this.recIdx, far: this.recFar };
  }

  private recPlanCut(secs: Section[]): Section[] {
    const rg = this.opts.recGuide!;
    const { far } = this.recCourse();
    this.recPlanLog = [];
    const entries: PlanEntry[] = [];
    for (const st of rg.plan) {

      const at = this.resume?.sections.find((x) => x.to === st.after);
      const start = at === undefined ? undefined : (() => {
        const e = at.endState;
        const S = e.length / 2;
        const pair = cargoPairOf(Float64Array.from(e), S);
        return { xs: [e[FLAT_POS_X], e[S + FLAT_POS_X]], ys: [e[FLAT_POS_Y], e[S + FLAT_POS_Y]], cargo: pair === null ? -1 : pair.cargo };
      })();
      const ci = this.recCourse().idx;
      const p = recPlanOf(this.col, rg.track, far, st.after, st.upto, start, (tee) => teeIndices(rg.track, ci, this.source.course.width, this.source.course.height, tee), st.rest === true);
      if ("why" in p) {
        this.recPlanLog.push(`recplan ${st.after}-${st.upto}: left out (${p.why})`);
        continue;
      }
      entries.push({ after: st.after, upto: st.upto, sections: p.sections.map((q) => ({ ledge: q.ledge.map((l) => ({ ...l })), cross: q.cross.map((b) => ({ ...b })), ...(q.alone === true ? { alone: true as const } : {}), rec: { ...q.rec } })) });
      this.recPlanLog.push(`recplan ${st.after}-${st.upto}: record ticks ${rg.track.tick[p.f0]}-${rg.track.tick[p.f1]}${start !== undefined ? " (aligned to the stored end)" : ""}, ${p.sections.length} phases (${p.sections.map((q) => `r${q.ledge[0].row} x${q.ledge[0].x0}${q.ledge[0].stop === true ? " stop" : ""} to ${q.rec.to}${q.alone === true ? " alone" : ""}`).join(", ")})`);
    }
    const notes: PlanNote[] = [];

    let cutSecs: Section[] = secs;
    if (rg.cut === true) {
      for (const e of entries) {
        const before = cutSecs.length;
        cutSecs = anchorCut(cutSecs, e.after, e.upto);
        if (cutSecs.length > before) this.recPlanLog.push(`recplan ${e.after}-${e.upto}: anchor cut (${cutSecs.length - before} section${cutSecs.length - before > 1 ? "s" : ""} cut at its labels)`);
      }
    }
    let out = planCut(cutSecs, entries, notes);
    for (const n of notes) if (n.why !== undefined) this.recPlanLog.push(`recplan ${n.after}-${n.upto}: left out (${n.why})`);

    for (const e of entries) {
      if (rg.plan.find((st) => st.after === e.after && st.upto === e.upto)?.on !== true) continue;
      const n = e.sections.length;
      const q = out.findIndex((x) => x.plan?.rec !== undefined && x.from === e.after + n - 1);
      if (q < 0 || out[q].to <= e.after + n) continue;
      const end = out[q].to;
      const last = { ...out[q], to: e.after + n };
      const on: Section = { idx: 0, label: `${out[q].label}on`, from: e.after + n, to: end, tiles: Math.max(1, end - (e.after + n)) };
      out = [...out.slice(0, q), last, on, ...out.slice(q + 1)].map((x, i) => ({ ...x, idx: i }));
      this.recPlanLog.push(`recplan ${e.after}-${e.upto}: on from ${e.after + n} to ${end} (the course's goal)`);
    }
    return out;
  }

  private *recGuideBatch(k: number, J: Float64Array, flags: number): Generator<number, Cand[], void> {
    const sec = this.secs[k];
    const rg = this.opts.recGuide!;
    const S = this.S;
    const course = this.source.course;
    const pair = cargoPairOf(J, S);
    const xs = [J[FLAT_POS_X], J[S + FLAT_POS_X]];
    const ys = [J[FLAT_POS_Y], J[S + FLAT_POS_Y]];
    const rec = sec.plan?.rec;
    const win = rec !== undefined ? recWindowAt(rg.track, xs, ys, pair === null ? -1 : pair.cargo, rec.from, rec.to) : recWindowOf(rg.track, this.recCourse().idx, course.width, course.height, xs, ys, pair === null ? -1 : pair.cargo, sec.from, sec.to);
    if (win === null) {
      this.progress(k, 1, `s${k} ${sec.from}-${sec.to} recguide: the record has no frame near the section`);
      return [];
    }
    const guide = new RecGuide(rg.track, win.f0, win.f1, win.roles, rg.guide ?? {});

    const sac = this.opts.sacrificeEnd && this.col.hasDoors ? sacrificeDoorsOf(this.col, course.path.slice(sec.from, sec.to + 1)) : [];
    this.progress(k, 1, `s${k} ${sec.from}-${sec.to} recguide: record ticks ${rg.track.tick[win.f0]}-${rg.track.tick[win.f1]} (${guide.ticks} ticks, the pair ${win.dist.toFixed(1)} tiles off its first frame)${sac.length > 0 ? `, sacrifice door #${sac[0]}` : ""}`);
    return yield* this.exploreBatch(k, J, flags, rg.ticks, "recguide", RECGUIDE_SALT, undefined, { opts: { guide, wasm: false, leadTiles: 0, keyV3: true, ...(rg.look !== undefined && rg.look > 0 ? { guideLook: rg.look } : {}), ...(sac.length > 0 ? { sacrifice: sac[0] } : {}) }, window: 2 * guide.ticks + 100 });
  }

  private *cargoBatch(k: number, J: Float64Array, flags: number): Generator<number, Cand[], void> {
    const sec = this.secs[k];
    const goal = this.goalOf(sec);
    const ts = this.opts.clock();
    const S = this.S;
    if (cargoPairOf(J, S) === null) {
      this.progress(k, 1, `s${k} ${sec.from}-${sec.to} cargo: no carry here (no deep-frozen tee with a free partner)`);
      return [];
    }
    if (cargoPairOf(J, S)?.carrier === this.opts.partnerKeys) {
      this.progress(k, 1, `s${k} ${sec.from}-${sec.to} cargo: the carrier would be the partner, who only runs and jumps (THE PARTNER KEYS)`);
      return [];
    }
    const course = this.source.course;
    const W = course.width;
    const xs = [Math.floor(J[FLAT_POS_X] / TILE), Math.floor(J[S + FLAT_POS_X] / TILE)];
    const ys = [Math.floor(J[FLAT_POS_Y] / TILE), Math.floor(J[S + FLAT_POS_Y] / TILE)];
    for (let p = sec.from; p <= sec.to; p++) {
      xs.push(course.path[p] % W);
      ys.push(Math.floor(course.path[p] / W));
    }
    const m = CARGO_BOX_TILES;
    const ix = ledgeIndexOf(cargoLedgesOf(this.col, { x0: Math.min(...xs) - m, y0: Math.min(...ys) - m, x1: Math.max(...xs) + m, y1: Math.max(...ys) + m }));
    const gateCost = course.toFinish[course.path[sec.to]];
    const pastGate = (x: number, y: number): boolean => {
      const tx = Math.floor(x / TILE);
      const ty = Math.floor(y / TILE);
      if (tx < 0 || ty < 0 || tx >= W || ty >= course.height) return false;
      const c = course.toFinish[ty * W + tx];
      return Number.isFinite(c) && c <= gateCost + CARGO_GATE_SLACK;
    };
    const searcher = new PathSearcher(this.col, goal, { ...this.source.search, regionMargin: 40 }, { tx: xs[0], ty: ys[0] });
    let seed = Math.imul(sec.from + 1, 0x9e3779b1) ^ Math.imul(sec.to + 1, 0x85ebca6b) ^ 0x63a2b0e5;
    const words = new Uint32Array(Float64Array.from(J, (v) => v + 0).buffer);
    for (let i = 0; i < words.length; i++) seed = Math.imul(seed ^ words[i], 0x01000193) >>> 0;
    const left = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
    let out: Cand[] = [];
    let gateRejects = 0;
    let note = "no time left";
    let ticks = 0;
    if (left > 0) {
      if (this.cargoWorld === null) this.cargoWorld = duoWorld(this.col);
      const accept = (tapes: [PlayerInput[], PlayerInput[]], n: number, node: { cargo: [number, number] }): boolean => {

        if (sec.ledge === undefined && !pastGate(node.cargo[0], node.cargo[1])) {
          gateRejects++;
          return false;
        }
        const c = this.tapeCands(k, J, goal, { tapes, ticks: n, metAt: [0, 0] }, flags, "cargo");
        if (c.length === 0) return false;
        out = c;
        return true;
      };
      const r = planCargo(this.col, this.cargoWorld, J, flags, ix, (st, S2, i) => goalMetFlat(this.col, goal, st, 0, S2, i, this.opts.carry), accept, (x, y) => searcher.fieldAt(x, y), { ...this.opts.cargoOpts, seed: seed >>> 0, maxTicks: this.opts.cargoTicks, clock: this.opts.clock, timeLimitMs: left });
      ticks = r.counters.simTicks;
      const reached = new Set(r.nodes.map((n) => n.ledge));
      note = `${ix.ledges.length} ledges, ${reached.size} reached in ${r.counters.hopsMax} hops (${r.edges.length} edges), ${r.counters.plays} throws, ${r.counters.expanded} rest states expanded, ${r.counters.metBoth} met the goal, ${gateRejects} rested short of the gate, ${r.counters.rejected - gateRejects} failed the check`;
    }
    this.work += ticks;
    yield* this.flush();
    this.progress(k, 1, `s${k} ${sec.from}-${sec.to} cargo: ${out.length} ends (${((this.opts.clock() - ts) / 1000).toFixed(0)}s, ${ticks} ticks, ${note})`);
    return out;
  }

  private cargoRestSpan(J: Float64Array, cargo: 0 | 1): { row: number; x0: number; x1: number } | null {
    const o = cargo * this.S;
    const x = J[o + FLAT_POS_X];
    const y = J[o + FLAT_POS_Y];
    const half = PHYSICAL_SIZE / 2;
    if (Math.abs(J[o + FLAT_VEL_X]) >= CARGO_REST_V || Math.abs(J[o + FLAT_VEL_Y]) >= CARGO_REST_V) return null;
    if (!this.col.isSolid(x + half, y + half + 5) && !this.col.isSolid(x - half, y + half + 5)) return null;
    const tx = Math.floor(x / TILE);
    return { row: Math.floor((y + half + 5) / TILE) - 1, x0: tx, x1: tx };
  }

  private slideBoxOf(J: Float64Array, cargo: 0 | 1, ledges: readonly { row: number; x0: number; x1: number }[]): { x0: number; y0: number; x1: number; y1: number }[] {
    const o = cargo * this.S;
    const tx = Math.floor(J[o + FLAT_POS_X] / TILE);
    const ty = Math.floor(J[o + FLAT_POS_Y] / TILE);
    const x0 = Math.min(tx, ...ledges.map((l) => l.x0)) - SLIDE_MARGIN;
    const x1 = Math.max(tx, ...ledges.map((l) => l.x1)) + SLIDE_MARGIN;
    const y0 = Math.min(ty, ...ledges.map((l) => l.row)) - SLIDE_MARGIN;
    const y1 = Math.max(ty, ...ledges.map((l) => l.row)) + SLIDE_MARGIN;
    return [{ x0, y0, x1, y1 }];
  }

  private slideSupports(ledges: readonly { row: number; x0: number; x1: number }[]): { tx: number; ty: number }[] {
    const col = this.col;
    const rests: { x: number; y: number }[] = [];
    for (const l of ledges) for (let x = l.x0; x <= l.x1; x++) rests.push({ x: x * TILE + TILE / 2, y: (l.row + 1) * TILE - 14 });
    const R = SLIDE_REACH;
    const out: { tx: number; ty: number }[] = [];
    for (let ty = Math.max(0, Math.min(...ledges.map((l) => l.row)) - R); ty <= Math.min(col.height - 2, Math.max(...ledges.map((l) => l.row)) + R); ty++) {
      for (let tx = Math.max(0, Math.min(...ledges.map((l) => l.x0)) - R); tx <= Math.min(col.width - 1, Math.max(...ledges.map((l) => l.x1)) + R); tx++) {
        const px = tx * TILE + TILE / 2;
        const py = ty * TILE + TILE / 2;
        if (col.isSolid(px, py) || col.isDeath(px, py) || col.isAnyFreeze(px, py) || !col.isSolid(px, py + TILE)) continue;
        const me = { x: px, y: (ty + 1) * TILE - 14 };
        if (rests.some((r) => Math.hypot(r.x - me.x, r.y - me.y) <= ROPE_REACH_PX && col.intersectLineHook(me, r).collision === 0)) out.push({ tx, ty });
      }
    }
    return out;
  }

  private restSpots(sec: Section, J: Float64Array): { tx: number; ty: number }[] {
    const course = this.source.course;
    const W = course.width;
    const S = this.S;
    const gateCost = course.toFinish[course.path[sec.to]];
    if (!Number.isFinite(gateCost)) return [];
    const xs = [Math.floor(J[FLAT_POS_X] / TILE), Math.floor(J[S + FLAT_POS_X] / TILE)];
    const ys = [Math.floor(J[FLAT_POS_Y] / TILE), Math.floor(J[S + FLAT_POS_Y] / TILE)];
    for (let p = sec.from; p <= sec.to; p++) {
      xs.push(course.path[p] % W);
      ys.push(Math.floor(course.path[p] / W));
    }
    const x0 = Math.max(0, Math.min(...xs) - CEM_REST_BOX);
    const x1 = Math.min(W - 1, Math.max(...xs) + CEM_REST_BOX);
    const y0 = Math.max(0, Math.min(...ys) - CEM_REST_BOX);
    const y1 = Math.min(course.height - 2, Math.max(...ys) + CEM_REST_BOX);
    const out: { tx: number; ty: number }[] = [];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = course.toFinish[y * W + x];
        if (!Number.isFinite(c) || c > gateCost + CARGO_GATE_SLACK || c < gateCost - CEM_REST_SPAN) continue;
        const px = x * TILE + TILE / 2;
        const py = y * TILE + TILE / 2;
        if (this.col.isSolid(px, py) || this.col.isDeath(px, py) || this.col.isAnyFreeze(px, py) || !this.col.isSolid(px, py + TILE)) continue;
        out.push({ tx: x, ty: y });
      }
    }
    return out;
  }

  private *wayStage(k: number, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, num: number | undefined): Generator<number, Cand[], void> {
    const sec = this.secs[k];
    const goal = this.goalOf(sec);
    const ts = this.opts.clock();
    const S = this.S;
    const W = this.col.width;
    const zone = sec.cross ?? [];
    const targets: { tx: number; ty: number }[] = [];

    const sacOk = num === undefined || sacrificeSwitchOk(this.col, num);
    if (num === undefined) targets.push(...goal.spots);
    else if (sacOk) {
      for (let i = 0; i < this.col.tiles.length; i++) {
        if (this.col.getSwitchType(i) === TILE_SWITCHCLOSE && this.col.getSwitchNumber(i) === num) targets.push({ tx: i % W, ty: Math.floor(i / W) });
      }
    }
    const what = num === undefined ? "cargo's way" : `sacrifice #${num}`;
    const left = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
    let out: Cand[] = [];
    let note: string;
    if (!sacOk) note = `switch #${num}: an opener is not a permanent switch with the unlock-team tile: its toucher's death would kill the locked team`;
    else if (targets.length === 0 || zone.length === 0) note = targets.length === 0 ? (num === undefined ? "no ledge tile" : `no tile turns switch #${num} off`) : "the plan gives the carrier no zone";
    else if (left <= 0) note = "no time left";
    else {
      if (this.cargoWorld === null) this.cargoWorld = duoWorld(this.col);
      const zt: { tx: number; ty: number }[] = [];
      for (const b of zone) for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) zt.push({ tx: x, ty: y });
      const m = CEM_BOX_TILES;
      const xs = [...targets.map((p) => p.tx), ...zt.map((p) => p.tx), Math.floor(J[FLAT_POS_X] / TILE), Math.floor(J[S + FLAT_POS_X] / TILE)];
      const ys = [...targets.map((p) => p.ty), ...zt.map((p) => p.ty), Math.floor(J[FLAT_POS_Y] / TILE), Math.floor(J[S + FLAT_POS_Y] / TILE)];
      const box = { x0: Math.min(...xs) - m, y0: Math.min(...ys) - m, x1: Math.max(...xs) + m, y1: Math.max(...ys) + m };
      const pf = sec.plan;
      const cargoField = targetField(this.col, targets, box);
      const af = targetField(this.col, zt, box, undefined, pf?.freeze === undefined, pf?.freeze === "plain", true);
      let seed = Math.imul(sec.from + 1, 0x9e3779b1) ^ Math.imul(sec.to + 1, 0x85ebca6b) ^ 0x2545f491;
      const words = new Uint32Array(Float64Array.from(J, (v) => v + 0).buffer);
      for (let i = 0; i < words.length; i++) seed = Math.imul(seed ^ words[i], 0x01000193) >>> 0;

      const c0 = pair.carrier * S;
      const done = (st: Float64Array, S2: number): boolean => {
        if (num === undefined) return goalMetFlat(this.col, goal, st, 0, S2, pair.carrier, this.opts.carry);
        const o = pair.carrier * S2;
        const x = st[o + FLAT_POS_X];
        const y = st[o + FLAT_POS_Y];
        return st[pair.cargo * S2 + FLAT_ALIVE] !== 1 && goalMetFlat(this.col, goal, st, 0, S2, pair.carrier, this.opts.carry) && (this.col.isSolid(x + PHYSICAL_SIZE / 2, y + PHYSICAL_SIZE / 2 + GROUND_PROBE_PX) || this.col.isSolid(x - PHYSICAL_SIZE / 2, y + PHYSICAL_SIZE / 2 + GROUND_PROBE_PX)) && Math.abs(st[o + FLAT_VEL_X]) < 1 && Math.abs(st[o + FLAT_VEL_Y]) < 1;
      };
      const r = landCarry(this.col, this.cargoWorld, J, flags, pair, goal.cargoRest ?? [], cargoField, done, { ...this.opts.landOpts, anchor: af, flying: true, slide: true, slideBox: pf?.slideBox ?? [box], cargoWay: { field: cargoField, weight: SACRIFICE_WEIGHT, ...(num !== undefined ? { number: num } : {}) }, catchAim: true, seed: seed >>> 0, maxTicks: this.opts.landTicks, clock: this.opts.clock, timeLimitMs: left });
      this.work += r.counters.simTicks;
      const c = r.counters;
      const at = (p: [number, number] | null): string => (p === null ? "-" : `${(p[0] / TILE).toFixed(1)},${(p[1] / TILE).toFixed(1)}`);
      note = `${targets.length} target tiles, cargo ${cargoField.at(J[pair.cargo * S + FLAT_POS_X], J[pair.cargo * S + FLAT_POS_Y])} and carrier ${af.at(J[c0 + FLAT_POS_X], J[c0 + FLAT_POS_Y])} steps away; ${c.plays} macros from ${c.picks} picks, ${c.cells} cells, ${c.died} died, ${c.simTicks} ticks, ${r.found !== null ? `an end of ${r.found.ticks} ticks` : `no end (best score ${c.soloBest.toFixed(1)} at ${at(c.bestCarrier)})`}`;
      if (r.found !== null) out = this.tapeCands(k, J, goal, { tapes: r.found.tapes, ticks: r.found.ticks, metAt: [0, 0] }, flags, `cem ${what}`, true);
    }
    yield* this.flush();
    this.progress(k, 1, `s${k} ${sec.from}-${sec.to} ${what}: ${out.length} ends (${((this.opts.clock() - ts) / 1000).toFixed(0)}s, ${note})`);
    return out;
  }

  private *cemBatch(k: number, J: Float64Array, flags: number, modes: { toss: boolean; land: boolean; cem: boolean } = { toss: this.opts.toss, land: this.opts.land, cem: this.opts.cem }): Generator<number, Cand[], void> {
    const sec = this.secs[k];
    const sectionGoal = this.goalOf(sec);
    const ts = this.opts.clock();
    const S = this.S;
    const pair = cargoPairOf(J, S);
    if (pair === null) {
      this.progress(k, 1, `s${k} ${sec.from}-${sec.to} cem: no carry here (no deep-frozen tee with a free partner)`);
      return [];
    }
    if (pair.carrier === this.opts.partnerKeys) {
      this.progress(k, 1, `s${k} ${sec.from}-${sec.to} cem: the carrier would be the partner, who only runs and jumps (THE PARTNER KEYS)`);
      return [];
    }

    if (sec.plan?.sacrifice !== undefined || sec.plan?.way === true) {
      if (this.opts.auto && !modes.land) {
        this.progress(k, 1, `s${k} ${sec.from}-${sec.to} plan stage: the toss rung's, not played again`);
        return [];
      }
      return yield* this.wayStage(k, J, flags, pair, sec.plan.sacrifice);
    }
    const course = this.source.course;
    const W = course.width;

    const rests = sectionGoal.cargoRest === undefined && this.opts.cemRest ? this.restSpots(sec, J) : null;
    const goal = rests !== null && rests.length > 0 ? ledgeGoal(restSpans(rests)) : sectionGoal;

    let restUnsound = 0;
    const restOnly = (c: Cand[]): Cand[] => {
      const r = restTargetEnds(c, goal !== sectionGoal);
      restUnsound += r.dropped;
      return r.kept;
    };
    const spots: { tx: number; ty: number }[] = [];
    if (goal.cargoRest !== undefined) spots.push(...goal.spots);
    else for (const b of goal.zone) for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) spots.push({ tx: x, ty: y });
    const xs = [...spots.map((p) => p.tx), Math.floor(J[FLAT_POS_X] / TILE), Math.floor(J[S + FLAT_POS_X] / TILE)];
    const ys = [...spots.map((p) => p.ty), Math.floor(J[FLAT_POS_Y] / TILE), Math.floor(J[S + FLAT_POS_Y] / TILE)];
    const m = CEM_BOX_TILES;
    if (this.anchorMap === null) this.anchorMap = new AnchorMap(this.col);
    const field = targetField(this.col, spots, { x0: Math.min(...xs) - m, y0: Math.min(...ys) - m, x1: Math.max(...xs) + m, y1: Math.max(...ys) + m }, this.anchorMap);

    let standsMemo: TargetField | null | undefined;
    const standsField = (): TargetField | null => {
      if (standsMemo !== undefined) return standsMemo;
      const box = { x0: Math.min(...xs) - m, y0: Math.min(...ys) - m, x1: Math.max(...xs) + m, y1: Math.max(...ys) + m };
      const tiles: { tx: number; ty: number }[] = [];
      for (const l of goal.cargoRest ?? []) for (const t of carrierStands(this.col, l, box)) tiles.push({ tx: t % this.col.width, ty: Math.floor(t / this.col.width) });
      standsMemo = tiles.length === 0 ? null : targetField(this.col, tiles, box, undefined, true);
      return standsMemo;
    };
    const gateCost = course.toFinish[course.path[sec.to]];
    const pastGate = (x: number, y: number): boolean => {
      const tx = Math.floor(x / TILE);
      const ty = Math.floor(y / TILE);
      if (tx < 0 || ty < 0 || tx >= W || ty >= course.height) return false;
      const c = course.toFinish[ty * W + tx];
      return Number.isFinite(c) && c <= gateCost + CARGO_GATE_SLACK;
    };
    const g = (st: Float64Array, S2: number, i: number): boolean => goalMetFlat(this.col, goal, st, 0, S2, i, this.opts.carry);
    const o = pair.cargo * S;
    const done =
      goal.cargoRest !== undefined
        ? (st: Float64Array, S2: number): boolean => g(st, S2, 0)
        : (st: Float64Array, _S2: number, met: [number, number]): boolean => met[0] >= 0 && met[1] >= 0 && Math.abs(st[o + FLAT_VEL_X]) < 0.05 && Math.abs(st[o + FLAT_VEL_Y]) < 0.05 && pastGate(st[o + FLAT_POS_X], st[o + FLAT_POS_Y]);
    let seed = Math.imul(sec.from + 1, 0x9e3779b1) ^ Math.imul(sec.to + 1, 0x85ebca6b) ^ 0x1b873593;
    const words = new Uint32Array(Float64Array.from(J, (v) => v + 0).buffer);
    for (let i = 0; i < words.length; i++) seed = Math.imul(seed ^ words[i], 0x01000193) >>> 0;
    const left = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
    let out: Cand[] = [];
    let note = "no time left";
    let ticks = 0;
    if (left > 0) {
      if (this.cargoWorld === null) this.cargoWorld = duoWorld(this.col);
      const notes: string[] = [];

      const rest = goal.cargoRest;

      const cross = goal.carrierZone;

      if (cross !== undefined && rest !== undefined && (!this.opts.auto || modes.land)) {
        const now = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
        if (now > 0) {
          const zt: { tx: number; ty: number }[] = [];
          for (const b of cross) for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) zt.push({ tx: x, ty: y });
          const ax = [...zt.map((p) => p.tx), Math.floor(J[FLAT_POS_X] / TILE), Math.floor(J[S + FLAT_POS_X] / TILE)];
          const ay = [...zt.map((p) => p.ty), Math.floor(J[FLAT_POS_Y] / TILE), Math.floor(J[S + FLAT_POS_Y] / TILE)];

          const pf = sec.plan;
          const fb = { x0: Math.min(...ax) - m, y0: Math.min(...ay) - m, x1: Math.max(...ax) + m, y1: Math.max(...ay) + m };
          const af = pf !== undefined ? targetField(this.col, zt, fb, undefined, pf.freeze === undefined, pf.freeze === "plain", true) : targetField(this.col, zt, fb, undefined, sec.door !== true);

          const sb = sec.slide === true ? this.slideBoxOf(J, pair.cargo, rest) : (pf?.slideBox ?? null);

          const fly = sec.fly !== undefined ? { slide: true, slideBox: sec.fly, flying: true } : {};

          if (pf?.swing !== undefined) {
            const kind = pf.swing;
            const sweep = kind === "fall" || kind === "partner";
            const sw = sweep
              ? sweepSwing(this.col, this.cargoWorld, J, flags, pair, af, (st: Float64Array, S2: number): boolean => g(st, S2, 0), { seed: (seed ^ 0x6a09e667) >>> 0, maxTicks: Math.ceil(this.opts.landTicks / 2), clock: this.opts.clock, timeLimitMs: now, partner: kind === "partner" })
              : swingCarrier(this.col, this.cargoWorld, J, flags, pair, af, (st: Float64Array, S2: number): boolean => g(st, S2, 0), { seed: (seed ^ 0x6a09e667) >>> 0, maxTicks: Math.ceil(this.opts.landTicks / 2), clock: this.opts.clock, timeLimitMs: now, turn: kind !== true, partner: false, climb: true });
            ticks += sw.counters.simTicks;
            notes.push(`${sweep ? "sweep" : "swing"}: ${sw.counters.programs} programs, ${sw.counters.iters} ${sweep ? "throws" : "iterations"}, ${sw.counters.restarts} restarts, ${sw.found !== null ? `an end of ${sw.found.ticks} ticks` : `no end (best score ${sw.counters.best.toFixed(2)})`}`);
            if (sw.found !== null) out = this.tapeCands(k, J, goal, { tapes: sw.found.tapes, ticks: sw.found.ticks, metAt: [0, 0] }, flags, "cem swing", true);
          }
          const now2 = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
          const r = out.length > 0 || now2 <= 0 ? null : landCarry(this.col, this.cargoWorld, J, flags, pair, rest, field, (st: Float64Array, S2: number): boolean => g(st, S2, 0), { ...this.opts.landOpts, anchor: af, seed: (seed ^ 0x27d4eb2f) >>> 0, maxTicks: this.opts.landTicks, clock: this.opts.clock, timeLimitMs: now2, ...(sb !== null ? { slide: true, slideBox: sb } : {}), ...fly, ...(sec.door === true || pf !== undefined ? { catchAim: true } : {}), ...(pf?.glide === true ? { glide: true } : {}), ...(pf !== undefined && goal.cargoAlone === true ? { alone: true } : {}) });
          if (r !== null) {
            ticks += r.counters.simTicks;
            const c = r.counters;
            const at = (p: [number, number] | null): string => (p === null ? "-" : `${(p[0] / TILE).toFixed(1)},${(p[1] / TILE).toFixed(1)}`);
            const mode = sec.fly !== undefined ? "flying anchor" : sec.door === true ? "door" : pf !== undefined ? "plan crossing" : "anchor swing";
            notes.push(`${mode}: ${r.landed === null ? "the cargo is not at rest on the park spot" : `${c.plays} macros from ${c.picks} picks, ${c.cells} cells, ${c.checks} checks, ${c.died} died, ${r.found !== null ? `an end of ${r.found.ticks} ticks` : `no end (best score ${c.soloBest.toFixed(1)} at ${at(c.bestCarrier)})`}`}`);
            if (r.found !== null) out = this.tapeCands(k, J, goal, { tapes: r.found.tapes, ticks: r.found.ticks, metAt: [0, 0] }, flags, `cem ${mode}`, true);
          }
        }
      }

      if (sec.drag !== undefined && sec.fly !== undefined && rest !== undefined && cross === undefined && (!this.opts.auto || modes.land)) {
        const now = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
        if (now > 0) {
          const zt: { tx: number; ty: number }[] = [];
          for (const b of sec.drag) for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) zt.push({ tx: x, ty: y });
          const ax = [...zt.map((p) => p.tx), ...xs];
          const ay = [...zt.map((p) => p.ty), ...ys];
          const df = targetField(this.col, zt, { x0: Math.min(...ax) - m, y0: Math.min(...ay) - m, x1: Math.max(...ax) + m, y1: Math.max(...ay) + m }, undefined, true);
          const r = landCarry(this.col, this.cargoWorld, J, flags, pair, rest, field, (st: Float64Array, S2: number): boolean => g(st, S2, 0), { ...this.opts.landOpts, anchor: df, slide: true, slideBox: sec.fly, flying: true, seed: (seed ^ 0x3c6ef372) >>> 0, maxTicks: this.opts.landTicks, clock: this.opts.clock, timeLimitMs: now });
          ticks += r.counters.simTicks;
          const c = r.counters;
          const at = (p: [number, number] | null): string => (p === null ? "-" : `${(p[0] / TILE).toFixed(1)},${(p[1] / TILE).toFixed(1)}`);
          notes.push(`staging: ${c.plays} macros from ${c.picks} picks, ${c.cells} cells, ${c.died} died, ${zt.length} drag tiles, ${r.found !== null ? `an end of ${r.found.ticks} ticks` : `no end (best score ${c.soloBest.toFixed(1)} at ${at(c.bestCarrier)})`}`);
          if (r.found !== null) out = this.tapeCands(k, J, goal, { tapes: r.found.tapes, ticks: r.found.ticks, metAt: [0, 0] }, flags, "cem staging", true);
        } else notes.push("staging: no time left");
      }

      if (sec.slide === true && rest !== undefined && cross === undefined && (!this.opts.auto || modes.land)) {
        const now = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
        const from = this.cargoRestSpan(J, pair.cargo);
        if (now > 0 && from !== null) {
          const sup = this.slideSupports(rest);
          const ax = [...sup.map((p) => p.tx), ...xs];
          const ay = [...sup.map((p) => p.ty), ...ys];
          const lf = targetField(this.col, sup.length > 0 ? sup : spots, { x0: Math.min(...ax) - m, y0: Math.min(...ay) - m, x1: Math.max(...ax) + m, y1: Math.max(...ay) + m }, undefined, true);
          const r = landCarry(this.col, this.cargoWorld, J, flags, pair, [from, ...rest], field, (st: Float64Array, S2: number): boolean => g(st, S2, 0), { ...this.opts.landOpts, anchor: lf, slide: true, slideBox: this.slideBoxOf(J, pair.cargo, rest), alone: goal.cargoAlone === true, seed: (seed ^ 0x165667b1) >>> 0, maxTicks: Math.ceil(this.opts.landTicks * SLIDE_SHARE), clock: this.opts.clock, timeLimitMs: now });
          ticks += r.counters.simTicks;
          const c = r.counters;
          const at = (p: [number, number] | null): string => (p === null ? "-" : `${(p[0] / TILE).toFixed(1)},${(p[1] / TILE).toFixed(1)}`);
          notes.push(`drag: ${c.plays} macros from ${c.picks} picks, ${c.cells} cells, ${c.died} died, ${sup.length} supports, ${r.found !== null ? `an end of ${r.found.ticks} ticks` : `no end (best score ${c.soloBest.toFixed(1)} at ${at(c.bestCarrier)})`}`);
          if (r.found !== null) out = this.tapeCands(k, J, goal, { tapes: r.found.tapes, ticks: r.found.ticks, metAt: [0, 0] }, flags, "cem drag", true);
        } else notes.push(`drag: ${from === null ? "the cargo does not rest at the start" : "no time left"}`);
      }
      if (modes.toss && rest !== undefined && cross === undefined && out.length === 0) {
        const now = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
        if (now > 0) {
          const r = tossCarry(this.col, this.cargoWorld, J, flags, pair, rest, { ...this.opts.tossOpts, seed: (seed ^ 0x2545f491) >>> 0, maxTicks: this.opts.tossTicks, clock: this.opts.clock, timeLimitMs: now });
          ticks += r.counters.simTicks;
          const c = r.counters;
          let what = `the cargo did not land (best score ${c.best.toFixed(2)})`;
          if (r.landed !== null) {

            const now2 = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
            const sf = this.opts.ropedRejoin && goal.cargoAlone !== true ? standsField() : null;
            const r2 = landCarry(this.col, this.cargoWorld, r.landed.end, r.landed.flags, pair, rest, field, (st: Float64Array, S2: number): boolean => g(st, S2, 0), { ...this.opts.landOpts, seed: seed >>> 0, maxTicks: Math.ceil(this.opts.landTicks / 2), clock: this.opts.clock, timeLimitMs: now2, ...(goal.cargoAlone === true ? { alone: true } : {}), ...(sf !== null ? { stands: sf } : {}) });
            ticks += r2.counters.simTicks;
            what = `the cargo landed after ${r.landed.ticks} ticks (${c.simTicks} counted), ${r2.found !== null ? `the carrier back by it in ${r2.found.ticks} more` : `the carrier did not reach it (best score ${r2.counters.soloBest.toFixed(1)})`}`;
            if (r2.found !== null) {
              const tape = r.landed.tape.concat(r2.found.tapes[pair.carrier]);
              const none = tape.map(() => emptyInput());
              const tapes: [PlayerInput[], PlayerInput[]] = pair.carrier === 0 ? [tape, none] : [none, tape];
              out = restOnly(this.tapeCands(k, J, goal, { tapes, ticks: tape.length, metAt: [0, 0] }, flags, "cem toss", true));
            }
          }
          notes.push(`toss: ${c.programs} programs, ${c.iters} iterations, ${c.restarts} restarts, ${what}`);
        }
      }
      for (const fling of modes.land && rest !== undefined && cross === undefined ? [false, true] : []) {
        if (out.length > 0 || rest === undefined) break;
        const now = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
        if (now <= 0) break;
        const r = landCarry(this.col, this.cargoWorld, J, flags, pair, rest, field, (st: Float64Array, S2: number): boolean => g(st, S2, 0), { fling, sling: fling, exposed: fling, ...this.opts.landOpts, seed: (seed ^ (fling ? 0x5bd1e995 : 0)) >>> 0, maxTicks: Math.ceil(this.opts.landTicks / 2), clock: this.opts.clock, timeLimitMs: now, ...(goal.cargoAlone === true ? { alone: true } : {}) });
        ticks += r.counters.simTicks;
        const c = r.counters;
        const at = (p: [number, number] | null): string => (p === null ? "-" : `${(p[0] / TILE).toFixed(1)},${(p[1] / TILE).toFixed(1)}`);
        notes.push(`land${fling ? " fling" : ""}: ${c.plays} macros from ${c.picks} picks, ${c.cells} cells, ${c.checks} checks, ${c.died} died${fling ? `, ${c.flings} flings, ${c.slings} slings` : ""}, ${r.landed === null ? `the cargo did not land (best score ${c.best.toFixed(1)} with it at ${at(c.bestCargo)})` : `the cargo landed at ${at(r.landed.cargo)} after ${r.landed.ticks} ticks (${c.landedAt} counted), ${r.found !== null ? `an end of ${r.found.ticks} ticks` : `the carrier did not reach it (best score ${c.soloBest.toFixed(1)} at ${at(c.bestCarrier)})`}`}`);
        if (r.found !== null) out = restOnly(this.tapeCands(k, J, goal, { tapes: r.found.tapes, ticks: r.found.ticks, metAt: [0, 0] }, flags, `cem land${fling ? " fling" : ""}`, true));

        if (this.opts.ropedRejoin && out.length === 0 && r.landed !== null && r.found === null && goal.cargoAlone !== true) {
          const now2 = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
          const sf = now2 > 0 ? standsField() : null;
          if (sf !== null) {
            const r2 = landCarry(this.col, this.cargoWorld, r.landed.end, r.landed.flags, pair, rest, field, (st: Float64Array, S2: number): boolean => g(st, S2, 0), { ...this.opts.landOpts, stands: sf, seed: (seed ^ 0x68e31da4) >>> 0, maxTicks: Math.ceil(this.opts.landTicks / 2), clock: this.opts.clock, timeLimitMs: now2 });
            ticks += r2.counters.simTicks;
            notes.push(`roped rejoin: ${r2.counters.plays} macros, ${r2.found !== null ? `the carrier by the cargo in ${r2.found.ticks} more ticks` : `no stand reached (best score ${r2.counters.soloBest.toFixed(1)} at ${at(r2.counters.bestCarrier)})`}`);
            if (r2.found !== null) {
              const tape = r.landed.tape.concat(r2.found.tapes[pair.carrier]);
              const none = tape.map(() => emptyInput());
              const tapes: [PlayerInput[], PlayerInput[]] = pair.carrier === 0 ? [tape, none] : [none, tape];
              out = restOnly(this.tapeCands(k, J, goal, { tapes, ticks: tape.length, metAt: [0, 0] }, flags, `cem land${fling ? " fling" : ""} roped`, true));
            }
          } else if (now2 > 0) notes.push("roped rejoin: the ledge has no stand in the box");
        }
      }

      for (const mode of modes.cem && out.length === 0 && cross === undefined ? (["stages", "horizon"] as const) : []) {
        const now = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
        if (now <= 0) break;
        const o2 = { ...this.opts.cemOpts, seed: seed >>> 0, maxTicks: Math.ceil(this.opts.cemTicks / 2), clock: this.opts.clock, timeLimitMs: now };
        const r = mode === "stages" ? cemChain(this.col, this.cargoWorld, J, flags, pair, g, done, field, o2) : mpcCarry(this.col, this.cargoWorld, J, flags, pair, g, done, field, o2);
        ticks += r.counters.simTicks;
        const bc = r.counters.bestCargo;
        notes.push(`${mode}: ${r.counters.plays} programs, ${r.counters.stages} ${mode === "stages" ? "stages" : "kept phases"}, ${r.counters.rounds} rounds, ${r.counters.restarts} restarts, ${r.counters.died} died, best ${r.found !== null ? `an end of ${r.found.ticks} ticks` : `score ${r.counters.best.toFixed(0)} with the cargo at ${bc === null ? "-" : `${(bc[0] / TILE).toFixed(1)},${(bc[1] / TILE).toFixed(1)}`}`}`);
        if (r.found !== null) {
          out = restOnly(this.tapeCands(k, J, goal, { tapes: r.found.tapes, ticks: r.found.ticks, metAt: [0, 0] }, flags, `cem ${mode}`));
          if (out.length > 0) break;
        }
      }
      note = notes.join("; ");
    }
    this.work += ticks;
    yield* this.flush();
    this.progress(k, 1, `s${k} ${sec.from}-${sec.to}${sec.ledge !== undefined ? ` (ledge r${sec.ledge[0].row} x${sec.ledge[0].x0}-${sec.ledge[0].x1}${sec.ledge.length > 1 ? ` +${sec.ledge.length - 1}` : ""})` : ""} cem${rests === null ? "" : ` (rest target: ${rests.length} tiles${restUnsound > 0 ? `, ${restUnsound} unsound ends dropped` : ""})`}: ${out.length} ends (${((this.opts.clock() - ts) / 1000).toFixed(0)}s, ${ticks} ticks, ${note})`);
    return out;
  }

  private *jointBatch(k: number, J: Float64Array, flags: number, lean = false, hammerHit = false): Generator<number, Cand[], void> {
    const goal = this.goalOf(this.secs[k]);
    const tx = Math.floor(J[FLAT_POS_X] / TILE);
    const ty = Math.floor(J[FLAT_POS_Y] / TILE);

    const pathTiles = this.source.course.path.slice(this.secs[k].from, this.secs[k].to + 1);
    const sac = this.opts.sacrificeEnd && this.col.hasDoors ? sacrificeDoorsOf(this.col, pathTiles) : [];
    const sacrifice = sac.length > 0 ? { tee: -1, number: sac[0] } : null;
    if (sacrifice !== null) this.progress(k, 1, `s${k} sacrifice door #${sacrifice.number}`);

    const stations: StationOpts[] = [];
    if (this.opts.station && this.col.hasDoors && J[FLAT_ALIVE] === 1 && J[this.S + FLAT_ALIVE] === 1) for (const h of [0, 1]) stations.push(...stationDoorsOf(this.col, pathTiles, h, this.opts.parkOk));
    if (stations.length > 0) this.progress(k, 1, `s${k} station door(s) ${stations.map((st) => `#${st.number} holder ${st.holder}`).join(", ")}`);

    const caps = jointCaps(this.opts, this.secs[k].tiles, lean);
    const maxDepth = caps.maxDepth;

    const maxTicks = capped(caps.maxTicks, this.opts.windowCap);

    for (const sacNow of sacrifice === null || lean ? [null] : [null, sacrifice]) {
      for (const [beam, plays, ms] of lean
        ? [[this.opts.beam, this.opts.jointPlays, this.opts.beamMs]]
        : [
            [this.opts.beam, this.opts.jointPlays, this.opts.beamMs],
            [this.opts.beam2, this.opts.jointPlays2, this.opts.beam2Ms],
          ]) {
        for (const station of [...stations, null]) {
          yield* this.flush();

          const left = this.opts.wallMs > 0 ? this.opts.wallMs - (this.opts.clock() - this.t0) : Infinity;
          if (left <= 0) break;
          const js = new JointSearch(this.col, goal, this.source.search, { tx, ty }, { beam, maxDepth, maxTicks, anchors: this.opts.anchors, endPx: this.opts.endPx, freeEnds: this.opts.freeEnds, doorTiles: this.opts.doors && this.col.hasDoors && station === null ? pathTiles : null, sacrifice: sacNow, station, maxPlays: plays, timeLimitMs: Math.min(ms, left), log: this.opts.log, carry: this.opts.carry, clock: this.opts.clock, longHold: this.opts.longHold, hammerHeld: this.opts.hammerHeld, fly: this.opts.fly, hammerHit, ...(this.opts.partnerKeys >= 0 ? { partner: this.opts.partnerKeys } : {}) });
          const t0 = this.opts.clock();
          const found = js.runMany(J, 0, this.opts.keep, flags);
          this.work += js.simTicks;
          const out: Cand[] = [];
          const label = `joint beam ${beam}${station === null ? "" : ` station #${station.number} holder ${station.holder}`}${sacNow === null ? "" : " (sacrifice)"}${hammerHit ? " (hammerhit)" : ""}`;

          const holderGoal: PathGoal | null = station === null ? null : { zone: station.openers.map((t) => ({ x0: t % this.col.width, x1: t % this.col.width, y0: Math.floor(t / this.col.width), y1: Math.floor(t / this.col.width) })), spots: [], stop: false, enter: true };
          const goals: [PathGoal | null, PathGoal | null] | undefined = station === null || holderGoal === null ? undefined : station.holder === 0 ? [holderGoal, null] : [null, holderGoal];
          for (const r of found) {
            const w = this.check(J, goal, r.inputs, r.ticks, r.ticks, flags, sacNow?.number, goals, k);
            if (w === null || w.ticks !== r.ticks) {
              this.progress(k, 1, `s${k} ${label}: an end of ${r.ticks} ticks failed its check`);
              continue;
            }

            if (firstDifference(playTapes(this.world, J, r.inputs, r.ticks, flags), playTapes(this.world, J, [pressCounted(r.inputs[0]), pressCounted(r.inputs[1])], r.ticks, flags)) >= 0) {
              this.progress(k, 1, `s${k} ${label}: an end of ${r.ticks} ticks plays differently with the press counter: dropped`);
              continue;
            }
            const c = this.candOf(k, J, w, { mode: "joint", joint: { codes: r.codes, stepTicks: r.stepTicks } }, flags, station !== null && station.parkOk ? 1 << station.holder : 0, hammerHit);
            if (c !== null) out.push(c);
          }
          yield* this.flush();
          this.progress(k, 1, `s${k} ${label}: ${out.length} ends (${((this.opts.clock() - t0) / 1000).toFixed(0)}s, ${js.plays} plays)`);
          if (out.length > 0) return this.ranked(out);
        }
      }
    }
    return [];
  }
}

function hex32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}
