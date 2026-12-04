import type { Collision } from "../core/collision.ts";
import { TUNING } from "../core/tuning.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { hammerHit32, hammerStart32 } from "../core/world.ts";
import type { SimWorld } from "../core/world.ts";
import { cargoRng } from "./cargoPlan.ts";
import type { LedgeRef } from "./carryCut.ts";
import { LandingSet, flightOf, restsOnAny } from "./carryLand.ts";
import { jointFlagsOf, loadJoint } from "./duoReplay.ts";

const TILE = 32;
const HALF = 14;
const FOOT = HALF + 5;
const HOOK_FLYING = 4;
const HOOK_GRABBED = 5;

export const TOSS_SLING_V = 14.9;

export const TOSS_TICKS = 460;
export const TOSS_ROLL = 200;

export const TOSS_MISS_NEAR = 6;
export const TOSS_TRIG = 4;

export const TOSS_PATIENCE = 8;
export const TOSS_ELITE = 0.1;
export const TOSS_FLOOR = 0.02;

export const TOSS_SPEC: readonly (readonly [string, number, number])[] = [
  ["xr", 6, 13],
  ["xrel", 1.4, 4.5],
  ["jdx", 30, 150],
  ["rT", 0, 34],
  ["rH", 2, 60],
  ["ajT", 2, 80],
  ["r2", -1, 30],
  ["r2H", 2, 60],
  ["pump", -1, 1],
  ["aLo", -10, 80],
  ["aHi", 30, 95],
  ["d0", -1, 80],
  ["dL", 0, 30],
  ["ropeY", -40, 40],
  ["sling", -1, 1],
  ["rMode", -1, 1],
  ["rDx", 20, 360],
  ["sAt", 2, 13],
];
export type TossProgram = Record<string, number>;

export type TossOpts = {
  maxTicks: number;
  seed: number;
  timeLimitMs: number;
  clock: () => number;

  pop: number;
};
export const DEFAULT_TOSS: TossOpts = { maxTicks: 20_000_000, seed: 1, timeLimitMs: Infinity, clock: () => performance.now(), pop: 400 };

export type TossCounters = { simTicks: number; programs: number; iters: number; restarts: number; best: number; bestAt: string };
export type TossResult = {

  landed: { tape: PlayerInput[]; ticks: number; end: Float64Array; flags: number; program: TossProgram } | null;
  counters: TossCounters;
};

const slingMemo = new WeakMap<Collision, Map<string, [number, number] | null>>();
export function slingAimOf(col: Collision, x: number, y: number, dir: number): [number, number] | null {
  let m = slingMemo.get(col);
  if (m === undefined) {
    m = new Map();
    slingMemo.set(col, m);
  }
  const key = `${Math.round(x / 8)},${Math.round(y / 8)},${dir}`;
  const had = m.get(key);
  if (had !== undefined) return had;

  x = Math.round(x / 8) * 8;
  y = Math.round(y / 8) * 8;
  const reach = TUNING.hookLength - 5;
  const solid = (tx: number, ty: number): boolean => tx < 0 || ty < 0 || tx >= col.width || ty >= col.height || col.isSolid(tx * TILE + TILE / 2, ty * TILE + TILE / 2);
  let best: [number, number] | null = null;
  let bestAhead = -Infinity;
  let bestDy = Infinity;
  const x0 = Math.floor((x - reach) / TILE);
  const x1 = Math.floor((x + reach) / TILE);
  const y0 = Math.floor((y - reach) / TILE);
  const y1 = Math.floor((y + reach) / TILE);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (!solid(tx, ty) || col.isNoHook(tx * TILE + TILE / 2, ty * TILE + TILE / 2)) continue;
      const cx = tx * TILE + TILE / 2;
      if ((cx - x) * dir <= 0) continue;

      const pts: [number, number][] = [];
      for (let k = 2; k < TILE; k += 4) {
        if (!solid(tx + 1, ty)) pts.push([(tx + 1) * TILE - 1, ty * TILE + k]);
        if (!solid(tx - 1, ty)) pts.push([tx * TILE + 1, ty * TILE + k]);
        if (!solid(tx, ty - 1)) pts.push([tx * TILE + k, ty * TILE + 1]);
        if (!solid(tx, ty + 1)) pts.push([tx * TILE + k, (ty + 1) * TILE - 1]);
      }
      for (const [px, py] of pts) {
        const l = Math.hypot(px - x, py - y);
        if (l > reach || l < 60) continue;
        const ahead = (px - x) * dir;
        const ady = Math.abs(py - y);
        if (ahead < bestAhead - 1e-9 || (Math.abs(ahead - bestAhead) <= 1e-9 && ady >= bestDy)) continue;
        const s = 4096 / l;
        const ax = Math.round((px - x) * s);
        const ay = Math.round((py - y) * s);
        const al = Math.hypot(ax, ay);
        const ux = ax / al;
        const uy = ay / al;
        let ok = false;
        for (let i = 1; i <= reach; i++) {
          const qx = x + ux * i;
          const qy = y + uy * i;
          if (col.isSolid(qx, qy)) {

            ok = Math.floor(Math.round(qx) / TILE) === tx && Math.floor(Math.round(qy) / TILE) === ty && !col.isNoHook(qx, qy);
            break;
          }
        }
        if (!ok) continue;
        best = [ax, ay];
        bestAhead = ahead;
        bestDy = ady;
      }
    }
  }
  m.set(key, best);
  return best;
}

