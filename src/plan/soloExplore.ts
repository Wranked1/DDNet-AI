import type { Collision } from "../core/collision.ts";
import { HOOK_FLYING, HOOK_GRABBED, HOOK_IDLE, movedVelX } from "../core/characterCore.ts";
import type { CharacterCore } from "../core/characterCore.ts";
import { WEAPON_GRENADE, WEAPON_GUN, emptyInput } from "../core/types.ts";
import { TILE_TELECHECKIN, TILE_TELECHECKINEVIL, TILE_TELEIN, TILE_TELEINEVIL } from "../core/tuning.ts";
import { FLAT_FREEZE_LEFT, FLAT_HOOK_STATE, FLAT_POS_X, FLAT_POS_Y, FLAT_PREV_X, FLAT_PREV_Y, FLAT_VEL_X, FLAT_VEL_Y } from "../core/world.ts";
import { CRIT_EARLIEST, Rng, eliteWins } from "./exploreCommon.ts";
import type { Section } from "./goresCourse.ts";
import { FREEZE_OK_TICKS, ROPE_RELEASE_TICKS, ROPE_SAVE_STEPS, behindStart, frozenDoomOn, frozenThaws, ropeHoldInput, ropeLetsGo } from "./goresJudge.ts";
import { soloWorld } from "./goresMap.ts";
import type { CourseSource } from "./goresMap.ts";
import type { Solved } from "./goresSolve.ts";
import { SAME_END_PX, SAME_END_SPEED, acceptProgram } from "./goresSolveGen.ts";
import type { SolveMany } from "./goresSolveGen.ts";
import { ARM_FLAG, DEFAULT_SEARCH, FIRE_FLAG, MACRO_TICKS, MACRO_WAIT, PathSearcher, SHOT_FLIGHT_TICKS, THROW_DIRS, decodeMacro, encodeFire, encodeMacro, fieldZeroAt, fireHeldAt, fireWeaponOf, frozenPassOn, goalReached, grounded, macroInput, replayProgram, teleportMove } from "./pathfind.ts";
import type { PathGoal, PathSearchOpts, Route, TileBox } from "./pathfind.ts";
import type { ShotsState, SimWorld } from "../core/world.ts";
import type { RecGuide } from "./recGuide.ts";

const TILE = 32;

export type SoloExploreOpts = {
  seed: number;
  maxTicks: number;

  cap: number;
  memBytes: number;

  macroP: number;
  macroMin: number;
  macroMax: number;
  repeatDecision: number;
  halfP: number;
  jumpP: number;
  anchors: number;

  fireP: number;

  rocketP: number;

  runP: number;

  minChunk: number;
  maxChunk: number;
  longShare: number;
  longChunk: number;
  repeat: number;
  anchorAimP: number;

  sample: number;
  floor: number;

  progTiles: number;
  sectionTiles: number;
  posTiles: number;

  velDirs: number;
  elites: number;
  eliteWeights: readonly number[];
  eliteSpeedMargin: number;

  windowTicks: number;

  freezeOk: number;

  freezeLure: boolean;

  teleCells: boolean;

  emptyProof: boolean;

  zoneScore: boolean;

  keep: number;
  moreTicks: number;
  soundTicks: number;

  flightTicks: number;

  unsoundCap: number;

  endPx: number;
  endSpeed: number;

  verify: boolean;
  clock: (() => number) | null;
  timeLimitMs: number;

  guide: RecGuide | null;
  guideBucket: number;
  guideDevTiles: number;

  value: ((end: Float64Array, ticks: number) => number) | null;

  delayedBlast: boolean;
};

export const SOUND_TICKS = 40;

export const MAX_VEL_DIRS = 8;

export const BATCH_EXPLORE_KEYS: readonly (keyof SoloExploreOpts)[] = ["seed", "maxTicks", "keep", "sectionTiles", "freezeOk", "guide", "value"];

export const DEFAULT_SOLO_EXPLORE: SoloExploreOpts = { seed: 1, maxTicks: 10_000_000, cap: 60_000, memBytes: 200_000_000, macroP: 0.7, macroMin: 1, macroMax: 10, repeatDecision: 0.6, halfP: 0.25, jumpP: 0.25, anchors: 8, fireP: 0.25, rocketP: 0, runP: 0, minChunk: 4, maxChunk: 32, longShare: 0.3, longChunk: 96, repeat: 0.8, anchorAimP: 0.7, sample: 16, floor: 0.02, progTiles: 1, sectionTiles: 0, posTiles: 2, velDirs: 0, elites: 3, eliteWeights: [1, 1, 1], eliteSpeedMargin: 0.5, windowTicks: Infinity, freezeOk: FREEZE_OK_TICKS, freezeLure: true, teleCells: true, emptyProof: true, zoneScore: false, keep: 4, moreTicks: 1_000_000, soundTicks: SOUND_TICKS, flightTicks: 150, unsoundCap: 6000, endPx: 24, endSpeed: 3, verify: false, clock: null, timeLimitMs: Infinity, guide: null, guideBucket: 8, guideDevTiles: 2, value: null, delayedBlast: false };

export type SoloGuide = {
  fieldAt(px: number, py: number): number;
  fieldAtWith?(px: number, py: number, open: boolean): number;
  macrosAt(st: Float64Array, off: number, out: number[]): number[];
  anchorsFrom(x: number, y: number): number[];

  farAims?(x: number, y: number): number[];
};

export type SoloEnd = { ticks: number; sound: boolean; score: number; value?: number; replay: Pick<Route, "ticks" | "codes" | "edgeTicks" | "inputs" | "states" | "freezes" | "stride">; whole?: { codes: number[]; edgeTicks: number[] } };

export type SoloCounters = { simTicks: number; chunks: number; macroChunks: number; runChunks: number; cells: number; created: number; replaced: number; dropped: number; mismatch: number; checks: number; bestScore: number; bestX: number; bestY: number; maxCells: number; maxSlots: number; keyClash: number; progBucket: number; ends: number; unsound: number; proven: number; firstEndAt: number; deaths: number; frozenOut: number; rockets: number; shotNodes: number; bestZone?: number; nearZone?: number; teleCells?: number; thawUnproven?: number; emptyProofs?: number; zoneScore?: number };
export type SoloExplored = { ends: SoloEnd[]; counters: SoloCounters };

const NO_RUN = 2;
const RUN_MIN_SPEED = 2;

const SPEED_SLOW = 4;
const SPEED_MID = 10;

const NODE_BYTES = 1500;

const EVICT_SAMPLE = 32;

const LYING_DEAD_TICKS = 10;

const WAIT_EDGE_MAX = 300;

const WAIT_SLOTS = 400;

const CHUNKS_PER_YIELD = 16;

type Node = {

  slot: number;
  ticks: number;
  parent: Node | null;

  chunk: Int32Array;
  slots: number;

  zone: number;
  flags: number;
  frozenRun: number;
  held: number;

  shots: ShotsState | null;

  crossed: boolean;
  cut: Cut | null;

  gates: number;
  takeUp: number;
  score: number;
  fast: number;
  safe: number;
  cell: Cell | null;
  crit: number;
};

type Cut = { ticks: number; codes: number[]; edgeTicks: number[]; end: Float64Array; proven: boolean; thaw: boolean };

type Cell = { key: number; kA: number; kB: number; kC: number; kD: number; el: (Node | null)[]; chosen: number; score: number; idx: number };

function appendSlots(codes: number[], edgeTicks: number[], chunk: Int32Array, slots: number, lastTicks = 2): void {
  for (let s = 0; s < slots; s++) {
    const code = chunk[2 * s];
    const tk = s === slots - 1 ? lastTicks : 2;
    const e = codes.length - 1;
    if (code === MACRO_WAIT) {
      if (e >= 0 && codes[e] === MACRO_WAIT && edgeTicks[e] + tk <= WAIT_EDGE_MAX) edgeTicks[e] += tk;
      else {
        codes.push(MACRO_WAIT);
        edgeTicks.push(tk);
      }
    } else if (chunk[2 * s + 1] === 1 || e < 0) {
      codes.push(code);
      edgeTicks.push(tk);
    } else edgeTicks[e] += tk;
  }
}

