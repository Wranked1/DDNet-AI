import type { Collision } from "../core/collision.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { FLAT_POS_X, FLAT_POS_Y } from "../core/world.ts";
import type { SimWorld } from "../core/world.ts";
import { HAMMER_PX, cargoRng } from "./cargoPlan.ts";
import { jointFlagsOf, loadJoint } from "./duoReplay.ts";
import type { AnchorMap } from "./carryCut.ts";

const TILE = 32;
const HALF = 14;
const FOOT = HALF + 5;
const REST_V = 0.05;
export const CEM_K_MIN = 3;
export const CEM_K_MAX = 10;
export const CEM_DUR_MIN = 8;
export const CEM_DUR_MAX = 60;
export const CEM_ROLL = 160;

export const FAR_WEIGHT = 20;

export const END_WEIGHT = 10;
export const MIN_WEIGHT = 4;
const CAT_FLOOR = 0.03;
const REACH_PX = 376;

export type CemPhase = { dur: number; dir: number; jump: number; hook: number; ang: number; hold: number; hammer: number };
export type CemProg = CemPhase[];

type Gauss = { mu: number; sd: number };
type PhaseDist = { dur: Gauss; hold: Gauss; ang: Gauss; dir: number[]; jump: number[]; hook: number[]; hammer: number[] };
export type CemDist = { k: number[]; ph: PhaseDist[] };

export type CemOpts = {
  pop: number;
  elite: number;
  alpha: number;
  patience: number;
  maxTicks: number;
  seed: number;

  refit: boolean;

  stages: number;
  timeLimitMs: number;
  clock: () => number;
};
export const DEFAULT_CEM: CemOpts = { pop: 96, elite: 0.15, alpha: 0.7, patience: 6, maxTicks: 10_000_000, seed: 1, refit: true, stages: 5, timeLimitMs: Infinity, clock: () => performance.now() };

export function cemPrior(): CemDist {
  const k = Array.from({ length: CEM_K_MAX - CEM_K_MIN + 1 }, () => 1 / (CEM_K_MAX - CEM_K_MIN + 1));
  const ph: PhaseDist[] = [];
  for (let i = 0; i < CEM_K_MAX; i++) ph.push({ dur: { mu: 34, sd: 14 }, hold: { mu: 0.55, sd: 0.3 }, ang: { mu: 0, sd: 1.3 }, dir: [1 / 3, 1 / 3, 1 / 3], jump: [0.6, 0.25, 0.15], hook: [0.15, 0.5, 0.35], hammer: [0.5, 0.3, 0.2] });
  return { k, ph };
}

function gauss(rng: () => number): number {
  const u = Math.max(1e-12, rng());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}
function cat(rng: () => number, p: readonly number[]): number {
  let r = rng();
  for (let i = 0; i < p.length; i++) {
    r -= p[i];
    if (r < 0) return i;
  }
  return p.length - 1;
}
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export function cemSample(rng: () => number, d: CemDist): CemProg {
  const K = CEM_K_MIN + cat(rng, d.k);
  const out: CemProg = [];
  for (let i = 0; i < K; i++) {
    const p = d.ph[i];
    const dur = Math.max(CEM_DUR_MIN, Math.min(CEM_DUR_MAX, 2 * Math.round((p.dur.mu + p.dur.sd * gauss(rng)) / 2)));
    out.push({ dur, dir: cat(rng, p.dir) - 1, jump: cat(rng, p.jump), hook: cat(rng, p.hook), ang: wrap(p.ang.mu + p.ang.sd * gauss(rng)), hold: Math.max(0.1, Math.min(1, p.hold.mu + p.hold.sd * gauss(rng))), hammer: cat(rng, p.hammer) });
  }
  return out;
}

