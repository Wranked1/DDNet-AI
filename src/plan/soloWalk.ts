import type { Collision } from "../core/collision.ts";
import { ninjaFlatOffsetOf } from "../core/world.ts";
import type { Section } from "./goresCourse.ts";
import type { CourseSource, MapSolution, SoloLadderState, SolvedSection, SolverEvent, SolverOpts } from "./goresMap.ts";
import { solveSectionGen } from "./goresSolveGen.ts";
import { DEFAULT_SOLVER_OPTS, EXPLORE_LEVEL, MapSolver, startKeyOf } from "./goresSolver.ts";
import type { MapSolverOpts, SectionSolver } from "./goresSolver.ts";
import { frozenPassOn, setFrozenPass } from "./pathfind.ts";
import { weaponGatesOf, withWeaponGates } from "./raceCourse.ts";
import { SOLO_AUTO_KEYS, SOLO_LADDER, SOLO_WALL_TICKS, SoloQuickWall, armedRung, frozenWall, gateToFetch, gatesFor, rungAtWall, soloAutoOptions, soloNeedAt, soloPastWall, soloShapers, soloWalkStep, softTail, spansAtWall, stallTicks } from "./soloAuto.ts";
import type { SoloLocal, SoloRung, SoloRungName, SoloRunEnd, SoloShapers, SoloWallState } from "./soloAuto.ts";

export type SoloSolver = { run(): Generator<number, MapSolution, void>; takeEvents(): SolverEvent[]; stop(why: string): MapSolution; readonly bestRoute: readonly SolvedSection[]; readonly plasmaRejected: number };

export type WalkEvent =
  | Exclude<SolverEvent, { t: "progress" } | { t: "section" }>
  | (Extract<SolverEvent, { t: "progress" }> & { ladder?: SoloLadderState })
  | { t: "sections"; idx: number; secs: SolvedSection[] };

export const SOLO_START_OPTS: Readonly<Partial<SolverOpts>> = { lookProof: true, exitProof: true, armedRunUp: true, shieldArmed: true, quickArmed: true };

export type SoloWalkOpts = {

  resume?: MapSolution | null;

  given?: Partial<SolverOpts> & Record<string, unknown>;

  start?: true;

  shapers?: SoloShapers;
  gated?: CourseSource;
  plain?: CourseSource;

  gatesOn?: boolean;
  ladder?: readonly SoloRung[];

  scale?: number;
  wall?: number;

  cap?: (sim: number) => string;

  solveFn?: SectionSolver;

  gate?: () => void;

  onEvent?: (e: SolverEvent, sim: number) => void;
  onLine?: (line: string) => void;

  resumeName?: string;

  events?: boolean;

  makeSolver?: (source: CourseSource, opts: MapSolverOpts, resume: MapSolution | null, gate: () => void) => SoloSolver;

  advance?: number;

  openExplore?: boolean;

  quickWall?: boolean;

  exploreFn?: MapSolverOpts["exploreFn"];

  runSource?: (rung: SoloRung, gated: boolean) => { source: CourseSource; said: string };

  turn?: (wall: SoloWallState, route: MapSolution, next: SoloRung | null) => string;

  local?: (at: number, frozen: boolean) => SoloLocal | null;
};

const reachOfSecs = (s: readonly { to: number }[]): number => (s.length === 0 ? -1 : s[s.length - 1].to);
const reachOfSol = (r: MapSolution | null): number => (r === null ? -1 : reachOfSecs(r.sections));

const sameNums = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!(a[i] === b[i])) return false;
  return true;
};

const sameSection = (a: SolvedSection, b: SolvedSection): boolean =>
  a === b || (a.from === b.from && a.to === b.to && a.ticks === b.ticks && a.tele === b.tele && sameNums(a.codes, b.codes) && sameNums(a.edgeTicks, b.edgeTicks) && sameNums(a.startState, b.startState) && sameNums(a.endState, b.endState));

export const SOLO_WALK_VERSION = 2;

