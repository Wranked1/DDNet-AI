import type { Collision } from "../core/collision.ts";
import type { DuoSim } from "../core/wasmSim.ts";
import { HOOK_FLYING, HOOK_GRABBED, HOOK_IDLE } from "../core/characterCore.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { CANTMOVE_DOWN, PHYSICAL_SIZE, TILE_SWITCHCLOSE, TILE_SWITCHTIMEDCLOSE, TUNING } from "../core/tuning.ts";
import { DD_FLAT_SWITCHES, FLAT_ALIVE, FLAT_DEEP_FROZEN, FLAT_FREEZE_LEFT, FLAT_HOOKED_PLAYER, FLAT_HOOK_STATE, FLAT_JUMPED, FLAT_POS_X, FLAT_POS_Y, FLAT_RELOAD, FLAT_STRIDE, FLAT_VEL_X, FLAT_VEL_Y, FLAT_WEAPON, SimWorld, draggerCountOf, draggerFlatOffsetOf, flatStrideOf, gunCountOf, ninjaFlatOffsetOf, plasmaFlatOffsetOf, plasmaSlotsOf, telegunFlatOffsetOf } from "../core/world.ts";
import { NINJA_KEY_FIELDS, PathSearcher, goalReached, ninjaKeyInto } from "./pathfind.ts";
import { ROPE_RELEASE_TICKS, ROPE_SAVE_STEPS, lostTee, ropeHoldInput, ropeLetsGo, ropeMissed } from "./goresJudge.ts";
import type { PathGoal, PathSearchOpts } from "./pathfind.ts";
import { ACT_FLY, ACT_HAMMER_HELD, ACT_HAMMER_PARTNER, ACT_HOLD, ACT_NONE, ACT_THROW_ANCHOR, ACT_THROW_PARTNER, DUO_MACRO_TICKS, DUO_WAIT, FLY_BOTTOM, FLY_CYCLE_TICKS, FLY_TOP, HH_FROZEN, HH_RESCUER, HH_TICKS, aimAtPartner, decodeDuo, duoInput, duoWorld, encodeDuo, encodeFly, encodeHammerHit, flyPressesAt, hammerHitPressesAt, isHammerAct, isHammerHit, jointFlagsOf, loadJoint, replayJoint } from "./duoReplay.ts";

const TILE = 32;

const DD_FLAGS = 3;

export const HAMMER_REACH_PX = 63;

export const ROPE_REACH_PX = TUNING.hookLength - 4;

export const DUO_END_PX = 32;

export const FREEZE_TRAP_COST = 400;

export type StationOpts = { holder: number; number: number; openers: readonly number[]; field: Float32Array; doorAt: number; parkOk: boolean; cells?: readonly number[]; leanHolder?: boolean; goalTile?: number };
export type JointOpts = { beam: number; maxDepth: number; maxTicks: number; anchors: number; maxPlays: number; timeLimitMs: number; log: boolean; carry: boolean; clock: () => number; endPx: number; doorTiles: readonly number[] | null; freeEnds: boolean; longHold: readonly number[]; hammerHeld: boolean; sacrifice: { tee: number; number: number } | null; station: StationOpts | null; fly: boolean; hammerHit: boolean; partner?: number; score?: JointScore; end?: JointEnd };

export type JointScore = (st: Float64Array, S: number, bits: number, tick: number) => number;

export type JointEnd = (st: Float64Array, S: number, bits: number, tick: number) => boolean;

export const LONG_HOLD_TICKS: readonly number[] = [2 * DUO_MACRO_TICKS, 3 * DUO_MACRO_TICKS];

export const FLY_CYCLES: readonly number[] = [1, 2];
export const FLY_MIN_DY = 20;
export const FLY_UP_PX = 2 * TILE;

export const HH_OFFER: readonly number[] = [1, 3, 5];
export const HH_BELOW_PX = 64;
export const wallClockMs = (): number => performance.now();
export const cpuClockMs = (): number => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};

export function hardWallClock(base: () => number, real: () => number, capS: number, hardS: number): () => number {
  const c0 = base();
  const r0 = real();
  const k = capS / hardS;
  return (): number => Math.max(base(), c0 + (real() - r0) * k);
}
export const DEFAULT_JOINT: JointOpts = { beam: 200, maxDepth: 120, maxTicks: 600, anchors: 6, maxPlays: 3_000_000, timeLimitMs: 3_000_000, log: false, carry: false, clock: wallClockMs, endPx: DUO_END_PX, doorTiles: null, freeEnds: true, longHold: LONG_HOLD_TICKS, hammerHeld: true, sacrifice: null, station: null, fly: true, hammerHit: false };

export const CARGO_REST_V = 0.05;

export function cargoRestsOn(col: Collision, l: { row: number; x0: number; x1: number; stop?: true }, x: number, y: number, vx: number, vy: number): boolean {
  const half = PHYSICAL_SIZE / 2;
  if (Math.abs(vx) >= CARGO_REST_V || Math.abs(vy) >= CARGO_REST_V) return false;
  if (Math.floor((y + half + 5) / TILE) - 1 !== l.row) return false;
  if (x < l.x0 * TILE - half || x >= (l.x1 + 1) * TILE + half) return false;
  return col.isSolid(x + half, y + half + 5) || col.isSolid(x - half, y + half + 5) || (l.stop === true && (col.getMoveRestrictions({ x, y }) & CANTMOVE_DOWN) !== 0);
}

export const CARRIER_STOP_VX = 2;
export function carrierStandsAt(col: Collision, x: number, y: number, vx: number, vy: number): boolean {
  const half = PHYSICAL_SIZE / 2;
  return Math.abs(vy) < CARGO_REST_V * 10 && Math.abs(vx) < CARRIER_STOP_VX && (col.isSolid(x + half, y + half + 5) || col.isSolid(x - half, y + half + 5));
}

export function inBoxes(boxes: readonly { x0: number; y0: number; x1: number; y1: number }[], x: number, y: number): boolean {
  const tx = Math.floor(x / TILE);
  const ty = Math.floor(y / TILE);
  return boxes.some((b) => tx >= b.x0 && tx <= b.x1 && ty >= b.y0 && ty <= b.y1);
}

export function goalMet(col: Collision, goal: PathGoal, w: DuoSim, i: number, carry: boolean): boolean {

  if (goal.switchOff !== undefined) return false;
  if (goal.cargoRest !== undefined) {

    for (const c of [0, 1]) {
      const q = 1 - c;
      if (!w.isAlive(c) || !w.isDeepFrozen(c) || !w.isAlive(q) || w.isDeepFrozen(q) || w.freezeTicksOf(q) > 0) continue;
      const a = w.coreOf(c)!;
      const b = w.coreOf(q)!;

      if (goal.cargoHeld === true) {
        if (goal.carrierZone !== undefined && inBoxes(goal.carrierZone, b.pos.x, b.pos.y) && b.hookState === HOOK_GRABBED && b.hookedPlayer < 0 && Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y) <= ROPE_REACH_PX) return true;
        continue;
      }
      if (goal.cargoRest.some((l) => cargoRestsOn(col, l, a.pos.x, a.pos.y, a.vel.x, a.vel.y)) && (goal.cargoAlone === true || Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y) <= ROPE_REACH_PX) && (goal.carrierZone === undefined || inBoxes(goal.carrierZone, b.pos.x, b.pos.y)) && (goal.carrierStop !== true || carrierStandsAt(col, b.pos.x, b.pos.y, b.vel.x, b.vel.y))) return true;
    }
    return false;
  }
  const c = w.coreOf(i)!;
  const frozen = w.freezeTicksOf(i) > 0;
  if (goalReached(col, goal, c.pos.x, c.pos.y, c.vel.x, frozen, c.vel.y)) return true;
  if (!carry || !frozen || !goalReached(col, goal, c.pos.x, c.pos.y, c.vel.x, false, c.vel.y)) return false;
  const j = 1 - i;
  if (!w.isAlive(j) || w.freezeTicksOf(j) > 0) return false;
  const p = w.coreOf(j)!;
  return Math.hypot(p.pos.x - c.pos.x, p.pos.y - c.pos.y) <= ROPE_REACH_PX;
}