function missOf(col: Collision, ledges: readonly LedgeRef[], dir: number, x: number, y: number, vx: number, vy: number): number {
  const edge = dir < 0 ? (Math.max(...ledges.map((l) => l.x1)) + 1) * TILE + HALF : Math.min(...ledges.map((l) => l.x0)) * TILE - HALF;
  const top = Math.min(...ledges.map((l) => l.row + 1)) * TILE - HALF;
  let m = Infinity;
  const f = flightOf(col, x, y, vx, vy, 110, (fx, fy) => {
    m = Math.min(m, Math.hypot(Math.max(0, (fx - edge) * -dir) / TILE, Math.max(0, fy - top) / TILE));
  });
  if (f.rest && restsOnAny(col, ledges, f.x, f.y, 0, 0)) return 0;
  return m;
}

export type TossPlay = { score: number; landed: boolean; ticks: number; why: string };

export function playToss(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, ledges: readonly LedgeRef[], set: LandingSet, p: TossProgram, tape: PlayerInput[]): TossPlay {
  const { cargo, carrier } = pair;
  loadJoint(w, J, 0, flags);
  const cc = w.coreOf(carrier)!;
  const cg = w.coreOf(cargo)!;
  const idle = emptyInput();
  const midX = ledges.reduce((s, l) => s + ((l.x0 + l.x1 + 1) / 2) * TILE, 0) / ledges.length;
  const dir = midX < cg.pos.x ? -1 : 1;
  const boxEdge = dir < 0 ? (Math.max(...ledges.map((l) => l.x1)) + 16) * TILE : (Math.min(...ledges.map((l) => l.x0)) - 16) * TILE;
  const lowY = (Math.max(...ledges.map((l) => l.row)) + 3) * TILE;
  const startY = cg.pos.y;
  const grounded = (x: number, y: number): boolean => col.isSolid(x + HALF, y + FOOT) || col.isSolid(x - HALF, y + FOOT);
  let best = Infinity;
  let far = Infinity;
  let phase = 0;
  let inp: PlayerInput = idle;
  let pressT = -10;
  let slingT0 = -1;
  let slingEnd = -1;
  let jumpT = -1;
  let ropeT = -1;
  let ropeEnd = -1;
  let flungAt = -1;
  let kick = false;
  let aim: [number, number] | null = null;
  let slingDone = false;
  let why = "time";
  const near = (x: number, y: number, vx: number, vy: number): number => {
    let d = set.dist(x, y, vx, vy);
    if (d <= TOSS_MISS_NEAR) d = Math.min(d, 1 + missOf(col, ledges, dir, x, y, vx, vy));
    return d;
  };
  for (let t = 0; t < TOSS_TICKS; t++) {
    if (t % 2 === 0) {
      const x: PlayerInput = { ...idle, wantedWeapon: 1 };
      x.targetX = Math.round(cg.pos.x - cc.pos.x) + 0;
      x.targetY = Math.round(cg.pos.y - cc.pos.y) + 0;
      if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
      const g = grounded(cc.pos.x, cc.pos.y);

      const dx = (cg.pos.x - cc.pos.x) * dir;
      const dy = cc.pos.y - cg.pos.y;
      if (flungAt >= 0) {
        x.fire = kick && t < flungAt + 2 ? 1 : 0;
      } else if (phase === 0) {

        if (dx > 30 && t === 0) phase = 1;
        else {
          x.direction = -dir;
          x.jump = t < 2 ? 1 : 0;
          if (dx > 30 && g && t > 4) phase = 1;
          if (t > 160) return { score: 1e9, landed: false, ticks: tape.length, why: "over" };
        }
      }
      if (flungAt < 0 && phase === 1) {
        x.direction = -dir;
        if (dx >= p.xr * TILE) phase = 2;
        if (t > 300) return { score: 1e9, landed: false, ticks: tape.length, why: "run-up" };
      }
      if (flungAt < 0 && phase === 2) {
        x.direction = dir;
        if (!slingDone && p.sling <= 0) {
          slingDone = true;
          slingEnd = t;
        }
        if (!slingDone) {
          if (aim === null && g && dx < p.sAt * TILE) aim = slingAimOf(col, cc.pos.x, cc.pos.y, dir);
          if (aim !== null) {
            if (slingT0 < 0) slingT0 = t;
            x.hook = 1;

            x.targetX = aim[0] + 0;
            x.targetY = aim[1] + 0;
            if (dx < p.xrel * TILE || cc.vel.x * dir >= TOSS_SLING_V || (t > slingT0 + 6 && cc.hookState !== HOOK_FLYING && cc.hookState !== HOOK_GRABBED)) {
              slingDone = true;
              slingEnd = t;
              x.hook = 0;
            }
          } else if (dx < Math.min(p.xrel, p.sAt - 0.5) * TILE) {
            slingDone = true;
            slingEnd = t;
          }
        }
        if (slingDone) {
          if (g && jumpT < 0 && dx < p.jdx) {
            x.jump = 1;
            jumpT = t;
          }
          if (p.rMode > 0 && ropeT < 0 && dx < p.rDx && t >= slingEnd + 2) ropeT = t;
          const s = jumpT >= 0 ? t - jumpT : -1;
          if (s >= 0) {
            if (s === 2 * Math.round(p.ajT / 2)) x.jump = 1;
            if (p.d0 >= 0 && s >= p.d0 && s < p.d0 + p.dL) x.direction = 0;
            if (p.rMode <= 0 && ropeT < 0 && s >= p.rT && t >= slingEnd + 2 && (dy < -p.ropeY || s >= p.rT + 10)) ropeT = t;
          }
          const r1 = ropeT >= 0 && t < ropeT + p.rH;
          if (ropeT >= 0 && ropeEnd < 0 && !r1) ropeEnd = t;
          const r2At = ropeEnd + 2 * Math.round(p.r2 / 2) + 2;
          const r2 = p.r2 >= 0 && ropeEnd >= 0 && t >= r2At && t < r2At + p.r2H;
          if (r1 || r2) {
            x.hook = 1;
            if (cc.hookState === 0 || cc.hookState === -1) {

              const lead = Math.hypot(cg.pos.x - cc.pos.x, cg.pos.y - cc.pos.y) / TUNING.hookFireSpeed;
              x.targetX = Math.round(cg.pos.x + cg.vel.x * lead - cc.pos.x) + 0;
              x.targetY = Math.round(cg.pos.y + cg.vel.y * lead - cc.pos.y) + 0;
              if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
            }
          }
        }

        if (w.reloadOf(carrier) === 0 && w.freezeTicksOf(carrier) === 0 && t >= pressT + 4) {
          const start = hammerStart32(cc.pos, x.targetX, x.targetY);
          let k: [number, number] | null = null;

          for (const pre of [false, true]) {
            const v = pre ? { x: cg.vel.x * TUNING.airFriction, y: cg.vel.y + TUNING.gravity } : cg.vel;
            const kk = hammerHit32(start, cc.pos, cg.pos, v, 0, TUNING.hammerStrength);
            if (kk === null) continue;
            const fx = pre ? kk.x / TUNING.airFriction : kk.x;
            const fy = pre ? kk.y - TUNING.gravity : kk.y;
            const d = near(cg.pos.x, cg.pos.y, fx, fy);
            if (d < best) best = d;
            if (d <= TOSS_TRIG && set.lands(cg.pos.x, cg.pos.y, fx, fy)) {
              flungAt = t;
              kick = true;
              x.fire = 1;
              x.hook = 0;
              why = "kick";
              break;
            }
            if (k === null) k = [fx, fy];
          }
          if (flungAt < 0 && k !== null && p.pump > 0 && dx > 0 && slingDone) {
            const ang = (Math.atan2(-dy, dx) * 180) / Math.PI;
            if (ang >= p.aLo && ang <= p.aHi && k[0] * dir > cg.vel.x * dir) {
              x.fire = 1;
              pressT = t;
            }
          }
        }

        if (flungAt < 0 && set.dist(cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y) <= TOSS_TRIG && set.lands(cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y)) {
          flungAt = t;
          x.hook = 0;
          x.fire = 0;
          why = "let go";
        }
      }
      if (flungAt >= 0 && t >= flungAt + 4) x.direction = 0;
      inp = x;
    }
    tape.push(inp);
    w.setInput(carrier, inp);
    w.setInput(cargo, idle);
    w.step();
    if (!w.isAlive(0) || !w.isAlive(1)) return { score: 1e9, landed: false, ticks: tape.length, why: "died" };
    const d = near(cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y);
    if (d < best) best = d;

    const short = (cg.pos.x - boxEdge) * -dir;
    if (cg.pos.y < lowY && short < far) far = short;
    if (flungAt >= 0 && tape.length >= flungAt + 6) {

      for (let u = 0; u < TOSS_ROLL; u++) {
        if (tape.length % 2 === 0 && restsOnAny(col, ledges, cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y)) return { score: -1, landed: true, ticks: tape.length, why };
        tape.push(idle);
        w.setInput(carrier, idle);
        w.setInput(cargo, idle);
        w.step();
        if (!w.isAlive(0) || !w.isAlive(1)) break;
      }
      return { score: best, landed: false, ticks: tape.length, why: `${why}, no rest` };
    }

    if (jumpT >= 0 && cg.pos.y > startY + 15 * TILE) break;
  }
  return { score: best < Infinity ? best : 50 + 2 * Math.max(0, far / TILE), landed: false, ticks: tape.length, why };
}

