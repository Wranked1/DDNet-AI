import type { Collision } from "../core/collision.ts";
import { FLAT_FREEZE_LEFT, FLAT_POS_X, FLAT_POS_Y, FLAT_VEL_X, FLAT_VEL_Y } from "../core/world.ts";
import { ARM_FLAG, FIRE_FLAG, MACRO_ROOT, PathSearcher, fieldZeroAt, fireHeldAt, frozenPassOn, goalReached, particleStarts } from "./pathfind.ts";
import type { PathGoal, PathSearchOpts, Route } from "./pathfind.ts";
import { sectionGoal } from "./goresCourse.ts";
import type { Course, Section } from "./goresCourse.ts";

const TILE = 32;

export const COPY_NUDGE_PX = 2;

export type SolveOpts = { search: Partial<PathSearchOpts>; lookahead: number; fieldV?: number };

export type Solved = {

  route: Route | null;

  goal: PathGoal;

  ahead: number;

  sim: number;
  expanded: number;
  ms: number;

  searcher: PathSearcher | null;

  whole?: { codes: number[]; edgeTicks: number[] };
};

export function cutRoute(route: Route, t: number): Route {
  const codes: number[] = [];
  const edgeTicks: number[] = [];
  let at = 0;
  for (let e = 0; e < route.codes.length && at < t; e++) {
    codes.push(route.codes[e]);
    edgeTicks.push(Math.min(route.edgeTicks[e], t - at));
    at += route.edgeTicks[e];
  }
  let freezes = 0;
  const S = route.stride;
  for (let i = 1; i <= t; i++) if (route.states[i * S + FLAT_FREEZE_LEFT] > 0 && route.states[(i - 1) * S + FLAT_FREEZE_LEFT] <= 0) freezes++;
  return { ...route, ticks: t, codes, edgeTicks, inputs: route.inputs.slice(0, t), states: route.states.slice(0, (t + 1) * S), freezes };
}

export function firstCrossing(col: Collision, goal: PathGoal, route: Route, live: Uint8Array | null = null): number {
  const st = route.states;
  const S = route.stride;
  const busy = shotTicks(route);
  const fp = frozenPassOn();
  let passed = false;
  for (let t = 1; t <= route.ticks; t++) {
    const o = t * S;
    const frozen = st[o + FLAT_FREEZE_LEFT] > 0;
    if (fp && frozen && !passed && goalReached(col, goal, st[o + FLAT_POS_X], st[o + FLAT_POS_Y], st[o + FLAT_VEL_X], false, st[o + FLAT_VEL_Y])) passed = true;

    if (busy !== null && busy[t] === 1) continue;
    if (live !== null && live[t] === 1) continue;
    if (goalReached(col, goal, st[o + FLAT_POS_X], st[o + FLAT_POS_Y], st[o + FLAT_VEL_X], frozen, st[o + FLAT_VEL_Y])) return t;
    if (passed && !frozen) {
      if (fieldZeroAt(col, goal, st[o + FLAT_POS_X], st[o + FLAT_POS_Y])) return t;
      passed = false;
    }
  }
  return -1;
}

export function shotTicks(route: Route): Uint8Array | null {
  if (!route.codes.some((c) => c >= 0 && (c & (FIRE_FLAG | ARM_FLAG)) !== 0)) return null;
  const busy = new Uint8Array(route.ticks + 1);
  let at = 0;
  for (let e = 0; e < route.codes.length; e++) {
    const c = route.codes[e];
    if (c >= 0 && (c & FIRE_FLAG) !== 0) {
      const end = at + route.edgeTicks[e] - (fireHeldAt(c, route.edgeTicks[e] - 1) ? 0 : 1);
      for (let t = at + 1; t <= end && t <= route.ticks; t++) busy[t] = 1;
    }
    if (c >= 0 && (c & ARM_FLAG) !== 0 && at + 1 <= route.ticks) busy[at + 1] = 1;
    at += route.edgeTicks[e];
  }
  return busy;
}

export function solveSection(col: Collision, course: Course, sections: readonly Section[], k: number, start: Float64Array, kinds: Uint8Array, o: SolveOpts): Solved {
  const sec = sections[k];
  const own = sectionGoal(col, course, sec, kinds, o.fieldV);
  const tx = Math.floor(start[FLAT_POS_X] / TILE);
  const ty = Math.floor(start[FLAT_POS_Y] / TILE);

  const search = sec.tele === true ? { ...o.search, gores: false, pickups: true } : o.search;
  const P = search.particles ?? 1;
  const starts = P > 1 ? particleStarts(col, start, P, COPY_NUDGE_PX) : start;

  let reach = 0;
  while (sec.tele !== true && reach < o.lookahead && k + reach + 1 < sections.length && sections[k + reach + 1].from === sections[k + reach].to && sections[k + reach + 1].tele !== true) reach++;
  const out: Solved = { route: null, goal: own, ahead: -1, sim: 0, expanded: 0, ms: 0, searcher: null };
  const t0 = performance.now();
  for (let a = reach; a >= 0; a--) {
    const goal = a === 0 ? own : sectionGoal(col, course, sections[k + a], kinds, o.fieldV);
    const searcher = new PathSearcher(col, goal, search, { tx, ty });
    const route = searcher.search(starts, MACRO_ROOT);
    out.sim += searcher.simTicks;
    if (route === null) continue;
    const cut = a === 0 ? route.ticks : firstCrossing(col, own, route);
    if (cut < 0) continue;
    out.route = a === 0 ? route : cutRoute(route, cut);
    out.ahead = a;
    out.expanded = route.expanded;
    out.searcher = searcher;
    break;
  }
  out.ms = performance.now() - t0;
  return out;
}
