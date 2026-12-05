import { createHash } from "node:crypto";
import type { Collision, MapRules } from "../core/collision.ts";
import { pickupsOf, rulesDiffOf } from "../core/collision.ts";
import { LIGHT_EVAL_TICKS, PLASMA_RATE, PLASMA_REACH, clockDependent, clockworkOf, telegunInPlay, weaponTeleTiles } from "../core/clockwork.ts";
import { clockAlike, clockPeriodOf } from "../core/liveClock.ts";
import { TILE_TELECHECKIN, TILE_TELECHECKINEVIL, TILE_TELECHECKOUT, TILE_TELEOUT, TUNE_ZONE_COUNT, TUNING } from "../core/tuning.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { FLAT_POS_X, FLAT_POS_Y, FLAT_STRIDE, FLAT_VEL_X, FLAT_VEL_Y, SimWorld, flatStrideOf, ninjaFlatOffsetOf } from "../core/world.ts";
import { duoDeathsOf, duoWorld, jointFlagsOf, playTapes, replayJoint } from "./duoReplay.ts";
import { cellKinds, courseField, courseOf, cutSections, sectionGoal, startBoxesOf } from "./goresCourse.ts";
import type { Course, Section } from "./goresCourse.ts";
import { DEFAULT_SEARCH, FIRE_FLAG, TELEPORT_PX, replayProgram, startState } from "./pathfind.ts";
import type { PathGoal, PathSearchOpts } from "./pathfind.ts";
import type { RecGuide } from "./recGuide.ts";
import { gridHash } from "./routeChoice.ts";
import type { WalkOff } from "./duoStart.ts";
import type { SoloExploreOpts } from "./soloExplore.ts";
import type { SwingSearchOpts } from "./swing.ts";

export const PHYSICS_VERSION = 5;

export const SOLUTION_VERSION = 5;

export const ENTITIES_VERSION = 1;

export const RULES_VERSION = 1;

export const FIXES_VERSION = 1;

export const SHOTS_VERSION = 1;

const SOLO_RULE_FIELDS: readonly (keyof MapRules)[] = ["freezeDelay", "endlessDrag", "oldLaser", "oldTeleportHook", "oldTeleportWeapons", "teleportHoldHook", "teleportLoseWeapons", "draggerRange"];

export const DUO_SOLUTION_VERSION = 2;

export const DUO_DEATH_VERSION = 3;

export const DUO_TAPE_VERSION = 4;

export const DUO_WALKOFF_VERSION = 5;

export function duoVersionOf(sections: readonly Pick<DuoSection, "mode">[], died: unknown, walkOff?: unknown): typeof DUO_SOLUTION_VERSION | typeof DUO_DEATH_VERSION | typeof DUO_TAPE_VERSION | typeof DUO_WALKOFF_VERSION {
  if (walkOff !== undefined) return DUO_WALKOFF_VERSION;
  if (sections.some((s) => s.mode === "tape")) return DUO_TAPE_VERSION;
  return died === undefined ? DUO_SOLUTION_VERSION : DUO_DEATH_VERSION;
}

export const MAX_SECTION_TICKS = 20_000;

export const MAX_DUO_ROUTE_TICKS = 200_000;

export const MAX_DUO_ROUTE_BYTES = 256 * 1024 * 1024;

export type SolvedSection = {

  idx: number;

  from: number;
  to: number;
  startState: Float64Array;

  codes: number[];
  edgeTicks: number[];
  inputs: PlayerInput[];
  endState: Float64Array;
  ticks: number;

  ahead: number;

  copiesHeld: number;

  tele?: true;
};

export type MapSolution = {

  version: number;

  physicsVersion: number;

  kind?: SourceKind;

  courseHash?: string;

  key: string;

  clockBase?: number;

  clockOut?: boolean;

  clockEvery?: number;
  cutEvery: number;
  sections: SolvedSection[];

  solvedPrefix: number;
  total: number;

  complete: boolean;

  bestTicks: number;
  attempts: number;

  polish?: number;

  shots?: number;

  ladder?: SoloLadderState;

  recipe?: CourseRecipe;

  touch?: number[][];
};

export type CourseRecipe = { touch?: number[][]; doors?: boolean; timeCps?: boolean; finishTeleLast?: boolean; mode?: "strict" | "fallback"; clockOut?: true };
export const COURSE_RECIPE_FIELDS: readonly (keyof CourseRecipe)[] = ["touch", "doors", "timeCps", "finishTeleLast", "mode", "clockOut"];

export const COURSE_TOUCH_SETS = 8;
export const COURSE_TOUCH_TILES = 64;
export function solutionTouch(sol: { touch?: unknown }, tiles: number): number[][] | null {
  const t = sol.touch;
  if (!Array.isArray(t) || t.length === 0 || t.length > COURSE_TOUCH_SETS) return null;
  const out: number[][] = [];
  for (const set of t as unknown[]) {
    if (!Array.isArray(set) || set.length === 0 || set.length > COURSE_TOUCH_TILES) return null;
    if (!(set as unknown[]).every((i) => typeof i === "number" && Number.isInteger(i) && i >= 0 && i < tiles)) return null;
    out.push([...(set as number[])]);
  }
  return out;
}