export function partnerPassMet(col: Collision, w: DuoSim, i: number): boolean {
  const j = 1 - i;
  if (!w.isAlive(i) || w.freezeTicksOf(i) <= 0 || !w.isAlive(j) || w.freezeTicksOf(j) > 0) return false;
  const a = w.coreOf(i)!;
  const b = w.coreOf(j)!;
  return Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y) <= ROPE_REACH_PX && col.intersectLineHook({ x: b.pos.x, y: b.pos.y }, { x: a.pos.x, y: a.pos.y }).collision === 0;
}

export function partnerPassMetFlat(col: Collision, st: Float64Array, off: number, S: number, i: number): boolean {
  const o = off + i * S;
  const q = off + (1 - i) * S;
  if (st[o + FLAT_ALIVE] !== 1 || !(st[o + FLAT_FREEZE_LEFT] > 0) || st[q + FLAT_ALIVE] !== 1 || st[q + FLAT_FREEZE_LEFT] > 0) return false;
  const a = { x: st[o + FLAT_POS_X], y: st[o + FLAT_POS_Y] };
  const b = { x: st[q + FLAT_POS_X], y: st[q + FLAT_POS_Y] };
  return Math.hypot(b.x - a.x, b.y - a.y) <= ROPE_REACH_PX && col.intersectLineHook(b, a).collision === 0;
}

export function goalMetFlat(col: Collision, goal: PathGoal, st: Float64Array, off: number, S: number, i: number, carry: boolean): boolean {

  if (goal.switchOff !== undefined) {
    for (const c of [0, 1]) {
      const b = off + c * S;
      if (st[b + FLAT_ALIVE] !== 1 || st[b + FLAT_DEEP_FROZEN] === 1 || st[b + FLAT_FREEZE_LEFT] > 0) continue;
      if (switchActiveIn(col, st, b, goal.switchOff) === false && (goal.carrierZone === undefined || inBoxes(goal.carrierZone, st[b + FLAT_POS_X], st[b + FLAT_POS_Y]))) return true;
    }
    return false;
  }
  if (goal.cargoRest !== undefined) {

    for (const c of [0, 1]) {
      const a = off + c * S;
      const b = off + (1 - c) * S;
      if (st[a + FLAT_ALIVE] !== 1 || st[a + FLAT_DEEP_FROZEN] !== 1 || st[b + FLAT_ALIVE] !== 1 || st[b + FLAT_DEEP_FROZEN] === 1 || st[b + FLAT_FREEZE_LEFT] > 0) continue;

      if (goal.cargoHeld === true) {
        if (goal.carrierZone !== undefined && inBoxes(goal.carrierZone, st[b + FLAT_POS_X], st[b + FLAT_POS_Y]) && st[b + FLAT_HOOK_STATE] === HOOK_GRABBED && st[b + FLAT_HOOKED_PLAYER] < 0 && Math.hypot(st[b + FLAT_POS_X] - st[a + FLAT_POS_X], st[b + FLAT_POS_Y] - st[a + FLAT_POS_Y]) <= ROPE_REACH_PX) return true;
        continue;
      }
      if (goal.cargoRest.some((l) => cargoRestsOn(col, l, st[a + FLAT_POS_X], st[a + FLAT_POS_Y], st[a + FLAT_VEL_X], st[a + FLAT_VEL_Y])) && (goal.cargoAlone === true || Math.hypot(st[b + FLAT_POS_X] - st[a + FLAT_POS_X], st[b + FLAT_POS_Y] - st[a + FLAT_POS_Y]) <= ROPE_REACH_PX) && (goal.carrierZone === undefined || inBoxes(goal.carrierZone, st[b + FLAT_POS_X], st[b + FLAT_POS_Y])) && (goal.carrierStop !== true || carrierStandsAt(col, st[b + FLAT_POS_X], st[b + FLAT_POS_Y], st[b + FLAT_VEL_X], st[b + FLAT_VEL_Y]))) return true;
    }
    return false;
  }
  const o = off + i * S;
  const frozen = st[o + FLAT_FREEZE_LEFT] > 0;
  if (goalReached(col, goal, st[o + FLAT_POS_X], st[o + FLAT_POS_Y], st[o + FLAT_VEL_X], frozen, st[o + FLAT_VEL_Y])) return true;
  if (!carry || !frozen || !goalReached(col, goal, st[o + FLAT_POS_X], st[o + FLAT_POS_Y], st[o + FLAT_VEL_X], false, st[o + FLAT_VEL_Y])) return false;
  const q = off + (1 - i) * S;
  if (st[q + FLAT_ALIVE] !== 1 || st[q + FLAT_FREEZE_LEFT] > 0) return false;
  return Math.hypot(st[q + FLAT_POS_X] - st[o + FLAT_POS_X], st[q + FLAT_POS_Y] - st[o + FLAT_POS_Y]) <= ROPE_REACH_PX;
}

export type JointResult = {
  ticks: number;

  inputs: [PlayerInput[], PlayerInput[]];
  states: Float64Array;
  stride: number;

  metAt: [number, number];
  codes: [number[], number[]];

  stepTicks: number[];

  end: Float64Array;
  flags: number;
  plays: number;
  ms: number;
};

export class JointSearch {
  readonly col: Collision;
  readonly goal: PathGoal;
  readonly o: JointOpts;
  private readonly sim: SimWorld;
  private readonly S: number;

  private readonly ninjaAt: number;
  private readonly ninjaOut = new Int32Array(NINJA_KEY_FIELDS);

  private readonly rawEnd: number;
  private readonly dragAt: number;
  private readonly dragN: number;
  private readonly plasmaAt: number;
  private readonly plasmaGuns: number;
  private readonly plasmaSlots: number;
  private readonly telegunAt: number;
  private readonly searcher: PathSearcher;
  private readonly inp: [PlayerInput, PlayerInput] = [emptyInput(), emptyInput()];
  private readonly soundSim: SimWorld;
  private readonly soundBuf: Float64Array;

  simTicks = 0;

  plays = 0;

  readonly doors: (DoorGoal & { at: number; back: number })[] = [];

  private deadAtStart = 0;

  private holderGoal: PathGoal | null = null;
  private pastMask: Uint8Array | null = null;
  private doorField: Float32Array | null = null;
  private stationDoorAt = NaN;

  constructor(col: Collision, goal: PathGoal, search: Partial<PathSearchOpts>, regionAround: { tx: number; ty: number }, opts: Partial<JointOpts> = {}) {
    this.col = col;
    this.goal = goal;
    this.o = { ...DEFAULT_JOINT, ...opts };
    this.sim = duoWorld(col);
    this.S = this.sim.flatStride;
    this.ninjaAt = ninjaFlatOffsetOf(col);
    this.dragAt = draggerFlatOffsetOf(col);
    this.dragN = draggerCountOf(col);
    this.plasmaAt = plasmaFlatOffsetOf(col);
    this.plasmaGuns = gunCountOf(col);
    this.plasmaSlots = plasmaSlotsOf(col);
    this.telegunAt = telegunFlatOffsetOf(col);
    this.rawEnd = Math.min(...[this.ninjaAt, this.dragAt, this.plasmaAt, this.telegunAt].filter((o) => o >= 0), flatStrideOf(col));
    this.soundSim = duoWorld(col);
    this.soundBuf = new Float64Array(2 * this.S);

    this.searcher = new PathSearcher(col, goal, { ...search, regionMargin: 40 }, regionAround);
    if (this.o.station !== null) {
      const st = this.o.station;
      const W = col.width;
      this.holderGoal = { zone: st.openers.map((t) => ({ x0: t % W, x1: t % W, y0: Math.floor(t / W), y1: Math.floor(t / W) })), spots: [], stop: false, enter: true };

      this.stationDoorAt = st.doorAt;
      if (!Number.isFinite(st.doorAt) && st.cells !== undefined) {
        let at = Infinity;
        for (const t of st.cells) {
          const f = this.searcher.fieldAt((t % W) * TILE + TILE / 2, Math.floor(t / W) * TILE + TILE / 2);
          if (Number.isFinite(f)) at = Math.min(at, f);
        }
        this.stationDoorAt = at;
      }
      const m = stationSidesOf(col, goal, st.number, st.goalTile);
      this.pastMask = m.past;
      this.doorField = m.toDoor;
    }
    if (this.o.doorTiles !== null && this.o.doorTiles.length > 0) {
      for (const g of doorGoalsOf(col, this.o.doorTiles)) {
        let at = Infinity;
        for (const t of g.cells) {
          const f = this.searcher.fieldAt((t % col.width) * TILE + TILE / 2, Math.floor(t / col.width) * TILE + TILE / 2);
          if (Number.isFinite(f)) at = Math.min(at, f);
        }

        let back = Infinity;
        for (const o of g.openers) {
          const f = this.searcher.fieldAt((o % col.width) * TILE + TILE / 2, Math.floor(o / col.width) * TILE + TILE / 2);
          if (Number.isFinite(f)) back = Math.min(back, f);
        }
        this.doors.push({ ...g, at, back: Number.isFinite(back) ? back : 0 });
      }
    }
  }

