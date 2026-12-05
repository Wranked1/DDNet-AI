import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { FLAT_STRIDE, MAX_FLAT_STRIDE, flatStrideOf } from "../core/world.ts";
import type { Collision } from "../core/collision.ts";
import { WALK_OFF_MAX_TICKS, spawnPointsOf } from "../plan/duoStart.ts";
import { MAX_CLOCK_BASE, clockworkOf, setClockBase } from "../core/clockwork.ts";
import { DUO_DEATH_VERSION, DUO_SOLUTION_VERSION, DUO_TAPE_VERSION, DUO_WALKOFF_VERSION, PHYSICS_VERSION, TAPE_RUN_KEYS, duoVersionOf, POLISH_PASSES, SOLUTION_VERSION, MAX_DUO_ROUTE_TICKS, MAX_SECTION_TICKS, duoStitch, isPreNinjaRoute, sectionsWithStates } from "../plan/goresMap.ts";
import type { DuoSection, DuoSolution, MapSolution, SolvedSection } from "../plan/goresMap.ts";
import { writeJsonAtomic } from "./atomicWrite.ts";

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const INPUT_KEYS = ["direction", "targetX", "targetY", "jump", "fire", "hook", "playerFlags", "wantedWeapon", "nextWeapon", "prevWeapon"] as const;
const KEY_OK = /^[A-Za-z0-9_.-]{1,120}$/;

const f64Out = (_key: string, value: unknown): unknown => (value instanceof Float64Array ? { f64: Array.from(value) } : value);

export function encodeSolution(sol: MapSolution): string {
  return JSON.stringify(sol, f64Out);
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isInt = (x: unknown): x is number => isNum(x) && Number.isInteger(x);
const isIdx = (x: unknown): x is number => isInt(x) && x >= 0;
const isArr = (x: unknown): x is unknown[] => Array.isArray(x);
const isState = (x: unknown): x is Float64Array => x instanceof Float64Array && x.length >= FLAT_STRIDE && x.length <= MAX_FLAT_STRIDE && x.every(Number.isFinite);

const isInput = (x: unknown): boolean => typeof x === "object" && x !== null && INPUT_KEYS.every((k) => isInt((x as Record<string, unknown>)[k]));

function validSection(s: unknown, position: number): s is SolvedSection {
  if (typeof s !== "object" || s === null) return false;
  const o = s as Record<string, unknown>;
  return (
    o.idx === position &&
    isIdx(o.from) &&
    isIdx(o.to) &&
    o.from <= o.to &&
    isState(o.startState) &&
    isState(o.endState) &&
    isArr(o.codes) &&
    o.codes.every(isInt) &&
    isArr(o.edgeTicks) &&
    isIdx(o.ticks) &&
    o.ticks <= MAX_SECTION_TICKS &&

    o.edgeTicks.every((e) => isIdx(e) && e <= (o.ticks as number)) &&
    o.codes.length === o.edgeTicks.length &&
    isArr(o.inputs) &&
    o.inputs.length === o.ticks &&
    o.inputs.every(isInput) &&
    isNum(o.ahead) &&
    isNum(o.copiesHeld) &&

    o.copiesHeld >= 0 &&
    o.copiesHeld <= 1 &&
    (o.tele === undefined || o.tele === true)
  );
}

export function decodeSolution(text: string): MapSolution | null {
  try {
    return solutionOf(parseF64(text));
  } catch {
    return null;
  }
}

function parseF64(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown) => {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const keys = Object.keys(value);
      const f64 = (value as { f64?: unknown }).f64;

      if (keys.length === 1 && keys[0] === "f64" && isArr(f64) && f64.every((v) => typeof v === "number" && Number.isFinite(v))) return Float64Array.from(f64 as number[]);
    }
    return value;
  });
}

function solutionOf(raw: unknown): MapSolution | null {
  try {
    if (typeof raw !== "object" || raw === null) return null;
    const o = raw as Record<string, unknown>;
    if (o.version !== SOLUTION_VERSION || o.physicsVersion !== PHYSICS_VERSION) return null;
    if (typeof o.key !== "string" || !isNum(o.cutEvery) || !isArr(o.sections)) return null;
    if (!o.sections.every((sec, i) => validSection(sec, i))) return null;
    if (o.solvedPrefix !== o.sections.length || !isIdx(o.total) || o.total < o.solvedPrefix) return null;
    if (typeof o.complete !== "boolean" || !isNum(o.bestTicks) || !isNum(o.attempts)) return null;

    if (o.polish !== undefined && !isIdx(o.polish)) return null;

    if (o.shots !== undefined && !isIdx(o.shots)) return null;

    if (o.clockBase !== undefined && !(isIdx(o.clockBase) && o.clockBase <= MAX_CLOCK_BASE)) return null;

    if (o.clockOut !== undefined && typeof o.clockOut !== "boolean") return null;

    if (o.clockEvery !== undefined && !(isIdx(o.clockEvery) && o.clockEvery >= 1)) return null;
    return raw as MapSolution;
  } catch {
    return null;
  }
}

