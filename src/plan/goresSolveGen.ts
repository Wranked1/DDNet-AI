import type { Collision } from "../core/collision.ts";
import { HOOK_FLYING, HOOK_GRABBED, HOOK_IDLE } from "../core/characterCore.ts";
import { DD_FLAT_SWITCHES, FLAT_FREEZE_LEFT, FLAT_HOOK_STATE, FLAT_JUMPED, FLAT_POS_X, FLAT_POS_Y, FLAT_STRIDE, FLAT_TICK, FLAT_VEL_X, FLAT_VEL_Y, SimWorld, flatStrideOf, gunCountOf } from "../core/world.ts";
import type { Section } from "./goresCourse.ts";
import { FREEZE_OK_TICKS, behindStart, doomedIdle, frozenDoomOn, frozenThaws, judgeStates, landingsAt, loopsOnLoneExits, startTouched, teleportsIn, thawWaitTicks } from "./goresJudge.ts";
import type { CourseSource } from "./goresMap.ts";
import { COPY_NUDGE_PX, cutRoute, firstCrossing } from "./goresSolve.ts";
import type { Solved } from "./goresSolve.ts";
import { ARM_FLAG, DEFAULT_SEARCH, FIRE_FLAG, MACRO_ROOT, MACRO_TICKS, MACRO_WAIT, PathSearcher, encodeMacro, particleStarts, replayProgram } from "./pathfind.ts";
import { launchGen } from "./launch.ts";
import { swingGen } from "./swing.ts";
import type { SwingSearchOpts } from "./swing.ts";
import type { PathSearchOpts, Route } from "./pathfind.ts";

const TILE = 32;

function newWaitSim(col: Collision): SimWorld {
  const w = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
  w.addTee(0, { x: 0, y: 0 });
  return w;
}

const START_IDLE_TICKS = 100;

export const SAME_END_PX = 4;
export const SAME_END_SPEED = 0.5;

export const QUICK_EXPANSIONS = 100;

export const POOL_FACTOR = 3;

const LAUNCH_PASS = -1;

const SWING_PASS = -2;

const SWING_CELLS = 2_500_000;

const SWING_SEARCH = { energy: true, eliteGain: 24, fineLedge: 4, loops: 0 } as const;

export type SolveGenOpts = { search: Partial<PathSearchOpts>; lookahead: number; keep: number; fieldV?: number; freezeOk?: number; onRejected?: (why: string) => void; ropeSave?: boolean; lookProof?: boolean; exitProof?: boolean; loops?: number; launch?: number; swing?: number; swingOpts?: SwingSearchOpts };

export type SolveMany = { cands: Solved[]; sim: number; quick: boolean; exhausted?: boolean };

function* counted<T>(inner: Generator<number, T, void>, count: { yields: number; ticks?: number }): Generator<number, T, void> {
  for (;;) {
    const r = inner.next();
    if (r.done === true) return r.value;
    count.yields++;
    count.ticks = (count.ticks ?? 0) + r.value;
    yield r.value;
  }
}

const ropedAt = (st: ArrayLike<number>, o: number): boolean => st[o + FLAT_HOOK_STATE] === HOOK_FLYING || st[o + FLAT_HOOK_STATE] === HOOK_GRABBED;
export function sameEnd(a: Route, b: Route, rope = false, air = false): boolean {
  const oa = a.ticks * a.stride;
  const ob = b.ticks * b.stride;
  if (rope && ropedAt(a.states, oa) !== ropedAt(b.states, ob)) return false;
  if (air && (a.states[oa + FLAT_JUMPED] & 2) !== (b.states[ob + FLAT_JUMPED] & 2)) return false;
  const dist = Math.hypot(a.states[oa + FLAT_POS_X] - b.states[ob + FLAT_POS_X], a.states[oa + FLAT_POS_Y] - b.states[ob + FLAT_POS_Y]);
  const speed = Math.hypot(a.states[oa + FLAT_VEL_X] - b.states[ob + FLAT_VEL_X], a.states[oa + FLAT_VEL_Y] - b.states[ob + FLAT_VEL_Y]);
  return dist < SAME_END_PX && speed < SAME_END_SPEED;
}

export const TIMED_DOOR_SPEED = 24;

