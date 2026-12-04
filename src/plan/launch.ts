import type { Collision } from "../core/collision.ts";
import { HOOK_IDLE } from "../core/characterCore.ts";
import { TUNING } from "../core/tuning.ts";
import { emptyInput } from "../core/types.ts";
import { FLAT_FREEZE_LEFT, FLAT_JUMPED, FLAT_POS_X, FLAT_POS_Y, FLAT_VEL_X, FLAT_VEL_Y, SimWorld } from "../core/world.ts";
import type { Course, Section } from "./goresCourse.ts";
import { MACRO_TICKS, THROW_DIRS, encodeMacro, fieldOf, goalReached, macroInput, replayProgram, teleportMove } from "./pathfind.ts";
import type { PathGoal, Route } from "./pathfind.ts";

const TILE = 32;

export const HOOK_REACH_PX = TUNING.hookLength;

export const LAUNCH_SPAN_TILES = 48;
export const LAUNCH_SPAN_MAX_TILES = 128;

export function anchoredAlong(col: Collision, path: readonly number[]): Uint8Array {
  const W = col.width;
  const H = col.height;
  const r = Math.ceil(HOOK_REACH_PX / TILE) + 1;
  const out = new Uint8Array(path.length);
  for (let k = 0; k < path.length; k++) {
    const cx = (path[k] % W) * TILE + TILE / 2;
    const cy = Math.floor(path[k] / W) * TILE + TILE / 2;
    const tx = Math.floor(cx / TILE);
    const ty = Math.floor(cy / TILE);
    search: for (let y = Math.max(0, ty - r); y <= Math.min(H - 1, ty + r); y++) {
      for (let x = Math.max(0, tx - r); x <= Math.min(W - 1, tx + r); x++) {
        const px = x * TILE + TILE / 2;
        const py = y * TILE + TILE / 2;
        if (!col.isSolid(px, py) || col.isNoHook(px, py)) continue;
        const dx = Math.max(x * TILE - cx, 0, cx - (x + 1) * TILE);
        const dy = Math.max(y * TILE - cy, 0, cy - (y + 1) * TILE);
        if (dx * dx + dy * dy <= HOOK_REACH_PX * HOOK_REACH_PX) {
          out[k] = 1;
          break search;
        }
      }
    }
  }
  return out;
}

export function anchorlessSpans(anchored: Uint8Array, along: ArrayLike<number>, minTiles = LAUNCH_SPAN_TILES, maxTiles = LAUNCH_SPAN_MAX_TILES): [number, number][] {
  const out: [number, number][] = [];
  let k = 0;
  while (k < anchored.length) {
    if (anchored[k] === 1) {
      k++;
      continue;
    }
    const first = k;
    while (k + 1 < anchored.length && anchored[k + 1] === 0) k++;
    if (along[k] - along[first] >= minTiles && along[k] - along[first] <= maxTiles) out.push([first, k]);
    k++;
  }
  return out;
}

export function launchCut(course: Pick<Course, "along" | "cuts" | "checks" | "path">, sections: readonly Section[], spans: readonly [number, number][], keep: readonly number[] = []): Section[] {
  let out = sections.map((s) => ({ ...s }));
  for (const [s0, s1] of spans) {
    const e = s1 + 1;
    if (e >= course.path.length) continue;
    const k = out.findIndex((s) => s.to >= s0);
    const m = out.findIndex((s) => s.to >= e);
    if (k < 0 || m < 0 || out[k].from >= s0) continue;
    const a = k > 0 && out[k - 1].tele !== true && out[k - 1].to === out[k].from ? k - 1 : k;
    const from = out[a].from;
    if (out.slice(a, m + 1).some((s) => s.tele === true)) continue;
    if ([...(course.cuts ?? []), ...(course.checks ?? []), ...keep].some((c) => c > from && c < e)) continue;
    const launch: Section = { idx: 0, label: `${out[a].label}L`, from, to: e, tiles: course.along[e] - course.along[from], launch: true };
    const rest: Section[] = out[m].to === e ? [] : [{ ...out[m], from: e, tiles: course.along[out[m].to] - course.along[e] }];
    out = [...out.slice(0, a), launch, ...rest, ...out.slice(m + 1)];
  }
  return out.map((s, idx) => ({ ...s, idx }));
}