export function ladderStateOf(raw: unknown, reach: number, ladder: readonly SoloRung[] = SOLO_LADDER): SoloLadderState | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const names = new Set<string>(ladder.map((r) => r.name));
  const nameList = (x: unknown): x is string[] => Array.isArray(x) && x.length <= ladder.length && x.every((v) => typeof v === "string" && names.has(v));
  if (typeof o.rung !== "string" || !names.has(o.rung)) return null;
  if (typeof o.at !== "number" || !Number.isInteger(o.at) || o.at < -1 || o.at > reach) return null;
  if (!nameList(o.tried) || !nameList(o.passed) || typeof o.armed !== "boolean") return null;

  if (o.stood !== undefined && o.stood !== SOLO_WALK_VERSION) return null;

  if (o.wallSpent !== undefined && !(typeof o.wallSpent === "number" && Number.isFinite(o.wallSpent) && o.wallSpent >= 0)) return null;
  return { rung: o.rung, at: o.at, tried: [...o.tried], passed: [...o.passed], armed: o.armed, ...(o.stood === SOLO_WALK_VERSION ? { stood: SOLO_WALK_VERSION } : {}), ...(o.wallSpent !== undefined ? { wallSpent: o.wallSpent as number } : {}) };
}

type StartCount = { searches: number; found: boolean; quick: boolean };

export class SoloWalk {
  readonly shapers: SoloShapers;
  readonly ladder: readonly SoloRung[];

  sim = 0;

  attempts = 0;
  plasmaRejected = 0;

  readonly crossed: string[] = [];
  stands = "";
  stopped = "";
  readonly tally: Record<string, { runs: number; ticks: number; crossed: number; skipped: number }> = {};

  adopted = false;

  rungIx = 0;
  private readonly col: Collision;
  private readonly made: CourseSource;
  private readonly gatedSrc: CourseSource;
  private readonly plainSrc: CourseSource;
  private readonly o: SoloWalkOpts;
  private readonly resume: MapSolution | null;

  private readonly goOn: SoloLadderState | null;
  private readonly queue: WalkEvent[] = [];
  private readonly starts = new Map<string, StartCount>();
  private readonly ninjaAt: number;

  private best: SolvedSection[] = [];
  private told: SolvedSection[];
  private state: SoloLadderState;
  private lastFailed = "";
  private lastTotal = 0;

  private onSection: (to: number) => void = () => {};
  private onNote: (note: string) => void = () => {};
  private onSearched: (sec: Section, rec: StartCount) => void = () => {};

  constructor(col: Collision, made: CourseSource, opts: SoloWalkOpts = {}) {
    this.col = col;
    this.made = made;
    this.o = opts;
    this.ladder = opts.ladder ?? SOLO_LADDER;
    this.resume = opts.resume ?? null;
    this.shapers = opts.shapers ?? soloShapers(col, made);
    const sh = this.shapers;

    if (opts.gated !== undefined) this.gatedSrc = opts.gated;
    else if (sh.weaponGates) {
      const wg = gatesFor(sh, sh.shotgun, col) ?? weaponGatesOf(col, made.course, undefined, { shotgun: sh.shotgun });
      this.gatedSrc = withWeaponGates(col, made, undefined, { shotgun: sh.shotgun, gates: wg });
    } else this.gatedSrc = made;
    this.plainSrc = opts.plain ?? made;
    this.ninjaAt = ninjaFlatOffsetOf(col);
    this.told = this.resume === null ? [] : this.resume.sections.slice();

    this.lastTotal = this.resume === null ? 0 : Math.max(this.resume.total, this.resume.sections.length);

    const kept = this.resume === null ? null : ladderStateOf(this.resume.ladder, reachOfSol(this.resume), this.ladder);
    this.goOn = kept !== null && (kept.rung !== this.ladder[0].name || kept.tried.length > 0) ? kept : null;
    this.state = { rung: this.ladder[0].name, at: -1, tried: [], passed: [], armed: false };
    for (const r of this.ladder) this.tally[r.name] = { runs: 0, ticks: 0, crossed: 0, skipped: 0 };
  }

  takeEvents(): WalkEvent[] {
    return this.queue.splice(0, this.queue.length);
  }

  get reach(): number {
    return reachOfSecs(this.best);
  }

  get ladderState(): SoloLadderState {
    return this.state;
  }

