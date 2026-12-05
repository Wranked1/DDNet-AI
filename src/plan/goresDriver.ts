import { float32 } from "../core/float.ts";
import type { Collision } from "../core/collision.ts";
import { freezeTicksOf } from "../core/collision.ts";
import { HOOK_FLYING, HOOK_GRABBED } from "../core/characterCore.ts";
import type { CharacterCore } from "../core/characterCore.ts";
import { PHYSICAL_SIZE } from "../core/tuning.ts";
import type { PlayerInput, TeeState } from "../core/types.ts";
import { emptyInput, simFlagsOf, wireAngleRad } from "../core/types.ts";
import { FLAT_FREEZE_LEFT, FLAT_WEAPON, FLAT_HOOK_STATE, FLAT_HOOK_X, FLAT_HOOK_Y, FLAT_LEFT_WALL, FLAT_POS_X, FLAT_POS_Y, FLAT_TELE_CHECKPOINT, FLAT_TICK, FLAT_VEL_X, FLAT_VEL_Y, PLASMA_SLOT_CODE, PLASMA_SLOT_FIELDS, SimWorld, clockFlatSpansOf, clockUsedOf, draggerCountOf, draggerFlatOffsetOf, flatStrideOf, gunCountOf, plasmaFlatOffsetOf, plasmaSlotsOf } from "../core/world.ts";
import { MAX_CLOCK_BASE, clockDependent, clockworkOf, setClockBase } from "../core/clockwork.ts";
import { LIVE_CLOCK_EVERY_MAX_ROLL, LIVE_CLOCK_MAX_WAIT, clockAlike, clockEveryOk, clockPeriodOf, nextAlike, noAlikeWhy, quietVerdict, quietWindows, runBase } from "../core/liveClock.ts";
import type { ShotsState } from "../core/world.ts";
import { KILL_COOLDOWN_TICKS } from "../bot/killFallback.ts";
import { RACE_FREEZE_OK_TICKS, freezeOkFor } from "./goresJudge.ts";
import { DEFAULT_SEARCH, MACRO_ROOT, PathSearcher, PathWalker, REJOIN_PX_MAX, fieldOfGen, grabPoints, trackDist } from "./pathfind.ts";
import type { PathGoal, PathSearchOpts, Route } from "./pathfind.ts";
import { DROP_GAP_TICKS, FROZEN_KILL_MARGIN_TICKS, JUMP_PX, RESUME_GAP_TICKS, RaceClock, TILE_START, raceLines, raceTileAt } from "./race.ts";
import type { RacePhase, RaceStep } from "./race.ts";
import { LOBBY_EXIT_REACH_TILES } from "./goresCourse.ts";
import type { Section } from "./goresCourse.ts";
import { countFire } from "./duoReplay.ts";
import { clockOutMismatch, joined, stitch } from "./goresMap.ts";
import type { CourseSource, MapSolution, Stitched } from "./goresMap.ts";
import { spawnTiles } from "./route.ts";

const TILE = 32;

const HALF = PHYSICAL_SIZE / 2;

const AIM_SLACK_PX = 2;

const SHIFT_COST = 5;

const GLOBAL_SPREAD = 1;

const APPROACH_MAX_TICKS = 600;
const MAX_APPROACH_FAILS = 2;

const START_FAILS_PER_SPAWN = 2;
const MAX_START_FAILS_MIN = 3;

const MAX_START_FAILS_CAP = 8;

const PREFIX_END_TICKS = 3;

const EVERY_FAILS = 2;

const EVERY_END_TICKS = 4;
const PREFIX_REASK_TICKS = 100;

const MIN_REJOIN_WINDOW_TICKS = 3;
const REJOIN_LOOKBACK_TICKS = 2;
const REJOIN_IMPROVE_EXPANSIONS = 100;

const CORRIDOR_PAST_GATE_TICKS = 10;

const GOAL_JOIN_TICKS = 4;

const REJOIN_CLEARANCE_PX = 12;
const REJOIN_CLEARANCE_COST = 1;

const MIN_LIVE_AHEAD_TICKS = 8;

const MAX_LIVE_AHEAD_TICKS = 64;
const SETTLE_MAX_TICKS = 100;

export const END_HOLD_TICKS = 10;

const EXACT_REACH_PX = LOBBY_EXIT_REACH_TILES * 32;

const FAR_FROM_START_PX = 12 * 32;
const EXACT_MAX_DECISIONS = 120;

const WALK_PLANS_KEPT = 16;
const EXACT_MAX_NODES = 12_000;
const MAX_START_TRIES = 3;

const GIVE_UP_RETRY_TICKS = 1500;
const GIVE_UP_RETRY_MAX_TICKS = 30_000;

const CUT_MIN_TICKS = 25;

const MAX_LINE_FAILS = 2;

const LINE_NEAR_TILES = 3;

const EXACT_MAX_RUN = 40;
const EXACT_RUNS_TRIED = 6;
const EXACT_FINE_PX = 64;

const EXACT_FINE_SHARE = 0.5;

const REST_SPEED = 1 / 256;

const restSpeed = (vx: number, want: number | null): boolean => (want === null ? Math.abs(vx) <= REST_SPEED : vx === want);

const PARTNER_SIM_ID = 1;

const NO_SIM_TEE = 64;

const simIdOf = (id: number, mate: number, simId: number): number => (id === -1 ? -1 : id === mate ? simId : NO_SIM_TEE);

const SHADOW_TICKS = 128;

const MAX_FAILED_SECTIONS = 200;

export type GoresDriverOpts = {

  tolOn: number;
  tolOff: number;

  alignWindow: number;
  holdWindow: number;

  horizon: number;
  holdTicks: number;

  aimThrows: boolean;

  driftDecisions: number;

  rejoinWindowTicks: number;
  rejoinNodes: number;
  rejoinExpansions: number;
  rejoinHoldoffTicks: number;

  rejoinPx: number;
  rejoinSpeed: number;

  corridorPx: number;

  pumpMs: number;
  pumpYields: number;

  frozenKillTicks: number;
  restKillTicks: number;
  deepKillTicks: number;

  stallTicks: number;
  stallGain: number;

  maxRejoinFails: number;
  maxSectionFails: number;

  repeatAfterTicks: number;

  killCooldownTicks: number;

  freshLife: boolean;
  endHold: boolean;

  loopPrefix: boolean;

  cutOnGiveUp: boolean;

  lineWait: boolean;

  ownFreeze: boolean;

  startSeen: boolean;

  killAgain: boolean;

  clockMarkOnly: boolean;

  now?: () => number;

  liveClock?: boolean;

  clockEvery?: boolean;
};

export const RACE_FROZEN_KILL_MARGIN_TICKS = 40;
export const RACE_FROZEN_KILL_TICKS = RACE_FREEZE_OK_TICKS + RACE_FROZEN_KILL_MARGIN_TICKS;

export const GORES_DRIVER_DEFAULTS: GoresDriverOpts = {
  tolOn: 8,
  tolOff: 120,
  alignWindow: 1,
  holdWindow: 6,
  horizon: 30,
  holdTicks: 40,
  aimThrows: false,
  driftDecisions: 3,
  rejoinWindowTicks: 120,
  rejoinNodes: 8000,
  rejoinExpansions: 2000,
  rejoinHoldoffTicks: 40,
  rejoinPx: 6,
  rejoinSpeed: 1,
  corridorPx: 192,
  pumpMs: 4,
  pumpYields: 0,
  frozenKillTicks: 200,
  restKillTicks: 25,
  deepKillTicks: 25,
  stallTicks: 400,
  stallGain: 20,
  maxRejoinFails: 3,
  maxSectionFails: 3,
  repeatAfterTicks: 150,
  killCooldownTicks: KILL_COOLDOWN_TICKS,
  freshLife: false,
  endHold: false,
  loopPrefix: false,
  cutOnGiveUp: false,
  lineWait: false,
  ownFreeze: false,
  startSeen: false,
  killAgain: false,
  clockMarkOnly: false,
};

export const SOLO_KILL_COOLDOWN_TICKS = 75;

export const KILL_AGAIN_MAX = 8;

export const SOLO_RACE_DRIVER_OPTS: Partial<GoresDriverOpts> = {
  freshLife: true,
  endHold: true,
  loopPrefix: true,
  cutOnGiveUp: true,
  lineWait: true,
  ownFreeze: true,
  startSeen: true,
  killAgain: true,
  clockMarkOnly: true,
  killCooldownTicks: SOLO_KILL_COOLDOWN_TICKS,
};

export type GoresStats = {

  attempts: number;
  finishes: number;

  bestTicks: number;
  lastTicks: number;

  failedSections: number[];

  rejoins: number;
  rejoinFails: number;

  kills: number;

  startFails: number;

  shifts: number;
  refound: number;
};

type Head = { inputs: PlayerInput[]; states: Float64Array; grabs: Float64Array | null };
type Play = { head: Head | null; headTicks: number; storedFrom: number };

type Align = { index: number; cost: number; d0: number; near: number };

type Job = {
  gen: Generator<void, Route | null, void>;
  base: number;
  hi: number;
  startTick: number;
  ahead: number;
  hold: PlayerInput | null;
  goalSection: number;
  endStored: number;
  decisions: number;
  done: { route: Route | null } | null;
};
type Bearing = "on" | "drift" | "off";

function routeOf(inputs: PlayerInput[], states: Float64Array, stride: number): Route {
  return { ticks: inputs.length, codes: [], edgeTicks: [], inputs, states, stride, expanded: 0, nodes: 0, ms: 0, simTicks: 0, freezes: 0 };
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const LOCKED_RESPAWNS = 2;

const tapeHasFire = (tape: Stitched): boolean => tape.inputs.some((i) => i.fire !== 0 || i.wantedWeapon !== 0);

function meetMask(col: Collision, tape: Stitched, S: number, live: boolean): Uint8Array {
  const n = tape.inputs.length;
  const mask = new Uint8Array(n + 1);
  const w = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true, liveClock: live });
  w.addTee(0, { x: 0, y: 0 });
  w.loadFlat(0, tape.states, 0, S);
  w.clearEntities();
  w.clearInputEdges(0);
  for (let t = 0; t < n; t++) {
    w.setInput(0, tape.inputs[t]);
    w.step();

    if ((tape.inputs[t].fire & 1) !== 0 || w.liveShotCount() > 0) mask[t + 1] = 1;
  }
  return mask;
}

const FIRE_RELEASE_STEP = 3;

function tapeProblem(sol: MapSolution | null, tape: Stitched, S: number): string | null {
  const n = tape.inputs.length;
  if (n < 1) return "the tape is empty";
  if (tape.states.length % S !== 0 || tape.states.length / S !== n + 1) return "the tape's states are not one more than its inputs";
  const st = tape.states;
  for (let i = 0; i <= n; i++) {
    const o = i * S;
    if (!Number.isFinite(st[o + FLAT_POS_X]) || !Number.isFinite(st[o + FLAT_POS_Y]) || !Number.isFinite(st[o + FLAT_VEL_X]) || !Number.isFinite(st[o + FLAT_VEL_Y]) || !Number.isFinite(st[o + FLAT_FREEZE_LEFT])) return `tick ${i} of the tape has a number that is not finite`;
  }
  let prev = 0;
  for (let k = 0; k < tape.gateAt.length; k++) {
    const g = tape.gateAt[k];
    if (!Number.isInteger(g) || g < prev || g > n) return `section ${k} ends at tick ${g}, out of order or past the tape`;

    if ((g - prev) % 2 !== 0 && !(k === tape.gateAt.length - 1 && sol?.complete === true)) return `section ${k} is ${g - prev} ticks, not an even number`;
    prev = g;
  }
  if (sol !== null) for (let k = 0; k < sol.sections.length; k++) if (sol.sections[k].ticks % 2 !== 0 && !(k === sol.sections.length - 1 && sol.complete)) return `section ${k} of the solution is ${sol.sections[k].ticks} ticks, not an even number`;
  return null;
}

function playableEnd(sol: MapSolution | null, tape: Stitched, S: number): number {
  const n = tape.states.length / S;
  if (sol !== null) {
    for (let i = 1; i < sol.sections.length && i <= tape.gateAt.length; i++) {
      if (!joined(sol.sections[i - 1], sol.sections[i])) return Math.min(tape.gateAt[i - 1], n - 1);
    }
  }
  return n - 1;
}

export class GoresDriver {
  readonly col: Collision;
  readonly source: CourseSource;
  readonly o: GoresDriverOpts;

  readonly clock = new RaceClock();
  readonly stats: GoresStats = { attempts: 0, finishes: 0, bestTicks: -1, lastTicks: -1, failedSections: [], rejoins: 0, rejoinFails: 0, kills: 0, startFails: 0, shifts: 0, refound: 0 };
  private readonly startLines: number;
  private readonly now: () => number;
  private readonly roll: SimWorld;
  private readonly predSim: SimWorld;

  private readonly S: number;
  private readonly pred: Float64Array;

  private readonly base: Float64Array;
  private baseTick = -1;
  private readonly shadow: Float64Array;
  private shadowFrom = -1;
  private shadowCount = 0;
  private readonly aimBuf = emptyInput();

  private partnerTee: TeeState | null = null;
  private partnerInput = emptyInput();
  private rollPartner: SimWorld | null = null;
  private readonly partnerBase: Float64Array;
  private readonly partnerPred: Float64Array;

  private switchSeed: ((sim: SimWorld) => void) | null = null;
  private readonly idle = emptyInput();
  private readonly storedPlay: Play = { head: null, headTicks: 0, storedFrom: 0 };
  private sol: MapSolution | null = null;
  private tape: Stitched | null = null;
  private storedGrabs: Float64Array | null = null;

  private tapeEnd = 0;
  private clipped = false;

  private tapeRests = false;
  private play: Play = this.storedPlay;

  private tapeAt = -1;

  private aligned = false;
  private walker: PathWalker | null = null;
  private approachJob: Generator<void, void, void> | null = null;
  private approachSince = -1;
  private approachFails = 0;

  private settleSince = -1;

  private armSince = -1;

  private exact: { inputs: PlayerInput[]; states: Float64Array; next: number } | null = null;
  private startTries = 0;

  private startLoose = false;
  private job: Job | null = null;
  private lastJobDecisions = 0;
  private jobHoldoff = -1;
  private driftCount = 0;
  private offCount = 0;
  private rejoinFailsRow = 0;

  private lastStored = 0;
  private progressBest = -1e9;
  private progressTick = -1;

  private atPrefixEnd = false;
  private prefixKillAt = -1;
  private waiting = false;
  private gaveUpValue = false;
  private lastKill = -1_000_000;
  private killAsked = -1;

  private killRepeats = 0;

  private killAgainSpent = false;

  private changedUnder = false;

  private prefixAsks = 0;
  private lifeFailed = false;

  private lifeGaveUp = false;
  private finishedAt = -1;

  private restartAsked = false;

  private freshChecked = false;

  startedBefore: (() => boolean) | null = null;

  private endSince = -1;

  private measured = -1;
  private lastStep = -1;

  private onTape = false;

  private tapeLive = false;

  private exactOn = false;