export function continuationOf(code: number): number {
  if (code < 0) return code;

  if (fireWeaponOf(code) === WEAPON_GUN) return code;
  const m = decodeMacro(code);
  return encodeMacro({ dir: m.dir, jump: 0, hook: m.hook === 2 || m.hook === 1 ? 1 : 0, ang: 0 });
}

const SOUND_KEYS: readonly (readonly [number, number])[] = [[0, 0], [-1, 0], [1, 0], [0, 1], [-1, 1], [1, 1]];
const SURVIVAL_JUMP_AT: readonly number[] = [8, 16, 24, 32, 48];

const HELD_THROW_ROLLS = 2;
export function survivalTicks(sim: SimWorld, st: Float64Array, horizon: number, rolled?: { ticks: number }, freezeOk = 0, holdFlying = false): number {
  const S = sim.flatStride;
  const col = sim.collision;
  const letGo = ropeLetsGo(st[FLAT_HOOK_STATE]);
  const held2 = holdFlying && st[FLAT_HOOK_STATE] === HOOK_FLYING ? HELD_THROW_ROLLS : 0;
  const frozen = st[FLAT_FREEZE_LEFT] > 0;
  const way = st[FLAT_VEL_X] < 0 ? -1 : st[FLAT_VEL_X] > 0 ? 1 : 0;
  const idle = emptyInput();
  const ropes = SOUND_KEYS.length + SURVIVAL_JUMP_AT.length;
  const wait = freezeOk > 0;
  let best = 0;
  for (let p = 0; p < ropes + ROPE_SAVE_STEPS + held2 && best < horizon; p++) {

    if (p > 0 && frozen) break;
    sim.loadFlat(0, st, 0, S);
    if (sim.entityCount() > 0) sim.clearEntities();
    sim.clearInputEdges(0);
    const saves = p >= ropes && p < ropes + ROPE_SAVE_STEPS;
    const held = p < SOUND_KEYS.length ? { ...idle, direction: SOUND_KEYS[p][0], jump: SOUND_KEYS[p][1] } : p < ropes ? { ...idle, direction: way } : saves ? ropeHoldInput(p - ropes) : { ...idle, hook: 1, direction: p === ropes + ROPE_SAVE_STEPS ? way : 0 };
    const jumpAt = p >= SOUND_KEYS.length && p < ropes ? SURVIVAL_JUMP_AT[p - SOUND_KEYS.length] : -1;
    const jumping = { ...held, jump: 1 };
    let px = st[FLAT_POS_X];
    let py = st[FLAT_POS_Y];
    let pvx = st[FLAT_VEL_X];
    let pvy = st[FLAT_VEL_Y];
    let t = 0;

    let frozenRun = 0;
    let still = 0;
    let freeAt = 0;
    let lost = false;
    for (; t < horizon || (wait && sim.freezeTicksOf(0) > 0); t++) {
      sim.setInput(0, saves && letGo && t < ROPE_RELEASE_TICKS ? idle : jumpAt >= 0 && t >= jumpAt ? jumping : held);
      sim.step();
      if (rolled !== undefined) rolled.ticks++;
      const c = sim.coreOf(0);
      if (!sim.isAlive(0) || c === undefined || teleportMove(col, px, py, c.pos.x, c.pos.y, pvx, pvy, c.vel.x, c.vel.y)) {
        lost = true;
        break;
      }
      px = c.pos.x;
      py = c.pos.y;
      pvx = c.vel.x;
      pvy = c.vel.y;
      if (sim.freezeTicksOf(0) <= 0) {
        frozenRun = 0;
        still = 0;
        continue;
      }
      if (!wait) {
        if (frozen) continue;
        lost = true;
        break;
      }
      if (frozenRun === 0) freeAt = t;
      frozenRun++;
      still = Math.abs(c.vel.x) < 0.3 && Math.abs(c.vel.y) < 0.6 && col.isAnyFreeze(c.pos.x, c.pos.y) ? still + 1 : 0;
      if (frozenRun > freezeOk || still > LYING_DEAD_TICKS || sim.isDeepFrozen(0)) {
        t = freeAt;
        lost = true;
        break;
      }
    }
    if (frozen) return !lost && t >= horizon && sim.freezeTicksOf(0) <= 0 ? horizon : 0;
    const lived = Math.min(t, horizon);
    if (lived > best) best = lived;
  }
  return best;
}
export function soundState(sim: SimWorld, st: Float64Array, ticks: number = SOUND_TICKS, rolled?: { ticks: number }, freezeOk = 0, holdFlying = false): boolean {
  return survivalTicks(sim, st, ticks, rolled, freezeOk, holdFlying) >= ticks;
}

export function unsoundCapped(cap: number, look: boolean, nSound: number, unsound: number): boolean {
  return !look && cap > 0 && nSound === 0 && unsound >= cap;
}

export class SoloEndBook {
  readonly ends: (SoloEnd & { end: Float64Array })[] = [];

  nSound = 0;
  unsound = 0;
  readonly proven: number;
  private readonly keep: number;
  private readonly soundTicks: number;
  private readonly endPx: number;
  private readonly endSpeed: number;
  private readonly scoreEnd: (end: Float64Array) => number;
  private readonly counters: SoloCounters;
  private readonly value: ((end: Float64Array, ticks: number) => number) | null;
  constructor(keep: number, soundTicks: number, flight: number, endPx: number, endSpeed: number, scoreEnd: (end: Float64Array) => number, counters: SoloCounters, value: ((end: Float64Array, ticks: number) => number) | null = null) {
    this.keep = keep;
    this.soundTicks = soundTicks;
    this.proven = flight + 1;
    this.endPx = endPx;
    this.endSpeed = endSpeed;
    this.scoreEnd = scoreEnd;
    this.counters = counters;
    this.value = value;
  }

  private better(a: { score: number; ticks: number; value?: number }, b: { score: number; ticks: number; value?: number }): boolean {
    if (this.value !== null) {
      const ta = a.score >= this.proven ? 2 : a.score >= this.soundTicks ? 1 : 0;
      const tb = b.score >= this.proven ? 2 : b.score >= this.soundTicks ? 1 : 0;
      if (ta !== tb) return ta > tb;
      const va = a.value ?? 0;
      const vb = b.value ?? 0;
      if (va !== vb) return va < vb;
      if (a.score !== b.score) return a.score > b.score;
      return a.ticks < b.ticks;
    }
    if (a.score !== b.score) return a.score > b.score;
    const va = a.value ?? 0;
    const vb = b.value ?? 0;
    return va < vb || (va === vb && a.ticks < b.ticks);
  }

  private dropWorst(sound: boolean): void {
    const ends = this.ends;
    let worst = -1;
    for (let i = 0; i < ends.length; i++) if (ends[i].sound === sound && (worst < 0 || this.better(ends[worst], ends[i]))) worst = i;
    ends.splice(worst, 1);
  }

  sameAs(end: Float64Array, px: number, speed: number, sound: boolean | null): number {
    return this.ends.findIndex((e) => (sound === null || e.sound === sound) && Math.hypot(e.end[FLAT_POS_X] - end[FLAT_POS_X], e.end[FLAT_POS_Y] - end[FLAT_POS_Y]) < px && Math.hypot(e.end[FLAT_VEL_X] - end[FLAT_VEL_X], e.end[FLAT_VEL_Y] - end[FLAT_VEL_Y]) < speed);
  }

  record(ticks: number, r: SoloEnd["replay"], end: Float64Array, proven: boolean, whole?: SoloEnd["whole"]): void {
    const ends = this.ends;
    const counters = this.counters;
    const PROVEN = this.proven;

