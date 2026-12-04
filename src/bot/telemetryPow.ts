import { createHash } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import { leadingZeroBits } from "./telemetrySchema.ts";

export function solvePow(c: string, bits: number, maxMs = 120_000, clock: () => number = Date.now): string | null {
  const base = createHash("sha256").update(`${c}:`);
  const t0 = clock();
  for (let n = 0; n < Number.MAX_SAFE_INTEGER; n++) {
    if (leadingZeroBits(base.copy().update(String(n)).digest()) >= bits) return String(n);
    if ((n & 0xffff) === 0xffff && clock() - t0 > maxMs) return null;
  }
  return null;
}

const data = workerData as { telemetryPow?: boolean; c?: string; bits?: number; maxMs?: number } | null;
if (parentPort !== null && data !== null && data.telemetryPow === true && typeof data.c === "string" && typeof data.bits === "number") {
  parentPort.postMessage({ n: solvePow(data.c, data.bits, data.maxMs) });
}
