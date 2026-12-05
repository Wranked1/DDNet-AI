import { Worker } from "node:worker_threads";
import type { Collision, CollisionSnapshot } from "../core/collision.ts";
import { FLAT_STRIDE, MAX_FLAT_STRIDE } from "../core/world.ts";
import { PHYSICS_VERSION, SHOTS_VERSION, SOLUTION_VERSION, courseRecipe, raceCourseHash, shotsRefusal } from "../plan/goresMap.ts";
import { clockDependent, clockworkOf } from "../core/clockwork.ts";
import type { CourseRecipe, MapSolution, SoloLadderState, SolvedSection, SolverEvent, SolverOpts, SourceKind } from "../plan/goresMap.ts";
import { SOLO_LADDER } from "../plan/soloAuto.ts";
import type { RaceCourse } from "../plan/raceCourse.ts";
import { POLISH_PASSES } from "../plan/goresMap.ts";
import { GainLog, activityOf, percentOf, silentOf } from "./solveProgress.ts";
import type { SolveProgress } from "./solveProgress.ts";

export const FLAG_PAUSE = 0;
export const FLAG_STOP = 1;

export const FLAG_DUTY = 2;

export const FLAG_SLEEP = 3;

export const FLAG_BEAT = 4;
export const FLAG_COUNT = 5;

export const DUTY_PERCENT = 60;

export const SPARE_DUTY_PERCENT = 90;

export const GORES_LOW_DUTY_PERCENT = 25;

export const HEAP_MB = 768;
export const MAX_HEAP_MB = 1536;
const MIN_HEAP_MB = 64;

function dutyOf(share: number): number {
  return Number.isFinite(share) ? Math.max(1, Math.min(100, Math.round(share))) : DUTY_PERCENT;
}

export function goresHeapMb(mb: number | undefined): number {
  if (mb === undefined || !Number.isFinite(mb)) return HEAP_MB;
  return Math.max(MIN_HEAP_MB, Math.min(MAX_HEAP_MB, Math.round(mb)));
}

export type GoresInit = {
  key: string;
  snapshot: CollisionSnapshot;

  kind: SourceKind;

  course?: RaceCourse;

  weapons?: true;

  ladder?: true;

  tour?: true;

  start?: true;

  recipe?: { flags: CourseRecipe; whole: boolean };

  resume: MapSolution | null;
  solverOpts: Partial<SolverOpts>;
  flags: SharedArrayBuffer;

  polish?: boolean;

  polishResume?: { pass: number; sol: MapSolution } | null;

  clock?: { base: number };

  clockEvery?: true;
};

export type FromGores =
  | Exclude<SolverEvent, { t: "progress" } | { t: "polish" }>
  | (Extract<SolverEvent, { t: "progress" }> & CourseReach & { ladder?: SoloLadderState })
  | (Extract<SolverEvent, { t: "polish" }> & CourseReach)
  | { t: "sections"; idx: number; secs: SolvedSection[] }

  | { t: "course"; course: RaceCourse; said: string; secs: SolvedSection[] };

export type CourseReach = { reach?: number; pathEnd?: number };

export type GoresSolveStatus = {
  state: "off" | "solving" | "done" | "failed";

  done: number;
  total: number;

  level: number;
  attempts: number;

  bestTicks: number;
  complete: boolean;

  polishing: boolean;
  text: string;

  stuckMs?: number;

  progress?: SolveProgress;
};

export const STUCK_AFTER_MS = 180_000;

type WorkerLike = Pick<Worker, "on" | "postMessage" | "terminate">;

export type GoresHostOpts = {
  makeWorker?: (init: GoresInit) => WorkerLike;

  plays?: (sol: MapSolution) => boolean;

  polish?: boolean;

  heapMb?: number;
  duty?: number;

  now?: () => number;
};