  private line(s: string): void {
    this.o.onLine?.(s);
    if (this.o.events === false) return;
    const n = this.best.length;
    this.queue.push({ t: "progress", done: n, total: Math.max(n, this.lastTotal), section: n, level: 0, note: `ladder: ${s}`, ladder: this.state });
  }

  private offer(route: readonly SolvedSection[], lastPath: number): void {
    const whole = route.length > 0 && route[route.length - 1].to >= lastPath;
    const had = this.best.length > 0 && this.best[this.best.length - 1].to >= lastPath;
    if (!(reachOfSecs(route) > reachOfSecs(this.best) || (whole && !had))) return;
    this.best = route.slice();
    if (this.o.events === false) return;
    let d = 0;
    while (d < this.told.length && d < this.best.length && sameSection(this.told[d], this.best[d])) d++;
    if (d < this.best.length) this.queue.push({ t: "sections", idx: d, secs: this.best.slice(d) });
    this.told = this.best.slice();
  }

  private flush(solver: SoloSolver, lastPath: number): void {
    for (const e of solver.takeEvents()) {
      this.o.onEvent?.(e, this.sim);
      if (e.t === "failed") this.lastFailed = e.why;
      else if (e.t === "section") this.onSection(e.sec.to);
      else if (e.t === "progress") {
        this.onNote(e.note);
        this.lastTotal = Math.max(this.lastTotal, e.total);
        if (this.o.events !== false) this.queue.push({ ...e, ladder: this.state });
      }
    }
    this.offer(solver.bestRoute, lastPath);
  }

  private readonly solveFn: SectionSolver = (c, src, sections, k, start, so) => {
    const inner = this.o.solveFn ?? solveSectionGen;
    const self = this;
    return (function* () {
      const res = yield* inner(c, src, sections, k, start, so);
      const sec = sections[k];
      const key = startKeyOf(sec, start, self.ninjaAt);
      let rec = self.starts.get(key);
      if (rec === undefined) {
        rec = { searches: 0, found: false, quick: false };
        self.starts.set(key, rec);
      }
      rec.searches++;
      if (res.cands.some((x) => x.route !== null)) rec.found = true;
      if (res.quick) rec.quick = true;
      self.onSearched(sec, rec);
      return res;
    })();
  };

  private makeSolver(source: CourseSource, opts: MapSolverOpts, resume: MapSolution | null): SoloSolver {
    const gate = this.o.gate ?? (() => {});
    return this.o.makeSolver !== undefined ? this.o.makeSolver(source, opts, resume, gate) : new MapSolver(this.col, source, opts, resume, gate);
  }