export function solutionWrittenMs(dir: string, key: string): number | null {
  try {
    if (!KEY_OK.test(key)) return null;
    const file = join(dir, `${key}.json`);
    return existsSync(file) ? statSync(file).mtimeMs : null;
  } catch {
    return null;
  }
}

export function loadSolution(dir: string, key: string): MapSolution | null {
  try {
    if (!KEY_OK.test(key)) return null;
    const file = join(dir, `${key}.json`);
    if (!existsSync(file) || statSync(file).size > MAX_FILE_BYTES) return null;
    const sol = decodeSolution(readFileSync(file, "utf8"));
    return sol !== null && sol.key === key ? sol : null;
  } catch {
    return null;
  }
}

export function saveSolution(dir: string, key: string, sol: MapSolution): boolean {
  try {
    if (!KEY_OK.test(key)) return false;
    mkdirSync(dir, { recursive: true });
    writeJsonAtomic(join(dir, `${key}.json`), encodeSolution(sol));
    return true;
  } catch {
    return false;
  }
}

export function encodeDuo(sol: DuoSolution): string {
  return JSON.stringify({ ...sol, sections: sol.sections.map(({ inputs: _inputs, ...rest }) => rest) }, f64Out);
}

const isCode = (x: unknown): x is number => isInt(x) && (x === -1 || (x >= 0 && x < 4096));
const isCodes = (x: unknown): x is number[] => isArr(x) && x.length <= MAX_SECTION_TICKS && x.every(isCode);
const isTicks = (x: unknown): x is number[] => isArr(x) && x.length <= MAX_SECTION_TICKS && x.every((t) => isIdx(t) && t <= MAX_SECTION_TICKS);
const sum = (a: readonly number[]): number => a.reduce((p, q) => p + q, 0);

const MAX_SPLITS = 4096;

const isDuoState = (x: unknown): x is Float64Array => x instanceof Float64Array && x.length % 2 === 0 && isState(x.subarray(0, x.length / 2)) && x.every(Number.isFinite);
const isProgram = (p: unknown): boolean => {
  if (typeof p !== "object" || p === null) return false;
  const o = p as Record<string, unknown>;
  return isIdx(o.wait) && o.wait <= MAX_SECTION_TICKS && isCodes(o.codes) && isTicks(o.edgeTicks) && o.codes.length === o.edgeTicks.length && sum(o.edgeTicks) <= MAX_SECTION_TICKS;
};

const MAX_TAPE_AIM = 1_000_000;

const isTapeRuns = (x: unknown, ticks: number): boolean => {
  if (!isArr(x) || x.length > MAX_SECTION_TICKS) return false;
  let n = 0;
  for (const r of x) {
    if (!isArr(r) || r.length !== 1 + TAPE_RUN_KEYS.length || !r.every((v) => Number.isInteger(v))) return false;
    const [t, dir, jump, hook, tx, ty, fire, ww] = r as number[];
    if (!(t >= 1 && dir >= -1 && dir <= 1 && (jump === 0 || jump === 1) && (hook === 0 || hook === 1) && (fire === 0 || fire === 1) && ww >= 0 && ww <= 6 && Math.abs(tx) <= MAX_TAPE_AIM && Math.abs(ty) <= MAX_TAPE_AIM)) return false;
    n += t;
  }
  return n === ticks;
};