export function recipeOf(said: unknown, tiles: number): { recipe: CourseRecipe } | { why: string } {
  if (typeof said !== "object" || said === null || Array.isArray(said)) return { why: "the recipe is no object" };
  const o = said as Record<string, unknown>;
  const other = Object.keys(o).find((k) => o[k] !== undefined && !(COURSE_RECIPE_FIELDS as readonly string[]).includes(k));
  if (other !== undefined) return { why: `the recipe names "${other.slice(0, 40)}", which is no field a stored recipe may carry (${COURSE_RECIPE_FIELDS.join(", ")})` };
  const recipe: CourseRecipe = {};
  if (o.touch !== undefined) {
    const touch = solutionTouch({ touch: o.touch }, tiles);
    if (touch === null) return { why: `the recipe's touched tiles are not at most ${COURSE_TOUCH_SETS} sets of at most ${COURSE_TOUCH_TILES} tiles of this map` };
    recipe.touch = touch;
  }
  for (const k of ["doors", "timeCps", "finishTeleLast"] as const) {
    if (o[k] === undefined) continue;
    if (typeof o[k] !== "boolean") return { why: `the recipe's ${k} is not true or false` };
    recipe[k] = o[k] as boolean;
  }
  if (o.mode !== undefined) {
    if (o.mode !== "strict" && o.mode !== "fallback") return { why: "the recipe's mode is not strict or fallback" };
    recipe.mode = o.mode;
  }

  if (o.clockOut !== undefined) {
    if (o.clockOut !== true) return { why: "the recipe's clockOut is not true (every solo course is built with the clockwork out)" };
    recipe.clockOut = true;
  }
  return { recipe };
}

export function recipeKey(r: CourseRecipe): string {
  return JSON.stringify(COURSE_RECIPE_FIELDS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));
}

export function solutionRecipe(sol: { recipe?: unknown; touch?: unknown }, tiles: number): { flags: CourseRecipe; whole: boolean } | { why: string } | null {
  if (sol.recipe !== undefined) {
    const r = recipeOf(sol.recipe, tiles);
    return "why" in r ? r : { flags: r.recipe, whole: true };
  }
  const touch = solutionTouch(sol, tiles);
  return touch === null ? null : { flags: { touch }, whole: false };
}

export function courseRecipe(course: Pick<Course, "touch" | "recipe">): { recipe?: CourseRecipe; touch?: number[][] } {
  if (course.recipe !== undefined) return { recipe: { ...course.recipe, ...(course.recipe.touch !== undefined ? { touch: course.recipe.touch.map((set) => [...set]) } : {}) } };
  return course.touch !== undefined && course.touch.length > 0 ? { touch: course.touch.map((set) => [...set]) } : {};
}

export type SoloLadderState = { rung: string; at: number; tried: string[]; passed: string[]; armed: boolean; stood?: number; wallSpent?: number };

export type SourceKind = "gores" | "race";

export type RecordKind = SourceKind | "duo";

export type DuoSection = {

  idx: number;

  from: number;
  to: number;
  mode: "solo" | "seq" | "joint" | "tape";

  ticks: number;

  metAt: [number, number];
  startState: Float64Array;
  endState: Float64Array;

  solo?: [{ wait: number; codes: number[]; edgeTicks: number[] }, { wait: number; codes: number[]; edgeTicks: number[] }];

  joint?: { codes: [number[], number[]]; stepTicks: number[] };

  tape?: { runs: [number[][], number[][]] };

  inputs: [PlayerInput[], PlayerInput[]];
};

export type CutPrint = { cut: string; shapers: string[]; plan?: string };
export type DuoSolution = Omit<MapSolution, "sections" | "kind" | "version"> & { kind: "duo"; version: typeof DUO_SOLUTION_VERSION | typeof DUO_DEATH_VERSION | typeof DUO_TAPE_VERSION | typeof DUO_WALKOFF_VERSION; order: "tee1First"; sections: DuoSection[]; splits?: number[]; startFlags?: number; died?: { tee: 0 | 1; tick: number }; walkOff?: WalkOff; cutPrint?: CutPrint };

export type CourseSource = {

  kind?: SourceKind;
  course: Course;
  kinds: Uint8Array;

  cut(every: number, fromPathIndex?: number): Section[];

  goal(sec: Section, v?: number): PathGoal;

  search: Partial<PathSearchOpts>;

  weapons?: true;

  spawn: Float64Array;

  recGuide?: (from: number, to: number) => RecGuide | null;

  recValue?: (from: number, to: number, start: ArrayLike<number>, end: ArrayLike<number>, ticks: number) => number;

  recRope?: (to: number, end: ArrayLike<number>) => boolean;

  recAir?: (to: number, end: ArrayLike<number>) => boolean;

  recSpeed?: (from: number, to: number, start: ArrayLike<number>) => number;
};

export type SolverOpts = {

  cutEvery: number[];
  search: Partial<PathSearchOpts>;
  lookahead: number;

  keep: number;

  retryGrowth: number;
  maxLevels: number;

  maxBack: number;

  fieldV: number;

  speedField?: { by: "record"; cap?: number };

  momentumFirst?: boolean;

  handoff?: boolean;

  teleLoops?: number;

  launch?: number;

  launchSpan?: number;

  swing?: number;

  swingSpan?: number;
  swingRunup?: number;
  swingAhead?: number;
  swingOpts?: SwingSearchOpts;

  carry?: number;
  carryAhead?: number;

  carryOpts?: SwingSearchOpts;

  runup?: number;
  runupAhead?: number;
  runupBack?: number;
  runupOpts?: { beam?: number; horizon?: number; max?: number; longShot?: boolean; lobBeam?: number; lobLead?: number };

  resumePrefix?: boolean;

  resumeSoft?: number;

  explore?: boolean;

  exploreSound?: boolean;

  shieldArmed?: boolean;

  quickArmed?: boolean;

  armedRunUp?: boolean;

  lookProof?: boolean;

  exitProof?: boolean;
  exploreTicks?: number;
  exploreStarts?: number;
  exploreRangeBatches?: number;
  exploreLevel?: number;

  openAt?: readonly string[];
  exploreLook?: number;
  exploreSeed?: number;
  exploreOpts?: Partial<SoloExploreOpts>;

  exploreBack?: number;

  exploreBackDeeper?: boolean;

  exploreChain?: boolean;
};