  private doorScore(reg0: number, reg1: number, bits: number): number {
    const plain = reg0 + reg1;
    const status = this.sim.doorStatusOf(0);
    if (status === undefined) return plain;
    let worst = plain;
    for (const g of this.doors) {
      if (status[g.number] === 0) continue;
      let blocked = false;
      const hold = [2000, 2000];
      for (let i = 0; i < 2; i++) {
        const c = this.sim.coreOf(i)!;
        const tx = Math.floor(c.pos.x / TILE);
        const ty = Math.floor(c.pos.y / TILE);
        const v = tx >= 0 && ty >= 0 && tx < this.col.width && ty < this.col.height ? g.field[ty * this.col.width + tx] : Infinity;
        hold[i] = Number.isFinite(v) ? v : 2000;
        if ((bits & (1 << i)) === 0 && !(this.searcher.fieldAt(c.pos.x, c.pos.y) < g.at)) blocked = true;
      }
      if (!blocked) continue;
      worst = Math.max(worst, Math.min(hold[0] + reg1, hold[1] + reg0) + g.back + DOOR_CLOSED_COST);
    }
    return worst;
  }

  private load(st: Float64Array, flags: number): void {
    loadJoint(this.sim, st, 0, flags);
  }

  private flagsNow(): number {
    return jointFlagsOf(this.sim);
  }

  private save(into: Float64Array, off = 0): void {
    this.sim.saveFlat(0, into, off, this.S);
    this.sim.saveFlat(1, into, off + this.S, this.S);
  }

  private canJump(i: number): boolean {
    const c = this.sim.coreOf(i)!;
    const h = 14;
    const grounded = this.col.isSolid(c.pos.x + h, c.pos.y + h + 5) || this.col.isSolid(c.pos.x - h, c.pos.y + h + 5);

    return grounded || (c.jumped & 2) === 0;
  }

  macrosOf(i: number, out: number[]): number[] {
    out.length = 0;
    const sim = this.sim;
    if (sim.freezeTicksOf(i) > 0 || !sim.isAlive(i)) {
      out.push(DUO_WAIT);
      return out;
    }
    const c = sim.coreOf(i)!;
    const p = sim.coreOf(1 - i)!;
    const d = Math.hypot(p.pos.x - c.pos.x, p.pos.y - c.pos.y);
    const attached = c.hookState === HOOK_GRABBED || c.hookState === HOOK_FLYING;
    const acts: number[] = [ACT_NONE];
    if (attached) acts.push(ACT_HOLD);
    if (sim.isAlive(1 - i) && d < ROPE_REACH_PX && d > 42) acts.push(ACT_THROW_PARTNER);

    if (sim.isAlive(1 - i) && d < HAMMER_REACH_PX && sim.reloadOf(i) === 0) {
      acts.push(ACT_HAMMER_PARTNER);

      if (this.o.hammerHeld && c.hookState === HOOK_GRABBED && c.hookedPlayer === 1 - i) acts.push(ACT_HAMMER_HELD);
    }
    let anchors = this.o.anchors > 0 ? this.searcher.anchorsFrom(c.pos.x, c.pos.y).slice(0, this.o.anchors) : [];

    if (this.o.station !== null && this.o.station.leanHolder !== false && i === this.o.station.holder) {
      anchors = [];
      acts.length = attached ? 2 : 1;
    }

    if (i === (this.o.partner ?? -1)) {
      anchors = [];
      acts.length = 1;
    }
    const jumps = this.canJump(i) ? 1 : 0;
    for (let dir = -1; dir <= 1; dir++) {
      for (let jump = 0; jump <= jumps; jump++) {
        for (const a of acts) out.push(encodeDuo(dir, jump, a, 0));
        for (const ang of anchors) out.push(encodeDuo(dir, jump, ACT_THROW_ANCHOR, ang));
      }
    }
    return out;
  }

  private metNow(i: number): boolean {
    if (this.holderGoal !== null) {
      const c = this.sim.coreOf(i)!;
      if (i === (this.o.station as StationOpts).holder) return goalReached(this.col, this.holderGoal, c.pos.x, c.pos.y, c.vel.x, true);

      if (!this.pastAt(c.pos.x, c.pos.y)) return false;
    }
    return goalMet(this.col, this.goal, this.sim, i, this.o.carry);
  }

  private pastAt(x: number, y: number): boolean {
    if (this.pastMask === null) return true;
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    return tx >= 0 && ty >= 0 && tx < this.col.width && ty < this.col.height && this.pastMask[ty * this.col.width + tx] === 1;
  }

  private stationScore(bits: number): number {
    const st = this.o.station as StationOpts;
    const H = st.holder;
    const P = 1 - H;
    const cP = this.sim.coreOf(P)!;
    const passed = (bits & (1 << P)) !== 0 || this.pastAt(cP.pos.x, cP.pos.y);

    let regP = (bits & (1 << P)) !== 0 ? -1000 : this.cost(P);
    if (!passed && this.doorField !== null) {
      const tx = Math.floor(cP.pos.x / TILE);
      const ty = Math.floor(cP.pos.y / TILE);
      const v = tx >= 0 && ty >= 0 && tx < this.col.width && ty < this.col.height ? this.doorField[ty * this.col.width + tx] : Infinity;
      regP = (Number.isFinite(this.stationDoorAt) ? this.stationDoorAt : 0) + (Number.isFinite(v) ? v : 2000) + (this.sim.freezeTicksOf(P) > 0 ? FREEZE_TRAP_COST : 0);
    }
    let regH: number;
    if (!this.sim.isAlive(H)) regH = 5000;
    else if (!passed) {
      const c = this.sim.coreOf(H)!;
      const tx = Math.floor(c.pos.x / TILE);
      const ty = Math.floor(c.pos.y / TILE);
      const v = tx >= 0 && ty >= 0 && tx < this.col.width && ty < this.col.height ? st.field[ty * this.col.width + tx] : Infinity;
      regH = Number.isFinite(v) ? v : 2000;

      if (regH > 0 && this.sim.freezeTicksOf(H) > 0) {
        const p = this.sim.coreOf(P)!;
        return 1000 + 4 * regH + Math.hypot(p.pos.x - c.pos.x, p.pos.y - c.pos.y) / 4;
      }
    } else {

      regH = st.parkOk ? 0 : Math.min(200, 0.25 * this.cost(H));
      regP -= 500;
    }
    return regP + regH - ((bits & (1 << H)) !== 0 ? 300 : 0);
  }

  private offNow(): boolean {
    return this.o.sacrifice !== null && !this.sim.switchActive(0, this.o.sacrifice.number);
  }

  private mayDie(i: number, offBefore: boolean): boolean {
    const s = this.o.sacrifice;
    if (s === null || (s.tee >= 0 && s.tee !== i)) return false;
    if (!this.sim.isAlive(1 - i)) return false;
    return offBefore;
  }

  private deathsOk(met: { bits: number; at: [number, number] }, tick: number, offBefore: boolean): boolean {
    for (let i = 0; i < 2; i++) {
      if (this.sim.isAlive(i) || (this.deadAtStart & (1 << i)) !== 0) continue;
      if (!this.mayDie(i, offBefore)) return false;
      if ((met.bits & (1 << i)) === 0) {
        met.bits |= 1 << i;
        met.at[i] = tick;
      }
    }
    return true;
  }