    const value = this.value === null ? undefined : this.value(end, ticks);
    const twin = this.sameAs(end, SAME_END_PX, SAME_END_SPEED, null);
    if (twin >= 0 && !(proven && ends[twin].score < PROVEN)) {
      if (!proven && ends[twin].score >= PROVEN) return;

      const held = ends[twin];
      if (value === undefined ? held.ticks > ticks : this.better({ score: held.score, value, ticks }, held)) ends[twin] = { ticks, sound: held.sound, score: held.score, ...(value !== undefined ? { value } : {}), replay: r, end, ...(proven && whole !== undefined ? { whole } : {}) };
      return;
    }

    if (twin >= 0) {
      if (ends[twin].sound) this.nSound--;
      else this.unsound--;
      ends.splice(twin, 1);
    }
    const score = proven ? PROVEN : this.scoreEnd(end);
    const sound = score >= this.soundTicks;
    if (!sound) counters.unsound++;
    if (proven) counters.proven++;
    const cand = { ticks, sound, score, ...(value !== undefined ? { value } : {}), replay: r, end, ...(proven && whole !== undefined ? { whole } : {}) };

    const near = this.sameAs(end, this.endPx, this.endSpeed, sound);
    if (near >= 0) {
      if (this.better(cand, ends[near])) ends[near] = cand;
      return;
    }
    ends.push(cand);
    counters.ends++;
    if (sound) {
      if (counters.firstEndAt < 0) counters.firstEndAt = counters.simTicks;
      if (++this.nSound > Math.max(1, this.keep)) {
        this.dropWorst(true);
        this.nSound--;
      }
    } else if (++this.unsound > Math.max(1, this.keep)) {
      this.dropWorst(false);
      this.unsound--;
    }
  }
}

export function pendingTeleport(col: Collision, px: number, py: number, x: number, y: number, out: number[]): boolean {
  const idx = col.getMapIndices({ x: px, y: py }, { x, y }, out);

  const here = col.getMapIndex({ x, y });
  if (here >= 0) idx.push(here);
  for (const i of idx) {
    const t = col.teleTypeAtIndex(i);
    if (t === TILE_TELECHECKIN || t === TILE_TELECHECKINEVIL) return true;
    if ((t === TILE_TELEIN || t === TILE_TELEINEVIL) && col.teleNumberAtIndex(i) !== 0 && col.teleOutsFor(col.teleNumberAtIndex(i)).length > 0) return true;
  }
  return false;
}
const zoneSaid = (d: number | undefined): string => (d === undefined || !Number.isFinite(d) ? "no state stored" : d === 0 ? "in the gate's zone" : `${d} tile${d === 1 ? "" : "s"} from the gate's zone`);