function realWorker(init: GoresInit, heapMb: number): WorkerLike {

  const worker = new Worker(new URL("./goresWorker.ts", import.meta.url), {
    workerData: init,
    resourceLimits: { maxOldGenerationSizeMb: heapMb, maxYoungGenerationSizeMb: 48 },
  });
  worker.unref();
  return worker;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isIdx = (x: unknown): x is number => isNum(x) && Number.isInteger(x) && x >= 0;
const isArr = (x: unknown): x is unknown[] => Array.isArray(x);
const isState = (x: unknown): x is Float64Array => x instanceof Float64Array && x.length >= FLAT_STRIDE && x.length <= MAX_FLAT_STRIDE && x.every(Number.isFinite);
const isInts = (x: unknown): x is number[] => isArr(x) && x.every((v) => typeof v === "number" && Number.isInteger(v));

const DEFAULT_CUT = 24;

function validSection(s: unknown): s is SolvedSection {
  if (typeof s !== "object" || s === null) return false;
  const o = s as Record<string, unknown>;
  return (
    isIdx(o.idx) &&
    isIdx(o.from) &&
    isIdx(o.to) &&
    o.from <= o.to &&
    isState(o.startState) &&
    isState(o.endState) &&
    isInts(o.codes) &&
    isInts(o.edgeTicks) &&
    o.codes.length === o.edgeTicks.length &&
    isArr(o.inputs) &&
    isIdx(o.ticks) &&
    isNum(o.ahead) &&
    isNum(o.copiesHeld) &&
    o.copiesHeld >= 0 &&
    o.copiesHeld <= 1 &&
    (o.tele === undefined || o.tele === true)
  );
}

function validSolution(s: unknown): s is MapSolution {
  if (typeof s !== "object" || s === null) return false;
  const o = s as Record<string, unknown>;
  return (
    isNum(o.version) &&
    isNum(o.physicsVersion) &&
    typeof o.key === "string" &&
    isNum(o.cutEvery) &&
    isArr(o.sections) &&
    o.sections.every((sec, i) => validSection(sec) && sec.idx === i) &&
    isIdx(o.solvedPrefix) &&
    o.solvedPrefix === o.sections.length &&
    isIdx(o.total) &&
    o.total >= o.solvedPrefix &&
    typeof o.complete === "boolean" &&
    isNum(o.bestTicks) &&
    isNum(o.attempts) &&

    (o.polish === undefined || isIdx(o.polish)) &&
    (o.shots === undefined || isIdx(o.shots))
  );
}

function courseReachOk(o: Record<string, unknown>): boolean {
  if (o.pathEnd !== undefined && !isIdx(o.pathEnd)) return false;
  if (o.reach === undefined) return true;
  return isNum(o.reach) && Number.isInteger(o.reach) && o.reach >= -1 && (o.pathEnd === undefined || o.reach <= (o.pathEnd as number));
}

const RUNG_NAMES: ReadonlySet<string> = new Set(SOLO_LADDER.map((r) => r.name));
function ladderOk(x: unknown): boolean {
  if (x === undefined) return true;
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  const names = (v: unknown): boolean => isArr(v) && v.every((n) => typeof n === "string" && RUNG_NAMES.has(n));
  return typeof o.rung === "string" && RUNG_NAMES.has(o.rung) && isNum(o.at) && Number.isInteger(o.at) && o.at >= -1 && names(o.tried) && names(o.passed) && typeof o.armed === "boolean" && (o.stood === undefined || isNum(o.stood)) && (o.wallSpent === undefined || (isNum(o.wallSpent) && o.wallSpent >= 0));
}

function ladderWords(l: SoloLadderState | null): string {
  if (l === null || (l.rung === SOLO_LADDER[0].name && l.tried.length === 0)) return "";
  return `${l.rung}|${l.at}|${l.tried.join(",")}|${l.passed.join(",")}|${l.armed}|${l.stood ?? ""}|${l.wallSpent ?? ""}`;
}

function checkMessage(m: unknown): string | null {
  if (typeof m !== "object" || m === null) return "not an object";
  const o = m as Record<string, unknown>;
  switch (o.t) {
    case "progress":
      return isIdx(o.done) && isIdx(o.total) && o.done <= o.total && isIdx(o.section) && isIdx(o.level) && typeof o.note === "string" && courseReachOk(o) && ladderOk(o.ladder) ? null : "bad progress";
    case "section":
      return isIdx(o.idx) && validSection(o.sec) && o.sec.idx === o.idx ? null : "bad section";
    case "sections":
      return isIdx(o.idx) && isArr(o.secs) && o.secs.length > 0 && o.secs.every((x, i) => validSection(x) && x.idx === (o.idx as number) + i) ? null : "bad sections";
    case "done":
      return validSolution(o.sol) ? null : "bad solution";
    case "failed":
      return typeof o.why === "string" && (o.lost === undefined || o.lost === true) ? null : "bad failure";
    case "course": {
      const c = (o.course as { course?: { path?: unknown; width?: unknown; height?: unknown }; kinds?: unknown } | undefined) ?? {};
      const secsOk = isArr(o.secs) && o.secs.every((x, i) => validSection(x) && x.idx === i);
      return typeof o.said === "string" && isArr(c.course?.path) && c.course.path.length > 0 && isIdx(c.course.width) && isIdx(c.course.height) && c.kinds instanceof Uint8Array && secsOk ? null : "bad course";
    }
    case "polishSection":
      return isIdx(o.pass) && isIdx(o.idx) && validSection(o.sec) && o.sec.idx === o.idx ? null : "bad polish section";
    case "polish":
      return isIdx(o.pass) && isIdx(o.of) && isIdx(o.done) && isIdx(o.total) && o.done <= o.total && courseReachOk(o) ? null : "bad polish";

    case "improved":
      return typeof o.faster === "boolean" && (o.note === undefined || typeof o.note === "string") ? null : "bad improved";
    default:
      return `unknown message ${String(o.t)}`;
  }
}

const sumTicks = (secs: SolvedSection[]): number => secs.reduce((a, s) => a + s.ticks, 0);

export class GoresSolveHost {
  onChange?: () => void;
  private readonly makeWorker: (init: GoresInit) => WorkerLike;
  private worker: WorkerLike | null = null;
  private flags: Int32Array | null = null;
  private cur: GoresSolveStatus = { state: "off", done: 0, total: 0, level: 0, attempts: 0, bestTicks: 0, complete: false, polishing: false, text: "" };
  private paused = false;
  private pausedAt = 0;

  private bestDone = 0;
  private gainAt = 0;
  private note = "";
  private now: () => number;
  private duty: number;
  private readonly heap: number;

  private forKey = "";
  private forKind: SourceKind = "gores";

  private forCourseHash: string | undefined = undefined;

  private forRecipe: Pick<MapSolution, "recipe" | "touch"> = {};

  private forClockBase: number | undefined = undefined;

  private forClockOut: boolean | undefined = undefined;
  private base: MapSolution | null = null;
  private opts: Partial<SolverOpts> = {};
  private prefix: SolvedSection[] = [];
  private freshFrom = Infinity;
  private whole: MapSolution | null = null;
  private partial: MapSolution | null = null;
  private polishNews: { pass: number; of: number; done: number; total: number } | null = null;
  private improved: { sol: MapSolution; faster: boolean } | null = null;

  private courseNews: { course: RaceCourse; said: string } | null = null;
  private courseOn: { course: RaceCourse; said: string } | null = null;
  private tourOn = false;

  private polishPrefix: { pass: number; sections: SolvedSection[] } | null = null;
  private polishSol: MapSolution | null = null;

  private polishNote = "";

  private lostThread = false;

  private ladderOn = false;
  private ladder: SoloLadderState | null = null;

  private ladderTold = "";
  private readonly plays: ((sol: MapSolution) => boolean) | null;
  private readonly polishOn: boolean;

  private heldMs = 0;
  private startActive = 0;
  private startedAt = 0;

  private heard = false;
  private lifeAt = 0;
  private lastBeat = 0;

  private pathEnd = 0;
  private reach = -1;
  private reachSaid = false;
  private secPos = 0;
  private readonly gains = new GainLog();

  private passNo = 0;
  private passActive = 0;
  private passReach = -1;

  private passReachSaid = true;
  private readonly passGains = new GainLog();

  constructor(opts: GoresHostOpts = {}) {
    this.now = opts.now ?? Date.now;
    this.heap = goresHeapMb(opts.heapMb);
    this.duty = dutyOf(opts.duty ?? DUTY_PERCENT);
    this.makeWorker = opts.makeWorker ?? ((init) => realWorker(init, this.heap));
    this.plays = opts.plays ?? null;
    this.polishOn = opts.polish !== false;
  }

  get state(): GoresSolveStatus["state"] {
    return this.cur.state;
  }

  get improvedPending(): boolean {
    return this.improved !== null;
  }

  status(): GoresSolveStatus {
    const polishing = this.cur.state === "done" && this.cur.polishing;
    if (this.cur.state !== "solving" && !polishing) return this.cur;
    const now = this.now();

    if (this.flags !== null) {
      const beat = Atomics.load(this.flags, FLAG_BEAT);
      if (beat !== this.lastBeat) {
        this.lastBeat = beat;
        this.lifeAt = now;
      }
    }
    if (polishing) return { ...this.cur, progress: this.polishProgress(now) };
    const progress = this.searchProgress(now);

    const ms = (this.paused ? this.pausedAt : now) - this.gainAt;
    if (ms < STUCK_AFTER_MS) return { ...this.cur, progress };
    return { ...this.cur, stuckMs: ms, text: `${this.cur.text} -- stuck on section ${this.cur.done + 1} for ${Math.floor(ms / 60_000)} min`, progress };
  }

  private activeAt(now: number): number {
    return (this.paused ? this.pausedAt : now) - this.heldMs;
  }

  private life(now: number): { beat: number; paused: boolean; silentMs?: number } {
    const silentMs = silentOf(now - this.lifeAt, this.paused, this.heard);
    return { beat: Math.max(0, Math.floor((this.lifeAt - this.startedAt) / 1000)), paused: this.paused, ...(silentMs === undefined ? {} : { silentMs }) };
  }

  private searchProgress(now: number): SolveProgress {
    const active = this.activeAt(now);
    const activity = this.heard ? activityOf(this.note) : "prepare";
    const total = this.cur.total;

    const section = activity === "retry" || activity === "back" ? Math.min(this.secPos + 1, total) : Math.min(this.prefix.length + 1, total);

    const percent = this.reachSaid || this.base === null ? percentOf(this.reach, this.pathEnd) : undefined;
    const life = this.life(now);

    const eta = life.silentMs === undefined && (this.paused ? this.pausedAt : now) - this.gainAt < STUCK_AFTER_MS ? this.gains.eta(active) : undefined;
    return { phase: "search", activity, ...(percent === undefined ? {} : { percent }), section, sections: total, elapsedMs: Math.max(0, active - this.startActive), ...(eta === undefined ? {} : { etaMs: eta }), ...(this.ladderOn ? { rung: this.ladder?.rung ?? SOLO_LADDER[0].name } : {}), ...life };
  }

  private polishProgress(now: number): SolveProgress {
    const active = this.activeAt(now);
    const p = this.polishNews;
    const sol = this.whole;
    const percent = this.passReachSaid ? percentOf(this.passReach, this.pathEnd) : undefined;
    const life = this.life(now);
    const eta = life.silentMs === undefined ? this.passGains.eta(active) : undefined;
    return {
      phase: "polish",
      activity: "search",
      ...(percent === undefined ? {} : { percent }),
      section: p === null || p.total === 0 ? 0 : Math.min(p.done + 1, p.total),
      sections: p === null ? 0 : p.total,
      pass: p?.pass ?? Math.min((sol?.polish ?? 0) + 1, POLISH_PASSES.length),
      passes: p?.of ?? POLISH_PASSES.length,
      elapsedMs: Math.max(0, active - this.passActive),
      ...(eta === undefined ? {} : { etaMs: eta }),
      ...life,
    };
  }

  private takeReach(m: CourseReach, polish: boolean): void {
    if (m.pathEnd !== undefined && m.pathEnd > 0) {

      if (!polish && !this.gains.started && this.base === null) this.gains.note(this.startActive, 0);
      this.pathEnd = m.pathEnd;
    }
    if (m.reach === undefined) return;
    if (polish) {
      this.passReach = m.reach;
      this.passReachSaid = true;
    }
    else {
      this.reach = m.reach;
      this.reachSaid = true;
    }
    const percent = percentOf(m.reach, this.pathEnd);
    if (percent !== undefined) (polish ? this.passGains : this.gains).note(this.activeAt(this.now()), percent);
  }

  private courseMoved(m: CourseReach, worker: WorkerLike): boolean {
    if (m.pathEnd === undefined || this.pathEnd <= 0 || m.pathEnd === this.pathEnd) return false;
    this.end(worker);
    this.lost("the thread's course changed length");
    return true;
  }

  private beginPass(pass: number, now: number): void {
    this.passNo = pass;
    this.passActive = this.activeAt(now);
    this.passReach = -1;
    this.passGains.reset();
    const resumed = this.polishPrefix !== null && this.polishPrefix.pass + 1 === pass && this.polishPrefix.sections.length > 0;
    this.passReachSaid = !resumed;
    if (!resumed) this.passGains.note(this.passActive, 0);
  }

  polishPartial(): { pass: number; sol: MapSolution } | null {
    const p = this.polishPrefix;
    const b = this.whole;
    if (p === null || b === null || p.sections.length === 0) return null;
    this.polishSol ??= {
      version: SOLUTION_VERSION,
      physicsVersion: PHYSICS_VERSION,
      ...(this.forKind === "race" ? { kind: "race" as const } : {}),
      ...(this.forCourseHash !== undefined ? { courseHash: this.forCourseHash } : {}),
      ...this.forRecipe,
      ...(this.forClockBase !== undefined ? { clockBase: this.forClockBase } : {}),
      ...(this.forClockOut !== undefined ? { clockOut: this.forClockOut } : {}),
      key: this.forKey,
      cutEvery: b.cutEvery,
      sections: p.sections.slice(),
      solvedPrefix: p.sections.length,
      total: Math.max(b.total, p.sections.length),
      complete: false,
      bestTicks: sumTicks(p.sections),
      attempts: 0,
      shots: SHOTS_VERSION,
    };
    return { pass: p.pass, sol: this.polishSol };
  }

  get running(): boolean {
    return this.worker !== null;
  }

  get key(): string {
    return this.forKey;
  }

  get clockOut(): boolean | undefined {
    return this.forClockOut;
  }

  get threadLost(): boolean {
    return this.cur.state === "failed" && this.lostThread;
  }

  solution(): MapSolution | null {
    if (this.whole !== null) return this.whole;
    if (this.partial === null && this.prefix.length > 0) {
      const b = this.base;
      this.partial = {
        version: SOLUTION_VERSION,
        physicsVersion: PHYSICS_VERSION,
        ...(this.forKind === "race" ? { kind: "race" as const } : {}),
        ...(this.forCourseHash !== undefined ? { courseHash: this.forCourseHash } : {}),
        ...this.forRecipe,
        ...(this.forClockBase !== undefined ? { clockBase: this.forClockBase } : {}),
        ...(this.forClockOut !== undefined ? { clockOut: this.forClockOut } : {}),
        key: this.forKey,
        cutEvery: b?.cutEvery ?? this.opts.cutEvery?.[0] ?? DEFAULT_CUT,
        sections: this.prefix.slice(),
        solvedPrefix: this.prefix.length,
        total: Math.max(this.cur.total, this.prefix.length),
        complete: false,
        bestTicks: sumTicks(this.prefix),
        attempts: this.cur.attempts,

        shots: SHOTS_VERSION,

        ...(this.ladderOn && this.ladder !== null ? { ladder: this.ladder } : {}),
      };
    }
    return this.partial;
  }

  takeSections(): { from: number; sections: SolvedSection[] } | null {
    const from = this.freshFrom;
    this.freshFrom = Infinity;
    if (from > this.prefix.length || this.whole !== null) return null;
    return { from, sections: this.prefix.slice(from) };
  }

  takeLadder(): boolean {
    const now = this.ladderOn && this.prefix.length > 0 && this.whole === null ? ladderWords(this.ladder) : this.ladderTold;
    const moved = now !== this.ladderTold;
    this.ladderTold = now;
    return moved;
  }

  takeCourse(): { course: RaceCourse; said: string } | null {
    const c = this.courseNews;
    this.courseNews = null;
    return c;
  }

  get courseNow(): { course: RaceCourse; said: string } | null {
    return this.courseOn;
  }
  get touring(): boolean {
    return this.tourOn;
  }
  get courseHash(): string | undefined {
    return this.forCourseHash;
  }

  takeImproved(): { sol: MapSolution; faster: boolean } | null {
    const i = this.improved;
    this.improved = null;
    return i;
  }

  private set(s: Partial<GoresSolveStatus>): void {
    this.cur = { ...this.cur, ...s };
    this.changed();
  }

  private changed(): void {

    try {
      this.onChange?.();
    } catch {

    }
  }

  private text(done = this.cur.done, total = this.cur.total): string {

    return `solved ${done} of ${total} sections${this.note === "" || /^solved \d+ of \d+ sections$/.test(this.note) ? "" : `: ${this.note}`}`;
  }

  private doneText(sol: MapSolution, polishing: boolean): string {
    const plain = sol.complete ? `solved, ${sol.bestTicks} ticks` : `solved ${sol.solvedPrefix} of ${sol.total} sections, ${sol.bestTicks} ticks so far`;

    const base = this.polishNote === "" ? plain : `${plain} (a search for a faster route stopped: ${this.polishNote})`;
    if (!polishing) return base;
    const p = this.polishNews;
    const pass = p?.pass ?? Math.min((sol.polish ?? 0) + 1, POLISH_PASSES.length);
    const of = p?.of ?? POLISH_PASSES.length;
    return `${base}; looking for a faster route (pass ${pass} of ${of}${p !== null && p.total > 0 ? `, ${p.done} of ${p.total}` : ""})`;
  }

  start(col: Collision, key: string, resume: MapSolution | null, solverOpts: Partial<SolverOpts> = {}, polishResume: { pass: number; sol: MapSolution } | null = null, extra: { kind?: SourceKind; course?: RaceCourse; courseHash?: string; weapons?: true; ladder?: true; tour?: true; start?: true; recipe?: { flags: CourseRecipe; whole: boolean }; clock?: true; clockEvery?: true; clockBase?: number } = {}): void {
    const kind = extra.kind ?? "gores";
    if (this.worker !== null && this.forKey === key) return;

    if (resume !== null && (!validSolution(resume) || resume.key !== key || resume.physicsVersion !== PHYSICS_VERSION || shotsRefusal(resume) !== null)) resume = null;

    const polishOnly = this.polishOn && resume !== null && resume.complete && (resume.polish ?? 0) < POLISH_PASSES.length;
    if (resume !== null && resume.complete && !polishOnly) {
      const was = this.cur.state;
      this.stop();
      if (was !== "off") this.changed();
      return;
    }
    this.stop();
    const goOn =
      polishOnly &&
      resume !== null &&
      polishResume !== null &&
      polishResume.pass === (resume.polish ?? 0) &&
      validSolution(polishResume.sol) &&
      polishResume.sol.key === key &&
      polishResume.sol.physicsVersion === PHYSICS_VERSION &&
      polishResume.sol.version === SOLUTION_VERSION &&
      shotsRefusal(polishResume.sol) === null &&
      !polishResume.sol.complete &&
      polishResume.sol.sections.length > 0
        ? polishResume
        : null;
    this.forKey = key;
    this.forKind = kind;
    this.forCourseHash = kind === "race" ? (extra.course !== undefined ? raceCourseHash(extra.course.course) : undefined) : extra.courseHash;
    this.forRecipe = kind === "race" && extra.course !== undefined ? courseRecipe(extra.course.course) : {};

    this.forClockBase = extra.clock === true && extra.clockBase !== undefined && clockworkOf(col) !== null ? extra.clockBase : clockworkOf(col)?.base;
    this.forClockOut = clockDependent(col) ? extra.clock !== true : undefined;
    this.lostThread = false;
    this.base = resume;
    this.opts = solverOpts;
    this.prefix = resume === null ? [] : resume.sections.slice();
    this.freshFrom = Infinity;
    this.whole = null;
    this.partial = null;
    this.polishPrefix = goOn === null ? null : { pass: goOn.pass, sections: goOn.sol.sections.slice() };
    this.polishSol = null;
    const done = this.prefix.length;
    const total = resume === null ? 0 : resume.total;
    this.cur = { state: "solving", done, total, level: 0, attempts: resume?.attempts ?? 0, bestTicks: sumTicks(this.prefix), complete: false, polishing: false, text: "" };
    this.bestDone = done;
    this.gainAt = this.now();
    this.pausedAt = this.gainAt;
    this.note = "";
    this.startedAt = this.gainAt;
    this.startActive = this.activeAt(this.gainAt);
    this.heard = false;
    this.lifeAt = this.gainAt;
    this.lastBeat = 0;
    this.pathEnd = 0;
    this.reach = -1;
    this.reachSaid = false;
    this.secPos = 0;
    this.gains.reset();
    this.ladderOn = kind === "race" && extra.ladder === true;
    this.tourOn = this.ladderOn && extra.tour === true;
    this.courseNews = null;
    this.courseOn = null;

    this.ladder = this.ladderOn && resume !== null && resume.ladder !== undefined && ladderOk(resume.ladder) ? resume.ladder : null;
    this.ladderTold = ladderWords(this.ladder);
    this.beginPass(0, this.gainAt);
    this.cur.text = total > 0 ? this.text() : "solving: starting";
    if (polishOnly && resume !== null) {

      this.whole = resume;
      this.cur = { ...this.cur, state: "done", complete: true, polishing: true, text: this.doneText(resume, true) };
    }
    let worker: WorkerLike;
    try {
      const buffer = new SharedArrayBuffer(FLAG_COUNT * 4);
      const flags = new Int32Array(buffer);
      flags[FLAG_PAUSE] = this.paused ? 1 : 0;
      flags[FLAG_DUTY] = this.duty;
      this.flags = flags;
      worker = this.makeWorker({ key, kind, ...(kind === "race" && extra.course !== undefined ? { course: extra.course } : {}), ...(kind === "race" && extra.weapons === true ? { weapons: true as const } : {}), ...(this.ladderOn ? { ladder: true as const } : {}), ...(this.tourOn ? { tour: true as const } : {}), ...(this.ladderOn && extra.start === true ? { start: true as const } : {}), ...(this.ladderOn && extra.course === undefined && extra.recipe !== undefined ? { recipe: extra.recipe } : {}), ...(extra.clock === true && this.forClockBase !== undefined ? { clock: { base: this.forClockBase }, ...(extra.clockEvery === true ? { clockEvery: true as const } : {}) } : {}), snapshot: col.snapshot(), resume, solverOpts, flags: buffer, polish: this.polishOn, polishResume: goOn });
    } catch (err) {
      this.flags = null;
      this.lost(err instanceof Error ? err.message : String(err));
      return;
    }
    this.worker = worker;
    this.changed();
    worker.on("message", (m: unknown) => {
      if (this.worker !== worker) return;

      try {
        const bad = checkMessage(m);
        if (bad !== null) {
          this.end(worker);
          this.lost(`bad message from the thread (${bad})`);
          return;
        }

        this.heard = true;
        this.lifeAt = this.now();
        this.onMessage(m as FromGores, worker);
      } catch (err) {
        this.end(worker);
        try {
          this.lost(err instanceof Error ? err.message : String(err));
        } catch {

        }
      }
    });

    worker.on("messageerror", () => {
      if (this.worker !== worker) return;
      this.end(worker);
      this.lost("a message from the thread could not be read");
    });
    worker.on("error", (err: unknown) => {
      if (this.worker !== worker) return;
      this.worker = null;
      this.lost(err instanceof Error ? err.message : String(err));
    });
    worker.on("exit", (code: number) => {
      if (this.worker !== worker) return;
      this.worker = null;
      this.lost(code === 0 ? "the thread ended with no result" : `the thread ended (code ${code})`);
    });
  }

  private end(worker: WorkerLike): void {
    if (this.worker === worker) this.worker = null;
    void worker.terminate();
  }

  private onMessage(m: FromGores, worker: WorkerLike): void {
    switch (m.t) {
      case "progress":

        if (this.whole !== null) return;
        if (this.courseMoved(m, worker)) return;
        this.partial = null;
        if (m.done > this.bestDone) {
          this.bestDone = m.done;
          this.gainAt = this.now();
        }
        this.note = m.note;
        this.secPos = m.section;
        if (this.ladderOn && m.ladder !== undefined) this.ladder = m.ladder;
        this.takeReach(m, false);
        this.set({ done: m.done, total: m.total, level: m.level, text: m.total > 0 ? this.text(m.done, m.total) : "solving: starting" });
        return;
      case "section":
      case "sections": {
        if (this.whole !== null) return;

        if (m.idx > this.prefix.length) {
          this.end(worker);
          this.lost(`thread sent section ${m.idx} after ${this.prefix.length}`);
          return;
        }
        this.prefix.length = m.idx;
        if (m.t === "section") this.prefix.push(m.sec);
        else this.prefix.push(...m.secs);
        this.freshFrom = Math.min(this.freshFrom, m.idx);
        this.partial = null;
        if (this.prefix.length > this.bestDone) {
          this.bestDone = this.prefix.length;
          this.gainAt = this.now();
        }
        const total = Math.max(this.cur.total, this.prefix.length);
        this.set({ done: this.prefix.length, total, bestTicks: sumTicks(this.prefix), text: `solved ${this.prefix.length} of ${total} sections` });
        return;
      }
      case "course": {

        if (!this.tourOn) {
          this.end(worker);
          this.lost("the thread changed its course unasked");
          return;
        }
        if (this.whole !== null) return;

        this.forCourseHash = raceCourseHash(m.course.course);
        this.forRecipe = courseRecipe(m.course.course);
        this.prefix = m.secs.slice();
        this.freshFrom = 0;
        this.partial = null;
        this.pathEnd = 0;
        this.reach = -1;
        this.reachSaid = false;
        this.secPos = 0;
        this.ladder = null;
        this.bestDone = this.prefix.length;
        this.gainAt = this.now();
        this.courseNews = { course: m.course, said: m.said };
        this.courseOn = this.courseNews;
        this.note = m.said;
        this.set({ done: this.prefix.length, total: Math.max(this.cur.total, this.prefix.length), bestTicks: sumTicks(this.prefix), text: "solving: on another course of the map" });
        return;
      }
      case "done": {

        if (this.whole !== null) {
          this.end(worker);
          this.lost("a second result from the thread");
          return;
        }

        if (m.sol.physicsVersion !== PHYSICS_VERSION) {
          this.end(worker);
          this.fail(`the thread's solution is of physics ${m.sol.physicsVersion}, the bot's is ${PHYSICS_VERSION}`);
          return;
        }

        const polishes = this.polishOn && m.sol.complete && (m.sol.polish ?? 0) < POLISH_PASSES.length;
        if (!polishes) this.end(worker);
        const sol: MapSolution = { ...m.sol, key: this.forKey, version: SOLUTION_VERSION };
        this.whole = sol;
        this.prefix = sol.sections.slice();
        this.freshFrom = Infinity;
        this.partial = null;
        this.polishNews = null;
        this.beginPass(0, this.now());
        this.set({ state: "done", done: sol.solvedPrefix, total: sol.total, attempts: sol.attempts, bestTicks: sol.bestTicks, complete: sol.complete, polishing: polishes, text: this.doneText(sol, polishes) });
        return;
      }
      case "failed":

        this.end(worker);
        this.lost(m.why, m.lost === true);
        return;
      case "polish":

        if (this.whole === null || !this.cur.polishing) return;
        if (this.courseMoved(m, worker)) return;
        if (m.pass !== this.passNo) this.beginPass(m.pass, this.now());
        this.takeReach(m, true);
        this.polishNews = { pass: m.pass, of: m.of, done: m.done, total: m.total };
        this.set({ text: this.doneText(this.whole, true) });
        return;
      case "polishSection": {

        if (this.whole === null || !this.cur.polishing || m.pass !== (this.whole.polish ?? 0)) return;
        if (this.polishPrefix === null || this.polishPrefix.pass !== m.pass) this.polishPrefix = { pass: m.pass, sections: [] };
        const have = this.polishPrefix.sections;
        if (m.idx > have.length) {
          this.end(worker);
          this.lost(`thread sent polish section ${m.idx} after ${have.length}`);
          return;
        }
        have.length = m.idx;
        have.push(m.sec);
        this.polishSol = null;
        return;
      }
      case "improved": {

        if (this.whole !== null) {
          this.polishPrefix = null;
          this.polishSol = null;
        }

        if (this.whole === null || !validSolution(m.sol) || m.sol.physicsVersion !== PHYSICS_VERSION || !m.sol.complete) return;

        if (this.whole.complete && m.sol.bestTicks > this.whole.bestTicks) return;

        const claims = !this.whole.complete || m.sol.bestTicks < this.whole.bestTicks;
        let given: MapSolution = claims ? m.sol : { ...this.whole, polish: m.sol.polish };
        let faster = claims;
        if (faster && this.plays !== null) {
          let ok = false;
          try {
            ok = this.plays({ ...m.sol, key: this.forKey, version: SOLUTION_VERSION });
          } catch {
            ok = false;
          }
          if (!ok) {

            given = { ...this.whole, polish: m.sol.polish };
            faster = false;
          }
        }
        const sol: MapSolution = { ...given, key: this.forKey, version: SOLUTION_VERSION };
        const over = (sol.polish ?? 0) >= POLISH_PASSES.length;
        if (typeof m.note === "string" && m.note !== "") this.polishNote = m.note.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200);
        if (over) this.end(worker);
        this.whole = sol;
        this.prefix = sol.sections.slice();
        this.freshFrom = Infinity;
        this.partial = null;
        this.polishNews = null;

        this.improved = { sol, faster: faster || (this.improved?.faster ?? false) };
        this.set({ done: sol.solvedPrefix, total: sol.total, attempts: sol.attempts, bestTicks: sol.bestTicks, complete: true, polishing: !over, text: this.doneText(sol, !over) });
        return;
      }
    }
  }

  private fail(why: string): void {
    this.set({ state: "failed", text: `failed: ${why}`, polishing: false });
  }

  private lost(why: string, thread = true): void {
    if (this.whole === null) {
      this.lostThread = thread;
      this.fail(why);
      return;
    }
    this.polishNews = null;
    this.set({ polishing: false, text: this.doneText(this.whole, false) });
  }

  private stop(): void {
    const w = this.worker;
    this.worker = null;
    if (w !== null) {
      if (this.flags !== null) Atomics.store(this.flags, FLAG_STOP, 1);
      void w.terminate();
    }
    this.flags = null;
    this.forKey = "";
    this.forKind = "gores";
    this.forCourseHash = undefined;
    this.forRecipe = {};
    this.forClockBase = undefined;
    this.forClockOut = undefined;
    this.lostThread = false;
    this.base = null;
    this.opts = {};
    this.prefix = [];
    this.freshFrom = Infinity;
    this.whole = null;
    this.partial = null;
    this.polishNews = null;
    this.improved = null;
    this.courseNews = null;
    this.courseOn = null;
    this.tourOn = false;
    this.polishPrefix = null;
    this.polishSol = null;
    this.polishNote = "";
    this.note = "";
    this.ladderOn = false;
    this.ladder = null;
    this.ladderTold = "";
    this.cur = { state: "off", done: 0, total: 0, level: 0, attempts: 0, bestTicks: 0, complete: false, polishing: false, text: "" };
  }

  cancel(): void {
    const was = this.cur.state;
    this.stop();
    if (was !== "off") this.changed();
  }

  setDuty(share: number): void {
    const d = dutyOf(share);
    if (d === this.duty) return;
    this.duty = d;
    if (this.flags !== null) Atomics.store(this.flags, FLAG_DUTY, d);
  }

  setPaused(on: boolean): void {
    if (on === this.paused) return;
    this.paused = on;
    const now = this.now();
    if (on) this.pausedAt = now;
    else {
      this.gainAt += now - this.pausedAt;
      this.heldMs += now - this.pausedAt;

      this.lifeAt = now;
    }
    if (this.flags === null) return;
    Atomics.store(this.flags, FLAG_PAUSE, on ? 1 : 0);
    if (!on) Atomics.notify(this.flags, FLAG_PAUSE);
  }
}