export type SolverEvent =
  | { t: "progress"; done: number; total: number; section: number; level: number; note: string }

  | { t: "section"; idx: number; sec: SolvedSection }
  | { t: "done"; sol: MapSolution }

  | { t: "failed"; why: string; lost?: true }

  | { t: "polish"; pass: number; of: number; done: number; total: number }

  | { t: "polishSection"; pass: number; idx: number; sec: SolvedSection }

  | { t: "improved"; sol: MapSolution; faster: boolean; note?: string };

export type Stitched = { inputs: PlayerInput[]; states: Float64Array; sectionAt: Int32Array; gateAt: number[]; endOverflow?: boolean };

const sha = (h: ReturnType<typeof createHash>, label: string, layer: Uint8Array | Int16Array | undefined): void => {

  h.update(`|${label}:${layer === undefined ? "-" : layer.byteLength}|`);
  if (layer !== undefined) h.update(layer);
};

const tuningLine = (set: Readonly<Record<string, number>>): string => Object.keys(TUNING).map((name) => `${name}=${set[name]}`).join(",");

export function mapKeyOf(col: Collision, mapSha256: string | null, kind: RecordKind = "gores"): string {
  const snap = col.snapshot();
  const h = createHash("sha256");
  h.update(`gores-map-key|physics ${PHYSICS_VERSION}|${col.width}x${col.height}|weak ${snap.noWeakHook ? 1 : 0}|fng ${snap.fng === true ? 1 : 0}|grid ${gridHash(col)}|`);
  sha(h, "speedForce", snap.speedup?.force);
  sha(h, "speedMax", snap.speedup?.maxSpeed);
  sha(h, "speedAngle", snap.speedup?.angle);
  sha(h, "speedType", snap.speedup?.type);
  sha(h, "tuneNumber", snap.tune?.number);
  sha(h, "tuneType", snap.tune?.type);
  if (snap.switchLayer !== undefined) {
    sha(h, "switchNumber", snap.switchLayer.number);
    sha(h, "switchType", snap.switchLayer.type);
    sha(h, "switchFlags", snap.switchLayer.flags);
    sha(h, "switchDelay", snap.switchLayer.delay);
    h.update(`|switchOpen ${[...new Set(snap.switchOpen ?? [])].sort((a, b) => a - b).join(",")}|`);
  }
  h.update(`|tuning ${tuningLine(TUNING)}|`);

  if (snap.zoneTuning !== undefined) {
    for (const zone of [...snap.zoneTuning.keys()].sort((a, b) => a - b)) h.update(`|zone ${zone} ${tuningLine(snap.zoneTuning.get(zone) as unknown as Record<string, number>)}|`);
  }
  if (kind === "race") h.update("|kind race|");
  if (kind === "duo") h.update("|kind duo|");

  const mark = entitiesMarkOf(col);
  if (mark !== null) h.update(mark);

  const rules = rulesMarkOf(col, kind);
  if (rules !== null) h.update(rules);

  const fixes = fixesMarkOf(col, kind);
  if (fixes !== null) h.update(fixes);
  h.update(`|file ${mapSha256 ?? "-"}`);
  return h.digest("hex").slice(0, 32);
}

export function soloKeyOf(col: Collision): string {
  return createHash("sha256").update(`solo-race|${mapKeyOf(col, null, "race")}`).digest("hex").slice(0, 32);
}

export function rulesMarkOf(col: Collision, kind: RecordKind): string | null {
  if (kind === "duo") return null;
  const diff = rulesDiffOf(col.rules, SOLO_RULE_FIELDS);
  return diff === "" ? null : `|rules ${RULES_VERSION} ${diff}|`;
}

export function fixesMarkOf(col: Collision, kind: RecordKind): string | null {
  if (kind === "duo") return null;
  const words: string[] = [];
  const n = col.width * col.height;

  if (pickupsOf(col).list.some((p) => p.layer === 2)) words.push("swpickups");
  let bounce = false;
  for (let z = 0; z < TUNE_ZONE_COUNT && !bounce; z++) if (Math.min(1, Math.fround(col.tuningOfZone(z).groundElasticityY)) > 0) bounce = true;
  if (bounce) words.push("bounce");

  const snap = col.snapshot();
  if (weaponTeleTiles(col, snap.tiles, snap.front?.index, 1) > 0) words.push("weapontele");

  if (telegunInPlay(col)) words.push("telegun");
  if (col.hasTele()) {
    for (let i = 0; i < n; i++) {
      const t = col.teleTypeAtIndex(i);
      if ((t === TILE_TELECHECKIN || t === TILE_TELECHECKINEVIL) && col.teleNumberAtIndex(i) === 0) {
        words.push("checkin0");
        break;
      }
    }
  }
  return words.length === 0 ? null : `|fixes ${FIXES_VERSION} ${words.join(" ")}|`;
}

export function rulesRefusal(col: Collision, kind: RecordKind): string | null {
  if (kind === "duo" && col.rules.soloServer) return "sv_solo_server: on this map's server every player is in a team of his own, the two tees never touch";
  return null;
}