export function* exploreSoloGen(col: Collision, start: Float64Array, goal: PathGoal, guide: SoloGuide, opts: Partial<SoloExploreOpts> = {}, own: PathGoal | null = null, between: readonly PathGoal[] = []): Generator<number, SoloExplored, void> {
  const o: SoloExploreOpts = { ...DEFAULT_SOLO_EXPLORE, ...opts };

  const velDirs = o.velDirs > 0 ? Math.min(MAX_VEL_DIRS, Math.floor(o.velDirs)) : 0;
  const counters: SoloCounters = { simTicks: 0, chunks: 0, macroChunks: 0, runChunks: 0, cells: 0, created: 0, replaced: 0, dropped: 0, mismatch: 0, checks: 0, bestScore: 0, bestX: 0, bestY: 0, maxCells: 0, maxSlots: 0, keyClash: 0, progBucket: 0, ends: 0, unsound: 0, proven: 0, firstEndAt: -1, deaths: 0, frozenOut: 0, rockets: 0, shotNodes: 0, bestZone: Infinity, nearZone: Infinity, teleCells: 0 };
  if (o.maxTicks <= 0) return { ends: [], counters };
  const w: SimWorld = soloWorld(col);
  const replayW: SimWorld = soloWorld(col);
  const soundW: SimWorld = soloWorld(col);
  const S = w.flatStride;
  const core = w.coreOf(0) as CharacterCore;
  const buf = new Float64Array(S);
  const rng = new Rng(o.seed);
  const t0 = o.clock === null ? 0 : o.clock();
  const inp = emptyInput();
  const cap = Math.max(2, Math.min(o.cap, Math.floor(o.memBytes / (S * 8 + NODE_BYTES))));
  const pool = new Float64Array(cap * S);
  const free: number[] = [];
  let fresh = 0;

  const loadStart = (): void => {
    w.loadFlat(0, start, 0, S);
    if (w.entityCount() > 0) w.clearEntities();
    w.clearInputEdges(0);
  };
  loadStart();

  const openDoor = goal.fieldOpen?.door ?? -1;
  const fieldAt = (x: number, y: number): number => (openDoor >= 0 && guide.fieldAtWith !== undefined ? guide.fieldAtWith(x, y, !w.switchActive(0, openDoor)) : guide.fieldAt(x, y));
  const fAt0 = fieldAt(core.pos.x, core.pos.y);
  const f0 = Number.isFinite(fAt0) ? fAt0 : 2000;

  const ticksPerTile = o.sectionTiles > 0 ? Math.max(1, Math.min(24, f0 / o.sectionTiles)) : TILE / DEFAULT_SEARCH.v;
  const progMul = 1 / (Math.max(0.25, o.progTiles) * ticksPerTile);
  const posMul = o.posTiles > 0 ? 1 / (TILE * o.posTiles) : 0;
  counters.progBucket = o.progTiles * ticksPerTile;

  let curF = fAt0;

  const recGuide = o.guide;
  let gNow = 0;
  let gDev = 0;
  const guideScale = recGuide === null ? 0 : f0 / Math.max(1, recGuide.ticks + 1);

  const groundedNow = (): boolean => col.isSolid(core.pos.x + 14, core.pos.y + 19) || col.isSolid(core.pos.x - 14, core.pos.y + 19);
  const lyingNow = (): boolean => Math.abs(core.vel.x) < 0.3 && Math.abs(core.vel.y) < 0.6 && (col.isAnyFreeze(core.pos.x, core.pos.y) || w.isDeepFrozen(0));

  const preferDir = (): number => {
    const l = fieldAt(core.pos.x - TILE, core.pos.y);
    const r = fieldAt(core.pos.x + TILE, core.pos.y);
    if (!Number.isFinite(l) && !Number.isFinite(r)) return 0;
    if (!Number.isFinite(r)) return -1;
    if (!Number.isFinite(l)) return 1;
    return l < r ? -1 : r < l ? 1 : 0;
  };

  let keyA = 0;
  let keyB = 0;
  let keyC = 0;
  let keyD = 0;
  const bucket = (v: number): number => (v < -16384 ? 0 : v > 16383 ? 32767 : v + 16384);
  const cellKey = (): number => {
    const frozen = w.freezeTicksOf(0) > 0;
    const mode = !frozen ? 0 : col.isAnyFreeze(core.pos.x, core.pos.y) ? 2 : 1;
    const hs = core.hookState;
    const hook = hs === HOOK_GRABBED ? 2 : hs === HOOK_FLYING ? 1 : 0;
    const v = Math.hypot(core.vel.x, core.vel.y);
    const speed = v < SPEED_SLOW ? 0 : v < SPEED_MID ? 1 : 2;
    keyA = Number.isFinite(curF) ? Math.max(0, Math.min(65534, Math.floor(curF * progMul))) : 65535;
    const dir = velDirs > 0 && speed > 0 ? 1 + Math.min(velDirs - 1, Math.floor((Math.atan2(core.vel.y, core.vel.x) + Math.PI) * (velDirs / (2 * Math.PI)))) : 0;
    keyB = mode + 3 * (groundedNow() ? 1 : 0) + 6 * hook + 18 * speed + 54 * ((core.jumped & 2) === 0 ? 1 : 0) + 108 * dir + 972 * (crossed ? 1 : 0);
    if (recGuide !== null) {

      gNow = recGuide.rate(core.pos.x, core.pos.y, movedVelX(core.vel.x, core.vel.y, core.tuning), core.vel.y, 0, 0, 0, 0);
      gDev = recGuide.dev;
      keyB += 2048 * (Math.min(4095, Math.floor(gNow / o.guideBucket)) + 4096 * (gNow > 0 ? Math.min(15, Math.floor(gDev / o.guideDevTiles)) : 0));
    }
    keyC = posMul > 0 ? bucket(Math.floor(core.pos.x * posMul)) | (bucket(Math.floor(core.pos.y * posMul)) << 15) : 0;

    if (o.delayedBlast && w.liveShotCount() > 0) keyC |= 1 << 30;
    keyD = (w.weaponBitsOf(0) & 63) | (core.jetpack ? 64 : 0) | (core.endlessJump ? 128 : 0) | ((w.activeWeaponOf(0) & 7) << 8) | (w.reloadOf(0) > 0 ? 2048 : 0) | ((w.switchSignature(0) & 0xfffff) << 12);
    let h = Math.imul(keyA, 0x9e3779b1) ^ 0x85ebca6b;
    h ^= h >>> 15;
    h = Math.imul(h ^ keyB, 0xc2b2ae35);
    h ^= h >>> 13;
    h = Math.imul(h ^ keyC, 0x27d4eb2f);
    h ^= h >>> 16;
    h = Math.imul(h ^ keyD, 0x165667b1);
    h ^= h >>> 15;
    let g = Math.imul(keyB, 0x165667b1) ^ 0x27d4eb2f;
    g ^= g >>> 15;
    g = Math.imul(g ^ keyC, 0x9e3779b1);
    g ^= g >>> 13;
    g = Math.imul(g ^ keyA, 0x85ebca6b);
    g ^= g >>> 16;
    g = Math.imul(g ^ keyD, 0xc2b2ae35);
    g ^= g >>> 13;
    return (h >>> 0) * 2097152 + (g >>> 11);
  };

  const cells = new Map<number, Cell>();
  const list: Cell[] = [];
  let slotsUsed = 0;
  let bestScore = 0;

  const teleScratch: number[] = [];
  const NONE = new Int32Array(0);

  let mFast = 0;
  let mSafe = 0;
  const eliteMetrics = (): void => {
    const gx = fieldAt(core.pos.x + 16, core.pos.y) - fieldAt(core.pos.x - 16, core.pos.y);
    const gy = fieldAt(core.pos.x, core.pos.y + 16) - fieldAt(core.pos.x, core.pos.y - 16);
    const g = Math.hypot(gx, gy);
    mFast = Number.isFinite(g) && g > 1e-9 ? -(core.vel.x * gx + core.vel.y * gy) / g : Math.hypot(core.vel.x, core.vel.y);
    mSafe = Math.round(core.pos.y - (core.vel.y < 0 ? core.vel.y * core.vel.y : 0));
  };
  const weightOf = (c: Cell): number => {
    const rel = bestScore > 0 && c.score > 0 ? c.score / bestScore : 0;
    return (o.floor + rel * rel * rel) / Math.sqrt(1 + c.chosen);
  };
  const E = Math.max(1, Math.min(3, o.elites));
  const select = (): Node => {
    let total = 0;
    const picks: Cell[] = [];
    const ws: number[] = [];
    for (let j = 0; j < o.sample; j++) {
      const c = list[rng.int(list.length)];
      const wt = weightOf(c);
      picks.push(c);
      ws.push(wt);
      total += wt;
    }
    let r = rng.next() * total;
    let cell = picks[picks.length - 1];
    for (let j = 0; j < picks.length; j++) {
      r -= ws[j];
      if (r <= 0) {
        cell = picks[j];
        break;
      }
    }
    cell.chosen++;
    if (E === 1) return cell.el[CRIT_EARLIEST] as Node;
    let sum = 0;
    for (let c = 0; c < E; c++) if (cell.el[c] !== null) sum += o.eliteWeights[c] ?? 1;
    let q = rng.next() * sum;
    let last = cell.el[CRIT_EARLIEST] as Node;
    for (let c = 0; c < E; c++) {
      const n = cell.el[c];
      if (n === null) continue;
      last = n;
      q -= o.eliteWeights[c] ?? 1;
      if (q <= 0) break;
    }
    return last;
  };

  const release = (n: Node): void => {
    if (n.slot >= 0) {
      free.push(n.slot);
      slotsUsed--;
    }
    n.slot = -1;
    n.cell = null;
    n.crit = 0;
  };

  const makeRoom = (keep: Cell | null): boolean => {
    let worst = -1;
    let ww = Infinity;
    for (let j = 0; j < EVICT_SAMPLE; j++) {
      const i = rng.int(list.length);
      if (list[i] === rootCell || list[i] === keep) continue;
      const wt = weightOf(list[i]);
      if (wt < ww) {
        ww = wt;
        worst = i;
      }
    }
    if (worst < 0) worst = list.findIndex((c) => c !== rootCell && c !== keep);
    if (worst < 0) return false;
    const c = list[worst];
    cells.delete(c.key);
    const lastCell = list.pop() as Cell;
    if (worst < list.length) {
      list[worst] = lastCell;
      lastCell.idx = worst;
    }
    for (const e of c.el) if (e !== null) release(e);
    counters.dropped++;
    return true;
  };
  let curKey = 0;

  const zoneBoxes = (own ?? goal).zone;
  const zoneTiles = (x: number, y: number, boxes: readonly TileBox[] = zoneBoxes): number => {
    const tx = Math.trunc(x / TILE);
    const ty = Math.trunc(y / TILE);
    let d = Infinity;
    for (const b of boxes) {
      const dx = tx < b.x0 ? b.x0 - tx : tx > b.x1 ? tx - b.x1 : 0;
      const dy = ty < b.y0 ? b.y0 - ty : ty > b.y1 ? ty - b.y1 : 0;
      const m = Math.max(dx, dy);
      if (m < d) d = m;
    }
    return d;
  };

  const z0 = o.zoneScore && !(f0 > 0) ? zoneTiles(start[FLAT_POS_X], start[FLAT_POS_Y]) : Infinity;
  const zoneMode = Number.isFinite(z0);
  const zFar = zoneMode && own !== null ? zoneTiles(start[FLAT_POS_X], start[FLAT_POS_Y], goal.zone) : Infinity;
  const zf0 = Number.isFinite(zFar) ? zFar : 0;
  if (zoneMode) counters.zoneScore = z0;
  const zoneProgress = (): number => {
    if (own === null || !crossed) return Math.max(0, z0 - zoneTiles(core.pos.x, core.pos.y));
    return z0 + 1 + Math.max(0, zf0 - zoneTiles(core.pos.x, core.pos.y, goal.zone));
  };

  const store = (n: Node, wins: number, old: Cell | undefined): boolean => {
    let cell: Cell;
    if (old === undefined) {
      if (slotsUsed >= cap && !makeRoom(null)) return false;
      cell = { key: curKey, kA: keyA, kB: keyB, kC: keyC, kD: keyD, el: [null, null, null], chosen: 0, score: 0, idx: list.length };
      list.push(cell);
      cells.set(cell.key, cell);
      counters.created++;
    } else {
      cell = old;
      let freed = 0;
      for (let c = 0; c < 3; c++) {
        const e = cell.el[c];
        if (e !== null && ((wins >> c) & 1) === 1 && (e.crit & ~wins) === 0 && cell.el.indexOf(e) === c) freed++;
      }
      while (slotsUsed - freed + 1 > cap) if (!makeRoom(cell)) return false;
      counters.replaced++;
    }
    for (let c = 0; c < 3; c++) {
      if (((wins >> c) & 1) === 0) continue;
      const e = cell.el[c];
      if (e !== null) {
        e.crit &= ~(1 << c);
        if (e.crit === 0) release(e);
      }
      cell.el[c] = n;
      n.crit |= 1 << c;
    }
    n.cell = cell;
    n.slot = free.length > 0 ? (free.pop() as number) : fresh++;
    slotsUsed++;
    pool.set(buf, n.slot * S);
    let top = 0;
    for (const e of cell.el) if (e !== null && e.score > top) top = e.score;
    cell.score = top;
    const zd = zoneTiles(buf[FLAT_POS_X], buf[FLAT_POS_Y]);
    if (zd < (counters.nearZone ?? Infinity)) counters.nearZone = zd;
    if (top > bestScore) {
      bestScore = top;

      counters.bestX = buf[FLAT_POS_X];
      counters.bestY = buf[FLAT_POS_Y];
      counters.bestZone = zd;
    }
    if (list.length > counters.maxCells) counters.maxCells = list.length;
    if (slotsUsed > counters.maxSlots) counters.maxSlots = slotsUsed;
    return true;
  };

  let from: Node;
  let t = 0;
  let frozenRun = 0;
  let still = 0;

  let crossed = false;
  let cut: Cut | null = null;
  let ownHit = false;

  let ownThaw = false;

  const tight = !o.emptyProof && own !== null;
  let gates = 0;
  let takeUp = 0;

  const fp = frozenPassOn();
  let passedOwn = false;
  let passedGoal = false;
  let chunk: Int32Array = NONE;
  const made: Node[] = [];
  const mkNode = (slots: number, parent: Node | null, held = 0): Node => ({ slot: -1, ticks: t, parent, chunk, slots, zone: w.tuneZoneOf(0), flags: w.hiddenFlagsOf(0), frozenRun, held, shots: o.delayedBlast && w.liveShotCount() > 0 ? (counters.shotNodes++, w.saveShots()) : null, crossed, cut, gates, takeUp, score: zoneMode ? zoneProgress() : Math.max(Number.isFinite(curF) ? Math.max(0, f0 - curF) : 0, gNow * guideScale), fast: E > 1 ? mFast : 0, safe: E > 1 ? mSafe : 0, cell: null, crit: 0 });
  const rootCell: Cell = (() => {
    w.saveFlat(0, buf, 0, S);
    curKey = cellKey();
    if (E > 1) eliteMetrics();
    const n = mkNode(0, null);
    store(n, eliteWins(undefined, 0, mFast, mSafe, o.elites, o.eliteSpeedMargin), undefined);
    return n.cell as Cell;
  })();
  const root = rootCell.el[CRIT_EARLIEST] as Node;
  from = root;

  const programOf = (n: Node, slots = 0, lastTicks = 2): { codes: number[]; edgeTicks: number[] } => {
    const chain: Node[] = [];
    for (let c: Node | null = n; c !== null; c = c.parent) chain.push(c);
    const codes: number[] = [];
    const edgeTicks: number[] = [];
    for (let j = chain.length - 1; j >= 0; j--) appendSlots(codes, edgeTicks, chain[j].chunk, chain[j].slots);
    if (slots > 0) appendSlots(codes, edgeTicks, chunk, slots, lastTicks);
    return { codes, edgeTicks };
  };

  const replayed = (p: { codes: number[]; edgeTicks: number[] }, ticks = t, end: Float64Array = buf): SoloEnd["replay"] | null => {
    const r = replayProgram(replayW, start, p.codes, p.edgeTicks);
    counters.simTicks += r.ticks;
    if (r.ticks !== ticks) return null;
    const at = r.ticks * S;
    for (let j = 0; j < S; j++) if (!(r.states[at + j] === end[j])) return null;
    return r;
  };

  const playTick = (firing: boolean, heldNow: boolean): number => {
    const wasX = core.pos.x;
    const wasY = core.pos.y;
    const wasVx = core.vel.x;
    const wasVy = core.vel.y;
    w.setInput(0, inp);
    w.step();
    t++;
    counters.simTicks++;
    if (!w.isAlive(0)) {
      counters.deaths++;
      return 1;
    }
    if (teleportMove(col, wasX, wasY, core.pos.x, core.pos.y, wasVx, wasVy, core.vel.x, core.vel.y)) return 1;
    const frozen = w.freezeTicksOf(0) > 0;
    frozenRun = frozen ? frozenRun + 1 : 0;
    if (frozen && lyingNow()) still++;
    else still = 0;
    if (frozenRun > o.freezeOk || still > LYING_DEAD_TICKS) {
      counters.frozenOut++;
      return 1;
    }
    curF = fieldAt(core.pos.x, core.pos.y);

    if (fp && frozen) {
      if (own !== null && !crossed && !passedOwn && goalReached(col, own, core.pos.x, core.pos.y, core.vel.x, false, core.vel.y)) passedOwn = true;
      if (!passedGoal && goalReached(col, goal, core.pos.x, core.pos.y, core.vel.x, false, core.vel.y)) passedGoal = true;
    }

    if ((firing && heldNow) || ((firing || o.delayedBlast) && w.liveShotCount() > 0)) return 0;

    let thawOwn = false;
    let thawGoal = false;
    if (fp && !frozen && (passedOwn || passedGoal)) {
      thawOwn = passedOwn && own !== null && fieldZeroAt(col, own, core.pos.x, core.pos.y);
      thawGoal = passedGoal && fieldZeroAt(col, goal, core.pos.x, core.pos.y);
      passedOwn = false;
      passedGoal = false;
    }

    if (own !== null && !crossed) {
      const plain = goalReached(col, own, core.pos.x, core.pos.y, core.vel.x, frozen, core.vel.y);
      if (thawOwn || plain) {
        ownHit = true;
        ownThaw = !plain;
        gates = 0;
        takeUp = t + (t & 1);
      }
    }

    if (tight && crossed && gates < between.length && t > takeUp && goalReached(col, between[gates], core.pos.x, core.pos.y, core.vel.x, frozen, core.vel.y)) {
      gates++;
      takeUp = t + (t & 1);
    }

    if (own !== null && !crossed && !ownHit) return 0;
    return thawGoal || goalReached(col, goal, core.pos.x, core.pos.y, core.vel.x, frozen, core.vel.y) ? 2 : 0;
  };

  const endPx = Math.max(SAME_END_PX, o.endPx);
  const endSpeed = Math.max(SAME_END_SPEED, o.endSpeed);

  const rolled = { ticks: 0 };
  const flight = Math.max(o.soundTicks, o.flightTicks);

  const behind = () => behindStart(col, own ?? goal, start);
  const scoreEnd = (end: Float64Array): number => {
    if (o.soundTicks <= 0) return flight;
    rolled.ticks = 0;

    const heldThrow = o.value !== null;
    const thaws = frozenDoomOn() ? frozenThaws(soundW, end, o.freezeOk, behind, rolled) : null;
    let score = 0;
    if (thaws === null) score = survivalTicks(soundW, end, flight, rolled, o.freezeOk, heldThrow);
    else for (const s of thaws) score = Math.max(score, survivalTicks(soundW, s, flight, rolled, o.freezeOk, heldThrow));
    counters.simTicks += rolled.ticks;
    return score;
  };

  const book = new SoloEndBook(o.keep, o.soundTicks, flight, endPx, endSpeed, scoreEnd, counters, o.value);
  const ends = book.ends;
  const PROVEN = book.proven;
  const recordEnd = (ticks: number, r: SoloEnd["replay"], end: Float64Array, proven: boolean, whole?: SoloEnd["whole"]): void => book.record(ticks, r, end, proven, whole);

  const onGoal = (s: number, tk: number): void => {
    if (own !== null) {

      if (cut !== null && cut.thaw) {
        if (!cut.proven) {
          cut.proven = true;
          counters.thawUnproven = (counters.thawUnproven ?? 0) + 1;
        }
        return;
      }

      if (tight && cut !== null && !cut.proven && (gates < between.length || t <= takeUp)) {
        counters.emptyProofs = (counters.emptyProofs ?? 0) + 1;
        return;
      }
      if (cut !== null && !cut.proven) {
        cut.proven = true;
        const r = replayed(cut, cut.ticks, cut.end);
        if (r === null) {
          counters.mismatch++;
          return;
        }

        recordEnd(cut.ticks, r, cut.end, true, programOf(from, s + 1, tk));
      }
      return;
    }
    w.saveFlat(0, buf, 0, S);
    const r = replayed(programOf(from, s + 1, tk));
    if (r === null) {
      counters.mismatch++;
      return;
    }
    recordEnd(t, r, buf.slice(), false);
  };

  const onOwn = (s: number, tk: number): void => {
    crossed = true;
    w.saveFlat(0, buf, 0, S);
    const p = programOf(from, s + 1, tk);
    const r = replayed(p);
    if (r === null) {
      counters.mismatch++;
      return;
    }
    cut = { ticks: t, codes: p.codes, edgeTicks: p.edgeTicks, end: buf.slice(), proven: false, thaw: ownThaw };
    ownThaw = false;
    recordEnd(cut.ticks, r, cut.end, false);
  };

  const playSlot = (s: number, code: number, begins: boolean, edgeTick: number, startIdle: boolean): number => {
    chunk[2 * s] = code;
    chunk[2 * s + 1] = begins ? 1 : 0;
    const firing = code >= 0 && (code & FIRE_FLAG) !== 0;
    for (let k = 0; k < 2; k++) {
      macroInput(code, edgeTick + k, startIdle, inp);
      const r = playTick(firing, firing && fireHeldAt(code, edgeTick + k));
      if (r === 1) return 1;
      if (ownHit) {
        ownHit = false;
        onOwn(s, k + 1);
      }
      if (r === 2) {
        onGoal(s, k + 1);
        return 2;
      }
    }
    if (t >= o.windowTicks) return 1;

    if (w.freezeTicksOf(0) > 0) return 0;
    if (!o.freezeLure && col.isAnyFreeze(core.pos.x, core.pos.y)) return 0;

    const held = firing && fireHeldAt(code, edgeTick + 1) ? 1 : 0;

    if (firing && ((!o.delayedBlast && w.liveShotCount() > 0) || (held === 1 && fireWeaponOf(code) !== WEAPON_GUN))) return 0;
    if (code >= 0 && (code & (FIRE_FLAG | ARM_FLAG)) !== 0 && edgeTick === 0) return 0;
    const key = cellKey();
    curKey = key;
    const old = cells.get(key);
    if (old !== undefined && (old.kA !== keyA || old.kB !== keyB || old.kC !== keyC || old.kD !== keyD)) counters.keyClash++;
    if (E > 1) eliteMetrics();
    const wins = eliteWins(old === undefined ? undefined : old.el, t, mFast, mSafe, o.elites, o.eliteSpeedMargin);
    if (wins === 0) return 0;
    w.saveFlat(0, buf, 0, S);

    if (!o.teleCells && pendingTeleport(col, buf[FLAT_PREV_X], buf[FLAT_PREV_Y], buf[FLAT_POS_X], buf[FLAT_POS_Y], teleScratch)) {
      counters.teleCells = (counters.teleCells ?? 0) + 1;
      return 0;
    }
    const node = mkNode(s + 1, from, held);
    if (!store(node, wins, old)) return 0;
    made.push(node);
    if (o.verify) {
      counters.checks++;
      const r = replayed(programOf(node));
      if (r === null || replayW.tuneZoneOf(0) !== node.zone || replayW.hiddenFlagsOf(0) !== node.flags) throw new Error(`soloExplore: node at tick ${t} (cell ${key}) does not replay to its state`);
    }
    return 0;
  };

  const addLobs = (offer: number[], x: number, y: number): void => {
    let g = -1;
    for (const c of offer) if (c >= 0 && (c & FIRE_FLAG) !== 0 && fireWeaponOf(c) === WEAPON_GRENADE) g = c;
    if (g < 0 || guide.farAims === undefined) return;
    const hook = decodeMacro(g).hook;
    for (const a of guide.farAims(x, y)) for (let dir = -1; dir <= 1; dir++) {
      const c = encodeFire({ dir, jump: 0, hook, ang: 0 }, WEAPON_GRENADE, a);
      if (!offer.includes(c)) offer.push(c);
    }
  };

  const matches: number[] = [];

  const pickMacro = (offer: readonly number[], runDir: number = NO_RUN): number => {
    const run = runDir !== NO_RUN;

    if (offer.length > 0 && (offer[offer.length - 1] & (FIRE_FLAG | ARM_FLAG)) !== 0 && offer[offer.length - 1] >= 0 && rng.next() < o.fireP) {
      matches.length = 0;
      for (const c of offer) if (c >= 0 && (c & (FIRE_FLAG | ARM_FLAG)) !== 0 && (!run || (c & 3) - 1 === runDir)) matches.push(c);
      if (matches.length > 0) return matches[rng.int(matches.length)];
    }
    const attached = core.hookState === HOOK_GRABBED || core.hookState === HOOK_FLYING;
    const r = rng.next();
    const hook = attached ? (r < 0.5 ? 1 : r < 0.7 ? 0 : r < 0.75 ? 3 : 2) : r < 0.55 ? 0 : 2;
    const drawn = rng.next() < 0.5 ? preferDir() : rng.int(3) - 1;
    const dir = run ? runDir : drawn;
    const jump = rng.next() < o.jumpP ? 1 : 0;
    for (let relax = 0; relax < 4; relax++) {
      matches.length = 0;
      for (const c of offer) {
        if (c < 0 || (c & (FIRE_FLAG | ARM_FLAG)) !== 0) continue;

        if (relax < 3 && ((c >> 3) & 7) !== hook) continue;
        if ((relax < 2 || run) && (c & 3) - 1 !== dir) continue;
        if (relax < 1 && ((c >> 2) & 1) !== jump) continue;
        matches.push(c);
      }
      if (matches.length > 0) return matches[rng.int(matches.length)];
    }
    return encodeMacro({ dir, jump: 0, hook: 0, ang: 0 });
  };

  const rocketShotOf = (offer: readonly number[]): number => {
    if (!grounded(col, core.pos.x, core.pos.y)) return -1;
    for (let k = offer.length - 1; k >= 0; k--) {
      const c = offer[k];
      if (c < 0 || (c & (FIRE_FLAG | ARM_FLAG)) === 0) return -1;
      if ((c & FIRE_FLAG) !== 0 && fireWeaponOf(c) === WEAPON_GRENADE) return c;
    }
    return -1;
  };

  const rawSlot = (): number => {
    const dir = rng.next() < 0.5 ? preferDir() : rng.int(3) - 1;
    const jump = rng.next() < 0.15 ? 1 : 0;
    if (rng.next() < 0.5) return encodeMacro({ dir, jump, hook: 0, ang: 0 });
    if (core.hookState !== HOOK_IDLE) return encodeMacro({ dir, jump, hook: 1, ang: 0 });
    let ang = rng.int(THROW_DIRS);
    if (rng.next() < o.anchorAimP) {
      const anchors = guide.anchorsFrom(core.pos.x, core.pos.y);
      if (anchors.length > 0) ang = (anchors[rng.int(anchors.length)] + rng.int(3) - 1 + THROW_DIRS) % THROW_DIRS;
    }
    return encodeMacro({ dir, jump, hook: 2, ang });
  };

  const overBudget = (): boolean => counters.simTicks >= o.maxTicks || (o.clock !== null && o.clock() - t0 > o.timeLimitMs) || (own === null && counters.firstEndAt >= 0 && (counters.simTicks - counters.firstEndAt >= o.moreTicks || (book.nSound >= o.keep && ends.every((e) => !e.sound || e.score >= flight)))) || (own !== null && (provenAt() >= 0 && (counters.simTicks - provenAt() >= o.moreTicks || ends.filter((e) => e.score >= PROVEN).length >= o.keep))) || unsoundCapped(o.unsoundCap, own !== null, book.nSound, counters.unsound);

  let firstProven = -1;
  const provenAt = (): number => {
    if (firstProven < 0 && counters.proven > 0) firstProven = counters.simTicks;
    return firstProven;
  };
  const minSlots = Math.max(1, Math.floor(o.minChunk / 2));
  const maxSlots = Math.max(minSlots, Math.floor(o.maxChunk / 2));
  const longSlots = Math.max(maxSlots, Math.floor(o.longChunk / 2));

  const scratch = new Int32Array((Math.max(longSlots, Math.max(1, o.macroMax) * (2 + SHOT_FLIGHT_TICKS / 2)) + WAIT_SLOTS) * 2);
  const offer: number[] = [];
  let yielded = 0;
  while (!overBudget()) {
    if (counters.chunks % CHUNKS_PER_YIELD === CHUNKS_PER_YIELD - 1) {
      yield counters.simTicks - yielded;
      yielded = counters.simTicks;
    }
    from = select();
    const fromCell = from.cell;
    counters.chunks++;
    w.loadFlat(0, pool, from.slot * S, S);

    if (from.shots !== null) w.loadShots(from.shots);
    else if (w.entityCount() > 0) w.clearEntities();
    w.clearInputEdges(0, from.held);
    w.setHiddenFlags(0, from.flags);
    w.setTuneZone(0, from.zone);
    t = from.ticks;
    frozenRun = from.frozenRun;
    crossed = from.crossed;
    cut = from.cut;
    gates = from.gates;
    takeUp = from.takeUp;
    ownHit = false;
    ownThaw = false;
    passedOwn = false;
    passedGoal = false;
    still = 0;
    curF = fieldAt(core.pos.x, core.pos.y);
    made.length = 0;
    chunk = scratch;

    const limit = Math.min(Math.max(1, Math.floor((o.windowTicks - from.ticks) / 2)), scratch.length / 2);
    let prev = MACRO_WAIT;
    let s = 0;

    let ended = 0;
    if (o.macroP > 0 && rng.next() < o.macroP) {
      counters.macroChunks++;
      const decisions = o.macroMin + rng.int(o.macroMax - o.macroMin + 1);

      const runDir = o.runP > 0 && rng.next() < o.runP ? (core.vel.x >= RUN_MIN_SPEED ? 1 : core.vel.x <= -RUN_MIN_SPEED ? -1 : preferDir() >= 0 ? 1 : -1) : NO_RUN;
      if (runDir !== NO_RUN) counters.runChunks++;
      for (let d = 0; d < decisions && s < limit && ended === 0; ) {

        if (w.freezeTicksOf(0) > 0) {
          ended = playSlot(s++, MACRO_WAIT, true, 0, false);
          continue;
        }
        w.saveFlat(0, buf, 0, S);
        guide.macrosAt(buf, 0, offer);

        if (o.delayedBlast && guide.farAims !== undefined) addLobs(offer, core.pos.x, core.pos.y);

        if (o.rocketP > 0 && s + 3 <= limit) {
          const shot = rocketShotOf(offer);
          if (shot >= 0 && rng.next() < o.rocketP) {
            const dir = rng.int(3) - 1;
            const hook = decodeMacro(shot).hook === 1 ? 1 : 0;
            const fire = encodeFire({ dir, jump: 0, hook, ang: 0 }, WEAPON_GRENADE, THROW_DIRS / 4);
            counters.rockets++;
            prev = fire;
            d++;
            const idle = core.hookState === HOOK_IDLE;
            ended = playSlot(s++, encodeMacro({ dir, jump: 1, hook, ang: 0 }), true, 0, idle);
            if (ended === 0) ended = playSlot(s++, fire, true, 0, idle);
            if (ended === 0 && s < limit) ended = playSlot(s++, fire, false, 2, idle);
            if (!o.delayedBlast) {
              for (let x = MACRO_TICKS; ended === 0 && x < MACRO_TICKS + SHOT_FLIGHT_TICKS && s < limit && w.liveShotCount() > 0; x += 2) ended = playSlot(s++, fire, false, x, idle);
              if (ended === 0 && w.liveShotCount() > 0) ended = 1;
            }
            continue;
          }
        }
        let code = MACRO_WAIT;
        if (prev >= 0 && rng.next() < o.repeatDecision) {
          const c = continuationOf(prev);
          if (offer.includes(c)) code = c;
        }
        if (code < 0) code = pickMacro(offer, runDir);
        prev = code;
        d++;
        const weapon = (code & (FIRE_FLAG | ARM_FLAG)) !== 0;
        const ticks = !weapon && rng.next() < o.halfP ? 2 : MACRO_TICKS;
        const startIdle = core.hookState === HOOK_IDLE;
        ended = playSlot(s++, code, true, 0, startIdle);
        if (ended === 0 && ticks === MACRO_TICKS && s < limit) ended = playSlot(s++, code, false, 2, startIdle);

        if (weapon && (code & FIRE_FLAG) !== 0 && !o.delayedBlast) {
          for (let x = MACRO_TICKS; ended === 0 && x < MACRO_TICKS + SHOT_FLIGHT_TICKS && s < limit && w.liveShotCount() > 0; x += 2) ended = playSlot(s++, code, false, x, startIdle);
          if (ended === 0 && w.liveShotCount() > 0) ended = 1;
        }
      }
    } else {
      const nSlots = rng.next() < o.longShare ? maxSlots + rng.int(longSlots - maxSlots + 1) : minSlots + rng.int(maxSlots - minSlots + 1);
      for (let n = 0; n < nSlots && s < limit && ended === 0; ) {
        if (w.freezeTicksOf(0) > 0) {
          ended = playSlot(s++, MACRO_WAIT, true, 0, false);
          continue;
        }
        const code = prev >= 0 && rng.next() < o.repeat ? continuationOf(prev) : rawSlot();
        prev = code;
        n++;
        ended = playSlot(s++, code, true, 0, core.hookState === HOOK_IDLE);
      }
    }

    while (ended === 0 && s < limit && w.freezeTicksOf(0) > 0) ended = playSlot(s++, MACRO_WAIT, true, 0, false);

    if (made.length > 0) {
      const own = scratch.slice(0, s * 2);
      for (const n of made) n.chunk = own;
    } else if (ended === 1 && fromCell !== null) fromCell.chosen++;
  }
  counters.cells = list.length;
  counters.bestScore = bestScore;

  const P = book.proven;
  if (o.value !== null) ends.sort((a, b) => Number(b.sound) - Number(a.sound) || Number(b.score >= P) - Number(a.score >= P) || (a.value ?? 0) - (b.value ?? 0) || b.score - a.score || a.ticks - b.ticks);
  else ends.sort((a, b) => Number(b.sound) - Number(a.sound) || b.score - a.score || (a.value ?? 0) - (b.value ?? 0) || a.ticks - b.ticks);
  if (counters.simTicks > yielded) yield counters.simTicks - yielded;
  return { ends: ends.slice(0, Math.max(1, o.keep)).map((e) => ({ ticks: e.ticks, sound: e.sound, score: e.score, ...(e.value !== undefined ? { value: e.value } : {}), replay: e.replay, ...(e.whole !== undefined ? { whole: e.whole } : {}) })), counters };
}

