import type { Collision } from "../core/collision.ts";
import { clockDependent, clockworkFull, clockworkOf, setClockBase } from "../core/clockwork.ts";
import { clockPeriodOf } from "../core/liveClock.ts";
import { FLAT_TICK, SimWorld, flatStrideOf } from "../core/world.ts";
import type { MapSolution, Stitched } from "./goresMap.ts";

export const CLOCK_EVERY_MAX_REPLAYS = 600;

export type ClockEvery = { every: number; period: number; replays: number };

function offAt(col: Collision, tape: Stitched, base: number, S: number, f: Float64Array): number {
  setClockBase(col, base);
  const w = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
  w.addTee(0, { x: 0, y: 0 });
  w.loadFlat(0, tape.states, 0, S);
  for (let k = 0; k < tape.inputs.length; k++) {
    w.setInput(0, tape.inputs[k]);
    w.step();
    w.saveFlat(0, f, 0, S);
    const o = (k + 1) * S;
    for (let i = 0; i < S; i++) if (f[i] !== tape.states[o + i]) return k + 1;
  }
  return -1;
}

export function routeClockEvery(col: Collision, sol: Pick<MapSolution, "clockBase" | "clockOut">, tape: Stitched, budget = CLOCK_EVERY_MAX_REPLAYS, between?: () => void): ClockEvery | null {
  const clock = clockworkOf(col);
  if (clock === null || !clockworkFull || !clockDependent(col) || sol.clockOut === true || sol.clockBase === undefined) return null;
  const p = clockPeriodOf(col);
  if (p.kind !== "periodic" || tape.inputs.length === 0) return null;
  const S = flatStrideOf(col);
  const base = sol.clockBase;
  if (base + tape.states[FLAT_TICK] < p.from) return null;
  const kept = clock.base;
  const f = new Float64Array(S);
  let replays = 0;
  try {
    replays++;
    if (offAt(col, tape, base, S, f) >= 0) return null;
    setClockBase(col, kept);
    between?.();
    for (let d = 1; d < p.period; d++) {
      if (p.period % d !== 0) continue;
      const n = p.period / d - 1;
      if (replays + n > budget) continue;
      let all = true;
      for (let k = 1; k <= n && all; k++) {
        replays++;
        all = offAt(col, tape, base + k * d, S, f) < 0;

        setClockBase(col, kept);
        between?.();
      }
      if (all) return { every: d, period: p.period, replays };

      if (replays >= budget) break;
    }
    return null;
  } finally {
    setClockBase(col, kept);
  }
}