  private soundIgnore(): number {
    let m = (this.sim.isAlive(0) ? 0 : 1) | (this.sim.isAlive(1) ? 0 : 2);
    if (this.o.station !== null && this.o.station.parkOk) m |= 1 << this.o.station.holder;
    return m;
  }

  private kidsOf(l0: readonly number[], l1: readonly number[], bothFrozen: boolean, kids: number[]): number[] {
    kids.length = 0;
    for (const c0 of l0) for (const c1 of l1) kids.push(c0, c1, DUO_MACRO_TICKS);

    const rescuer = this.o.hammerHit && !bothFrozen ? this.hammerHitRescuer() : -1;
    if (rescuer >= 0 && !(this.o.station !== null && this.o.station.leanHolder !== false && rescuer === this.o.station.holder)) {
      const jumps = this.canJump(rescuer) ? 1 : 0;
      for (const k of HH_OFFER) {
        const cf = encodeHammerHit(0, 0, HH_FROZEN, k);
        for (let dir = -1; dir <= 1; dir++) {
          for (let jump = 0; jump <= jumps; jump++) {
            const cr = encodeHammerHit(dir, jump, HH_RESCUER, k);
            kids.push(rescuer === 0 ? cr : cf, rescuer === 0 ? cf : cr, HH_TICKS[k]);
          }
        }
      }
    }

    const special = this.doors.length > 0 || this.o.station !== null || this.o.sacrifice !== null;

    const top = this.o.fly && !special && (this.o.partner ?? -1) < 0 ? this.flyTop() : -1;
    if (top >= 0) {
      for (const cycles of FLY_CYCLES) {
        for (let dir = -1; dir <= 1; dir++) {
          const ct = encodeFly(dir, FLY_TOP, cycles);
          const cb = encodeFly(dir, FLY_BOTTOM, cycles);
          kids.push(top === 0 ? ct : cb, top === 0 ? cb : ct, cycles * FLY_CYCLE_TICKS);
        }
      }
    }
    if (this.o.longHold.length === 0 || bothFrozen) return kids;
    const sim = this.sim;
    if (!sim.isAlive(0) || !sim.isAlive(1)) return kids;
    const f0 = sim.freezeTicksOf(0) > 0;
    if (f0 === sim.freezeTicksOf(1) > 0) return kids;

    const free = f0 ? 1 : 0;
    for (const c of free === 0 ? l0 : l1) {
      const act = decodeDuo(c).act;
      if (act !== ACT_THROW_ANCHOR && act !== ACT_THROW_PARTNER && act !== ACT_HOLD) continue;
      for (const len of this.o.longHold) kids.push(free === 0 ? c : DUO_WAIT, free === 0 ? DUO_WAIT : c, len);
    }
    return kids;
  }

  private hammerHitRescuer(): number {
    return hammerHitRescuerOf(this.col, this.sim, this.o.partner ?? -1);
  }

  private flyTop(): number {
    const sim = this.sim;
    if (!sim.isAlive(0) || !sim.isAlive(1)) return -1;
    for (let i = 0; i < 2; i++) {
      const c = sim.coreOf(i)!;
      if (sim.freezeTicksOf(i) > 0 || c.solo || c.liveFrozen) return -1;
    }
    const top = sim.coreOf(0)!.pos.y < sim.coreOf(1)!.pos.y ? 0 : 1;
    const ct = sim.coreOf(top)!;
    const cb = sim.coreOf(1 - top)!;
    const dy = cb.pos.y - ct.pos.y;
    if (dy < FLY_MIN_DY || Math.hypot(cb.pos.x - ct.pos.x, dy) >= HAMMER_REACH_PX) return -1;
    if (sim.reloadOf(1 - top) !== 0 || cb.hammerHitDisabled || ct.hookHitDisabled) return -1;
    if (!(ct.hookState === HOOK_IDLE || (ct.hookState === HOOK_GRABBED && ct.hookedPlayer === 1 - top))) return -1;

    if (!(this.searcher.fieldAt(ct.pos.x, ct.pos.y - FLY_UP_PX) < this.searcher.fieldAt(ct.pos.x, ct.pos.y))) return -1;
    return top;
  }

  private playJoint(c0: number, c1: number, met: { bits: number; at: [number, number] }, windowTick: number, len = DUO_MACRO_TICKS): number {
    const sim = this.sim;
    const cores = [sim.coreOf(0)!, sim.coreOf(1)!];
    const codes = [c0, c1];
    const bitsBefore = met.bits;
    const startIdle = [cores[0].hookState === HOOK_IDLE, cores[1].hookState === HOOK_IDLE];
    const aim = [
      [cores[1].pos.x - cores[0].pos.x, cores[1].pos.y - cores[0].pos.y],
      [cores[0].pos.x - cores[1].pos.x, cores[0].pos.y - cores[1].pos.y],
    ];
    const fly = decodeDuo(c0).act === ACT_FLY;
    const hh = isHammerHit(c0) || isHammerHit(c1);
    for (let t = 0; t < len; t++) {

      if (hh && t > 0 && t % 2 === 0) aimAtPartner(sim, aim);
      for (let i = 0; i < 2; i++) {

        if (fly && t % FLY_CYCLE_TICKS === 0 && flyPressesAt(codes[i], t) && (sim.reloadOf(i) !== 0 || sim.freezeTicksOf(i) > 0 || !sim.isAlive(i))) return -1;

        if (t % FLY_CYCLE_TICKS === 2 && sim.reloadOf(i) === 0 && sim.isAlive(i) && (fly ? flyPressesAt(codes[i], t - 2) : t === 2 && isHammerAct(decodeDuo(codes[i]).act))) return -1;

        if (hh && t % 2 === 0 && hammerHitPressesAt(codes[i], t) && (sim.reloadOf(i) !== 0 || sim.freezeTicksOf(i) > 0 || !sim.isAlive(i))) return -1;
        if (hh && t % 2 === 0 && t >= 2 && hammerHitPressesAt(codes[i], t - 2) && !hammerHitPressesAt(codes[i], t) && sim.reloadOf(i) === 0 && sim.isAlive(i)) return -1;
        duoInput(codes[i], t, startIdle[i], aim[i][0], aim[i][1], this.inp[i]);
        sim.setInput(i, this.inp[i]);
      }
      const offBefore = this.offNow();
      sim.step();
      this.simTicks++;
      if (!this.deathsOk(met, windowTick + t + 1, offBefore)) return -1;
      for (let i = 0; i < 2; i++) {
        if (!sim.isAlive(i)) continue;
        if ((met.bits & (1 << i)) === 0 && this.metNow(i)) {
          met.bits |= 1 << i;
          met.at[i] = windowTick + t + 1;
        }
      }

      if (bitsBefore !== 3 && met.bits === 3 && (t + 1) % (fly ? 8 : 2) === 0 && t + 1 < len && !codes.some((c) => (isHammerAct(decodeDuo(c).act) && t < 2) || flyPressesAt(c, t) || hammerHitPressesAt(c, t)) && this.soundNow()) return t + 1;
    }
    return len;
  }

  private soundNow(): boolean {
    for (let i = 0; i < 2; i++) this.sim.saveFlat(i, this.soundBuf, i * this.S, this.S);
    const r = soundJointEnd(this.col, this.soundSim, this.soundBuf, this.flagsNow(), this.soundIgnore(), this.o.hammerHit, this.o.partner ?? -1);
    this.simTicks += r.ticks;
    this.lastRescue = r.rescue === true;
    this.lastRope = r.rope === true;
    return r.sound;
  }
  private lastRescue = false;

  private lastRope = false;

  private cost(i: number): number {
    const sim = this.sim;
    const c = sim.coreOf(i)!;
    let v = this.searcher.fieldAt(c.pos.x, c.pos.y);
    if (!Number.isFinite(v)) v = 2000;
    const left = sim.freezeTicksOf(i);
    if (left > 0) v += this.col.isAnyFreeze(c.pos.x, c.pos.y) ? FREEZE_TRAP_COST : left;
    return v;
  }

