import type { Collision } from "../core/collision.ts";
import { HOOK_FLYING, HOOK_GRABBED, HOOK_IDLE } from "../core/characterCore.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { FLAT_FREEZE_LEFT, FLAT_POS_X, FLAT_POS_Y } from "../core/world.ts";
import { LAGGARD_WEIGHT } from "./duoClimb.ts";
import { CRIT_EARLIEST, Rng, eliteWins } from "./exploreCommon.ts";
import type { ClimbFound, ClimbSlot } from "./duoClimb.ts";
import { EX_CFG_LEN, EX_CLASSES, EX_END_FOUND, EX_END_MISMATCH, EX_END_UNSOUND, EX_RUN_MORE, EX_SLOT_LEN, REC, STAT, WasmExplorer, wasmDuoSimOf, wasmFieldGrid, wasmMapForget } from "../core/wasmSim.ts";
import type { DuoSim, WasmDuoSim } from "../core/wasmSim.ts";
import { HELPER_V } from "./duoHelper.ts";
import { THROW_DIRS } from "./pathfind.ts";
import { ACT_HAMMER_HELD, ACT_HAMMER_PARTNER, ACT_HOLD, ACT_NONE, ACT_THROW_ANCHOR, ACT_THROW_PARTNER, DUO_MACRO_TICKS, DUO_WAIT, FLY_BOTTOM, FLY_CYCLE_TICKS, FLY_TOP, HH_FROZEN, HH_RESCUER, HH_TICKS, aimAtPartner, decodeDuo, duoInput, duoWorld, encodeDuo, encodeFly, encodeHammerHit, isHammerHit, jointFlagsOf, loadJoint, playTapes } from "./duoReplay.ts";
import { FLY_CYCLES, FLY_MIN_DY, FLY_UP_PX, HAMMER_REACH_PX, HH_OFFER, LONG_HOLD_TICKS, ROPE_REACH_PX, goalMet, hammerHitRescuerOf, partnerPassMet, soundJointEnd } from "./duoSearch.ts";
import { CATCH_URGENT_VY, HOOK_START_PX, OPS_MAX_TICKS, OP_CATCH, OP_DRAG, OP_FLING, canJumpOf, catchActors, catchPlan, catchUrgent, dragActors, dragPlan, flingActors, flingPlan, opSlotInput, opsRollWorld } from "./duoOps.ts";
import type { OpPlan } from "./duoOps.ts";
import type { PathGoal } from "./pathfind.ts";
import type { SimWorld } from "../core/world.ts";

export type ExploreOpts = {
  seed: number;
  maxTicks: number;
  angles: number;
  carry: boolean;

  cap: number;
  memBytes: number;

  minChunk: number;
  maxChunk: number;

  repeat: number;

  longShare: number;
  longChunk: number;

  sample: number;
  floor: number;

  cellTiles: number;

  windowTicks: number;

  verify: boolean;
  clock: (() => number) | null;
  timeLimitMs: number;

  macroP: number;
  macroMin: number;
  macroMax: number;
  repeatDecision: number;
  pSpecial: number;
  anchors: number;
  anchorsFrom: ((x: number, y: number) => number[]) | null;
  hammerHit: boolean;

  fly: boolean;
  hammerHeld: boolean;
  longHold: readonly number[];

  keyV2: boolean;
  partnerTiles: number;
  partnerClamp: number;
  ownScore: boolean;

  keyV3: boolean;
  progTiles: number;
  lagTiles: number;
  lagClamp: number;
  octants: number;
  bands: readonly number[];
  keyGround: boolean;
  leadTiles: number;
  sectionTiles: number;
  elites: number;
  eliteWeights: readonly number[];
  eliteSpeedMargin: number;
  classSelect: number;

  ops: boolean;
  opsShares: readonly number[];
  opsDrag: boolean;
  opsCatch: boolean;
  opsFling: boolean;
  opsForce: number;

  opsCatchBudget: number;
  opsCatchFails: number;

  opsCatchStuck: boolean;

  frozenWait: boolean;

  opsTrace: ((e: OpTrace) => void) | null;

  archiveTrace: ((rows: Float64Array, cells: number) => void) | null;

  checkKeys: boolean;

  helper: number;
  helperField: ((x: number, y: number) => number) | null;

  helperBack: ((hx: number, hy: number, ox: number, oy: number) => number) | null;
  helperThrough: ((ox: number, oy: number) => number) | null;

  wasm: boolean;

  anchorsOwn: number;

  partner: number;

  guide: ExploreGuide | null;
  guideBucket: number;
  guideDevTiles: number;

  guideLook: number;

  guidePace: number;

  sacrifice: number | null;
};

export type ExploreGuide = { rate(x0: number, y0: number, vx0: number, vy0: number, x1: number, y1: number, vx1: number, vy1: number, lo?: number, hi?: number): number; dev: number; frame: number; readonly ticks: number };

export const V1_EXPLORE: Partial<ExploreOpts> = { macroP: 0, keyV2: false, ownScore: false, keyV3: false, elites: 1, classSelect: 0 };

export const V3_EXPLORE: Partial<ExploreOpts> = { keyV3: true, elites: 3, classSelect: 0, progTiles: 1, lagTiles: 2, keyGround: true };
export const V2_EXPLORE: Partial<ExploreOpts> = { keyV3: false, elites: 1, classSelect: 0 };
export const DEFAULT_EXPLORE: ExploreOpts = { seed: 1, maxTicks: 40_000_000, angles: 32, carry: true, cap: 100_000, memBytes: 400_000_000, minChunk: 4, maxChunk: 32, repeat: 0.8, longShare: 0.3, longChunk: 96, sample: 16, floor: 0.02, cellTiles: 2, windowTicks: Infinity, verify: false, clock: null, timeLimitMs: Infinity, macroP: 0.8, macroMin: 1, macroMax: 10, repeatDecision: 0.7, pSpecial: 0.5, anchors: 6, anchorsFrom: null, hammerHit: true, fly: true, hammerHeld: true, longHold: LONG_HOLD_TICKS, keyV2: true, partnerTiles: 2, partnerClamp: 6, ownScore: true, keyV3: true, progTiles: 1, lagTiles: 2, lagClamp: 6, octants: 8, bands: [48, 80, 380], keyGround: true, leadTiles: 0, sectionTiles: 0, elites: 3, eliteWeights: [1, 1, 1], eliteSpeedMargin: 0.5, classSelect: 0, ops: false, opsShares: [0.2, 0.6, 0.15], opsDrag: true, opsCatch: true, opsFling: true, opsForce: 0, opsCatchBudget: 0.2, opsCatchFails: 3, opsCatchStuck: false, frozenWait: false, opsTrace: null, archiveTrace: null, checkKeys: false, helper: -1, helperField: null, helperBack: null, helperThrough: null, wasm: false, anchorsOwn: 0, partner: -1, guide: null, guideBucket: 8, guideDevTiles: 2, guideLook: 0, guidePace: 0, sacrifice: null };

export class ExploreArgError extends Error {}
const NOT_FROM_ARGS: readonly string[] = ["anchorsFrom", "clock", "opsTrace", "archiveTrace", "helperField", "helperBack", "helperThrough", "guide"];

const SOLVER_OWNED: readonly string[] = ["sectionTiles", "fly", "longHold", "hammerHeld", "anchors", "hammerHit", "seed", "maxTicks", "windowTicks", "carry", "timeLimitMs", "anchorsOwn", "helper"];
export function exploreOptsOfArgs(argv: readonly string[]): Partial<ExploreOpts> {
  let out: Partial<ExploreOpts> = {};
  if (argv.includes("--explorev1")) out = { ...V1_EXPLORE };
  if (argv.includes("--explorev2")) out = { ...out, ...V2_EXPLORE };
  if (argv.includes("--explorev3")) out = { ...out, ...V3_EXPLORE };
  if (argv.includes("--wasm")) out = { ...out, wasm: true };
  const i = argv.indexOf("--exploreopts");
  if (i >= 0) {
    const text = argv[i + 1];
    if (text === undefined || text.startsWith("--")) throw new ExploreArgError("--exploreopts: a JSON object is missing");
    let given: unknown;
    try {
      given = JSON.parse(text);
    } catch (e) {
      throw new ExploreArgError(`--exploreopts: not JSON (${e instanceof Error ? e.message : String(e)})`);
    }
    if (typeof given !== "object" || given === null || Array.isArray(given)) throw new ExploreArgError("--exploreopts: a JSON object is expected");
    const known = DEFAULT_EXPLORE as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(given)) {
      if (SOLVER_OWNED.includes(k)) throw new ExploreArgError(`--exploreopts: "${k}" is set by the solver from its own switches (--nofly, --nolonghold, --nohammerheld, --anchors, --noexplorehh, --exploreticks, --helper)`);
      if (!Object.hasOwn(known, k) || NOT_FROM_ARGS.includes(k)) throw new ExploreArgError(`--exploreopts: unknown key "${k}" (any of ${Object.keys(known).filter((n) => !NOT_FROM_ARGS.includes(n)).join(", ")})`);
      const want = known[k];
      const ok = Array.isArray(want) ? Array.isArray(v) && v.every((x) => typeof x === "number") : typeof v === typeof want;
      if (!ok) throw new ExploreArgError(`--exploreopts: "${k}" must be ${Array.isArray(want) ? "an array of numbers" : typeof want}`);
    }
    const g = given as Record<string, unknown>;
    if ("opsForce" in g && !(typeof g.opsForce === "number" && Number.isInteger(g.opsForce) && g.opsForce >= 0 && g.opsForce <= 3)) throw new ExploreArgError('--exploreopts: "opsForce" must be an integer 0 to 3');
    if ("opsShares" in g && !(Array.isArray(g.opsShares) && g.opsShares.length === 3)) throw new ExploreArgError('--exploreopts: "opsShares" must be 3 numbers (drag, catch, fling)');
    out = { ...out, ...(given as Partial<ExploreOpts>) };
  }
  if (argv.includes("--nomacro")) out.macroP = 0;
  if (argv.includes("--nokeyv2")) out.keyV2 = false;
  if (argv.includes("--noownscore")) out.ownScore = false;
  if (argv.includes("--nokeyv3")) out.keyV3 = false;
  if (argv.includes("--noelites")) out.elites = 1;
  if (argv.includes("--noclasssel")) out.classSelect = 0;
  if (argv.includes("--classsel")) out.classSelect = 1;
  if (argv.includes("--exploreops")) out.ops = true;
  if (argv.includes("--noexploredrag")) out.opsDrag = false;
  if (argv.includes("--noexplorecatch")) out.opsCatch = false;
  if (argv.includes("--noexplorefling")) out.opsFling = false;
  if (argv.includes("--explorefrozenwait")) out.frozenWait = true;
  if (argv.includes("--explorecatchstuck")) out.opsCatchStuck = true;
  return out;
}