  private gaveUpAt = -1;
  private giveUpWait = GIVE_UP_RETRY_TICKS;

  private cutSection = -1;
  private cutAt = -1;

  private lineJob: Generator<void, void, void> | null = null;
  private lineWalker: PathWalker | null = null;
  private lineFails = 0;
  private atLine = false;

  private lineWalked = false;

  private lineLife = false;
  private lineTileCache: { tx: number; ty: number } | null | undefined = undefined;
  private wasAlive = false;
  private lived = false;

  private played = false;
  private lastPos: { x: number; y: number } | null = null;
  private frozenSince = -1;
  private restSince = -1;
  private deepSince = -1;
  private lastFailedSection = -1;
  private sectionFailRun = 0;

  private startFailRun = 0;
  private readonly startFailsMax: number;

  private readonly spawns: { x: number; y: number }[];

  private sent: { tick: number; input: PlayerInput }[] = [];
  private lastInput: PlayerInput = emptyInput();

  private tapeFire = false;

  private tapeMask: Uint8Array | null = null;
  private predWeapon = -1;
  private fireNoted = false;

  private fireCount = 0;
  private firePrev = 0;
  private inputBefore: PlayerInput | null = null;
  private rollEdge = 0;
  private rollWish = 0;

  private predShots: ShotsState | null = null;
  private baseShots: ShotsState | null = null;
  private shadowShots: (ShotsState | null)[] = [];
  private readonly notes: string[] = [];

  private readonly locked: boolean;

  private t0 = -1;

  private runByEvery = false;
  private everyFails = 0;
  private everyOff = false;
  private clockWaitSaid = false;
  private clockStandSaid = false;
  private lagAsked = false;

  private carrySince = -1;
  private carrySaid = false;

  private lockedRespawn = false;
  private lockedRespawnTried = false;
  private lockedRespawns = 0;

  private clockStuckWhy: string | null = null;
  private clockStuckOrigin = -1;
  private clockStuckQuiet = false;

  private tapeDraggers: ReadonlySet<number> = new Set();
  private tapeGuns: ReadonlySet<number> = new Set();
  private foreign = false;
  private foreignSaid = false;

  private strangers = false;