export function entitiesMarkOf(col: Collision): string | null {
  const clock = clockworkOf(col);
  if (clock === null && !col.hasHookTele) return null;
  const draggers = clock === null || clock.draggers.length === 0 ? "" : ` draggers ${clock.draggers.length}`;

  const moving = clock === null || clock.pickupSliders.size === 0 ? "" : ` movingpickups ${clock.pickupSliders.size}`;

  const guns =
    clock === null || clock.guns.length === 0
      ? ""
      : ` guns ${clock.guns.length}${clock.plasmaReach !== PLASMA_REACH ? ` reach ${clock.plasmaReach}` : ""}${clock.plasmaRate !== PLASMA_RATE ? ` rate ${clock.plasmaRate}` : ""}`;
  return `|entities ${ENTITIES_VERSION} lights ${clock?.lights.length ?? 0} bullets ${clock?.bullets.length ?? 0} hooktele ${col.hasHookTele ? 1 : 0} base ${clockBaseWord(col, clock)}${draggers}${moving}${guns}|`;
}

function clockBaseWord(col: Collision, clock: ReturnType<typeof clockworkOf>): string {
  if (clock === null) return "0";
  if (clock.steady && clock.base >= LIGHT_EVAL_TICKS) return "steady";
  if (clock.bullets.length === 0 && clock.base > 0) {
    const p = clockPeriodOf(col);
    if (p.kind === "periodic" && clock.base >= p.from) return "periodic";
  }
  return String(clock.base);
}

export function clockBaseMismatch(sol: Pick<MapSolution, "clockBase">, col: Collision): string | null {
  const clock = clockworkOf(col);
  if (clock === null) return null;
  const base = sol.clockBase ?? 0;
  if (base === clock.base || (clock.steady && base >= LIGHT_EVAL_TICKS && clock.base >= LIGHT_EVAL_TICKS)) return null;
  if (!clock.steady && clock.bullets.length === 0 && clockAlike(col, base, clock.base)) return null;
  return `a route of clock base ${base}, this map's is ${clock.base}`;
}

export function clockOutMismatch(sol: Pick<MapSolution, "clockOut">, col: Collision, full: boolean): string | null {
  if (sol.clockOut === undefined || !clockDependent(col)) return null;
  if (sol.clockOut && full) return "a route searched with the clockwork left out, which is no route of the server's clock";
  if (!sol.clockOut && !full) return "a route searched with the whole clockwork, and this one leaves the clockwork out";
  return null;
}

export function raceCourseHash(course: Course): string {
  const h = createHash("sha256");
  h.update(`race-course|${course.path.length}|`);
  h.update(Int32Array.from(course.path));
  h.update(`|cuts ${(course.cuts ?? []).join(",")}|start ${course.startLine}`);
  if (course.checks !== undefined) h.update(`|checks ${course.checks.join(",")}`);

  if (course.legs !== undefined) h.update(`|legs ${course.legs}`);

  if (course.lift === true) h.update("|lift");

  if (course.shape !== undefined) h.update(`|shape ${course.shape}`);

  return h.digest("hex").slice(0, 32);
}

export function goresCourseHash(course: Course): string {
  const h = createHash("sha256");
  h.update(`gores-course|${course.path.length}|`);
  h.update(Int32Array.from(course.path));
  return h.digest("hex").slice(0, 32);
}

export function goresCourseMismatch(sol: Pick<MapSolution, "courseHash">, course: Course): string | null {
  if (sol.courseHash !== undefined) return sol.courseHash === goresCourseHash(course) ? null : `a gores solution of another course (hash ${sol.courseHash}, this course's ${goresCourseHash(course)})`;
  return course.moved === true ? "a gores solution with no course hash, and this course is not the path it had before the stoppers and the start tiles" : null;
}

export function solutionFires(sol: Pick<MapSolution, "sections">): boolean {
  if (!Array.isArray(sol.sections)) return false;
  for (const s of sol.sections) {
    const codes: unknown = (s as { codes?: unknown } | null)?.codes;
    if (!Array.isArray(codes)) continue;
    for (const c of codes) if (typeof c === "number" && c >= 0 && (c & FIRE_FLAG) !== 0) return true;
  }
  return false;
}

export function shotsRefusal(sol: Pick<MapSolution, "sections" | "shots">): string | null {
  if ((sol.shots ?? 0) >= SHOTS_VERSION || !solutionFires(sol)) return null;
  return "a route that fires, solved before the server's float shots (physics audit F2, SHOTS_VERSION): solved again";
}

export function solutionMismatch(sol: MapSolution, source: CourseSource): string | null {
  const shots = shotsRefusal(sol);
  if (shots !== null) return shots;

  const recipe = solutionRecipe(sol, source.course.width * source.course.height);
  if (recipe !== null && "why" in recipe) return `a route with a course recipe that is refused (${recipe.why})`;
  const have = sol.kind ?? "gores";
  const want = source.kind ?? "gores";
  if (have !== want) return `a ${have} solution, and the source is ${want}`;
  if (want === "race" && sol.courseHash !== raceCourseHash(source.course)) return `a race solution of another course (${courseHashError(sol, source.course)})`;
  if (want === "gores") return goresCourseMismatch(sol, source.course);
  return null;
}

export function solutionFits(sol: MapSolution, source: CourseSource): boolean {
  return solutionMismatch(sol, source) === null;
}

export function duoMismatch(sol: Pick<DuoSolution, "courseHash">, source: CourseSource): string | null {
  if (source.kind !== "race") return `a duo solution, and the source is ${source.kind ?? "gores"}`;
  if (sol.courseHash !== raceCourseHash(source.course)) return `a duo solution of another course (${courseHashError(sol, source.course)})`;
  return null;
}

export function courseHashError(sol: Pick<MapSolution | DuoSolution, "courseHash">, course: Course): string {
  return sol.courseHash === undefined ? "it carries no course hash" : `hash ${sol.courseHash}, this course's ${raceCourseHash(course)}`;
}

