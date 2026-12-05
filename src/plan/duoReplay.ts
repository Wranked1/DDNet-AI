import type { Collision } from "../core/collision.ts";
import { HOOK_IDLE } from "../core/characterCore.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { FLAT_ALIVE, SimWorld } from "../core/world.ts";
import type { DuoSim } from "../core/wasmSim.ts";
import { THROW_DIRS } from "./pathfind.ts";

export const DUO_MACRO_TICKS = 4;
export const ACT_NONE = 0;
export const ACT_HOLD = 1;
export const ACT_THROW_PARTNER = 2;
export const ACT_HAMMER_PARTNER = 3;
export const ACT_THROW_ANCHOR = 4;
export const ACT_HAMMER_HELD = 5;

export const ACT_FLY = 6;
export const ACT_WAIT = 7;

export const FLY_CYCLE_TICKS = 24;
export const FLY_TOP = 0;
export const FLY_BOTTOM = 1;

export const encodeFly = (dir: number, role: number, cycles: number): number => {
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > 4) throw new Error(`a hammer-fly step of ${cycles} cycles (1 .. 4)`);
  return encodeDuo(dir, 0, ACT_FLY, role | ((cycles - 1) << 1));
};

export const flyTicksOf = (code: number): number => {
  const m = decodeDuo(code);
  return m.act === ACT_FLY ? (((m.ang >> 1) & 3) + 1) * FLY_CYCLE_TICKS : 0;
};

export const flyPressesAt = (code: number, t: number): boolean => {
  const m = decodeDuo(code);
  return m.act === ACT_FLY && (m.ang & 1) === FLY_BOTTOM && t % FLY_CYCLE_TICKS < 2;
};

export const HH_BASE = 32;
export const HH_RESCUER = 0;
export const HH_FROZEN = 1;

export const HH_TICKS: readonly number[] = [8, 12, 16, 20, 24, 28, 32, 40];

export const encodeHammerHit = (dir: number, jump: number, role: number, lenIdx: number): number => encodeDuo(dir, jump, ACT_WAIT, HH_BASE | role | (lenIdx << 1));

export const isHammerHit = (code: number): boolean => {
  const m = decodeDuo(code);
  return m.act === ACT_WAIT && (m.ang & HH_BASE) !== 0;
};

export const hammerHitTicksOf = (code: number): number => {
  const m = decodeDuo(code);
  return m.act === ACT_WAIT && (m.ang & HH_BASE) !== 0 ? HH_TICKS[(m.ang >> 1) & 7] : 0;
};

export const hammerHitPressesAt = (code: number, t: number): boolean => {
  const m = decodeDuo(code);
  if (m.act !== ACT_WAIT || (m.ang & HH_BASE) === 0 || (m.ang & 1) !== HH_RESCUER) return false;
  return t - (t % 2) === HH_TICKS[(m.ang >> 1) & 7] - 4;
};

export const isHammerAct = (act: number): boolean => act === ACT_HAMMER_PARTNER || act === ACT_HAMMER_HELD;
export const encodeDuo = (dir: number, jump: number, act: number, ang: number): number => (dir + 1) | (jump << 2) | (act << 3) | (ang << 6);
export const decodeDuo = (c: number): { dir: number; jump: number; act: number; ang: number } => ({ dir: (c & 3) - 1, jump: (c >> 2) & 1, act: (c >> 3) & 7, ang: c >> 6 });
export const DUO_WAIT = encodeDuo(0, 0, ACT_WAIT, 0);