  private keyOf(buf: Float64Array, bits: number, flags: number): number {
    const S = this.S;
    let h1 = 0x811c9dc5 ^ bits;
    let h2 = 0x9e3779b9 + bits;
    const mix = (v: number): void => {
      v |= 0;
      h1 = Math.imul(h1 ^ v, 0x01000193);
      h1 ^= h1 >>> 15;
      h2 = Math.imul(h2 + v + 0x7f4a7c15, 0x85ebca6b);
      h2 ^= h2 >>> 13;
    };
    for (let i = 0; i < 2; i++) {
      const o = i * S;
      const hs = buf[o + FLAT_HOOK_STATE];
      const left = buf[o + FLAT_FREEZE_LEFT];
      mix(buf[o + FLAT_POS_X] >> 3);
      mix(buf[o + FLAT_POS_Y] >> 3);
      mix(Math.round(buf[o + FLAT_VEL_X]));
      mix(Math.round(buf[o + FLAT_VEL_Y]));
      mix(hs === HOOK_GRABBED ? 2 : hs === HOOK_FLYING ? 1 : 0);
      mix(hs === HOOK_GRABBED ? buf[o + FLAT_HOOKED_PLAYER] + 1 : 0);
      mix(buf[o + FLAT_JUMPED] & 3);
      mix(left > 0 ? 1 + (left >> 5) : 0);
      mix(buf[o + FLAT_DEEP_FROZEN]);
      mix(buf[o + FLAT_WEAPON]);
      mix(buf[o + FLAT_RELOAD] > 0 ? 1 : 0);

      if (buf[o + FLAT_ALIVE] !== 1) mix(0x4d0000 + i);
    }

    for (let j = FLAT_STRIDE; j < this.rawEnd; j++) mix(buf[j]);

    if (S > FLAT_STRIDE) for (let j = S + FLAT_STRIDE; j < S + FLAT_STRIDE + DD_FLAGS; j++) mix(buf[j]);
    if (this.ninjaAt >= 0) {
      for (let i = 0; i < 2; i++) {
        ninjaKeyInto(buf, i * S, this.ninjaAt, this.ninjaOut);
        for (let k = 0; k < NINJA_KEY_FIELDS; k++) mix(this.ninjaOut[k]);
      }
    }
    for (let i = 0; i < 2; i++) {
      const o = i * S;
      if (this.dragAt >= 0) for (let j = 0; j < this.dragN; j++) mix((buf[o + this.dragAt + j] >= 2 ? 2 : 0) + (buf[o + this.dragAt + j] % 2));
      if (this.plasmaAt >= 0) {
        let n = 0;
        for (let k = 0; k < this.plasmaSlots; k++) if (buf[o + this.plasmaAt + this.plasmaGuns + 3 * k] > 0) n++;
        mix(0x500000 + n);
      }
      if (this.telegunAt >= 0) mix(buf[o + this.telegunAt]);
    }
    if (flags !== 0) mix(0x5f0000 + flags);
    return (h1 >>> 0) * 2097152 + ((h2 >>> 0) & 0x1fffff);
  }

  private playWait(met: { bits: number; at: [number, number] }, windowTick: number): number {
    const sim = this.sim;
    const bitsBefore = met.bits;
    let still = 0;
    for (let t = 0; t < JOINT_WAIT_MAX; t++) {
      sim.setInput(0, NO_KEYS);
      sim.setInput(1, NO_KEYS);
      const offBefore = this.offNow();
      sim.step();
      this.simTicks++;
      let lying = 0;
      if (!this.deathsOk(met, windowTick + t + 1, offBefore)) return -1;
      for (let i = 0; i < 2; i++) {
        if (!sim.isAlive(i)) continue;
        const c = sim.coreOf(i)!;
        if ((met.bits & (1 << i)) === 0 && this.metNow(i)) {
          met.bits |= 1 << i;
          met.at[i] = windowTick + t + 1;
        }
        if (Math.abs(c.vel.x) < 0.3 && Math.abs(c.vel.y) < 0.6 && this.col.isAnyFreeze(c.pos.x, c.pos.y)) lying++;
      }
      if (bitsBefore !== 3 && met.bits === 3 && (t + 1) % 2 === 0) return t + 1;
      if (lying === 2) {
        if (++still > 10) return -1;
      } else still = 0;
      if (sim.freezeTicksOf(0) === 0 || sim.freezeTicksOf(1) === 0) {

        if ((t + 1) % 2 === 1) {
          const offBefore = this.offNow();
          sim.step();
          this.simTicks++;
          if (!this.deathsOk(met, windowTick + t + 2, offBefore)) return -1;
          for (let i = 0; i < 2; i++) {
            if (!sim.isAlive(i)) continue;
            if ((met.bits & (1 << i)) === 0 && this.metNow(i)) {
              met.bits |= 1 << i;
              met.at[i] = windowTick + t + 2;
            }
          }
          return t + 2;
        }
        return t + 1;
      }
    }
    return -1;
  }

  run(start: Float64Array, met0 = 0, startFlags = 0): JointResult | null {
    return this.runMany(start, met0, 1, startFlags)[0] ?? null;
  }

  runMany(start: Float64Array, met0: number, keep: number, startFlags = 0): JointResult[] {
    const t0 = this.o.clock();
    const S2 = 2 * this.S;
    const nodes = new NodeStore();

    this.deadAtStart = (start[FLAT_ALIVE] === 1 ? 0 : 1) | (start[this.S + FLAT_ALIVE] === 1 ? 0 : 2);
    met0 |= this.deadAtStart;
    nodes.add(-1, 0, 0, 0, 0, met0, met0 & 1 ? 0 : -1, met0 & 2 ? 0 : -1, 0, startFlags, start.slice());
    let beam: number[] = [0];
    const seen = new NumSet();
    const m0: number[] = [];
    const m1: number[] = [];
    const kids: number[] = [];
    let plays = 0;
    this.plays = 0;
    const founds: number[] = [];
    const ends: Float64Array[] = [];
    const endFlags: number[] = [];
    let cleanCount = 0;
    let playsCap = this.o.maxPlays;
    const scratch = new Float64Array(S2);
    outer: for (let depth = 0; depth < this.o.maxDepth; depth++) {
      const next = new WorstHeap(this.o.beam, nodes);
      let offered = 0;
      for (const n of beam) {
        const st = nodes.st[n] as Float64Array;
        const at0 = nodes.at0[n];
        if (at0 >= this.o.maxTicks) continue;
        const bits0 = nodes.bits[n];
        const flags0 = nodes.flags[n];
        this.load(st, flags0);
        const bothFrozen = this.sim.isAlive(0) && this.sim.isAlive(1) && this.sim.freezeTicksOf(0) > 0 && this.sim.freezeTicksOf(1) > 0;
        this.macrosOf(0, m0);
        const l0 = bothFrozen ? [DUO_WAIT] : [...m0];
        this.macrosOf(1, m1);
        const l1 = bothFrozen ? [DUO_WAIT] : [...m1];
        this.kidsOf(l0, l1, bothFrozen, kids);
        for (let kq = 0; kq < kids.length; kq += 3) {
          const c0 = kids[kq];
          const c1 = kids[kq + 1];
          const len = kids[kq + 2];
          this.load(st, flags0);
          const met = { bits: bits0, at: [nodes.atA[n], nodes.atB[n]] as [number, number] };
          plays++;
          this.plays = plays;
          const ticks = bothFrozen ? this.playWait(met, at0) : this.playJoint(c0, c1, met, at0, len);
          if (ticks < 0) continue;
          this.save(scratch);
          const flags = this.flagsNow();
          if (!seen.add(this.keyOf(scratch, met.bits, flags))) continue;

          const isEnd = this.o.end !== undefined ? this.o.end(scratch, this.S, met.bits, at0 + ticks) : met.bits === 3 && (!bothFrozen && ticks < len ? true : this.soundNow());

          const rescueEnd = isEnd && this.o.end === undefined && this.lastRescue;
          const ropeEnd = isEnd && this.o.end === undefined && this.lastRope;
          const atEnd = isEnd && (at0 + ticks) % 2 === 0;
          const reg0 = (met.bits & 1) !== 0 ? -1000 : this.cost(0);
          const reg1 = (met.bits & 2) !== 0 ? -1000 : this.cost(1);
          let score = this.doors.length > 0 ? this.doorScore(reg0, reg1, met.bits) : reg0 + reg1;
          const a = this.sim.coreOf(0)!;
          const b = this.sim.coreOf(1)!;
          if (this.sim.isAlive(0) && this.sim.isAlive(1)) score += Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y) / 24;
          if (this.o.station !== null) score = this.stationScore(met.bits);
          if (this.o.score !== undefined) score = this.o.score(scratch, this.S, met.bits, at0 + ticks);
          if (atEnd) {

            if (ends.every((e, j) => endFlags[j] !== flags || (this.o.freeEnds && liveFrozenMask(e, this.S) !== liveFrozenMask(scratch, this.S)) || !sameJointEnd(e, scratch, this.S, this.o.endPx))) {
              founds.push(nodes.add(n, c0, c1, ticks, at0 + ticks, met.bits, met.at[0], met.at[1], score, flags, null));
              ends.push(scratch.slice());
              endFlags.push(flags);
              if (liveFrozenTees(scratch, this.S) === 0 && !rescueEnd && !ropeEnd) cleanCount++;
              if (founds.length === 1) playsCap = Math.min(this.o.maxPlays, plays + Math.max(EXTRA_PLAYS_MIN, plays));
              if (this.o.freeEnds ? cleanCount >= keep || founds.length >= FREE_ENDS_FACTOR * keep : founds.length >= keep) break outer;
            }
            continue;
          }
          offered++;

          if (next.rejects(score)) continue;
          next.offer(nodes.add(n, c0, c1, ticks, at0 + ticks, met.bits, met.at[0], met.at[1], score, flags, scratch.slice()));
        }
        if (plays > playsCap || this.o.clock() - t0 > this.o.timeLimitMs) break outer;
      }
      for (const n of beam) nodes.st[n] = null;
      beam = next.sorted();
      if (this.o.log && depth % 5 === 4 && beam.length > 0) {
        this.load(nodes.st[beam[0]] as Float64Array, nodes.flags[beam[0]]);
        const a = this.sim.coreOf(0)!;
        const b = this.sim.coreOf(1)!;
        console.error(`  joint d${depth} t${nodes.at0[beam[0]]} kept ${beam.length}/${offered} best ${nodes.score[beam[0]].toFixed(0)} A ${(a.pos.x / TILE).toFixed(1)},${(a.pos.y / TILE).toFixed(1)} f${this.sim.freezeTicksOf(0)} B ${(b.pos.x / TILE).toFixed(1)},${(b.pos.y / TILE).toFixed(1)} f${this.sim.freezeTicksOf(1)} bits ${nodes.bits[beam[0]]} plays ${plays}`);
      }
      if (beam.length === 0) break;
    }
    const ms = this.o.clock() - t0;
    const out: JointResult[] = [];
    for (const [e, found] of founds.entries()) {
      const chain: number[] = [];
      for (let n = found; n > 0; n = nodes.parent[n]) chain.push(n);
      chain.reverse();
      const codes: [number[], number[]] = [chain.map((n) => nodes.c0[n]), chain.map((n) => nodes.c1[n])];
      const stepTicks = chain.map((n) => nodes.ticks[n]);

      const r = replayJoint(this.sim, start, codes, stepTicks, nodes.at0[found], startFlags);
      out.push({ ...r, metAt: [nodes.atA[found], nodes.atB[found]], codes, stepTicks, end: ends[e], plays, ms });
    }
    return out;
  }
}

