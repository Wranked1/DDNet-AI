import { emptyInput } from "../core/types.ts";
import { FLAT_DEEP_FROZEN } from "../core/world.ts";
import type { DuoSim } from "../core/wasmSim.ts";
import type { ExploreOpts } from "./duoExplore.ts";
import { loadJoint } from "./duoReplay.ts";
import type { DuoSolverOpts } from "./duoSolver.ts";
import type { DuoSolution } from "./goresMap.ts";

export type AutoRungName = "partner" | "explore" | "toss" | "cem" | "climb" | "helper-probe" | "ops-probe" | "helper" | "ops" | "hammerhit";

export type AutoStage = "suspect" | "carry" | "walled";

export type AutoNeed = "climb" | "freeze" | "wayRound" | "hammer" | "cargo" | "rest" | "dummy";

export type AutoKind = "explore" | "carry" | "climb" | "helper" | "hammer";

export type AutoCarryModes = { toss: boolean; land: boolean; cem: boolean };

export type AutoRung = { name: AutoRungName; stage: AutoStage; kind: AutoKind; ticks: number; explore: Partial<ExploreOpts>; window: number; needs: readonly AutoNeed[]; salt: number; carry?: AutoCarryModes; partner?: true };

export const AUTO_EXPLORE_TICKS = 10_000_000;
export const AUTO_OPS_TICKS = 40_000_000;
export const AUTO_HELPER_TICKS = 40_000_000;
export const AUTO_PROBE_TICKS = 5_000_000;
export const AUTO_PROBE_SALT = 0x7f4a7c15;
export const AUTO_OPS_WINDOW = 1200;

export const AUTO_PARTNER_TICKS = 5_000_000;
export const AUTO_PARTNER_SALT = 0x5f356495;

export const AUTO_OPS_EXPLORE: Partial<ExploreOpts> = { ops: true, frozenWait: true, classSelect: 1, opsCatchStuck: true };

export const AUTO_TOSS_MODES: AutoCarryModes = { toss: true, land: true, cem: false };
export const AUTO_CEM_MODES: AutoCarryModes = { toss: false, land: false, cem: true };

export const AUTO_LADDER: readonly AutoRung[] = [
  { name: "partner", stage: "suspect", kind: "explore", ticks: AUTO_PARTNER_TICKS, explore: {}, window: 0, needs: ["dummy"], salt: AUTO_PARTNER_SALT, partner: true },
  { name: "explore", stage: "suspect", kind: "explore", ticks: AUTO_EXPLORE_TICKS, explore: {}, window: 0, needs: [], salt: 0 },
  { name: "toss", stage: "carry", kind: "carry", ticks: 0, explore: {}, window: 0, needs: ["rest"], salt: 0, carry: AUTO_TOSS_MODES },
  { name: "cem", stage: "carry", kind: "carry", ticks: 0, explore: {}, window: 0, needs: ["cargo"], salt: 0, carry: AUTO_CEM_MODES },
  { name: "climb", stage: "walled", kind: "climb", ticks: 0, explore: {}, window: 0, needs: ["climb"], salt: 0 },
  { name: "helper-probe", stage: "walled", kind: "helper", ticks: AUTO_PROBE_TICKS, explore: {}, window: 0, needs: ["wayRound"], salt: AUTO_PROBE_SALT },
  { name: "ops-probe", stage: "walled", kind: "explore", ticks: AUTO_PROBE_TICKS, explore: AUTO_OPS_EXPLORE, window: AUTO_OPS_WINDOW, needs: ["freeze"], salt: AUTO_PROBE_SALT },
  { name: "helper", stage: "walled", kind: "helper", ticks: AUTO_HELPER_TICKS, explore: {}, window: 0, needs: ["wayRound"], salt: 0 },
  { name: "ops", stage: "walled", kind: "explore", ticks: AUTO_OPS_TICKS, explore: AUTO_OPS_EXPLORE, window: AUTO_OPS_WINDOW, needs: ["freeze"], salt: 0 },
  { name: "hammerhit", stage: "walled", kind: "hammer", ticks: 0, explore: {}, window: 0, needs: ["hammer"], salt: 0 },
];
export const AUTO_STAGES: readonly AutoStage[] = ["suspect", "carry", "walled"];

export const AUTO_WHY: Record<AutoNeed, string> = {
  climb: "the climb is switched off",
  freeze: "no freeze within the rope's reach of the section's path, no tee starts frozen and no laser or crazy bullet on the map",
  wayRound: "no way round the section's stretch for a tee at its start",
  hammer: "no place for the hammerhit pass: no freeze near the path, the joint search off, the pass made already, or a half of a cut",
  cargo: "no carry: no tee deep-frozen with a free partner at the level's start (or its carrier has the partner keys)",
  rest: "no rest for the cargo to aim at: no ledge section of the carry cut, no rest past the gate",
  dummy: "the dummy is not free to act: a tee is deep-frozen cargo at the level's start",
};

export type AutoFacts = { stage: AutoStage; done: (name: AutoRungName) => boolean; count: (name: AutoRungName) => number; starts: number; has: (need: AutoNeed) => boolean; passed?: (name: AutoRungName) => boolean };

export type AutoPick = { rung: AutoRung | null; skipped: { name: AutoRungName; why: string; deferred?: true }[] };

