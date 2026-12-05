import { fileURLToPath } from "node:url";
import type { Collision } from "../core/collision.ts";
import { float32, setFloat32 } from "../core/float.ts";
import { clockBaseMismatch, shotsRefusal, solutionMismatch, solutionRecipe } from "../plan/goresMap.ts";
import type { CourseRecipe, CourseSource, MapSolution } from "../plan/goresMap.ts";
import { SHIPPED_LIMITS, verifyPack } from "../plan/goresPack.ts";
import { loadSolution } from "./goresStore.ts";

export const SHIPPED_SOLO_DIR = fileURLToPath(new URL("../plan/soloRoutes/", import.meta.url));

export function shippedSoloRoute(col: Collision, source: CourseSource, key: string, dir = SHIPPED_SOLO_DIR, read: (dir: string, key: string) => MapSolution | null = loadSolution): { sol: MapSolution } | { why: string } | null {
  const file = read(dir, key);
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

export type SoloRecipe = { flags: CourseRecipe; whole: boolean };
export function soloRecipeOf<F extends Pick<MapSolution, "complete" | "recipe" | "touch">>(files: readonly [own: F | null, shipped: F | null], tiles: number, unfit: (s: F) => string | null = () => null): SoloRecipe | null {
  const read = files.map((s): { complete: boolean; recipe: SoloRecipe | null } | null => {
    if (s === null || unfit(s) !== null) return null;
    const recipe = solutionRecipe(s, tiles);
    return recipe !== null && "why" in recipe ? null : { complete: s.complete, recipe };
  });
  const pick = read.find((r) => r !== null && r.complete) ?? read[0] ?? null;
  return pick === null ? null : pick.recipe;
}

export function soloFileUnfit(s: Pick<MapSolution, "clockBase" | "sections" | "shots">, col: Collision): string | null {
  return clockBaseMismatch(s, col) ?? shotsRefusal(s);
}

export type SoloRouteFrom = "routes" | "shipped";

export function soloRouteFor(own: MapSolution | null, shipped: () => MapSolution | null): { sol: MapSolution; from: SoloRouteFrom } | null {
  if (own !== null && own.complete) return { sol: own, from: "routes" };
  const ship = shipped();
  if (ship !== null) return { sol: ship, from: "shipped" };
  return own !== null ? { sol: own, from: "routes" } : null;
}
