import type { Collision } from "../core/collision.ts";
import { HOOK_GRABBED, HOOK_IDLE } from "../core/characterCore.ts";
import { TUNING } from "../core/tuning.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import type { DuoSim } from "../core/wasmSim.ts";
import { duoWorld, jointFlagsOf, loadJoint } from "./duoReplay.ts";
import { ROPE_REACH_PX } from "./duoSearch.ts";

export const OP_DRAG = 0;
export const OP_CATCH = 1;
export const OP_FLING = 2;
export const OP_KINDS = 3;
export const DRAG_HOLD: readonly number[] = [12, 16, 24];
export const DRAG_REL: readonly number[] = [4, 6];
export const DRAG_TOTAL: readonly number[] = [48, 72, 96, 120];

export const CATCH_AHEAD: readonly number[] = [0, 1, 2, 3, 4, 6];
export const CATCH_DELAY: readonly number[] = [0, 2, 4, 6, 8, 10, 12];

export const CATCH_DOOM = 64;
export const CATCH_SETTLE = 240;
export const CATCH_TRIES = 32;

export const CATCH_SEARCH_TICKS = 600;

export const CATCH_URGENT_VY = 10;

export const HOOK_FLY_PX = TUNING.hookFireSpeed;
export const HOOK_START_PX = 42;
export const CATCH_HOLD: readonly number[] = [16, 20, 24, 28];

export const CATCH_STUCK_MOVE = 64;
export const CATCH_VY = 3;
export const FLING_PULL: readonly number[] = [16, 20, 24];
export const FLING_TAIL: readonly number[] = [8, 24, 40];
export const FLING_SCAN_TILES = 5;

export const FLING_HELD = 0;
export const FLING_REL0 = 1;
export const FLING_REL2 = 2;

export const OPS_MAX_TICKS = 120;

export type OpPlan = { kind: number; actor: number; ticks: number; v: number[] };

const isFree = (w: DuoSim, i: number): boolean => {
  const c = w.coreOf(i);
  return w.isAlive(i) && c !== undefined && !c.solo && !c.liveFrozen && w.freezeTicksOf(i) <= 0 && !w.isDeepFrozen(i);
};
const isFrozen = (w: DuoSim, i: number): boolean => {
  const c = w.coreOf(i);
  return w.isAlive(i) && c !== undefined && !c.solo && !c.liveFrozen && w.freezeTicksOf(i) > 0 && !w.isDeepFrozen(i);
};
const dist = (w: DuoSim, a: number, b: number): number => {
  const ca = w.coreOf(a)!;
  const cb = w.coreOf(b)!;
  return Math.hypot(cb.pos.x - ca.pos.x, cb.pos.y - ca.pos.y);
};

const ropeLine = (col: Collision, w: DuoSim, a: number): boolean => {
  const ca = w.coreOf(a)!;
  const cp = w.coreOf(1 - a)!;
  return !ca.hookHitDisabled && dist(w, a, 1 - a) < ROPE_REACH_PX && col.intersectLineHook(ca.pos, cp.pos).collision === 0;
};

const freezeNear = (col: Collision, w: DuoSim, i: number, tiles: number): boolean => {
  const c = w.coreOf(i)!;
  for (let dy = -tiles; dy <= tiles; dy++) for (let dx = -tiles; dx <= tiles; dx++) if (col.isAnyFreeze(c.pos.x + dx * 32, c.pos.y + dy * 32)) return true;
  return false;
};
export const canJumpOf = (col: Collision, w: DuoSim, i: number): boolean => {
  const c = w.coreOf(i)!;
  const h = 14;
  return col.isSolid(c.pos.x + h, c.pos.y + h + 5) || col.isSolid(c.pos.x - h, c.pos.y + h + 5) || (c.jumped & 2) === 0;
};

export function dragActors(col: Collision, w: DuoSim): number[] {
  for (let a = 0; a < 2; a++) if (isFree(w, a) && isFrozen(w, 1 - a) && ropeLine(col, w, a)) return [a];
  return [];
}