function validDuoSection(s: unknown, position: number): s is Omit<DuoSection, "inputs"> {
  if (typeof s !== "object" || s === null) return false;
  const o = s as Record<string, unknown>;
  if (!(o.idx === position && isIdx(o.from) && isIdx(o.to) && o.from <= o.to && isDuoState(o.startState) && isDuoState(o.endState) && o.startState.length === o.endState.length)) return false;
  if (!(isIdx(o.ticks) && o.ticks <= MAX_SECTION_TICKS && isArr(o.metAt) && o.metAt.length === 2 && o.metAt.every((m) => isIdx(m) && m <= (o.ticks as number)))) return false;
  if (o.mode === "joint") {
    const j = o.joint as { codes?: unknown; stepTicks?: unknown } | undefined;
    return o.solo === undefined && o.tape === undefined && typeof j === "object" && j !== null && isArr(j.codes) && j.codes.length === 2 && isCodes(j.codes[0]) && isCodes(j.codes[1]) && j.codes[0].length === j.codes[1].length && isTicks(j.stepTicks) && j.stepTicks.length === j.codes[0].length;
  }
  if (o.mode === "tape") {
    const tp = o.tape as { runs?: unknown } | undefined;
    return o.solo === undefined && o.joint === undefined && typeof tp === "object" && tp !== null && isArr(tp.runs) && tp.runs.length === 2 && isTapeRuns(tp.runs[0], o.ticks as number) && isTapeRuns(tp.runs[1], o.ticks as number);
  }

  if (o.mode === "solo" || o.mode === "seq") return o.joint === undefined && o.tape === undefined && isArr(o.solo) && o.solo.length === 2 && o.solo.every(isProgram) && (o.solo[0] as { wait: number }).wait === 0 && (o.mode === "seq" || (o.solo[1] as { wait: number }).wait === 0);
  return false;
}

export function decodeDuo(text: string, col: Collision): DuoSolution | null {
  try {
    const raw = parseF64(text);
    if (typeof raw !== "object" || raw === null) return null;
    const o = raw as Record<string, unknown>;
    if (o.kind !== "duo" || (o.version !== DUO_SOLUTION_VERSION && o.version !== DUO_DEATH_VERSION && o.version !== DUO_TAPE_VERSION && o.version !== DUO_WALKOFF_VERSION) || o.physicsVersion !== PHYSICS_VERSION || o.order !== "tee1First") return null;
    if (typeof o.key !== "string" || typeof o.courseHash !== "string" || !isNum(o.cutEvery) || !isArr(o.sections)) return null;
    if (!o.sections.every((sec, i) => validDuoSection(sec, i))) return null;

    if ((o.sections as { ticks: number }[]).reduce((a, sec) => a + sec.ticks, 0) > MAX_DUO_ROUTE_TICKS) return null;
    if (o.solvedPrefix !== o.sections.length || !isIdx(o.total) || o.total < o.solvedPrefix) return null;
    if (typeof o.complete !== "boolean" || !isNum(o.bestTicks) || !isNum(o.attempts)) return null;
    if (o.polish !== undefined && !isIdx(o.polish)) return null;
    if (o.splits !== undefined && !(isArr(o.splits) && o.splits.length <= MAX_SPLITS && o.splits.every(isIdx))) return null;

    const total = (o.sections as { ticks: number }[]).reduce((a, sec) => a + sec.ticks, 0);
    const died = o.died as { tee?: unknown; tick?: unknown } | undefined;

    if (o.version !== duoVersionOf(o.sections as { mode: DuoSection["mode"] }[], died, o.walkOff)) return null;
    if (died !== undefined && !(typeof died === "object" && died !== null && (died.tee === 0 || died.tee === 1) && isIdx(died.tick) && died.tick >= 1 && died.tick <= total)) return null;
    if (o.startFlags !== undefined && !(isIdx(o.startFlags) && o.startFlags > 0 && o.startFlags < 64)) return null;

    const cp = o.cutPrint as { cut?: unknown; shapers?: unknown; plan?: unknown } | undefined;
    const isHex = (x: unknown): boolean => typeof x === "string" && /^[0-9a-f]{8}$/.test(x);
    if (cp !== undefined && !(typeof cp === "object" && cp !== null && isHex(cp.cut) && isArr(cp.shapers) && cp.shapers.length <= 32 && cp.shapers.every((x) => typeof x === "string" && /^[a-zA-Z]{1,32}$/.test(x)) && (cp.plan === undefined || isHex(cp.plan)) && Object.keys(cp).every((k) => k === "cut" || k === "shapers" || k === "plan"))) return null;

    const wo = o.walkOff as { spawn?: { x?: unknown; y?: unknown }; dir?: unknown; ticks?: unknown } | undefined;
    if (wo !== undefined && !(typeof wo === "object" && wo !== null && typeof wo.spawn === "object" && wo.spawn !== null && isIdx(wo.spawn.x) && isIdx(wo.spawn.y) && (wo.dir === 1 || wo.dir === -1) && isIdx(wo.ticks) && wo.ticks >= 2 && wo.ticks <= WALK_OFF_MAX_TICKS && wo.ticks % 2 === 0 && Object.keys(wo).length === 3 && Object.keys(wo.spawn).length === 2)) return null;
    if (wo !== undefined && !spawnPointsOf(col).some((p) => p.x === (wo.spawn as { x: number }).x && p.y === (wo.spawn as { y: number }).y)) return null;
    if (o.clockBase !== undefined && !(isIdx(o.clockBase) && o.clockBase <= MAX_CLOCK_BASE)) return null;
    const sol = { ...o, sections: (o.sections as Omit<DuoSection, "inputs">[]).map((sec) => ({ ...sec, inputs: [[], []] })) } as unknown as DuoSolution;

    const clock = clockworkOf(col);
    const keep = clock?.base ?? 0;
    if (clock !== null && sol.clockBase !== undefined) setClockBase(col, sol.clockBase);
    let st: ReturnType<typeof duoStitch>;
    try {
      st = duoStitch(col, sol);
    } finally {
      if (clock !== null) setClockBase(col, keep);
    }

    if (isPreNinjaRoute(col, sol.sections, 2)) sol.sections = sectionsWithStates(sol.sections, st.states, st.gateAt, 2 * flatStrideOf(col));
    sol.sections.forEach((sec, i) => {
      sec.inputs = st.sectionTapes[i];
    });
    return sol;
  } catch {

    return null;
  }
}

