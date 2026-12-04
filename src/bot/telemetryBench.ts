import { parentPort, workerData } from "node:worker_threads";
import { SimWorld } from "../core/world.ts";
import { emptyInput } from "../core/types.ts";
import { makeArena } from "../env/arena.ts";
import { scriptedAction } from "../env/scripted.ts";
import { Rng } from "../nn/rng.ts";

export function simTicksPerSecond(ms = 300): number {
  const arena = makeArena(new Rng(4));
  const world = new SimWorld(arena.collision);
  world.addTee(1, arena.spawns[0]);
  world.addTee(2, arena.spawns[1]);
  const rng = new Rng(5);
  let a = emptyInput();
  let b = emptyInput();
  const step = (i: number): void => {
    if (i % 2 === 0) {
      a = scriptedAction(world, 1, 2, a, rng);
      b = scriptedAction(world, 2, 1, b, rng);
      world.setInput(1, a);
      world.setInput(2, b);
    }
    world.step();
  };
  for (let i = 0; i < 2000; i++) step(i);
  let n = 0;
  const t0 = performance.now();
  let t = t0;
  while (t - t0 < ms) {
    for (let i = 0; i < 500; i++) step(n++);
    t = performance.now();
  }
  return Math.round((n * 1000) / Math.max(1, t - t0));
}

if (parentPort !== null && workerData !== null && typeof workerData === "object" && (workerData as { telemetryBench?: unknown }).telemetryBench === true) {
  let tps = 0;
  try {
    tps = simTicksPerSecond();
  } catch {
    tps = 0;
  }
  parentPort.postMessage({ tps });
}
