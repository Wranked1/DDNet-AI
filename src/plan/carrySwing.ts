import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import type { SimWorld } from "../core/world.ts";
import type { Collision } from "../core/collision.ts";
import { PHYSICAL_SIZE, TUNING } from "../core/tuning.ts";
import { cargoRng } from "./cargoPlan.ts";
import type { TargetField } from "./carryCem.ts";
import { loadJoint } from "./duoReplay.ts";
import { haulAimOf } from "./carryLand.ts";
import { HOOK_GRABBED } from "../core/characterCore.ts";

const HALF = PHYSICAL_SIZE / 2;
const FOOT = HALF + 5;
const TILE = 32;

export const SWING_SPEC: readonly [string, number, number][] = [
  ["cH1", 0, 70],
  ["cA1", -80, 80],
  ["cH2", 0, 70],
  ["cA2", -80, 80],
  ["cH3", 0, 70],
  ["cA3", -80, 80],
  ["cD", -1.5, 1.5],
  ["hN", 0, 6.49],
  ["hH", 8, 40],
  ["sV", 4, 16],
  ["sT", 0, 90],
  ["fD", -1.5, 1.5],
  ["sA", -180, 180],
  ["sH", 2, 120],
  ["sD", -1.5, 1.5],
  ["eD", -1.5, 1.5],
  ["aJ", 0, 60],
  ["hJ", 2, 40],
  ["tD", -1.5, 1.5],
];

export const SWING_SPEC_TURN: readonly [string, number, number][] = [
  ["sK", 0, 640],
  ["tN", 1, 3.49],
  ["fK", 0, 90],
  ["fE", -1.5, 1.5],
];
export const SWING_NOTURN = 600;

export const SWING_HOLD = 2;
export const SWING_STEER = 6;
export const SWING_NOJUMP = 40;
export const SWING_HOP = 8;
export const SWING_ON = 420;
export const SWING_SLOW = 900;
export const SWING_TICK = 0.001;
export const SWING_ELITE = 0.1;
export const SWING_FLOOR = 0.02;
export const SWING_PATIENCE = 6;
export type SwingProgram = Record<string, number>;

export type SwingOpts = { maxTicks: number; seed: number; timeLimitMs: number; clock: () => number; pop: number; turn: boolean; partner: boolean; climb: boolean };
export const DEFAULT_SWING: SwingOpts = { maxTicks: 8_000_000, seed: 1, timeLimitMs: Infinity, clock: () => performance.now(), pop: 300, turn: false, partner: false, climb: true };
export const SWING_CLIMB: readonly string[] = ["cH1", "cA1", "cH2", "cA2", "cH3", "cA3", "cD", "hN", "hH"];
export type SwingCounters = { simTicks: number; programs: number; iters: number; restarts: number; best: number; bestProgram?: SwingProgram };
export type SwingResult = { found: { tapes: [PlayerInput[], PlayerInput[]]; ticks: number } | null; counters: SwingCounters };

export function fieldSmooth(field: TargetField, x: number, y: number): number {
  const f = field.at(x, y);
  if (!Number.isFinite(f)) return f;
  const cx = Math.floor(x / TILE) * TILE + TILE / 2;
  const cy = Math.floor(y / TILE) * TILE + TILE / 2;
  let best = f;
  let frac = 0;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const g = field.at(cx + dx * TILE, cy + dy * TILE);
    if (!(g < best)) continue;
    best = g;
    frac = (TILE / 2 - (dx * (x - cx) + dy * (y - cy))) / TILE;
  }
  return f + Math.max(0, Math.min(1, frac));
}

export const SWING_SNAP = 3;
export const SWING_FLY = 4;
export const snapReach = (vx: number, vy: number): number => Math.max(80, TUNING.hookLength - SWING_FLY * Math.hypot(vx, vy));
export const flightOk = (x: number, y: number, a: number, dist: number, vel: { x: number; y: number }): boolean => {
  const ux = Math.sin(a);
  const uy = -Math.cos(a);
  const k = Math.max(1, Math.ceil((dist - 42) / TUNING.hookFireSpeed));
  for (let j = 1; j <= k; j++) {
    const r = 42 + TUNING.hookFireSpeed * j;
    const px = x + vel.x * (j - 1);
    const py = y + vel.y * (j - 1) + (TUNING.gravity * (j - 1) * j) / 2;
    if (Math.hypot(x + ux * r - px, y + uy * r - py) > TUNING.hookLength) return false;
  }
  return true;
};
export function snapAim(col: Collision, x: number, y: number, deg: number, reach: number = TUNING.hookLength, vel?: { x: number; y: number }): number {
  for (let k = 0; k * SWING_SNAP <= 90; k++) {
    for (const d of k === 0 ? [deg] : [deg + k * SWING_SNAP, deg - k * SWING_SNAP]) {
      const a = (d * Math.PI) / 180;
      const ex = x + Math.sin(a) * TUNING.hookLength * (vel === undefined ? 1 : 2);
      const ey = y - Math.cos(a) * TUNING.hookLength * (vel === undefined ? 1 : 2);
      const h = col.intersectLineHook({ x, y }, { x: ex, y: ey });
      const dist = Math.hypot(h.outPos.x - x, h.outPos.y - y);
      if (h.collision !== 0 && !col.isNoHook(h.outPos.x, h.outPos.y) && dist > 40 && (vel === undefined ? dist <= reach : flightOk(x, y, a, dist, vel))) return d;
    }
  }
  return deg;
}