export function duoInput(code: number, t: number, startIdle: boolean, aimX: number, aimY: number, out: PlayerInput): PlayerInput {
  out.direction = 0;
  out.jump = 0;
  out.hook = 0;
  out.fire = 0;
  out.wantedWeapon = 0;
  out.targetX = 0;
  out.targetY = -1;
  const m = decodeDuo(code);
  if (m.act === ACT_WAIT) return (m.ang & HH_BASE) !== 0 ? hammerHitInput(m.dir, m.jump, m.ang, t, aimX, aimY, out) : out;
  if (m.act === ACT_FLY) return flyInput(m.dir, m.ang, t, aimX, aimY, out);
  t = Math.min(t, DUO_MACRO_TICKS - 1);
  out.direction = m.dir;
  out.jump = m.jump === 1 && t < 2 ? 1 : 0;
  if (m.act === ACT_HOLD) out.hook = 1;
  else if (m.act === ACT_THROW_PARTNER || m.act === ACT_THROW_ANCHOR) {
    out.hook = startIdle || t >= 2 ? 1 : 0;
    if (m.act === ACT_THROW_PARTNER) {
      out.targetX = Math.round(aimX);
      out.targetY = Math.round(aimY);
    } else {
      out.targetX = Math.round(Math.cos((m.ang / THROW_DIRS) * 2 * Math.PI) * 256);
      out.targetY = Math.round(Math.sin((m.ang / THROW_DIRS) * 2 * Math.PI) * 256);
    }
  } else if (m.act === ACT_HAMMER_PARTNER || m.act === ACT_HAMMER_HELD) {

    if (m.act === ACT_HAMMER_HELD) out.hook = 1;
    out.wantedWeapon = 1;

    out.fire = t < 2 ? 1 : 0;
    out.targetX = Math.round(aimX);
    out.targetY = Math.round(aimY);
  }
  if (out.targetX === 0 && out.targetY === 0) out.targetY = -1;
  return out;
}

function flyInput(dir: number, ang: number, t: number, aimX: number, aimY: number, out: PlayerInput): PlayerInput {
  const ticks = (((ang >> 1) & 3) + 1) * FLY_CYCLE_TICKS;
  const e = t - (t % 2);
  out.direction = dir;
  out.targetX = Math.round(aimX);
  out.targetY = Math.round(aimY);
  if ((ang & 1) === FLY_TOP) out.hook = e < ticks - 2 ? 1 : 0;
  else {
    out.wantedWeapon = 1;
    out.fire = e % FLY_CYCLE_TICKS === 0 ? 1 : 0;
  }
  return out;
}

function hammerHitInput(dir: number, jump: number, ang: number, t: number, aimX: number, aimY: number, out: PlayerInput): PlayerInput {
  if ((ang & 1) === HH_FROZEN) return out;
  const L = HH_TICKS[(ang >> 1) & 7];
  const e = t - (t % 2);
  out.direction = dir;
  out.jump = jump === 1 && e === 0 ? 1 : 0;
  out.hook = e < L - 2 ? 1 : 0;
  out.wantedWeapon = 1;
  out.fire = e === L - 4 ? 1 : 0;
  out.targetX = Math.round(aimX);
  out.targetY = Math.round(aimY);
  if (out.targetX === 0 && out.targetY === 0) out.targetY = -1;
  return out;
}

export function duoWorld(col: Collision, earlyDescending = false): SimWorld {

  const w = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true, immediateWish: true, earlyDescending, liveClock: true });
  w.addTee(0, { x: 0, y: 0 });
  w.addTee(1, { x: 0, y: -4000 });
  return w;
}

export function loadJoint(w: DuoSim, st: Float64Array, off = 0, flags = 0): void {
  const S = w.flatStride;
  w.loadFlat(0, st, off, S);
  w.loadFlat(1, st, off + S, S);
  w.clearInputEdges(0);
  w.clearInputEdges(1);
  w.setHiddenFlags(0, flags & 7);
  w.setHiddenFlags(1, (flags >> 3) & 7);
}

export function jointFlagsOf(w: DuoSim): number {
  return w.hiddenFlagsOf(0) | (w.hiddenFlagsOf(1) << 3);
}