export const HELPER_PHASE = 1_000_000;

const SPEED_SLOW = 4;
const SPEED_MID = 10;

const SLOT_INTS = 6;

const NODE_BYTES = 3000;

const EVICT_SAMPLE = 32;

const CATCH_OFF_TICKS = 8;
const CATCH_CREDIT_MAX = 6;

const CATCH_MEMO_MAX = 1 << 16;

export const STRETCH_SLOTS = 100;

const decisionSlots = (longHold: readonly number[], ops: boolean): number => Math.ceil(Math.max(DUO_MACRO_TICKS, ops ? OPS_MAX_TICKS : 0, ...longHold, ...HH_OFFER.map((k) => HH_TICKS[k]), ...FLY_CYCLES.map((c) => c * FLY_CYCLE_TICKS)) / 2);

export type ExploreCounters = { simTicks: number; chunks: number; macroChunks: number; cells: number; created: number; replaced: number; dropped: number; mismatch: number; checks: number; bestScore: number; maxCells: number; keyClash: number; classes: number; classVisits: number[]; maxSlots: number; progBucket: number; decHH: number; decFly: number; decHold: number; decHeld: number; decDrag: number; decCatch: number; decFling: number; endHH: boolean; endOps: number; opCan: number[]; opOffered: number[]; opNoPlan: number[]; opSel: number[]; opCells: number[]; stretchSlots: number; catchTicks: number; catchSkips: number; helperStart: number; helperLeft: number; helperMet: boolean; helperAt: [number, number]; helperMetTick: number; helperMetWork: number; bestAt: number[]; wasmAnomaly: number; wasmRefused: number; guideBest: number; guideAt: number[] };

export type OpTrace = { kind: number; actor: number; v: number[]; t0: number; t1: number; cls: number; x0: number[]; y0: number[]; f0: number[]; z0: number[]; x1: number[]; y1: number[]; f1: number[]; z1: number[]; died: boolean; cut: boolean; grabbed: number; vmax: number; nodes: number; cells: number; score0: number; scoreBest: number };

export const ARCHIVE_ROW = 14;

const CLASSES = 18;

export { eliteWins };

type Node = {

  slot: number;

  gf: number;
  flags: number;
  ticks: number;
  parent: Node | null;

  chunk: Int32Array;
  slots: number;

  met: number;
  metAt0: number;
  metAt1: number;

  minF0: number;
  minF1: number;

  zone0: number;
  zone1: number;
  score: number;

  hh: boolean;
  opm: number;

  fast: number;
  safe: number;

  cell: Cell | null;
  crit: number;
};

type Cell = {
  key: number;
  kA: number;
  kB: number;
  kC: number;
  cls: number;
  el: (Node | null)[];
  chosen: number;
  score: number;
  idx: number;
  cidx: number;
};