export const JOIN_POS_PX = 0.5;
export const JOIN_VEL_PX = 0.05;

export function stateGap(a: Float64Array, b: Float64Array): { pos: number; vel: number } {
  return { pos: Math.hypot(a[FLAT_POS_X] - b[FLAT_POS_X], a[FLAT_POS_Y] - b[FLAT_POS_Y]), vel: Math.hypot(a[FLAT_VEL_X] - b[FLAT_VEL_X], a[FLAT_VEL_Y] - b[FLAT_VEL_Y]) };
}

const gapText = (g: { pos: number; vel: number }): string => `${g.pos.toFixed(3)} px and ${g.vel.toFixed(4)} px/tick`;

export const joined = (a: SolvedSection, b: SolvedSection): boolean => b.from === a.to;

export function preNinjaStrideOf(col: Collision): number {
  const at = ninjaFlatOffsetOf(col);
  return at < 0 ? -1 : col.hasSwitch ? at : FLAT_STRIDE;
}

export function isPreNinjaRoute(col: Collision, secs: readonly { startState: Float64Array; endState: Float64Array }[], tees: 1 | 2): boolean {
  const old = preNinjaStrideOf(col);
  return old >= 0 && secs.length > 0 && secs.every((x) => x.startState.length === tees * old && x.endState.length === tees * old);
}

export function liftPreNinjaState(col: Collision, st: Float64Array, tees: 1 | 2): Float64Array {
  const old = preNinjaStrideOf(col);
  const S = flatStrideOf(col);
  const out = new Float64Array(tees * S);
  for (let t = 0; t < tees; t++) out.set(st.subarray(t * old, (t + 1) * old), t * S);
  return out;
}

export function holdsPreNinjaState(col: Collision, full: Float64Array, old: Float64Array, tees: 1 | 2): boolean {
  const o = preNinjaStrideOf(col);
  const S = flatStrideOf(col);
  for (let t = 0; t < tees; t++) for (let j = 0; j < o; j++) if (full[t * S + j] !== old[t * o + j]) return false;
  return true;
}

export function sectionsWithStates<T extends { startState: Float64Array; endState: Float64Array }>(secs: readonly T[], states: Float64Array, gateAt: readonly number[], S: number): T[] {
  return secs.map((sec, i) => {
    const from = i === 0 ? 0 : gateAt[i - 1];
    return { ...sec, startState: states.slice(from * S, (from + 1) * S), endState: states.slice(gateAt[i] * S, (gateAt[i] + 1) * S) };
  });
}

export function stitch(col: Collision, sol: MapSolution, first?: Float64Array, live = false): Stitched {
  const secs = sol.sections;
  const sim = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true, liveClock: live });
  sim.addTee(0, { x: 0, y: 0 });
  const S = sim.flatStride;
  const older = isPreNinjaRoute(col, secs, 1);

  if (!older) for (const [i, sec] of secs.entries()) if (sec.startState.length !== S || sec.endState.length !== S) throw new Error(`stitch: section ${i} (idx ${sec.idx}) has states of ${sec.startState.length} and ${sec.endState.length} numbers, this map's take ${S}`);
  if (older) for (let i = 1; i < secs.length; i++) if (!joined(secs[i - 1], secs[i])) throw new Error(`stitch: section ${i} (idx ${secs[i].idx}) does not begin where section ${i - 1} ends, and its states are of a route stored before the ninja was simulated`);
  let carry: Float64Array | null = null;
  const replays = secs.map((sec, i) => {
    const from = !older ? sec.startState : carry !== null ? carry : first !== undefined && first.length === S ? first : liftPreNinjaState(col, sec.startState, 1);
    const r = replayProgram(sim, from, sec.codes, sec.edgeTicks);
    if (r.ticks !== sec.ticks) throw new Error(`stitch: section ${i} (idx ${sec.idx}) replays ${r.ticks} ticks, it says ${sec.ticks}`);

    if (i + 1 < secs.length && sim.plasmaOverflow()) throw new Error(`stitch: section ${i} (idx ${sec.idx}) ends with more plasma bullets in flight than its state keeps`);
    const end = r.states.subarray(r.ticks * S, (r.ticks + 1) * S);
    const g = stateGap(end, sec.endState);
    if (g.pos > JOIN_POS_PX || g.vel > JOIN_VEL_PX) throw new Error(`stitch: section ${i} (idx ${sec.idx}) replays to a state ${gapText(g)} from the end it stored`);
    carry = older ? end.slice() : null;
    return r;
  });

  const endOverflow = secs.length > 0 && sim.plasmaOverflow();
  for (let i = 0; i + 1 < secs.length; i++) {
    if (!joined(secs[i], secs[i + 1])) continue;
    const g = stateGap(secs[i].endState, secs[i + 1].startState);
    if (g.pos > JOIN_POS_PX || g.vel > JOIN_VEL_PX) throw new Error(`stitch: section ${i + 1} (idx ${secs[i + 1].idx}) starts ${gapText(g)} from where section ${i} ends`);
  }
  const total = replays.reduce((a, r) => a + r.ticks, 0);
  const inputs: PlayerInput[] = [];
  const states = new Float64Array(secs.length === 0 ? 0 : (total + 1) * S);
  const sectionAt = new Int32Array(total);
  const gateAt: number[] = [];
  let at = 0;
  for (let i = 0; i < replays.length; i++) {
    const r = replays[i];

    if (i === 0) states.set(r.states.subarray(0, S), 0);
    states.set(r.states.subarray(S), (at + 1) * S);
    for (const inp of r.inputs) inputs.push(inp);
    sectionAt.fill(i, at, at + r.ticks);
    at += r.ticks;
    gateAt.push(at);
  }
  return { inputs, states, sectionAt, gateAt, ...(endOverflow ? { endOverflow: true } : {}) };
}

