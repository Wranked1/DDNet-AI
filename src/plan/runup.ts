import type { Collision } from "../core/collision.ts";
import { HOOK_FLYING, HOOK_GRABBED, HOOK_IDLE } from "../core/characterCore.ts";
import type { CharacterCore } from "../core/characterCore.ts";
import { PHYSICAL_SIZE } from "../core/tuning.ts";
import { WEAPON_GRENADE, emptyInput } from "../core/types.ts";
import { FLAT_FREEZE_LEFT, FLAT_HOOK_STATE, FLAT_JUMPED, FLAT_POS_X, FLAT_POS_Y, FLAT_RELOAD, FLAT_VEL_X, FLAT_VEL_Y, FLAT_WEAPON, FLAT_WEAPON_GOT } from "../core/world.ts";
import type { ShotsState, SimWorld } from "../core/world.ts";
import { soloWorld } from "./goresMap.ts";
import { ARM_FLAG, FIRE_FLAG, FIRE_MAX_TICKS, MACRO_TICKS, MACRO_WAIT, THROW_DIRS, decodeMacro, encodeFire, encodeMacro, fireHeldAt, goalReached, grounded, macroInput, replayProgram, shotLiveMask, teleportMove } from "./pathfind.ts";
import type { PathGoal } from "./pathfind.ts";
import { SOUND_TICKS, soundState } from "./soloExplore.ts";

export const RUNUP_BEAM = 200;
export const RUNUP_HORIZON = 400;
export const RUNUP_HITS = 4;

const RUN_SIDE_SPEED = 2;

const YIELD_TICKS = 50_000;

export const LOB_MIN_TICKS = 6;
export const LOB_MAX_TICKS = 110;

const LOB_NEAR_PX = 140;
const LOB_NEAR_SLACK_PX = 6;
const LATE_LOBS_PER_TICK = 256;
const LATE_LOBS_PER_NODE = 4;

const FROZEN_FLIGHT_TICKS = 60;

export const LOB_LEAD_TICKS = 12;

const LOB_PROBE_AIMS = [48, 16, 0, 32];

export type RunupSeed = { st: Float64Array; t: number; tag: number; at: number; zone?: number };

export type RunupGuide = { fieldAt(px: number, py: number): number; macrosAt(st: Float64Array, off: number, out: number[]): number[] };
export type RunupOpts = {

  budget: number;
  beam: number;
  horizon: number;
  max: number;

  freezeOk: number;

  longShot: boolean;
  lobBeam: number;
  lobLead: number;
};

export type RunupHit = { tag: number; at: number; t: number; codes: number[]; edgeTicks: number[] };
export type RunupResult = { hits: RunupHit[]; played: number; note: string };

type LateLob = { aim: number; at: number; x: number; y: number };
type Node = { st: Float64Array; t: number; zone: number; seed: number; parent: Node | null; code: number; ticks: number; frozenRun: number; hit: boolean; shots: ShotsState | null; lobs: LateLob[] | null };

