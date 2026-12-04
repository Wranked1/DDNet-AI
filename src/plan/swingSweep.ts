import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { FLAT_VEL_X, FLAT_VEL_Y } from "../core/world.ts";
import type { SimWorld } from "../core/world.ts";
import type { Collision } from "../core/collision.ts";
import { TUNING } from "../core/tuning.ts";
import { HOOK_GRABBED } from "../core/characterCore.ts";
import { cargoRng } from "./cargoPlan.ts";
import type { TargetField } from "./carryCem.ts";
import { jointFlagsOf, loadJoint } from "./duoReplay.ts";
import { glideOf, GLIDE_TICKS } from "./carryLand.ts";
import { aimAt, fieldSmooth, flightOk, playSwing, SWING_HOLD, SWING_NOTURN, SWING_SNAP, SWING_STEER } from "./carrySwing.ts";
import type { SwingCounters, SwingProgram, SwingResult } from "./carrySwing.ts";

export const SWEEP_FALL = 90;
export const SWEEP_FK_STEP = 4;
export const SWEEP_SWING = 120;
export const SWEEP_TURNS = 20;

export const SWEEP_TURN_FROM = -32;
export const SWEEP_TURN_GAP = 16;
export const SWEEP_STUCK = 1;
export const SWEEP_PACE = 0.05;
export const SWEEP_TRY = 2;

export const SWEEP_ROUND = 8;
export const SWEEP_ORDER = 4;

export const SWEEP_LETGO = [0, 0.75, 1.5, 2.5];

export const SWEEP_BUCKET = { pos: 6, vel: 1 };

export const SWEEP_AFTER: { aJ: number[]; hJ: number[]; tN: number[] } = { aJ: [50, 14, 20, 26], hJ: [10, 20], tN: [1, 2] };

export type SweepOpts = { maxTicks: number; seed: number; timeLimitMs: number; clock: () => number; partner: boolean; only?: (th: { fD: number; fE: number; fK: number; sT: number }) => boolean };
export const DEFAULT_SWEEP: SweepOpts = { maxTicks: 8_000_000, seed: 1, timeLimitMs: Infinity, clock: () => performance.now(), partner: false };
export type SweepCounters = SwingCounters & { throws: number; swings: number; exits: number; tried: number };

type Snap = { st: Float64Array; fl: number };
type Exit = { p: SwingProgram; score: number };

export function holdsOf(col: Collision, x: number, y: number, vel: { x: number; y: number }): number[] {
  const runs = new Map<string, number[]>();
  for (let d = -180; d < 180; d += SWING_SNAP) {
    const a = (d * Math.PI) / 180;
    const h = col.intersectLineHook({ x, y }, { x: x + Math.sin(a) * TUNING.hookLength * 2, y: y - Math.cos(a) * TUNING.hookLength * 2 });
    if (h.collision === 0 || col.isNoHook(h.outPos.x, h.outPos.y)) continue;
    const dist = Math.hypot(h.outPos.x - x, h.outPos.y - y);
    if (dist <= 40 || !flightOk(x, y, a, dist, vel)) continue;
    const k = `${Math.floor(h.outPos.x / 32)},${Math.floor(h.outPos.y / 32)}`;
    const r = runs.get(k);
    if (r === undefined) runs.set(k, [d]);
    else r.push(d);
  }
  return [...runs.values()].map((r) => r[Math.floor(r.length / 2)]);
}