export function replayJoint(sim: SimWorld, start: Float64Array, codes: [number[], number[]], stepTicks: number[], ticks: number, flags = 0): { ticks: number; inputs: [PlayerInput[], PlayerInput[]]; states: Float64Array; stride: number; flags: number } {
  const S = sim.flatStride;
  loadJoint(sim, start, 0, flags);
  const inputs: [PlayerInput[], PlayerInput[]] = [[], []];
  const states = new Float64Array((ticks + 1) * 2 * S);
  sim.saveFlat(0, states, 0, S);
  sim.saveFlat(1, states, S, S);
  let at = 0;
  for (let e = 0; e < codes[0].length && at < ticks; e++) {
    const cores = [sim.coreOf(0)!, sim.coreOf(1)!];
    const startIdle = [cores[0].hookState === HOOK_IDLE, cores[1].hookState === HOOK_IDLE];
    const aim = [
      [cores[1].pos.x - cores[0].pos.x, cores[1].pos.y - cores[0].pos.y],
      [cores[0].pos.x - cores[1].pos.x, cores[0].pos.y - cores[1].pos.y],
    ];
    const hh = isHammerHit(codes[0][e]) || isHammerHit(codes[1][e]);
    for (let t = 0; t < stepTicks[e] && at < ticks; t++) {
      if (hh && t > 0 && t % 2 === 0) aimAtPartner(sim, aim);
      for (let i = 0; i < 2; i++) {
        const inp = duoInput(codes[i][e], t, startIdle[i], aim[i][0], aim[i][1], emptyInput());
        inputs[i].push(inp);
        sim.setInput(i, inp);
      }
      sim.step();
      at++;
      sim.saveFlat(0, states, at * 2 * S, S);
      sim.saveFlat(1, states, at * 2 * S + S, S);
    }
  }
  return { ticks: at, inputs, states, stride: S, flags: jointFlagsOf(sim) };
}

export function aimAtPartner(sim: DuoSim, aim: number[][]): void {
  const a = sim.coreOf(0)!;
  const b = sim.coreOf(1)!;
  aim[0][0] = b.pos.x - a.pos.x;
  aim[0][1] = b.pos.y - a.pos.y;
  aim[1][0] = a.pos.x - b.pos.x;
  aim[1][1] = a.pos.y - b.pos.y;
}

export function playTapes(sim: SimWorld, start: Float64Array, tapes: [readonly PlayerInput[], readonly PlayerInput[]], ticks: number, flags = 0): Float64Array {
  const S = sim.flatStride;
  loadJoint(sim, start, 0, flags);
  const states = new Float64Array((ticks + 1) * 2 * S);
  sim.saveFlat(0, states, 0, S);
  sim.saveFlat(1, states, S, S);
  const idle = emptyInput();
  for (let t = 0; t < ticks; t++) {
    for (let i = 0; i < 2; i++) sim.setInput(i, tapes[i][t] ?? idle);
    sim.step();
    sim.saveFlat(0, states, (t + 1) * 2 * S, S);
    sim.saveFlat(1, states, (t + 1) * 2 * S + S, S);
  }
  return states;
}

export function countFire(counter: number, prev: number, raw: number, release = 1): number {
  if (raw === prev) return counter;
  return (counter + (raw === 1 ? 1 : release)) & 63;
}

export function pressCounted(tape: readonly PlayerInput[], release = 1): PlayerInput[] {
  let counter = 0;
  let prev = 0;
  return tape.map((inp) => {
    const f = inp.fire & 1;
    counter = countFire(counter, prev, f, release);
    prev = f;
    return { ...inp, fire: counter };
  });
}

export function duoDeathsOf(states: Float64Array, S: number, ticks: number): { tee: 0 | 1; tick: number; respawned: boolean }[] {
  const out: { tee: 0 | 1; tick: number; respawned: boolean }[] = [];
  for (const tee of [0, 1] as const) {
    let first = -1;
    let respawned = false;
    for (let t = 0; t <= ticks; t++) {
      const alive = states[t * 2 * S + tee * S + FLAT_ALIVE] === 1;
      if (!alive && first < 0) first = t;
      if (alive && first >= 0) respawned = true;
    }
    if (first >= 0) out.push({ tee, tick: first, respawned });
  }
  return out.sort((a, b) => a.tick - b.tick || a.tee - b.tee);
}