const sgn = (v: number): number => (v < -0.5 ? -1 : v > 0.5 ? 1 : 0);
export const aimAt = (deg: number): [number, number] => {
  const a = (deg * Math.PI) / 180;
  const x = Math.round(Math.sin(a) * 256) + 0;
  const y = Math.round(-Math.cos(a) * 256) + 0;
  return x === 0 && y === 0 ? [0, -1] : [x, y];
};

export function playSwing(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, field: TargetField, done: (st: Float64Array, S: number) => boolean, p: SwingProgram, tape: PlayerInput[], turn = false, partner = false): number {
  const { cargo, carrier } = pair;
  loadJoint(w, J, 0, flags);
  const S = w.flatStride;
  const st = new Float64Array(2 * S);
  const idle = emptyInput();
  const cc = w.coreOf(carrier)!;
  const ground = (): boolean => col.isSolid(cc.pos.x + HALF, cc.pos.y + FOOT) || col.isSolid(cc.pos.x - HALF, cc.pos.y + FOOT);

  const ropes: [number, number, number][] = [];
  let cH = 0;
  for (const k of [1, 2, 3]) {
    const h = p[`cH${k}`] < 4 ? 0 : 2 * Math.round(p[`cH${k}`] / 2);
    if (h === 0) continue;
    ropes.push([cH, cH + h, p[`cA${k}`]]);
    cH += h;
  }

  const hH = 2 * Math.round(p.hH / 2);
  for (let k = 0; k < Math.floor(p.hN ?? 0); k++) {
    ropes.push([cH, cH + hH, NaN]);
    cH += hH;
  }
  const sT = 2 * Math.round(p.sT / 2);
  const sH = 2 * Math.round(p.sH / 2);
  let rel = cH + sT + sH;
  const eD = sgn(p.eD);
  const aJ = 2 * Math.round(p.aJ / 2);

  const sK = turn && p.sK !== undefined && p.sK < SWING_NOTURN && eD !== 0 && sgn(p.sD) !== 0 ? p.sK : Infinity;
  let turned = false;

  const tN = turn && p.tN !== undefined ? Math.max(1, Math.round(p.tN)) : 1;
  let thaws = 0;
  const fly = (): { x: number; y: number } | undefined => (turn ? { x: cc.vel.x, y: cc.vel.y } : undefined);
  const hJ = 2 * Math.round(p.hJ / 2);
  let best = Infinity;

  let column = NaN;
  let hopAt = -1;
  let wasFrozen = false;
  let thawed = false;
  let inp: PlayerInput = idle;
  const stood = ground();

  const cAim = ropes.map(() => NaN);
  let sAim = NaN;
  for (let t = 0; t < rel + SWING_ON; t++) {
    if (t % 2 === 0) {
      const x: PlayerInput = { ...idle, wantedWeapon: 1 };
      const frozen = w.freezeTicksOf(carrier) > 0;
      if (frozen) wasFrozen = true;
      else if (wasFrozen) {
        wasFrozen = false;
        if (++thaws >= tN) thawed = true;
      }
      if (t < cH) {
        const k = ropes.findIndex((r) => t >= r[0] && t < r[1]);
        const [r0, , ra] = ropes[k];
        if (t === r0 + 2 || (Number.isNaN(ra) && t === r0)) {
          if (Number.isNaN(ra)) {
            const a = haulAimOf(col, cc.pos.x, cc.pos.y, sgn(p.cD));
            cAim[k] = Number.isNaN(a) ? 0 : (a * 180) / Math.PI;
          } else cAim[k] = snapAim(col, cc.pos.x, cc.pos.y, ra, snapReach(cc.vel.x, cc.vel.y), fly());
        }
        [x.targetX, x.targetY] = aimAt(Number.isNaN(cAim[k]) ? ra : cAim[k]);
        x.hook = t >= r0 + 2 ? 1 : 0;
        x.direction = sgn(p.cD);
        x.jump = stood && t < 2 ? 1 : 0;
      } else if (t < cH + sT) {
        const fk = turn && p.fK !== undefined && t - cH >= 2 * Math.round(p.fK / 2) ? p.fE : p.fD;
        if (Number.isNaN(column)) column = cc.pos.x;
        if (turn && fk === SWING_HOLD) {
          const ahead = column - (cc.pos.x + 3 * cc.vel.x);
          x.direction = ahead > SWING_STEER ? 1 : ahead < -SWING_STEER ? -1 : 0;
        } else x.direction = sgn(fk);
      } else if (t < rel && t >= cH + sT + 4 && eD !== 0 && cc.vel.x * eD >= p.sV) {

        rel = t;
        x.direction = eD;
      } else if (t < rel) {
        if (t === cH + sT + 2) {
          const gc = w.coreOf(cargo)!;
          sAim = turn && partner ? (Math.atan2(gc.pos.x - cc.pos.x, cc.pos.y - gc.pos.y) * 180) / Math.PI : snapAim(col, cc.pos.x, cc.pos.y, p.sA, snapReach(cc.vel.x, cc.vel.y), fly());
        }
        [x.targetX, x.targetY] = aimAt(Number.isNaN(sAim) ? p.sA : sAim);

        x.hook = t >= cH + sT + 2 ? 1 : 0;
        if (!turned && cc.hookState === HOOK_GRABBED && (cc.pos.x - cc.hookPos.x) * sgn(p.sD) >= sK) turned = true;
        x.direction = turned ? eD : sgn(p.sD);
      } else if (thawed) {
        x.direction = sgn(p.tD);
      } else {
        x.direction = eD;
        if (aJ < SWING_NOJUMP && t - rel >= aJ && t - rel < aJ + 2) x.jump = 1;
        if (hopAt < 0 && !frozen && t - rel > 4 && ground() && Math.abs(cc.vel.x) >= SWING_HOP) hopAt = t;
        if (hopAt >= 0 && (t - hopAt < 2 || (t - hopAt >= hJ && t - hopAt < hJ + 2))) x.jump = 1;
      }
      inp = x;
    }
    tape.push(inp);
    w.setInput(carrier, inp);
    w.setInput(cargo, idle);
    w.step();
    w.saveFlat(0, st, 0, S);
    w.saveFlat(1, st, S, S);
    if (!w.isAlive(carrier) || w.isDeepFrozen(carrier)) return best + SWING_TICK * Math.max(0, tape.length - SWING_SLOW);
    const f = fieldSmooth(field, cc.pos.x, cc.pos.y);
    if (Number.isFinite(f) && f < best) best = f;
    if (done(st, S)) return -1;
  }
  return best + SWING_TICK * Math.max(0, tape.length - SWING_SLOW);
}