class NodeStore {
  n = 0;
  parent = new Int32Array(1024);
  c0 = new Uint16Array(1024);
  c1 = new Uint16Array(1024);
  ticks = new Int16Array(1024);
  at0 = new Int32Array(1024);
  bits = new Uint8Array(1024);
  flags = new Uint8Array(1024);
  atA = new Int32Array(1024);
  atB = new Int32Array(1024);
  score = new Float64Array(1024);
  st: (Float64Array | null)[] = [];

  add(parent: number, c0: number, c1: number, ticks: number, at0: number, bits: number, atA: number, atB: number, score: number, flags: number, st: Float64Array | null): number {
    if (this.n === this.parent.length) {
      const grow = <T extends { length: number; set(a: ArrayLike<number>): void }>(a: T, make: (n: number) => T): T => {
        const b = make(a.length * 2);
        b.set(a as unknown as ArrayLike<number>);
        return b;
      };
      this.parent = grow(this.parent, (n) => new Int32Array(n));
      this.c0 = grow(this.c0, (n) => new Uint16Array(n));
      this.c1 = grow(this.c1, (n) => new Uint16Array(n));
      this.ticks = grow(this.ticks, (n) => new Int16Array(n));
      this.at0 = grow(this.at0, (n) => new Int32Array(n));
      this.bits = grow(this.bits, (n) => new Uint8Array(n));
      this.flags = grow(this.flags, (n) => new Uint8Array(n));
      this.atA = grow(this.atA, (n) => new Int32Array(n));
      this.atB = grow(this.atB, (n) => new Int32Array(n));
      this.score = grow(this.score, (n) => new Float64Array(n));
    }
    const i = this.n++;
    this.parent[i] = parent;
    this.c0[i] = c0;
    this.c1[i] = c1;
    this.ticks[i] = ticks;
    this.at0[i] = at0;
    this.bits[i] = bits;
    this.flags[i] = flags;
    this.atA[i] = atA;
    this.atB[i] = atB;
    this.score[i] = score;
    this.st[i] = st;
    return i;
  }
}

class WorstHeap {
  private readonly ids: Int32Array;
  private size = 0;
  private readonly nodes: NodeStore;

  constructor(cap: number, nodes: NodeStore) {
    this.ids = new Int32Array(Math.max(1, cap));
    this.nodes = nodes;
  }

  private worse(a: number, b: number): boolean {
    const sa = this.nodes.score[a];
    const sb = this.nodes.score[b];
    return sa > sb || (sa === sb && a > b);
  }

  rejects(score: number): boolean {
    return this.size === this.ids.length && score >= this.nodes.score[this.ids[0]];
  }

  offer(id: number): void {
    let i: number;
    if (this.size < this.ids.length) i = this.size++;
    else {
      this.nodes.st[this.ids[0]] = null;
      i = 0;
    }
    this.ids[i] = id;
    this.down(i);
    this.up(i);
  }

  private up(i: number): void {
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.worse(this.ids[i], this.ids[p])) break;
      const t = this.ids[i];
      this.ids[i] = this.ids[p];
      this.ids[p] = t;
      i = p;
    }
  }

  private down(i: number): void {
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let w = i;
      if (l < this.size && this.worse(this.ids[l], this.ids[w])) w = l;
      if (r < this.size && this.worse(this.ids[r], this.ids[w])) w = r;
      if (w === i) return;
      const t = this.ids[i];
      this.ids[i] = this.ids[w];
      this.ids[w] = t;
      i = w;
    }
  }

  sorted(): number[] {
    return Array.from(this.ids.subarray(0, this.size)).sort((p, q) => this.nodes.score[p] - this.nodes.score[q] || p - q);
  }
}

class NumSet {
  private tbl = new Float64Array(1 << 16);
  private count = 0;

  add(key: number): boolean {
    if (2 * (this.count + 1) > this.tbl.length) this.grow();
    const k = key + 1;
    const mask = this.tbl.length - 1;
    let i = (Math.imul(Math.floor(key / 2097152) | 0, 0x9e3779b1) ^ (key % 2097152)) & mask;
    while (this.tbl[i] !== 0) {
      if (this.tbl[i] === k) return false;
      i = (i + 1) & mask;
    }
    this.tbl[i] = k;
    this.count++;
    return true;
  }

  private grow(): void {
    const old = this.tbl;
    this.tbl = new Float64Array(old.length * 2);
    this.count = 0;
    for (const k of old) if (k !== 0) this.add(k - 1);
  }
}

const NO_KEYS: PlayerInput = emptyInput();

export function inOrOnFreeze(col: Collision, x: number, y: number): boolean {
  return col.isAnyFreeze(x, y) || col.isAnyFreeze(x, y + PHYSICAL_SIZE / 2 + 2);
}