export const AUTO_DEFERRED_NEEDS: readonly AutoNeed[] = ["freeze"];

export function nextRung(f: AutoFacts, ladder: readonly AutoRung[] = AUTO_LADDER): AutoPick {
  const skipped: AutoPick["skipped"] = [];
  const passed = f.passed ?? (() => false);
  for (const rung of ladder) {
    if (rung.stage !== f.stage || f.done(rung.name) || passed(rung.name)) continue;
    const n = f.count(rung.name);
    if (n >= f.starts) {
      skipped.push({ name: rung.name, why: `made ${n} time${n === 1 ? "" : "s"} on this range already` });
      continue;
    }
    const miss = rung.needs.filter((need) => !f.has(need));
    if (miss.length > 0) {
      skipped.push({ name: rung.name, why: AUTO_WHY[miss[0]], ...(miss.every((need) => AUTO_DEFERRED_NEEDS.includes(need)) ? { deferred: true as const } : {}) });
      continue;
    }
    return { rung, skipped };
  }
  for (const rung of ladder) {
    if (rung.stage !== f.stage || f.done(rung.name) || f.count(rung.name) >= f.starts) continue;
    const miss = rung.needs.filter((need) => !f.has(need));
    if (miss.length > 0 && miss.every((need) => AUTO_DEFERRED_NEEDS.includes(need)) && (passed(rung.name) || skipped.some((x) => x.name === rung.name && x.deferred === true))) return { rung, skipped };
  }
  return { rung: null, skipped };
}

export function rungTicks(rung: AutoRung, scale: number): number {
  return rung.ticks <= 0 ? 0 : Math.max(1, Math.round(rung.ticks * scale));
}

export function autoOptions(given: Partial<DuoSolverOpts>): Partial<DuoSolverOpts> {
  if (given.auto !== true) return given;
  return { ...given, climb: given.climb ?? true, explore: false, exploreEarly: false, helper: false, cem: false, land: false, toss: false, carryCut: given.carryCut ?? true, cemRest: given.cemRest ?? true, exploreOpts: { wasm: true, ...given.exploreOpts } };
}

export const AUTO_DUMMY_CATEGORY = "dummy";
export function autoDummy(given: Partial<DuoSolverOpts>): boolean {
  return given.category === AUTO_DUMMY_CATEGORY;
}

export const AUTO_PARTNER_TEE = 1;
export function autoPartnerTee(resume: DuoSolution | null): number {
  const t = resume === null || resume.sections.length === 0 ? -1 : cargoTeeOf(resume.sections[resume.sections.length - 1].endState);
  return t >= 0 ? t : AUTO_PARTNER_TEE;
}

export function cargoTeeOf(J: Float64Array): number {
  if (J.length === 0 || J.length % 2 !== 0) return -1;
  const S = J.length / 2;
  const deep = [0, 1].filter((i) => J[i * S + FLAT_DEEP_FROZEN] === 1);
  return deep.length === 1 ? deep[0] : -1;
}

export type AutoTally = Record<AutoRungName, { runs: number; ticks: number; found: number; skipped: number }>;
export function newAutoTally(): AutoTally {
  const one = (): AutoTally[AutoRungName] => ({ runs: 0, ticks: 0, found: 0, skipped: 0 });
  return { partner: one(), explore: one(), toss: one(), cem: one(), climb: one(), "helper-probe": one(), "ops-probe": one(), helper: one(), ops: one(), hammerhit: one() };
}

export type AutoEnded = { idx: number; from: number; to: number; rung: AutoRungName };

export function autoTallyText(tally: AutoTally, ended: readonly Pick<AutoEnded, "rung">[], doomed = 0, ladder: readonly AutoRung[] = AUTO_LADDER): string {
  const rungs = ladder
    .map((r) => {
      const t = tally[r.name];
      return `${r.name} ${ended.filter((e) => e.rung === r.name).length}/${t.runs} ${(t.ticks / 1e6).toFixed(2)}M${t.skipped > 0 ? ` skipped ${t.skipped}` : ""}`;
    })
    .join(", ");
  return doomed > 0 ? `${rungs}, doomed starts ${doomed}` : rungs;
}

export const AUTO_DOOM_TICKS = 300;

export function doomedStart(sim: DuoSim, J: Float64Array, flags: number, maxTicks = AUTO_DOOM_TICKS): { doomed: boolean; ticks: number; tee: number } {
  loadJoint(sim, J, 0, flags);
  const idle = emptyInput();
  if (!sim.isAlive(0) || !sim.isAlive(1)) return { doomed: false, ticks: 0, tee: -1 };
  for (let t = 0; t < maxTicks; t++) {
    if (!(sim.freezeTicksOf(0) > 0 && sim.freezeTicksOf(1) > 0)) return { doomed: false, ticks: t, tee: -1 };
    sim.setInput(0, idle);
    sim.setInput(1, idle);
    sim.step();
    for (let i = 0; i < 2; i++) if (!sim.isAlive(i)) return { doomed: true, ticks: t + 1, tee: i };
  }
  return { doomed: false, ticks: maxTicks, tee: -1 };
}

export function autoEndedText(ended: readonly AutoEnded[]): string {
  return ended.length === 0 ? "none" : ended.map((e) => `s${e.idx} ${e.from}-${e.to} ${e.rung}`).join(", ");
}
