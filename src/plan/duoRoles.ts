import type { Collision } from "../core/collision.ts";
import { cargoTeeOf } from "./duoAuto.ts";
import { duoWorld, playTapes } from "./duoReplay.ts";
import type { DuoSolution, DuoStitched } from "./goresMap.ts";

export type DuoMainRole = "active" | "tee0" | "tee1";
export const DUO_MAIN_ROLE_DEFAULT: DuoMainRole = "active";

export const CARGO_MIN_ENDS = 2;
export const CARGO_DOMINANCE = 3;

export function duoMainRoleOf(raw: unknown): DuoMainRole | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return v === "active" || v === "tee0" || v === "tee1" ? v : null;
}

export function duoActiveTee(sol: Pick<DuoSolution, "died" | "sections">): { tee: 0 | 1; why: string } | null {
  if (sol.died !== undefined) {
    const cargo = sol.died.tee;
    return { tee: cargo === 0 ? 1 : 0, why: `tee ${cargo} dies as planned at tick ${sol.died.tick} (the cargo)` };
  }
  const ends = [0, 0];
  for (const s of sol.sections) {
    const c = cargoTeeOf(s.endState);
    if (c === 0 || c === 1) ends[c]++;
  }
  for (const cargo of [0, 1] as const) {
    const other = ends[1 - cargo];
    if (ends[cargo] >= CARGO_MIN_ENDS && ends[cargo] >= CARGO_DOMINANCE * other) {
      return { tee: cargo === 0 ? 1 : 0, why: `tee ${cargo} is the deep-frozen cargo at ${ends[cargo]} of ${sol.sections.length} section ends${other > 0 ? ` (tee ${1 - cargo} at ${other})` : ""}` };
    }
  }
  return null;
}

export function duoMainTee(sol: Pick<DuoSolution, "died" | "sections">, role: DuoMainRole = DUO_MAIN_ROLE_DEFAULT): { tee: 0 | 1; why: string } {
  if (role === "tee0") return { tee: 0, why: "the setting duoMainRole tee0" };
  if (role === "tee1") return { tee: 1, why: "the setting duoMainRole tee1" };
  const a = duoActiveTee(sol);
  if (a !== null) return { tee: a.tee, why: `the active tee: ${a.why}` };
  return { tee: 0, why: "the route has no active tee (no planned death, no cargo): tee 0, as before" };
}

export function duoTeeOf(mainTee: 0 | 1, second: boolean): 0 | 1 {
  return second ? (mainTee === 0 ? 1 : 0) : mainTee;
}

export function duoTeeByIds(own: number, mate: number): 0 | 1 | null {
  if (!Number.isInteger(own) || !Number.isInteger(mate) || own < 0 || mate < 0 || own === mate) return null;
  return own < mate ? 0 : 1;
}

export function fireOrderMatters(col: Collision, st: Pick<DuoStitched, "tapes" | "states" | "flags">): boolean {
  if (!bothFireSomeTick(st.tapes)) return false;
  const n = st.tapes[0].length;
  const S = st.states.length / (n + 1) / 2;
  const start = st.states.subarray(0, 2 * S);
  const other = playTapes(duoWorld(col, true), start, [st.tapes[0], st.tapes[1]], n, st.flags[0] ?? 0);
  if (sameStates(other, st.states)) return false;
  const own = playTapes(duoWorld(col), start, [st.tapes[0], st.tapes[1]], n, st.flags[0] ?? 0);
  return !sameStates(other, own);
}

export function bothFireSomeTick(tapes: readonly [readonly { fire: number }[], readonly { fire: number }[]]): boolean {
  const n = Math.min(tapes[0].length, tapes[1].length);
  for (let t = 0; t < n; t++) {
    const a = (tapes[0][t].fire | (t > 0 ? tapes[0][t - 1].fire : 0)) & 1;
    const b = (tapes[1][t].fire | (t > 0 ? tapes[1][t - 1].fire : 0)) & 1;
    if (a === 1 && b === 1) return true;
  }
  return false;
}

function sameStates(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(Number.isNaN(a[i]) && Number.isNaN(b[i]))) return false;
  return true;
}