const doorCellsMade = new WeakMap<Collision, Map<number, number[]>>();
function doorCellsOf(col: Collision, door: number): number[] {
  let m = doorCellsMade.get(col);
  if (m === undefined) doorCellsMade.set(col, (m = new Map()));
  let cells = m.get(door);
  if (cells === undefined) {
    cells = [];
    for (let i = 0; i < col.width * col.height; i++) if (col.doorNumberAt(i) === door) cells.push(i);
    m.set(door, cells);
  }
  return cells;
}

export function doorOpenTicks(col: Collision, door: number, st: Float64Array, off: number): number {
  const k = col.switchButtonNumbers.indexOf(door);
  if (k < 0) return 0;
  const packed = st[off + DD_FLAT_SWITCHES + 2 * k];
  if ((packed & 1) !== 0) return 0;
  const end = st[off + DD_FLAT_SWITCHES + 2 * k + 1];
  return end === 0 ? Infinity : Math.max(0, end - st[off + FLAT_TICK]);
}

export function timedDoorReachable(col: Collision, door: number, st: Float64Array, off: number): boolean {
  const left = doorOpenTicks(col, door, st, off);
  if (left <= 0) return false;
  const x = st[off + FLAT_POS_X];
  const y = st[off + FLAT_POS_Y];
  let d = Infinity;
  for (const i of doorCellsOf(col, door)) d = Math.min(d, Math.hypot((i % col.width) * 32 + 16 - x, Math.floor(i / col.width) * 32 + 16 - y));
  return d <= left * TIMED_DOOR_SPEED;
}

export function timedDoorLate(col: Collision, source: CourseSource, sec: Section, vias: NonNullable<CourseSource["course"]["vias"]>, program: Route): boolean {
  const course = source.course;
  for (const w of vias) {
    if (w.delay === undefined || w.door === undefined || w.cut > sec.from) continue;
    const left = doorOpenTicks(col, w.door, program.states, 0);
    if (left <= 0 || !Number.isFinite(left)) continue;

    if (program.ticks < left) continue;
    let last = -1;
    for (let k = sec.from; k <= sec.to; k++) if (col.doorNumberAt(course.path[k]) === w.door) last = k;
    if (last < 0) continue;

    const layer = course.checkAt === undefined ? -1 : course.checkAt[last];
    const cost = layer < 0 ? course.toFinish : (course.toFinishByCheck as Float64Array[])[layer];
    const at = Math.min(program.ticks, left) * program.stride;
    const tx = Math.floor(program.states[at + FLAT_POS_X] / 32);
    const ty = Math.floor(program.states[at + FLAT_POS_Y] / 32);
    const here = tx < 0 || ty < 0 || tx >= col.width || ty >= col.height ? Infinity : cost[ty * col.width + tx];
    if (!(here < cost[course.path[last]])) return true;
  }
  return false;
}