export function exploreJoint(col: Collision, start: Float64Array, flags: number, goal: PathGoal, field: (x: number, y: number) => number, opts: Partial<ExploreOpts> = {}): { found: ClimbFound | null; counters: ExploreCounters } {
  const o: ExploreOpts = { ...DEFAULT_EXPLORE, ...opts };
  const counters: ExploreCounters = { simTicks: 0, chunks: 0, macroChunks: 0, cells: 0, created: 0, replaced: 0, dropped: 0, mismatch: 0, checks: 0, bestScore: 0, maxCells: 0, keyClash: 0, classes: 0, classVisits: [], maxSlots: 0, progBucket: 0, decHH: 0, decFly: 0, decHold: 0, decHeld: 0, decDrag: 0, decCatch: 0, decFling: 0, endHH: false, endOps: 0, opCan: [0, 0, 0], opOffered: [0, 0, 0], opNoPlan: [0, 0, 0], opSel: [0, 0, 0], opCells: [0, 0, 0], stretchSlots: 0, catchTicks: 0, catchSkips: 0, helperStart: -1, helperLeft: -1, helperMet: false, helperAt: [0, 0], helperMetTick: -1, helperMetWork: -1, bestAt: [], wasmAnomaly: 0, wasmRefused: 0, guideBest: 0, guideAt: [] };
  if (o.maxTicks <= 0) return { found: null, counters };

  let ww: WasmDuoSim | null = null;

  if (o.wasm && o.sacrifice === null) {
    try {
      ww = wasmDuoSimOf(col);
    } catch {
      ww = null;
    }
    if (ww === null) counters.wasmRefused = 1;
  }
  let eng: WasmExplorer | null = null;

  let trapped = false;
  const tOuter = o.clock === null ? 0 : o.clock();
  try {
    return exploreRun();
  } catch (e) {
    if (ww === null || !(e instanceof WebAssembly.RuntimeError)) throw e;
    trapped = true;

    ww = null;
    eng = null;
  } finally {
    if (trapped) wasmMapForget(col);
    else {

      (eng as WasmExplorer | null)?.dispose();
      ww?.dispose();
    }
  }

  const left = o.clock === null ? o.timeLimitMs : Math.max(0, o.timeLimitMs - (o.clock() - tOuter));
  const again = exploreJoint(col, start, flags, goal, field, { ...opts, wasm: false, timeLimitMs: left });
  again.counters.wasmRefused = 1;
  return again;
  function exploreRun(): { found: ClimbFound | null; counters: ExploreCounters } {
  const w: DuoSim = ww ?? duoWorld(col);
  const soundW = duoWorld(col);
  const replayW = duoWorld(col);
  const S = w.flatStride;
  const buf = new Float64Array(2 * S);
  const rng = new Rng(o.seed);
  const t0 = o.clock === null ? 0 : o.clock();
  const inp: [PlayerInput, PlayerInput] = [emptyInput(), emptyInput()];
  const tileMul = 1 / (32 * o.cellTiles);
  const partnerMul = 1 / (32 * o.partnerTiles);
  const leadMul = 1 / (32 * Math.max(1, o.leadTiles));

  const cap = Math.max(2, Math.min(o.cap, Math.floor(o.memBytes / (2 * S * 8 + NODE_BYTES))));

  const helper = (o.helper === 0 || o.helper === 1) && o.helperField !== null ? o.helper : -1;
  const fieldOf: ((x: number, y: number) => number)[] = [field, field];
  if (helper >= 0) fieldOf[helper] = o.helperField as (x: number, y: number) => number;

  const guide = o.guide;
  if (guide !== null && (!o.keyV3 || helper >= 0 || o.leadTiles > 0)) throw new Error("explore: the record guide needs the v3 key, no helper and no lead buckets");

  const sacW: SimWorld | null = o.sacrifice !== null && ww === null ? (w as unknown as SimWorld) : null;
  if (o.sacrifice !== null && sacW === null) throw new Error("explore: the sacrifice plays in the TS world only");

  loadJoint(w, start, 0, flags);
  const f0: number[] = [];
  const prefer: number[] = [];
  for (let i = 0; i < 2; i++) {
    const c = w.coreOf(i)!;
    const f = fieldOf[i](c.pos.x, c.pos.y);
    f0.push(Number.isFinite(f) ? f : 2000);
    const l = fieldOf[i](c.pos.x - 32, c.pos.y);
    const r = fieldOf[i](c.pos.x + 32, c.pos.y);
    prefer.push(!Number.isFinite(l) && !Number.isFinite(r) ? 0 : !Number.isFinite(r) || l < r ? -1 : 1);
  }
  if (helper >= 0) counters.helperStart = counters.helperLeft = f0[helper];

  const guideScale = guide === null ? 0 : (Math.max(f0[0], f0[1]) + LAGGARD_WEIGHT * Math.min(f0[0], f0[1])) / Math.max(1, guide.ticks + 1);

  const ownF = [f0[0], f0[1]];

  const ticksPerTile = o.sectionTiles > 0 ? Math.max(1, Math.min(24, Math.min(f0[0], f0[1]) / o.sectionTiles)) : 32 / 12;
  const progMul = 1 / (o.progTiles * ticksPerTile);
  const lagMul = 1 / (o.lagTiles * ticksPerTile);
  counters.progBucket = o.progTiles * ticksPerTile;

  const perTile = [ticksPerTile, ticksPerTile];
  if (helper >= 0) {
    perTile[helper] = 32 / HELPER_V;
    perTile[1 - helper] = o.sectionTiles > 0 ? Math.max(1, Math.min(24, f0[1 - helper] / o.sectionTiles)) : 32 / HELPER_V;
  }

  if (ww !== null && helper < 0 && o.keyV3 && !o.verify && !o.checkKeys && !o.ops && !o.frozenWait && o.partner < 0 && o.opsTrace === null && o.archiveTrace === null && goal.cargoRest === undefined && goal.partnerPass === undefined && o.guide === null && o.sacrifice === null) eng = wasmExplorerOf(ww, col, goal, field, o, f0, prefer, progMul, lagMul, leadMul, cap);
  const scoreOf = (m0: number, m1: number): number => {
    const p0 = f0[0] - m0;
    const p1 = f0[1] - m1;
    return p0 >= p1 ? p0 + LAGGARD_WEIGHT * p1 : p1 + LAGGARD_WEIGHT * p0;
  };

  const restOf2 = (dx: number, dy: number): number => {
    if (o.helperBack === null) return Math.hypot(dx, dy) / (o.lagTiles * 32);
    const ch = w.coreOf(helper)!;
    const co = w.coreOf(1 - helper)!;
    const b = o.helperBack(ch.pos.x, ch.pos.y, co.pos.x, co.pos.y);
    return Number.isFinite(b) ? b / (o.lagTiles * (32 / HELPER_V)) : 32767;
  };

  const helperScore = (m: readonly number[], met: number): number => {
    if (((met >> helper) & 1) === 0) return Math.max(0, f0[helper] - m[helper]);
    const ch = w.coreOf(helper)!;
    const co = w.coreOf(1 - helper)!;

    if (o.helperBack !== null && o.helperThrough !== null) return HELPER_PHASE + Math.max(0, f0[helper] - o.helperBack(ch.pos.x, ch.pos.y, co.pos.x, co.pos.y)) + o.helperThrough(co.pos.x, co.pos.y);
    const near = Math.max(0, f0[helper] - Math.hypot(co.pos.x - ch.pos.x, co.pos.y - ch.pos.y) / HELPER_V);
    return HELPER_PHASE + near + Math.max(0, f0[1 - helper] - m[1 - helper]);
  };

  const fillSlot = (s: ClimbSlot, i: number): void => {
    s.dir = rng.next() < 0.5 ? prefer[i] : rng.int(3) - 1;
    s.jump = rng.next() < 0.15 ? 1 : 0;
    s.hook = rng.next() < 0.5 ? 1 : 0;
    s.aim = rng.int(o.angles + 1);
    s.fire = rng.next() < 0.05 ? 1 : 0;
  };

  const fired = [0, 0];
  const slotInput = (i: number, s: ClimbSlot): void => {
    const x = inp[i];
    x.direction = s.dir;
    x.jump = s.jump;

    x.hook = i === o.partner ? 0 : s.hook;
    x.wantedWeapon = 1;
    if (s.aim >= o.angles) {
      const c = w.coreOf(i)!;
      const p = w.coreOf(1 - i)!;
      x.targetX = Math.round(p.pos.x - c.pos.x) + 0;
      x.targetY = Math.round(p.pos.y - c.pos.y) + 0;
    } else {
      x.targetX = Math.round(Math.cos((s.aim / o.angles) * 2 * Math.PI) * 256) + 0;
      x.targetY = Math.round(Math.sin((s.aim / o.angles) * 2 * Math.PI) * 256) + 0;
    }
    if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
    const fire = s.fire === 1 && i !== o.partner && fired[i] === 0 && w.reloadOf(i) === 0 && w.freezeTicksOf(i) === 0 ? 1 : 0;
    x.fire = fire;
    fired[i] = fire;
  };

  if (eng !== null) return wasmRun(eng);

  function wasmRun(e: WasmExplorer): { found: ClimbFound | null; counters: ExploreCounters } {

    const first: ClimbSlot = { dir: 0, jump: 0, hook: 0, aim: 0, fire: 0 };
    fillSlot(first, 0);
    fillSlot(first, 1);
    const out: { found: ClimbFound | null } = { found: null };

    e.end = (): number => {
      const r = e.rec();
      const t = r[REC.T];
      const metAt = [r[REC.MET_AT0], r[REC.MET_AT1]];
      const nodeFlags = r[REC.FLAGS];
      const z0 = r[REC.ZONE0];
      const z1 = r[REC.ZONE1];
      for (let j = 0; j < 2 * S; j++) buf[j] = r[REC.STATE + j];
      const rr = soundJointEnd(col, soundW, buf, nodeFlags, 0, false, o.partner);
      let ticks = rr.ticks;
      let answer: number = EX_END_UNSOUND;
      if (rr.sound) {
        const ints = e.tapeSlots();
        const tapes: [PlayerInput[], PlayerInput[]] = [[], []];
        for (let s = 0; s < ints.length; s += EX_SLOT_LEN) {
          for (let i = 0; i < 2; i++) {
            const b = ints[s + i * (EX_SLOT_LEN / 2)];
            const x = emptyInput();
            x.direction = (b & 3) - 1;
            x.jump = (b >> 2) & 1;
            x.hook = (b >> 3) & 1;
            x.fire = (b >> 4) & 1;
            x.wantedWeapon = 1;
            x.targetX = ints[s + i * (EX_SLOT_LEN / 2) + 1];
            x.targetY = ints[s + i * (EX_SLOT_LEN / 2) + 2];
            tapes[i].push(x, { ...x });
          }
        }
        ticks += t;
        const st = playTapes(replayW, start, tapes, t, flags);
        const at = t * 2 * S;
        let same = tapes[0].length === t && jointFlagsOf(replayW) === nodeFlags && replayW.tuneZoneOf(0) === z0 && replayW.tuneZoneOf(1) === z1;
        for (let j = 0; same && j < 2 * S; j++) if (!(st[at + j] === buf[j])) same = false;
        if (same) {
          out.found = { tapes, ticks: t, metAt: [metAt[0], metAt[1]] };
          answer = EX_END_FOUND;
        } else {
          counters.mismatch++;
          answer = EX_END_MISMATCH;
        }
      }
      e.rec()[REC.END_TICKS] = ticks;
      return answer;
    };
    e.root(start, flags);
    const limited = o.clock !== null && o.timeLimitMs !== Infinity;
    let state = rng.state();
    let code = EX_RUN_MORE;
    while (code === EX_RUN_MORE && !(limited && o.clock !== null && o.clock() - t0 > o.timeLimitMs)) {
      code = e.run(state, limited ? WASM_CLOCK_TICKS : Infinity);
      state = -1;
    }
    const st = e.stats();
    counters.simTicks = st[STAT.SIM_TICKS];
    counters.chunks = st[STAT.CHUNKS];
    counters.macroChunks = st[STAT.MACRO_CHUNKS];
    counters.cells = st[STAT.CELLS];
    counters.created = st[STAT.CREATED];
    counters.replaced = st[STAT.REPLACED];
    counters.dropped = st[STAT.DROPPED];
    counters.bestScore = st[STAT.BEST_SCORE];
    counters.maxCells = st[STAT.MAX_CELLS];
    counters.keyClash = st[STAT.KEY_CLASH];
    counters.classes = st[STAT.CLASSES];
    counters.classVisits = Array.from(st.subarray(STAT.CLASS_VISITS, STAT.CLASS_VISITS + EX_CLASSES));
    counters.maxSlots = st[STAT.MAX_SLOTS];
    counters.decHH = st[STAT.DEC_HH];
    counters.decFly = st[STAT.DEC_FLY];
    counters.decHold = st[STAT.DEC_HOLD];
    counters.decHeld = st[STAT.DEC_HELD];
    counters.endHH = st[STAT.END_HH] === 1;
    counters.wasmAnomaly = st[STAT.ANOMALY];
    return { found: out.found, counters };
  }

  let keyA = 0;
  let keyB = 0;
  let keyC = 0;
  let cls = 0;

  let gNow = 0;
  let gDev = 0;

  let gCur = 0;
  const guideNow = (g: ExploreGuide): void => {
    const c0 = w.coreOf(0)!;
    const c1 = w.coreOf(1)!;
    if (o.guideLook > 0) {
      gNow = g.rate(c0.pos.x, c0.pos.y, c0.vel.x, c0.vel.y, c1.pos.x, c1.pos.y, c1.vel.x, c1.vel.y, Math.max(0, gCur - o.guideLook), gCur + o.guideLook);
      if (g.frame > gCur) gCur = g.frame;
    } else gNow = g.rate(c0.pos.x, c0.pos.y, c0.vel.x, c0.vel.y, c1.pos.x, c1.pos.y, c1.vel.x, c1.vel.y);
    gDev = g.dev;
    if (gNow > counters.guideBest) {
      counters.guideBest = gNow;
      counters.guideAt = [c0.pos.x, c0.pos.y, c1.pos.x, c1.pos.y];
    }
  };
  const guideBuckets = (): number => (Math.min(4095, Math.floor(gNow / o.guideBucket)) << 2) | ((gNow > 0 ? Math.min(15, Math.floor(gDev / o.guideDevTiles)) : 0) << 14);
  const bucket = (v: number): number => (v < -16384 ? 0 : v > 16383 ? 32767 : v + 16384);
  const grounded = (i: number): number => {
    const c = w.coreOf(i)!;
    return col.isSolid(c.pos.x + 14, c.pos.y + 19) || col.isSolid(c.pos.x - 14, c.pos.y + 19) ? 1 : 0;
  };

  const modeOf = (i: number): number => {

    if (!w.isAlive(i)) return 2;
    if (w.freezeTicksOf(i) <= 0) return 0;
    const c = w.coreOf(i)!;
    return col.isAnyFreeze(c.pos.x, c.pos.y) ? 2 : 1;
  };

  const linkOf = (): number => {
    const c0 = w.coreOf(0)!;
    const c1 = w.coreOf(1)!;
    return (c0.hookState === HOOK_GRABBED && c0.hookedPlayer === 1) || (c1.hookState === HOOK_GRABBED && c1.hookedPlayer === 0) ? 1 : 0;
  };

  const octantOf = (dx: number, dy: number): number => Math.min(o.octants - 1, Math.floor((Math.atan2(dy, dx) + Math.PI) * (o.octants / (2 * Math.PI))));
  const bandOf = (d: number): number => (d < o.bands[0] ? 0 : d < o.bands[1] ? 1 : d < o.bands[2] ? 2 : 3);
  const progOf = (): number => Math.max(0, Math.min(65535, Math.floor(Math.min(ownF[0], ownF[1]) * progMul)));
  const lagOf = (): number => Math.max(-o.lagClamp, Math.min(o.lagClamp, Math.floor((ownF[1] - ownF[0]) * lagMul)));
  const cellKey = (met: number): number => {
    const c0 = w.coreOf(0)!;
    const c1 = w.coreOf(1)!;
    const h0 = c0.hookState === HOOK_GRABBED ? (c0.hookedPlayer === -1 ? 1 : 2) : 0;
    const h1 = c1.hookState === HOOK_GRABBED ? (c1.hookedPlayer === -1 ? 1 : 2) : 0;
    const v0 = Math.hypot(c0.vel.x, c0.vel.y);
    const v1 = Math.hypot(c1.vel.x, c1.vel.y);
    const fast = v0 > v1 ? v0 : v1;
    const speed = fast < SPEED_SLOW ? 0 : fast < SPEED_MID ? 1 : 2;
    if (o.keyV3) {
      const m0 = modeOf(0);
      const m1 = modeOf(1);
      const dx = c1.pos.x - c0.pos.x;
      const dy = c1.pos.y - c0.pos.y;
      cls = m0 + 3 * m1 + 9 * linkOf();
      if (helper >= 0) {

        const turn = ((met >> helper) & 1) === 0 ? helper : 1 - helper;
        const rest = turn === helper ? ownF[1 - turn] / (o.lagTiles * perTile[1 - turn]) : restOf2(dx, dy);
        keyA = Math.max(0, Math.min(65535, Math.floor(ownF[turn] / (o.progTiles * perTile[turn])))) | (Math.max(0, Math.min(32767, Math.floor(rest))) << 16);
      } else keyA = progOf() | ((lagOf() + o.lagClamp) << 16);
      keyB = cls + CLASSES * speed + CLASSES * 3 * met + CLASSES * 12 * octantOf(dx, dy) + CLASSES * 12 * o.octants * bandOf(Math.hypot(dx, dy));
      keyC = o.keyGround ? grounded(0) + 2 * grounded(1) : 0;
      if (guide !== null) {
        guideNow(guide);
        keyC |= guideBuckets();
      }
      if (o.leadTiles > 0) {
        const lc = w.coreOf(ownF[0] <= ownF[1] ? 0 : 1)!;
        keyC |= (bucket(Math.floor(lc.pos.x * leadMul)) << 2) | (bucket(Math.floor(lc.pos.y * leadMul)) << 17);
      }
    } else {
      cls = o.classSelect > 0 ? modeOf(0) + 3 * modeOf(1) + 9 * linkOf() : 0;
      keyA = (bucket(Math.floor(c0.pos.y * tileMul)) << 16) | bucket(Math.floor(c0.pos.x * tileMul));
      keyB = (bucket(Math.floor(c1.pos.y * tileMul)) << 16) | bucket(Math.floor(c1.pos.x * tileMul));
      keyC = (w.freezeTicksOf(0) > 0 ? 3 : 0) + h0 + ((w.freezeTicksOf(1) > 0 ? 3 : 0) + h1) * 6 + speed * 36 + met * 108;
      if (o.keyV2) {
        const cl = o.partnerClamp;
        const dx = Math.max(-cl, Math.min(cl, Math.floor((c1.pos.x - c0.pos.x) * partnerMul)));
        const dy = Math.max(-cl, Math.min(cl, Math.floor((c1.pos.y - c0.pos.y) * partnerMul)));
        keyC += ((dx + cl) * (2 * cl + 1) + (dy + cl) + 1) * 432 + (grounded(0) + 2 * grounded(1)) * 432 * (2 * cl + 1) * (2 * cl + 1 + 1);
      }
    }
    let h = Math.imul(keyA, 0x9e3779b1) ^ 0x85ebca6b;
    h ^= h >>> 15;
    h = Math.imul(h ^ keyB, 0xc2b2ae35);
    h ^= h >>> 13;
    h = Math.imul(h ^ keyC, 0x27d4eb2f);
    h ^= h >>> 16;
    let g = Math.imul(keyB, 0x165667b1) ^ 0x27d4eb2f;
    g ^= g >>> 15;
    g = Math.imul(g ^ keyC, 0x9e3779b1);
    g ^= g >>> 13;
    g = Math.imul(g ^ keyA, 0x85ebca6b);
    g ^= g >>> 16;
    return (h >>> 0) * 2097152 + (g >>> 11);
  };

  const stringKey = (met: number): string => {
    let fast = 0;
    let key = "";
    if (o.keyV3) {
      const c0 = w.coreOf(0)!;
      const c1 = w.coreOf(1)!;
      const ax = c1.pos.x - c0.pos.x;
      const ay = c1.pos.y - c0.pos.y;
      const sp = Math.max(Math.hypot(c0.vel.x, c0.vel.y), Math.hypot(c1.vel.x, c1.vel.y));
      const d = Math.hypot(ax, ay);
      const lag = Math.floor((ownF[1] - ownF[0]) * lagMul);
      const turn = helper >= 0 && ((met >> helper) & 1) === 0 ? helper : 1 - helper;
      const head = helper >= 0 ? `v3h P${Math.max(0, Math.min(65535, Math.floor(ownF[turn] / (o.progTiles * perTile[turn]))))} Q${Math.max(0, Math.min(32767, Math.floor(turn === helper ? ownF[1 - turn] / (o.lagTiles * perTile[1 - turn]) : restOf2(ax, ay))))}` : `v3 P${Math.max(0, Math.min(65535, Math.floor(Math.min(ownF[0], ownF[1]) * progMul)))} L${Math.max(-o.lagClamp, Math.min(o.lagClamp, lag))}`;
      return `${head}${guide !== null ? ` R${Math.min(4095, Math.floor(gNow / o.guideBucket))},${gNow > 0 ? Math.min(15, Math.floor(gDev / o.guideDevTiles)) : 0}` : ""} M${modeOf(0)}${modeOf(1)}${linkOf()} O${Math.min(o.octants - 1, Math.floor((Math.atan2(ay, ax) + Math.PI) * (o.octants / (2 * Math.PI))))} B${d < o.bands[0] ? 0 : d < o.bands[1] ? 1 : d < o.bands[2] ? 2 : 3} S${sp < SPEED_SLOW ? 0 : sp < SPEED_MID ? 1 : 2} G${met}${o.keyGround ? ` ${grounded(0)}${grounded(1)}` : ""}${o.leadTiles > 0 ? ` Q${bucket(Math.floor(w.coreOf(ownF[0] <= ownF[1] ? 0 : 1)!.pos.x * leadMul))},${bucket(Math.floor(w.coreOf(ownF[0] <= ownF[1] ? 0 : 1)!.pos.y * leadMul))}` : ""}`;
    }
    for (let i = 0; i < 2; i++) {
      const c = w.coreOf(i)!;
      const hook = c.hookState === HOOK_GRABBED ? (c.hookedPlayer === -1 ? 1 : 2) : 0;
      const v = Math.hypot(c.vel.x, c.vel.y);
      if (v > fast) fast = v;
      key += `${Math.floor(c.pos.x * tileMul)},${Math.floor(c.pos.y * tileMul)},${w.freezeTicksOf(i) > 0 ? 1 : 0}${hook};`;
    }
    key += `${fast < SPEED_SLOW ? 0 : fast < SPEED_MID ? 1 : 2}${met}`;
    if (o.keyV2) {
      const c0 = w.coreOf(0)!;
      const c1 = w.coreOf(1)!;
      const cl = o.partnerClamp;
      key += `|${Math.max(-cl, Math.min(cl, Math.floor((c1.pos.x - c0.pos.x) * partnerMul)))},${Math.max(-cl, Math.min(cl, Math.floor((c1.pos.y - c0.pos.y) * partnerMul)))},${grounded(0)}${grounded(1)}`;
    }
    return key;
  };
  const strOfNum = new Map<number, string>();
  const numOfStr = new Map<string, number>();
  const checkKey = (k: number, met: number): void => {
    const sk = stringKey(met);
    const a = strOfNum.get(k);
    const b = numOfStr.get(sk);
    if ((a !== undefined && a !== sk) || (b !== undefined && b !== k)) throw new Error(`explore: the numeric cell key and the string key partition differently at ${sk}`);
    strOfNum.set(k, sk);
    numOfStr.set(sk, k);
  };

  const pool = new Float64Array(cap * 2 * S);
  const free: number[] = [];
  let fresh = 0;
  const cells = new Map<number, Cell>();
  const list: Cell[] = [];
  const classList: Cell[][] = Array.from({ length: CLASSES }, () => []);
  const classBest: number[] = new Array<number>(CLASSES).fill(0);
  const classVisits: number[] = new Array<number>(CLASSES).fill(0);
  counters.classVisits = classVisits;
  let slotsUsed = 0;
  let bestScore = 0;

  let phase2Min = Infinity;
  const NONE = new Int32Array(0);

  let runHH = false;
  let runOps = 0;

  let mFast = 0;
  let mSafe = 0;
  const eliteMetrics = (met: number): void => {

    const lead = helper >= 0 ? (((met >> helper) & 1) === 0 ? helper : 1 - helper) : ownF[0] <= ownF[1] ? 0 : 1;
    const c = w.coreOf(lead)!;
    const speed = Math.hypot(c.vel.x, c.vel.y);

    const lf = fieldOf[lead];
    const gx = lf(c.pos.x + 16, c.pos.y) - lf(c.pos.x - 16, c.pos.y);
    const gy = lf(c.pos.x, c.pos.y + 16) - lf(c.pos.x, c.pos.y - 16);
    const g = Math.hypot(gx, gy);
    mFast = Number.isFinite(g) && g > 1e-9 ? -(c.vel.x * gx + c.vel.y * gy) / g : speed;
    mSafe = w.freezeTicksOf(0) + w.freezeTicksOf(1);
  };

  const winsOf = (cell: Cell | undefined, t: number): number => eliteWins(cell === undefined ? undefined : cell.el, t, mFast, mSafe, o.elites, o.eliteSpeedMargin);

  const mkNode = (ticks: number, parent: Node | null, chunk: Int32Array, slots: number, met: number, metAt: number[], minF: number[], own: number[]): Node => ({
    slot: -1,
    flags: jointFlagsOf(w),
    ticks,
    parent,
    chunk,
    slots,
    met,
    metAt0: metAt[0],
    metAt1: metAt[1],
    minF0: minF[0],
    minF1: minF[1],
    zone0: w.tuneZoneOf(0),
    zone1: w.tuneZoneOf(1),
    hh: runHH,
    opm: runOps,
    score: helper >= 0 ? helperScore(o.ownScore ? own : minF, met) : guide !== null ? Math.max(o.ownScore ? scoreOf(own[0], own[1]) : scoreOf(minF[0], minF[1]), (o.guidePace > 0 ? Math.max(0, gNow - o.guidePace * Math.max(0, ticks - gNow)) : gNow) * guideScale) : o.ownScore ? scoreOf(own[0], own[1]) : scoreOf(minF[0], minF[1]),
    fast: o.elites > 1 ? mFast : 0,
    safe: o.elites > 1 ? mSafe : 0,
    cell: null,
    crit: 0,
    gf: gCur,
  });
  const saveBuf = (): void => {
    w.saveFlat(0, buf, 0, S);
    w.saveFlat(1, buf, S, S);
  };

  const weightOf = (n: Cell): number => {
    const best = o.classSelect > 0 ? classBest[n.cls] : bestScore;

    const rel = helper >= 0 && best >= HELPER_PHASE ? (n.score >= HELPER_PHASE ? (best > phase2Min ? Math.max(0, n.score - phase2Min) / (best - phase2Min) : 1) : 0) : best > 0 && n.score > 0 ? n.score / best : 0;
    return (o.floor + rel * rel * rel) / Math.sqrt(1 + n.chosen);
  };

  const pickCell = (from: readonly Cell[]): Cell => {
    let total = 0;
    const picks: Cell[] = [];
    const ws: number[] = [];
    for (let j = 0; j < o.sample; j++) {
      const n = from[rng.int(from.length)];
      const wt = weightOf(n);
      picks.push(n);
      ws.push(wt);
      total += wt;
    }
    let r = rng.next() * total;
    for (let j = 0; j < picks.length; j++) {
      r -= ws[j];
      if (r <= 0) return picks[j];
    }
    return picks[picks.length - 1];
  };

  const select = (): Node => {
    let cell: Cell;
    if (o.classSelect > 0) {
      const live: number[] = [];
      let total = 0;
      for (let c = 0; c < CLASSES; c++) {
        if (classList[c].length === 0) continue;
        live.push(c);
        total += o.classSelect === 2 ? 1 / Math.sqrt(1 + classVisits[c]) : 1;
      }
      let r = rng.next() * total;
      let pick = live[live.length - 1];
      for (const c of live) {
        r -= o.classSelect === 2 ? 1 / Math.sqrt(1 + classVisits[c]) : 1;
        if (r <= 0) {
          pick = c;
          break;
        }
      }
      classVisits[pick]++;
      cell = pickCell(classList[pick]);
    } else cell = pickCell(list);
    cell.chosen++;
    const E = Math.max(1, Math.min(3, o.elites));
    if (E === 1) return cell.el[CRIT_EARLIEST]!;
    let total = 0;
    for (let c = 0; c < E; c++) if (cell.el[c] !== null) total += o.eliteWeights[c] ?? 1;
    let r = rng.next() * total;
    let last: Node = cell.el[CRIT_EARLIEST]!;
    for (let c = 0; c < E; c++) {
      const n = cell.el[c];
      if (n === null) continue;
      last = n;
      r -= o.eliteWeights[c] ?? 1;
      if (r <= 0) break;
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

  const unlist = (from: Cell[], i: number, field: "idx" | "cidx"): void => {
    const last = from.pop()!;
    if (i < from.length) {
      from[i] = last;
      last[field] = i;
    }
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
    const n = list[worst];
    cells.delete(n.key);
    unlist(list, worst, "idx");
    unlist(classList[n.cls], n.cidx, "cidx");
    for (const e of n.el) if (e !== null) release(e);
    counters.dropped++;
    return true;
  };

  const store = (n: Node, wins: number, old: Cell | undefined): boolean => {
    let cell: Cell;
    if (old === undefined) {
      if (slotsUsed >= cap && !makeRoom(null)) return false;
      cell = { key: curKey, kA: keyA, kB: keyB, kC: keyC, cls, el: [null, null, null], chosen: 0, score: 0, idx: list.length, cidx: classList[cls].length };
      list.push(cell);
      classList[cls].push(cell);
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
    n.slot = free.length > 0 ? free.pop()! : fresh++;
    slotsUsed++;
    pool.set(buf, n.slot * 2 * S);
    let top = 0;
    for (const e of cell.el) if (e !== null && e.score > top) top = e.score;
    cell.score = top;
    if (helper >= 0 && n.score >= HELPER_PHASE && n.score < phase2Min) phase2Min = n.score;
    if (helper >= 0 && n.score > bestScore) counters.bestAt = [n.ticks, buf[FLAT_POS_X], buf[FLAT_POS_Y], buf[FLAT_FREEZE_LEFT], buf[S + FLAT_POS_X], buf[S + FLAT_POS_Y], buf[S + FLAT_FREEZE_LEFT]];
    if (top > bestScore) bestScore = top;
    if (top > classBest[cell.cls]) classBest[cell.cls] = top;
    if (list.length > counters.maxCells) counters.maxCells = list.length;
    if (slotsUsed > counters.maxSlots) counters.maxSlots = slotsUsed;
    return true;
  };
  const rootOwn = [f0[0], f0[1]];
  let curKey = 0;
  const rootCell: Cell = (() => {
    loadJoint(w, start, 0, flags);
    saveBuf();
    curKey = cellKey(0);
    if (o.checkKeys) checkKey(curKey, 0);
    if (o.elites > 1) eliteMetrics(0);
    const n = mkNode(0, null, NONE, 0, 0, [-1, -1], [f0[0], f0[1]], rootOwn);
    store(n, winsOf(undefined, 0), undefined);
    return n.cell!;
  })();
  const root = rootCell.el[CRIT_EARLIEST]!;

  const tapesOf = (n: Node): [PlayerInput[], PlayerInput[]] => {
    const chain: Node[] = [];
    for (let c: Node | null = n; c !== null; c = c.parent) chain.push(c);
    const tapes: [PlayerInput[], PlayerInput[]] = [[], []];
    for (let j = chain.length - 1; j >= 0; j--) {
      const ch = chain[j].chunk;
      const end = chain[j].slots * 2 * SLOT_INTS;
      for (let s = 0; s < end; s += 2 * SLOT_INTS) {
        for (let i = 0; i < 2; i++) {
          const b = ch[s + i * SLOT_INTS];
          const x = emptyInput();
          x.direction = (b & 3) - 1;
          x.jump = (b >> 2) & 1;
          x.hook = (b >> 3) & 1;
          x.fire = (b >> 4) & 1;
          x.wantedWeapon = 1;
          x.targetX = ch[s + i * SLOT_INTS + 1];
          x.targetY = ch[s + i * SLOT_INTS + 2];
          tapes[i].push(x, { ...x });
        }
      }
    }
    return tapes;
  };

  const replaysTo = (n: Node, tapes: [PlayerInput[], PlayerInput[]]): boolean => {
    const st = playTapes(replayW, start, tapes, n.ticks, flags);
    const at = n.ticks * 2 * S;
    for (let j = 0; j < 2 * S; j++) if (!(st[at + j] === buf[j])) return false;
    return jointFlagsOf(replayW) === n.flags && replayW.tuneZoneOf(0) === n.zone0 && replayW.tuneZoneOf(1) === n.zone1;
  };

  const canJump = (i: number): boolean => canJumpOf(col, w, i);
  const acts: number[] = [];
  const macrosOf = (i: number, out: number[]): number[] => {
    out.length = 0;
    if (w.freezeTicksOf(i) > 0 || !w.isAlive(i)) {
      out.push(DUO_WAIT);
      return out;
    }
    const c = w.coreOf(i)!;
    const p = w.coreOf(1 - i)!;
    const d = Math.hypot(p.pos.x - c.pos.x, p.pos.y - c.pos.y);
    const attached = c.hookState === HOOK_GRABBED || c.hookState === HOOK_FLYING;
    acts.length = 0;
    acts.push(ACT_NONE);
    if (attached) acts.push(ACT_HOLD);
    if (w.isAlive(1 - i) && d < ROPE_REACH_PX && d > HOOK_START_PX) acts.push(ACT_THROW_PARTNER);
    if (w.isAlive(1 - i) && d < HAMMER_REACH_PX && w.reloadOf(i) === 0 && fired[i] === 0) {
      acts.push(ACT_HAMMER_PARTNER);
      if (o.hammerHeld && c.hookState === HOOK_GRABBED && c.hookedPlayer === 1 - i) acts.push(ACT_HAMMER_HELD);
    }

    const partner = i === o.partner;
    if (partner) acts.length = 1;
    const anchors = !partner && o.anchors > 0 && o.anchorsFrom !== null ? o.anchorsFrom(c.pos.x, c.pos.y).slice(0, o.anchors) : [];
    const jumps = canJump(i) ? 1 : 0;
    for (let dir = -1; dir <= 1; dir++) {
      for (let jump = 0; jump <= jumps; jump++) {
        for (const a of acts) out.push(encodeDuo(dir, jump, a, 0));
        for (const ang of anchors) out.push(encodeDuo(dir, jump, ACT_THROW_ANCHOR, ang));
      }
    }
    return out;
  };

  const flyTop = (): number => {
    if (!w.isAlive(0) || !w.isAlive(1)) return -1;
    for (let i = 0; i < 2; i++) {
      const c = w.coreOf(i)!;
      if (w.freezeTicksOf(i) > 0 || c.solo || c.liveFrozen) return -1;
    }
    const top = w.coreOf(0)!.pos.y < w.coreOf(1)!.pos.y ? 0 : 1;
    const ct = w.coreOf(top)!;
    const cb = w.coreOf(1 - top)!;
    const dy = cb.pos.y - ct.pos.y;
    if (dy < FLY_MIN_DY || Math.hypot(cb.pos.x - ct.pos.x, dy) >= HAMMER_REACH_PX) return -1;
    if (w.reloadOf(1 - top) !== 0 || cb.hammerHitDisabled || ct.hookHitDisabled) return -1;
    if (!(ct.hookState === HOOK_IDLE || (ct.hookState === HOOK_GRABBED && ct.hookedPlayer === 1 - top))) return -1;
    if (!(fieldOf[top](ct.pos.x, ct.pos.y - FLY_UP_PX) < fieldOf[top](ct.pos.x, ct.pos.y))) return -1;
    return top;
  };

  const spKinds: number[][] = [[], [], [], [], [], []];
  const opActors: number[][] = [[], [], []];
  const predW = o.ops ? opsRollWorld(col) : w;
  const predBuf = new Float64Array(o.ops ? 2 * S : 0);
  const rollTicks = { n: 0, tried: 0, safe: 0 };

  const catchMemo = new Map<number, number>();
  let catchOffUntil = 0;
  let urgent = false;

  const offerOps = (): void => {
    urgent = false;
    for (let k = 0; k < 3; k++) opActors[k].length = 0;
    if (!w.isAlive(0) || !w.isAlive(1)) return;
    const on = [o.opsDrag, o.opsCatch, o.opsFling];
    const actorsOf = [dragActors, catchActors, flingActors];
    for (let k = 0; k < 3; k++) {
      if (!on[k] || (o.opsForce > 0 && o.opsForce - 1 !== k)) continue;
      const a0 = actorsOf[k](col, w);

      const a = o.partner < 0 ? a0 : a0.filter((t) => t !== o.partner);
      if (a.length === 0) continue;
      counters.opCan[k]++;

      if (k === OP_CATCH && o.opsForce === 0 && catchUrgent(w, a)) urgent = true;
      else if (o.opsForce === 0 && rng.next() >= (o.opsShares[k] ?? 1)) continue;
      counters.opOffered[k]++;
      opActors[k] = a;
      spKinds[3 + k].push(k, 0, 0);
    }
  };
  const specialsOf = (l0: readonly number[], l1: readonly number[]): void => {
    for (const k of spKinds) k.length = 0;
    let out = spKinds[0];
    const rescuer = o.hammerHit ? hammerHitRescuerOf(col, w, o.partner) : -1;
    if (rescuer >= 0) {
      const jumps = canJump(rescuer) ? 1 : 0;
      for (const k of HH_OFFER) {
        const cf = encodeHammerHit(0, 0, HH_FROZEN, k);
        for (let dir = -1; dir <= 1; dir++) {
          for (let jump = 0; jump <= jumps; jump++) {
            const cr = encodeHammerHit(dir, jump, HH_RESCUER, k);
            out.push(rescuer === 0 ? cr : cf, rescuer === 0 ? cf : cr, HH_TICKS[k]);
          }
        }
      }
    }
    out = spKinds[1];
    const top = o.fly && o.partner < 0 ? flyTop() : -1;
    if (top >= 0) {
      for (const cycles of FLY_CYCLES) {
        for (let dir = -1; dir <= 1; dir++) {
          const ct = encodeFly(dir, FLY_TOP, cycles);
          const cb = encodeFly(dir, FLY_BOTTOM, cycles);
          out.push(top === 0 ? ct : cb, top === 0 ? cb : ct, cycles * FLY_CYCLE_TICKS);
        }
      }
    }
    out = spKinds[2];
    if (o.longHold.length > 0 && w.isAlive(0) && w.isAlive(1)) {
      const z0 = w.freezeTicksOf(0) > 0;
      if (z0 !== w.freezeTicksOf(1) > 0) {
        const fr = z0 ? 1 : 0;
        for (const c of fr === 0 ? l0 : l1) {
          const act = decodeDuo(c).act;
          if (act !== ACT_THROW_ANCHOR && act !== ACT_THROW_PARTNER && act !== ACT_HOLD) continue;
          for (const len of o.longHold) out.push(fr === 0 ? c : DUO_WAIT, fr === 0 ? DUO_WAIT : c, len);
        }
      }
    }
    if (o.ops) offerOps();
  };

  const tally = (): void => {
    if (o.ops) for (const c of list) for (let k = 0; k < 3; k++) if (c.el.some((e) => e !== null && ((e.opm >> k) & 1) === 1)) counters.opCells[k]++;
  };

  const overBudget = (): boolean => counters.simTicks >= o.maxTicks || (o.clock !== null && o.timeLimitMs !== Infinity && o.clock() - t0 > o.timeLimitMs);
  const cur: ClimbSlot[] = [{ dir: 0, jump: 0, hook: 0, aim: 0, fire: 0 }, { dir: 0, jump: 0, hook: 0, aim: 0, fire: 0 }];
  fillSlot(cur[0], 0);
  fillSlot(cur[1], 1);
  const minSlots = Math.max(1, Math.floor(o.minChunk / 2));
  const maxSlots = Math.max(minSlots, Math.floor(o.maxChunk / 2));
  const longSlots = Math.max(maxSlots, Math.floor(o.longChunk / 2));
  const macroScratch = new Int32Array((Math.max(1, o.macroMax) * decisionSlots(o.longHold, o.ops) + (o.frozenWait ? STRETCH_SLOTS : 0)) * 2 * SLOT_INTS);

  let from: Node = root;
  let met = 0;
  let t = 0;
  let chunk: Int32Array = NONE;
  const metAt = [-1, -1];
  const minF = [0, 0];
  const made: Node[] = [];
  const res: { found: ClimbFound | null } = { found: null };

  const writeSlot = (s: number): void => {
    for (let i = 0; i < 2; i++) {
      const x = inp[i];
      const b = s * 2 * SLOT_INTS + i * SLOT_INTS;
      chunk[b] = x.direction + 1 + (x.jump << 2) + (x.hook << 3) + (x.fire << 4);
      chunk[b + 1] = x.targetX;
      chunk[b + 2] = x.targetY;
    }
  };

  const playSlot = (s: number): number => {
    for (let k = 0; k < 2; k++) {

      const live0 = w.isAlive(0);
      const live1 = w.isAlive(1);
      const offBefore = sacW !== null && !sacW.switchActive(0, o.sacrifice as number);
      w.setInput(0, inp[0]);
      w.setInput(1, inp[1]);
      w.step();
      t++;
      counters.simTicks++;

      if (ww !== null && ww.anomaly() !== 0) {
        counters.wasmAnomaly++;
        return 1;
      }
      for (let i = 0; i < 2; i++) {
        if (!w.isAlive(i)) {

          if (sacW === null) return 1;
          if (!(i === 0 ? live0 : live1)) {
            ownF[i] = 0;
            continue;
          }
          if (!offBefore || !w.isAlive(1 - i)) return 1;
          met |= 1 << i;
          metAt[i] = t;
          ownF[i] = 0;
          continue;
        }
        const c = w.coreOf(i)!;
        const f = fieldOf[i](c.pos.x, c.pos.y);
        if (Number.isFinite(f)) {
          if (f < minF[i]) minF[i] = f;
          ownF[i] = f;
        } else ownF[i] = f0[i];
        if ((met & (1 << i)) === 0 && goalMet(col, goal, w, i, o.carry)) {
          met |= 1 << i;
          metAt[i] = t;
        }
        if (helper >= 0) {

          if ((met & (1 << i)) !== 0) ownF[i] = 0;
          if (i === helper) {
            if (ownF[i] < counters.helperLeft) {
              counters.helperLeft = ownF[i];
              counters.helperAt = [c.pos.x, c.pos.y];
            }
            if ((met & (1 << i)) !== 0) {
              if (!counters.helperMet) counters.helperMetWork = counters.simTicks;
              counters.helperMet = true;
              if (counters.helperMetTick < 0 || metAt[i] < counters.helperMetTick) counters.helperMetTick = metAt[i];
            }
          }
        }
      }

      if (goal.partnerPass === true && (met === 1 || met === 2)) {
        const i = met === 1 ? 1 : 0;
        if (partnerPassMet(col, w, i)) {
          met |= 1 << i;
          metAt[i] = t;
        }
      }
    }

    if (fired[0] !== 0 || fired[1] !== 0) return 0;

    if (o.frozenWait && met !== 3 && w.freezeTicksOf(0) > 0 && w.freezeTicksOf(1) > 0) return 0;
    const key = cellKey(met);
    curKey = key;
    if (o.checkKeys) checkKey(key, met);
    const old = cells.get(key);
    if (old !== undefined && (old.kA !== keyA || old.kB !== keyB || old.kC !== keyC)) counters.keyClash++;
    const both = met === 3;
    if (o.elites > 1) eliteMetrics(met);
    const wins = winsOf(old, t);
    if (!both && wins === 0) return 0;
    saveBuf();
    const node = mkNode(t, from, chunk, s + 1, met, metAt, minF, ownF);
    if (both) {

      const r = soundJointEnd(col, soundW, buf, node.flags, (w.isAlive(0) ? 0 : 1) | (w.isAlive(1) ? 0 : 2), false, o.partner);
      counters.simTicks += r.ticks;
      if (r.sound) {
        const tapes = tapesOf(node);
        counters.simTicks += t;
        if (replaysTo(node, tapes)) {
          counters.cells = list.length;
          counters.bestScore = Math.max(bestScore, node.score);
          counters.endHH = node.hh;
          counters.endOps = node.opm;
          res.found = { tapes, ticks: t, metAt: [metAt[0], metAt[1]] };
          return 2;
        }
        counters.mismatch++;
        return 0;
      }
    }
    if (wins === 0 || t >= o.windowTicks) return 0;
    if (!store(node, wins, old)) return 0;
    made.push(node);
    if (o.verify) {
      counters.checks++;
      if (!replaysTo(node, tapesOf(node))) throw new Error(`explore: node at tick ${t} (cell ${key}) does not replay to its state`);
    }
    return 0;
  };

  const dec: { c0: number; c1: number; ticks: number; special: boolean; op: OpPlan | null } = { c0: 0, c1: 0, ticks: 4, special: false, op: null };
  let haveDec = false;
  const l0: number[] = [];
  const l1: number[] = [];
  const tmp = emptyInput();
  const aim: number[][] = [[0, 0], [0, 0]];
  const startIdle = [false, false];

  const drawOp = (kind: number): boolean => {
    let cand = opActors[kind];

    if (kind === OP_CATCH && urgent && cand.length > 1) {
      const fast = cand.filter((a) => w.coreOf(1 - a)!.vel.y > CATCH_URGENT_VY);
      if (fast.length > 0) cand = fast;
    }
    const actor = cand.length === 1 ? cand[0] : cand[rng.int(cand.length)];
    let plan: OpPlan | null;
    if (kind === OP_DRAG) plan = dragPlan(col, w, actor, rng);
    else if (kind === OP_FLING) plan = flingPlan(col, w, actor, rng);
    else {
      const ca = w.coreOf(actor)!;
      const cp = w.coreOf(1 - actor)!;
      const key = ((Math.floor(ca.pos.x / 128) & 1023) | ((Math.floor(ca.pos.y / 128) & 1023) << 10)) * 1048576 + ((Math.floor(cp.pos.x / 128) & 1023) | ((Math.floor(cp.pos.y / 128) & 1023) << 10));

      const credit = catchMemo.get(key) ?? o.opsCatchFails;
      if (t < catchOffUntil || credit <= 0 || counters.catchTicks > o.opsCatchBudget * counters.simTicks) {
        counters.catchSkips++;
        return false;
      }
      rollTicks.n = 0;
      rollTicks.tried = 0;
      rollTicks.safe = 0;
      plan = catchPlan(col, w, predW, predBuf, actor, rng, rollTicks, o.opsCatchStuck);
      counters.simTicks += rollTicks.n;
      counters.catchTicks += rollTicks.n;

      if (rollTicks.safe > 0) catchOffUntil = t + rollTicks.safe;

      if (catchMemo.size >= CATCH_MEMO_MAX) catchMemo.clear();
      if (plan !== null) catchMemo.set(key, Math.min(CATCH_CREDIT_MAX, credit + 1));
      else if (rollTicks.tried > 0) {
        catchOffUntil = t + CATCH_OFF_TICKS;
        catchMemo.set(key, credit - 1);
      } else if (rollTicks.safe === 0) {

        catchOffUntil = t + CATCH_OFF_TICKS;
      }
    }
    if (plan === null) {
      counters.opNoPlan[kind]++;
      return false;
    }
    if (kind === OP_DRAG) counters.decDrag++;
    else if (kind === OP_CATCH) counters.decCatch++;
    else counters.decFling++;
    dec.op = plan;
    dec.ticks = plan.ticks;
    dec.special = false;
    return true;
  };
  const decide = (): void => {
    macrosOf(0, l0);
    macrosOf(1, l1);
    if (o.pSpecial > 0) specialsOf(l0, l1);
    else for (const k of spKinds) k.length = 0;
    let keep0 = false;
    let keep1 = false;

    if (o.opsForce > 0 && spKinds[2 + o.opsForce].length > 0 && drawOp(o.opsForce - 1)) {
      haveDec = true;
      return;
    }

    if (o.ops && o.pSpecial > 0 && urgent) {
      if (drawOp(OP_CATCH)) {
        haveDec = true;
        return;
      }
      spKinds[3 + OP_CATCH].length = 0;
    }
    if (haveDec && rng.next() < o.repeatDecision) {
      if (dec.op !== null) {

        const kind = dec.op.kind;
        if (spKinds[3 + kind].length > 0) {
          if (drawOp(kind)) return;
          spKinds[3 + kind].length = 0;
        }
      } else if (dec.special) {
        for (const sp of spKinds) for (let j = 0; j < sp.length; j += 3) if (sp[j] === dec.c0 && sp[j + 1] === dec.c1 && sp[j + 2] === dec.ticks) return;
      } else {
        keep0 = l0.includes(dec.c0);
        keep1 = l1.includes(dec.c1);
      }
    }

    const offered = spKinds.filter((k) => k.length > 0);
    if (!keep0 && !keep1 && offered.length > 0 && rng.next() < o.pSpecial) {
      const kind = rng.int(offered.length);
      const sp = offered[kind];
      const opKind = spKinds.indexOf(sp) - 3;
      if (opKind >= 0) {

        if (drawOp(opKind)) {
          haveDec = true;
          return;
        }
      } else {
        if (sp === spKinds[0]) counters.decHH++;
        else if (sp === spKinds[1]) counters.decFly++;
        else counters.decHold++;
        const j = rng.int(sp.length / 3) * 3;
        dec.c0 = sp[j];
        dec.c1 = sp[j + 1];
        dec.ticks = sp[j + 2];
        dec.special = true;
        dec.op = null;
        haveDec = true;
        return;
      }
    }
    if (!keep0) dec.c0 = l0[rng.int(l0.length)];
    if (!keep1) dec.c1 = l1[rng.int(l1.length)];
    dec.ticks = 4;
    dec.special = false;
    dec.op = null;
    haveDec = true;
  };

  const playOp = (plan: OpPlan, s0: number, limit: number): number => {
    runOps |= 1 << plan.kind;
    const tr = o.opsTrace;
    let ev: OpTrace | null = null;
    if (tr !== null) {
      cellKey(met);
      const c0 = w.coreOf(0)!;
      const c1 = w.coreOf(1)!;
      ev = { kind: plan.kind, actor: plan.actor, v: plan.v.slice(), t0: t, t1: t, cls, x0: [c0.pos.x, c1.pos.x], y0: [c0.pos.y, c1.pos.y], f0: [ownF[0], ownF[1]], z0: [w.freezeTicksOf(0), w.freezeTicksOf(1)], x1: [], y1: [], f1: [], z1: [], died: false, cut: false, grabbed: 0, vmax: 0, nodes: 0, cells: 0, score0: scoreOf(ownF[0], ownF[1]), scoreBest: -Infinity };
    }
    const made0 = made.length;
    const created0 = counters.created;
    let s = s0;
    let ret = 0;
    let tk = 0;
    for (; tk < plan.ticks && s < limit; tk += 2, s++) {
      opSlotInput(col, w, plan, tk, inp, fired);
      writeSlot(s);
      const r = playSlot(s);
      if (ev !== null && w.isAlive(0) && w.isAlive(1)) {
        const ca = w.coreOf(plan.actor)!;
        const cp = w.coreOf(1 - plan.actor)!;
        if (ca.hookState === HOOK_GRABBED && ca.hookedPlayer === 1 - plan.actor) ev.grabbed += 2;
        const v = Math.hypot(cp.vel.x, cp.vel.y);
        if (v > ev.vmax) ev.vmax = v;
      }
      if (r === 1) ret = -1 - s;
      else if (r === 2) ret = -1000000 - s;
      if (r !== 0) break;
    }
    if (ev !== null && tr !== null) {
      ev.t1 = t;
      ev.died = !w.isAlive(0) || !w.isAlive(1);
      ev.cut = ret === 0 && tk < plan.ticks;
      for (let i = 0; i < 2; i++) {
        const c = w.coreOf(i);
        ev.x1.push(c === undefined ? NaN : c.pos.x);
        ev.y1.push(c === undefined ? NaN : c.pos.y);
        ev.f1.push(ownF[i]);
        ev.z1.push(w.isAlive(i) ? w.freezeTicksOf(i) : -1);
      }
      ev.nodes = made.length - made0;
      ev.cells = counters.created - created0;
      for (let j = made0; j < made.length; j++) if (made[j].score > ev.scoreBest) ev.scoreBest = made[j].score;
      tr(ev);
    }
    return ret !== 0 ? ret : s;
  };

  const playDecision = (s0: number, limit: number): number => {
    if (dec.op !== null) return playOp(dec.op, s0, limit);
    for (let i = 0; i < 2; i++) {
      const c = w.coreOf(i)!;
      startIdle[i] = c.hookState === HOOK_IDLE;
    }
    aimAtPartner(w, aim);
    const hh = isHammerHit(dec.c0) || isHammerHit(dec.c1);
    if (hh) runHH = true;
    if (decodeDuo(dec.c0).act === ACT_HAMMER_HELD || decodeDuo(dec.c1).act === ACT_HAMMER_HELD) counters.decHeld++;
    let s = s0;
    for (let tk = 0; tk < dec.ticks && s < limit; tk += 2, s++) {
      if (hh && tk > 0) aimAtPartner(w, aim);
      for (let i = 0; i < 2; i++) {
        duoInput(i === 0 ? dec.c0 : dec.c1, tk, startIdle[i], aim[i][0], aim[i][1], tmp);
        const x = inp[i];
        x.direction = tmp.direction;
        x.jump = tmp.jump;
        x.hook = tmp.hook;
        x.wantedWeapon = 1;
        x.targetX = tmp.targetX;
        x.targetY = tmp.targetY;
        const fire = tmp.fire === 1 && fired[i] === 0 && w.reloadOf(i) === 0 && w.freezeTicksOf(i) === 0 ? 1 : 0;
        x.fire = fire;
        fired[i] = fire;
      }
      writeSlot(s);
      const r = playSlot(s);
      if (r === 1) return -1 - s;
      if (r === 2) return -1000000 - s;
    }
    return s;
  };

  const playStretch = (s0: number, limit: number): number => {
    let s = s0;
    while (s < limit && w.freezeTicksOf(0) > 0 && w.freezeTicksOf(1) > 0) {
      let stuck = true;
      for (let i = 0; i < 2 && stuck; i++) {
        const c = w.coreOf(i)!;
        const rest = Math.abs(c.vel.x) <= 0.01 && Math.abs(c.vel.y) <= 0.01;
        if (!(rest && (w.isDeepFrozen(i) || col.isAnyFreeze(c.pos.x, c.pos.y)))) stuck = false;
      }
      if (stuck) break;
      for (let i = 0; i < 2; i++) {
        const x = inp[i];
        x.direction = 0;
        x.jump = 0;
        x.hook = 0;
        x.fire = 0;
        x.wantedWeapon = 1;
        x.targetX = 0;
        x.targetY = -1;
        fired[i] = 0;
      }
      writeSlot(s);
      counters.stretchSlots++;
      const r = playSlot(s);
      if (r === 1) return -1 - s;
      if (r === 2) return -1000000 - s;
      s++;
    }
    return s;
  };

  const traceArchive = (): void => {
    if (o.archiveTrace === null) return;
    const rows = new Float64Array(list.length * ARCHIVE_ROW);
    for (let j = 0; j < list.length; j++) {
      const c = list[j];
      const n = c.el[CRIT_EARLIEST]!;
      const b = j * ARCHIVE_ROW;
      rows[b] = c.score;
      rows[b + 1] = c.chosen;
      rows[b + 2] = c.cls;
      rows[b + 3] = n.ticks;
      rows[b + 4] = n.met;
      rows[b + 5] = n.opm;
      loadJoint(w, pool, n.slot * 2 * S, n.flags);
      for (let i = 0; i < 2; i++) {
        const k = w.coreOf(i)!;
        const f = field(k.pos.x, k.pos.y);
        rows[b + 6 + 4 * i] = k.pos.x;
        rows[b + 7 + 4 * i] = k.pos.y;
        rows[b + 8 + 4 * i] = w.freezeTicksOf(i);
        rows[b + 9 + 4 * i] = Number.isFinite(f) ? f : f0[i];
      }
    }
    o.archiveTrace(rows, list.length);
  };
  while (!overBudget()) {
    from = select();
    counters.chunks++;
    if (from.opm !== 0) for (let k = 0; k < 3; k++) if (((from.opm >> k) & 1) === 1) counters.opSel[k]++;
    loadJoint(w, pool, from.slot * 2 * S, from.flags);
    for (let i = 0; i < 2; i++) {

      if (from !== root) w.clearInputEdges(i, 0, 1);
      w.setTuneZone(i, i === 0 ? from.zone0 : from.zone1);
    }
    fired[0] = 0;
    fired[1] = 0;
    catchOffUntil = 0;

    const room = Math.max(1, Math.floor((o.windowTicks - from.ticks) / 2));
    met = from.met;
    gCur = from.gf;
    metAt[0] = from.metAt0;
    metAt[1] = from.metAt1;
    minF[0] = from.minF0;
    minF[1] = from.minF1;
    t = from.ticks;
    made.length = 0;
    runHH = from.hh;
    runOps = from.opm;
    if (o.macroP > 0 && rng.next() < o.macroP) {
      counters.macroChunks++;
      const decisions = o.macroMin + rng.int(o.macroMax - o.macroMin + 1);
      const limit = Math.min(room, macroScratch.length / (2 * SLOT_INTS));
      chunk = macroScratch;
      haveDec = false;
      let s = 0;

      const dLimit = o.frozenWait ? Math.min(room, macroScratch.length / (2 * SLOT_INTS) - STRETCH_SLOTS) : limit;
      for (let d = 0; d < decisions && s < dLimit; d++) {
        decide();
        s = playDecision(s, dLimit);
        if (s < 0) break;
      }
      if (o.frozenWait && s >= 0) s = playStretch(s, limit);
      if (s <= -1000000) {
        tally();
        traceArchive();
        return { found: res.found, counters };
      }
      const used = s < 0 ? -1 - s : s;

      if (made.length > 0) {
        const own = macroScratch.slice(0, used * 2 * SLOT_INTS);
        for (const n of made) n.chunk = own;
      }
      continue;
    }
    const nSlots = Math.min(room, rng.next() < o.longShare ? maxSlots + rng.int(longSlots - maxSlots + 1) : minSlots + rng.int(maxSlots - minSlots + 1));
    chunk = new Int32Array(nSlots * 2 * SLOT_INTS);
    for (let s = 0; s < nSlots; s++) {
      for (let i = 0; i < 2; i++) {
        if (s === 0 || rng.next() >= o.repeat) fillSlot(cur[i], i);
        slotInput(i, cur[i]);
      }
      writeSlot(s);
      const r = playSlot(s);
      if (r === 1) break;
      if (r === 2) {
        tally();
        traceArchive();
        return { found: res.found, counters };
      }
    }
  }
  counters.cells = list.length;
  counters.bestScore = bestScore;
  counters.classes = classList.filter((l) => l.length > 0).length;
  tally();
  traceArchive();
  return { found: null, counters };
  }
}

const WASM_CLOCK_TICKS = 20000;

function wasmExplorerOf(ww: WasmDuoSim, col: Collision, goal: PathGoal, field: (x: number, y: number) => number, o: ExploreOpts, f0: readonly number[], prefer: readonly number[], progMul: number, lagMul: number, leadMul: number, cap: number): WasmExplorer | null {

  if (!Number.isInteger(o.elites) || !Number.isInteger(o.sample)) return null;
  const grid = wasmFieldGrid(col, field);
  if (grid === null) return null;
  const slotAims: number[] = [];
  for (let a = 0; a < o.angles; a++) slotAims.push(Math.round(Math.cos((a / o.angles) * 2 * Math.PI) * 256) + 0, Math.round(Math.sin((a / o.angles) * 2 * Math.PI) * 256) + 0);
  const throwAims: number[] = [];
  for (let a = 0; a < THROW_DIRS; a++) throwAims.push(Math.round(Math.cos((a / THROW_DIRS) * 2 * Math.PI) * 256), Math.round(Math.sin((a / THROW_DIRS) * 2 * Math.PI) * 256));
  const minSlots = Math.max(1, Math.floor(o.minChunk / 2));
  const maxSlots = Math.max(minSlots, Math.floor(o.maxChunk / 2));
  const longSlots = Math.max(maxSlots, Math.floor(o.longChunk / 2));
  const cfg = new Array<number>(EX_CFG_LEN).fill(0);
  cfg[0] = o.angles;
  cfg[1] = o.repeat;
  cfg[2] = o.longShare;
  cfg[3] = minSlots;
  cfg[4] = maxSlots;
  cfg[5] = longSlots;
  cfg[6] = o.macroP;
  cfg[7] = o.macroMin;
  cfg[8] = o.macroMax;
  cfg[10] = o.repeatDecision;
  cfg[11] = o.pSpecial;
  cfg[12] = o.anchors > 0 && o.anchorsFrom !== null ? 1 : 0;
  cfg[13] = o.hammerHit ? 1 : 0;
  cfg[14] = o.fly ? 1 : 0;
  cfg[15] = o.hammerHeld ? 1 : 0;
  cfg[16] = o.carry ? 1 : 0;
  cfg[17] = o.elites;
  cfg[18] = o.eliteSpeedMargin;
  cfg[19] = progMul;
  cfg[20] = lagMul;
  cfg[21] = o.lagClamp;
  cfg[22] = o.octants;
  cfg[23] = o.bands[0];
  cfg[24] = o.bands[1];
  cfg[25] = o.bands[2];
  cfg[26] = o.keyGround ? 1 : 0;
  cfg[27] = o.leadTiles;
  cfg[28] = leadMul;
  cfg[29] = longSlots;
  cfg[30] = Math.max(1, o.macroMax) * decisionSlots(o.longHold, false);
  cfg[31] = f0[0];
  cfg[32] = f0[1];
  cfg[33] = prefer[0];
  cfg[34] = prefer[1];
  cfg[35] = o.anchorsFrom !== null ? Math.max(0, o.anchorsOwn) : 0;
  cfg[36] = Math.min(64, Math.max(0, o.anchors));
  cfg[37] = o.sample;
  cfg[38] = o.floor;
  cfg[39] = o.classSelect;
  for (let c = 0; c < 3; c++) cfg[40 + c] = o.eliteWeights[c] ?? 1;
  cfg[43] = o.ownScore ? 1 : 0;
  cfg[44] = o.windowTicks;
  cfg[45] = o.maxTicks;
  cfg[46] = cap;

  const rays: number[] = [];
  for (let i = 0; i < THROW_DIRS; i++) rays.push(Math.cos((i / THROW_DIRS) * 2 * Math.PI), Math.sin((i / THROW_DIRS) * 2 * Math.PI));
  const e = new WasmExplorer(ww, cfg, o.longHold, grid, slotAims, throwAims, rays);
  e.setGoal(goal);
  e.anchors = o.anchorsFrom;
  e.anchorMax = Math.min(64, Math.max(0, o.anchors));
  return e;
}