export function cemFit(d: CemDist, elites: readonly CemProg[], alpha: number): CemDist {
  const mix = (o: number[], counts: number[], n: number): number[] => {
    const p = o.map((v, i) => (1 - alpha) * v + alpha * (counts[i] / n));
    const q = p.map((v) => Math.max(CAT_FLOOR, v));
    const s = q.reduce((a, b) => a + b, 0);
    return q.map((v) => v / s);
  };
  const kc = d.k.map(() => 0);
  for (const e of elites) kc[e.length - CEM_K_MIN]++;
  const k = mix(d.k, kc, elites.length);
  const ph = d.ph.map((p, i) => {
    const has = elites.filter((e) => e.length > i).map((e) => e[i]);
    if (has.length < 2) return p;
    const n = has.length;
    const g = (vals: number[], old: Gauss, floor: number): Gauss => {
      const mu = vals.reduce((a, b) => a + b, 0) / n;
      const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mu) ** 2, 0) / n);
      return { mu: (1 - alpha) * old.mu + alpha * mu, sd: Math.max(floor, (1 - alpha) * old.sd + alpha * sd) };
    };

    const angs = has.filter((x) => x.hook === 2).map((x) => x.ang);
    let ang = p.ang;
    if (angs.length >= 2) {
      const mu = Math.atan2(angs.reduce((a, b) => a + Math.sin(b), 0), angs.reduce((a, b) => a + Math.cos(b), 0));
      const sd = Math.sqrt(angs.reduce((a, b) => a + wrap(b - mu) ** 2, 0) / angs.length);
      ang = { mu: wrap(p.ang.mu + alpha * wrap(mu - p.ang.mu)), sd: Math.max(0.12, (1 - alpha) * p.ang.sd + alpha * sd) };
    }
    const counts = (f: (x: CemPhase) => number, m: number): number[] => {
      const c = new Array<number>(m).fill(0);
      for (const x of has) c[f(x)]++;
      return c;
    };
    return {
      dur: g(has.map((x) => x.dur), p.dur, 3),
      hold: g(has.map((x) => x.hold), p.hold, 0.05),
      ang,
      dir: mix(p.dir, counts((x) => x.dir + 1, 3), n),
      jump: mix(p.jump, counts((x) => x.jump, 3), n),
      hook: mix(p.hook, counts((x) => x.hook, 3), n),
      hammer: mix(p.hammer, counts((x) => x.hammer, 3), n),
    };
  });
  return { k, ph };
}

export const UNANCHORED_STEP = 4;

export type TargetField = { at(x: number, y: number): number };