export function acceptProgram(col: Collision, source: CourseSource, sec: Section, start: Float64Array, given: Route, o: Pick<SolveGenOpts, "freezeOk" | "onRejected" | "ropeSave" | "loops">, sims: { wait: SimWorld | null }, exitX: number, exitY: number, proven = false): Route | null {
  let program = given;

  const vias = source.course.vias;

  const via = source.kind !== "race" || vias === undefined || sec.tele === true ? undefined : vias.filter((w) => w.passTo === undefined && w.cut === sec.to && w.cut > 0 && w.cut < source.course.path.length - 1 && w.cut !== source.course.cuts?.[0]).pop();
  const frozenTouch = source.kind === "race" && (sec.to === source.course.cuts?.[0] || (via !== undefined && via.cut !== via.at));
  if (frozenTouch && program.states[program.ticks * program.stride + FLAT_FREEZE_LEFT] > 0) {
    sims.wait ??= newWaitSim(col);
    const wait = thawWaitTicks(sims.wait, program.states.slice(program.ticks * program.stride, (program.ticks + 1) * program.stride));
    if (wait === null) {
      o.onRejected?.("froze");
      return null;
    }
    const codes = [...program.codes, MACRO_WAIT];
    const edgeTicks = [...program.edgeTicks, wait];
    program = { ...program, ...replayProgram(sims.wait, start, codes, edgeTicks) };
  }

  if (via?.delay !== undefined && via.door !== undefined && !timedDoorReachable(col, via.door, program.states, program.ticks * program.stride)) {
    o.onRejected?.("timed door");
    return null;
  }

  if (source.kind === "race" && vias !== undefined && sec.tele !== true) {
    for (const w of vias) {
      if (w.passTo === undefined || w.door === undefined || !(sec.from <= w.at && w.at < sec.to)) continue;
      let touched = false;
      for (let t = 0; t <= program.ticks && !touched; t++) if (doorOpenTicks(col, w.door, program.states, t * program.stride) > 0) touched = true;
      if (!touched) {
        o.onRejected?.("door switch");
        return null;
      }
    }
  }

  if (source.kind === "race" && vias !== undefined && sec.tele !== true && timedDoorLate(col, source, sec, vias, program)) {
    o.onRejected?.("timed door");
    return null;
  }

  if (!proven && source.kind === "race" && sec.to === source.course.cuts?.[0]) {
    sims.wait ??= newWaitSim(col);
    if (doomedIdle(sims.wait, col, program.states.slice(program.ticks * program.stride, (program.ticks + 1) * program.stride), START_IDLE_TICKS, o.ropeSave !== false)) {
      o.onRejected?.("doomed");
      return null;
    }
  }

  if (source.kind === "race" && sec.tele !== true && frozenDoomOn()) {
    sims.wait ??= newWaitSim(col);
    const thaws = frozenThaws(sims.wait, program.states.slice(program.ticks * program.stride, (program.ticks + 1) * program.stride), o.freezeOk ?? FREEZE_OK_TICKS, () => behindStart(col, source.goal(sec), start));
    if (thaws !== null && thaws.length === 0) {
      o.onRejected?.("frozen doom");
      return null;
    }
  }
  const judged = judgeStates(col, program.states, program.ticks, sec.tele === true ? 1 : (o.loops ?? 0), o.freezeOk ?? FREEZE_OK_TICKS);
  if (!judged.ok || (sec.tele !== true && (o.loops ?? 0) > 0 && !loopsOnLoneExits(col, program.states, program.ticks, program.stride))) {
    o.onRejected?.(judged.ok ? "teleported" : judged.why);
    return null;
  }

  if ((source.kind === "race" || source.course.toFinishBefore !== undefined) && source.course.startLine > 0 && sec.from < source.course.startLine && source.course.startLine <= sec.to && !startTouched(col, program.states, program.ticks)) {
    o.onRejected?.("start line");
    return null;
  }

  if (sec.tele === true) {
    if (teleportsIn(program.states, program.ticks, program.stride, col) > 1) {
      o.onRejected?.("teleported");
      return null;
    }
    if (landingsAt(program.states, program.ticks, exitX, exitY, program.stride) !== 1) {
      o.onRejected?.("landing");
      return null;
    }
  }
  return program;
}

export const LATE_THROW_BACKS: readonly number[] = [2, 4, 6, 8, 10];
export const LATE_THROW_TAIL = 16;
export function lateThrows(sim: SimWorld, start: Float64Array, program: Route, anchors: (x: number, y: number) => readonly number[], crossing: (r: Route) => number): { routes: Route[]; sim: number } {
  const routes: Route[] = [];
  let played = 0;
  if (program.codes.some((c) => c >= 0 && (c & (FIRE_FLAG | ARM_FLAG)) !== 0)) return { routes, sim: 0 };
  const S = program.stride;
  for (const back of LATE_THROW_BACKS) {
    const at = (program.ticks - back) & ~1;
    if (at < 0) break;
    const o = at * S;
    if (program.states[o + FLAT_HOOK_STATE] !== HOOK_IDLE) continue;
    const dir = program.inputs[at].direction;

    const pre = { codes: [] as number[], edgeTicks: [] as number[] };
    for (let e = 0, t = 0; e < program.codes.length && t < at; e++) {
      const n = Math.min(program.edgeTicks[e], at - t);
      pre.codes.push(program.codes[e]);
      pre.edgeTicks.push(n);
      t += n;
    }
    for (const ang of anchors(program.states[o + FLAT_POS_X], program.states[o + FLAT_POS_Y])) {
      const codes = [...pre.codes, encodeMacro({ dir, jump: 0, hook: 2, ang })];
      const edgeTicks = [...pre.edgeTicks, MACRO_TICKS];
      for (let t = at + MACRO_TICKS; t < program.ticks + LATE_THROW_TAIL; t += MACRO_TICKS) {
        codes.push(encodeMacro({ dir, jump: 0, hook: 1, ang: 0 }));
        edgeTicks.push(MACRO_TICKS);
      }
      const r = replayProgram(sim, start, codes, edgeTicks);
      played += r.ticks;
      const route: Route = { ...r, expanded: 0, nodes: 0, ms: 0, simTicks: r.ticks };
      const cut = crossing(route);
      if (cut <= at || !ropedAt(route.states, cut * S)) continue;
      routes.push(cutRoute(route, cut));
    }
  }
  return { routes, sim: played };
}