export function tossCarry(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, ledges: readonly LedgeRef[], opts: Partial<TossOpts> = {}): TossResult {
  const o: TossOpts = { ...DEFAULT_TOSS, ...opts };
  const rng = cargoRng(o.seed);
  const t0 = o.clock();
  const set = new LandingSet(col, ledges);
  const counters: TossCounters = { simTicks: 0, programs: 0, iters: 0, restarts: 0, best: Infinity, bestAt: "" };
  const gauss = (): number => {
    let u = 0;
    while (u === 0) u = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
  };
  const n = TOSS_SPEC.length;
  let mu = new Array<number>(n).fill(0);
  let sd = new Array<number>(n).fill(0);
  let fresh = true;
  let runBest = Infinity;
  let stale = 0;
  const spent = (): boolean => counters.simTicks >= o.maxTicks || o.clock() - t0 > o.timeLimitMs;
  while (!spent()) {
    const rs: { s: number; p: TossProgram }[] = [];
    for (let i = 0; i < o.pop && !spent(); i++) {
      const p: TossProgram = {};
      TOSS_SPEC.forEach(([name, lo, hi], j) => {
        const v = fresh ? lo + (hi - lo) * rng() : mu[j] + sd[j] * gauss();
        p[name] = Math.max(lo, Math.min(hi, v));
      });
      const tape: PlayerInput[] = [];
      const r = playToss(col, w, J, flags, pair, ledges, set, p, tape);
      counters.simTicks += tape.length;
      counters.programs++;
      if (r.landed) {
        const end = new Float64Array(2 * w.flatStride);
        w.saveFlat(0, end, 0, w.flatStride);
        w.saveFlat(1, end, w.flatStride, w.flatStride);
        counters.best = -1;
        counters.bestAt = `${r.why}, program ${counters.programs}`;
        return { landed: { tape, ticks: tape.length, end, flags: jointFlagsOf(w), program: p }, counters };
      }
      if (r.score < counters.best) {
        counters.best = r.score;
        counters.bestAt = `program ${counters.programs}`;
      }
      rs.push({ s: r.score, p });
    }
    if (rs.length < 8) break;
    counters.iters++;
    rs.sort((a, b) => a.s - b.s);
    const el = rs.slice(0, Math.max(4, Math.floor(rs.length * TOSS_ELITE)));
    mu = TOSS_SPEC.map(([name]) => el.reduce((s, r) => s + r.p[name], 0) / el.length);
    sd = TOSS_SPEC.map(([name, lo, hi], j) => Math.max((hi - lo) * TOSS_FLOOR, Math.sqrt(el.reduce((s, r) => s + (r.p[name] - mu[j]) ** 2, 0) / el.length)));
    fresh = false;
    if (rs[0].s < runBest - 1e-9) {
      runBest = rs[0].s;
      stale = 0;
    } else if (++stale >= TOSS_PATIENCE) {

      fresh = true;
      runBest = Infinity;
      stale = 0;
      counters.restarts++;
    }
  }
  return { landed: null, counters };
}