export function exploreSolo(col: Collision, start: Float64Array, goal: PathGoal, guide: SoloGuide, opts: Partial<SoloExploreOpts> = {}, own: PathGoal | null = null, between: readonly PathGoal[] = []): SoloExplored {
  const gen = exploreSoloGen(col, start, goal, guide, opts, own, between);
  for (;;) {
    const r = gen.next();
    if (r.done === true) return r.value;
  }
}

export const SOLO_EXPLORE_MIN_WINDOW = 600;
export const SOLO_EXPLORE_WINDOW_FACTOR = 6;

const EXPLORE_REGION_MARGIN = 40;

export type ExploreSectionOpts = { search: Partial<PathSearchOpts>; fieldV?: number; freezeOk?: number; keep: number; ticks: number; seed?: number; look?: number; explore?: Partial<SoloExploreOpts>; onRejected?: (why: string) => void; loops?: number };
export type ExploredSection = SolveMany & { counters: SoloCounters | null; note: string };

export function exploreSeedOf(sec: Section, start: Float64Array, salt = 0): number {
  let seed = Math.imul(sec.from + 1, 0x9e3779b1) ^ Math.imul(sec.to + 1, 0x85ebca6b) ^ 0x2545f491 ^ salt;

  const words = new Uint32Array(Float64Array.from(start, (v) => v + 0).buffer);
  for (let i = 0; i < words.length; i++) seed = Math.imul(seed ^ words[i], 0x01000193) >>> 0;
  return seed >>> 0;
}