export function catchActors(col: Collision, w: DuoSim): number[] {
  const out: number[] = [];
  for (let a = 0; a < 2; a++) {
    const p = 1 - a;
    if (!isFree(w, a) || !w.isAlive(p) || w.isDeepFrozen(p)) continue;
    const cp = w.coreOf(p)!;
    if (cp.solo || cp.liveFrozen || cp.vel.y <= CATCH_VY || dist(w, a, p) >= ROPE_REACH_PX + 64) continue;
    if (w.freezeTicksOf(p) <= 0 && !freezeNear(col, w, p, 3)) continue;
    out.push(a);
  }
  return out;
}

export function catchUrgent(w: DuoSim, actors: readonly number[]): boolean {
  for (const a of actors) if (w.coreOf(1 - a)!.vel.y > CATCH_URGENT_VY) return true;
  return false;
}

export function flingActors(col: Collision, w: DuoSim): number[] {
  const out: number[] = [];
  for (let a = 0; a < 2; a++) {
    const ca = w.coreOf(a)!;
    if (!isFree(w, a) || !isFree(w, 1 - a) || w.reloadOf(a) !== 0 || ca.hammerHitDisabled) continue;
    if (!(ca.hookState === HOOK_IDLE || (ca.hookState === HOOK_GRABBED && ca.hookedPlayer === 1 - a))) continue;
    const d = dist(w, a, 1 - a);
    if (d <= HOOK_START_PX || !ropeLine(col, w, a) || !freezeNear(col, w, 1 - a, FLING_SCAN_TILES)) continue;
    out.push(a);
  }
  return out;
}

export function dragPlan(col: Collision, w: DuoSim, actor: number, rng: { int(n: number): number }): OpPlan {
  const hold = DRAG_HOLD[rng.int(DRAG_HOLD.length)];
  const rel = DRAG_REL[rng.int(DRAG_REL.length)];
  const dir = rng.int(3) - 1;
  const jump = rng.int(2) === 1 && canJumpOf(col, w, actor) ? 1 : 0;
  const ticks = DRAG_TOTAL[rng.int(DRAG_TOTAL.length)];
  return { kind: OP_DRAG, actor, ticks, v: [hold, rel, dir, jump] };
}

export function flingPlan(col: Collision, w: DuoSim, actor: number, rng: { int(n: number): number }): OpPlan {
  const pull = FLING_PULL[rng.int(FLING_PULL.length)];
  const mode = rng.int(3);
  const dir = rng.int(3) - 1;
  const jump = rng.int(2) === 1 && canJumpOf(col, w, actor) ? 1 : 0;
  const tail = FLING_TAIL[rng.int(FLING_TAIL.length)];
  return { kind: OP_FLING, actor, ticks: pull + 2 + tail, v: [pull, mode, dir, jump, tail] };
}

export function rollPartner(w: DuoSim, pw: DuoSim, buf: Float64Array, partner: number, n: number, doom = n, col: Collision | null = null): { pred: number[]; frozen: boolean; rolled: number; died: boolean; otherDied: boolean } {
  const S = w.flatStride;
  w.saveFlat(0, buf, 0, S);
  w.saveFlat(1, buf, S, S);
  loadJoint(pw, buf, 0, jointFlagsOf(w));
  for (let i = 0; i < 2; i++) pw.setTuneZone(i, w.tuneZoneOf(i));
  let frozen = w.freezeTicksOf(partner) > 0;
  const pred: number[] = [];
  let rolled = 0;
  let died = false;
  const N = Math.max(n, doom);
  for (let t = 0; t < N; t++) {
    pw.setInput(0, IDLE);
    pw.setInput(1, IDLE);
    pw.step();
    rolled++;
    if (!pw.isAlive(partner)) {
      died = true;
      break;
    }
    const c = pw.coreOf(partner)!;
    if (col !== null && c.vel.y === 0 && (col.isSolid(c.pos.x + 14, c.pos.y + 19) || col.isSolid(c.pos.x - 14, c.pos.y + 19))) break;
    if (t >= n) continue;
    pred.push(c.pos.x, c.pos.y);
    if (pw.freezeTicksOf(partner) > 0) frozen = true;
  }
  return { pred, frozen, rolled, died, otherDied: !pw.isAlive(1 - partner) };
}
const IDLE: PlayerInput = emptyInput();
const SIM_INP: [PlayerInput, PlayerInput] = [emptyInput(), emptyInput()];
const SIM_FIRED = [0, 0];