export function targetField(col: Collision, targets: readonly { tx: number; ty: number }[], box: { x0: number; y0: number; x1: number; y1: number }, anchors?: AnchorMap, noFreeze = false, noDeep = false, stops = false): TargetField {
  const x0 = Math.max(0, box.x0);
  const y0 = Math.max(0, box.y0);
  const x1 = Math.min(col.width - 1, box.x1);
  const y1 = Math.min(col.height - 1, box.y1);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const d = new Float64Array(w * h).fill(Infinity);
  const open = (x: number, y: number): boolean => x >= x0 && x <= x1 && y >= y0 && y <= y1 && !col.isSolid(x * TILE + TILE / 2, y * TILE + TILE / 2) && !col.isDeath(x * TILE + TILE / 2, y * TILE + TILE / 2) && !(noFreeze && col.isAnyFreeze(x * TILE + TILE / 2, y * TILE + TILE / 2)) && !(noDeep && col.isDeepFreeze(x * TILE + TILE / 2, y * TILE + TILE / 2));

  const barred = (x: number, y: number, sx: number, sy: number): boolean => {
    if (!stops) return false;
    const b = col.stopperBitsAt(y * col.width + x);
    return b !== 0 && ((sx < 0 && (b & 1) !== 0) || (sx > 0 && (b & 2) !== 0) || (sy < 0 && (b & 4) !== 0) || (sy > 0 && (b & 8) !== 0));
  };

  const held = (x: number, y: number): boolean => anchors === undefined || anchors.anchored(x, y) || col.isSolid(x * TILE + TILE / 2, (y + 1) * TILE + TILE / 2);

  const buckets: number[][] = [[]];
  for (const t of targets) {
    if (!open(t.tx, t.ty)) continue;
    d[(t.ty - y0) * w + (t.tx - x0)] = 0;
    buckets[0].push(t.tx, t.ty);
  }
  for (let c = 0; c < buckets.length; c++) {
    const b = buckets[c];
    if (b === undefined) continue;
    for (let i = 0; i < b.length; i += 2) {
      const x = b[i];
      const y = b[i + 1];
      if (d[(y - y0) * w + (x - x0)] < c) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx === 0 && dy === 0) || !open(x + dx, y + dy)) continue;
          if (dx !== 0 && dy !== 0 && (!open(x + dx, y) || !open(x, y + dy))) continue;
          if (barred(x, y, -dx, -dy)) continue;

          const cost = dy > 0 && !held(x, y) ? UNANCHORED_STEP : 1;
          const k = (y + dy - y0) * w + (x + dx - x0);
          const nc = c + cost;
          if (d[k] <= nc) continue;
          d[k] = nc;
          while (buckets.length <= nc) buckets.push([]);
          buckets[nc].push(x + dx, y + dy);
        }
      }
    }
    buckets[c] = [];
  }
  return {
    at(x: number, y: number): number {
      const tx = Math.floor(x / TILE);
      const ty = Math.floor(y / TILE);
      if (tx < x0 || tx > x1 || ty < y0 || ty > y1) return Infinity;
      return d[(ty - y0) * w + (tx - x0)];
    },
  };
}

export type CemPlay = { tape: PlayerInput[]; ticks: number; done: boolean; score: number; dead: boolean; cargo: [number, number]; end: Float64Array; flags: number; fe: number; restOk: boolean; met: [number, number] };

export const CEM_GRACE = 30;

