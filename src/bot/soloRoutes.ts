import { fileURLToPath } from "node:url";
import type { Collision } from "../core/collision.ts";
import { float32, setFloat32 } from "../core/float.ts";
import { clockBaseMismatch, solutionMismatch } from "../plan/goresMap.ts";
import type { CourseSource, MapSolution } from "../plan/goresMap.ts";
import { SHIPPED_LIMITS, verifyPack } from "../plan/goresPack.ts";
import { loadSolution } from "./goresStore.ts";

export const SHIPPED_SOLO_DIR = fileURLToPath(new URL("../plan/soloRoutes/", import.meta.url));

export function shippedSoloRoute(col: Collision, source: CourseSource, key: string, dir = SHIPPED_SOLO_DIR): { sol: MapSolution } | { why: string } | null {
  const file = loadSolution(dir, key);
  if (file === null) return null;
  if (!file.complete) return { why: "not a complete route" };
  const misfit = solutionMismatch(file, source) ?? clockBaseMismatch(file, col);
  if (misfit !== null) return { why: misfit };
  const was = float32;
  setFloat32(true);
  try {
    const v = verifyPack(col, file, source, SHIPPED_LIMITS);
    if (!v.ok) return { why: `section ${v.firstBadSection}: ${v.why}` };
    if (!v.sol.complete) return { why: "the replay does not reach the finish" };
    return { sol: v.sol };
  } finally {
    setFloat32(was);
  }
}

export type SoloRouteFrom = "routes" | "shipped";

export function soloRouteFor(own: MapSolution | null, shipped: () => MapSolution | null): { sol: MapSolution; from: SoloRouteFrom } | null {
  if (own !== null && own.complete) return { sol: own, from: "routes" };
  const ship = shipped();
  if (ship !== null) return { sol: ship, from: "shipped" };
  return own !== null ? { sol: own, from: "routes" } : null;
}