export function* runupGen(col: Collision, goal: PathGoal, guide: RunupGuide, seeds: readonly RunupSeed[], opts: Partial<RunupOpts> & Pick<RunupOpts, "budget" | "freezeOk">): Generator<number, RunupResult, void> {
  const o: RunupOpts = { beam: RUNUP_BEAM, horizon: RUNUP_HORIZON, max: RUNUP_HITS, longShot: false, lobBeam: opts.beam ?? RUNUP_BEAM, lobLead: LOB_LEAD_TICKS, ...opts };
  const long = o.longShot;
  const sim = soloWorld(col);
  const roll = soloWorld(col);
  const lobSim = long ? soloWorld(col) : sim;
  const S = sim.flatStride;
  const inp = emptyInput();
  const offer: number[] = [];
  const hits: RunupHit[] = [];
  const rolled = { ticks: 0 };
  let played = 0;
  let yielded = 0;
  let kept = 0;
  let bestF = Infinity;
  let bestAt = "";
  const buckets = new Map<number, Node[]>();
  const put = (n: Node): void => {
    const b = buckets.get(n.t);
    if (b === undefined) buckets.set(n.t, [n]);
    else b.push(n);
  };
  let first = Infinity;
  let last = -Infinity;
  seeds.forEach((s, i) => {
    put({ st: s.st, t: s.t, zone: s.zone ?? -1, seed: i, parent: null, code: MACRO_WAIT, ticks: 0, frozenRun: s.st[FLAT_FREEZE_LEFT] > 0 ? 1 : 0, hit: false, shots: null, lobs: null });
    first = Math.min(first, s.t);
    last = Math.max(last, s.t);
  });
  const fieldOf = (st: Float64Array): number => guide.fieldAt(st[FLAT_POS_X], st[FLAT_POS_Y]);

  const gravity = col.tuningOfZone(0).gravity;
  const frozenFieldOf = (st: Float64Array): number => {
    let best = fieldOf(st);
    let x = st[FLAT_POS_X];
    let y = st[FLAT_POS_Y];
    let vy = st[FLAT_VEL_Y];
    const vx = st[FLAT_VEL_X];
    const ticks = Math.min(FROZEN_FLIGHT_TICKS, st[FLAT_FREEZE_LEFT]);
    for (let k = 1; k <= ticks && vy < 0; k++) {
      vy += gravity;
      x += vx;
      y += vy;
      if (k % 2 === 0) best = Math.min(best, guide.fieldAt(x, y));
    }
    return best;
  };
  const keyOf = (st: Float64Array): string =>
    `${Math.round(st[FLAT_POS_X] / 8)},${Math.round(st[FLAT_POS_Y] / 8)},${Math.round(st[FLAT_VEL_X] / 2)},${Math.round(st[FLAT_VEL_Y] / 2)},${st[FLAT_JUMPED]},${st[FLAT_HOOK_STATE]},${st[FLAT_RELOAD] > 0 ? 1 : 0},${st[FLAT_FREEZE_LEFT] > 0 ? 1 : 0},${st[FLAT_WEAPON]},${st[FLAT_WEAPON_GOT]}`;

  const shotsKey = (sh: ShotsState): string =>
    sh.projectiles.map((p) => `|p${p.type},${p.startTick},${Math.round(p.posX / 8)},${Math.round(p.posY / 8)},${Math.round(p.dirX * 32)},${Math.round(p.dirY * 32)}`).join("") +
    sh.lasers.map((l) => `|l${l.evalTick},${Math.round(l.posX / 8)},${Math.round(l.posY / 8)},${Math.round(l.energy)},${l.bounces}`).join("");
  let lobsOffered = 0;
  let lobKept = 0;

  const programOf = (n: Node, lastTicks: number): { codes: number[]; edgeTicks: number[] } => {
    const chain: Node[] = [];
    for (let m: Node | null = n; m !== null && m.parent !== null; m = m.parent) chain.push(m);
    chain.reverse();
    const codes: number[] = [];
    const edgeTicks: number[] = [];
    chain.forEach((m, i) => {
      const tk = i === chain.length - 1 ? lastTicks : m.ticks;
      const plain = m.code === MACRO_WAIT || (m.code >= 0 && (m.code & FIRE_FLAG) === 0 && ((m.code >> 2) & 1) === 0 && ((m.code >> 3) & 7) <= 1);
      if (plain && codes.length > 0 && codes[codes.length - 1] === m.code) edgeTicks[edgeTicks.length - 1] += tk;
      else {
        codes.push(m.code);
        edgeTicks.push(tk);
      }
    });
    return { codes, edgeTicks };
  };

  const play = (n: Node, code: number, ticks: number): { kid: Node | null } => {
    sim.loadFlat(0, n.st, 0, S);
    sim.clearInputEdges(0);
    if (n.shots !== null) sim.loadShots(n.shots);
    else if (sim.entityCount() > 0) sim.clearEntities();
    if (n.zone >= 0) sim.setTuneZone(0, n.zone);
    const fire = code >= 0 && (code & FIRE_FLAG) !== 0;
    const startIdle = sim.coreOf(0)!.hookState === HOOK_IDLE;
    let px = n.st[FLAT_POS_X];
    let py = n.st[FLAT_POS_Y];
    let pvx = n.st[FLAT_VEL_X];
    let pvy = n.st[FLAT_VEL_Y];
    let frozenRun = n.frozenRun;
    let t = 0;
    for (; t < (fire ? (long ? MACRO_TICKS : FIRE_MAX_TICKS) : ticks); t++) {
      if (fire && !long && t >= MACRO_TICKS && t % 2 === 0 && sim.liveShotCount() === 0) break;
      macroInput(code, t, startIdle, inp);
      sim.setInput(0, inp);
      sim.step();
      played++;
      if (!sim.isAlive(0)) return { kid: null };
      const c = sim.coreOf(0)!;
      if (teleportMove(col, px, py, c.pos.x, c.pos.y, pvx, pvy, c.vel.x, c.vel.y)) return { kid: null };
      px = c.pos.x;
      py = c.pos.y;
      pvx = c.vel.x;
      pvy = c.vel.y;
      const frozen = sim.freezeTicksOf(0) > 0;
      frozenRun = frozen ? frozenRun + 1 : 0;
      if (frozenRun > o.freezeOk) return { kid: null };
      const quiet = long ? sim.liveShotCount() === 0 && !(fire && fireHeldAt(code, t)) : !(fire && (fireHeldAt(code, t) || sim.liveShotCount() > 0));
      if (quiet && goalReached(col, goal, c.pos.x, c.pos.y, c.vel.x, frozen, c.vel.y)) {
        const end = new Float64Array(S);
        sim.saveFlat(0, end, 0, S);
        rolled.ticks = 0;
        const sound = soundState(roll, end, SOUND_TICKS, rolled, o.freezeOk);
        played += rolled.ticks;
        if (sound) return { kid: { st: end, t: n.t + t + 1, zone: sim.tuneZoneOf(0), seed: n.seed, parent: n, code, ticks: t + 1, frozenRun, hit: true, shots: null, lobs: null } };
      }
    }
    if (fire && !long && sim.liveShotCount() > 0) return { kid: null };
    const st = new Float64Array(S);
    sim.saveFlat(0, st, 0, S);
    return { kid: { st, t: n.t + t, zone: sim.tuneZoneOf(0), seed: n.seed, parent: n, code, ticks: t, frozenRun, hit: false, shots: long && sim.liveShotCount() > 0 ? sim.saveShots() : null, lobs: null } };
  };

  type LateCand = { n: Node; chain: Node[]; mi: number; v: LateLob; d: number };
  const lateLobs = (ns: readonly Node[], out: Node[]): void => {
    const cands: LateCand[] = [];
    for (const n of ns) {
      const mine: LateCand[] = [];
      const chain: Node[] = [n];
      const vx = n.st[FLAT_VEL_X];
      const vy = n.st[FLAT_VEL_Y];
      for (let m = n.parent; m !== null && n.t - m.t <= LOB_MAX_TICKS; m = m.parent) {
        chain.push(m);
        if (m.lobs === null || chain.length < 4) continue;

        const c1 = chain[chain.length - 2];
        const c2 = chain[chain.length - 3];
        if (c1.ticks !== 2 || c2.ticks !== 2 || c1.code < 0 || c2.code < 0 || (c1.code & (FIRE_FLAG | ARM_FLAG)) !== 0 || ((c1.code >> 3) & 7) > 1) continue;
        if (c2.code !== (c1.code & ~4)) continue;
        for (const v of m.lobs) {
          if (v.at <= n.t || v.at > n.t + o.lobLead) continue;
          const dt = v.at - n.t;
          const d = Math.hypot(n.st[FLAT_POS_X] + vx * dt - v.x, n.st[FLAT_POS_Y] + vy * dt - v.y);
          if (d <= LOB_NEAR_PX + LOB_NEAR_SLACK_PX * dt) mine.push({ n, chain, mi: chain.length - 1, v, d });
        }
      }

      mine.sort((p, q) => p.d - q.d);
      const taken = new Set<number>();
      for (const c of mine) {
        if (taken.size >= LATE_LOBS_PER_NODE) break;
        if (taken.has(c.v.at)) continue;
        taken.add(c.v.at);
        cands.push(c);
      }
    }
    cands.sort((p, q) => p.d - q.d);
    let made = 0;
    for (const { n, chain, mi, v } of cands) {
      if (made >= LATE_LOBS_PER_TICK || played >= o.budget) break;
      const m = chain[mi];
      const c1 = chain[mi - 1];

      const fireCode = encodeFire(decodeMacro(c1.code), WEAPON_GRENADE, v.aim);
      lobSim.loadFlat(0, m.st, 0, S);
      lobSim.clearInputEdges(0);
      if (lobSim.entityCount() > 0) lobSim.clearEntities();
      if (m.zone >= 0) lobSim.setTuneZone(0, m.zone);
      const steps: { code: number; ticks: number }[] = [{ code: fireCode, ticks: MACRO_TICKS }];
      for (let i = mi - 3; i >= 0; i--) steps.push({ code: chain[i].code, ticks: chain[i].ticks });
      let px = m.st[FLAT_POS_X];
      let py = m.st[FLAT_POS_Y];
      let pvx = m.st[FLAT_VEL_X];
      let pvy = m.st[FLAT_VEL_Y];
      let frozenRun = m.frozenRun;
      let dead = false;
      for (const step of steps) {
        const idle = (lobSim.coreOf(0) as CharacterCore).hookState === HOOK_IDLE;
        for (let t = 0; t < step.ticks && !dead; t++) {
          macroInput(step.code, t, idle, inp);
          lobSim.setInput(0, inp);
          lobSim.step();
          played++;
          const c = lobSim.coreOf(0) as CharacterCore;
          frozenRun = lobSim.freezeTicksOf(0) > 0 ? frozenRun + 1 : 0;
          if (!lobSim.isAlive(0) || teleportMove(col, px, py, c.pos.x, c.pos.y, pvx, pvy, c.vel.x, c.vel.y) || frozenRun > o.freezeOk) dead = true;
          px = c.pos.x;
          py = c.pos.y;
          pvx = c.vel.x;
          pvy = c.vel.y;
        }
        if (dead) break;
      }
      if (dead || lobSim.liveShotCount() === 0) continue;
      made++;
      const st = new Float64Array(S);
      lobSim.saveFlat(0, st, 0, S);
      const shots = lobSim.saveShots();

      let parent: Node = { st: m.st, t: m.t + MACRO_TICKS, zone: -1, seed: m.seed, parent: m, code: fireCode, ticks: MACRO_TICKS, frozenRun: 0, hit: false, shots: null, lobs: null };
      for (let i = mi - 3; i >= 1; i--) parent = { st: m.st, t: chain[i].t, zone: -1, seed: m.seed, parent, code: chain[i].code, ticks: chain[i].ticks, frozenRun: 0, hit: false, shots: null, lobs: null };
      out.push({ st, t: n.t, zone: lobSim.tuneZoneOf(0), seed: n.seed, parent, code: n.code, ticks: n.ticks, frozenRun, hit: false, shots, lobs: null });
      lateMade++;
    }
  };
  let lateMade = 0;

  let end = last + o.horizon;
  for (let T = first; T <= end + FIRE_MAX_TICKS && hits.length < o.max; T++) {
    const b = buckets.get(T);
    if (b === undefined) continue;
    buckets.delete(T);
    for (const n of b) {
      if (!n.hit || hits.length >= o.max) continue;
      const p = programOf(n, n.ticks);
      const seed = seeds[n.seed];
      hits.push({ tag: seed.tag, at: seed.at, t: n.t, codes: p.codes, edgeTicks: p.edgeTicks });
    }
    if (played >= o.budget) end = Math.min(end, T - 1);
    if (hits.length >= o.max || T > end) continue;
    const seen = new Set<string>();
    const ranked: { n: Node; f: number }[] = [];
    for (const n of b) {
      if (n.hit) continue;
      const k = n.shots === null ? keyOf(n.st) : keyOf(n.st) + shotsKey(n.shots);
      if (seen.has(k)) continue;
      seen.add(k);
      const f = long && n.st[FLAT_FREEZE_LEFT] > 0 ? frozenFieldOf(n.st) : fieldOf(n.st);
      if (Number.isFinite(f)) ranked.push({ n, f });
    }
    ranked.sort((p, q) => p.f - q.f);

    let free = 0;
    let freeAir = 0;
    let frozen = 0;
    let lobs = 0;
    let w = 0;
    for (const x of ranked) {
      const f = x.n.st[FLAT_FREEZE_LEFT] > 0;
      const l = !f && x.n.shots !== null;
      const a = long && !f && !l && (x.n.st[FLAT_JUMPED] & 2) === 0;
      if (f ? frozen < o.beam : l ? lobs < o.lobBeam : a ? freeAir < o.beam : free < o.beam) {
        if (f) frozen++;
        else if (l) lobs++;
        else if (a) freeAir++;
        else free++;
        ranked[w++] = x;
      }
    }
    ranked.length = w;
    lobKept += lobs;
    kept += ranked.length;
    if (ranked.length > 0 && ranked[0].f < bestF) {
      bestF = ranked[0].f;
      const s = ranked[0].n.st;
      bestAt = `(${(s[FLAT_POS_X] / 32).toFixed(1)},${(s[FLAT_POS_Y] / 32).toFixed(1)}) at ${(s[FLAT_VEL_X]).toFixed(1)},${(s[FLAT_VEL_Y]).toFixed(1)} px/tick, tick ${T}${long && s[FLAT_FREEZE_LEFT] > 0 ? " (frozen: the field along its flight)" : ""}`;
    }
    const late: Node[] = [];
    const keptNodes = ranked.map((x) => x.n);
    if (long) lateLobs(keptNodes, late);
    lobKept += late.length;
    const toPlay = late.length === 0 ? keptNodes : [...keptNodes, ...late];
    for (const n of toPlay) {
      if (played >= o.budget) break;
      const st = n.st;
      const codes: number[] = [];
      if (st[FLAT_FREEZE_LEFT] > 0) codes.push(MACRO_WAIT);
      else {
        const vx = st[FLAT_VEL_X];
        const hook = st[FLAT_HOOK_STATE];
        const canJump = (st[FLAT_JUMPED] & 2) === 0 || grounded(col, st[FLAT_POS_X], st[FLAT_POS_Y]);
        guide.macrosAt(st, 0, offer);
        for (const dir of vx >= RUN_SIDE_SPEED ? [1] : vx <= -RUN_SIDE_SPEED ? [-1] : [1, -1]) {
          codes.push(encodeMacro({ dir, jump: 0, hook: 0, ang: 0 }));
          if (canJump) codes.push(encodeMacro({ dir, jump: 1, hook: 0, ang: 0 }));
          if (hook === HOOK_GRABBED || hook === HOOK_FLYING) codes.push(encodeMacro({ dir, jump: 0, hook: 1, ang: 0 }));
          for (const c of offer) if (c >= 0 && (c & FIRE_FLAG) !== 0 && (c & 3) - 1 === dir) codes.push(c);
        }

        if (long && n.shots === null && st[FLAT_RELOAD] === 0 && st[FLAT_WEAPON] === WEAPON_GRENADE) {
          const here = fieldOf(st);
          played++;
          const lobs: LateLob[] = [];
          for (const b of lobBursts(lobSim, st, vx >= 0 ? 1 : -1, n.zone)) if (b.ticks >= LOB_MIN_TICKS && guide.fieldAt(b.x, b.y) < here) lobs.push({ aim: b.aim, at: n.t + b.ticks, x: b.x, y: b.y });
          if (lobs.length > 0) {
            n.lobs = lobs;
            lobsOffered += lobs.length;
          }
        }
      }
      for (const code of codes) {
        const r = play(n, code, 2);
        if (r.kid !== null) put(r.kid);
      }
      if (played - yielded >= YIELD_TICKS) {
        yield played - yielded;
        yielded = played;
      }
    }
  }
  if (played > yielded) yield played - yielded;
  const note = `run-up: ${seeds.length} seeds, ${kept} states played on, ${played} ticks, ${hits.length} hits${hits.length > 0 ? ` (the first at tick ${hits[0].t} from frame ${hits[0].tag} of the cut, its tick ${hits[0].at})` : ""}, best field ${Number.isFinite(bestF) ? bestF.toFixed(0) : "none"}${bestAt !== "" ? ` at ${bestAt}` : ""}${long ? `; long shot: ${lobsOffered} lobs noted, ${lateMade} late lobs played, ${lobKept} states with a shot in flight played on` : ""}`;
  return { hits, played, note };
}