export function soloWorld(col: Collision): SimWorld {
  const sim = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true, liveClock: true });
  sim.addTee(0, { x: 0, y: 0 });
  return sim;
}

export function programInputs(solo: SimWorld, start: Float64Array, codes: readonly number[], edgeTicks: readonly number[]): PlayerInput[] {
  return replayProgram(solo, start, codes, edgeTicks).inputs;
}

export function duoTapesOf(sim: SimWorld, solo: SimWorld, sec: Pick<DuoSection, "mode" | "ticks" | "startState" | "solo" | "joint" | "tape">, flags: number): [PlayerInput[], PlayerInput[]] {
  const S = sim.flatStride;
  const fit = (tape: PlayerInput[]): PlayerInput[] => {
    const out = tape.slice(0, sec.ticks);
    while (out.length < sec.ticks) out.push(emptyInput());
    return out;
  };
  if (sec.mode === "tape") {
    if (sec.tape === undefined) throw new Error("a tape section without its runs");
    return [tapeInputsOf(sec.tape.runs[0], sec.ticks), tapeInputsOf(sec.tape.runs[1], sec.ticks)];
  }
  if (sec.mode !== "joint" && sec.mode !== "solo" && sec.mode !== "seq") throw new Error(`a section of mode ${String(sec.mode)}`);
  if (sec.mode === "joint") {
    if (sec.joint === undefined) throw new Error("a joint section without its macros");
    const r = replayJoint(sim, sec.startState, sec.joint.codes, sec.joint.stepTicks, sec.ticks, flags);
    if (r.ticks !== sec.ticks) throw new Error(`the joint macros play ${r.ticks} ticks, the section says ${sec.ticks}`);
    return [fit(r.inputs[0]), fit(r.inputs[1])];
  }
  if (sec.solo === undefined) throw new Error("a solo section without its programs");
  const [p0, p1] = sec.solo;
  if (p0.wait !== 0) throw new Error("tee 0 waits in a solo section");
  const tape0 = programInputs(solo, sec.startState.subarray(0, S), p0.codes, p0.edgeTicks);
  let start1 = sec.startState.subarray(S, 2 * S);
  if (p1.wait > 0) {

    const played = playTapes(sim, sec.startState, [tape0, []], p1.wait, flags);
    start1 = played.subarray(p1.wait * 2 * S + S, (p1.wait + 1) * 2 * S);
  }
  const tape1: PlayerInput[] = [];
  for (let t = 0; t < p1.wait; t++) tape1.push(emptyInput());
  for (const inp of programInputs(solo, start1, p1.codes, p1.edgeTicks)) tape1.push(inp);
  return [fit(tape0), fit(tape1)];
}

export const TAPE_RUN_KEYS = ["direction", "jump", "hook", "targetX", "targetY", "fire", "wantedWeapon"] as const;
export function tapeRunsOf(tape: readonly PlayerInput[]): number[][] {
  const runs: number[][] = [];
  for (const inp of tape) {
    const keys = TAPE_RUN_KEYS.map((k) => inp[k]);
    const last = runs[runs.length - 1];
    if (last !== undefined && keys.every((v, j) => v === last[j + 1])) last[0]++;
    else runs.push([1, ...keys]);
  }
  return runs;
}

export function tapeInputsOf(runs: readonly (readonly number[])[], ticks: number): PlayerInput[] {
  const out: PlayerInput[] = [];
  for (const r of runs) {
    if (r.length !== 1 + TAPE_RUN_KEYS.length || !(r[0] >= 1)) throw new Error("a tape run of another shape");
    for (let t = 0; t < r[0]; t++) {
      const inp = emptyInput();
      TAPE_RUN_KEYS.forEach((k, j) => {
        inp[k] = r[j + 1];
      });
      out.push(inp);
    }
  }
  if (out.length !== ticks) throw new Error(`the tape's runs play ${out.length} ticks, the section says ${ticks}`);
  return out;
}

export class DuoStitchError extends Error {
  section: number;
  constructor(section: number, message: string) {
    super(message);
    this.section = section;
  }
}

export type DuoStitched = {

  tapes: [PlayerInput[], PlayerInput[]];
  sectionTapes: [PlayerInput[], PlayerInput[]][];

  states: Float64Array;

  sectionAt: Int32Array;
  gateAt: number[];

  deaths: { tee: 0 | 1; tick: number; respawned: boolean }[];

  flags: number[];

  endOverflow?: boolean;
};