export function playCem(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, prog: CemProg, goal: (st: Float64Array, S: number, i: number) => boolean, done: (st: Float64Array, S: number, met: [number, number]) => boolean, field: TargetField, maxRoll = CEM_ROLL, met0: readonly [number, number] = [-1, -1], cut = Infinity, endAtProgram = false): CemPlay {
  const S = w.flatStride;
  loadJoint(w, J, 0, flags);
  const { cargo, carrier } = pair;
  const cc = w.coreOf(carrier)!;
  const cg = w.coreOf(cargo)!;
  const idle = emptyInput();
  const st = new Float64Array(2 * S);
  const met: [number, number] = [met0[0] >= 0 ? 0 : -1, met0[1] >= 0 ? 0 : -1];
  const resting = (c: { pos: { x: number; y: number }; vel: { x: number; y: number } }): boolean => Math.abs(c.vel.x) < REST_V && Math.abs(c.vel.y) < REST_V && (col.isSolid(c.pos.x + HALF, c.pos.y + FOOT) || col.isSolid(c.pos.x - HALF, c.pos.y + FOOT));
  let cargoSince = -1;
  const tape: PlayerInput[] = [];
  let fMin = Infinity;
  let inp: PlayerInput = idle;
  const total = prog.reduce((a, p) => a + p.dur, 0);

  let phase = 0;
  let phaseAt = 0;
  let swungAt = -1;
  let letGo = false;
  let fProg = Infinity;
  const finish = (t: number, ok: boolean, dead: boolean): CemPlay => {
    const f = endAtProgram && t > total && Number.isFinite(fProg) ? fProg : field.at(cg.pos.x, cg.pos.y);
    const fe = Number.isFinite(f) ? f : 99;
    const fm = Number.isFinite(fMin) ? fMin : 99;
    const rest = resting(cg);
    const dist = Math.hypot(cc.pos.x - cg.pos.x, cc.pos.y - cg.pos.y);
    const far = Math.max(0, dist - REACH_PX) / TILE;
    const score = dead ? 1e6 : ok ? -1e6 + t : fe * END_WEIGHT + fm * MIN_WEIGHT + (rest ? 0 : 30) + far * FAR_WEIGHT + t * 0.01;
    const end = new Float64Array(2 * S);
    w.saveFlat(0, end, 0, S);
    w.saveFlat(1, end, S, S);
    const restOk = !dead && rest && w.freezeTicksOf(carrier) === 0 && dist <= REACH_PX && t % 2 === 0 && (t === 0 || tape[t - 1].fire === 0);
    return { tape, ticks: t, done: ok, score, dead, cargo: [cg.pos.x, cg.pos.y], end, flags: jointFlagsOf(w), fe, restOk, met: [met[0], met[1]] };
  };
  for (let t = 0; t < Math.min(total + maxRoll, cut); t++) {
    if (t % 2 === 0) {

      if (t > 0 && tape[t - 1].fire === 0) {
        w.saveFlat(0, st, 0, S);
        w.saveFlat(1, st, S, S);
        if (done(st, S, met)) return finish(t, true, false);

        if (t >= total && cargoSince >= 0 && (resting(cc) || t - cargoSince >= CEM_GRACE)) return finish(t, false, false);
      }
      while (phase < prog.length && t >= phaseAt + prog[phase].dur) {
        phaseAt += prog[phase].dur;
        phase++;
        swungAt = -1;
        letGo = false;
      }
      const x: PlayerInput = { ...idle, wantedWeapon: 1 };
      const toCargo = (): void => {
        x.targetX = Math.round(cg.pos.x - cc.pos.x) + 0;
        x.targetY = Math.round(cg.pos.y - cc.pos.y) + 0;
        if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
      };
      toCargo();
      if (phase < prog.length) {
        const p = prog[phase];
        const tau = t - phaseAt;
        x.direction = p.dir;
        const mid = 2 * Math.floor(p.dur / 4);
        x.jump = (p.jump === 1 && tau < 2) || (p.jump === 2 && tau >= mid && tau < mid + 2) ? 1 : 0;

        let hold = Math.max(2, 2 * Math.round((p.hold * p.dur) / 2));
        const next = prog[phase + 1];
        if (next !== undefined && next.hook !== 0 && hold > p.dur - 2) hold = p.dur - 2;
        if (p.hook !== 0 && tau < hold && !letGo) {
          x.hook = 1;
          if (p.hook === 2) {
            x.targetX = Math.round(Math.sin(p.ang) * 256) + 0;
            x.targetY = Math.round(-Math.cos(p.ang) * 256) + 0;
            if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
          }
        }

        if (p.hammer !== 0 && swungAt < 0 && tau <= p.dur - 4 && w.reloadOf(carrier) === 0 && w.freezeTicksOf(carrier) === 0 && Math.hypot(cg.pos.x - cc.pos.x, cg.pos.y - cc.pos.y) < HAMMER_PX) {
          swungAt = t;
          if (p.hammer === 2) letGo = true;
        }
        if (swungAt >= 0 && t < swungAt + 2) {
          toCargo();
          x.fire = 1;
          if (letGo) x.hook = 0;
        }
      }
      inp = x;
    }
    tape.push(inp);
    w.setInput(carrier, inp);
    w.setInput(cargo, idle);
    w.step();
    if (!w.isAlive(0) || !w.isAlive(1)) return finish(t + 1, false, true);
    w.saveFlat(0, st, 0, S);
    w.saveFlat(1, st, S, S);
    for (let i = 0; i < 2; i++) if (met[i] < 0 && goal(st, S, i)) met[i] = t + 1;
    if (t % 2 === 1) fMin = Math.min(fMin, field.at(cg.pos.x, cg.pos.y));
    if (t === total - 1) fProg = field.at(cg.pos.x, cg.pos.y);
    if (resting(cg)) {
      if (cargoSince < 0) cargoSince = t + 1;
    } else cargoSince = -1;
  }
  const T = tape.length;
  if (T % 2 === 0 && tape[T - 1].fire === 0) {
    w.saveFlat(0, st, 0, S);
    w.saveFlat(1, st, S, S);
    if (done(st, S, met)) return finish(T, true, false);
  }
  return finish(T, false, false);
}