export function* solveSectionGen(col: Collision, source: CourseSource, sections: readonly Section[], k: number, start: Float64Array, o: SolveGenOpts): Generator<number, SolveMany, void> {
  const sec = sections[k];
  const own = source.goal(sec, o.fieldV);

  const lossy = gunCountOf(col) > 0;
  const tx = Math.floor(start[FLAT_POS_X] / TILE);
  const ty = Math.floor(start[FLAT_POS_Y] / TILE);

  const given = sec.tele === true ? { ...o.search, gores: false, pickups: true } : o.search;

  const search = given.pruneV !== undefined && given.pruneV > 0 ? { ...given, pruneFieldV: o.fieldV ?? DEFAULT_SEARCH.v } : given;

  const exitTile = source.course.path[sec.to];
  const exitX = (exitTile % col.width) * TILE + TILE / 2;
  const exitY = Math.floor(exitTile / col.width) * TILE + TILE / 2;
  const P = search.particles ?? 1;
  const starts = P > 1 ? particleStarts(col, start, P, COPY_NUDGE_PX) : start;
  const keep = Math.max(1, Math.floor(o.keep));
  const pool = keep === 1 ? 1 : keep * POOL_FACTOR;
  const nodeBudget = search.maxNodes ?? DEFAULT_SEARCH.maxNodes;
  const expansionBudget = search.maxExpansions ?? DEFAULT_SEARCH.maxExpansions;

  let reach = 0;
  while (own.fieldOpen === undefined && sec.tele !== true && reach < o.lookahead && k + reach + 1 < sections.length && sections[k + reach + 1].from === sections[k + reach].to && sections[k + reach + 1].tele !== true) reach++;
  const t0 = performance.now();
  const sims: { wait: SimWorld | null } = { wait: null };
  let sim = 0;
  let quick = false;
  let outOfStates = true;
  let groups = 0;
  let kept: { route: Route; ahead: number; expanded: number; searcher: PathSearcher | null; value: number }[] = [];

  const proofs: typeof kept = [];

  const rv = source.recValue;
  const valueOf = (r: Route): number => (rv === undefined ? 0 : rv(sec.from, sec.to, start, r.states.subarray(r.ticks * r.stride, (r.ticks + 1) * r.stride), r.ticks));

  const airAt = (r: Route): boolean => rv !== undefined && source.recAir !== undefined && source.recAir(sec.to, r.states.subarray(r.ticks * r.stride, (r.ticks + 1) * r.stride));

  const passes: number[] = sec.swing !== undefined && sec.tele !== true && (o.swing ?? 0) > 0 ? [SWING_PASS] : sec.launch === true && sec.tele !== true && (o.launch ?? 0) > 0 ? [LAUNCH_PASS] : [];
  for (let a = reach; a >= 0; a--) passes.push(a);
  for (const a of passes) {
    const goal = a <= 0 ? own : source.goal(sections[k + a], o.fieldV);
    const searcher = new PathSearcher(col, goal, search, { tx, ty });
    const count: { yields: number; ticks?: number } = { yields: 0 };
    let routes: Route[];
    if (a === LAUNCH_PASS) {
      routes = yield* counted(launchGen(col, own, start, { budget: o.launch as number, loops: o.loops ?? 0, v: o.fieldV ?? DEFAULT_SEARCH.v, max: pool }), count);
      sim += count.ticks ?? 0;
    } else if (a === SWING_PASS) {
      const before = source.course.toFinish[source.course.path[sec.swing as number]];
      routes = yield* counted(swingGen(col, own, start, { budget: o.swing as number, cells: Math.floor((SWING_CELLS * FLAT_STRIDE) / flatStrideOf(col)), before, toFinish: source.course.toFinish, v: o.fieldV ?? DEFAULT_SEARCH.v, max: pool, ...SWING_SEARCH, ...(o.swingOpts ?? {}) }), count);
      sim += count.ticks ?? 0;
    } else if (pool === 1) {
      const one = yield* counted(searcher.searchGen(starts, MACRO_ROOT), count);
      routes = one === null ? [] : [one];
    } else routes = yield* counted(searcher.searchManyGen(starts, MACRO_ROOT, nodeBudget, pool), count);
    if (a >= 0) {
      sim += searcher.simTicks;
      if (routes.length > 0 || !searcher.outOfStates) outOfStates = false;
    }
    const found: { route: Route; order: number; expanded: number; value: number }[] = [];
    routes.forEach((route, order) => {
      const cut = a <= 0 ? route.ticks : firstCrossing(col, own, route);
      if (cut < 0) return;

      if (a === 0 && lossy && firstCrossing(col, own, route) < 0) return;
      let refused = "";

      const provable = (o.lookProof === true && a > 0) || (o.exitProof === true && sec.tele === true);
      const told = provable ? { ...o, onRejected: (why: string): void => ((refused = why), o.onRejected?.(why)) } : o;
      const program = acceptProgram(col, source, sec, start, a <= 0 ? route : cutRoute(route, cut), told, sims, exitX, exitY);
      if (program === null) {
        if (refused !== "doomed") return;

        const proof = acceptProgram(col, source, sec, start, a <= 0 ? route : cutRoute(route, cut), { ...o, onRejected: undefined }, sims, exitX, exitY, true);

        if (proof !== null) proofs.push({ route: proof, ahead: a, expanded: route.expanded, searcher: null, value: valueOf(proof) });
        return;
      }
      found.push({ route: program, order, expanded: route.expanded, value: valueOf(program) });
    });

    if (rv !== undefined && source.recRope !== undefined && a >= 0 && found.length > 0) {
      const late = source.recRope;
      sims.wait ??= newWaitSim(col);
      const lateSim = sims.wait;
      const firsts = [...found].sort((p, q) => p.route.ticks - q.route.ticks || p.order - q.order).slice(0, keep);
      for (const f of firsts) {
        const fr = f.route;
        if (!late(sec.to, fr.states.subarray(fr.ticks * fr.stride, (fr.ticks + 1) * fr.stride))) continue;
        const lt = lateThrows(lateSim, start, fr, (x, y) => searcher.anchorsFrom(x, y), (r) => firstCrossing(col, own, r));
        sim += lt.sim;
        for (const v of lt.routes) {
          const program = acceptProgram(col, source, sec, start, v, o, sims, exitX, exitY);
          if (program !== null) found.push({ route: program, order: found.length, expanded: 0, value: valueOf(program) });
        }
      }
    }
    if (found.length === 0) {
      if (a === 0) quick = kept.length === 0 && routes.length === 0 && expansionBudget >= QUICK_EXPANSIONS && count.yields * 4 + 3 < QUICK_EXPANSIONS;
      continue;
    }
    found.sort((p, q) => p.value - q.value || p.route.ticks - q.route.ticks || p.order - q.order);
    const picked: typeof found = [];
    for (const f of found) {
      if (picked.length >= keep) break;
      if (picked.some((p) => sameEnd(p.route, f.route, rv !== undefined, airAt(f.route)))) continue;
      picked.push(f);
    }
    kept = kept.concat(picked.map((f) => ({ route: f.route, ahead: Math.max(0, a), expanded: f.expanded, searcher, value: f.value })));
    groups++;

    const ta = source.course.thawAlong;
    if (a > 0 && ta !== undefined && ta[sections[k + a].to] > ta[sec.to]) continue;
    break;
  }
  if (groups > 1) {
    kept.sort((p, q) => p.value - q.value || p.route.ticks - q.route.ticks);
    const distinct: typeof kept = [];
    for (const c of kept) {
      if (distinct.length >= keep) break;
      if (distinct.some((d) => sameEnd(d.route, c.route, rv !== undefined, airAt(c.route)))) continue;
      distinct.push(c);
    }
    kept = distinct;
  }

  if (kept.length === 0 && proofs.length > 0) {
    proofs.sort((p, q) => p.value - q.value || p.route.ticks - q.route.ticks);
    for (const c of proofs) {
      if (kept.length >= keep) break;
      if (kept.some((d) => sameEnd(d.route, c.route, rv !== undefined, airAt(c.route)))) continue;
      kept.push(c);
    }
    quick = false;
  }
  const ms = performance.now() - t0;
  const cands: Solved[] = kept.map((c) => ({ route: c.route, goal: own, ahead: c.ahead, sim, expanded: c.expanded, ms, searcher: c.searcher }));
  return { cands, sim, quick, exhausted: cands.length === 0 && outOfStates };
}