type Plan = {

  dirA: number;
  nA: number;
  jumpAt: number;
  dirB: number;

  T1: number;
  ang: number;
  H: number;
  dirC: number;

  dirD: number;
  J: number;
};
export type LaunchOpts = {

  budget: number;

  loops: number;

  v: number;

  max: number;
};

const RUN_UPS: readonly [number, number][] = [[0, 0], [-1, 2], [1, 2], [-1, 4], [1, 4], [-1, 8], [1, 8]];
const JUMPS = [-1, 0, 4, 8];
const THROW_LAST = 96;
const HOLD_MAX = 48;
const GLIDE_MAX = 240;
const JUMP_PLANS = 48;
const SCORED_KEPT = 256;
const ANGLES_PER_THROW = 6;
const YIELD_TICKS = 20_000;

const DIR_X = Array.from({ length: THROW_DIRS }, (_, i) => Math.cos((i / THROW_DIRS) * 2 * Math.PI));
const DIR_Y = Array.from({ length: THROW_DIRS }, (_, i) => Math.sin((i / THROW_DIRS) * 2 * Math.PI));

function planProgram(p: Plan, total: number): { codes: number[]; edgeTicks: number[] } {
  const codes: number[] = [];
  const edgeTicks: number[] = [];
  let t = 0;
  while (t < total) {
    if (t === p.T1) {
      codes.push(encodeMacro({ dir: p.dirC, jump: 0, hook: 2, ang: p.ang }));
      edgeTicks.push(Math.min(MACRO_TICKS, total - t));
      t += MACRO_TICKS;
      continue;
    }
    let m: { dir: number; jump: number; hook: number; ang: number };
    if (t < p.T1) m = { dir: t < p.nA ? p.dirA : p.dirB, jump: t === p.jumpAt ? 1 : 0, hook: 0, ang: 0 };
    else if (t < p.T1 + p.H) m = { dir: p.dirC, jump: 0, hook: 1, ang: 0 };
    else m = { dir: p.dirD, jump: t === p.J ? 1 : 0, hook: 0, ang: 0 };
    codes.push(encodeMacro(m));
    edgeTicks.push(Math.min(2, total - t));
    t += 2;
  }
  return { codes, edgeTicks };
}

function throwsFrom(col: Collision, x: number, y: number, n: number): number[] {
  const W = col.width;
  const seen = new Set<number>();
  const angs: number[] = [];
  for (let a = 0; a < THROW_DIRS; a++) {
    if (DIR_Y[a] > -0.05) continue;
    for (let d = 8; d <= HOOK_REACH_PX; d += 4) {
      const px = x + DIR_X[a] * d;
      const py = y + DIR_Y[a] * d;
      if (px < 0 || py < 0 || px >= col.width * TILE || py >= col.height * TILE) break;
      if (!col.isSolid(px, py)) continue;
      const tile = Math.floor(py / TILE) * W + Math.floor(px / TILE);
      if (!col.isNoHook(px, py) && !seen.has(tile)) {
        seen.add(tile);
        angs.push(a);
      }
      break;
    }
  }
  if (angs.length <= n) return angs;
  return Array.from({ length: n }, (_, i) => angs[Math.floor(((i + 0.5) * angs.length) / n)]);
}

