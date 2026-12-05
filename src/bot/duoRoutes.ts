import { fileURLToPath } from "node:url";
import type { Collision } from "../core/collision.ts";
import { duoMismatch, mapKeyOf } from "../plan/goresMap.ts";
import type { CourseSource, DuoSolution } from "../plan/goresMap.ts";
import { loadDuo } from "./goresStore.ts";

export const SHIPPED_DUO_DIR = fileURLToPath(new URL("../plan/duoRoutes/", import.meta.url));

export type DuoRouteFrom = "routes" | "shipped";

export function duoRouteFor(dir: string | null, col: Collision, source: CourseSource, shipped = SHIPPED_DUO_DIR, lookup?: (load: (key: string) => DuoSolution | null) => DuoSolution | null): { sol: DuoSolution; from: DuoRouteFrom } | null {
  const key = mapKeyOf(col, null, "duo");
  const fits = (s: DuoSolution | null): DuoSolution | null => (s !== null && duoMismatch(s, source) === null ? s : null);
  const of = (d: string): DuoSolution | null => fits(loadDuo(d, key, col));
  const own = dir === null ? null : lookup !== undefined ? fits(lookup((k) => loadDuo(dir, k, col))) : of(dir);
  if (own !== null && own.complete) return { sol: own, from: "routes" };
  const ship = of(shipped);
  if (ship !== null && ship.complete) return { sol: ship, from: "shipped" };
  return own !== null ? { sol: own, from: "routes" } : null;
}