export function hammerHitRescuerOf(col: Collision, w: DuoSim, partner = -1): number {
  if (!w.isAlive(0) || !w.isAlive(1)) return -1;
  const f0 = w.freezeTicksOf(0) > 0;
  if (f0 === w.freezeTicksOf(1) > 0) return -1;
  const r = f0 ? 1 : 0;
  if (r === partner) return -1;
  const cr = w.coreOf(r)!;
  const cf = w.coreOf(1 - r)!;
  if (cr.solo || cf.solo || cr.liveFrozen || cf.liveFrozen || w.isDeepFrozen(1 - r) || w.isDeepFrozen(r)) return -1;
  if (!inOrOnFreeze(col, cf.pos.x, cf.pos.y)) return -1;
  if (w.reloadOf(r) !== 0 || cr.hammerHitDisabled || cr.hookHitDisabled) return -1;
  if (!(cr.hookState === HOOK_IDLE || (cr.hookState === HOOK_GRABBED && cr.hookedPlayer === 1 - r))) return -1;
  if (cr.pos.y - cf.pos.y > HH_BELOW_PX || Math.hypot(cf.pos.x - cr.pos.x, cf.pos.y - cr.pos.y) >= ROPE_REACH_PX) return -1;
  return r;
}

export { lostTee };

export type SoundVerdict = { sound: boolean; ticks: number; rescue?: boolean; lost?: boolean; rope?: boolean };
export function soundJointEnd(col: Collision, w: SimWorld, st: Float64Array, flags: number, ignore = 0, rescue = false, partner = -1): SoundVerdict {
  return rollEnd(col, w, st, flags, ignore, rescue, NO_ROPES, partner);
}
const NO_ROPES: readonly number[] = [-1, -1];

function rollEnd(col: Collision, w: SimWorld, st: Float64Array, flags: number, ignore: number, rescue: boolean, ropes: readonly number[], partner = -1): SoundVerdict & { paired?: true } {
  const S = w.flatStride;
  loadJoint(w, st, 0, flags);
  const holdIn = ropes.map((a) => (a < 0 ? NO_KEYS : ropeHoldInput(a)));
  const letGo = ropes.map((a, i) => a >= 0 && ropeLetsGo(st[i * S + FLAT_HOOK_STATE]));
  const attached = ropes.map((_a, i) => st[i * S + FLAT_HOOK_STATE] === HOOK_GRABBED);
  const keysOf = (i: number, t: number): PlayerInput => (ropes[i] < 0 || (letGo[i] && t < ROPE_RELEASE_TICKS) ? NO_KEYS : holdIn[i]);

  const missed = (): boolean => {
    for (let i = 0; i < 2; i++) {
      if (ropes[i] < 0) continue;
      const hs = w.coreOf(i)!.hookState;
      if (hs === HOOK_GRABBED) attached[i] = true;
      if (ropeMissed(hs, attached[i])) return true;
    }
    return false;
  };

  const died = (spent: number, i: number): SoundVerdict & { paired?: true } => {
    if (ropes[i] >= 0 || i === partner || st[i * S + FLAT_ALIVE] !== 1 || st[i * S + FLAT_FREEZE_LEFT] > 0 || st[i * S + FLAT_DEEP_FROZEN] === 1) return { sound: false, ticks: spent };
    const second = ropes[1 - i] >= 0;
    for (let a = 0; a < ROPE_SAVE_STEPS; a++) {
      const r = rollEnd(col, w, st, flags, ignore, rescue, i === 0 ? [a, ropes[1]] : [ropes[0], a], partner);
      spent += r.ticks;
      if (r.sound) return { sound: true, ticks: spent, rope: true, ...(r.rescue === true ? { rescue: true } : {}) };

      if (r.paired === true) break;
    }
    return second ? { sound: false, ticks: spent, paired: true } : { sound: false, ticks: spent };
  };

  const judged = (i: number): boolean => st[i * S + FLAT_FREEZE_LEFT] > 0 || ropes[i] >= 0;
  const standing = (i: number): boolean => {
    const c = w.coreOf(i)!;
    if (w.freezeTicksOf(i) > 0 || Math.abs(c.vel.x) > 0.5 || Math.abs(c.vel.y) > 0.5 || col.isAnyFreeze(c.pos.x, c.pos.y)) return false;
    return col.isSolid(c.pos.x + 14, c.pos.y + 14 + 5) || col.isSolid(c.pos.x - 14, c.pos.y + 14 + 5);
  };
  if (ignore !== 0) {
    if (ignore === 3) return { sound: false, ticks: 0 };
    const k = (ignore & 1) !== 0 ? 1 : 0;
    const keepAlive = (i: number): boolean => w.isAlive(i) || st[i * S + FLAT_ALIVE] !== 1;
    let t1 = 0;
    for (; t1 < SOUND_TICKS; t1++) {
      if (standing(k)) return { sound: true, ticks: t1 };
      w.setInput(0, keysOf(0, t1));
      w.setInput(1, keysOf(1, t1));
      w.step();
      if (!w.isAlive(k) || !keepAlive(1 - k)) return died(t1 + 1, !w.isAlive(k) ? k : 1 - k);
      if (missed()) return { sound: false, ticks: t1 + 1 };
    }
    const c = w.coreOf(k)!;
    const f = w.freezeTicksOf(k) > 0;
    const inF = col.isAnyFreeze(c.pos.x, c.pos.y) || w.isDeepFrozen(k);
    if (judged(k) && lostTee(col, c.pos.x, c.pos.y, f, c.vel.y)) return { sound: false, ticks: t1, lost: true };
    return { sound: !(f && inF), ticks: t1 };
  }
  let t = 0;

  let rescueAt = -1;
  for (; t < SOUND_TICKS; t++) {
    if (standing(0) && standing(1)) return { sound: true, ticks: t };
    if (rescue && rescueAt < 0 && hammerHitRescuerOf(col, w, partner) >= 0) rescueAt = t;
    w.setInput(0, keysOf(0, t));
    w.setInput(1, keysOf(1, t));
    w.step();
    if (!w.isAlive(0) || !w.isAlive(1)) return died(t + 1, !w.isAlive(0) ? 0 : 1);
    if (missed()) return { sound: false, ticks: t + 1 };
  }
  if (rescue && rescueAt < 0 && hammerHitRescuerOf(col, w, partner) >= 0) rescueAt = t;

  for (let i = 0; i < 2; i++) {
    const c = w.coreOf(i)!;
    if (judged(i) && lostTee(col, c.pos.x, c.pos.y, w.freezeTicksOf(i) > 0, c.vel.y)) return { sound: false, ticks: t, lost: true };
  }
  const a = w.coreOf(0)!;
  const b = w.coreOf(1)!;
  const far = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y) > ROPE_REACH_PX;
  let trapped = 0;
  let frozen = 0;
  let inFreeze = 0;
  for (let i = 0; i < 2; i++) {
    const c = w.coreOf(i)!;
    const f = w.freezeTicksOf(i) > 0;

    const inF = col.isAnyFreeze(c.pos.x, c.pos.y) || w.isDeepFrozen(i);
    if (f) frozen++;
    if (f && inF) inFreeze++;

    if (f && (w.isDeepFrozen(i) || (inF && Math.abs(c.vel.x) < 0.3 && Math.abs(c.vel.y) < 0.6))) trapped++;
  }
  const sound = !(frozen === 2 && inFreeze > 0) && (trapped === 0 || (trapped === 1 && frozen === 1 && !far));
  if (!sound && rescueAt >= 0) return { sound: true, ticks: t, rescue: true };
  return { sound, ticks: t };
}

export function liveFrozenTees(st: Float64Array, S: number): number {
  let n = 0;
  for (let i = 0; i < 2; i++) if (st[i * S + FLAT_ALIVE] === 1 && st[i * S + FLAT_FREEZE_LEFT] > 0 && st[i * S + FLAT_DEEP_FROZEN] !== 1) n++;
  return n;
}

export function liveFrozenMask(st: Float64Array, S: number): number {
  let m = 0;
  for (let i = 0; i < 2; i++) if (st[i * S + FLAT_ALIVE] === 1 && st[i * S + FLAT_FREEZE_LEFT] > 0 && st[i * S + FLAT_DEEP_FROZEN] !== 1) m |= 1 << i;
  return m;
}

export const FREE_ENDS_FACTOR = 4;