export function runup(col: Collision, goal: PathGoal, guide: RunupGuide, seeds: readonly RunupSeed[], opts: Partial<RunupOpts> & Pick<RunupOpts, "budget" | "freezeOk">): RunupResult {
  const gen = runupGen(col, goal, guide, seeds, opts);
  for (;;) {
    const r = gen.next();
    if (r.done === true) return r.value;
  }
}

export function lobBursts(sim: SimWorld, st: Float64Array, dir: number, zone = -1): { aim: number; ticks: number; x: number; y: number }[] {
  const S = sim.flatStride;

  let first: ShotsState["projectiles"][number] | undefined;
  for (const probe of LOB_PROBE_AIMS) {
    sim.loadFlat(0, st, 0, S);
    sim.clearInputEdges(0);
    if (sim.entityCount() > 0) sim.clearEntities();
    if (zone >= 0) sim.setTuneZone(0, zone);
    const inp = macroInput(encodeFire({ dir, jump: 0, hook: 0, ang: 0 }, WEAPON_GRENADE, probe), 0, (sim.coreOf(0) as CharacterCore).hookState === HOOK_IDLE, emptyInput());
    sim.setInput(0, inp);
    sim.step();
    first = sim.saveShots()?.projectiles.find((p) => p.explosive && p.type === WEAPON_GRENADE);
    if (first !== undefined || sim.reloadOf(0) === 0) break;
  }
  if (first === undefined) return [];
  const tuning = sim.collision.tuningOfZone(first.tuneZone ?? 0);
  const speed = tuning.grenadeSpeed;
  const curv = tuning.grenadeCurvature / 10000;
  const out_ = PHYSICAL_SIZE * 0.75;
  const ox = first.posX - first.dirX * out_;
  const oy = first.posY - first.dirY * out_;
  const t0 = sim.tick;
  const out: { aim: number; ticks: number; x: number; y: number }[] = [];
  const a = { x: 0, y: 0 };
  const b = { x: 0, y: 0 };
  for (let aim = 0; aim < THROW_DIRS; aim++) {
    const tx = Math.round(Math.cos((aim / THROW_DIRS) * 2 * Math.PI) * 256);
    const ty = Math.round(Math.sin((aim / THROW_DIRS) * 2 * Math.PI) * 256);
    const len = Math.hypot(tx, ty);
    const dx = tx / len;
    const dy = ty / len;
    const sx = ox + dx * out_;
    const sy = oy + dy * out_;

    let life = first.lifeSpan;
    for (let k = 0; k <= LOB_MAX_TICKS; k++) {
      const ta = ((t0 + k - 1 - first.startTick) / 50) * speed;
      const tb = ((t0 + k - first.startTick) / 50) * speed;
      a.x = sx + dx * ta;
      a.y = sy + dy * ta + curv * ta * ta;
      b.x = sx + dx * tb;
      b.y = sy + dy * tb + curv * tb * tb;
      if (k > 0 && life > -1) life--;
      if (sim.collision.intersectLine(a, b).collision !== 0 || life === -1) {
        out.push({ aim, ticks: k + 1, x: a.x, y: a.y });
        break;
      }
    }
  }
  return out;
}

export function liveShotTicks(sim: SimWorld, start: Float64Array, codes: readonly number[], edgeTicks: readonly number[]): Uint8Array | null {
  const live = shotLiveMask(codes, edgeTicks);
  if (live !== null) replayProgram(sim, start, codes, edgeTicks, live);
  return live;
}
