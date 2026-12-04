import { fileURLToPath } from "node:url";
import type { Collision } from "../core/collision.ts";
import { duoMismatch, mapKeyOf } from "../plan/goresMap.ts";
import type { CourseSource, DuoSolution } from "../plan/goresMap.ts";
import { loadDuo } from "./goresStore.ts";

export const SHIPPED_DUO_DIR = fileURLToPath(new URL("../plan/duoRoutes/", import.meta.url));

export type DuoRouteFrom = "routes" | "shipped";

export function duoRouteFor(dir: string | null, col: Collision, source: CourseSource, shipped = SHIPPED_DUO_DIR): { sol: DuoSolution; from: DuoRouteFrom } | null {
  const key = mapKeyOf(col, null, "duo");
  const of = (d: string): DuoSolution | null => {
    const s = loadDuo(d, key, col);
    return s !== null && duoMismatch(s, source) === null ? s : null;
  };
  const own = dir === null ? null : of(dir);
  if (own !== null && own.complete) return { sol: own, from: "routes" };
  const ship = of(shipped);
  if (ship !== null && ship.complete) return { sol: ship, from: "shipped" };
  return own !== null ? { sol: own, from: "routes" } : null;
}