export const EXTRA_PLAYS_MIN = 100_000;
export function sameJointEnd(a: Float64Array, b: Float64Array, S: number, px = DUO_END_PX): boolean {
  for (let i = 0; i < 2; i++) {
    const o = i * S;
    if (Math.abs(a[o + FLAT_POS_X] - b[o + FLAT_POS_X]) >= px || Math.abs(a[o + FLAT_POS_Y] - b[o + FLAT_POS_Y]) >= px) return false;
  }
  return true;
}

export const SOUND_TICKS = 100;

export const JOINT_WAIT_MAX = 300;

export const DOOR_TICKS_PER_TILE = 4;
export const DOOR_CLOSED_COST = 200;
export type DoorGoal = { number: number; cells: number[]; openers: number[]; field: Float32Array };
const doorGoalCache = new WeakMap<Collision, Map<string, DoorGoal[]>>();
export function doorGoalsOf(col: Collision, pathTiles: readonly number[]): DoorGoal[] {

  const key = pathTiles.join(",");
  const cache = doorGoalCache.get(col) ?? new Map<string, DoorGoal[]>();
  doorGoalCache.set(col, cache);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const made = doorGoalsMake(col, pathTiles);
  cache.set(key, made);
  return made;
}
function doorGoalsMake(col: Collision, pathTiles: readonly number[]): DoorGoal[] {
  const W = col.width;
  const H = col.height;
  const cells = new Map<number, number[]>();
  for (const t of pathTiles) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = (t % W) + dx;
        const y = Math.floor(t / W) + dy;
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const n = col.doorNumberAt(y * W + x);
        if (n <= 0) continue;
        const l = cells.get(n) ?? [];
        l.push(y * W + x);
        cells.set(n, l);
      }
    }
  }
  const out: DoorGoal[] = [];
  for (const [n, cs] of cells) {
    const openers: number[] = [];
    for (let i = 0; i < W * H; i++) {
      const ty = col.getSwitchType(i);
      if ((ty === TILE_SWITCHTIMEDCLOSE || ty === TILE_SWITCHCLOSE) && col.getSwitchNumber(i) === n) openers.push(i);
    }
    if (openers.length === 0) continue;
    const field = new Float32Array(W * H).fill(Infinity);
    const q = new Int32Array(W * H);
    let qh = 0;
    let qt = 0;
    for (const o of openers) {
      field[o] = 0;
      q[qt++] = o;
    }
    while (qh < qt) {
      const i = q[qh++];
      const x = i % W;
      const y = (i - x) / W;
      const next = [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1];
      for (const j of next) {
        if (j < 0 || field[j] !== Infinity) continue;
        const px = (j % W) * TILE + TILE / 2;
        const py = Math.floor(j / W) * TILE + TILE / 2;

        if (col.doorNumberAt(j) === n || col.isSolid(px, py) || col.isDeath(px, py)) continue;
        field[j] = field[i] + DOOR_TICKS_PER_TILE;
        q[qt++] = j;
      }
    }
    out.push({ number: n, cells: cs, openers, field });
  }
  return out;
}

export function sacrificeDoorsOf(col: Collision, pathTiles: readonly number[]): number[] {
  const out: number[] = [];
  for (const g of doorGoalsOf(col, pathTiles)) if (sacrificeSwitchOk(col, g.number)) out.push(g.number);
  return out;
}

export function sacrificeSwitchOk(col: Collision, n: number): boolean {
  let any = false;
  for (let i = 0; i < col.width * col.height; i++) {
    const ty = col.getSwitchType(i);
    if ((ty !== TILE_SWITCHTIMEDCLOSE && ty !== TILE_SWITCHCLOSE) || col.getSwitchNumber(i) !== n) continue;
    if (ty !== TILE_SWITCHCLOSE || (col.tiles[i] !== TILE_UNLOCK_TEAM && (col.frontIndex === undefined || col.frontIndex[i] !== TILE_UNLOCK_TEAM))) return false;
    any = true;
  }
  return any;
}

export function switchActiveIn(col: Collision, st: Float64Array, off: number, number: number): boolean | undefined {
  const k = col.switchButtonNumbers.indexOf(number);
  if (k < 0) return undefined;
  return (st[off + DD_FLAT_SWITCHES + 2 * k] & 1) === 1;
}

const TILE_UNLOCK_TEAM = 76;

export function stationDoorsOf(col: Collision, pathTiles: readonly number[], holder: number, parkOk: boolean): StationOpts[] {
  const goalTile = pathTiles[pathTiles.length - 1];
  const out: StationOpts[] = [];
  for (const g of doorGoalsOf(col, pathTiles)) {
    const hold = g.openers.filter((t) => col.getSwitchType(t) === TILE_SWITCHTIMEDCLOSE && col.getSwitchDelay(t) === 0);
    if (hold.length === 0) continue;
    if (col.doorNumberAt(goalTile) === g.number) continue;

    if (!parkOk) {
      const past = stationSidesOf(col, null, g.number, goalTile).past;
      if (!g.openers.some((t) => past[t] === 1)) continue;
    }
    out.push({ holder, number: g.number, openers: hold, field: openerFieldOf(col, hold), doorAt: NaN, parkOk, cells: g.cells, goalTile });
  }
  return out;
}

export function openerFieldOf(col: Collision, openers: readonly number[]): Float32Array {
  const W = col.width;
  const H = col.height;
  const field = new Float32Array(W * H).fill(Infinity);
  const q = new Int32Array(W * H);
  let qh = 0;
  let qt = 0;
  for (const o of openers) {
    field[o] = 0;
    q[qt++] = o;
  }
  while (qh < qt) {
    const i = q[qh++];
    const x = i % W;
    const y = (i - x) / W;
    const next = [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1];
    for (const j of next) {
      if (j < 0 || field[j] !== Infinity) continue;
      const px = (j % W) * TILE + TILE / 2;
      const py = Math.floor(j / W) * TILE + TILE / 2;
      if (col.isSolid(px, py) || col.isDeath(px, py)) continue;
      field[j] = field[i] + DOOR_TICKS_PER_TILE;
      q[qt++] = j;
    }
  }
  return field;
}

export function stationSidesOf(col: Collision, goal: PathGoal | null, number: number, goalTile?: number): { past: Uint8Array; toDoor: Float32Array } {
  const W = col.width;
  const H = col.height;
  const door = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (col.doorNumberAt(i) === number) door[i] = 1;
  const free = (j: number): boolean => {
    const px = (j % W) * TILE + TILE / 2;
    const py = Math.floor(j / W) * TILE + TILE / 2;
    return !col.isSolid(px, py) && !col.isDeath(px, py);
  };
  const past = new Uint8Array(W * H);
  const q = new Int32Array(W * H);
  let qh = 0;
  let qt = 0;
  const seed = (j: number): void => {
    if (j < 0 || j >= W * H || past[j] === 1 || door[j] === 1 || !free(j)) return;
    past[j] = 1;
    q[qt++] = j;
  };
  if (goalTile !== undefined) seed(goalTile);
  else if (goal !== null) {
    for (const b of goal.zone) for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) seed(y * W + x);
    const bb = goal.beyond;
    if (bb !== undefined) for (let y = Math.max(0, bb.ty - bb.radius); y <= Math.min(H - 1, bb.ty + bb.radius); y++) for (let x = Math.max(0, bb.tx - bb.radius); x <= Math.min(W - 1, bb.tx + bb.radius); x++) if (x < bb.width && bb.cost[y * bb.width + x] <= bb.max) seed(y * W + x);
  }
  while (qh < qt) {
    const i = q[qh++];
    const x = i % W;
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) seed(j);
  }
  const toDoor = new Float32Array(W * H).fill(Infinity);
  qh = 0;
  qt = 0;
  for (let i = 0; i < W * H; i++) if (door[i] === 1) {
    toDoor[i] = 0;
    q[qt++] = i;
  }
  while (qh < qt) {
    const i = q[qh++];
    const x = i % W;
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
      if (j < 0 || j >= W * H || toDoor[j] !== Infinity || past[j] === 1 || door[j] === 1 || !free(j)) continue;
      toDoor[j] = toDoor[i] + DOOR_TICKS_PER_TILE;
      q[qt++] = j;
    }
  }
  return { past, toDoor };
}