  *run(): Generator<number, MapSolution, void> {
    const sh = this.shapers;
    const col = this.col;
    const ladder = this.ladder;
    const along = this.made.course.along;
    const lastPath = this.made.course.path.length - 1;
    const given = this.o.start === true ? { ...this.o.given, ...SOLO_START_OPTS } : (this.o.given ?? {});
    const scale = this.o.scale ?? 1;
    const wallBudget = this.o.wall ?? SOLO_WALL_TICKS;
    const ignored = SOLO_AUTO_KEYS.filter((k) => given[k] !== undefined);
    if (ignored.length > 0) this.line(`the ladder sets ${ignored.join(", ")} itself (the values given are not used)`);
    const least = Math.max(0, Math.floor(given.maxBack ?? DEFAULT_SOLVER_OPTS.maxBack));
    const gatesOn = this.o.gatesOn ?? sh.weaponGates;
    const resume = this.resume;

    const past = soloPastWall(along, this.o.advance ?? 0);

    let route: MapSolution | null = null;
    let wall: SoloWallState | null = null;

    let furthest = -1;
    let advanceSim = this.sim;
    let firstRun = true;

    let armed = false;

    const goOn = this.goOn;

    let onState = goOn !== null;

    if (goOn !== null && goOn.stood !== undefined && resume !== null) {
      this.state = { ...goOn };
      this.best = resume.sections.slice();
      this.rungIx = Math.max(0, ladder.findIndex((r) => r.name === goOn.rung));

      const turn = this.o.turn?.({ at: goOn.at, tried: new Set(goOn.tried as SoloRungName[]), passed: new Set(goOn.passed as SoloRungName[]) }, resume, null) ?? "";
      if (turn !== "") {
        this.line(`the wall at path ${goOn.at} stood on an earlier visit (tried there ${goOn.tried.join(", ")}); ${turn}`);
        this.stopped = turn;
        return this.over(resume, ladder[this.rungIx], turn);
      }
      this.stands = `${goOn.at} (stood on an earlier visit: tried ${goOn.tried.join(", ")})`;
      this.stopped = `the wall at path ${goOn.at} stands`;
      this.line(`the wall at path ${goOn.at} stood on an earlier visit (tried there ${goOn.tried.join(", ")}): not searched again`);
      return this.over(resume, ladder[this.rungIx], this.stopped);
    }
    if (goOn !== null) {
      this.rungIx = Math.max(0, ladder.findIndex((r) => r.name === goOn.rung));
      wall = { at: goOn.at, tried: new Set(goOn.tried as SoloRungName[]), passed: new Set(goOn.passed as SoloRungName[]) };
      armed = goOn.armed;

      advanceSim = this.sim - (goOn.wallSpent ?? 0);
      this.state = { ...goOn };
      this.line(`going on at rung ${goOn.rung} (the wall at path ${goOn.at}, tried there ${goOn.tried.length === 0 ? "none" : goOn.tried.join(", ")}) from the stored route's path ${reachOfSol(resume)}`);
    }
    let lastRung = ladder[this.rungIx];
    for (;;) {
      const from = firstRun ? resume : route;
      const escalation = !firstRun || onState;
      const at = reachOfSol(from);
      const rung = armedRung(rungAtWall(ladder[this.rungIx], sh, along, at), armed);
      lastRung = rung;
      const gated = rung.weapons && sh.weaponGates;

      const back = gated && from !== null && escalation ? gateToFetch(sh, col, from.sections, at) : -1;

      const soft = !escalation || from === null ? 0 : softTail(from.sections.map((x) => x.to), along, rung, spansAtWall(sh, along, at, rung.flight === "short"), least, back);

      const open = this.o.openExplore === true && !firstRun;
      const openAt = open ? [...this.starts].filter(([, r]) => r.searches >= EXPLORE_LEVEL + 1 && !r.found && !r.quick).map(([k]) => k) : [];
      if (open) this.line(`open explore: ${openAt.length} starts searched through level ${EXPLORE_LEVEL} with no program`);

      const local = at >= 0 ? (this.o.local?.(at, frozenWall(sh, this.made.course, at)) ?? null) : null;
      const rungOpts = soloAutoOptions({ ...given, auto: true }, rung, sh);
      const runOpts = { ...rungOpts, ...(local?.exploreOpts !== undefined ? { exploreOpts: { ...(rungOpts.exploreOpts ?? {}), ...local.exploreOpts } } : {}), ...(escalation ? { resumeSoft: soft } : {}), ...(openAt.length > 0 ? { openAt } : {}) };
      const picked = this.o.runSource?.(rung, gated);
      const runSource = picked?.source ?? (gated ? this.gatedSrc : this.plainSrc);
      const sourceSaid = picked?.said ?? (gatesOn ? (runSource !== this.made ? " with the weapon gates" : " without the weapon gates") : "");
      const solver = this.makeSolver(runSource, { ...runOpts, solveFn: this.solveFn, ...(this.o.exploreFn !== undefined ? { exploreFn: this.o.exploreFn } : {}) }, from);
      if (gated) armed = true;
      this.state = { rung: ladder[this.rungIx].name, at: wall?.at ?? -1, tried: wall === null ? [] : [...wall.tried], passed: wall === null ? [] : [...wall.passed], armed };
      const fromSaid = firstRun && resume !== null ? `from ${this.o.resumeName ?? "the stored route"}'s path ${at} (if the solver takes it)` : `from path ${at}`;
      this.line(`rung ${rung.name}${rung.flight !== ladder[this.rungIx].flight ? ` (no flight: no span at the wall)` : ""}${sourceSaid} ${fromSaid}${soft > 0 ? ` (the last ${soft} sections unsettled${back >= 0 ? `, back to the gate at ${back}` : ""})` : ""}${local !== null ? ` (${local.said})` : ""}: ${JSON.stringify({ ...runOpts, search: undefined })}`);
      const runSim0 = this.sim;
      const stall = stallTicks(rung, scale);
      let saidCrossed = false;

      let own = "";

      const quickWall = this.o.quickWall === true ? new SoloQuickWall() : null;
      const first = firstRun;
      this.onSection = (to) => {
        if (to <= furthest) return;
        furthest = to;
        advanceSim = this.sim;
        own = "";
        quickWall?.reset();
        if (wall !== null && !saidCrossed && past(to, wall.at)) {
          saidCrossed = true;
          this.tally[rung.name].crossed++;
          this.crossed.push(`${wall.at} ${rung.name}`);
          this.line(`the wall at path ${wall.at} crossed by ${rung.name} (path ${to})`);
        }
      };
      this.onNote = (note) => {
        const m = /^resumed with (\d+) sections/.exec(note);
        if (first && m !== null && resume !== null) {
          this.adopted = true;
          took = Number(m[1]);
          furthest = Math.max(furthest, resume.sections[Number(m[1]) - 1]?.to ?? -1);
        }
        if (rung.name === "plain" && / is a wall: /.test(note)) own = note;
      };
      this.onSearched = (sec, rec) => {
        if (quickWall !== null && rung.name === "plain" && sec.tele !== true && sec.from <= furthest && furthest < sec.to && quickWall.searched(rec)) {
          own = `${quickWall.starts} starts of section ${sec.from}-${sec.to}, which holds the furthest path, died at once (quick) and none had a program`;
        }
        if (rung.name !== "plain" || rec.found || rec.quick || rec.searches < 3 || sec.tele === true || !(sec.from <= furthest && furthest < sec.to)) return;
        own = `a start of section ${sec.from}-${sec.to}, which holds the furthest path, had ${rec.searches} searches and no program`;
      };

      const end: { kind: SoloRunEnd } = { kind: "ended" };
      const stopWhy = (): string => {
        const cap = this.o.cap?.(this.sim) ?? "";
        if (cap !== "") {
          end.kind = "cap";
          return cap;
        }
        if (this.sim - advanceSim >= wallBudget * scale) {
          end.kind = "budget";
          return `the wall at path ${furthest} has had its ${((wallBudget * scale) / 1e6).toFixed(1)}M counted ticks`;
        }
        if (own !== "") {
          end.kind = "own";
          return `${rung.name}: the solver's own wall signal (${own})`;
        }
        if (this.sim - Math.max(runSim0, advanceSim) >= stall) {
          end.kind = "stall";
          return `${rung.name}: no section past path ${furthest} in ${(stall / 1e6).toFixed(1)}M counted ticks`;
        }
        return "";
      };

      const gen = solver.run();
      let sol: MapSolution;
      let stoppedWhy = "";

      let took = -1;
      let dropState = false;

      const frozenPassWas = frozenPassOn();
      if (local?.frozenPass === true) setFrozenPass(true);
      try {
        for (;;) {
          const r = gen.next();
          this.flush(solver, lastPath);

          if (first && onState && resume !== null && took !== resume.sections.length) {
            if (r.done !== true) {
              this.sim += r.value;
              solver.stop("the stored route was not taken whole");
              this.flush(solver, lastPath);
            }
            dropState = true;
            sol = resume;
            break;
          }
          if (r.done === true) {
            sol = r.value;
            break;
          }
          this.sim += r.value;
          const why = stopWhy();
          if (why !== "") {
            sol = solver.stop(why);
            this.flush(solver, lastPath);
            stoppedWhy = why;
            break;
          }
          yield r.value;
        }
      } finally {
        if (local?.frozenPass === true) setFrozenPass(frozenPassWas);
      }
      this.onSection = () => {};
      this.onNote = () => {};
      this.onSearched = () => {};
      if (dropState) {
        onState = false;
        wall = null;
        armed = false;
        this.rungIx = 0;
        furthest = -1;
        advanceSim = this.sim;
        this.adopted = false;
        this.state = { rung: ladder[0].name, at: -1, tried: [], passed: [], armed: false };
        this.line(`the solver took ${Math.max(0, took)} of the stored route's ${resume?.sections.length ?? 0} sections: the stored ladder state is not this route's, starting at rung ${ladder[0].name}`);
        continue;
      }
      firstRun = false;
      this.tally[rung.name].runs++;
      this.tally[rung.name].ticks += this.sim - runSim0;
      this.attempts += sol.attempts;
      this.plasmaRejected += solver.plasmaRejected;
      if (route === null || reachOfSol(sol) >= reachOfSol(route)) route = sol;
      this.offer(route.sections, lastPath);
      furthest = Math.max(furthest, reachOfSol(route));
      const P = reachOfSol(route);
      const kind: SoloRunEnd = sol.complete ? "complete" : end.kind;
      const why = kind === "ended" ? `${rung.name}: the solver ended (${this.lastFailed})` : stoppedWhy;
      const step = soloWalkStep(kind, P, wall, this.rungIx, (need) => soloNeedAt(sh, this.made.course, P, need), ladder, past);
      if (step.kind === "done") {
        const done: MapSolution = { ...route, attempts: this.attempts };
        this.end(`walls crossed ${this.crossed.length === 0 ? "none" : this.crossed.join(", ")} | the last rung ${lastRung.name} | counted ticks ${this.sim}`);
        if (this.o.events !== false) this.queue.push({ t: "done", sol: done });
        return done;
      }
      if (step.kind === "stop") {
        this.stopped = stoppedWhy;
        return this.over(route, lastRung, stoppedWhy);
      }
      wall = step.wall;
      for (const x of step.skipped) this.tally[x.name].skipped++;
      const skippedSaid = step.skipped.length > 0 ? `; skipped ${step.skipped.map((x) => `${x.name} (${x.why})`).join(", ")}` : "";
      const last = route.sections[route.sections.length - 1];
      const secSaid = last === undefined ? "no section yet" : `after section ${route.sections.length - 1} ${last.from}-${last.to}`;

      const turn = this.o.turn?.(step.wall, route, step.kind === "next" ? ladder[step.next] : null) ?? "";
      if (turn !== "") {
        this.line(`wall at path ${P} (${secSaid}): ${why}${skippedSaid}; ${turn}`);
        this.stopped = turn;

        this.state = { rung: step.kind === "next" ? ladder[step.next].name : ladder[this.rungIx].name, at: wall.at, tried: [...wall.tried], passed: [...wall.passed], armed, ...(step.kind === "stands" ? { stood: SOLO_WALK_VERSION } : {}), wallSpent: this.sim - advanceSim };
        return this.over(route, lastRung, turn);
      }
      if (step.kind === "stands") {
        this.stands = `${P} (${step.budget ? `its ${((wallBudget * scale) / 1e6).toFixed(1)}M counted ticks spent` : "every rung tried"}: tried ${[...step.wall.tried].join(", ")})`;
        this.line(`the wall at path ${P} (${secSaid}) stands: ${why}${step.budget ? "" : "; every rung has been tried there"}${skippedSaid}`);
        this.stopped = `the wall at path ${P} stands`;

        this.state = { rung: ladder[this.rungIx].name, at: wall.at, tried: [...wall.tried], passed: [...wall.passed], armed, stood: SOLO_WALK_VERSION };
        return this.over(route, lastRung, this.stopped);
      }
      this.line(`wall at path ${P} (${secSaid}): ${rung.name} -> ${ladder[step.next].name} (${why})${skippedSaid}`);
      this.rungIx = step.next;
    }
  }

  private end(s: string): void {
    this.line(s);
  }

  private over(route: MapSolution, last: SoloRung, why: string): MapSolution {
    this.end(`walls crossed ${this.crossed.length === 0 ? "none" : this.crossed.join(", ")}${this.stands !== "" ? ` | stands at ${this.stands}` : ""} | the last rung ${last.name} | counted ticks ${this.sim}`);
    if (this.o.events !== false) this.queue.push({ t: "failed", why });
    return { ...route, attempts: this.attempts, ladder: this.state };
  }
}