export function duoStitch(col: Collision, sol: DuoSolution, startFlags?: number, checkDeaths = true): DuoStitched {
  const sim = duoWorld(col);
  const solo = soloWorld(col);
  const S = sim.flatStride;
  const secs = sol.sections;
  if (sol.order !== "tee1First") throw new DuoStitchError(-1, `a route for the tick order ${String(sol.order)}`);

  const total = secs.reduce((a, s) => a + s.ticks, 0);
  if (!(total <= MAX_DUO_ROUTE_TICKS)) throw new DuoStitchError(-1, `stitch: a duo route of ${total} ticks (the longest is ${MAX_DUO_ROUTE_TICKS})`);
  if (!((total + 1) * 2 * S * 8 <= MAX_DUO_ROUTE_BYTES)) throw new DuoStitchError(-1, `stitch: the states of a duo route of ${total} ticks take ${(((total + 1) * 2 * S * 8) / 1048576).toFixed(0)} MB (the most is ${MAX_DUO_ROUTE_BYTES / 1048576})`);

  const older = isPreNinjaRoute(col, secs, 2);
  for (const [i, sec] of secs.entries()) {
    if (!older && (sec.startState.length !== 2 * S || sec.endState.length !== 2 * S)) throw new DuoStitchError(i, `stitch: duo section ${i} has states of ${sec.startState.length} and ${sec.endState.length} numbers, this map's take ${2 * S}`);
    if (i > 0) {
      const prev = secs[i - 1].endState;
      for (let j = 0; j < prev.length; j++) if (!(sec.startState[j] === prev[j])) throw new DuoStitchError(i, `stitch: duo section ${i} starts in another state than section ${i - 1} ends in (number ${j})`);
    }
  }
  const replayFrom = (startFlags: number): DuoStitched => {
    const tapes: [PlayerInput[], PlayerInput[]] = [[], []];
    const sectionTapes: [PlayerInput[], PlayerInput[]][] = [];
    const states = new Float64Array(secs.length === 0 ? 0 : (total + 1) * 2 * S);
    const sectionAt = new Int32Array(total);
    const gateAt: number[] = [];
    const flags: number[] = [startFlags];
    let at = 0;
    let carry: Float64Array | null = null;
    for (const [i, sec] of secs.entries()) {
      const from = !older ? sec.startState : carry !== null ? carry : liftPreNinjaState(col, sec.startState, 2);
      let tape: [PlayerInput[], PlayerInput[]];
      try {
        tape = duoTapesOf(sim, solo, older ? { ...sec, startState: from } : sec, flags[i]);
      } catch (err) {
        throw new DuoStitchError(i, `stitch: duo section ${i}: ${err instanceof Error ? err.message : String(err)}`);
      }
      const played = playTapes(sim, from, tape, sec.ticks, flags[i]);

      if (i + 1 < secs.length && sim.plasmaOverflow()) throw new DuoStitchError(i, `stitch: duo section ${i} ends with more plasma bullets in flight than its state keeps`);
      const end = played.subarray(sec.ticks * 2 * S, (sec.ticks + 1) * 2 * S);
      if (older) {
        if (!holdsPreNinjaState(col, end, sec.endState, 2)) throw new DuoStitchError(i, `stitch: duo section ${i} replays to another end than it stores (a route stored before the ninja was simulated)`);
        carry = end.slice();
      } else {
        for (let j = 0; j < 2 * S; j++) if (!(end[j] === sec.endState[j])) throw new DuoStitchError(i, `stitch: duo section ${i} replays to another end than it stores (number ${j} of ${2 * S})`);
      }
      flags.push(jointFlagsOf(sim));
      if (i === 0) states.set(played.subarray(0, 2 * S), 0);
      states.set(played.subarray(2 * S), (at + 1) * 2 * S);
      for (let j = 0; j < 2; j++) for (const inp of tape[j]) tapes[j].push(inp);
      sectionTapes.push(tape);
      sectionAt.fill(i, at, at + sec.ticks);
      at += sec.ticks;
      gateAt.push(at);
    }

    const deaths = secs.length === 0 ? [] : duoDeathsOf(states, S, total);

    const over = secs.length > 0 && sim.plasmaOverflow() ? { endOverflow: true } : {};
    if (!checkDeaths) return { tapes, sectionTapes, states, sectionAt, gateAt, deaths, flags, ...over };
    const secOf = (tick: number): number => (total === 0 ? 0 : sectionAt[Math.max(0, Math.min(total - 1, tick - 1))]);
    if (sol.died === undefined) {
      if (deaths.length > 0) throw new DuoStitchError(secOf(deaths[0].tick), `stitch: tee ${deaths[0].tee} is dead after tick ${deaths[0].tick} and the record has no death`);
    } else {
      const d = deaths[0];
      if (deaths.length !== 1 || d.respawned || d.tee !== sol.died.tee || d.tick !== sol.died.tick || sol.died.tick < 1) {
        throw new DuoStitchError(deaths.length > 0 ? secOf(d.tick) : -1, `stitch: the record says tee ${sol.died.tee} dies at tick ${sol.died.tick}; the replay has ${deaths.length === 0 ? "no death" : deaths.map((x) => `tee ${x.tee} dead from tick ${x.tick}${x.respawned ? " and back" : ""}`).join(", ")}`);
      }
    }
    return { tapes, sectionTapes, states, sectionAt, gateAt, deaths, flags, ...over };
  };
  return replayFrom(startFlags ?? sol.startFlags ?? 0);
}

export const SPAWN_SETTLE_TICKS = 300;

export function spawnRest(col: Collision, pos: { x: number; y: number }, residual = true, stopAtTele = false, out?: { hidden: number }): Float64Array {
  const sim = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
  sim.addTee(0, pos);
  const idle = emptyInput();
  const S = sim.flatStride;
  const st = new Float64Array(S);
  let still = 0;
  for (let t = 0; t < SPAWN_SETTLE_TICKS; t++) {
    sim.saveFlat(0, st, 0, S);
    const x = st[FLAT_POS_X];
    const y = st[FLAT_POS_Y];
    const was = Math.hypot(st[FLAT_VEL_X], st[FLAT_VEL_Y]);
    sim.setInput(0, idle);
    sim.step();
    if (!sim.isAlive(0)) break;
    sim.saveFlat(0, st, 0, S);

    if (stopAtTele) {
      const moved = Math.hypot(st[FLAT_POS_X] - x, st[FLAT_POS_Y] - y);
      const explained = Math.max(was, Math.hypot(st[FLAT_VEL_X], st[FLAT_VEL_Y]));
      if (moved > explained + TELEPORT_PX) break;
      if (moved > explained + 16) {
        const out = col.teleAt(st[FLAT_POS_X], st[FLAT_POS_Y]).type;
        if ((out === TILE_TELEOUT || out === TILE_TELECHECKOUT) && col.teleAt(x, y).type !== out) break;
      }
    }
    still = st[FLAT_POS_X] === x && st[FLAT_POS_Y] === y && st[FLAT_VEL_X] === 0 && st[FLAT_VEL_Y] === 0 ? still + 1 : 0;
    if (still >= 2 && sim.freezeTicksOf(0) <= 0) {
      if (out !== undefined) out.hidden = sim.hiddenFlagsOf(0);
      return residual ? withRestResidual(col, sim, st) : st;
    }
  }
  if (out !== undefined) out.hidden = 0;
  return startState(col, pos, 0);
}