export function swingCarrier(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, field: TargetField, done: (st: Float64Array, S: number) => boolean, opts: Partial<SwingOpts> = {}): SwingResult {
  const o: SwingOpts = { ...DEFAULT_SWING, ...opts };
  const rng = cargoRng(o.seed);
  const t0 = o.clock();
  const counters: SwingCounters = { simTicks: 0, programs: 0, iters: 0, restarts: 0, best: Infinity };
  const gauss = (): number => {
    let u = 0;
    while (u === 0) u = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
  };
  const spec = (o.turn ? [...SWING_SPEC, ...SWING_SPEC_TURN] : SWING_SPEC).filter(([name]) => o.climb || !SWING_CLIMB.includes(name));
  const fixed: SwingProgram = {};
  if (!o.climb) for (const name of SWING_CLIMB) fixed[name] = 0;
  const n = spec.length;
  let mu = new Array<number>(n).fill(0);
  let sd = new Array<number>(n).fill(0);
  let fresh = true;
  let runBest = Infinity;
  let stale = 0;
  const spent = (): boolean => counters.simTicks >= o.maxTicks || o.clock() - t0 > o.timeLimitMs;
  while (!spent()) {
    const rs: { s: number; p: SwingProgram }[] = [];
    for (let i = 0; i < o.pop && !spent(); i++) {
      const p: SwingProgram = { ...fixed };
      spec.forEach(([name, lo, hi], j) => {
        const v = fresh ? lo + (hi - lo) * rng() : mu[j] + sd[j] * gauss();
        p[name] = Math.max(lo, Math.min(hi, v));
      });
      const tape: PlayerInput[] = [];
      const s = playSwing(col, w, J, flags, pair, field, done, p, tape, o.turn, o.partner);
      counters.simTicks += tape.length;
      counters.programs++;
      if (s < 0) {
        counters.best = -1;
        const none = tape.map(() => emptyInput());
        return { found: { tapes: pair.carrier === 0 ? [tape, none] : [none, tape], ticks: tape.length }, counters };
      }
      if (s < counters.best) {
        counters.best = s;
        counters.bestProgram = p;
      }
      rs.push({ s, p });
    }
    if (rs.length < 8) break;
    counters.iters++;
    rs.sort((a, b) => a.s - b.s);
    const el = rs.slice(0, Math.max(4, Math.floor(rs.length * SWING_ELITE)));
    mu = spec.map(([name]) => el.reduce((s, r) => s + r.p[name], 0) / el.length);
    sd = spec.map(([name, lo, hi], j) => Math.max((hi - lo) * SWING_FLOOR, Math.sqrt(el.reduce((s, r) => s + (r.p[name] - mu[j]) ** 2, 0) / el.length)));
    fresh = false;
    if (rs[0].s < runBest - 1e-9) {
      runBest = rs[0].s;
      stale = 0;
    } else if (++stale >= SWING_PATIENCE) {
      fresh = true;
      runBest = Infinity;
      stale = 0;
      counters.restarts++;
    }
  }
  return { found: null, counters };
}