function catchSaves(col: Collision, w: DuoSim, pw: DuoSim, buf: Float64Array, flags: number, plan: OpPlan, ticksOut: { n: number }, stuckAt: { x: number; y: number } | null): boolean {
  loadJoint(pw, buf, 0, flags);
  for (let i = 0; i < 2; i++) {
    pw.clearInputEdges(i, 0, 1);
    pw.setTuneZone(i, w.tuneZoneOf(i));
  }
  SIM_FIRED[0] = 0;
  SIM_FIRED[1] = 0;
  for (let tk = 0; tk < plan.ticks; tk += 2) {
    opSlotInput(col, pw, plan, tk, SIM_INP, SIM_FIRED);
    for (let k = 0; k < 2; k++) {
      pw.setInput(0, SIM_INP[0]);
      pw.setInput(1, SIM_INP[1]);
      pw.step();
      ticksOut.n++;
      if (!pw.isAlive(0) || !pw.isAlive(1)) return false;
    }
  }

  let still = 0;
  for (let t = 0; t < CATCH_SETTLE; t++) {
    pw.setInput(0, IDLE);
    pw.setInput(1, IDLE);
    pw.step();
    ticksOut.n++;
    if (!pw.isAlive(0) || !pw.isAlive(1)) return false;
    const a = pw.coreOf(0)!.vel;
    const b = pw.coreOf(1)!.vel;
    still = Math.abs(a.x) < 0.05 && Math.abs(a.y) < 0.05 && Math.abs(b.x) < 0.05 && Math.abs(b.y) < 0.05 ? still + 1 : 0;
    if (still >= 2) {
      if (stuckAt === null) return true;
      const p = pw.coreOf(1 - plan.actor)!.pos;
      const q = pw.coreOf(plan.actor)!.pos;
      return Math.hypot(p.x - stuckAt.x, p.y - stuckAt.y) >= CATCH_STUCK_MOVE && Math.hypot(p.x - q.x, p.y - q.y) < Math.hypot(stuckAt.x - q.x, stuckAt.y - q.y);
    }
  }
  return false;
}

export function catchPlan(col: Collision, w: DuoSim, pw: DuoSim, buf: Float64Array, actor: number, rng: { int(n: number): number }, ticksOut: { n: number; tried?: number; safe?: number }, stuck = false): OpPlan | null {
  const ca = w.coreOf(actor)!;
  const cp = w.coreOf(1 - actor)!;
  const lead = ca.hookState === HOOK_IDLE ? 0 : 2;
  const maxAhead = CATCH_AHEAD[CATCH_AHEAD.length - 1];
  const maxDelay = CATCH_DELAY[CATCH_DELAY.length - 1];
  const r = rollPartner(w, pw, buf, 1 - actor, lead + maxDelay + maxAhead, CATCH_DOOM, col);
  ticksOut.n += r.rolled;

  let stuckAt: { x: number; y: number } | null = null;
  if (stuck && r.frozen && !r.died && pw.isAlive(1 - actor) && pw.freezeTicksOf(1 - actor) > 0) {
    const ce = pw.coreOf(1 - actor)!;
    if (col.isAnyFreeze(ce.pos.x, ce.pos.y)) stuckAt = { x: ce.pos.x, y: ce.pos.y };
  }

  if (ticksOut.safe !== undefined) ticksOut.safe = r.died || stuckAt !== null ? 0 : r.rolled;

  if (!r.frozen || !(r.died || stuckAt !== null) || r.otherDied) return null;
  const pred = [cp.pos.x, cp.pos.y, ...r.pred];
  const places = pred.length / 2;
  const valid: number[] = [];
  const targets: number[] = [];
  for (const k of CATCH_AHEAD) {
    for (const delay of CATCH_DELAY) {
      const T = lead + delay;
      let at = -1;
      if (k > 0) at = T + k;
      else {

        for (let sx = 1; sx <= 5 && at < 0; sx++) {
          const n = T + sx - 1;
          if (n < places && Math.hypot(pred[2 * n] - ca.pos.x, pred[2 * n + 1] - ca.pos.y) <= HOOK_START_PX + HOOK_FLY_PX * sx) at = n;
        }
      }
      if (at < 0 || at >= places) continue;
      const px = pred[2 * at];
      const py = pred[2 * at + 1];
      if (Math.hypot(px - ca.pos.x, py - ca.pos.y) >= ROPE_REACH_PX) continue;
      if (col.intersectLineHook(ca.pos, { x: px, y: py }).collision !== 0) continue;
      valid.push(k, delay);
      targets.push(px, py);
    }
  }
  if (valid.length === 0) return null;

  const per = CATCH_HOLD.length * 3;
  const total = (valid.length / 2) * per;
  const order: number[] = [];
  for (let i = 0; i < total; i++) order.push(i);
  const flags = jointFlagsOf(w);
  const tries = Math.min(total, CATCH_TRIES);
  const stopAt = ticksOut.n + CATCH_SEARCH_TICKS;
  for (let i = 0; i < tries && ticksOut.n < stopAt; i++) {
    const j = i + rng.int(total - i);
    const v = order[j];
    order[j] = order[i];
    order[i] = v;
    const pick = Math.floor(v / per);
    const hold = CATCH_HOLD[Math.floor(v / 3) % CATCH_HOLD.length];
    const delay = valid[2 * pick + 1];
    const plan: OpPlan = { kind: OP_CATCH, actor, ticks: lead + delay + hold, v: [valid[2 * pick], hold, (v % 3) - 1, lead, delay, targets[2 * pick], targets[2 * pick + 1]] };
    if (ticksOut.tried !== undefined) ticksOut.tried++;
    if (catchSaves(col, w, pw, buf, flags, plan, ticksOut, stuckAt)) return plan;
  }
  return null;
}