function withRestResidual(col: Collision, sim: SimWorld, st: Float64Array): Float64Array {
  const x = st[FLAT_POS_X];
  const y = st[FLAT_POS_Y];

  const floorAt = (dx: number): boolean =>
    col.isSolid(x + dx, y + 19) &&
    !col.isSolid(x + dx, y) &&
    !col.isAnyFreeze(x + dx, y) &&
    !col.isDeath(x + dx, y) &&
    col.teleAt(x + dx, y).type === 0 &&
    col.speedupAt(col.getMapIndex({ x: x + dx, y })) === null &&
    col.getMoveRestrictions({ x: x + dx, y }) === 0;
  const sign = floorAt(-32) && floorAt(-64) ? 1 : floorAt(32) && floorAt(64) ? -1 : 0;
  if (sign === 0) return st;
  const out = st.slice();
  out[FLAT_VEL_X] = sign / 256;

  sim.loadFlat(0, out, 0, sim.flatStride);
  sim.setInput(0, emptyInput());
  sim.step();
  const after = new Float64Array(sim.flatStride);
  sim.saveFlat(0, after, 0, sim.flatStride);
  if (!sim.isAlive(0) || sim.freezeTicksOf(0) > 0 || after[FLAT_POS_X] !== x || after[FLAT_POS_Y] !== y || after[FLAT_VEL_X] !== out[FLAT_VEL_X] || after[FLAT_VEL_Y] !== 0) return st;
  return out;
}

const SPAWN_CUT_TILES = 24;

export function cutFrom(course: Course, every: number, fromPathIndex: number): Section[] {
  const out: Section[] = [];
  let clamped = false;
  for (const sec of cutSections(course, every, 2 * every)) {
    if (sec.to <= fromPathIndex) continue;
    if (sec.from < fromPathIndex) {

      out.push({ ...sec, from: fromPathIndex, tiles: course.along[sec.to] - course.along[fromPathIndex] });
      clamped = true;
    } else out.push({ ...sec });
  }

  if (clamped && out.length > 1 && out[0].tiles < every / 2 && out[1].from === out[0].to && out[0].tele !== true && out[1].tele !== true && !(course.cuts ?? []).includes(out[0].to) && !(course.checks ?? []).includes(out[0].to)) {
    const [first, second] = out;
    out.splice(0, 2, { ...first, to: second.to, tiles: course.along[second.to] - course.along[first.from] });
  }
  return out.map((sec, idx) => ({ ...sec, idx }));
}

export const POLISH_PASSES: readonly { fieldV: number }[] = [{ fieldV: 21 }, { fieldV: 27 }];

export const GOALS_KEPT = 8;
export const GOALS_KEPT_SOLVER = 16;

export function courseStartOf(course: Course): { x: number; y: number } {
  const first = cutSections(course, SPAWN_CUT_TILES)[0] ?? { idx: 0, label: "s0", from: 0, to: course.path.length - 1, tiles: 0 };
  return { x: (course.path[first.from] % course.width) * 32 + 16, y: Math.floor(course.path[first.from] / course.width) * 32 + 16 };
}

export function withSpawnRebuilt(col: Collision, src: CourseSource): CourseSource {
  return { ...src, spawn: spawnRest(col, courseStartOf(src.course), true, src.kind === "race") };
}

export function goresSource(col: Collision, goalsKept: number = GOALS_KEPT): CourseSource | null {
  const course = courseOf(col);
  if (course === null) return null;
  const kinds = cellKinds(col);
  const goals = new Map<string, PathGoal>();

  const cut = course.cuts?.[0];
  const early = course.toFinishBefore;
  const goalOf = (sec: Section, v: number): PathGoal => {
    if (sec.tele === true || early === undefined || sec.to > (cut ?? course.startLine)) return sectionGoal(col, course, sec, kinds, v);
    const c: Course = { ...course, toFinish: early };
    if (cut === undefined || sec.to !== cut) return sectionGoal(col, c, sec, kinds, v);
    const field = Number.isFinite(c.toFinish[course.path[sec.to]]) ? courseField(c, sec.to, v) : undefined;
    return field === undefined ? { zone: startBoxesOf(col), spots: [], stop: false, pass: true } : { zone: startBoxesOf(col), spots: [], stop: false, pass: true, field };
  };
  return {
    course,
    kinds,
    cut: (every: number, fromPathIndex = 0): Section[] => cutFrom(course, every, fromPathIndex),
    goal: (sec: Section, v: number = DEFAULT_SEARCH.v): PathGoal => {

      const key = sec.tele === true ? `tele|${sec.to}` : `gate|${sec.to}|${v}`;
      let g = goals.get(key);
      if (g === undefined) {
        g = goalOf(sec, v);
        if (goals.size >= Math.max(1, goalsKept)) goals.delete(goals.keys().next().value as string);
        goals.set(key, g);
      }
      return g;
    },
    search: { gores: true },
    spawn: spawnRest(col, courseStartOf(course), true),
  };
}
