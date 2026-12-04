import type { Collision } from "../core/collision.ts";
import { CL, EX_CFG_LEN, EX_END_FOUND, EX_END_UNSOUND, REC, WasmExplorer, wasmDuoSimOf, wasmFieldGrid, wasmMapForget } from "../core/wasmSim.ts";
import type { WasmDuoSim } from "../core/wasmSim.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { duoWorld, jointFlagsOf, loadJoint } from "./duoReplay.ts";
import { Rng } from "./exploreCommon.ts";
import { goalMet, soundJointEnd } from "./duoSearch.ts";
import type { PathGoal } from "./pathfind.ts";

export type ClimbSlot = { dir: number; jump: number; hook: number; aim: number; fire: number };
export type ClimbOpts = {
  seed: number;
  maxTicks: number;
  slots: number;
  angles: number;
  carry: boolean;
  patience: number;
  kicks: number;
  margin: number;
  bonus: number;
  log: boolean;
  clock: (() => number) | null;
  timeLimitMs: number;
  elite: number;
  focus: boolean;
  redraw: boolean;
  cache: boolean;
  verify: boolean;

  wasm: boolean;

  partner: number;
};
export const DEFAULT_CLIMB: ClimbOpts = { seed: 1, maxTicks: 40_000_000, slots: 96, angles: 32, carry: true, patience: 4000, kicks: 12, margin: 2, bonus: 5000, log: false, clock: null, timeLimitMs: Infinity, elite: 0, focus: false, redraw: false, cache: true, verify: false, wasm: false, partner: -1 };

export const SNAP_EVERY = 8;

export const CLIMB_PORTFOLIO: readonly Partial<ClimbOpts>[] = [{ redraw: true }, { focus: true, redraw: true }, { redraw: true }, { focus: true, redraw: true }];

export const portfolioSeed = (batch: number, tr: number): number => (batch + Math.imul(tr >> 1, 0x9e3779b9)) >>> 0;

export function portfolioTry(batch: number, tr: number): Partial<ClimbOpts> {
  return { ...CLIMB_PORTFOLIO[tr % CLIMB_PORTFOLIO.length], seed: portfolioSeed(batch, tr) };
}

export const STAGE2_RESTARTS = 3;

export const FRONTIER_SHARE = 0.6;
export const FRONTIER_SLACK = 10;

export const LAGGARD_WEIGHT = 0.25;

export const HELPER_TRAP_COST = 50;
export const ENTRY_WORTH = 3;

export const DEATH_PENALTY = 2500;
export const DEATH_TICK_WORTH = 2;

export const GROW_TAIL = 48;

export type ClimbTee = { minField: number; minAt: number; metAt: number; thawAt: number; entryAt: number; entrySpeed: number; inFreeze: boolean; x: number; y: number; frozen: boolean };

export type ClimbCounters = { simTicks: number; evals: number; restarts: number; stage: number; bestScore: number; best: [ClimbTee, ClimbTee] | null; checks: number; wasmRefused: number; wasmAnomaly: number };
export type ClimbFound = { tapes: [PlayerInput[], PlayerInput[]]; ticks: number; metAt: [number, number] };

type Plan = [ClimbSlot[], ClimbSlot[]];
type Play = { score: number; end: number; dead: boolean; tees: [ClimbTee, ClimbTee] };

type Snap = { st: Float64Array; flags: number; zone: [number, number]; fired: [number, number]; wasFrozen: [boolean, boolean]; tees: [ClimbTee, ClimbTee] };

class SnapCache {
  snaps: Snap[] = [];
  valid = 0;
  base = 0;
}
const newTee = (f: number): ClimbTee => ({ minField: f, minAt: 0, metAt: -1, thawAt: 0, entryAt: 0, entrySpeed: 0, inFreeze: false, x: 0, y: 0, frozen: false });
const copyTee = (a: ClimbTee, b: ClimbTee): void => {
  Object.assign(b, a);
};

function firstDiff(a: Plan, b: Plan): number {
  let at = a[0].length;
  for (let i = 0; i < 2; i++) {
    const x = a[i];
    const y = b[i];
    const n = Math.min(x.length, y.length, at);
    for (let j = 0; j < n; j++) {
      const u = x[j];
      const v = y[j];
      if (u.dir !== v.dir || u.jump !== v.jump || u.hook !== v.hook || u.aim !== v.aim || u.fire !== v.fire) {
        at = j;
        break;
      }
    }
  }
  return at;
}