  constructor(col: Collision, source: CourseSource, opts: Partial<GoresDriverOpts> = {}) {

    if (!float32) throw new Error("the gores driver needs the float physics: setFloat32(true) (core/float.ts)");
    this.col = col;
    this.S = flatStrideOf(col);
    this.pred = new Float64Array(this.S);
    this.partnerBase = new Float64Array(this.S);
    this.partnerPred = new Float64Array(this.S);
    this.base = new Float64Array(this.S);
    this.shadow = new Float64Array(SHADOW_TICKS * this.S);
    this.spawns = spawnTiles(col);
    this.startFailsMax = Math.min(MAX_START_FAILS_CAP, Math.max(MAX_START_FAILS_MIN, START_FAILS_PER_SPAWN * this.spawns.length));
    this.source = source;

    this.o = { ...GORES_DRIVER_DEFAULTS, frozenKillTicks: source.kind === "race" ? freezeOkFor("race", 1, col) + RACE_FROZEN_KILL_MARGIN_TICKS : freezeTicksOf(col) + FROZEN_KILL_MARGIN_TICKS, ...opts };

    this.o.rejoinPx = Number.isFinite(this.o.rejoinPx) ? Math.max(0, Math.min(REJOIN_PX_MAX, this.o.rejoinPx)) : GORES_DRIVER_DEFAULTS.rejoinPx;
    this.o.rejoinSpeed = Number.isFinite(this.o.rejoinSpeed) ? Math.max(0, this.o.rejoinSpeed) : GORES_DRIVER_DEFAULTS.rejoinSpeed;
    this.now = opts.now ?? (() => performance.now());
    this.startLines = raceLines(col).start.length;

    this.roll = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true, liveClock: this.o.liveClock === true });
    this.roll.addTee(0, { x: 0, y: 0 });
    this.predSim = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true, liveClock: this.o.liveClock === true });
    this.predSim.addTee(0, { x: 0, y: 0 });
    this.locked = this.o.liveClock === true && clockDependent(col);
  }

  private clockOrigin(): number {
    const tape = this.tape as Stitched;
    return (this.sol?.clockBase ?? 0) + tape.states[FLAT_TICK];
  }

  private every(land?: number): number | undefined {
    if (this.o.clockEvery !== true || this.everyOff || this.tape === null) return undefined;
    if (land !== undefined && land - this.tape.states[FLAT_TICK] > MAX_CLOCK_BASE) return undefined;
    const every = this.sol?.clockEvery;
    return clockEveryOk(this.col, every, this.clockOrigin()) ? every : undefined;
  }

  get startTick(): number {
    return this.t0;
  }

  get clockLocked(): boolean {
    return this.locked;
  }

  get clockEveryTicks(): number | undefined {
    return this.locked ? this.every() : undefined;
  }

  get clockOriginTick(): number {
    if (this.clockStuckWhy !== null) return this.clockStuckOrigin;
    return this.tape === null ? -1 : this.clockOrigin();
  }

  get clockStuck(): string | null {
    return this.clockStuckWhy;
  }
  get clockStuckNotQuiet(): boolean {
    return this.clockStuckWhy !== null && this.clockStuckQuiet;
  }

  get meetsTeamPick(): boolean {
    return this.tapeDraggers.size > 0 || this.tapeGuns.size > 0;
  }

  private stuck(why: string, origin: number, quiet = false): void {
    if (this.clockStuckWhy !== null) return;
    this.clockStuckWhy = why;
    this.clockStuckOrigin = origin;
    this.clockStuckQuiet = quiet;
    this.note(`the route is not played on this server's clock: ${why}`);
  }

  foreignBeams(draggers: readonly number[], guns: readonly number[] = []): void {
    if (!this.locked || this.t0 < 0 || this.foreign) return;
    const j = draggers.find((d) => this.tapeDraggers.has(d));
    const g = guns.find((d) => this.tapeGuns.has(d));
    if (j === undefined && g === undefined) return;
    this.foreign = true;
    if (!this.foreignSaid) {
      this.foreignSaid = true;
      this.note(j !== undefined ? `dragger ${j}, one the route is pulled by, has its beam on another tee: the run is off its tape` : `turret ${g}, one the route meets, fired at another tee of the team: the run is off its tape`);
    }
  }

  strangersMayPick(on: boolean): void {
    this.strangers = on;
  }

  get phase(): RacePhase {
    if (this.clock.state === "finished") return "done";
    return this.clock.state === "started" || this.startLines === 0 ? "finish" : "start";
  }

  killHold: ((tick: number) => boolean) | null = null;

  get firesTape(): boolean {
    return this.tapeFire;
  }

  get solution(): MapSolution | null {
    return this.sol;
  }

  get playable(): boolean {
    return this.tape !== null;
  }

  noteServerTime(ticks: number): { bot: number; server: number } | null {
    const bot = this.measured;
    if (bot < 0 || Math.abs(ticks - bot) > 500) return null;
    this.measured = -1;
    this.clock.time = ticks;
    this.stats.lastTicks = ticks;
    if (this.stats.bestTicks === bot || ticks < this.stats.bestTicks) this.stats.bestTicks = ticks;
    return { bot, server: ticks };
  }

  get running(): boolean {
    return this.aligned;
  }

  get startPos(): { x: number; y: number } | null {
    const tape = this.tape;
    return tape === null ? null : { x: tape.states[FLAT_POS_X], y: tape.states[FLAT_POS_Y] };
  }

  get killCooldown(): number {
    return this.o.killCooldownTicks;
  }

  get cutBefore(): number {
    return this.cutSection;
  }

  get gaveUp(): boolean {
    return this.gaveUpValue;
  }

  takeNotes(): string[] {
    return this.notes.splice(0, this.notes.length);
  }

  private note(s: string): void {
    this.notes.push(s);
    if (this.notes.length > 50) this.notes.shift();
  }

  noteKill(tick: number): void {
    if (tick > this.lastKill) this.lastKill = tick;
  }

  doing(self: TeeState | null): string {
    const at = self === null ? "" : ` at (${Math.trunc(self.pos.x / TILE)},${Math.trunc(self.pos.y / TILE)})`;
    if (this.phase === "done") return `finished in ${(this.clock.time / 50).toFixed(2)} s`;
    if (this.killRepeats > 0) return `gores${at}: its /kill did not end the life (the server's kill delay), asking again (${this.killRepeats} times)`;
    const sol = this.sol;

    const line = (): string =>
      this.atLine ? "waiting at the start line" : this.lineWalker !== null || this.lineJob !== null ? "walking to the start line" : this.lineTileCache === null ? "waiting where it is (no ground to wait on before the start line)" : this.lineFails >= MAX_LINE_FAILS ? "waiting where it is (the walk to the start line failed)" : this.lineWalked ? "waiting where the walk to the start line ended" : "standing";
    if (this.o.lineWait && (sol === null || (this.tape === null && sol.solvedPrefix === 0))) return `gores${at}: searching for the route, none of it found yet: ${line()}`;
    if (sol === null) return "gores: the map is being solved, standing";
    const solved = `solved ${sol.solvedPrefix} of ${sol.total} sections`;
    if (this.clockStuckWhy !== null) return `gores: ${solved}, not played on this server's clock (${this.clockStuckWhy}), standing`;
    if (this.tape === null) return `gores${this.o.lineWait ? at : ""}: ${solved}, but the solution could not be played, ${this.o.lineWait ? line() : "standing"}`;
    if (this.gaveUpValue) return `${this.startFailRun >= this.startFailsMax ? `gores${at}: giving up after ${this.startFailRun} lives that did not reach the route's start` : `gores${at}: giving up after the same section failed ${this.sectionFailRun} runs in a row`}, ${this.o.lineWait ? line() : "standing"}`;
    const stop = this.clipped ? this.cutNote() : "";
    if (this.waiting) return `gores: ${solved}${stop}, waiting`;
    if (this.tapeFire && this.partnerTee !== null) return `gores${at}: the route fires a weapon and the other bot is on the server, standing`;
    if (this.atPrefixEnd) return `gores${at}: ${this.changedUnder ? "the route changed under the tee" : "at the end of the playable route"} (${solved}${stop}), asking for a restart`;
    if (this.walker !== null || !this.aligned) return `gores${at}: walking to the route's start`;
    const where = `section ${this.sectionOfStored(this.lastStored) + 1} of ${sol.total}`;
    const tail = sol.complete && !this.clipped ? "" : ` (${solved}${stop})`;
    if (this.job !== null) return `gores${at}: ${where}, rejoining the route${tail}`;
    return `gores${at}: ${where}, tick ${this.lastStored} of ${this.tapeEnd}${tail}`;
  }

  private cutNote(): string {
    return this.cutSection >= 0 ? `, it is cut before section ${this.cutSection + 1}, which failed ${this.o.maxSectionFails} runs in a row` : ", it is cut where two sections do not join";
  }

  respawned(): void {
    const atEnd = this.atPrefixEnd;
    this.lived = false;
    this.played = false;
    this.clock.reset();
    this.finishedAt = -1;
    this.restartAsked = false;
    this.lineLife = false;
    this.dropRun();

    if (atEnd && !this.o.loopPrefix) this.waiting = true;
    this.lastPos = null;
    this.resetKillTimers(-1);
    this.killAgainSpent = false;
    this.lifeFailed = false;

    if (this.lifeGaveUp) {
      this.lifeGaveUp = false;
      this.gaveUpValue = false;
      this.gaveUpAt = -1;
    }
  }

  resume(tick: number): void {
    this.resetKillTimers(tick);
    this.job = null;
    this.walker = null;
    this.approachJob = null;
    this.sent = [];
    this.shadowFrom = -1;
    this.baseTick = -1;
    this.lastPos = null;

    if (this.tapeFire && this.firePrev === 1) {
      this.firePrev = 0;
      this.fireCount = (this.fireCount + 1) & 63;
    }
  }

  restart(): boolean {
    if (!this.aligned || this.tape === null) return false;
    this.restartAsked = true;
    return true;
  }

  private dropRun(): void {
    this.changedUnder = false;
    this.prefixAsks = 0;
    this.tapeAt = -1;
    this.endSince = -1;
    this.play = this.storedPlay;
    this.aligned = false;
    this.t0 = -1;
    this.clockWaitSaid = false;
    this.clockStandSaid = false;
    this.lagAsked = false;
    this.carrySince = -1;
    this.carrySaid = false;
    this.lockedRespawn = false;
    this.lockedRespawnTried = false;
    this.foreign = false;
    this.foreignSaid = false;
    this.walker = null;
    this.approachJob = null;
    this.lineWalker = null;
    this.lineJob = null;
    this.lineFails = 0;
    this.atLine = false;
    this.lineWalked = false;
    this.approachSince = -1;
    this.approachFails = 0;
    this.settleSince = -1;
    this.armSince = -1;
    this.exact = null;
    this.startTries = 0;
    this.startLoose = false;
    this.job = null;
    this.jobHoldoff = -1;
    this.driftCount = 0;
    this.offCount = 0;
    this.rejoinFailsRow = 0;
    this.lastStored = 0;
    this.atPrefixEnd = false;
    this.prefixKillAt = -1;
    this.sent = [];
    this.lastInput = emptyInput();
    this.fireCount = 0;
    this.firePrev = 0;
    this.inputBefore = null;
    this.rollEdge = 0;
    this.rollWish = 0;
    this.predShots = null;
    this.baseShots = null;
    this.shadowShots = [];
    this.shadowFrom = -1;
    this.baseTick = -1;
  }

  private resetKillTimers(tick: number): void {
    this.frozenSince = -1;
    this.restSince = -1;
    this.deepSince = -1;
    this.progressBest = -1e9;
    this.progressTick = tick;
    this.killAsked = -1;
    this.killRepeats = 0;
  }

  private forgetFailures(): void {
    this.sectionFailRun = 0;
    this.lastFailedSection = -1;
    this.startFailRun = 0;
  }

  setSolution(sol: MapSolution | null): void {
    this.reset(sol);
    if (sol === null) return;
    let tape: Stitched;
    try {
      tape = stitch(this.col, sol, undefined, this.o.liveClock === true);
    } catch (e) {
      this.note(`the solution does not stitch: ${messageOf(e)}`);
      return;
    }
    this.installTape(sol, tape);
  }

  setTape(sol: MapSolution, tape: Stitched): void {
    this.reset(sol);
    this.installTape(sol, tape);
  }

  private reset(sol: MapSolution | null): void {
    this.waiting = false;
    this.gaveUpValue = false;
    this.gaveUpAt = -1;
    this.giveUpWait = GIVE_UP_RETRY_TICKS;
    this.cutSection = -1;
    this.cutAt = -1;
    this.forgetFailures();
    this.sol = sol;
    this.tape = null;
    this.walkPlans.clear();
    this.storedGrabs = null;
    this.tapeEnd = 0;
    this.clipped = false;
    this.clockStuckWhy = null;
    this.tapeDraggers = new Set();
    this.tapeGuns = new Set();
    this.lockedRespawns = 0;
    this.runByEvery = false;
    this.everyFails = 0;
    this.everyOff = false;
    this.dropRun();
  }

  private installTape(sol: MapSolution, tape: Stitched): void {
    const bad = this.clockOutRefusal(sol) ?? tapeProblem(sol, tape, this.S);
    if (bad !== null) {
      this.note(`the solution is not played: ${bad}`);
      this.tape = null;
      this.storedGrabs = null;
      return;
    }
    const end = playableEnd(sol, tape, this.S);
    if (end < 1) {
      this.note("the solution is not played: its first section has no ticks before a seam that does not join");
      this.tape = null;
      this.storedGrabs = null;
      return;
    }
    if (tapeHasFire(tape) && !(this.source.kind === "race" && this.source.weapons === true)) {
      this.note("the solution is not played: it fires a weapon, and this map's course has none to fire (a race map with a grenade or a jetpack near its way)");
      this.tape = null;
      this.storedGrabs = null;
      return;
    }
    this.sol = sol;
    this.tape = tape;
    this.tapeFire = tapeHasFire(tape);
    this.tapeMask = this.tapeFire ? meetMask(this.col, tape, this.S, this.o.liveClock === true) : null;
    this.tapeEnd = end;
    this.clipped = end < tape.states.length / this.S - 1;
    this.tapeRests = this.restsAt(tape.states);
    if (this.locked) {

      this.clockStuckWhy = null;
      const why = this.quietStart(tape.states, (sol.clockBase ?? 0));
      if (why !== null) {
        this.note(`the solution is not played: ${why}`);
        this.stuck(why, (sol.clockBase ?? 0) + tape.states[FLAT_TICK], true);
        this.tape = null;
        this.storedGrabs = null;
        return;
      }
      const used = clockUsedOf(this.col, tape.states, this.S);
      this.tapeDraggers = used.draggers;
      this.tapeGuns = used.guns;
      this.everyCheck(sol, tape);
      const p = clockPeriodOf(this.col);
      this.note(`the route plays on the server's clock (${p.kind === "periodic" ? `every ${p.period} ticks alike: ${p.what}` : p.kind === "exact" ? (p.never === true ? `on no server tick: ${p.why}` : `only from server tick ${(sol.clockBase ?? 0) + tape.states[FLAT_TICK]}: ${p.why}`) : p.kind}): each run begins on a tick alike its origin`);
    }
    this.storedGrabs = this.o.aimThrows ? grabPoints(routeOf(tape.inputs, tape.states, this.S)) : null;
  }

  private clockOutRefusal(sol: MapSolution): string | null {
    const why = clockOutMismatch(sol, this.col, this.locked);
    if (why !== null) return why;
    if (this.locked && this.o.clockMarkOnly && sol.clockOut !== false) return "a route that does not say it was searched on the clock (the solo race's search without the live clock leaves the clockwork out), and a run on the live clock plays only one that does";
    return null;
  }

  private everyCheck(sol: MapSolution, tape: Stitched): void {
    if (this.o.clockEvery !== true) return;
    const base = sol.clockBase ?? 0;
    const every = sol.clockEvery;
    if (!clockEveryOk(this.col, every, base + tape.states[FLAT_TICK])) return;
    const p = clockPeriodOf(this.col);
    const why = p.kind === "periodic" && p.period > LIVE_CLOCK_EVERY_MAX_ROLL ? `the clockwork's period of ${p.period} ticks is too long to roll the start over (${LIVE_CLOCK_EVERY_MAX_ROLL} at most)` : this.quietStart(tape.states, base, every);
    if (why === null) return;
    this.everyOff = true;
    this.note(`the route's own period of ${every} ticks is not taken, its runs begin by the clockwork's period: ${why}`);
  }

  private quietStart(states: Float64Array, base: number, every?: number): string | null {
    if (!this.tapeRests) return "the route does not begin with the tee lying still, and on a map whose lasers, bullets, draggers, turrets or moving pickups run on the server's clock its first tick is waited for there";
    if (clockworkOf(this.col) === null) return null;

    return quietVerdict(this.col, base, states.subarray(0, this.S), () => this.quietRoll(states, base, every), every);
  }

  private quietRoll(states: Float64Array, base: number, every?: number): string | null {
    const clock = clockworkOf(this.col);
    if (clock === null) return null;
    const keep = clock.base;

    const spans = clockFlatSpansOf(this.col);
    const buf = new Float64Array(this.S);
    const roll = this.roll;
    try {
      for (const w of quietWindows(this.col, base, every)) {
        setClockBase(this.col, w.base);
        roll.clockBase = null;
        this.load(roll, states, 0);
        for (let k = 0; k < w.ticks; k++) {
          roll.setInput(0, this.idle);
          roll.step();
          const core = roll.coreOf(0) as CharacterCore;

          if (!roll.isAlive(0) || roll.freezeTicksOf(0) > 0 || core.pos.x !== states[FLAT_POS_X] || core.pos.y !== states[FLAT_POS_Y] || core.vel.x !== states[FLAT_VEL_X] || core.vel.y !== 0) return `the route's first state is not quiet: lying there with nothing pressed the tee does not stay as it is (base ${w.base}, tick ${k + 1})`;
          if (spans.length > 0) {
            roll.saveFlat(0, buf, 0, this.S);
            for (const [a, b] of spans) for (let j = a; j < b; j++) if (buf[j] !== 0) return `a dragger or a plasma turret reaches the route's first state (base ${w.base}, tick ${k + 1})`;
          }
        }
      }
    } finally {
      setClockBase(this.col, keep);
      roll.clockBase = null;
    }
    return null;
  }

  private clockCarried(pred: Float64Array, self: TeeState): string | null {
    const s = (this.tape as Stitched).states;
    const dg = draggerFlatOffsetOf(this.col);
    if (dg >= 0) {
      for (let j = 0; j < draggerCountOf(this.col); j++) {
        const a = pred[dg + j];
        const b = s[dg + j];
        if ((a >= 2) !== (b >= 2)) return `${a >= 2 ? "a" : "no"} beam of dragger ${j}`;
        if (a % 2 !== b % 2) return `${a % 2 === 1 ? "a" : "no"} pick of dragger ${j}`;
        if (b < 2 && (self.dragFor?.[j] ?? -1) >= 0) return `a beam of dragger ${j} (the snapshot's)`;
      }
    }
    const pg = plasmaFlatOffsetOf(this.col);
    if (pg >= 0) {
      const span = clockFlatSpansOf(this.col).find(([a]) => a === pg) as [number, number];
      const guns = gunCountOf(this.col);
      for (let j = span[0]; j < span[1]; j++) if (pred[j] !== s[j]) return j - pg < guns ? `another clock of plasma turret ${j - pg}` : "another plasma bullet in flight";
      let tapeShots = 0;
      for (let k = 0; k < plasmaSlotsOf(this.col); k++) if (s[pg + guns + PLASMA_SLOT_FIELDS * k + PLASMA_SLOT_CODE] >= 1) tapeShots++;
      if ((self.plasmaFor?.shots.length ?? 0) > tapeShots) return "a plasma bullet in flight (the snapshot's)";
    }
    return null;
  }

  extend(sol: MapSolution): void {
    let tape: Stitched;
    try {
      tape = stitch(this.col, sol, undefined, this.o.liveClock === true);
    } catch (e) {
      this.note(`the longer solution does not stitch, keeping the old one: ${messageOf(e)}`);
      return;
    }
    this.extendWith(sol, tape);
  }

  extendTape(sol: MapSolution, tape: Stitched): void {
    this.extendWith(sol, tape);
  }

  private extendWith(sol: MapSolution, tape: Stitched): void {
    const bad = this.clockOutRefusal(sol) ?? tapeProblem(sol, tape, this.S);
    if (bad !== null || playableEnd(sol, tape, this.S) < 1) {
      this.note(`the longer solution is not played, keeping the old one: ${bad ?? "its first section has no ticks before a seam that does not join"}`);
      return;
    }
    if (tapeHasFire(tape) && !(this.source.kind === "race" && this.source.weapons === true)) {
      this.note("the longer solution is not played, keeping the old one: it fires a weapon, and this map's course has none to fire");
      return;
    }
    const old = this.tape;
    if (old === null) {
      this.setTape(sol, tape);
      return;
    }
    const oldN = old.states.length / this.S;
    const newN = tape.states.length / this.S;
    const oldEnd = this.tapeEnd;

    const oldEvery = this.sol?.clockEvery;
    const clockMoved = this.locked && (!clockAlike(this.col, this.clockOrigin(), (sol.clockBase ?? 0) + tape.states[FLAT_TICK]) || sol.clockEvery !== oldEvery);
    let same = 0;
    const lim = Math.min(oldN, newN);
    while (!clockMoved && same < lim && sameState(old.states, tape.states, same, this.S)) same++;
    const changed = same < oldN;

    if (this.locked && same === 0) {
      const was = this.tapeRests;
      this.tapeRests = this.restsAt(tape.states);
      const why = this.quietStart(tape.states, sol.clockBase ?? 0);
      this.tapeRests = was;
      if (why !== null) {
        this.note(`the longer solution is not played, keeping the old one: ${why}`);
        return;
      }

      this.clockStuckWhy = null;
    }
    const failedStart = this.lastFailedSection < 0 ? -1 : this.lastFailedSection === 0 ? 0 : (old.gateAt[this.lastFailedSection - 1] ?? 0);
    const reach = this.tapeAt < 0 ? -1 : Math.max(this.storedIndexOf(this.tapeAt), this.play.head === null ? 0 : this.play.storedFrom);

    const heldAtEnd = this.atPrefixEnd;
    const keep = this.tapeAt >= 0 && (!changed || reach + this.o.horizon < same);
    this.sol = sol;
    this.tape = tape;

    if (this.locked) {
      const used = clockUsedOf(this.col, tape.states, this.S);
      this.tapeDraggers = used.draggers;
      this.tapeGuns = used.guns;

      if (same === 0 || sol.clockEvery !== oldEvery) this.everyCheck(sol, tape);
    }
    this.tapeFire = tapeHasFire(tape);
    this.tapeMask = this.tapeFire ? meetMask(this.col, tape, this.S, this.o.liveClock === true) : null;
    this.walkPlans.clear();
    this.tapeEnd = playableEnd(sol, tape, this.S);
    this.clipped = this.tapeEnd < newN - 1;
    this.tapeRests = this.restsAt(tape.states);
    this.storedGrabs = this.o.aimThrows ? grabPoints(routeOf(tape.inputs, tape.states, this.S)) : null;

    if (this.cutSection >= 0) {
      const k = this.cutSection;
      if (newN > oldN || same <= this.sectionStart(old, k)) {
        this.giveUpWait = GIVE_UP_RETRY_TICKS;
        this.uncut(`the route changed: trying section ${k + 1} again`);
      } else {
        this.tapeEnd = Math.min(this.tapeEnd, this.sectionStart(tape, k));
        this.clipped = true;
      }
    }

    const more = this.tapeEnd > oldEnd || same <= oldEnd;
    const wake = this.clipped ? more : newN > oldN || changed || sol.complete;

    const holdOn = this.o.loopPrefix && heldAtEnd;
    if (wake && !holdOn) {
      this.waiting = false;
      this.atPrefixEnd = false;
      this.prefixKillAt = -1;
    }
    if (this.gaveUpValue && (newN > oldN || same <= failedStart)) {
      this.gaveUpValue = false;
      this.gaveUpAt = -1;
      this.giveUpWait = GIVE_UP_RETRY_TICKS;
      this.forgetFailures();
    }

    if (this.job !== null && changed && Math.max(this.job.endStored, old.gateAt[this.job.goalSection] ?? oldEnd) >= same) this.job = null;
    if (holdOn) {
      this.note(`the solution grew to ${sol.solvedPrefix} of ${sol.total} sections while the tee was held at the end of the playable route: its /kill stands, the next life plays the longer route`);
      return;
    }
    if (keep && !(wake && heldAtEnd)) {
      this.note(`the solution grew to ${sol.solvedPrefix} of ${sol.total} sections, place kept`);
      return;
    }

    if (this.o.loopPrefix && !keep && this.tapeAt >= 0 && this.aligned && same <= reach) {
      this.note(`the solution changed under the tee (from tick ${same} on, the tee at tick ${reach}): /kill, the next life plays it from the start`);
      this.tapeAt = -1;
      this.play = this.storedPlay;
      this.job = null;
      this.walker = null;
      this.approachJob = null;
      this.driftCount = 0;
      this.offCount = 0;
      this.atPrefixEnd = true;
      this.changedUnder = true;
      this.prefixAsks = 0;
      this.prefixKillAt = -1;
      return;
    }

    if (clockMoved && this.t0 >= 0) {
      this.note(`the route's clock origin or its own period changed under the run begun on server tick ${this.t0}: that run is not played on`);
      this.aligned = false;
      this.t0 = -1;
      this.runByEvery = false;
    }
    if (keep) this.note(`the solution grew to ${sol.solvedPrefix} of ${sol.total} sections, the tee was held at the end of the playable route: finding the route again`);
    else if (this.tapeAt >= 0) this.note(`the solution changed under the tee (from tick ${same} on): finding the route again`);
    this.tapeAt = -1;
    this.play = this.storedPlay;
    this.job = null;
    this.walker = null;
    this.approachJob = null;
    this.driftCount = 0;
    this.offCount = 0;
  }

  step(self: TeeState, tick: number, lag: number): RaceStep {
    let r: RaceStep;
    this.walkSearched = false;
    try {
      r = this.decide(self, tick, lag);

      const keepFire = this.tapeFire && this.tapeLive;
      if ((r.input.fire !== 0 && !keepFire) || (self.hookedPlayer >= 0 && r.input.hook !== 0)) {
        r = { ...r, input: { ...r.input, fire: keepFire ? r.input.fire : 0, hook: self.hookedPlayer >= 0 ? 0 : r.input.hook } };
      }
    } catch (e) {
      this.job = null;
      this.walker = null;
      this.approachJob = null;
      this.note(`step failed: ${messageOf(e)}`);
      r = { input: this.idle, kill: false };
    }
    if (self.alive) {

      const decided = r.input;
      if (this.tapeFire) r = { ...r, input: this.wire(decided, this.predWeapon) };
      this.sent.push({ tick, input: r.input });
      while (this.sent.length > 0 && this.sent[0].tick + lag + 4 < tick) this.inputBefore = (this.sent.shift() as { input: PlayerInput }).input;
      if (decided !== this.idle) {
        this.lastInput = decided;
        this.played = true;
      }
      try {
        this.castShadow(tick, lag);
      } catch {
        this.shadowFrom = -1;
      }
    } else this.shadowFrom = -1;
    return r;
  }

  private decide(self: TeeState, tick: number, lag: number): RaceStep {
    if (this.lastStep >= 0) {
      const gap = tick - this.lastStep;
      if (gap > DROP_GAP_TICKS) this.resume(tick);
      else if (gap > RESUME_GAP_TICKS) this.resetKillTimers(tick);
    }
    this.lastStep = tick;
    this.onTape = false;
    this.tapeLive = false;
    this.exactOn = false;
    if (!self.alive) {
      this.wasAlive = false;
      this.freshChecked = true;
      return { input: this.idle, kill: false };
    }
    if (!this.wasAlive) {
      this.wasAlive = true;
      this.respawned();
    }

    const prev = this.lastPos;
    const jumped = prev !== null && Math.hypot(self.pos.x - prev.x, self.pos.y - prev.y) > JUMP_PX;
    const seen = this.clock.observe(this.col, prev === null || jumped ? self.pos : prev, self.pos, tick);
    this.lastPos = { x: self.pos.x, y: self.pos.y };
    if (seen === "finish") {
      this.note(`finished in ${(this.clock.time / 50).toFixed(2)} s`);
      this.finishedAt = tick;
      this.stats.finishes++;
      this.stats.lastTicks = this.clock.time;
      this.measured = this.clock.time;
      if (this.stats.bestTicks < 0 || this.clock.time < this.stats.bestTicks) this.stats.bestTicks = this.clock.time;
      this.forgetFailures();

      this.giveUpWait = GIVE_UP_RETRY_TICKS;
    }
    if (this.phase === "done") {
      const again = this.o.repeatAfterTicks > 0 && this.finishedAt >= 0 && tick - this.finishedAt >= this.o.repeatAfterTicks && tick - this.lastKill >= this.o.killCooldownTicks && !(this.killHold !== null && this.killHold(tick));
      if (again) {
        this.lastKill = tick;

        this.finishedAt = tick;
        this.note("/kill: the run is over, running it again");
      }
      return { input: this.idle, kill: again };
    }

    if (this.gaveUpValue && this.gaveUpAt > tick) this.gaveUpAt = tick;
    if (this.gaveUpValue && this.gaveUpAt >= 0 && tick - this.gaveUpAt >= this.giveUpWait) {
      this.gaveUpValue = false;
      this.gaveUpAt = -1;
      this.forgetFailures();

      if (this.lifeGaveUp) {
        this.resetKillTimers(tick);
        this.rejoinFailsRow = 0;
        this.approachFails = 0;
        this.approachSince = -1;
      }
      this.note(`trying the route again (after ${Math.round(this.giveUpWait / 50)} s; the next wait is ${Math.round(Math.min(GIVE_UP_RETRY_MAX_TICKS, this.giveUpWait * 2) / 50)} s)`);
      this.giveUpWait = Math.min(GIVE_UP_RETRY_MAX_TICKS, this.giveUpWait * 2);
    }
    if (this.gaveUpValue && this.gaveUpAt < 0) this.gaveUpAt = tick;

    if (this.cutSection >= 0) {
      if (this.cutAt < 0 || this.cutAt > tick) this.cutAt = tick;
      else if (tick - this.cutAt >= this.giveUpWait) {
        const k = this.cutSection;
        this.uncut(`trying section ${k + 1} again (after ${Math.round(this.giveUpWait / 50)} s; the next wait is ${Math.round(Math.min(GIVE_UP_RETRY_MAX_TICKS, this.giveUpWait * 2) / 50)} s)`);
        this.giveUpWait = Math.min(GIVE_UP_RETRY_MAX_TICKS, this.giveUpWait * 2);
      }
    }

    if (this.o.killAgain && !this.killAgainSpent && this.killAsked >= 0) {
      if (tick - this.killAsked < this.o.killCooldownTicks) return { input: this.idle, kill: false };
      if (this.killRepeats >= KILL_AGAIN_MAX) {

        this.note(`/kill: asked again ${this.killRepeats} times and the life goes on (the server's kill delay is far longer than the gap): going on in this life`);
        this.killAgainSpent = true;
        this.killAsked = -1;
        this.killRepeats = 0;
      } else {
        this.lastKill = tick;
        this.killAsked = tick;
        if (this.killRepeats++ === 0) this.note("/kill: the last one did not end the life (a server with a longer kill delay drops a /kill that comes too soon after the one before), asking again until it does");
        return { input: this.idle, kill: true };
      }
    }
    if (this.o.lineWait && !this.waiting && (this.gaveUpValue || this.tape === null)) return this.toLine(self, tick, lag);

    if (this.gaveUpValue || this.tape === null || this.waiting || this.clockStuckWhy !== null) return { input: this.idle, kill: false };

    this.lineWalker = null;
    this.lineJob = null;
    this.atLine = false;

    if (this.tapeFire && this.partnerTee !== null) {
      if (!this.fireNoted) {
        this.fireNoted = true;
        this.note("the route fires a weapon and the other bot is on the server: standing (a blast would push it off its route)");
      }
      return { input: this.idle, kill: false };
    }
    this.fireNoted = false;
    if (!this.lived) {
      this.lived = true;
      this.stats.attempts++;
    }
    if (this.atPrefixEnd) return this.prefixEnd(self, tick, lag);

    if (this.killAsked >= 0 && tick - this.killAsked < this.o.killCooldownTicks) return { input: this.idle, kill: false };
    this.killAsked = -1;

    if (this.lineLife && !this.aligned && this.tape !== null) {
      if (!this.farFrom(self.pos.x, self.pos.y, this.tape.states[FLAT_POS_X], this.tape.states[FLAT_POS_Y])) this.lineLife = false;
      else if (tick - this.lastKill >= this.o.killCooldownTicks) {
        this.lineLife = false;
        this.lastKill = tick;
        this.killAsked = tick;
        this.note("/kill: a route to play, and the tee waits at the start line far from where it begins: the run from the spawn");
        return { input: this.idle, kill: true };
      } else return { input: this.idle, kill: false };
    }
    if (this.restartAsked && tick - this.lastKill >= this.o.killCooldownTicks) {
      this.restartAsked = false;
      this.lastKill = tick;
      this.killAsked = tick;
      this.note("/kill: a new run after a long hold");
      return { input: this.idle, kill: true };
    }
    if (this.o.freshLife && !this.freshChecked) {
      this.freshChecked = true;
      if (!this.aligned && this.startedBefore?.() === true && tick - this.lastKill >= this.o.killCooldownTicks) {
        this.lastKill = tick;
        this.killAsked = tick;
        this.note("/kill: the run starts from a fresh life (the server's clock may have started before the route)");
        return { input: this.idle, kill: true };
      }
    }
    const why = this.killReason(self, tick);
    if (why !== null && tick - this.lastKill >= this.o.killCooldownTicks) {

      if (this.o.killAgain && this.killAgainSpent && this.lifeFailed) {
        this.lastKill = tick;
        this.killAsked = tick;
        if (!this.gaveUpValue) {
          this.gaveUpValue = true;
          this.gaveUpAt = tick;
          this.lifeGaveUp = true;
          this.note(`/kill: ${why}, and no /kill is taken in this life: giving up the run, ${this.o.lineWait ? "to the start line" : "standing"}`);
        }
        return { input: this.idle, kill: true };
      }
      this.lastKill = tick;
      this.killAsked = tick;
      this.stats.kills++;

      if (!(this.o.killAgain && this.lifeFailed)) {
        this.lifeFailed = true;
        if (this.aligned) this.recordFailure();
        else this.recordStartFailure();
      }
      this.note(`/kill: ${why}`);
      return { input: this.idle, kill: true };
    }
    return this.control(self, tick, lag);
  }

  private recordStartFailure(): void {
    this.startFailRun++;
    this.stats.startFails++;
    if (this.startFailRun >= this.startFailsMax && !this.gaveUpValue) {
      this.gaveUpValue = true;
      this.note(`the route's start was not reached in ${this.startFailRun} lives in a row, giving up and standing`);
    }
  }

  private recordFailure(): void {
    const k = this.sectionOfStored(this.lastStored);
    this.stats.failedSections.push(k);
    if (this.stats.failedSections.length > MAX_FAILED_SECTIONS) this.stats.failedSections.shift();
    this.sectionFailRun = k === this.lastFailedSection ? this.sectionFailRun + 1 : 1;
    this.lastFailedSection = k;
    if (this.sectionFailRun >= this.o.maxSectionFails && !this.gaveUpValue) {

      const cut = this.o.cutOnGiveUp && this.tape !== null ? Math.min(this.tapeEnd, this.sectionStart(this.tape, k)) : 0;
      if (cut >= CUT_MIN_TICKS) {
        this.cutSection = k;
        this.cutAt = -1;
        this.tapeEnd = cut;
        this.clipped = true;
        this.note(`section ${k + 1} failed ${this.sectionFailRun} runs in a row: playing the route up to it, and it again when the route changes or in ${Math.round(this.giveUpWait / 50)} s`);
        this.forgetFailures();
        return;
      }
      this.gaveUpValue = true;
      this.note(`section ${k + 1} failed ${this.sectionFailRun} runs in a row, giving up and ${this.o.lineWait ? "waiting at the start line" : "standing"}`);
    }
  }

  private sectionStart(tape: Stitched, k: number): number {
    return k <= 0 ? 0 : (tape.gateAt[k - 1] ?? this.tapeEnd);
  }

  private uncut(why: string): void {
    if (this.cutSection < 0) return;
    this.cutSection = -1;
    this.cutAt = -1;
    this.forgetFailures();
    const sol = this.sol;
    const tape = this.tape;
    if (sol !== null && tape !== null) {
      this.tapeEnd = playableEnd(sol, tape, this.S);
      this.clipped = this.tapeEnd < tape.states.length / this.S - 1;
    }
    this.note(why);
  }

  private killReason(self: TeeState, tick: number): string | null {
    const here = { tx: Math.trunc(self.pos.x / TILE), ty: Math.trunc(self.pos.y / TILE) };
    if (this.progressTick < 0) this.progressTick = tick;
    if (self.frozen) {
      if (this.frozenSince < 0) this.frozenSince = tick;
    } else this.frozenSince = -1;
    const onFreeze = this.col.isAnyFreeze(self.pos.x, self.pos.y);
    const atRest = Math.abs(self.vel.x) < 0.5 && Math.abs(self.vel.y) < 0.5;
    if (self.frozen && onFreeze && atRest) {
      if (this.restSince < 0) this.restSince = tick;
    } else this.restSince = -1;
    if (self.deepFrozen === true) {
      if (this.deepSince < 0) this.deepSince = tick;
    } else this.deepSince = -1;
    if (this.deepSince >= 0 && tick - this.deepSince >= this.o.deepKillTicks) return "deep-frozen";
    if (this.restSince >= 0 && tick - this.restSince >= this.o.restKillTicks) return `lying in the freeze at (${here.tx},${here.ty})`;
    if (this.frozenSince >= 0 && tick - this.frozenSince >= this.o.frozenKillTicks) return `frozen for ${tick - this.frozenSince} ticks`;

    const approaching = !this.aligned && this.approachSince >= 0 && tick - this.approachSince < APPROACH_MAX_TICKS;
    if (!approaching && tick - this.progressTick >= this.o.stallTicks) return `no progress along the route for ${tick - this.progressTick} ticks at (${here.tx},${here.ty})`;
    if (this.rejoinFailsRow >= this.o.maxRejoinFails) return `${this.rejoinFailsRow} rejoin searches failed in a row at (${here.tx},${here.ty})`;
    if (this.approachFails > MAX_APPROACH_FAILS) return "could not walk to the route's start";
    return null;
  }

  private control(self: TeeState, tick: number, lag: number): RaceStep {
    const pred = this.predict(self, tick, lag);
    const expected = this.tapeAt;

    let al = this.locked && this.aligned && this.t0 >= 0 ? this.alignWindow(pred, tick + lag - this.t0, 0) : this.align(pred);

    if (!this.aligned) {

      const moving = Math.abs(pred[FLAT_VEL_X]) > 0.01 || Math.abs(pred[FLAT_VEL_Y]) > 0.01;

      if (moving && this.bearingOf(al) !== "on" && !this.played && pred[FLAT_FREEZE_LEFT] <= 0 && this.holdScore(pred, this.idle) < 1e5 - this.o.holdTicks) {
        if (this.settleSince < 0) this.settleSince = tick;
        if (tick - this.settleSince < SETTLE_MAX_TICKS) {
          this.progressTick = tick;
          return { input: this.idle, kill: false };
        }
      }

      if (this.tapeFire && this.tape !== null && pred[FLAT_WEAPON] !== this.tape.states[FLAT_WEAPON] && (this.armSince < 0 || tick - this.armSince < SETTLE_MAX_TICKS) && this.holdScore(pred, this.idle) < 1e5 - this.o.holdTicks) {
        if (this.armSince < 0) this.armSince = tick;
        this.progressTick = tick;
        return { input: { ...this.idle, wantedWeapon: this.tape.states[FLAT_WEAPON] + 1 }, kill: false };
      }

      if (this.runByEvery) {
        this.runByEvery = false;
        if (++this.everyFails >= EVERY_FAILS) {
          this.everyOff = true;
          this.note(`${this.everyFails} runs in a row begun by the route's own period of ${this.sol?.clockEvery} ticks did not play the route to its end: its runs begin by the clockwork's period from here on`);
        }
      }

      const parity = (((tick + lag) % 2) + 2) % 2;
      const nextRun = this.locked ? (nextAlike(this.col, this.clockOrigin(), tick + lag, parity, this.every(tick + lag)) ?? nextAlike(this.col, this.clockOrigin(), tick + lag, undefined, this.every(tick + lag))) : null;
      if (nextRun !== null && nextRun - (tick + lag) > LIVE_CLOCK_MAX_WAIT) {
        if (!this.clockStandSaid) {
          this.clockStandSaid = true;
          this.note(`the route plays from server tick ${nextRun} on: standing till ${nextRun - LIVE_CLOCK_MAX_WAIT}, now ${tick + lag}`);
        }
        this.progressTick = tick;
        return { input: this.idle, kill: false };
      }

      const input = this.lockedRespawn ? this.idle : this.startInput(pred, al, self, tick, lag);
      if (this.lockedRespawn) {
        if (tick - this.lastKill >= this.o.killCooldownTicks) {
          this.lockedRespawn = false;
          this.lockedRespawns++;
          this.lastKill = tick;
          this.killAsked = tick;
          this.stats.kills++;
          this.note("/kill: no exact way onto the route's start with its own speed from here, and a clock-locked run begins exactly: a fresh life on the spawn");
          return { input: this.idle, kill: true };
        }
        this.progressTick = tick;
        return { input: this.idle, kill: false };
      }
      if (input !== null) return { input, kill: false };

      if (this.locked) {
        const land = tick + lag;
        const origin = this.clockOrigin();
        const every = this.every(land);
        if (!clockAlike(this.col, origin, land, every)) {
          const next = nextAlike(this.col, origin, land, ((land % 2) + 2) % 2, every);
          const other = nextAlike(this.col, origin, land + 1, ((land + 1) % 2 + 2) % 2, every);

          if (next === null && other === null) {
            this.stuck(`no server tick from ${land} on is alike the route's clock origin ${origin} (${noAlikeWhy(this.col)})`, origin);
            return { input: this.idle, kill: false };
          }

          if (next === null && !this.lagAsked && other !== null) {
            this.lagAsked = true;
            this.note(`on the route's start: its clock origin ${origin} is of the other parity than the ticks this lead lands on: a tick more of lead`);
            this.progressTick = tick;
            return { input: this.idle, kill: false, lagPlus: 1 };
          }
          if (!this.clockWaitSaid) {
            this.clockWaitSaid = true;
            this.note(next === null ? `on the route's start: no tick of this parity is alike the route's clock origin ${origin} from ${land} on (${clockPeriodOf(this.col).kind}): standing` : `on the route's start: waiting for server tick ${next} (alike the route's clock origin ${origin}), now ${land}`);
          }
          this.progressTick = tick;
          return { input: this.idle, kill: false };
        }

        const carried = this.clockCarried(pred, self);
        if (carried !== null) {
          if (this.carrySince < 0) this.carrySince = tick;
          if (tick - this.carrySince > LIVE_CLOCK_MAX_WAIT && tick - this.lastKill >= this.o.killCooldownTicks) {
            this.lastKill = tick;
            this.killAsked = tick;
            this.stats.kills++;
            this.note(`/kill: on the route's start the tee has carried ${carried} for ${tick - this.carrySince} ticks, which the route's first state does not have: a fresh life on the spawn`);
            return { input: this.idle, kill: true };
          }
          if (!this.carrySaid) {
            this.carrySaid = true;
            this.note(`on the route's start on server tick ${land}: the tee carries ${carried}, which the route's first state does not have: waiting for the next tick alike the route's clock origin ${origin}`);
          }
          this.progressTick = tick;
          return { input: this.idle, kill: false };
        }

        this.t0 = land;
        this.lockedRespawns = 0;

        this.runByEvery = every !== undefined && !clockAlike(this.col, origin, land);
        setClockBase(this.col, runBase(this.col, this.sol?.clockBase ?? 0, (this.tape as Stitched).states[FLAT_TICK], land, every));

        this.shadowFrom = -1;
        al = this.alignWindow(pred, 0, 0);
        this.note(`the run begins: tape tick 0 lands on server tick ${land} (the route's clock origin ${origin}${this.runByEvery ? `, by the route's own period of ${every} ticks` : ""}, the worlds' base ${clockworkOf(this.col)?.base})`);
      }
      this.aligned = true;
      this.startFailRun = 0;
      this.walker = null;
      this.approachJob = null;
      this.exact = null;
      this.progressTick = tick;
    }
    const frozen = pred[FLAT_FREEZE_LEFT] > 0;
    let installed = false;
    let bearing = this.bearingOf(al);

    if (this.locked) {

      if (tick + lag - this.t0 > this.playLength() - 2) return { input: this.idle, kill: false };

      if (this.foreign) bearing = "off";
      if (bearing === "off") {
        if (tick - this.lastKill >= this.o.killCooldownTicks) {
          this.lastKill = tick;
          this.killAsked = tick;
          this.stats.kills++;

          const blame = this.foreign ? "; not counted against the route: another tee holds its dragger or turret" : this.strangers ? "; not counted against the route: other players share the bot's team, and one out of view may hold its dragger or turret" : "";
          if (blame === "") this.recordFailure();
          this.note(`/kill: off the route at tape tick ${tick + lag - this.t0} (cost ${al.cost === Infinity ? "dies" : al.cost.toFixed(1)}): a clock-locked run is not rejoined${blame}`);
          return { input: this.idle, kill: true };
        }
        this.offCount++;
        return { input: this.hold(pred, al), kill: false };
      }
      this.driftCount = 0;
      this.offCount = 0;
      this.noteProgress(al.index, tick);

      if (this.runByEvery && al.index >= this.playLength() - EVERY_END_TICKS) {
        this.runByEvery = false;
        this.everyFails = 0;
      }
      if (expected >= 0 && al.index !== Math.min(expected, this.playLength() - 2)) this.stats.shifts++;
      if ((this.clipped || !(this.sol?.complete ?? false)) && al.index >= this.playLength() - PREFIX_END_TICKS) {
        this.atPrefixEnd = true;
        this.note(`end of the playable route (${this.sol?.solvedPrefix ?? 0} of ${this.sol?.total ?? 0} sections${this.clipped ? this.cutNote() : ""}): asking for a /kill and ${this.o.loopPrefix ? "playing it again" : "waiting for more"}`);
        return this.prefixEnd(self, tick, lag);
      }
      const input = this.inputAt(al.index, pred[FLAT_POS_X], pred[FLAT_POS_Y], pred[FLAT_VEL_X], pred[FLAT_VEL_Y], emptyInput());
      this.tapeAt = al.index + 2;
      this.lastStored = this.storedIndexOf(al.index);
      this.onTape = bearing === "on";
      this.tapeLive = true;
      return { input, kill: false };
    }
    if (bearing !== "on" && this.o.endHold && this.pastWholeEnd(tick, lag)) {
      const N = this.playLength();
      this.tapeAt = Math.max(this.tapeAt, N - 1);
      this.onTape = false;
      this.tapeLive = false;
      return { input: this.inputAt(N - 2, pred[FLAT_POS_X], pred[FLAT_POS_Y], pred[FLAT_VEL_X], pred[FLAT_VEL_Y], emptyInput()), kill: false };
    }
    if (bearing === "on") {
      this.job = null;
      this.driftCount = 0;
      this.offCount = 0;
      this.rejoinFailsRow = 0;
    } else {
      this.driftCount = bearing === "drift" ? this.driftCount + 1 : 0;

      const wanted = !frozen && (bearing === "off" || (tick >= this.jobHoldoff && this.driftCount >= this.o.driftDecisions));

      if (this.job !== null && this.job.hold === null && bearing === "off") this.job = null;
      if (this.job === null && wanted) {
        this.job = this.startJob(pred, tick, al, bearing);
        if (this.job === null) this.failedSearch(bearing, tick, "no tape ahead to rejoin");
      }
      const job = this.job;
      if (job !== null) {
        if (job.done === null) {
          job.decisions++;
          try {
            const r = this.pumpGen(job.gen);
            if (r !== null) {
              job.done = { route: r.value };
              this.lastJobDecisions = job.decisions;
            }
          } catch (e) {
            this.note(`rejoin search failed: ${messageOf(e)}`);
            job.done = { route: null };
          }
        }

        const turn = job.startTick + (job.ahead > 0 ? job.ahead : MIN_LIVE_AHEAD_TICKS);
        if (job.done === null && tick >= turn && (this.o.pumpMs > 0 || this.o.pumpYields > 0)) {

          this.job = null;
          this.lastJobDecisions = Math.max(this.lastJobDecisions, 2 * job.decisions);
          if (job.ahead === 0 || job.ahead >= MAX_LIVE_AHEAD_TICKS) this.failedSearch(bearing, tick, "the search took longer than the tee could wait");
        } else if (job.done !== null) {

          const d = tick - (job.startTick + job.ahead);
          if (job.done.route === null) {
            this.job = null;
            this.failedSearch(bearing, tick, "no way back found");
          } else if (d >= 0) {
            this.job = null;
            const better = this.install(job.done.route, job, pred, tick, al, bearing, d);
            if (better !== null) {
              installed = true;
              al = better;
              bearing = this.bearingOf(al);
            }
          }
        }
      }
    }

    if (bearing !== "off" && (this.clipped || !(this.sol?.complete ?? false)) && al.index >= this.playLength() - PREFIX_END_TICKS) {
      this.atPrefixEnd = true;
      this.job = null;
      this.note(`end of the playable route (${this.sol?.solvedPrefix ?? 0} of ${this.sol?.total ?? 0} sections${this.clipped ? this.cutNote() : ""}): asking for a /kill and ${this.o.loopPrefix ? "playing it again" : "waiting for more"}`);
      return this.prefixEnd(self, tick, lag);
    }

    if (this.job !== null && this.job.hold !== null) {
      this.offCount++;
      this.tapeAt = this.tapeAt >= 0 ? this.tapeAt + 2 : Math.max(0, al.near);
      return { input: this.job.hold, kill: false };
    }
    if (bearing !== "off") {
      this.noteProgress(al.index, tick);
      this.offCount = 0;

      if (!installed && expected >= 0 && al.index !== Math.min(expected, this.playLength() - 2)) this.stats.shifts++;
      const input = this.inputAt(al.index, pred[FLAT_POS_X], pred[FLAT_POS_Y], pred[FLAT_VEL_X], pred[FLAT_VEL_Y], emptyInput());
      this.tapeAt = al.index + 2;
      this.lastStored = this.storedIndexOf(al.index);
      this.onTape = bearing === "on";
      this.tapeLive = true;
      return { input, kill: false };
    }

    this.offCount++;
    this.tapeAt = this.tapeAt >= 0 ? this.tapeAt + 2 : Math.max(0, al.near);
    if (al.near >= 0) this.lastStored = this.storedIndexOf(al.near);
    return { input: this.hold(pred, al), kill: false };
  }

  private pastWholeEnd(tick: number, lag: number): boolean {
    if (this.clipped || !(this.sol?.complete ?? false) || this.job !== null || this.offCount > 0 || this.tapeAt < this.playLength() - 1) return false;
    if (this.endSince < 0) this.endSince = tick;
    return tick - this.endSince <= lag + END_HOLD_TICKS;
  }

  private bearingOf(al: Align): Bearing {
    if (al.index < 0 || !(al.cost <= this.o.tolOff)) return "off";
    return al.cost <= this.o.tolOn ? "on" : "drift";
  }

  private noteProgress(index: number, tick: number): void {
    const stored = this.storedIndexOf(index);
    if (stored >= this.progressBest + this.o.stallGain) {
      this.progressBest = stored;
      this.progressTick = tick;
    }
  }

  private prefixEnd(self: TeeState, tick: number, lag: number): RaceStep {
    const ask = this.prefixKillAt < 0 ? tick - this.lastKill >= this.o.killCooldownTicks : tick - this.prefixKillAt >= PREFIX_REASK_TICKS;
    if (ask) {

      if (this.changedUnder && this.prefixAsks >= KILL_AGAIN_MAX) {
        this.note(`the route changed under the tee and no /kill was taken in ${this.prefixAsks} asks: finding the route again`);
        this.atPrefixEnd = false;
        this.changedUnder = false;
        this.prefixKillAt = -1;

        this.resetKillTimers(tick);
        return { input: this.hold(this.predict(self, tick, lag), null), kill: false };
      }

      if (this.keysInFlight(tick, lag)) return { input: this.idle, kill: false };
      this.prefixAsks++;
      this.lastKill = tick;
      this.prefixKillAt = tick;
      this.forgetFailures();
      this.note("/kill: the end of the playable route");
      return { input: this.idle, kill: true };
    }
    return { input: this.hold(this.predict(self, tick, lag), null), kill: false };
  }

  setSwitchSeed(seed: ((sim: SimWorld) => void) | null): void {
    this.switchSeed = seed;
  }

  private predict(self: TeeState, tick: number, lag: number): Float64Array {
    const sim = this.predSim;
    const p = this.partnerTee;
    const k = tick - this.shadowFrom;

    const edge = this.tapeFire ? this.fireLanded(tick - 1, lag) : 0;
    const wish = this.tapeFire ? this.wishLanded(tick - 1, lag) : 0;

    const want = this.locked ? tick - (clockworkOf(this.col)?.base ?? 0) : 0;
    if (this.shadowFrom >= 0 && k >= 1 && k <= this.shadowCount && this.agrees(self, (k - 1) * this.S) && (!this.locked || this.shadow[(k - 1) * this.S + FLAT_TICK] === want)) this.load(sim, this.shadow, (k - 1) * this.S, edge, this.shadowShots[k - 1] ?? null, wish);
    else {
      if (this.locked) sim.tick = want;

      sim.applyTeeState(0, p === null ? { ...self, id: 0 } : { ...self, id: 0, hookedPlayer: simIdOf(self.hookedPlayer, p.id, PARTNER_SIM_ID) });
      if (this.tapeFire) {

        sim.applyWeapons(0, { ...self, id: 0 });
        sim.clearEntities();
        sim.clearInputEdges(0, edge, wish);
      }
    }
    if (this.tapeFire) {
      this.rollEdge = this.fireLanded(tick + lag - 1, lag) & 1;
      this.rollWish = this.wishLanded(tick + lag - 1, lag);
    }

    this.switchSeed?.(sim);

    sim.clockAt(tick);
    this.roll.clockBase = sim.clockBase;
    if (this.rollPartner !== null) this.rollPartner.clockBase = sim.clockBase;
    sim.saveFlat(0, this.base, 0, this.S);
    if (this.tapeFire) this.baseShots = sim.saveShots();

    if (p !== null) {
      sim.applyTeeState(PARTNER_SIM_ID, this.partnerAs(p, self.id));
      sim.saveFlat(PARTNER_SIM_ID, this.partnerBase, 0, this.S);
    }
    this.baseTick = tick;
    let held = this.idle;
    for (const s of this.sent) if (s.tick + lag <= tick) held = s.input;
    for (let k = 0; k < lag; k++) {
      for (const s of this.sent) if (s.tick + lag === tick + k) held = s.input;
      sim.setInput(0, held);
      if (p !== null) sim.setInput(PARTNER_SIM_ID, this.partnerInput);
      sim.step();
    }
    sim.saveFlat(0, this.pred, 0, this.S);
    if (this.tapeFire) {
      this.predShots = sim.saveShots();
      this.predWeapon = this.pred[FLAT_WEAPON];
    }
    if (p !== null) sim.saveFlat(PARTNER_SIM_ID, this.partnerPred, 0, this.S);
    return this.pred;
  }

  setPartner(tee: TeeState | null): void {
    if (tee === null || !tee.alive) {
      if (this.partnerTee !== null) {
        this.predSim.removeTee(PARTNER_SIM_ID);

        this.shadowFrom = -1;
      }
      this.partnerTee = null;
      return;
    }
    if (this.partnerTee === null) {
      this.predSim.addTee(PARTNER_SIM_ID, { x: 0, y: 0 });
      this.shadowFrom = -1;
    }

    if (this.rollPartner === null) {

      this.rollPartner = new SimWorld(this.col, { respawnDelayTicks: 1_000_000, pickups: true, liveClock: this.o.liveClock === true });
      this.rollPartner.clockBase = this.predSim.clockBase;
      this.rollPartner.addTee(0, { x: 0, y: 0 });
      this.rollPartner.addTee(PARTNER_SIM_ID, { x: 0, y: 0 });
    }
    this.partnerTee = tee;
    this.partnerInput = this.partnerInputOf(tee);

    this.rollPartner.applyTeeState(PARTNER_SIM_ID, this.partnerAs(tee, -1));
  }

  private rollIn(): SimWorld {
    return this.partnerTee !== null && this.rollPartner !== null ? this.rollPartner : this.roll;
  }

  private partnerAs(p: TeeState, selfId: number): TeeState {

    return { ...p, id: PARTNER_SIM_ID, hookedPlayer: simIdOf(p.hookedPlayer, selfId, 0), ddnetFlags: simFlagsOf(p) };
  }

  private partnerInputOf(t: TeeState): PlayerInput {
    const a = wireAngleRad(t.angle);
    const i = emptyInput();
    i.direction = t.direction;
    i.targetX = Math.round(Math.cos(a) * 100);
    i.targetY = Math.round(Math.sin(a) * 100);
    i.hook = t.hookState === HOOK_FLYING || t.hookState === HOOK_GRABBED ? 1 : 0;
    return i;
  }

  private wire(input: PlayerInput, weapon: number): PlayerInput {
    const raw = input.fire & 1;
    this.fireCount = countFire(this.fireCount, this.firePrev, raw, FIRE_RELEASE_STEP);
    this.firePrev = raw;
    const wish = input.wantedWeapon !== 0 || weapon < 0 ? input.wantedWeapon : weapon + 1;
    return input.fire === this.fireCount && input.wantedWeapon === wish ? input : { ...input, fire: this.fireCount, wantedWeapon: wish };
  }

  private landed(t: number, lag: number): PlayerInput | null {
    let f = this.inputBefore;
    for (const x of this.sent) if (x.tick + lag <= t) f = x.input;
    return f;
  }

  private fireLanded(t: number, lag: number): number {
    return this.landed(t, lag)?.fire ?? 0;
  }

  private wishLanded(t: number, lag: number): number {
    return this.landed(t, lag)?.wantedWeapon ?? 0;
  }

  private load(sim: SimWorld, buf: Float64Array, off: number, edge = 0, shots: ShotsState | null = null, wish = 0): void {
    sim.loadFlat(0, buf, off, this.S);
    if (!this.tapeFire) return;
    if (shots === null) sim.clearEntities();
    else sim.loadShots(shots);
    sim.clearInputEdges(0, edge, wish);
  }

  private live(roll: SimWorld, input: PlayerInput): PlayerInput {
    if (this.partnerTee === null) return input;
    const caught = (roll.coreOf(0) as CharacterCore).hookedPlayer >= 0;
    const strip = input.fire !== 0 && !this.tapeFire;
    if (!strip && !(caught && input.hook !== 0)) return input;
    return { ...input, fire: strip ? 0 : input.fire, hook: caught ? 0 : input.hook };
  }

  private loadRoll(st: Float64Array): void {
    const roll = this.rollIn();
    this.load(roll, st, 0, this.rollEdge, st === this.pred ? this.predShots : null, this.rollWish);
    if (this.partnerTee !== null) {
      roll.loadFlat(PARTNER_SIM_ID, this.partnerPred, 0, this.S);
      roll.setInput(PARTNER_SIM_ID, this.partnerInput);
    }
  }

  private restsAt(states: Float64Array): boolean {

    if (Math.abs(states[FLAT_VEL_X]) > REST_SPEED || states[FLAT_VEL_Y] !== 0 || states[FLAT_FREEZE_LEFT] > 0) return false;
    const roll = this.roll;
    this.load(roll, states, 0);
    roll.setInput(0, this.idle);
    roll.step();
    const core = roll.coreOf(0) as CharacterCore;
    return roll.isAlive(0) && roll.freezeTicksOf(0) <= 0 && core.pos.x === states[FLAT_POS_X] && core.pos.y === states[FLAT_POS_Y] && core.vel.x === states[FLAT_VEL_X] && core.vel.y === 0;
  }

  private agrees(self: TeeState, o: number): boolean {
    const sh = this.shadow;
    return (
      self.pos.x === sh[o + FLAT_POS_X] &&
      self.pos.y === sh[o + FLAT_POS_Y] &&
      Math.abs(self.vel.x - sh[o + FLAT_VEL_X]) < 1 / 512 &&
      Math.abs(self.vel.y - sh[o + FLAT_VEL_Y]) < 1 / 512 &&
      self.hookState === sh[o + FLAT_HOOK_STATE] &&

      self.hookPos.x === sh[o + FLAT_HOOK_X] &&
      self.hookPos.y === sh[o + FLAT_HOOK_Y] &&
      self.frozen === sh[o + FLAT_FREEZE_LEFT] > 0 &&

      (self.teleCheckpoint === undefined || self.teleCheckpoint === sh[o + FLAT_TELE_CHECKPOINT])
    );
  }

  private castShadow(tick: number, lag: number): void {
    this.shadowFrom = -1;
    const from = this.baseTick;
    if (from < 0 || tick < from) return;
    const sim = this.predSim;
    this.load(sim, this.base, 0, this.tapeFire ? this.fireLanded(from - 1, lag) : 0, this.baseShots, this.tapeFire ? this.wishLanded(from - 1, lag) : 0);
    if (this.partnerTee !== null) sim.loadFlat(PARTNER_SIM_ID, this.partnerBase, 0, this.S);
    let held = this.idle;
    for (const s of this.sent) if (s.tick + lag <= from) held = s.input;
    const n = Math.min(SHADOW_TICKS, tick - from + lag + 2);
    for (let k = 0; k < n; k++) {
      for (const s of this.sent) if (s.tick + lag === from + k) held = s.input;
      sim.setInput(0, held);
      if (this.partnerTee !== null) sim.setInput(PARTNER_SIM_ID, this.partnerInput);
      sim.step();
      if (!sim.isAlive(0)) return;
      sim.saveFlat(0, this.shadow, k * this.S, this.S);
      if (this.tapeFire) this.shadowShots[k] = sim.saveShots();
    }
    this.shadowFrom = from;
    this.shadowCount = n;
  }

  catchUp(self: TeeState, tick: number, lag: number, earliest: number = tick + 3): { tick: number; input: PlayerInput }[] {
    const out: { tick: number; input: PlayerInput }[] = [];
    if (this.lastStep < 0 || !self.alive) return out;
    const first = this.lastStep + 2;
    if (first >= tick || first + 1 + lag < earliest) return out;
    const k = tick - this.shadowFrom;
    if (!(this.shadowFrom >= 0 && k >= 1 && k <= this.shadowCount && this.agrees(self, (k - 1) * this.S))) return out;

    const ex = this.exact;
    if (this.exactOn && ex !== null && !this.aligned && this.tape !== null) {
      for (let d = first; d < tick && ex.next < ex.inputs.length; d += 2) {
        const input = this.tapeFire ? this.wire(ex.inputs[ex.next++], this.predWeapon) : ex.inputs[ex.next++];
        this.sent.push({ tick: d, input });
        out.push({ tick: d, input });
        this.lastStep = d;
      }
      if (out.length > 0) {
        try {
          this.castShadow(this.lastStep, lag);
        } catch {
          this.shadowFrom = -1;
        }
      }
      return out;
    }
    if (!this.onTape || this.tape === null || this.job !== null || this.atPrefixEnd || this.waiting || this.gaveUpValue || this.tapeAt < 0) return out;
    for (let d = first; d < tick; d += 2) {
      if (this.tapeAt >= this.playLength() - 1 - PREFIX_END_TICKS) break;
      const decided = this.inputOf(this.tapeAt);
      const input = this.tapeFire ? this.wire(decided, (this.tape as Stitched).states[this.storedIndexOf(this.tapeAt) * this.S + FLAT_WEAPON]) : decided;
      this.sent.push({ tick: d, input });
      out.push({ tick: d, input });
      this.lastStored = this.storedIndexOf(this.tapeAt);
      this.tapeAt += 2;
      this.lastStep = d;
      if (decided !== this.idle) this.lastInput = decided;
    }
    if (out.length > 0) {
      try {
        this.castShadow(this.lastStep, lag);
      } catch {
        this.shadowFrom = -1;
      }
    }
    return out;
  }

  private playLength(): number {
    const p = this.play;
    return p.head === null ? this.tapeEnd + 1 : p.headTicks + 1 + (this.tapeEnd - p.storedFrom);
  }

  private arrOf(k: number): Float64Array {
    const p = this.play;
    return p.head !== null && k <= p.headTicks ? p.head.states : (this.tape as Stitched).states;
  }

  private offOf(k: number): number {
    const p = this.play;
    return (p.head !== null && k <= p.headTicks ? k : p.storedFrom + k - p.headTicks) * this.S;
  }

  private inputOf(k: number): PlayerInput {
    const p = this.play;
    if (p.head !== null && k < p.headTicks) return p.head.inputs[k];
    return (this.tape as Stitched).inputs[Math.min(this.tapeEnd - 1, p.storedFrom + k - p.headTicks)];
  }

  private storedIndexOf(k: number): number {
    const p = this.play;
    const i = p.head === null || k >= p.headTicks ? p.storedFrom + k - p.headTicks : p.storedFrom - (p.headTicks - k);
    return Math.max(0, Math.min(this.tapeEnd, i));
  }

  private sectionOfStored(i: number): number {
    const gates = this.tape?.gateAt ?? [];
    for (let k = 0; k < gates.length; k++) if (gates[k] >= i) return k;
    return Math.max(0, gates.length - 1);
  }

  private distTo(k: number, core: CharacterCore, frozen: boolean): number {
    return trackDist(this.arrOf(k), this.offOf(k), core, frozen);
  }

  private inputAt(k: number, x: number, y: number, vx: number, vy: number, out: PlayerInput): PlayerInput {
    const input = this.inputOf(k);
    if (!this.o.aimThrows) return input;
    const p = this.play;
    let grabs: Float64Array | null;
    let gi: number;
    if (p.head !== null && k < p.headTicks) {
      grabs = p.head.grabs;
      gi = k;
    } else {
      grabs = this.storedGrabs;
      gi = p.storedFrom + k - p.headTicks;
    }
    if (grabs === null || gi < 0 || 2 * gi + 1 >= grabs.length || Number.isNaN(grabs[2 * gi])) return input;
    const st = this.arrOf(k);
    const o = this.offOf(k);
    if (Math.abs(st[o + FLAT_POS_X] - x) <= AIM_SLACK_PX && Math.abs(st[o + FLAT_POS_Y] - y) <= AIM_SLACK_PX) return input;
    Object.assign(out, input);
    out.targetX = Math.round(grabs[2 * gi] - (x + vx / 2));
    out.targetY = Math.round(grabs[2 * gi + 1] - (y + vy / 2));
    if (out.targetX === 0 && out.targetY === 0) out.targetY = -1;
    return out;
  }

  private headOf(inputs: PlayerInput[], states: Float64Array): Head {
    return { inputs, states, grabs: this.o.aimThrows ? grabPoints(routeOf(inputs, states, this.S)) : null };
  }

  private rollCost(pred: Float64Array, a: number): number {
    const N = this.playLength();
    const roll = this.rollIn();
    const core = roll.coreOf(0) as CharacterCore;
    this.loadRoll(pred);
    let played = 0;
    let along = 0;
    const head = this.play.head !== null && a < this.play.headTicks ? this.play.headTicks - a : Infinity;
    const horizon = Math.min(this.o.horizon, Math.max(2, head));
    for (let k = 0; k < horizon; k++) {
      if ((k & 1) === 0) roll.setInput(0, this.live(roll, this.inputAt(Math.min(a + k, N - 2), core.pos.x, core.pos.y, core.vel.x, core.vel.y, this.aimBuf)));
      roll.step();
      played++;
      if (!roll.isAlive(0)) return Infinity;
      if (a + played >= N - 1) break;
      if (k % 3 === 2) along += this.distTo(a + played, core, roll.freezeTicksOf(0) > 0);
    }
    const frozen = roll.freezeTicksOf(0) > 0;
    const end = Math.min(a + played, N - 1);
    let c = this.distTo(end, core, frozen) + along / 10;

    if (frozen && Math.abs(core.vel.x) < 0.3 && Math.abs(core.vel.y) < 0.6 && (this.col.isAnyFreeze(core.pos.x, core.pos.y) || roll.isDeepFrozen(0)) && !(this.o.ownFreeze && this.arrOf(end)[this.offOf(end) + FLAT_FREEZE_LEFT] > 0)) c += 1000;
    return c;
  }

  private immediate(pred: Float64Array, k: number): number {
    const roll = this.roll;
    this.load(roll, pred, 0, this.rollEdge, this.predShots, this.rollWish);
    return this.distTo(k, roll.coreOf(0) as CharacterCore, pred[FLAT_FREEZE_LEFT] > 0);
  }

  private alignWindow(pred: Float64Array, centre: number, w: number): Align {
    const N = this.playLength();
    const c = Math.max(0, Math.min(N - 2, centre));
    let index = -1;
    let cost = Infinity;
    for (let a = Math.max(0, c - w); a <= Math.min(N - 2, c + w); a++) {
      const r = this.rollCost(pred, a);
      if (r === Infinity) continue;
      const t = r + SHIFT_COST * Math.abs(a - c);
      if (t < cost) {
        cost = t;
        index = a;
      }
    }
    return { index, cost, d0: index < 0 ? Infinity : this.immediate(pred, index), near: index };
  }

  private alignGlobal(pred: Float64Array): Align {
    const N = this.playLength();
    const roll = this.roll;
    this.load(roll, pred, 0, this.rollEdge, this.predShots, this.rollWish);
    const core = roll.coreOf(0) as CharacterCore;
    const frozen = pred[FLAT_FREEZE_LEFT] > 0;
    let bi = -1;
    let bd = Infinity;
    for (let i = 0; i <= N - 2; i++) {
      const d = this.distTo(i, core, frozen);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    if (bi < 0) return { index: -1, cost: Infinity, d0: Infinity, near: -1 };
    let index = -1;
    let cost = Infinity;
    for (let a = Math.max(0, bi - GLOBAL_SPREAD); a <= Math.min(N - 2, bi + GLOBAL_SPREAD); a++) {
      const r = this.rollCost(pred, a);
      if (r === Infinity) continue;
      const t = r + SHIFT_COST * Math.abs(a - bi);
      if (t < cost) {
        cost = t;
        index = a;
      }
    }
    return { index, cost, d0: bd, near: bi };
  }

  private align(pred: Float64Array): Align {
    if (this.tapeAt < 0) return this.alignGlobal(pred);
    const win = this.alignWindow(pred, this.tapeAt, this.offCount > 0 ? this.o.holdWindow : this.o.alignWindow);
    if (win.index >= 0 && win.cost <= this.o.tolOff) return win;
    const glob = this.alignGlobal(pred);
    if (glob.index >= 0 && (win.index < 0 || glob.cost < win.cost)) {
      if (glob.cost <= this.o.tolOff && Math.abs(glob.index - this.tapeAt) > this.o.holdWindow) {
        this.stats.refound++;
        this.note(`found the route again at tick ${this.storedIndexOf(glob.index)} of ${this.tapeEnd}`);
      }
      return glob;
    }
    return win.index >= 0 ? win : glob;
  }

  private hold(pred: Float64Array, al: Align | null): PlayerInput {
    const N = this.playLength();
    const at = al !== null && al.near >= 0 ? al.near : this.tapeAt;

    const dry = (i: PlayerInput): PlayerInput => (this.tapeFire && i.fire !== 0 ? { ...i, fire: 0 } : i);
    const cands = [this.idle, dry(this.lastInput)];
    if (at >= 0) cands.push(dry(this.inputAt(Math.min(N - 2, at), pred[FLAT_POS_X], pred[FLAT_POS_Y], pred[FLAT_VEL_X], pred[FLAT_VEL_Y], emptyInput())));
    let best = this.idle;
    let bestScore = Infinity;
    for (const c of cands) {
      const s = this.holdScore(pred, c);
      if (s < bestScore) {
        bestScore = s;
        best = c;
      }
    }
    return best;
  }

  private holdScore(pred: Float64Array, input: PlayerInput): number {
    const roll = this.rollIn();
    const core = roll.coreOf(0) as CharacterCore;
    this.loadRoll(pred);
    for (let t = 0; t < this.o.holdTicks; t++) {
      if ((t & 1) === 0) roll.setInput(0, this.live(roll, input));
      roll.step();
      if (!roll.isAlive(0)) return 1e6;
      if (roll.freezeTicksOf(0) > 0) return 1e5 - t;
    }
    const grounded = this.col.isSolid(core.pos.x + HALF, core.pos.y + HALF + 5) || this.col.isSolid(core.pos.x - HALF, core.pos.y + HALF + 5);
    return (grounded ? 0 : 200) + 5 * Math.hypot(core.vel.x, core.vel.y);
  }

  private rolledAhead(st: Float64Array, input: PlayerInput, ticks: number): Float64Array | null {
    const roll = this.rollIn();
    this.loadRoll(st);
    for (let t = 0; t < ticks; t++) {
      if ((t & 1) === 0) roll.setInput(0, this.live(roll, input));
      roll.step();
      if (!roll.isAlive(0)) return null;
    }
    const out = new Float64Array(this.S);
    roll.saveFlat(0, out, 0, this.S);
    return out;
  }

  private rolledAlong(st: Float64Array, a: number, ticks: number): Float64Array | null {
    const N = this.playLength();
    const roll = this.rollIn();
    const core = roll.coreOf(0) as CharacterCore;
    this.loadRoll(st);
    for (let t = 0; t < ticks; t++) {
      if ((t & 1) === 0) roll.setInput(0, this.live(roll, this.inputAt(Math.min(a + t, N - 2), core.pos.x, core.pos.y, core.vel.x, core.vel.y, this.aimBuf)));
      roll.step();
      if (!roll.isAlive(0)) return null;
    }
    const out = new Float64Array(this.S);
    roll.saveFlat(0, out, 0, this.S);
    return out;
  }

  private pumpGen<T>(gen: Generator<void, T, void>): { value: T } | null {
    const until = this.o.pumpMs > 0 ? this.now() + this.o.pumpMs : Infinity;
    let slices = 0;
    for (;;) {
      const r = gen.next();
      if (r.done === true) return { value: r.value };
      slices++;
      if (this.o.pumpYields > 0 && slices >= this.o.pumpYields) return null;
      if (until !== Infinity && this.now() >= until) return null;
    }
  }

  private startInput(pred: Float64Array, al: Align, self: TeeState, tick: number, lag: number): PlayerInput | null {
    const tape = this.tape as Stitched;
    const near = al.index >= 0 && al.d0 <= this.o.tolOff;
    const x0 = tape.states[FLAT_POS_X];
    const y0 = tape.states[FLAT_POS_Y];

    if (this.tapeRests) {

      const want = this.startLoose || tape.states[FLAT_VEL_X] === 0 ? null : tape.states[FLAT_VEL_X];
      const speedOk = restSpeed(pred[FLAT_VEL_X], want);
      if (pred[FLAT_POS_X] === x0 && pred[FLAT_POS_Y] === y0 && speedOk && pred[FLAT_VEL_Y] === 0 && pred[FLAT_FREEZE_LEFT] <= 0) {

        if (!this.o.startSeen) return null;
        const seen = self.pos.x === x0 && self.pos.y === y0 && restSpeed(self.vel.x, want) && self.vel.y === 0 && !self.frozen;
        if (seen || !this.keysInFlight(tick, lag)) return null;
        this.progressTick = tick;
        return this.idle;
      }
    } else if (this.bearingOf(al) === "on") return null;
    if (!this.tapeRests) {
      if (near) return null;

      if (this.walker === null && this.farFromStart(pred, x0, y0)) {
        if (this.approachFails <= MAX_APPROACH_FAILS) this.note("far from the route's start and from every spawn: a /kill, not a walk");
        this.approachFails = MAX_APPROACH_FAILS + 1;
        return this.idle;
      }
      return this.approach(self, tick, lag);
    }

    if (this.startTries >= MAX_START_TRIES) {
      this.approachFails = MAX_APPROACH_FAILS + 1;
      return this.idle;
    }
    const ex = this.exact;
    if (ex !== null) {
      const o = ex.next * this.S;
      const onPlan = ex.next < ex.inputs.length && pred[FLAT_POS_X] === ex.states[o + FLAT_POS_X] && pred[FLAT_POS_Y] === ex.states[o + FLAT_POS_Y] && pred[FLAT_VEL_X] === ex.states[o + FLAT_VEL_X] && pred[FLAT_VEL_Y] === ex.states[o + FLAT_VEL_Y];
      if (onPlan) {
        this.exactOn = true;
        return ex.inputs[ex.next++];
      }

      this.exact = null;
    }
    const onFloor = pred[FLAT_POS_Y] === y0 && Math.abs(pred[FLAT_POS_X] - x0) <= EXACT_REACH_PX && pred[FLAT_FREEZE_LEFT] <= 0;
    const still = Math.abs(pred[FLAT_VEL_X]) <= REST_SPEED && pred[FLAT_VEL_Y] === 0;

    if (onFloor && (this.walker === null || still)) {
      this.walker = null;
      this.approachJob = null;

      if (!still) return this.idle;
      const want = this.startLoose || tape.states[FLAT_VEL_X] === 0 ? null : tape.states[FLAT_VEL_X];

      let plan = this.exactWalkCached(pred, x0, y0, want, want === null ? EXACT_MAX_NODES : 2 * EXACT_MAX_NODES);

      if (plan === null && want !== null && this.locked && !this.lockedRespawnTried && this.lockedRespawns < LOCKED_RESPAWNS) {
        this.lockedRespawnTried = true;
        this.lockedRespawn = true;
        return this.idle;
      }
      if (plan === null && want !== null) {

        this.startLoose = true;
        this.note("no way onto the route's start with its own speed: starting a 1/256 px/tick off");
        plan = this.exactWalkCached(pred, x0, y0, null, EXACT_MAX_NODES);

        if (plan !== null && plan.inputs.length === 0) return this.idle;
      }
      if (plan !== null && plan.inputs.length > 0) {
        this.exact = { inputs: plan.inputs, states: plan.states, next: 1 };
        this.exactOn = true;
        return plan.inputs[0];
      }
      this.startTries++;
      this.note(`no exact way along the floor to the route's start (${Math.round(pred[FLAT_POS_X] - x0)} px off)`);
      return this.idle;
    }
    if (this.walker === null && this.farFromStart(pred, x0, y0)) {
      if (this.approachFails <= MAX_APPROACH_FAILS) this.note("far from the route's start and from every spawn: a /kill, not a walk");
      this.approachFails = MAX_APPROACH_FAILS + 1;
      return this.idle;
    }
    const walking = this.walker !== null;
    const input = this.approach(self, tick, lag);

    if (walking && this.walker === null) this.startTries++;
    return input;
  }

  private keysInFlight(tick: number, lag: number): boolean {
    for (const s of this.sent) if (s.tick > tick - lag - 4 && (s.input.direction !== 0 || s.input.jump !== 0 || s.input.hook !== 0)) return true;
    return false;
  }

  private farFromStart(pred: Float64Array, x0: number, y0: number): boolean {
    return this.farFrom(pred[FLAT_POS_X], pred[FLAT_POS_Y], x0, y0);
  }

  private farFrom(x: number, y: number, x0: number, y0: number): boolean {
    const far = (px: number, py: number): boolean => Math.hypot(x - px, y - py) > FAR_FROM_START_PX;
    return far(x0, y0) && this.spawns.every((s) => far(s.x, s.y));
  }

  private readonly walkPlans = new Map<string, { inputs: PlayerInput[]; states: Float64Array } | null>();
  private walkSearched = false;
  get searchedWalk(): boolean {
    return this.walkSearched;
  }

  private exactWalkCached(from: Float64Array, x0: number, y0: number, vx0: number | null, nodes: number): { inputs: PlayerInput[]; states: Float64Array } | null {
    const flat: number[] = [];
    for (let i = 1; i < this.S; i++) flat.push(i === FLAT_LEFT_WALL ? 1 : from[i]);
    const key = `${flat.join(",")}|${x0},${y0},${vx0},${nodes}`;
    const hit = this.walkPlans.get(key);
    if (hit !== undefined) return hit;
    this.walkSearched = true;
    const plan = this.exactWalk(from, x0, y0, vx0, nodes);
    if (this.walkPlans.size >= WALK_PLANS_KEPT) this.walkPlans.delete(this.walkPlans.keys().next().value as string);
    this.walkPlans.set(key, plan);
    return plan;
  }

  private exactWalk(from: Float64Array, x0: number, y0: number, vx0: number | null, nodes = EXACT_MAX_NODES): { inputs: PlayerInput[]; states: Float64Array } | null {
    const roll = this.roll;
    const inputs = [-1, 0, 1].map((d) => ({ ...emptyInput(), direction: d }));

    const play = (dirs: readonly number[]): Float64Array | null => {
      const out = new Float64Array((dirs.length + 1) * this.S);
      out.set(from.subarray(0, this.S), 0);
      this.load(roll, from, 0);
      for (let i = 0; i < dirs.length; i++) {
        roll.setInput(0, inputs[dirs[i]]);
        roll.step();
        roll.step();
        if (!roll.isAlive(0) || roll.freezeTicksOf(0) > 0) return null;
        roll.saveFlat(0, out, (i + 1) * this.S, this.S);
        if (out[(i + 1) * this.S + FLAT_POS_Y] !== y0) return null;
      }
      return out;
    };

    const toward = from[FLAT_POS_X] < x0 ? 2 : 0;
    const runs: { dirs: number[]; end: Float64Array; off: number }[] = [];
    const end = new Float64Array(this.S);
    for (let k = 0; k <= EXACT_MAX_RUN; k++) {
      const dirs: number[] = new Array<number>(k).fill(toward);

      if (play(dirs) === null) continue;
      roll.saveFlat(0, end, 0, this.S);

      let ok = true;
      for (let c = 0; c < 16 && Math.abs(end[FLAT_VEL_X]) > REST_SPEED; c++) {
        dirs.push(1);
        roll.setInput(0, inputs[1]);
        roll.step();
        roll.step();
        if (!roll.isAlive(0) || roll.freezeTicksOf(0) > 0) {
          ok = false;
          break;
        }
        roll.saveFlat(0, end, 0, this.S);
        if (end[FLAT_POS_Y] !== y0) {
          ok = false;
          break;
        }
      }
      if (!ok || Math.abs(end[FLAT_VEL_X]) > REST_SPEED) continue;
      runs.push({ dirs, end: end.slice(), off: Math.abs(end[FLAT_POS_X] - x0) });

      if ((end[FLAT_POS_X] - x0) * (toward === 2 ? 1 : -1) > EXACT_FINE_PX) break;
    }
    runs.sort((a, b) => a.off - b.off);

    const budget = { left: nodes };
    for (const r of runs.slice(0, EXACT_RUNS_TRIED)) {
      if (r.off > EXACT_FINE_PX || budget.left <= 0) break;
      const fine = this.exactFine(r.end, x0, y0, budget, vx0);
      if (fine === null) continue;
      const dirs = [...r.dirs, ...fine];
      const states = play(dirs);
      if (states === null) continue;
      const o = dirs.length * this.S;
      if (states[o + FLAT_POS_X] !== x0 || !restSpeed(states[o + FLAT_VEL_X], vx0) || states[o + FLAT_VEL_Y] !== 0) continue;
      return { inputs: dirs.map((d) => inputs[d]), states };
    }
    return null;
  }

  private exactFine(from: Float64Array, x0: number, y0: number, budget: { left: number }, vx0: number | null = 0): number[] | null {

    if (from[FLAT_POS_X] === x0 && restSpeed(from[FLAT_VEL_X], vx0) && from[FLAT_VEL_Y] === 0) return [];
    const cap = Math.max(1, Math.ceil(budget.left * EXACT_FINE_SHARE));
    const roll = this.roll;
    const reach = Math.abs(from[FLAT_POS_X] - x0) + EXACT_FINE_PX;
    let states = new Float64Array(1024 * this.S);
    const parent: number[] = [-1];
    const dirOf: number[] = [0];
    const depth: number[] = [0];
    states.set(from.subarray(0, this.S), 0);
    const seen = new Set<number>();

    const keyOf = (st: Float64Array, o: number): number => (Math.round(st[o + FLAT_POS_X]) * 16384 + Math.round(st[o + FLAT_VEL_X] * 256) + 8192) * 2 + (st[o + FLAT_VEL_Y] !== 0 ? 1 : 0);
    seen.add(keyOf(states, 0));
    const inputs = [-1, 0, 1].map((d) => ({ ...emptyInput(), direction: d }));
    let goal = -1;

    const need = (o: number): number => Math.ceil(Math.abs(states[o + FLAT_POS_X] - x0) / 20) + (Math.abs(states[o + FLAT_VEL_X]) > REST_SPEED ? 1 : 0);
    const heapKey: number[] = [];
    const heapNode: number[] = [];
    const push = (key: number, node: number): void => {
      let i = heapKey.length;
      heapKey.push(key);
      heapNode.push(node);
      while (i > 0) {
        const up = (i - 1) >> 1;
        if (heapKey[up] <= key) break;
        heapKey[i] = heapKey[up];
        heapNode[i] = heapNode[up];
        i = up;
      }
      heapKey[i] = key;
      heapNode[i] = node;
    };
    const pop = (): number => {
      const top = heapNode[0];
      const key = heapKey.pop() as number;
      const node = heapNode.pop() as number;
      const len = heapKey.length;
      if (len > 0) {
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          if (l >= len) break;
          const c = l + 1 < len && heapKey[l + 1] < heapKey[l] ? l + 1 : l;
          if (heapKey[c] >= key) break;
          heapKey[i] = heapKey[c];
          heapNode[i] = heapNode[c];
          i = c;
        }
        heapKey[i] = key;
        heapNode[i] = node;
      }
      return top;
    };
    push(2 * need(0), 0);
    while (heapKey.length > 0 && goal < 0) {
      const n = pop();
      if (depth[n] >= EXACT_MAX_DECISIONS) continue;
      for (let a = 0; a < 3 && goal < 0; a++) {
        this.load(roll, states, n * this.S);
        roll.setInput(0, inputs[a]);
        roll.step();
        roll.step();
        if (!roll.isAlive(0) || roll.freezeTicksOf(0) > 0) continue;
        const m = parent.length;
        if ((m + 1) * this.S > states.length) {
          const grown = new Float64Array(states.length * 2);
          grown.set(states);
          states = grown;
        }
        roll.saveFlat(0, states, m * this.S, this.S);
        const o = m * this.S;
        if (states[o + FLAT_POS_Y] !== y0 || Math.abs(states[o + FLAT_VEL_Y]) > 1 || Math.abs(states[o + FLAT_POS_X] - x0) > reach) continue;
        const k = keyOf(states, o);
        if (seen.has(k)) continue;
        seen.add(k);
        parent.push(n);
        dirOf.push(a);
        depth.push(depth[n] + 1);
        if (states[o + FLAT_POS_X] === x0 && restSpeed(states[o + FLAT_VEL_X], vx0) && states[o + FLAT_VEL_Y] === 0) goal = m;
        else push(depth[m] + 2 * need(o), m);
        if (parent.length >= cap) break;
      }
      if (parent.length >= cap) break;
    }
    budget.left -= parent.length;
    if (goal < 0) return null;
    const chain: number[] = [];
    for (let m = goal; m > 0; m = parent[m]) chain.push(dirOf[m]);
    chain.reverse();
    return chain;
  }

  private approach(self: TeeState, tick: number, lag: number): PlayerInput {
    if (this.approachSince < 0) this.approachSince = tick;
    if (this.walker === null) {
      const tape = this.tape as Stitched;
      const tx = Math.trunc(tape.states[FLAT_POS_X] / TILE);
      const ty = Math.trunc(tape.states[FLAT_POS_Y] / TILE);
      const goal: PathGoal = { zone: [{ x0: tx - 1, y0: ty - 1, x1: tx + 1, y1: ty + 1 }], spots: [{ tx, ty }], stop: false, thaw: true };
      this.approachJob ??= this.approachField(goal);
      try {
        if (this.pumpGen(this.approachJob) === null) return this.idle;
      } catch (e) {
        this.note(`planning the way to the route's start failed: ${messageOf(e)}`);
        this.approachJob = null;
        this.approachFails++;
        return this.idle;
      }
      this.approachJob = null;
      this.walker = new PathWalker(this.col, goal, { tx: Math.trunc(self.pos.x / TILE), ty: Math.trunc(self.pos.y / TILE) }, { search: this.source.search, clock: this.now, library: null, maxTicks: APPROACH_MAX_TICKS });
    }
    const input = this.walker.step(self, tick, lag);
    if (this.walker.phase === "walking") return input;

    if (this.walker.phase === "failed") {
      this.note(`walking to the route's start failed (${this.walker.reason})`);
      this.approachFails++;
    }
    this.walker = null;
    return this.idle;
  }

  private *approachField(goal: PathGoal): Generator<void, void, void> {
    const s = this.source.search;
    yield* fieldOfGen(this.col, goal, s.v ?? DEFAULT_SEARCH.v, s.gores ?? DEFAULT_SEARCH.gores);
  }

  private lineTile(): { tx: number; ty: number } | null {
    if (this.lineTileCache !== undefined) return this.lineTileCache;
    const c = this.source.course;
    const w = this.col.width;
    const h = this.col.height;
    let out: { tx: number; ty: number } | null = null;
    if (c.startLine > 0) {
      const line = c.toFinish[c.path[c.startLine]];
      const cost = c.toFinishBefore ?? c.toFinish;
      const near = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        if (!raceTileAt(this.col, i, TILE_START)) continue;
        const x = i % w;
        const y = Math.floor(i / w);
        for (let ny = Math.max(0, y - 2); ny <= Math.min(h - 1, y + 2); ny++) for (let nx = Math.max(0, x - 2); nx <= Math.min(w - 1, x + 2); nx++) near[ny * w + nx] = 1;
      }
      let best = Infinity;
      for (let i = 0; i < w * (h - 1); i++) {
        if (near[i] === 1 || !(c.toFinish[i] > line) || !(cost[i] < best)) continue;
        const cx = (i % w) * TILE + TILE / 2;
        const cy = Math.floor(i / w) * TILE + TILE / 2;
        if (this.col.isSolid(cx, cy) || this.col.isAnyFreeze(cx, cy) || !this.col.isSolid(cx, cy + TILE)) continue;
        best = cost[i];
        out = { tx: i % w, ty: Math.floor(i / w) };
      }
    }
    this.lineTileCache = out;
    return out;
  }

  private toLine(self: TeeState, tick: number, lag: number): RaceStep {
    const to = this.lineTile();
    if (to === null || this.lineFails >= MAX_LINE_FAILS || self.frozen) return { input: this.idle, kill: false };
    this.lineLife = true;
    const tx = Math.trunc(self.pos.x / TILE);
    const ty = Math.trunc(self.pos.y / TILE);
    const near = Math.abs(tx - to.tx) <= LINE_NEAR_TILES && Math.abs(ty - to.ty) <= 1;
    if (this.lineWalker === null && this.lineJob === null && (near || this.lineWalked)) {
      this.atLine = near;
      return { input: this.idle, kill: false };
    }
    this.atLine = false;
    const goal: PathGoal = { zone: [{ x0: to.tx - 1, y0: to.ty - 1, x1: to.tx + 1, y1: to.ty + 1 }], spots: [to], stop: true, thaw: true };
    if (this.lineWalker === null) {
      this.lineJob ??= this.approachField(goal);
      try {
        if (this.pumpGen(this.lineJob) === null) return { input: this.idle, kill: false };
      } catch (e) {
        this.note(`planning the way to the start line failed: ${messageOf(e)}`);
        this.lineJob = null;
        this.lineFails++;
        return { input: this.idle, kill: false };
      }
      this.lineJob = null;
      this.lineWalker = new PathWalker(this.col, goal, { tx, ty }, { search: this.source.search, clock: this.now, library: null, maxTicks: APPROACH_MAX_TICKS });
      this.note(`nothing to play yet: walking to the start line at (${to.tx},${to.ty})`);
    }
    const input = this.lineWalker.step(self, tick, lag);
    if (this.lineWalker.phase === "walking") return { input, kill: false };
    if (this.lineWalker.phase === "failed") {
      this.note(`walking to the start line failed (${this.lineWalker.reason})`);
      this.lineFails++;
    } else this.lineWalked = true;
    this.lineWalker = null;
    return { input: this.idle, kill: false };
  }

  private rejoinOptions(tube: Float64Array, ticks: number): Partial<PathSearchOpts> {
    return {
      clearPx: REJOIN_CLEARANCE_PX,
      clearCost: REJOIN_CLEARANCE_COST,
      ...this.source.search,
      particles: 1,
      maxNodes: this.o.rejoinNodes,
      maxExpansions: this.o.rejoinExpansions,
      improveExpansions: REJOIN_IMPROVE_EXPANSIONS,
      timeLimitMs: 1e9,
      corridor: this.o.corridorPx > 0 ? { states: tube, lo: 0, hi: ticks, px: this.o.corridorPx } : null,
    };
  }

  private liveAhead(): number {
    if (this.o.pumpMs <= 0 && this.o.pumpYields <= 0) return 0;
    const e = Math.min(MAX_LIVE_AHEAD_TICKS, Math.max(MIN_LIVE_AHEAD_TICKS, 2 * this.lastJobDecisions));
    return e + (e & 1);
  }

  private startJob(pred: Float64Array, tick: number, al: Align, bearing: Bearing): Job | null {
    const sol = this.sol;
    if (sol === null || this.tape === null || sol.sections.length === 0) return null;
    const N = this.playLength();
    const centre = Math.max(0, Math.min(N - 2, al.index >= 0 ? al.index : al.near >= 0 ? al.near : this.tapeAt));

    const follow = bearing === "drift" && al.index >= 0;
    const hold = follow ? null : this.hold(pred, al);
    let ahead = this.liveAhead();
    let from: Float64Array | null = ahead <= 0 ? pred.slice(0, this.S) : hold === null ? this.rolledAlong(pred, al.index, ahead) : this.rolledAhead(pred, hold, ahead);
    if (from === null) {

      ahead = 0;
      from = pred.slice(0, this.S);
    }
    const lo = Math.max(0, centre - REJOIN_LOOKBACK_TICKS);
    let hi = Math.min(N - 1, centre + ahead + this.o.rejoinWindowTicks);

    const firstSection = Math.min(this.sectionOfStored(this.storedIndexOf(centre)), sol.sections.length - 1);
    const lastSection = Math.min(this.sectionOfStored(this.storedIndexOf(hi)), sol.sections.length - 1);
    for (let i = firstSection; i <= lastSection; i++) {
      if (sol.sections[i].tele !== true) continue;
      if (i === firstSection) return null;
      const begins = this.tape.gateAt[i - 1] ?? 0;
      hi = Math.min(hi, this.play.headTicks + (begins - this.play.storedFrom));
      break;
    }
    if (hi - lo < MIN_REJOIN_WINDOW_TICKS) return null;
    const endStored = this.storedIndexOf(hi);
    const goalSection = Math.min(this.sectionOfStored(endStored), sol.sections.length - 1);

    const gateStored = Math.min(this.tapeEnd, this.tape.gateAt[goalSection] ?? this.tapeEnd);
    const gatePlay = this.play.headTicks + (gateStored - this.play.storedFrom);
    const tubeHi = Math.min(N - 1, Math.max(hi, gatePlay + CORRIDOR_PAST_GATE_TICKS));
    const win = new Float64Array((tubeHi - lo + 1) * this.S);
    for (let k = lo; k <= tubeHi; k++) win.set(this.arrOf(k).subarray(this.offOf(k), this.offOf(k) + this.S), (k - lo) * this.S);
    const s = sol.sections[goalSection];
    const section: Section = { idx: goalSection, label: `s${goalSection}`, from: s.from, to: s.to, tiles: 0, ...(s.tele === true ? { tele: true as const } : {}) };
    const goal = this.source.goal(section);
    const around = { tx: Math.trunc(from[FLAT_POS_X] / TILE), ty: Math.trunc(from[FLAT_POS_Y] / TILE) };

    let skip: Uint8Array | null = null;
    if (this.tapeMask !== null) {
      skip = new Uint8Array(tubeHi - lo + 1);
      for (let k = lo; k <= tubeHi; k++) skip[k - lo] = this.unmeetable(k) ? 1 : 0;
    }
    return { gen: this.rejoinSearch(from, win, hi - lo, tubeHi - lo, goal, around, skip), base: lo, hi, startTick: tick, ahead, hold, goalSection, endStored, decisions: 0, done: null };
  }

  private *rejoinSearch(start: Float64Array, win: Float64Array, ticks: number, tubeTicks: number, goal: PathGoal, around: { tx: number; ty: number }, skip: Uint8Array | null = null): Generator<void, Route | null, void> {
    const opts = this.rejoinOptions(win, tubeTicks);

    yield* fieldOfGen(this.col, goal, opts.v ?? DEFAULT_SEARCH.v, opts.gores ?? DEFAULT_SEARCH.gores);
    const searcher = new PathSearcher(this.col, goal, opts, around);

    searcher.setRejoin(routeOf([], win.subarray(0, (ticks + 1) * this.S), this.S), 0, ticks, { px: this.o.rejoinPx, speed: this.o.rejoinSpeed }, skip);
    const gen = searcher.searchGen(start, MACRO_ROOT, this.o.rejoinNodes);
    for (;;) {
      const r = gen.next();
      if (r.done === true) return r.value;
      yield;
    }
  }

  private failedSearch(bearing: Bearing, tick: number, why: string): void {
    this.stats.rejoinFails++;
    if (bearing === "off") this.rejoinFailsRow++;
    else this.jobHoldoff = tick + this.o.rejoinHoldoffTicks;
    this.note(`rejoin: ${why}`);
  }

  private install(route: Route, job: Job, pred: Float64Array, tick: number, al: Align, bearing: Bearing, d: number): Align | null {
    const play = this.splice(route, job);
    if (play === null) {
      this.failedSearch(bearing, tick, "the route meets the tape off the decisions' parity");
      return null;
    }
    const old = this.play;
    this.play = play;
    const aligned = this.alignWindow(pred, d, this.o.holdWindow);
    if (aligned.index < 0 || !(aligned.cost <= this.o.tolOff)) {
      this.play = old;
      this.failedSearch(bearing, tick, "the tee was past its route when it came");
      return null;
    }
    if (bearing !== "off" && !(aligned.cost < al.cost)) {
      this.play = old;
      this.jobHoldoff = tick + this.o.rejoinHoldoffTicks;
      return null;
    }
    this.stats.rejoins++;
    this.rejoinFailsRow = 0;
    this.driftCount = 0;
    this.offCount = 0;
    this.note(`rejoined the route (${route.ticks} ticks of detour)`);
    return aligned;
  }

  private unmeetable(k: number): boolean {
    const m = this.tapeMask;
    if (m === null) return false;
    const p = this.play;
    if (p.head !== null && k < p.headTicks) return false;
    return m[Math.max(0, Math.min(this.tapeEnd, p.storedFrom + k - p.headTicks))] === 1;
  }

  private splice(route: Route, job: Job): Play | null {
    const old = this.play;
    const clamp = (i: number): number => Math.max(0, Math.min(this.tapeEnd, i));

    const parity = (j: number): boolean => ((route.ticks - j) & 1) === 0;
    if (route.rejoinAt === undefined) {
      const gates = (this.tape as Stitched).gateAt;

      const gate = clamp(gates[Math.min(job.goalSection, gates.length - 1)] ?? this.tapeEnd);
      const roll = this.roll;
      this.load(roll, route.states, route.ticks * this.S);
      const core = roll.coreOf(0) as CharacterCore;
      const frozen = roll.freezeTicksOf(0) > 0;
      const stored = (this.tape as Stitched).states;
      let at = -1;
      let best = Infinity;
      for (let i = Math.max(0, gate - GOAL_JOIN_TICKS); i <= Math.min(this.tapeEnd, gate + GOAL_JOIN_TICKS); i++) {
        if (!parity(i)) continue;
        if (this.tapeMask !== null && this.tapeMask[i] === 1) continue;
        const dist = trackDist(stored, i * this.S, core, frozen);
        if (dist < best) {
          best = dist;
          at = i;
        }
      }
      if (at < 0) return null;
      return { head: this.headOf(route.inputs, route.states), headTicks: route.ticks, storedFrom: at };
    }
    let j = job.base + route.rejoinAt;
    if (!parity(j)) j = j + 1 <= job.hi ? j + 1 : j - 1 >= job.base ? j - 1 : -1;
    if (j < 0 || this.unmeetable(j)) return null;
    if (old.head === null || j >= old.headTicks) {
      return { head: this.headOf(route.inputs, route.states), headTicks: route.ticks, storedFrom: clamp(old.storedFrom + j - old.headTicks) };
    }
    const keep = old.headTicks - j;
    const inputs = [...route.inputs, ...old.head.inputs.slice(j)];
    const states = new Float64Array((route.ticks + keep + 1) * this.S);
    states.set(route.states.subarray(0, (route.ticks + 1) * this.S), 0);
    states.set(old.head.states.subarray((j + 1) * this.S, (old.headTicks + 1) * this.S), (route.ticks + 1) * this.S);
    return { head: this.headOf(inputs, states), headTicks: route.ticks + keep, storedFrom: old.storedFrom };
  }
}

function sameState(a: Float64Array, b: Float64Array, i: number, S: number): boolean {
  const o = i * S;
  return Math.abs(a[o + FLAT_POS_X] - b[o + FLAT_POS_X]) <= 0.5 && Math.abs(a[o + FLAT_POS_Y] - b[o + FLAT_POS_Y]) <= 0.5 && Math.abs(a[o + FLAT_VEL_X] - b[o + FLAT_VEL_X]) <= 0.5 && Math.abs(a[o + FLAT_VEL_Y] - b[o + FLAT_VEL_Y]) <= 0.5;
}