export function sweepSwing(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, field: TargetField, done: (st: Float64Array, S: number) => boolean, opts: Partial<SweepOpts> = {}): SwingResult & { counters: SweepCounters } {
  const o: SweepOpts = { ...DEFAULT_SWEEP, ...opts };
  const { cargo, carrier } = pair;
  const S = w.flatStride;
  const rng = cargoRng(o.seed);
  const t0 = o.clock();
  const counters: SweepCounters = { simTicks: 0, programs: 0, iters: 0, restarts: 0, best: Infinity, throws: 0, swings: 0, exits: 0, tried: 0 };
  const spent = (): boolean => counters.simTicks >= o.maxTicks || o.clock() - t0 > o.timeLimitMs;
  const cc = w.coreOf(carrier)!;
  const idle = emptyInput();
  const save = (): Snap => {
    const st = new Float64Array(2 * S);
    w.saveFlat(0, st, 0, S);
    w.saveFlat(1, st, S, S);
    return { st, fl: jointFlagsOf(w) };
  };
  const load = (s: Snap): void => loadJoint(w, s.st, 0, s.fl);
  const lost = (): boolean => !w.isAlive(carrier) || w.isDeepFrozen(carrier);
  const step = (inp: PlayerInput): void => {
    w.setInput(carrier, inp);
    w.setInput(cargo, idle);
    w.step();
    counters.simTicks++;
  };

  const throws: { fD: number; fE: number; fK: number; sT: number; snap: Snap }[] = [];
  const seen = new Set<string>();
  const keys = [-1, 0, 1, SWING_HOLD];
  for (const fD of keys) {
    for (const fE of keys) {
      const fks: number[] = [];
      if (fD === fE) fks.push(0);
      else for (let k = 2; k < SWEEP_FALL; k += SWEEP_FK_STEP) fks.push(k);
      for (const fK of fks) {
        loadJoint(w, J, 0, flags);
        const column = cc.pos.x;
        let inp: PlayerInput = idle;
        for (let t = 0; t <= SWEEP_FALL; t++) {
          if (t % 2 === 0) {
            if ((fD === fE || t > fK) && !lost()) {
              const b = SWEEP_BUCKET;
              const key = `${Math.round(cc.pos.x / b.pos)},${Math.round(cc.pos.y / b.pos)},${Math.round(cc.vel.x / b.vel)},${Math.round(cc.vel.y / b.vel)},${w.freezeTicksOf(carrier) > 0 ? 1 : 0}`;
              if (!seen.has(key)) {
                seen.add(key);
                throws.push({ fD, fE, fK, sT: t, snap: save() });
              }
            }
            const fk = t >= fK ? fE : fD;
            const ahead = column - (cc.pos.x + 3 * cc.vel.x);
            inp = { ...idle, wantedWeapon: 1, direction: fk === SWING_HOLD ? (ahead > SWING_STEER ? 1 : ahead < -SWING_STEER ? -1 : 0) : fk };
          }
          if (t === SWEEP_FALL || lost()) break;
          step(inp);
        }
      }
    }
  }
  counters.throws = throws.length;
  for (let i = throws.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [throws[i], throws[j]] = [throws[j], throws[i]];
  }

  const sp = (th: { snap: Snap }): number => Math.floor(Math.hypot(th.snap.st[carrier * S + FLAT_VEL_X], th.snap.st[carrier * S + FLAT_VEL_Y]) / SWEEP_ORDER);
  throws.sort((a, b) => sp(b) - sp(a));

  const exits: Exit[] = [];
  const forecastOf = (eD: number): number => {
    const air = (cc.jumped & 2) === 0;
    const f = glideOf(col, cc.pos.x, cc.pos.y, cc.vel.x, cc.vel.y, eD, GLIDE_TICKS, air);
    const v = fieldSmooth(field, f.x, f.y);
    return (Number.isFinite(v) ? v : 999) + (f.stuck ? SWEEP_STUCK : 0) - SWEEP_PACE * cc.vel.x * eD;
  };

  const tryExits = (): SwingResult | null => {

    const take: Exit[] = [];
    for (let n = 0; n < SWEEP_TRY && exits.length > 0; n++) {
      let bi = 0;
      for (let i = 1; i < exits.length; i++) if (exits[i].score < exits[bi].score) bi = i;
      take.push(exits.splice(bi, 1)[0]);
    }
    for (const e of take) {
      counters.tried++;
      for (const aJ of SWEEP_AFTER.aJ) {
        for (const hJ of SWEEP_AFTER.hJ) {
          for (const tN of SWEEP_AFTER.tN) {
            for (const tD of [e.p.eD, -e.p.eD]) {
              if (spent()) return null;
              const p: SwingProgram = { ...e.p, aJ, hJ, tN, tD };
              const tape: PlayerInput[] = [];
              const s = playSwing(col, w, J, flags, pair, field, done, p, tape, true, o.partner);
              counters.simTicks += tape.length;
              counters.programs++;
              if (s < counters.best) {
                counters.best = s;
                counters.bestProgram = p;
              }
              if (s < 0) {
                const none = tape.map(() => emptyInput());
                return { found: { tapes: carrier === 0 ? [tape, none] : [none, tape], ticks: tape.length }, counters };
              }
            }
          }
        }
      }
    }
    return null;
  };

  for (const th of throws) {
    if (spent()) break;
    if (o.only !== undefined && !o.only(th)) continue;
    counters.iters++;
    for (const sD of [-1, 1]) {
      load(th.snap);
      const sT = th.sT;

      for (let t = 0; t < 2 && !lost(); t++) step({ ...idle, wantedWeapon: 1, direction: sD });
      if (lost()) continue;
      const base = save();
      let holds: number[];
      if (o.partner) {
        const gc = w.coreOf(cargo)!;
        holds = [(Math.atan2(gc.pos.x - cc.pos.x, cc.pos.y - gc.pos.y) * 180) / Math.PI];
      } else holds = holdsOf(col, cc.pos.x, cc.pos.y, cc.vel);
      for (const a of holds) {
        if (spent()) break;
        counters.swings++;
        load(base);
        const [tx, ty] = aimAt(a);
        const rope = (dir: number): PlayerInput => ({ ...idle, wantedWeapon: 1, direction: dir, hook: 1, targetX: tx, targetY: ty });

        const vxs: { t: number; vx: number; snap: Snap }[] = [];
        const turns: { t: number; d: number; at: number }[] = [];
        let rec = -Infinity;
        for (let t = sT + 2; t < sT + SWEEP_SWING && !lost(); t++) {
          if (t % 2 === 0) {
            vxs.push({ t, vx: cc.vel.x, snap: save() });
            const d = (cc.pos.x - cc.hookPos.x) * sD;
            if (cc.hookState === HOOK_GRABBED && d >= SWEEP_TURN_FROM && d > rec + SWEEP_TURN_GAP && turns.length < SWEEP_TURNS && d < SWING_NOTURN) {
              rec = d;
              turns.push({ t, d, at: vxs.length - 1 });
            }
          }
          step(rope(sD));
        }
        for (const eD of [-1, 1]) {

          const fastest = (list: { t: number; vx: number }[], from: number): number => {
            let bi = -1;
            for (let i = 0; i < list.length; i++) if (list[i].t >= from && (bi < 0 || list[i].vx * eD > list[bi].vx * eD)) bi = i;
            return bi;
          };

          const letGoes = (list: { t: number; vx: number; snap: Snap }[], from: number, over: number, sK: number): void => {
            const nb = fastest(list, from);
            if (nb < 0) return;
            const top = list[nb].vx * eD;
            const done = new Set<number>();
            for (const k of SWEEP_LETGO) {
              const sV = top - k;
              if (sV < 4 || sV <= over) continue;
              const i = list.findIndex((r) => r.t >= from && r.vx * eD >= sV);
              if (i < 0 || done.has(i)) continue;
              done.add(i);
              load(list[i].snap);
              exits.push({ p: progOf(th, sT, a, sD, sK, eD, sV), score: forecastOf(eD) });
              counters.exits++;
            }
          };
          letGoes(vxs, sT + 4, -Infinity, SWING_NOTURN + 1);
          for (const tu of turns) {

            if (spent() || eD === sD) break;

            let pre = -Infinity;
            for (let i = 0; i < tu.at; i++) if (vxs[i].t >= sT + 4) pre = Math.max(pre, vxs[i].vx * eD);
            load(vxs[tu.at].snap);
            const after: { t: number; vx: number; snap: Snap }[] = [];
            for (let t = tu.t; t < sT + SWEEP_SWING && !lost(); t++) {
              if (t % 2 === 0) after.push({ t, vx: cc.vel.x, snap: save() });
              step(rope(eD));
            }
            letGoes(after, sT + 4, pre, tu.d);
          }
        }
      }
    }
    if (counters.iters % SWEEP_ROUND !== 0) continue;
    const r = tryExits();
    if (r !== null) return { ...r, counters };
  }

  while (exits.length > 0 && !spent()) {
    const r = tryExits();
    if (r !== null) return { ...r, counters };
  }
  return { found: null, counters };
}

function progOf(th: { fD: number; fE: number; fK: number }, sT: number, sA: number, sD: number, sK: number, eD: number, sV: number): SwingProgram {
  return { cH1: 0, cA1: 0, cH2: 0, cA2: 0, cH3: 0, cA3: 0, cD: 0, hN: 0, hH: 0, sT, fD: th.fD, fE: th.fE, fK: th.fK, sA, sH: SWEEP_SWING, sD, sK, eD, sV, aJ: 50, hJ: 16, tD: eD, tN: 1 };
}