export { Rng };

export function climbJoint(col: Collision, start: Float64Array, flags: number, goal: PathGoal, field: (x: number, y: number) => number, opts: Partial<ClimbOpts> = {}): { found: ClimbFound | null; counters: ClimbCounters } {
  const o: ClimbOpts = { ...DEFAULT_CLIMB, ...opts };
  const counters: ClimbCounters = { simTicks: 0, evals: 0, restarts: 0, stage: 1, bestScore: -Infinity, best: null, checks: 0, wasmRefused: 0, wasmAnomaly: 0 };
  if (o.maxTicks <= 0 || o.slots <= 0) return { found: null, counters };

  let sim: WasmDuoSim | null = null;
  let eng: WasmExplorer | null = null;

  let trapped = false;
  try {
    return climbRun();
  } finally {
    if (trapped) wasmMapForget(col);
    else {

      (eng as WasmExplorer | null)?.dispose();
      (sim as WasmDuoSim | null)?.dispose();
    }
  }
  function climbRun(): { found: ClimbFound | null; counters: ClimbCounters } {

  let nSlots = o.slots;
  let grown = false;
  const w = duoWorld(col);
  const soundW = duoWorld(col);
  const S = w.flatStride;
  const buf = new Float64Array(2 * S);
  const rng = new Rng(o.seed);
  const t0 = o.clock === null ? 0 : o.clock();
  const inp: [PlayerInput, PlayerInput] = [emptyInput(), emptyInput()];

  loadJoint(w, start, 0, flags);
  const f0: number[] = [];
  const prefer: number[] = [];
  for (let i = 0; i < 2; i++) {
    const c = w.coreOf(i)!;
    const f = field(c.pos.x, c.pos.y);
    f0.push(Number.isFinite(f) ? f : 2000);
    const l = field(c.pos.x - 32, c.pos.y);
    const r = field(c.pos.x + 32, c.pos.y);
    prefer.push(!Number.isFinite(l) && !Number.isFinite(r) ? 0 : !Number.isFinite(r) || l < r ? -1 : 1);
  }

  let wasmOff = false;

  if (o.wasm && !o.verify && o.partner < 0 && goal.cargoRest === undefined) {
    try {
      sim = wasmDuoSimOf(col);
    } catch {
      sim = null;
    }
    const grid = sim === null ? null : wasmFieldGrid(col, field);
    if (sim === null || grid === null) counters.wasmRefused = 1;
    else {
      const cfg = new Array<number>(EX_CFG_LEN).fill(0);
      cfg[0] = o.angles;
      cfg[16] = o.carry ? 1 : 0;
      cfg[31] = f0[0];
      cfg[32] = f0[1];
      const slotAims: number[] = [];
      for (let a = 0; a < o.angles; a++) slotAims.push(Math.round(Math.cos((a / o.angles) * 2 * Math.PI) * 256) + 0, Math.round(Math.sin((a / o.angles) * 2 * Math.PI) * 256) + 0);
      try {
        const e = new WasmExplorer(sim, cfg, [], grid, slotAims, [], []);
        eng = e;
        e.setGoal(goal);

        e.climbInit(start, flags, o.slots + GROW_TAIL + 1);
        e.end = (): number => {
          const r = e.rec();
          for (let j = 0; j < 2 * S; j++) buf[j] = r[REC.STATE + j];
          const rr = soundJointEnd(col, soundW, buf, r[REC.FLAGS], 0, false, o.partner);
          e.rec()[REC.END_TICKS] = rr.ticks;
          return rr.sound ? EX_END_FOUND : EX_END_UNSOUND;
        };
      } catch (err) {

        if (!(err instanceof WebAssembly.RuntimeError)) throw err;
        trapped = true;
        eng = null;
        counters.wasmRefused = 1;
      }
    }
  }

  const randSlot = (i: number): ClimbSlot => ({
    dir: rng.next() < 0.5 ? prefer[i] : rng.int(3) - 1,
    jump: rng.next() < 0.15 ? 1 : 0,
    hook: rng.next() < 0.5 ? 1 : 0,
    aim: rng.int(o.angles + 1),
    fire: rng.next() < 0.05 ? 1 : 0,
  });
  const randPlan = (): Plan => [Array.from({ length: nSlots }, () => randSlot(0)), Array.from({ length: nSlots }, () => randSlot(1))];
  const copy = (p: Plan): Plan => [p[0].map((s) => ({ ...s })), p[1].map((s) => ({ ...s }))];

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

  const newSnap = (): Snap => ({ st: new Float64Array(2 * S), flags: 0, zone: [0, 0], fired: [0, 0], wasFrozen: [false, false], tees: [newTee(0), newTee(0)] });

  const endX = [0, 0];
  const endY = [0, 0];
  const endVx = [0, 0];
  const endVy = [0, 0];
  const endFrozen = [false, false];
  const scored = (tees: [ClimbTee, ClimbTee], dead: boolean, end: number, t: number): Play => {
    let score = 0;
    let speeds = 0;
    for (let i = 0; i < 2; i++) {
      const tee = tees[i];
      tee.x = endX[i];
      tee.y = endY[i];
      tee.frozen = endFrozen[i];
      tee.inFreeze = tee.frozen && col.isAnyFreeze(endX[i], endY[i]);
      if (!dead && tee.metAt >= 0 && (!tee.frozen || !col.isAnyFreeze(endX[i], endY[i]))) score += o.bonus;
      speeds += Math.hypot(endVx[i], endVy[i]);
    }

    const prog = [f0[0] - tees[0].minField, f0[1] - tees[1].minField];
    if (counters.stage === 1) {
      const lead = prog[0] >= prog[1] ? 0 : 1;
      const lt = tees[lead];
      const ht = tees[1 - lead];
      score += prog[lead] + (o.focus && ht.inFreeze ? -HELPER_TRAP_COST : LAGGARD_WEIGHT * prog[1 - lead]);
      if (o.focus && lt.inFreeze && lt.metAt < 0) score += ENTRY_WORTH * lt.entrySpeed;
    } else score += prog[0] + prog[1];
    if (tees[0].metAt >= 0 && tees[1].metAt >= 0) score -= speeds;
    if (end >= 0) score += 10 * o.bonus;
    if (dead) score += DEATH_TICK_WORTH * t - DEATH_PENALTY;
    return { score, end, dead, tees };
  };

  const wasmPlay = (e: WasmExplorer, p: Plan, rec: SnapCache | null, from: SnapCache | null, first: number): Play | null => {
    const plan = e.climbPlan();
    if (nSlots * 2 * CL.SLOT_INTS > plan.length) throw new Error(`climb (wasm): a plan of ${nSlots} slots, room for ${plan.length / (2 * CL.SLOT_INTS)}`);
    let b = 0;
    for (let s = 0; s < nSlots; s++) {
      for (let i = 0; i < 2; i++) {
        const x = p[i][s];
        plan[b] = x.dir;
        plan[b + 1] = x.jump;
        plan[b + 2] = x.hook;
        plan[b + 3] = x.aim;
        plan[b + 4] = x.fire;
        b += CL.SLOT_INTS;
      }
    }
    let code: number;
    try {
      code = e.climbPlay(nSlots, first, rec === null ? -1 : rec === curCache ? 0 : 1, from === null ? -1 : 0);
    } catch (err) {

      if (!(err instanceof WebAssembly.RuntimeError)) throw err;
      trapped = true;
      code = -1;
    }
    if (code !== 0) {
      counters.wasmAnomaly++;
      wasmOff = true;
      return null;
    }
    const out = e.climbOut();
    counters.simTicks += out[CL.TICKS];
    const tees: [ClimbTee, ClimbTee] = [newTee(f0[0]), newTee(f0[1])];
    for (let i = 0; i < 2; i++) {
      const at = CL.TEES + i * CL.TEE;
      const tee = tees[i];
      tee.minField = out[at];
      tee.minAt = out[at + 1];
      tee.metAt = out[at + 2];
      tee.thawAt = out[at + 3];
      tee.entryAt = out[at + 4];
      tee.entrySpeed = out[at + 5];
      endX[i] = out[at + 6];
      endY[i] = out[at + 7];
      endVx[i] = out[at + 8];
      endVy[i] = out[at + 9];
      endFrozen[i] = out[at + 10] === 1;
    }
    return scored(tees, out[CL.DEAD] === 1, out[CL.END], out[CL.T]);
  };
  const play = (p: Plan, tapes: [PlayerInput[], PlayerInput[]] | null, rec: SnapCache | null = null, from: SnapCache | null = null, first = 0): Play => {

    if (eng !== null && tapes === null && !wasmOff) {
      const r = wasmPlay(eng, p, rec, from, first);
      if (r !== null) return r;
    }
    const tees: [ClimbTee, ClimbTee] = [newTee(f0[0]), newTee(f0[1])];
    const wasFrozen = [false, false];
    const jr = from !== null && tapes === null ? Math.min(from.valid, Math.floor(first / SNAP_EVERY)) : 0;
    let s0 = 0;
    if (jr > 0) {

      const sn = from!.snaps[jr - 1];
      s0 = jr * SNAP_EVERY;
      loadJoint(w, sn.st, 0, sn.flags);
      for (let i = 0; i < 2; i++) {
        fired[i] = sn.fired[i];
        w.clearInputEdges(i, fired[i], 1);
        w.setTuneZone(i, sn.zone[i]);
        wasFrozen[i] = sn.wasFrozen[i];
        copyTee(sn.tees[i], tees[i]);
      }
    } else {
      loadJoint(w, start, 0, flags);
      fired[0] = 0;
      fired[1] = 0;
      wasFrozen[0] = w.freezeTicksOf(0) > 0;
      wasFrozen[1] = w.freezeTicksOf(1) > 0;
    }
    if (rec !== null) {
      rec.valid = jr;
      rec.base = jr;
    }
    let end = -1;
    let t = 2 * s0;
    let dead = false;
    outer: for (let s = s0; s < nSlots; s++) {
      if (rec !== null && s > s0 && s % SNAP_EVERY === 0) {
        const j = s / SNAP_EVERY;
        while (rec.snaps.length < j) rec.snaps.push(newSnap());
        const sn = rec.snaps[j - 1];
        w.saveFlat(0, sn.st, 0, S);
        w.saveFlat(1, sn.st, S, S);
        sn.flags = jointFlagsOf(w);
        for (let i = 0; i < 2; i++) {
          sn.zone[i] = w.tuneZoneOf(i);
          sn.fired[i] = fired[i];
          sn.wasFrozen[i] = wasFrozen[i];
          copyTee(tees[i], sn.tees[i]);
        }
        rec.valid = j;
      }
      for (let i = 0; i < 2; i++) slotInput(i, p[i][s]);
      for (let k = 0; k < 2; k++) {
        w.setInput(0, inp[0]);
        w.setInput(1, inp[1]);
        if (tapes !== null) {
          tapes[0].push({ ...inp[0] });
          tapes[1].push({ ...inp[1] });
        }
        w.step();
        t++;
        counters.simTicks++;
        for (let i = 0; i < 2; i++) {
          if (!w.isAlive(i)) {
            dead = true;
            break outer;
          }
          const c = w.coreOf(i)!;
          const f = field(c.pos.x, c.pos.y);
          if (Number.isFinite(f) && f < tees[i].minField) {
            tees[i].minField = f;
            tees[i].minAt = t;
          }
          const fz = w.freezeTicksOf(i) > 0;
          if (wasFrozen[i] && !fz && tees[i].metAt < 0) tees[i].thawAt = t;
          if (!wasFrozen[i] && fz && tees[i].metAt < 0) {

            const gx = field(c.pos.x + 16, c.pos.y) - field(c.pos.x - 16, c.pos.y);
            const gy = field(c.pos.x, c.pos.y + 16) - field(c.pos.x, c.pos.y - 16);
            const g = Math.hypot(gx, gy);
            tees[i].entryAt = t;
            tees[i].entrySpeed = Number.isFinite(g) && g > 0 ? Math.max(0, -(c.vel.x * gx + c.vel.y * gy) / g) : Math.hypot(c.vel.x, c.vel.y);
          }
          wasFrozen[i] = fz;
          if (tees[i].metAt < 0 && goalMet(col, goal, w, i, o.carry)) tees[i].metAt = t;
        }

        if (tees[0].metAt >= 0 && tees[1].metAt >= 0 && t % 2 === 0 && fired[0] === 0 && fired[1] === 0) {
          w.saveFlat(0, buf, 0, S);
          w.saveFlat(1, buf, S, S);
          const r = soundJointEnd(col, soundW, buf, jointFlagsOf(w), 0, false, o.partner);
          counters.simTicks += r.ticks;
          if (r.sound) {
            end = t;
            break outer;
          }
        }
      }
    }
    for (let i = 0; i < 2; i++) {
      const c = w.coreOf(i)!;
      endX[i] = c.pos.x;
      endY[i] = c.pos.y;
      endVx[i] = c.vel.x;
      endVy[i] = c.vel.y;
      endFrozen[i] = w.freezeTicksOf(i) > 0;
    }
    return scored(tees, dead, end, t);
  };

  const curCache = new SnapCache();
  const candCache = new SnapCache();
  const playCur = (p: Plan): Play => play(p, null, o.cache ? curCache : null);
  const playCand = (q: Plan, cur: Plan): Play => {
    if (!o.cache) return play(q, null);
    const first = firstDiff(cur, q);
    const r = play(q, null, candCache, curCache, first);
    if (o.verify) verifyPlay(q, r);
    return r;
  };

  const adopt = (): void => {
    if (!o.cache) return;

    if (eng !== null && !wasmOff) {
      try {
        (eng as WasmExplorer).climbAdopt();
        return;
      } catch (err) {

        if (!(err instanceof WebAssembly.RuntimeError)) throw err;
        trapped = true;
        wasmOff = true;
        counters.wasmAnomaly++;
      }
    }
    for (let j = candCache.base + 1; j <= candCache.valid; j++) {
      while (curCache.snaps.length < j) curCache.snaps.push(newSnap());
      const keep = curCache.snaps[j - 1];
      curCache.snaps[j - 1] = candCache.snaps[j - 1];
      candCache.snaps[j - 1] = keep;
    }
    curCache.valid = candCache.valid;
  };

  const worldText = (): string => {
    const st = w.saveState();
    for (const t of st.tees.values()) {
      t.attackTick = 0;

      t.core.shotgunHitDisabled = false;
      t.core.grenadeHitDisabled = false;
      t.core.laserHitDisabled = false;
    }
    return JSON.stringify(st, (_k, v) => (v instanceof Map ? Array.from(v) : v));
  };

  const verifyPlay = (q: Plan, r: Play): void => {
    const before = worldText();
    const f0x = [fired[0], fired[1]];
    const ticks = counters.simTicks;
    const full = play(q, null);
    counters.simTicks = ticks;
    counters.checks++;
    const after = worldText();
    const same = r.score === full.score && r.end === full.end && r.dead === full.dead && JSON.stringify(r.tees) === JSON.stringify(full.tees) && f0x[0] === fired[0] && f0x[1] === fired[1] && before === after;
    if (!same) throw new Error(`climb cache: a play from a snapshot differs from the full play (score ${r.score} / ${full.score}, end ${r.end} / ${full.end}, dead ${r.dead} / ${full.dead}, tees ${JSON.stringify(r.tees)} / ${JSON.stringify(full.tees)}, world ${before === after ? "same" : "differs"}, eval ${counters.evals + 1})`);
  };

  const frozen = [0, 0];

  let frontier = nSlots;

  let curTees: [ClimbTee, ClimbTee] | null = null;
  const mutate = (p: Plan): Plan => {
    const q = copy(p);
    const n = 1 + rng.int(3);
    for (let m = 0; m < n; m++) {
      const i = rng.int(2);
      const lo = frozen[i];
      if (lo >= nSlots) continue;
      const hi = rng.next() < FRONTIER_SHARE ? Math.min(nSlots, Math.max(lo + 1, frontier + FRONTIER_SLACK)) : nSlots;
      const a = lo + rng.int(hi - lo);
      const len = 1 + rng.int(4);
      const kind = rng.int(o.focus ? 22 : 20);
      const t = q[i];
      if (kind < 12) {

        const field = rng.int(7);
        const v = randSlot(i);
        for (let j = a; j < Math.min(nSlots, a + len); j++) {
          const s = t[j];
          if (field === 0) s.dir = v.dir;
          else if (field === 1) s.jump = v.jump;
          else if (field === 2) s.hook = v.hook;
          else if (field === 3) s.aim = v.aim;
          else if (field === 4) s.fire = v.fire;
          else if (field === 5) {
            if (s.aim < o.angles) s.aim = (s.aim + rng.int(9) - 4 + o.angles) % o.angles;

            else if (o.redraw) Object.assign(s, v);
          }
          else Object.assign(s, v);
        }
      } else if (kind < 15) {

        const b = Math.min(nSlots, a + 2 + rng.int(12));
        if (rng.next() < 0.5) {
          t.splice(b - 1, 1);
          t.splice(a, 0, randSlot(i));
        } else {
          t.splice(a, 1);
          t.splice(b - 1, 0, randSlot(i));
        }
      } else if (kind < 18) {

        const from = rng.int(nSlots);
        for (let j = 0; j < len && a + j < nSlots && from + j < nSlots; j++) t[a + j] = { ...t[from + j] };
      } else if (kind < 20) {

        for (let j = a; j < nSlots; j++) t[j] = { dir: 0, jump: 0, hook: 0, aim: t[j].aim, fire: 0 };
      } else if (curTees !== null) {

        const lead = f0[0] - curTees[0].minField >= f0[1] - curTees[1].minField ? 0 : 1;
        const e = curTees[lead].entryAt;
        const h = 1 - lead;
        const sl = Math.floor(e / 2) - 1 - rng.int(8);
        if (e > 0 && sl >= frozen[h] + 1 && sl < nSlots) {
          q[h][sl].fire = 1;
          q[h][sl].aim = o.angles;
          q[h][sl - 1].fire = 0;
        }
      }
    }
    return q;
  };

  const overBudget = (): boolean => counters.simTicks >= o.maxTicks || (o.clock !== null && o.clock() - t0 > o.timeLimitMs);
  const say = (s: string): void => {
    if (o.log) console.error(s);
  };

  const finish = (p: Plan): { found: ClimbFound | null; counters: ClimbCounters } | null => {
    const tapes: [PlayerInput[], PlayerInput[]] = [[], []];
    const r = play(p, tapes);
    if (r.end < 0) return null;
    tapes[0].length = r.end;
    tapes[1].length = r.end;
    return { found: { tapes, ticks: r.end, metAt: [r.tees[0].metAt, r.tees[1].metAt] }, counters };
  };
  const note = (r: Play): void => {
    if (r.score > counters.bestScore) {
      counters.bestScore = r.score;
      counters.best = [{ ...r.tees[0] }, { ...r.tees[1] }];
    }
  };

  const elite: { plan: Plan; score: number; key: string }[] = [];
  const keepElite = (p: Plan, r: Play): void => {
    const key = r.tees.map((tee) => `${Math.floor(tee.x / 64)},${Math.floor(tee.y / 64)}`).join("|");
    const same = elite.findIndex((e) => e.key === key);
    if (same >= 0) {
      if (elite[same].score >= r.score) return;
      elite.splice(same, 1);
    }
    elite.push({ plan: copy(p), score: r.score, key });
    elite.sort((x, y) => y.score - x.score);
    if (elite.length > o.elite) elite.length = o.elite;
  };
  let stage2From: Plan | null = null;
  let stage2Restarts = 0;
  while (!overBudget()) {

    let cur: Plan;
    if (stage2From !== null && stage2Restarts < STAGE2_RESTARTS) cur = copy(stage2From);
    else {
      stage2From = null;
      stage2Restarts = 0;
      nSlots = o.slots;
      grown = false;
      frozen[0] = 0;
      frozen[1] = 0;
      counters.stage = 1;

      if (elite.length >= 2 && rng.next() < 0.5) {
        const a = rng.int(elite.length);
        const b = (a + 1 + rng.int(elite.length - 1)) % elite.length;
        const x = rng.int(2);
        cur = mutate([x === 0 ? elite[a].plan[0].map((q) => ({ ...q })) : elite[b].plan[0].map((q) => ({ ...q })), x === 0 ? elite[b].plan[1].map((q) => ({ ...q })) : elite[a].plan[1].map((q) => ({ ...q }))]);
      } else cur = randPlan();
    }
    counters.restarts++;
    let cs = playCur(cur);
    counters.evals++;
    if (cs.end >= 0) {
      const f = finish(cur);
      if (f !== null) return f;
      cs = play(cur, null);
    }
    frontier = Math.ceil(Math.max(cs.tees[0].minAt, cs.tees[1].minAt) / 2);
    curTees = cs.tees;
    note(cs);
    let best = cur;
    let bs = cs;
    let since = 0;
    let kicks = 0;
    while (!overBudget()) {
      const q = mutate(cur);
      let r = playCand(q, cur);
      counters.evals++;
      if (r.end >= 0) {
        say(`climb: END at tick ${r.end} (met ${r.tees[0].metAt}/${r.tees[1].metAt}) evals ${counters.evals} ticks ${counters.simTicks}`);
        const f = finish(q);
        if (f !== null) return f;
        r = play(q, null);
      }
      note(r);
      if (r.score >= cs.score) {
        adopt();
        cur = q;
        cs = r;
        frontier = Math.ceil(Math.max(cs.tees[0].minAt, cs.tees[1].minAt) / 2);
        curTees = cs.tees;
      }
      if (r.score > bs.score) {
        best = q;
        bs = r;
        since = 0;
        kicks = 0;
        say(`climb: stage ${counters.stage} best ${bs.score.toFixed(1)} A f${bs.tees[0].minField.toFixed(0)} met ${bs.tees[0].metAt} B f${bs.tees[1].minField.toFixed(0)} met ${bs.tees[1].metAt} evals ${counters.evals} ticks ${counters.simTicks}`);
      } else since++;

      if (counters.stage === 1) {
        const dead = cs.dead;
        const safe = cs.tees.map((tee) => !dead && tee.metAt >= 0 && (!tee.frozen || !col.isAnyFreeze(tee.x, tee.y)));
        if (safe[0] !== safe[1]) {
          const i = safe[0] ? 0 : 1;
          const cut = cs.tees[i].thawAt > 0 ? cs.tees[i].thawAt : cs.tees[i].metAt;
          frozen[i] = Math.min(nSlots, Math.ceil(cut / 2) + o.margin);
          frozen[1 - i] = 0;

          const need = Math.ceil(cs.tees[i].metAt / 2) + GROW_TAIL;
          if (!grown && need > nSlots) {
            for (const tape of cur) while (tape.length < need) tape.push(randSlot(tape === cur[0] ? 0 : 1));
            nSlots = need;
            grown = true;
          }
          counters.stage = 2;

          let r3 = playCur(cur);
          counters.evals++;
          if (r3.end >= 0) {
            const f = finish(cur);
            if (f !== null) return f;
            r3 = play(cur, null);
          }
          note(r3);
          cs = r3;
          frontier = Math.ceil(Math.max(cs.tees[0].minAt, cs.tees[1].minAt) / 2);
          curTees = cs.tees;
          stage2From = copy(cur);
          stage2Restarts = 0;
          best = cur;
          bs = cs;
          since = 0;
          kicks = 0;
          say(`climb: stage 2, tee ${i} met at ${cs.tees[i].metAt} (last thaw ${cs.tees[i].thawAt}), its first ${frozen[i]} slots frozen`);
        }
      }
      if (since > o.patience) {
        if (++kicks > o.kicks) {
          if (counters.stage === 2) stage2Restarts++;
          else if (o.elite > 0) keepElite(best, bs);
          break;
        }
        cur = mutate(mutate(mutate(best)));
        let r2 = playCur(cur);
        counters.evals++;
        if (r2.end >= 0) {
          const f = finish(cur);
          if (f !== null) return f;
          r2 = play(cur, null);
        }
        note(r2);
        cs = r2;
        frontier = Math.ceil(Math.max(cs.tees[0].minAt, cs.tees[1].minAt) / 2);
        curTees = cs.tees;
        since = 0;
      }
    }
  }
  return { found: null, counters };
  }
}