export function* exploreSectionGen(col: Collision, source: CourseSource, sections: readonly Section[], k: number, start: Float64Array, o: ExploreSectionOpts): Generator<number, ExploredSection, void> {
  const sec = sections[k];
  if (sec.tele === true) return { cands: [], sim: 0, quick: false, counters: null, note: "a teleport section is not explored" };

  if (survivalTicks(soloWorld(col), start, 2, undefined, o.freezeOk ?? FREEZE_OK_TICKS) === 0) return { cands: [], sim: 0, quick: false, counters: null, note: "the start dies or teleports at once: not explored" };

  if (frozenDoomOn() && frozenThaws(soloWorld(col), start, o.freezeOk ?? FREEZE_OK_TICKS)?.length === 0) return { cands: [], sim: 0, quick: false, counters: null, note: "the start stays frozen until it is lost (THE FROZEN DOOM): not explored" };
  const t0 = performance.now();
  const own = source.goal(sec, o.fieldV);
  const tx = Math.floor(start[FLAT_POS_X] / TILE);
  const ty = Math.floor(start[FLAT_POS_Y] / TILE);
  const e: SoloExploreOpts = { ...DEFAULT_SOLO_EXPLORE, ...o.explore };

  let reach = 0;
  const look = Math.max(0, Math.floor(o.look ?? 0));
  const timedTouch = own.enter === true && (source.course.vias ?? []).some((w) => w.delay !== undefined && w.cut === sec.to);

  while (own.fieldOpen === undefined && (own.enter !== true || timedTouch) && reach < look && k + reach + 1 < sections.length && sections[k + reach + 1].from === sections[k + reach].to && sections[k + reach + 1].tele !== true && (reach === 0 || !(source.course.checks ?? []).includes(sections[k + reach].to))) reach++;
  const far = reach > 0 ? source.goal(sections[k + reach], o.fieldV) : own;

  const between: PathGoal[] = [];
  if (!e.emptyProof) for (let a = 1; a < reach; a++) between.push(source.goal(sections[k + a], o.fieldV));
  let tiles = 0;
  for (let a = 0; a <= reach; a++) tiles += sections[k + a].tiles;
  const searcher = new PathSearcher(col, far, { ...o.search, weapons: o.search.weapons === true, maxAnchors: e.anchors, anchorOrder: "spread", throwJump: true, regionMargin: EXPLORE_REGION_MARGIN }, { tx, ty });
  const f0 = searcher.fieldAt(start[FLAT_POS_X], start[FLAT_POS_Y]);
  const window = Number.isFinite(e.windowTicks) ? e.windowTicks : Math.max(SOLO_EXPLORE_MIN_WINDOW, Math.ceil((SOLO_EXPLORE_WINDOW_FACTOR * (Number.isFinite(f0) ? f0 : 0)) / 2) * 2);

  const guide = source.recGuide?.(sec.from, sections[k + reach].to) ?? null;

  const rv = source.recValue;
  const value = rv === undefined ? null : (end: Float64Array, ticks: number): number => rv(sec.from, sec.to, start, end, ticks);
  const gen = exploreSoloGen(col, start, far, searcher, { ...e, seed: exploreSeedOf(sec, start, o.seed ?? 0), maxTicks: o.ticks, keep: Math.max(1, o.keep), sectionTiles: tiles, windowTicks: window, freezeOk: o.freezeOk ?? FREEZE_OK_TICKS, guide, value }, reach > 0 ? own : null, between);
  let found: SoloExplored;
  for (;;) {
    const r = gen.next();
    if (r.done === true) {
      found = r.value;
      break;
    }
    yield r.value;
  }
  const c = found.counters;
  const exitTile = source.course.path[sec.to];
  const exitX = (exitTile % col.width) * TILE + TILE / 2;
  const exitY = Math.floor(exitTile / col.width) * TILE + TILE / 2;
  const sims: { wait: SimWorld | null } = { wait: null };
  const ms = performance.now() - t0;
  const cands: Solved[] = [];

  const refused = new Map<string, number>();
  const judged = { ...o, onRejected: (why: string): void => {
    refused.set(why, (refused.get(why) ?? 0) + 1);
    o.onRejected?.(why);
  } };
  for (const end of found.ends) {
    const route: Route = { ...end.replay, expanded: 0, nodes: c.created, ms, simTicks: c.simTicks };
    const program = acceptProgram(col, source, sec, start, route, judged, sims, exitX, exitY);

    const ahead = end.score > e.flightTicks && end.score > e.soundTicks ? reach : 0;
    if (program !== null) cands.push({ route: program, goal: own, ahead, sim: c.simTicks, expanded: 0, ms, searcher: null, ...(ahead > 0 && end.whole !== undefined ? { whole: end.whole } : {}) });
  }
  const note = `${found.ends.length} ends${found.ends.length > 0 ? ` (${found.ends.map((x) => `${x.ticks}t${x.score > Math.max(e.flightTicks, e.soundTicks) ? " proven" : x.sound ? ` lives ${x.score}` : " unsound"}${x.value !== undefined ? ` value ${x.value.toFixed(0)}` : ""}`).join(", ")}; ${cands.length} kept${refused.size > 0 ? `, refused: ${[...refused].map(([w, n]) => `${w} ${n}`).join(", ")}` : ""}; the first sound one after ${c.firstEndAt} ticks)` : ""}, ${c.unsound} crossings not sound, ${reach > 0 ? `a look of ${reach} gates with ${c.proven} crossings proven, ` : ""}${c.simTicks} ticks, window ${window}, ${c.maxCells} cells (${c.created} made, ${c.replaced} bettered, ${c.dropped} dropped, ${c.maxSlots} states, bucket ${c.progBucket.toFixed(1)}), best progress ${c.bestScore.toFixed(0)} of ${c.zoneScore !== undefined ? `${c.zoneScore} zone tiles (THE ZONE SCORE)` : Number.isFinite(f0) ? f0.toFixed(0) : "?"} ${c.bestScore > 0 ? `at tile ${(c.bestX / TILE).toFixed(1)},${(c.bestY / TILE).toFixed(1)} (${zoneSaid(c.bestZone)}; ` : "(no state scored above the start; "}the nearest state ${zoneSaid(c.nearZone)})${(c.teleCells ?? 0) > 0 ? `, ${c.teleCells} states before a teleport not stored` : ""}${(c.thawUnproven ?? 0) > 0 ? `, ${c.thawUnproven} crossings met at a thaw left unproven` : ""}${(c.emptyProofs ?? 0) > 0 ? `, ${c.emptyProofs} plays to the further gate proved nothing` : ""}, ${c.macroChunks}/${c.chunks} macro chunks${c.runChunks > 0 ? `, ${c.runChunks} run` : ""}, ${c.deaths} deaths, ${c.frozenOut} frozen out${c.rockets > 0 ? `, ${c.rockets} rocket jumps` : ""}, ${c.mismatch} replay mismatches`;
  return { cands, sim: c.simTicks, quick: false, exhausted: false, counters: c, note };
}