export function loadDuo(dir: string, key: string, col: Collision): DuoSolution | null {
  try {
    if (!KEY_OK.test(key)) return null;
    const file = join(dir, `${key}.json`);
    if (!existsSync(file) || statSync(file).size > MAX_FILE_BYTES) return null;
    const sol = decodeDuo(readFileSync(file, "utf8"), col);
    return sol !== null && sol.key === key ? sol : null;
  } catch {
    return null;
  }
}

export function saveDuo(dir: string, key: string, sol: DuoSolution): boolean {
  try {
    if (!KEY_OK.test(key)) return false;
    mkdirSync(dir, { recursive: true });
    writeJsonAtomic(join(dir, `${key}.json`), encodeDuo(sol));
    return true;
  } catch {
    return false;
  }
}

export function solutionStamp(dir: string, key: string): string | null {
  try {
    if (!KEY_OK.test(key)) return null;
    const st = statSync(join(dir, `${key}.json`));
    return `${st.mtimeMs} ${st.size} ${st.ino}`;
  } catch {
    return null;
  }
}

export function solutionFileState(dir: string, key: string): { at: number; size: number } | null {
  try {
    if (!KEY_OK.test(key)) return null;
    const st = statSync(join(dir, `${key}.json`));
    return { at: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

export function savePolishPartial(dir: string, key: string, partial: { pass: number; sol: MapSolution }): void {
  try {
    if (!KEY_OK.test(key)) return;
    mkdirSync(dir, { recursive: true });

    writeJsonAtomic(join(dir, `${key}.polish.json`), JSON.stringify({ pass: partial.pass, fieldV: POLISH_PASSES[partial.pass]?.fieldV, sol: partial.sol }, f64Out));
  } catch {

  }
}

export function loadPolishPartial(dir: string, key: string): { pass: number; sol: MapSolution } | null {
  try {
    if (!KEY_OK.test(key)) return null;
    const file = join(dir, `${key}.polish.json`);
    if (!existsSync(file) || statSync(file).size > MAX_FILE_BYTES) return null;
    const raw = parseF64(readFileSync(file, "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const o = raw as Record<string, unknown>;
    if (!isIdx(o.pass) || o.pass >= POLISH_PASSES.length || o.fieldV !== POLISH_PASSES[o.pass].fieldV) return null;
    const sol = solutionOf(o.sol);
    return sol !== null && sol.key === key ? { pass: o.pass, sol } : null;
  } catch {
    return null;
  }
}

export function dropPolishPartial(dir: string, key: string): void {
  try {
    if (!KEY_OK.test(key)) return;
    rmSync(join(dir, `${key}.polish.json`), { force: true });
  } catch {

  }
}

export function touchSolving(dir: string, key: string): void {
  try {
    if (!KEY_OK.test(key)) return;
    mkdirSync(dir, { recursive: true });

    const fd = openSync(join(dir, `${key}.solving`), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try {
      writeSync(fd, String(Date.now()));
    } finally {
      closeSync(fd);
    }
  } catch {

  }
}

export function solvingAgeMs(dir: string, key: string): number | null {
  try {
    if (!KEY_OK.test(key)) return null;
    const file = join(dir, `${key}.solving`);
    return existsSync(file) ? Math.max(0, Date.now() - statSync(file).mtimeMs) : null;
  } catch {
    return null;
  }
}

export function dropSolving(dir: string, key: string): void {
  try {
    if (!KEY_OK.test(key)) return;
    rmSync(join(dir, `${key}.solving`), { force: true });
  } catch {

  }
}