export function* launchGen(col: Collision, goal: PathGoal, start: Float64Array, o: LaunchOpts): Generator<number, Route[], void> {
  const sim = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
  sim.addTee(0, { x: 0, y: 0 });
  const S = sim.flatStride;
  const W = col.width;
  const field = fieldOf(col, goal, o.v);
  const fieldAt = (x: number, y: number): number => {
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    if (tx < 0 || ty < 0 || tx >= W || ty >= col.height) return Infinity;
    return field[ty * W + tx];
  };
  let played = 0;
  let unyielded = 0;
  const inp = emptyInput();

  const play = (edges: readonly (readonly [number, number])[], jumps: number): { ticks: number; jumps: number; hit: boolean; best: number; dead: boolean } => {
    const core = sim.coreOf(0);
    let ticks = 0;
    let best = Infinity;
    for (const [code, n] of edges) {
      const idle = core !== undefined && core.hookState === HOOK_IDLE;
      for (let t = 0; t < n; t++) {
        const wasX = core?.pos.x ?? 0;
        const wasY = core?.pos.y ?? 0;
        const wasVx = core?.vel.x ?? 0;
        const wasVy = core?.vel.y ?? 0;
        sim.setInput(0, macroInput(code, t, idle, inp));
        sim.step();
        ticks++;
        if (!sim.isAlive(0) || core === undefined) return { ticks, jumps, hit: false, best, dead: true };
        if (teleportMove(col, wasX, wasY, core.pos.x, core.pos.y, wasVx, wasVy, core.vel.x, core.vel.y) && ++jumps > o.loops) return { ticks, jumps, hit: false, best, dead: true };
        const f = fieldAt(core.pos.x, core.pos.y);
        if (f < best) best = f;
        if (goalReached(col, goal, core.pos.x, core.pos.y, core.vel.x, sim.freezeTicksOf(0) > 0, core.vel.y)) return { ticks, jumps, hit: true, best: -1, dead: false };
      }
    }
    return { ticks, jumps, hit: false, best, dead: false };
  };
  const scratch = new Float64Array(S);
  const glideEdges = (dirD: number, from: number, J: number, n: number): [number, number][] => {
    const out: [number, number][] = [];
    for (let t = from; t < from + n; t += 2) out.push([encodeMacro({ dir: dirD, jump: t === J ? 1 : 0, hook: 0, ang: 0 }), 2]);
    return out;
  };
  const over = (): boolean => played >= o.budget;
  type Scored = { p: Plan; score: number; ticks: number; release: Float64Array; jumps: number };

  let scored: Scored[] = [];
  const keepScored = (): void => {
    scored.sort((p, q) => p.score - q.score || p.ticks - q.ticks);
    scored = scored.slice(0, SCORED_KEPT);
  };
  const hits: { p: Plan; ticks: number }[] = [];
  const seenRelease = new Set<string>();
  const keyOf = (st: Float64Array, o: number): string => `${Math.floor(st[o + FLAT_POS_X] / 8)},${Math.floor(st[o + FLAT_POS_Y] / 8)},${Math.round(st[o + FLAT_VEL_X])},${Math.round(st[o + FLAT_VEL_Y])},${st[o + FLAT_JUMPED] & 3}`;
  const yieldDue = (): number => {
    const n = played - unyielded;
    if (n < YIELD_TICKS) return 0;
    unyielded = played;
    return n;
  };

  const prefixes: { dirA: number; nA: number; jumpAt: number; dirB: number; states: Float64Array; jumps: Int32Array; ok: Uint8Array }[] = [];
  for (const [dirA, nA] of RUN_UPS) {
    for (const jumpAt of JUMPS) {
      for (const dirB of [-1, 0, 1]) {
        const states = new Float64Array((THROW_LAST / 2 + 1) * S);
        const jumpsAt = new Int32Array(THROW_LAST / 2 + 1);
        const ok = new Uint8Array(THROW_LAST / 2 + 1);
        sim.loadFlat(0, start, 0, S);
        sim.clearInputEdges(0);
        sim.saveFlat(0, states, 0, S);
        ok[0] = 1;
        let jumps = 0;
        for (let t = 0; t < THROW_LAST; t += 2) {
          const r = play([[encodeMacro({ dir: t < nA ? dirA : dirB, jump: t === jumpAt ? 1 : 0, hook: 0, ang: 0 }), 2]], jumps);
          played += r.ticks;
          if (r.dead || r.hit) break;
          jumps = r.jumps;
          sim.saveFlat(0, states, ((t + 2) / 2) * S, S);
          jumpsAt[(t + 2) / 2] = jumps;
          ok[(t + 2) / 2] = 1;
        }
        prefixes.push({ dirA, nA, jumpAt, dirB, states, jumps: jumpsAt, ok });
      }
    }
  }

  const order: number[] = [];
  for (const step of [8, 4, 2]) for (let T1 = 2; T1 <= THROW_LAST - 4; T1 += 2) if (T1 % step === 0 && (step === 8 || T1 % (step * 2) !== 0)) order.push(T1);
  for (const T1 of order) {
    if (over()) break;
    const at = T1 / 2;
    const seenAt = new Set<string>();
    for (const pre of prefixes) {
      if (over()) break;
      if (pre.ok[at] !== 1 || T1 < pre.nA || T1 <= pre.jumpAt) continue;
      const k = keyOf(pre.states, at * S);
      if (seenAt.has(k)) continue;
      seenAt.add(k);
      const x = pre.states[at * S + FLAT_POS_X];
      const y = pre.states[at * S + FLAT_POS_Y];
      for (const ang of throwsFrom(col, x, y, ANGLES_PER_THROW)) {
        for (const dirC of [-1, 0, 1]) {
          sim.loadFlat(0, pre.states, at * S, S);
          let hj = pre.jumps[at];
          const throwCode = encodeMacro({ dir: dirC, jump: 0, hook: 2, ang });
          const holdCode = encodeMacro({ dir: dirC, jump: 0, hook: 1, ang: 0 });
          for (let H = MACRO_TICKS; H <= HOLD_MAX; H += 4) {
            const r = play([[H === MACRO_TICKS ? throwCode : holdCode, 4]], hj);
            played += r.ticks;
            if (r.dead || r.hit) break;
            hj = r.jumps;
            sim.saveFlat(0, scratch, 0, S);
            const key = keyOf(scratch, 0);
            if (seenRelease.has(key)) continue;
            seenRelease.add(key);
            const release = scratch.slice();

            const fl = fieldAt(release[FLAT_POS_X] - TILE, release[FLAT_POS_Y]);
            const fr = fieldAt(release[FLAT_POS_X] + TILE, release[FLAT_POS_Y]);
            for (const dirD of fl < fr ? [-1] : fr < fl ? [1] : [-1, 1]) {
              sim.loadFlat(0, release, 0, S);
              const p: Plan = { dirA: pre.dirA, nA: pre.nA, jumpAt: pre.jumpAt, dirB: pre.dirB, T1, ang, H, dirC, dirD, J: -1 };
              const g = play(glideEdges(dirD, T1 + H, -1, GLIDE_MAX), hj);
              played += g.ticks;
              if (g.hit) hits.push({ p, ticks: T1 + H + g.ticks });
              else if ((release[FLAT_JUMPED] & 2) === 0) {
                scored.push({ p, score: g.best, ticks: T1 + H, release, jumps: hj });
                if (scored.length >= 8 * SCORED_KEPT) keepScored();
              }
            }
            sim.loadFlat(0, scratch, 0, S);
            const n = yieldDue();
            if (n > 0) yield n;
          }
        }
      }
    }
  }

  keepScored();
  let tried = 0;
  for (const s of scored) {
    if (tried >= JUMP_PLANS) break;
    tried++;
    for (let J = s.ticks; J < s.ticks + GLIDE_MAX; J += 2) {
      sim.loadFlat(0, s.release, 0, S);
      const g = play(glideEdges(s.p.dirD, s.ticks, J, GLIDE_MAX), s.jumps);
      played += g.ticks;
      if (g.hit) {
        hits.push({ p: { ...s.p, J }, ticks: s.ticks + g.ticks });
        break;
      }
      const n = yieldDue();
      if (n > 0) yield n;
    }
  }
  if (played > unyielded) yield played - unyielded;

  hits.sort((p, q) => p.ticks - q.ticks);
  const out: Route[] = [];
  for (const h of hits) {
    if (out.length >= o.max) break;
    const { codes, edgeTicks } = planProgram(h.p, h.ticks + (h.ticks % 2));
    const r = replayProgram(sim, start, codes, edgeTicks);
    let cut = -1;
    for (let t = 1; t <= r.ticks; t++) {
      const q = t * S;
      if (goalReached(col, goal, r.states[q + FLAT_POS_X], r.states[q + FLAT_POS_Y], r.states[q + FLAT_VEL_X], r.states[q + FLAT_FREEZE_LEFT] > 0, r.states[q + FLAT_VEL_Y])) {
        cut = t;
        break;
      }
    }
    if (cut < 0) continue;
    let at = 0;
    const cc: number[] = [];
    const ce: number[] = [];
    for (let e = 0; e < codes.length && at < cut; e++) {
      cc.push(codes[e]);
      ce.push(Math.min(edgeTicks[e], cut - at));
      at += edgeTicks[e];
    }
    out.push({ ticks: cut, codes: cc, edgeTicks: ce, inputs: r.inputs.slice(0, cut), states: r.states.slice(0, (cut + 1) * S), stride: S, expanded: 0, nodes: 0, ms: 0, simTicks: played, freezes: 0 });
  }
  return out;
}