export type CemFound = { prog: CemProg; tapes: [PlayerInput[], PlayerInput[]]; ticks: number };

export const CEM_RESTS = 24;
export type CemResult = { found: CemFound | null; bestRest: CemPlay | null; rests: CemPlay[]; counters: { plays: number; simTicks: number; rounds: number; restarts: number; best: number; bestCargo: [number, number] | null; died: number; stages: number } };

export function cemCarry(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, goal: (st: Float64Array, S: number, i: number) => boolean, done: (st: Float64Array, S: number, met: [number, number]) => boolean, field: TargetField, opts: Partial<CemOpts> = {}, met0: readonly [number, number] = [-1, -1]): CemResult {
  const o: CemOpts = { ...DEFAULT_CEM, ...opts };
  const rng = cargoRng(o.seed);
  const counters = { plays: 0, simTicks: 0, rounds: 0, restarts: 0, best: Infinity, bestCargo: null as [number, number] | null, died: 0, stages: 1 };
  let bestRest: CemPlay | null = null;
  const rests = new Map<string, CemPlay>();
  const restList = (): CemPlay[] => [...rests.values()].sort((a, b) => a.fe - b.fe || a.ticks - b.ticks).slice(0, CEM_RESTS);
  const t0 = o.clock();
  let d = cemPrior();
  let runBest = Infinity;

  let runBestProg: CemProg | null = null;
  let stale = 0;
  for (;;) {
    const scored: { p: CemProg; s: number }[] = [];
    for (let n = 0; n < o.pop; n++) {
      if (counters.simTicks >= o.maxTicks || o.clock() - t0 > o.timeLimitMs) return { found: null, bestRest, rests: restList(), counters };
      const p = cemSample(rng, d);
      const r = playCem(col, w, J, flags, pair, p, goal, done, field, CEM_ROLL, met0);
      counters.plays++;
      counters.simTicks += r.ticks;
      if (r.dead) counters.died++;
      if (r.done) {
        const idle = Array.from({ length: r.ticks }, () => emptyInput());
        return { found: { prog: p, tapes: pair.carrier === 0 ? [r.tape, idle] : [idle, r.tape], ticks: r.ticks }, bestRest, rests: restList(), counters: { ...counters, best: r.score, bestCargo: r.cargo } };
      }
      if (r.restOk) {
        if (bestRest === null || r.fe < bestRest.fe || (r.fe === bestRest.fe && r.ticks < bestRest.ticks)) bestRest = r;
        const S = w.flatStride;
        const key = restKeyOf(r.end, S, pair);
        const had = rests.get(key);
        if (had === undefined || r.ticks < had.ticks) rests.set(key, r);

        if (rests.size > 8 * CEM_RESTS) {
          const keep = restList();
          rests.clear();
          for (const x of keep) rests.set(restKeyOf(x.end, S, pair), x);
        }
      }
      if (r.score < counters.best) {
        counters.best = r.score;
        counters.bestCargo = r.cargo;
      }
      scored.push({ p, s: r.score });
    }
    counters.rounds++;
    scored.sort((a, b) => a.s - b.s);
    const best = scored[0].s;
    if (best < runBest - 1e-9) {
      runBest = best;
      runBestProg = scored[0].p;
      stale = 0;
    } else stale++;
    if (stale >= o.patience) {
      d = cemPrior();
      runBest = Infinity;
      runBestProg = null;
      stale = 0;
      counters.restarts++;
      continue;
    }
    const elites = scored.slice(0, Math.max(2, Math.round(o.elite * o.pop))).map((x) => x.p);
    if (runBestProg !== null && !elites.includes(runBestProg)) elites[elites.length - 1] = runBestProg;
    if (o.refit) d = cemFit(d, elites, o.alpha);
  }
}