export function opSlotInput(col: Collision, w: DuoSim, plan: OpPlan, tk: number, inp: [PlayerInput, PlayerInput], fired: number[]): void {
  const a = plan.actor;
  const p = 1 - a;
  for (let i = 0; i < 2; i++) {
    const x = inp[i];
    x.direction = 0;
    x.jump = 0;
    x.hook = 0;
    x.fire = 0;
    x.wantedWeapon = 1;
    x.targetX = 0;
    x.targetY = -1;
  }
  const ca = w.coreOf(a)!;
  const cp = w.coreOf(p)!;
  const x = inp[a];
  let ax = Math.round(cp.pos.x - ca.pos.x);
  let ay = Math.round(cp.pos.y - ca.pos.y);
  let fire = 0;
  if (plan.kind === OP_DRAG) {
    const [hold, rel, dir, jump] = plan.v;
    const ph = tk % (hold + rel);
    x.hook = ph < hold ? 1 : 0;
    x.direction = dir;
    if (jump === 1 && ph === 0 && canJumpOf(col, w, a)) x.jump = 1;
  } else if (plan.kind === OP_CATCH) {
    const [, , dir, lead, delay, tx, ty] = plan.v;
    x.direction = dir;
    x.hook = tk >= lead + delay ? 1 : 0;

    if (ca.hookState === HOOK_IDLE && tk >= lead + delay) {
      ax = Math.round(tx - ca.pos.x);
      ay = Math.round(ty - ca.pos.y);
    }
  } else {
    const [pull, mode, dir, jump] = plan.v;
    const ropeEnd = pull + (mode === FLING_HELD ? 2 : mode === FLING_REL0 ? 0 : -2);
    x.hook = tk < ropeEnd ? 1 : 0;
    x.direction = tk < pull ? dir : 0;
    if (jump === 1 && tk === 0 && canJumpOf(col, w, a)) x.jump = 1;
    if (tk === pull) fire = 1;
  }
  if (ax === 0 && ay === 0) ay = -1;
  x.targetX = ax;
  x.targetY = ay;
  x.fire = fire === 1 && fired[a] === 0 && w.reloadOf(a) === 0 && w.freezeTicksOf(a) === 0 ? 1 : 0;
  fired[a] = x.fire;
  fired[p] = 0;
}

export const opsRollWorld = (col: Collision): DuoSim => duoWorld(col);