function restKeyOf(J: Float64Array, S: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }): string {
  const a = pair.cargo * S;
  const b = pair.carrier * S;
  return `${Math.floor(J[a + FLAT_POS_X] / TILE)},${Math.floor(J[a + FLAT_POS_Y] / TILE)}:${Math.floor(J[b + FLAT_POS_X] / 64)},${Math.floor(J[b + FLAT_POS_Y] / 64)}`;
}

export const CHAIN_SLACK = 1;
export const CHAIN_BRANCH = 4;
export function cemChain(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, goal: (st: Float64Array, S: number, i: number) => boolean, done: (st: Float64Array, S: number, met: [number, number]) => boolean, field: TargetField, opts: Partial<CemOpts> = {}): CemResult {
  const o: CemOpts = { ...DEFAULT_CEM, ...opts };
  const stages = Math.max(1, o.stages);
  const S = w.flatStride;
  const t0 = o.clock();
  type Node = { J: Float64Array; flags: number; tape: PlayerInput[]; fe: number; met: [number, number] };
  const open: Node[] = [{ J, flags, tape: [], fe: field.at(J[pair.cargo * S + FLAT_POS_X], J[pair.cargo * S + FLAT_POS_Y]), met: [-1, -1] }];
  const seen = new Set<string>([restKeyOf(J, S, pair)]);
  const total = { plays: 0, simTicks: 0, rounds: 0, restarts: 0, best: Infinity, bestCargo: null as [number, number] | null, died: 0, stages: 0 };
  let bestRest: CemPlay | null = null;
  for (let k = 0; k < stages && open.length > 0; k++) {
    if (total.simTicks >= o.maxTicks || o.clock() - t0 > o.timeLimitMs) break;
    open.sort((a, b) => a.fe - b.fe || a.tape.length - b.tape.length);
    const node = open.shift()!;
    const r = cemCarry(col, w, node.J, node.flags, pair, goal, done, field, { ...o, seed: (o.seed + k * 7919) >>> 0, maxTicks: Math.ceil((o.maxTicks - total.simTicks) / (stages - k)), timeLimitMs: o.timeLimitMs - (o.clock() - t0) }, node.met);
    total.stages++;
    total.plays += r.counters.plays;
    total.simTicks += r.counters.simTicks;
    total.rounds += r.counters.rounds;
    total.restarts += r.counters.restarts;
    total.died += r.counters.died;
    if (r.counters.best < total.best) {
      total.best = r.counters.best;
      total.bestCargo = r.counters.bestCargo;
    }
    if (r.bestRest !== null && (bestRest === null || r.bestRest.fe < bestRest.fe)) bestRest = r.bestRest;
    if (r.found !== null) {
      const carrierTape = node.tape.concat(r.found.tapes[pair.carrier]);
      const idle = Array.from({ length: carrierTape.length }, () => emptyInput());
      return { found: { prog: r.found.prog, tapes: pair.carrier === 0 ? [carrierTape, idle] : [idle, carrierTape], ticks: carrierTape.length }, bestRest, rests: r.rests, counters: total };
    }
    let added = 0;
    for (const p of r.rests) {
      if (added >= CHAIN_BRANCH) break;
      if (!(p.fe <= node.fe + CHAIN_SLACK)) continue;
      const key = restKeyOf(p.end, S, pair);
      if (seen.has(key)) continue;
      seen.add(key);
      open.push({ J: p.end, flags: p.flags, tape: node.tape.concat(p.tape), fe: p.fe, met: p.met });
      added++;
    }
  }
  return { found: null, bestRest, rests: [], counters: total };
}

export const MPC_HORIZON = 3;
export const MPC_POP = 48;
export const MPC_ROUNDS = 4;
export const MPC_ROLL = 24;
export const MPC_STEPS = 24;
export const MPC_WIDEN = 1.5;
export function mpcCarry(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, goal: (st: Float64Array, S: number, i: number) => boolean, done: (st: Float64Array, S: number, met: [number, number]) => boolean, field: TargetField, opts: Partial<CemOpts> = {}): CemResult {
  const o: CemOpts = { ...DEFAULT_CEM, ...opts };
  const counters = { plays: 0, simTicks: 0, rounds: 0, restarts: 0, best: Infinity, bestCargo: null as [number, number] | null, died: 0, stages: 0 };
  const t0 = o.clock();
  const out = (tape: PlayerInput[], prog: CemProg): CemResult => {
    const idle = Array.from({ length: tape.length }, () => emptyInput());
    return { found: { prog, tapes: pair.carrier === 0 ? [tape, idle] : [idle, tape], ticks: tape.length }, bestRest: null, rests: [], counters };
  };
  for (let run = 0; ; run++) {
    const rng = cargoRng((o.seed + run * 104729) >>> 0);
    let cur = J;
    let curFlags = flags;
    let met: [number, number] = [-1, -1];
    let tape: PlayerInput[] = [];
    if (run > 0) counters.restarts++;

    const pin = (x: CemDist): CemDist => ({ ...x, k: x.k.map((_, i) => (i === MPC_HORIZON - CEM_K_MIN ? 1 : 0)) });
    let warm: CemDist | null = null;
    for (let step = 0; step < MPC_STEPS; step++) {
      let d = pin(warm ?? cemPrior());
      let best: { p: CemProg; s: number } | null = null;
      for (let r = 0; r < MPC_ROUNDS; r++) {
        const scored: { p: CemProg; s: number }[] = [];
        for (let n = 0; n < MPC_POP; n++) {
          if (counters.simTicks >= o.maxTicks || o.clock() - t0 > o.timeLimitMs) return { found: null, bestRest: null, rests: [], counters };
          const p = cemSample(rng, d);
          const pl = playCem(col, w, cur, curFlags, pair, p, goal, done, field, MPC_ROLL, met, Infinity, true);
          counters.plays++;
          counters.simTicks += pl.ticks;
          if (pl.dead) counters.died++;
          if (pl.done) return out(tape.concat(pl.tape), p);
          if (pl.score < counters.best) {
            counters.best = pl.score;
            counters.bestCargo = pl.cargo;
          }
          scored.push({ p, s: pl.score });
        }
        counters.rounds++;
        scored.sort((a, b) => a.s - b.s);
        if (best === null || scored[0].s < best.s) best = scored[0];
        d = pin(cemFit(d, scored.slice(0, Math.max(2, Math.round(o.elite * MPC_POP))).map((x) => x.p), o.alpha));
      }
      if (best === null || best.s >= 1e6) break;
      const prior = cemPrior();
      const widen = (g: Gauss, p0: Gauss): Gauss => ({ mu: g.mu, sd: Math.min(p0.sd, g.sd * MPC_WIDEN) });
      const moved = [...d.ph.slice(1, MPC_HORIZON), prior.ph[0], ...prior.ph.slice(MPC_HORIZON)].map((ph, i) => (i >= MPC_HORIZON - 1 ? ph : { ...ph, dur: widen(ph.dur, prior.ph[0].dur), hold: widen(ph.hold, prior.ph[0].hold), ang: widen(ph.ang, prior.ph[0].ang) }));
      warm = { k: d.k, ph: moved };

      const first = playCem(col, w, cur, curFlags, pair, best.p, goal, done, field, 0, met, best.p[0].dur);
      counters.simTicks += first.ticks;
      counters.stages++;
      if (first.dead) break;
      tape = tape.concat(first.tape);
      if (first.done) return out(tape, best.p);
      cur = first.end;
      curFlags = first.flags;
      met = first.met;
    }
  }
}
