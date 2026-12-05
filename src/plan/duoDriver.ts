import { float32 } from "../core/float.ts";
import type { Collision } from "../core/collision.ts";
import type { PlayerInput, TeeState } from "../core/types.ts";
import { emptyInput, simFlagsOf } from "../core/types.ts";
import { FLAT_ALIVE, FLAT_FREEZE_LEFT, FLAT_POS_X, FLAT_POS_Y, FLAT_TICK, FLAT_VEL_X, FLAT_VEL_Y, SimWorld, clockFlatSpansOf, clockUsedOf } from "../core/world.ts";
import { clockDependent, clockworkOf, setClockBase } from "../core/clockwork.ts";
import { LIVE_CLOCK_MAX_WAIT, clockAlike, nextAlike, noAlikeWhy, quietVerdict, quietWindows, runBase } from "../core/liveClock.ts";
import { KILL_COOLDOWN_TICKS } from "../bot/killFallback.ts";
import { duoStitch } from "./goresMap.ts";
import type { DuoSolution, DuoStitched } from "./goresMap.ts";
import { duoDeathsOf, duoWorld, loadJoint, pressCounted } from "./duoReplay.ts";
import { duoSpawns, jointRestStart, pointSegmentDist, serverSpawnPick, spawnGiven, spawnPointsOf, spawnWalkDir, unreachableStart, walkOffRest } from "./duoStart.ts";
import type { SpawnPoint } from "./duoStart.ts";
import { duoTeeByIds, fireOrderMatters } from "./duoRoles.ts";
import { REJOIN_PX, REJOIN_SPEED } from "./pathfind.ts";
import { JUMP_PX, RaceClock, raceHit, raceTileAt } from "./race.ts";
import type { RacePhase } from "./race.ts";

export type DuoMsg =

  | { t: "duoReady"; key: string; spawnTile: number; lag: number }

  | { t: "duoStart"; key: string; startTick: number }

  | { t: "duoAbort"; tick: number; why: string }

  | { t: "duoTeam"; key: string; team: number; ready: boolean }

  | { t: "duoTeamIn"; key: string; team: number; ready: boolean; failed?: boolean };

export type DuoStep = { input: PlayerInput; kill: boolean; send: DuoMsg[]; lagPlus: number };

export type DuoDriverOpts = {

  tolPx: number;
  tolSpeed: number;

  killCooldownTicks: number;

  restartTicks: number;

  maxStartFails: number;
  giveUpWait: number;

  maxAborts: number;

  liveClock?: boolean;
};

export const DUO_DRIVER_DEFAULTS: Omit<DuoDriverOpts, "restartTicks" | "liveClock"> = {
  tolPx: REJOIN_PX,
  tolSpeed: REJOIN_SPEED,
  killCooldownTicks: KILL_COOLDOWN_TICKS,
  maxStartFails: 6,
  maxAborts: 10,
  giveUpWait: 1500,
};

export const DUO_RESTART_TICKS: readonly [number, number] = [1, 75];

export const DUO_START_MARGIN_TICKS = 10;

export const DUO_READY_EVERY_TICKS = 25;
export const DUO_READY_STALE_TICKS = 100;

const PLACED_PX = 1.5;
const PLACED_SPEED = 0.05;

const SETTLE_MAX_TICKS = 100;
const TIE_MAX_TICKS = 50;

export const ON_TAPE_PX = 1.5;
export const ON_TAPE_SPEED = 0.05;

const START_SLACK_TICKS = 5;

const REASK_TICKS = 100;

const NO_SIM_TEE = 64;

const REST_PX = 0.5;
const REST_SPEED = 0.01;
const CLEAR_PX = 48;
const IDLE_BEFORE_KILL = 6;
const YOUNG_LIFE_TICKS = 50;
const WALK_MAX_TICKS = 250;

const FRESH_SPEED = 1 / 512;
const WALK_OFF_SETTLE_TICKS = 300;

const BLOCK_PX = 160;

export const IDS_STABLE_TICKS = 50;

export function fireCounters(inputs: readonly PlayerInput[]): number[] {
  const out: number[] = [];
  let ctr = 0;
  let prev = 0;
  for (const i of inputs) {
    const f = i.fire & 1;
    if (f !== prev) ctr = (ctr + 1) & 63;
    prev = f;
    out.push(ctr);
  }
  return out;
}

export const counterTape = pressCounted;

export function tickOrderOf(self: TeeState, partner: TeeState, role: 0 | 1): "ok" | "wrong" | "tie" | "unknown" {
  const a = self.strongWeakId;
  const b = partner.strongWeakId;
  if (a === undefined || b === undefined) return "unknown";
  const s0 = role === 0 ? a : b;
  const s1 = role === 0 ? b : a;
  return s1 < s0 ? "ok" : s1 > s0 ? "wrong" : "tie";
}

export const DEATH_TOL_TICKS = 3;
const DEAD_END_TICKS = 4;

export const TILE_UNLOCK_TEAM = 76;

export function sacrificeCheck(col: Collision, states: Float64Array, S: number, n: number, died: { tee: 0 | 1; tick: number }, deaths = duoDeathsOf(states, S, n)): { refusal: string | null; unlockAt: number } {
  const d0 = deaths[0];
  if (deaths.length !== 1 || d0.tee !== died.tee || d0.tick !== died.tick || d0.respawned) return { refusal: `the replay's deaths (${deaths.map((x) => `tee ${x.tee} at ${x.tick}${x.respawned ? " and back" : ""}`).join(", ") || "none"}) are not the record's`, unlockAt: -1 };
  if (died.tick < 2 || died.tick > n) return { refusal: `a death at tick ${died.tick} of a ${n}-tick route`, unlockAt: -1 };
  const survivor = 1 - died.tee;
  let started = false;
  let unlocked = false;
  let unlockAt = -1;
  let lone = -1;
  const cells: number[] = [];
  const teleIn = (): boolean => col.teleType !== undefined && cells.some((i) => col.teleTypeAtIndex(i) !== 0);

  for (let e = 0; e < n; e++) {
    for (const tee of [0, 1] as const) {
      const a = (e * 2 + tee) * S;
      const b = ((e + 1) * 2 + tee) * S;
      if (states[a + FLAT_ALIVE] !== 1 || states[b + FLAT_ALIVE] !== 1) continue;
      const prev = { x: states[a + FLAT_POS_X], y: states[a + FLAT_POS_Y] };
      const pos = { x: states[b + FLAT_POS_X], y: states[b + FLAT_POS_Y] };
      const jump = Math.hypot(pos.x - prev.x, pos.y - prev.y) > JUMP_PX;
      col.getMapIndices(prev, pos, cells);
      if (cells.length === 0) {
        const here = col.getMapIndex(pos);
        if (here >= 0) cells.push(here);
      }
      const unsure = jump || teleIn();
      if (tee === survivor && e >= died.tick - 1 - DEATH_TOL_TICKS - 2 && lone < 0 && (col.svTeam === 2 || col.svTeam === undefined)) {
        if (unsure ? raceHit(col, prev, prev).start || raceHit(col, pos, pos).start : raceHit(col, prev, pos).start) lone = e;
      }
      if (unsure) continue;
      if (cells.some((i) => raceTileAt(col, i, TILE_UNLOCK_TEAM))) {
        if (unlockAt < 0) unlockAt = e;
        if (e <= died.tick - 2 - (tee === died.tee ? 0 : DEATH_TOL_TICKS)) unlocked = true;
      }
      if (tee === died.tee && !started && e <= died.tick - 2 && raceHit(col, prev, pos).start) started = true;
    }
  }
  const refusal = !started
    ? `tee ${died.tee} touches no start tile before it dies: the server takes it out of the started team, which can then never finish (teams.cpp OnCharacterDeath)`
    : !unlocked
      ? `no tee crosses an unlock-team tile (tile ${TILE_UNLOCK_TEAM}) early enough before tick ${died.tick - 1}, the tick tee ${died.tee} dies in (its own touch a tick before, the partner's ${DEATH_TOL_TICKS + 1}): in the bots' locked team that death kills both (teams.cpp OnCharacterDeath)`
      : lone >= 0
        ? `the survivor (tee ${survivor}) touches a start tile at tick ${lone}, near or after tee ${died.tee}'s death at ${died.tick}: alone in its team on a map whose sv_team is ${col.svTeam ?? "not known (it may be 2)"}, the server kills it there (ddnet.cpp:70-74)`
        : null;
  return { refusal, unlockAt };
}

export function sacrificeRefusal(col: Collision, states: Float64Array, S: number, n: number, died: { tee: 0 | 1; tick: number }, deaths = duoDeathsOf(states, S, n)): string | null {
  return sacrificeCheck(col, states, S, n, died, deaths).refusal;
}

const tileIndexOf = (col: Collision, x: number, y: number): number => Math.trunc(y / 32) * col.width + Math.trunc(x / 32);
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export type DuoStats = {

  starts: number;
  completions: number;
  aborts: number;
  kills: number;
  startFails: number;

  deaths: number;

  finishes: number;
  bestTicks: number;
  lastTicks: number;

  swaps: number;
};

type Phase = "wait" | "go" | "down";

type Stage = { points: SpawnPoint[]; a: SpawnPoint; aRest: { x: number; y: number }; b: SpawnPoint; walkDir: number; walk: { dir: 1 | -1; ticks: number; from: { x: number; y: number } } | null };

export class DuoDriver {
  readonly col: Collision;

  private teeRole: 0 | 1;
  readonly key: string;
  readonly o: DuoDriverOpts;
  readonly clock = new RaceClock();
  readonly stats: DuoStats = { starts: 0, completions: 0, aborts: 0, kills: 0, startFails: 0, deaths: 0, finishes: 0, bestTicks: -1, lastTicks: -1, swaps: 0 };
  private readonly sol: DuoSolution;
  private readonly stitched: DuoStitched;
  private readonly S: number;

  private readonly plan: [PlayerInput[], PlayerInput[]];
  private readonly n: number;
  private readonly states: Float64Array;
  private readonly idle = emptyInput();
  private phase: Phase = "wait";

  private t0 = -1;
  private lagGo = -1;
  private playing = false;

  private mate: { at: number; lag: number; tile: number } | null = null;
  private readySent = -1;
  private inbox: DuoMsg[] = [];

  private downWhy: "finished" | "aborted" = "finished";
  private restartAt = -1;
  private killAsked = -1;
  private lastKill = -1_000_000;
  private lastStep = -1;
  private wasAlive = false;
  private settleSince = -1;
  private tieSince = -1;
  private startFailRun = 0;
  private abortRun = 0;

  private lagAsked = false;
  private gaveUpValue = false;
  private gaveUpAt = -1;
  private lastPos: { x: number; y: number } | null = null;
  private measured = -1;
  private waitingSaid = false;
  private orderSaid = false;
  private predSim: SimWorld | null = null;
  private switchSeed: ((sim: SimWorld) => void) | null = null;
  private readonly notes: string[] = [];

  private readonly stage: Stage | null;

  private lastActive = -1_000_000;
  private lifeAt = -1;
  private walkSince = -1;
  private stageSaid = "";

  private walkOffAt = -1;
  private unseenSince = -1;

  private readonly died: { tee: 0 | 1; tick: number } | null;
  private ownDead = false;
  private mateDead = false;
  private runDied = false;
  private lastAlive = -1;
  private deathMiss: string | null = null;

  private fireOrderMemo: boolean | null = null;
  private idsWrongSince: { own: number; mate: number; since: number } | null = null;
  private idsFreeSaid = false;
  private sameTeeSaid = false;

  constructor(col: Collision, sol: DuoSolution, role: 0 | 1, opts: Partial<DuoDriverOpts> = {}, stitched?: DuoStitched) {
    if (!float32) throw new Error("the duo driver needs the float physics: setFloat32(true) (core/float.ts)");
    this.col = col;
    this.teeRole = role;
    this.sol = sol;
    this.key = sol.key;
    this.o = { ...DUO_DRIVER_DEFAULTS, restartTicks: DUO_RESTART_TICKS[role], ...opts };
    this.stitched = stitched ?? duoStitch(col, sol);
    const st = this.stitched;
    this.n = st.tapes[0].length;
    if (this.n < 2 || st.tapes[1].length !== this.n) throw new Error("the duo route has no ticks");
    this.S = st.states.length / (this.n + 1) / 2;
    if (!Number.isInteger(this.S)) throw new Error("the duo route's states are not whole");

    const deaths = duoDeathsOf(st.states, this.S, this.n);
    if (sol.died === undefined) {
      if (deaths.length > 0) throw new Error(`the duo route has a death its record does not plan (tee ${deaths[0].tee} at tick ${deaths[0].tick})`);
      this.died = null;
    } else {
      const chk = sacrificeCheck(col, st.states, this.S, this.n, sol.died, deaths);
      if (chk.refusal !== null) throw new Error(`the duo route's planned death (tee ${sol.died.tee} at tick ${sol.died.tick}) is not played live: ${chk.refusal}`);
      this.died = { tee: sol.died.tee, tick: sol.died.tick };
    }
    this.states = st.states;
    this.plan = [counterTape(st.tapes[0]), counterTape(st.tapes[1])];
    this.stage = this.stageOf();

    if (this.stage === null) {
      const why = unreachableStart(col, st.states.subarray(0, 2 * this.S), st.flags[0]);
      if (why !== null) throw new Error(`the duo route's start is one no server makes: ${why}; solve the route again from a start the server makes`);
    }
    this.locked = this.o.liveClock === true && clockDependent(col);
    if (this.locked) {
      const why = this.quietStart();
      if (why !== null) throw new Error(`the duo route does not play on the server's clock: ${why}`);

      const used = clockUsedOf(col, this.states, this.S);
      this.tapeDraggers = used.draggers;
      this.tapeGuns = used.guns;
    }
  }

  private readonly locked: boolean;

  private clockMovedSaid = false;
  private clockWaitSaid = false;

  private clockStuckWhy: string | null = null;

  private tapeDraggers: ReadonlySet<number> = new Set();
  private tapeGuns: ReadonlySet<number> = new Set();
  private foreign: string | null = null;
  get clockOrigin(): number {
    return (this.sol.clockBase ?? 0) + this.states[FLAT_TICK];
  }
  get clockLocked(): boolean {
    return this.locked;
  }
  get clockStuck(): string | null {
    return this.clockStuckWhy;
  }

  get meetsTeamPick(): boolean {
    return this.tapeDraggers.size > 0 || this.tapeGuns.size > 0;
  }

  foreignBeams(draggers: readonly number[], guns: readonly number[] = []): void {
    if (!this.locked || this.phase !== "go" || this.foreign !== null) return;
    const j = draggers.find((d) => this.tapeDraggers.has(d));
    if (j !== undefined) this.foreign = `dragger ${j}, one the tapes are pulled by, has its beam on a tee of neither bot`;
    const g = guns.find((d) => this.tapeGuns.has(d));
    if (j === undefined && g !== undefined) this.foreign = `turret ${g}, one the tapes meet, fired at a tee of neither bot in the team`;
  }

  private quietStart(): string | null {
    if (clockworkOf(this.col) === null) return null;

    const key = new Float64Array(2 * this.S + 1);
    key.set(this.states.subarray(0, 2 * this.S));
    key[2 * this.S] = this.stitched.flags[0];
    return quietVerdict(this.col, this.sol.clockBase ?? 0, key, () => this.quietRoll());
  }

  private quietRoll(): string | null {
    const clock = clockworkOf(this.col);
    if (clock === null) return null;
    const keep = clock.base;
    const S = this.S;
    const spans = clockFlatSpansOf(this.col);
    const w = duoWorld(this.col);
    const buf = new Float64Array(S);
    const st = this.states;
    try {
      for (const win of quietWindows(this.col, this.sol.clockBase ?? 0)) {
        setClockBase(this.col, win.base);
        w.clockBase = null;
        loadJoint(w, st, 0, this.stitched.flags[0]);
        for (let k = 0; k < win.ticks; k++) {
          w.setInput(0, this.idle);
          w.setInput(1, this.idle);
          w.step();
          for (const tee of [0, 1]) {
            w.saveFlat(tee, buf, 0, S);
            const o = tee * S;

            if (buf[FLAT_ALIVE] !== st[o + FLAT_ALIVE] || buf[FLAT_POS_X] !== st[o + FLAT_POS_X] || buf[FLAT_POS_Y] !== st[o + FLAT_POS_Y] || buf[FLAT_VEL_X] !== st[o + FLAT_VEL_X] || buf[FLAT_VEL_Y] !== st[o + FLAT_VEL_Y] || buf[FLAT_FREEZE_LEFT] > 0) return `the clockwork moves tee ${tee} lying on the joint start (base ${win.base}, tick ${k + 1})`;
            for (const [a, b] of spans) for (let j = a; j < b; j++) if (buf[j] !== 0) return `a dragger or a plasma turret reaches tee ${tee} on the joint start (base ${win.base}, tick ${k + 1})`;
          }
        }
      }
    } finally {
      setClockBase(this.col, keep);
    }
    return null;
  }

  private stageOf(): Stage | null {
    const points = spawnPointsOf(this.col);
    const same = (J: Float64Array): boolean => {
      for (let i = 0; i < 2; i++) {
        const o = i * this.S;
        for (const f of [FLAT_POS_X, FLAT_POS_Y, FLAT_VEL_X, FLAT_VEL_Y]) if (Math.abs(J[o + f] - this.states[o + f]) > 1e-6) return false;
      }
      return true;
    };
    const wo = this.sol.walkOff;
    if (wo !== undefined) {

      if (!points.some((q) => q.x === wo.spawn.x && q.y === wo.spawn.y)) throw new Error("the duo route's walk-off start is on no spawn of this map: solve it again");
      const r = walkOffRest(this.col, wo.spawn, wo.dir, wo.ticks);
      const got = { flags: 0 };
      const J = r === null ? null : jointRestStart(this.col, wo.spawn, wo.spawn, got, r);
      if (r === null || J === null || J.length !== 2 * this.S || !same(J)) throw new Error("the duo route's walk-off start is not the start this map makes: solve it again");
      if (got.flags !== (this.sol.startFlags ?? 0)) throw new Error("the duo route's walk-off start has other flags than the start this map makes: solve it again");
      return { points, a: { ...wo.spawn }, aRest: { x: r.st[FLAT_POS_X], y: r.st[FLAT_POS_Y] }, b: { ...wo.spawn }, walkDir: -wo.dir, walk: { dir: wo.dir, ticks: wo.ticks, from: r.from } };
    }
    for (const p of points) {
      const sp = duoSpawns(this.col, p);
      if (sp === null || !spawnGiven(this.col, points, sp.a, sp.b)) continue;
      const got = { flags: 0 };
      const J = jointRestStart(this.col, sp.a, sp.b, got);
      if (J === null || J.length !== 2 * this.S || !same(J)) continue;

      if (got.flags !== (this.sol.startFlags ?? 0)) throw new Error("the duo route was solved from a start without the solo / no-collision / no-hook-hit flags the server's start has: solve it again");
      return { points, a: sp.a, aRest: { x: sp.aRest[FLAT_POS_X], y: sp.aRest[FLAT_POS_Y] }, b: sp.b, walkDir: spawnWalkDir(points, sp.a, sp.b), walk: null };
    }
    return null;
  }

  get staged(): boolean {
    return this.stage !== null;
  }

  get role(): 0 | 1 {
    return this.teeRole;
  }

  get fireOrderMatters(): boolean {
    this.fireOrderMemo ??= fireOrderMatters(this.col, this.stitched);
    return this.fireOrderMemo;
  }

  get solution(): DuoSolution {
    return this.sol;
  }

  get ticks(): number {
    return this.n;
  }

  get startTick(): number {
    return this.t0;
  }

  get running(): boolean {
    return this.phase === "go" && this.playing;
  }

  get gaveUp(): boolean {
    return this.gaveUpValue;
  }

  get phaseName(): Phase {
    return this.phase;
  }

  get phaseOfRace(): RacePhase {
    return this.clock.state === "finished" ? "done" : this.clock.state === "started" ? "finish" : "start";
  }

  get startPos(): { x: number; y: number } {
    return this.startOf(this.role);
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

  noteServerTime(ticks: number): { bot: number; server: number } | null {
    const bot = this.measured;
    if (bot < 0 || Math.abs(ticks - bot) > 500) return null;
    this.measured = -1;
    this.clock.time = ticks;
    this.stats.lastTicks = ticks;
    if (this.stats.bestTicks === bot || ticks < this.stats.bestTicks) this.stats.bestTicks = ticks;
    return { bot, server: ticks };
  }

  setSwitchSeed(seed: ((sim: SimWorld) => void) | null): void {
    this.switchSeed = seed;
  }

  doing(self: TeeState | null): string {
    const at = self === null ? "" : ` at (${Math.trunc(self.pos.x / 32)},${Math.trunc(self.pos.y / 32)})`;
    if (this.gaveUpValue) return `duo${at}: giving up after ${this.startFailRun} lives that did not begin, standing`;
    if (this.clockStuckWhy !== null) return `duo${at}: not played on this server's clock (${this.clockStuckWhy}), standing`;
    const side = `tee ${this.role}`;
    if (this.phase === "wait") return `duo ${side}${at}: at the spawn, waiting for ${this.role === 0 ? "tee 1's bot" : "tee 0's bot's start"}`;
    if (this.phase === "down") return `duo ${side}${at}: ${this.downWhy === "finished" ? "the route is played" : "a miss"}, starting again`;
    if (this.ownDead && this.died !== null) return `duo ${side}${at}: died as planned at tick ${this.died.tick}, waiting for the partner's finish`;
    const e = this.t0 < 0 || this.lastStep < 0 ? 0 : Math.max(0, Math.min(this.n, this.lastStep - this.t0));
    return `duo ${side}${at}: tick ${e} of ${this.n}, section ${this.sectionOf(e) + 1} of ${this.sol.total}`;
  }

  respawned(): void {
    if (this.ownDead) return;
    if (this.phase === "go" && this.t0 >= 0) {
      const why = this.ownDeathWhy();
      if (why === null) {
        this.takeOwnDeath();
        return;
      }
      this.deathMiss = why;
    }

    this.inbox = [];
    this.newLife();
  }

  private ownDeathWhy(): string | null {
    const d = this.died;
    const last = this.lastAlive < 0 ? -1 : this.lastAlive - this.t0;
    if (d === null || d.tee !== this.role) return `own tee died off the tape after tick ${last} (the route plans no death for it)`;
    if (last < d.tick - DEATH_TOL_TICKS - 2) return `own tee died off the tape after tick ${last}, its planned death is at tick ${d.tick}`;
    return null;
  }

  private takeOwnDeath(): void {
    const d = this.died;
    if (d === null) return;
    this.ownDead = true;
    this.runDied = true;
    this.stats.deaths++;
    this.note(`own tee died as planned (alive at tick ${this.lastAlive - this.t0}, the death at ${d.tick}): waiting for the partner's finish`);
  }

  private newLife(): void {
    this.ownDead = false;
    this.mateDead = false;
    this.runDied = false;
    this.lifeAt = -1;
    this.walkSince = -1;
    this.walkOffAt = -1;
    this.phase = "wait";
    this.t0 = -1;
    this.lagGo = -1;
    this.playing = false;
    this.mate = null;
    this.readySent = -1;
    this.restartAt = -1;
    this.killAsked = -1;
    this.settleSince = -1;
    this.tieSince = -1;
    this.waitingSaid = false;
    this.sameTeeSaid = false;
    this.clock.reset();
    this.lastPos = null;
  }

  receive(msg: DuoMsg): void {
    if (msg.t === "duoTeam" || msg.t === "duoTeamIn") return;
    this.inbox.push(msg);
    if (this.inbox.length > 20) this.inbox.shift();
  }

  step(self: TeeState, partner: TeeState | null, tick: number, lag: number, mateOnServer = true, ids?: { own: number; mate: number }): DuoStep {
    const out: DuoStep = { input: this.idle, kill: false, send: [], lagPlus: 0 };
    try {
      this.decide(self, partner, tick, lag, out, mateOnServer, ids);
    } catch (e) {
      this.note(`step failed: ${messageOf(e)}`);
      out.input = this.idle;
      out.kill = false;
      out.send = [];
      out.lagPlus = 0;
    }
    this.lastStep = tick;
    if (out.input !== this.idle) this.lastActive = tick;
    return out;
  }

  private decide(self: TeeState, partner: TeeState | null, tick: number, lag: number, out: DuoStep, mateOnServer: boolean, ids: { own: number; mate: number } | undefined): void {
    if (this.deathMiss !== null) {

      const why = this.deathMiss;
      this.deathMiss = null;
      this.stats.aborts++;
      out.send.push({ t: "duoAbort", tick, why });
      this.note(why);
    }
    if (!self.alive) {
      this.wasAlive = false;

      if (this.phase === "go" && this.t0 >= 0 && !this.ownDead) {
        const why = this.ownDeathWhy();
        if (why === null) this.takeOwnDeath();
        else this.fail(tick, out, why);
      }
      if (this.ownDead) {
        this.deadWait(tick, out);
        return;
      }

      this.inbox = [];
      return;
    }
    if (!this.wasAlive) {
      this.wasAlive = true;
      if (!this.ownDead) this.newLife();
    }
    if (this.ownDead) {

      this.deadWait(tick, out);
      return;
    }
    this.lastAlive = tick;
    if (this.lifeAt < 0 || this.lifeAt > tick) this.lifeAt = tick;
    const prev = this.lastPos;
    const jumped = prev !== null && Math.hypot(self.pos.x - prev.x, self.pos.y - prev.y) > JUMP_PX;
    const seen = this.clock.observe(this.col, prev === null || jumped ? self.pos : prev, self.pos, tick);
    this.lastPos = { x: self.pos.x, y: self.pos.y };
    if (seen === "finish") {
      this.stats.finishes++;
      this.stats.lastTicks = this.clock.time;
      this.measured = this.clock.time;
      if (this.stats.bestTicks < 0 || this.clock.time < this.stats.bestTicks) this.stats.bestTicks = this.clock.time;
      this.note(`finished in ${(this.clock.time / 50).toFixed(2)} s`);
    }
    const inbox = this.inbox;
    this.inbox = [];

    if (this.gaveUpAt > tick) this.gaveUpAt = tick;
    if (this.gaveUpValue) {
      if (this.gaveUpAt < 0) this.gaveUpAt = tick;
      if (tick - this.gaveUpAt < this.o.giveUpWait) {

        if (this.role === 1 && inbox.some((m) => m.t === "duoStart" && m.key === this.key)) out.send.push({ t: "duoAbort", tick, why: "tee 1's bot was not ready for the start" });
        return;
      }
      this.gaveUpValue = false;
      this.gaveUpAt = -1;
      this.startFailRun = 0;
      this.note("trying the duo route again");
    }
    if (this.phase === "wait") this.waiting(self, partner, tick, lag, out, inbox, mateOnServer, ids);
    else if (this.phase === "go") this.going(self, partner, tick, lag, out, inbox);
    else this.down(tick, lag, out);
  }

  private waiting(self: TeeState, partner: TeeState | null, tick: number, lag: number, out: DuoStep, inbox: DuoMsg[], mateOnServer: boolean, ids: { own: number; mate: number } | undefined): void {
    this.waitingInner(self, partner, tick, lag, out, inbox, mateOnServer, ids);

    if (this.role === 1 && this.phase === "wait" && inbox.some((m) => m.t === "duoStart" && m.key === this.key) && !out.send.some((m) => m.t === "duoAbort")) {
      out.send.push({ t: "duoAbort", tick, why: "tee 1's bot was not ready for the start" });
      this.note("a start came while not ready: told tee 0's bot");
    }
  }

  private waitingInner(self: TeeState, partner: TeeState | null, tick: number, lag: number, out: DuoStep, inbox: DuoMsg[], mateOnServer: boolean, ids: { own: number; mate: number } | undefined): void {
    for (const m of inbox) if (m.t === "duoReady" && this.role === 0 && m.key === this.key) this.mate = { at: tick, lag: m.lag, tile: m.spawnTile };

    if (this.locked && this.clockStuckWhy === null) {
      const from = tick + lag + START_SLACK_TICKS;
      if (nextAlike(this.col, this.clockOrigin, from, 0) === null && nextAlike(this.col, this.clockOrigin, from, 1) === null) {
        this.clockStuckWhy = `no server tick from ${from} on is alike the route's clock origin ${this.clockOrigin} (${noAlikeWhy(this.col)})`;
        this.note(`the duo route is not played on this server's clock: ${this.clockStuckWhy}`);
      }
    }
    if (this.clockStuckWhy !== null) return;

    if (!this.sameTeeSaid && inbox.some((m) => m.t === (this.role === 0 ? "duoStart" : "duoReady") && m.key === this.key)) {
      this.sameTeeSaid = true;
      this.note(`the other bot plays tee ${this.role} too (its ${this.role === 0 ? "start" : "ready"} word): nothing starts till one of the two plays the other tee`);
    }

    if (this.killAsked >= 0 && tick - this.killAsked < this.o.killCooldownTicks) return;
    this.killAsked = -1;
    if (partner === null || !partner.alive) {

      this.settleSince = -1;
      if (!this.waitingSaid) this.note("the other bot is not on the server: standing");
      this.waitingSaid = true;

      if (this.stage !== null && mateOnServer) {
        if (this.unseenSince < 0 || this.unseenSince > tick) this.unseenSince = tick;
        if (tick - this.unseenSince > this.o.giveUpWait) {
          this.unseenSince = -1;
          this.gaveUpValue = true;
          this.gaveUpAt = tick;
          this.note(`the other bot's tee was not seen for ${this.o.giveUpWait} ticks (a tee in a solo part is not sent without show-others): giving up for a while`);
        }
      } else this.unseenSince = -1;
      return;
    }
    this.unseenSince = -1;

    if (ids !== undefined && this.idsWrong(ids, tick)) return;
    if (this.stage !== null) {

      if (!this.staging(self, partner, tick, lag, out)) return;
    } else {
      const mine = this.placed(self, this.role, tick);
      if (mine === "moving") return;
      if (mine === "off") {
        const here = tileIndexOf(this.col, self.pos.x, self.pos.y);
        const want = tileIndexOf(this.col, this.startOf(this.role).x, this.startOf(this.role).y);
        this.askKill(tick, out, here !== want ? `on tile ${here % this.col.width},${Math.trunc(here / this.col.width)}, the route's tee ${this.role} starts on ${want % this.col.width},${Math.trunc(want / this.col.width)}` : "not at rest on the planned pixel");
        return;
      }
    }
    this.settleSince = -1;
    const order = tickOrderOf(self, partner, this.role);
    if (order === "unknown" && !this.orderSaid) {
      this.orderSaid = true;
      this.note("the server does not say the tick order (m_StrongWeakId): taking it as the route's");
    }
    if (order === "tie") {
      if (this.tieSince < 0) this.tieSince = tick;
      if (tick - this.tieSince < TIE_MAX_TICKS) return;
    } else this.tieSince = -1;
    if (order === "wrong" || order === "tie") {

      if (this.role === 1) this.askKill(tick, out, "the tick order is not the route's (tee 1 must tick first)");
      return;
    }
    const theirs = this.placed(partner, 1 - this.role, tick);
    if (this.role === 1) {

      if (this.readySent < 0 || tick - this.readySent >= DUO_READY_EVERY_TICKS) {
        this.readySent = tick;
        const p = this.startOf(1);
        out.send.push({ t: "duoReady", key: this.key, spawnTile: tileIndexOf(this.col, p.x, p.y), lag });
      }
      for (const m of inbox) if (m.t === "duoStart" && m.key === this.key) this.begin(m.startTick, tick, lag, out);
      return;
    }

    const mate = this.mate;
    const p1 = this.startOf(1);
    if (mate === null || tick - mate.at > DUO_READY_STALE_TICKS || mate.tile !== tileIndexOf(this.col, p1.x, p1.y) || theirs !== "on") return;
    let t0 = tick + 2 * (lag + mate.lag) + DUO_START_MARGIN_TICKS + (lag & 1);

    if (this.locked) {
      const t = nextAlike(this.col, this.clockOrigin, t0, t0 & 1) ?? nextAlike(this.col, this.clockOrigin, t0);
      if (t === null) return;
      if (t - tick > LIVE_CLOCK_MAX_WAIT) {
        if (!this.clockWaitSaid) {
          this.clockWaitSaid = true;
          this.note(`the route plays from server tick ${t} on: the tapes are begun ${LIVE_CLOCK_MAX_WAIT} ticks before it, now ${tick}`);
        }
        return;
      }
      if (t !== t0 && !this.clockMovedSaid) {
        this.clockMovedSaid = true;
        this.note(`the tapes begin on tick ${t} (alike the route's clock origin ${this.clockOrigin}), not ${t0}`);
      }
      t0 = t;
    }
    out.send.push({ t: "duoStart", key: this.key, startTick: t0 });
    this.begin(t0, tick, lag, out);
  }

  private idsWrong(ids: { own: number; mate: number }, tick: number): boolean {
    const want = duoTeeByIds(ids.own, ids.mate);
    if (want === null || want === this.teeRole) {
      this.idsWrongSince = null;
      return false;
    }
    if (!this.fireOrderMatters) {
      this.idsWrongSince = null;
      if (!this.idsFreeSaid) {
        this.idsFreeSaid = true;
        this.note(`client ids ${ids.own} (this bot, tee ${this.teeRole}) and ${ids.mate}: tee 0's bot is not on the lower id, and this route plays the same in either order of the two tees' presses (duoRoles.ts): played as it is`);
      }
      return false;
    }
    const w = this.idsWrongSince;
    if (w === null || w.own !== ids.own || w.mate !== ids.mate || w.since > tick) {
      this.idsWrongSince = { own: ids.own, mate: ids.mate, since: tick };
      this.stageNote(`client ids ${ids.own} (this bot, tee ${this.teeRole}) and ${ids.mate}: this route needs tee 0's bot on the lower id (the server fires the presses in id order): standing a moment, then playing tee ${want}`);
      return true;
    }
    if (tick - w.since < IDS_STABLE_TICKS) return true;
    this.swapTee(want, `client ids ${ids.own} (this bot) and ${ids.mate}: this route needs tee 0's bot on the lower id (the server fires the presses in id order)`);
    return true;
  }

  private swapTee(tee: 0 | 1, why: string): void {
    const was = this.teeRole;
    if (tee === was) return;
    this.teeRole = tee;
    if (this.o.restartTicks === DUO_RESTART_TICKS[was]) this.o.restartTicks = DUO_RESTART_TICKS[tee];
    this.stats.swaps++;
    this.idsWrongSince = null;
    this.sameTeeSaid = false;
    this.mate = null;
    this.readySent = -1;
    this.settleSince = -1;
    this.tieSince = -1;
    this.walkSince = -1;
    this.walkOffAt = -1;
    this.stageSaid = "";
    this.waitingSaid = false;
    this.note(`${why}: this bot plays tee ${tee} now (it played tee ${was})`);
  }

  private staging(self: TeeState, partner: TeeState, tick: number, lag: number, out: DuoStep): boolean {
    const st = this.stage as Stage;
    const a = this.role === 0 ? self : partner;
    const b = this.role === 0 ? partner : self;
    if (this.placedOn(a, 0) && this.placedOn(b, 1)) {
      this.walkSince = -1;
      this.stageSaid = "";
      return true;
    }
    const own = this.role === 0 ? a : b;

    const young = tick - this.lifeAt < YOUNG_LIFE_TICKS;
    const settling = tick - this.lifeAt < SETTLE_MAX_TICKS && (moving(a) || moving(b));
    const idleLong = tick - this.lastActive >= lag + IDLE_BEFORE_KILL;

    const aLies = Math.abs(a.pos.x - st.aRest.x) <= REST_PX && Math.abs(a.pos.y - st.aRest.y) <= REST_PX && Math.abs(a.vel.x) <= REST_SPEED && Math.abs(a.vel.y) <= REST_SPEED && !a.frozen && (st.walk === null || Math.abs(a.vel.x - this.states[FLAT_VEL_X]) < FRESH_SPEED);
    if (this.role === 0) {
      if (aLies) {
        this.stageNote(st.walk === null ? "tee 0 lies on its spawn, waiting for tee 1's bot to respawn beside it" : `tee 0 lies walked off on (${st.aRest.x},${st.aRest.y}), waiting for tee 1's bot to respawn on the spawn`);
        return false;
      }

      if (st.walk !== null && this.walkingOff(a, b, tick, lag, idleLong, out)) return false;
      if (young || (settling && moving(own))) return false;
      if (!this.clearOf(b)) {

        const ahead = (a.pos.x - b.pos.x) * st.walkDir;
        if (ahead > 0 && ahead < BLOCK_PX && Math.abs(a.pos.y - b.pos.y) < 64 && !moving(a)) {
          if (!idleLong) return false;
          this.askKill(tick, out, `staging: tee 0 at (${Math.round(a.pos.x)},${Math.round(a.pos.y)}) blocks the second tee's way out, respawning`);
          return false;
        }
        this.stageNote("waiting for the second tee to get out of tee 0's way");
        return false;
      }

      if (moving(b) && Math.hypot(b.pos.x - st.a.x, b.pos.y - st.a.y) < 320) return false;
      if (!idleLong) return false;
      this.askKill(tick, out, `staging: respawning tee 0 on its spawn (${st.a.x},${st.a.y}), the second tee at (${Math.round(b.pos.x)},${Math.round(b.pos.y)})`);
      return false;
    }
    if (aLies) {
      if (young || settling) return false;
      if (!idleLong) return false;
      const pick = serverSpawnPick(this.col, st.points, [a.pos]);
      if (pick === null || pick.pos.x !== st.b.x || pick.pos.y !== st.b.y) {
        this.stageNote(`the server would not put tee 1 on its spawn (${st.b.x},${st.b.y}) now`);
        return false;
      }
      this.askKill(tick, out, st.walk === null ? `staging: tee 0 lies on its spawn, respawning tee 1 on (${st.b.x},${st.b.y}) beside it` : `staging: tee 0 lies walked off on (${st.aRest.x},${st.aRest.y}), respawning tee 1 on the spawn (${st.b.x},${st.b.y})`);
      return false;
    }
    if (young || settling) return false;
    if (this.clearOf(b)) {
      this.walkSince = -1;
      this.stageNote(st.walk === null ? "out of tee 0's way, waiting for tee 0's bot's respawn" : "out of tee 0's way, waiting for tee 0's respawn and walk");
      return false;
    }
    if (this.walkSince < 0) this.walkSince = tick;
    if (tick - this.walkSince <= WALK_MAX_TICKS) {
      this.stageNote(`walking out of tee 0's way (${st.walkDir > 0 ? "right" : "left"})`);
      out.input = st.walkDir > 0 ? this.walkRight : this.walkLeft;
      return false;
    }

    if (idleLong) {
      this.walkSince = -1;
      this.askKill(tick, out, "staging: could not get out of tee 0's way, respawning");
    }
    return false;
  }

  private startSaid = false;
  private lastOnTape = -1;

  private lastLooked = -1;

  private missDetail(tee: TeeState, role: number, idx: number): string {
    const o = (idx * 2 + role) * this.S;
    const st = this.states;
    const r = (v: number): string => (Math.round(v * 256) / 256).toString();
    return `tee ${role} p(${r(tee.pos.x)},${r(tee.pos.y)}) v(${r(tee.vel.x)},${r(tee.vel.y)}) frozen ${tee.frozen ? tee.freezeTicksLeft : 0} hook ${tee.hookState}/${tee.hookedPlayer}, tape p(${r(st[o + FLAT_POS_X])},${r(st[o + FLAT_POS_Y])}) v(${r(st[o + FLAT_VEL_X])},${r(st[o + FLAT_VEL_Y])}) frozen ${st[o + FLAT_FREEZE_LEFT]}`;
  }
  private readonly walkRight: PlayerInput = { ...emptyInput(), direction: 1 };
  private readonly walkLeft: PlayerInput = { ...emptyInput(), direction: -1 };

  private stageNote(s: string): void {
    if (s === this.stageSaid) return;
    this.stageSaid = s;
    this.note(s);
  }

  private placedOn(tee: TeeState, role: number): boolean {
    const p = this.startOf(role);
    return Math.abs(tee.pos.x - p.x) <= PLACED_PX && Math.abs(tee.pos.y - p.y) <= PLACED_PX && Math.abs(tee.vel.x) <= PLACED_SPEED && Math.abs(tee.vel.y) <= PLACED_SPEED && !tee.frozen;
  }

  private clearOf(b: TeeState): boolean {
    const st = this.stage as Stage;
    const pick = serverSpawnPick(this.col, st.points, [b.pos]);
    if (pick === null || pick.pos.x !== st.a.x || pick.pos.y !== st.a.y) return false;
    if (st.walk !== null) return pointSegmentDist(b.pos, st.a, st.walk.from) > CLEAR_PX && pointSegmentDist(b.pos, st.walk.from, st.aRest) > CLEAR_PX;
    return pointSegmentDist(b.pos, st.a, st.aRest) > CLEAR_PX;
  }

  private walkingOff(a: TeeState, b: TeeState, tick: number, lag: number, idleLong: boolean, out: DuoStep): boolean {
    const st = this.stage as Stage;
    const w = st.walk as NonNullable<Stage["walk"]>;
    if (this.walkOffAt > tick) this.walkOffAt = -1;
    if (this.walkOffAt >= 0) {
      const e = tick - this.walkOffAt;
      if (e < w.ticks) {
        out.input = w.dir > 0 ? this.walkRight : this.walkLeft;
        return true;
      }

      const sliding = Math.abs(a.vel.x) > REST_SPEED || Math.abs(a.vel.y) > REST_SPEED;
      if (e < w.ticks + lag + 4 || (sliding && e < w.ticks + lag + WALK_OFF_SETTLE_TICKS)) return true;
      this.walkOffAt = -1;
      return false;
    }
    const fresh = Math.abs(a.pos.x - w.from.x) <= REST_PX && Math.abs(a.pos.y - w.from.y) <= REST_PX && Math.abs(a.vel.x) < FRESH_SPEED && Math.abs(a.vel.y) < FRESH_SPEED && !a.frozen;
    if (!fresh || !this.clearOf(b) || moving(b) || !idleLong) return false;
    this.walkOffAt = tick;
    this.note(`staging: tee 0 lies fresh on (${w.from.x},${w.from.y}), walking it ${w.dir > 0 ? "right" : "left"} ${w.ticks} ticks off tee 1's way`);
    out.input = w.dir > 0 ? this.walkRight : this.walkLeft;
    return true;
  }

  private startDetail(self: TeeState, partner: TeeState, idx: number): string {
    const one = (tee: TeeState, role: number): string => {
      const o = (idx * 2 + role) * this.S;
      const st = this.states;
      const d = (v: number): string => (Math.abs(v) < 1e-9 ? "0" : v.toFixed(4).replace(/0+$/, ""));
      return `tee ${role} d(${d(tee.pos.x - st[o + FLAT_POS_X])},${d(tee.pos.y - st[o + FLAT_POS_Y])}) dv(${d(tee.vel.x - st[o + FLAT_VEL_X])},${d(tee.vel.y - st[o + FLAT_VEL_Y])})`;
    };
    return `${one(self, this.role)}, ${one(partner, 1 - this.role)}`;
  }

  private placed(tee: TeeState, role: number, tick: number): "on" | "moving" | "off" {
    const p = this.startOf(role);
    const near = Math.abs(tee.pos.x - p.x) <= PLACED_PX && Math.abs(tee.pos.y - p.y) <= PLACED_PX;
    const still = Math.abs(tee.vel.x) <= PLACED_SPEED && Math.abs(tee.vel.y) <= PLACED_SPEED && !tee.frozen;
    if (near && still) return "on";
    if (role !== this.role) return "moving";
    if (this.settleSince < 0) this.settleSince = tick;

    return tick - this.settleSince < SETTLE_MAX_TICKS ? "moving" : "off";
  }

  private askKill(tick: number, out: DuoStep, why: string): void {
    if (tick - this.lastKill < this.o.killCooldownTicks) return;
    this.lastKill = tick;
    this.killAsked = tick;
    this.stats.kills++;
    this.stats.startFails++;
    this.startFailRun++;
    this.settleSince = -1;
    this.note(`/kill: ${why}`);
    out.kill = true;
    if (this.startFailRun >= this.o.maxStartFails) {
      this.gaveUpValue = true;
      this.gaveUpAt = tick;
      this.note(`${this.startFailRun} lives in a row did not begin, giving up for a while`);
    }
  }

  private begin(t0: number, tick: number, lag: number, out: DuoStep): void {
    if (!Number.isInteger(t0) || t0 - lag - tick < START_SLACK_TICKS) {

      this.fail(tick, out, `the start tick ${t0} is too near (now ${tick}, lead ${lag})`);
      return;
    }

    if (this.locked && !clockAlike(this.col, this.clockOrigin, t0)) {
      this.fail(tick, out, `the start tick ${t0} is not alike the route's clock origin ${this.clockOrigin}`);
      return;
    }
    if (this.locked) setClockBase(this.col, runBase(this.col, this.sol.clockBase ?? 0, this.states[FLAT_TICK], t0));
    this.phase = "go";
    this.t0 = t0;
    this.lagGo = lag;
    this.clockMovedSaid = false;
    this.clockWaitSaid = false;
    this.foreign = null;
    this.playing = false;
    this.startFailRun = 0;
    this.stats.starts++;
    this.startSaid = false;
    this.lastOnTape = -1;
    this.lastLooked = -1;
    this.lagAsked = false;
    this.ownDead = false;
    this.mateDead = false;
    this.runDied = false;
    this.note(`duo run: the tapes begin on tick ${t0}, lead ${lag}`);
  }

  private going(self: TeeState, partner: TeeState | null, tick: number, lag: number, out: DuoStep, inbox: DuoMsg[]): void {
    for (const m of inbox) {
      if (m.t === "duoAbort") {
        this.down2(tick, "aborted", `the other bot aborted at ${m.tick}: ${m.why}`);
        return;
      }
    }

    if (this.foreign !== null) {
      const why = this.foreign;
      this.foreign = null;
      this.fail(tick, out, why);
      return;
    }

    if (lag !== this.lagGo) {
      if (this.playing) {
        this.fail(tick, out, `the lead changed from ${this.lagGo} to ${lag} ticks`);
        return;
      }
      this.lagGo = lag;
    }

    if (this.playing && this.lastStep >= 0 && tick - this.lastStep > 2 && this.lastStep + 2 + lag - this.t0 < this.n) {
      this.fail(tick, out, `${Math.round((tick - this.lastStep) / 2) - 1} decisions were not made on time`);
      return;
    }
    const ei = tick - this.t0;
    const d = this.died;

    if (d !== null && d.tee !== this.role && !this.mateDead && ei >= d.tick - DEATH_TOL_TICKS && (partner === null || !partner.alive || ei >= d.tick)) {
      this.mateDead = true;
      this.runDied = true;
      this.note(`the partner's planned death (tick ${d.tick}): seen at tick ${ei}${partner === null || !partner.alive ? "" : ", its tee is not looked at any more"}`);
    }
    if (!this.mateDead && (partner === null || !partner.alive)) {
      this.fail(tick, out, "the partner is gone");
      return;
    }
    const mate = this.mateDead ? null : partner;

    const selfDies = d !== null && d.tee === this.role;
    if (selfDies && ei > d.tick + DEATH_TOL_TICKS) {
      this.fail(tick, out, `own tee off the tape at tick ${ei}: alive, its planned death at tick ${d.tick} did not come`);
      return;
    }

    const at = Math.max(0, Math.min(this.n, ei));
    const selfLooked = !(selfDies && at >= d.tick);
    if (!this.startSaid && ei >= 0 && ei <= this.n && mate !== null) {
      this.startSaid = true;
      this.note(`the tapes' first look, tick ${ei}: ${this.startDetail(self, mate, ei)}`);
    }
    const dev = ei > this.n ? null : ((selfLooked ? this.deviation(self, this.role, at) : null) ?? (mate === null ? null : this.deviation(mate, 1 - this.role, at)));
    if (dev !== null) {

      this.note(`miss at tick ${at} (both on the tape at ${this.lastOnTape}): ${this.missDetail(self, this.role, at)}${mate === null ? "" : `; ${this.missDetail(mate, 1 - this.role, at)}`}`);
      this.fail(tick, out, `${dev.who === 0 ? "own tee" : "the partner"} off the tape at tick ${at}: ${dev.why}`);
      return;
    }
    if (ei <= this.n) this.lastLooked = ei;
    const selfOff = selfLooked && this.offTape(self, this.role, at);
    const mateOff = mate !== null && this.offTape(mate, 1 - this.role, at);
    if (!selfOff && !mateOff) this.lastOnTape = at;
    if (ei >= this.n) {

      if (selfDies) return;

      if (this.lastLooked < this.n - 3) {
        this.down2(tick, "finished", `the run's end was not seen (from tick ${this.lastLooked}): not counted as played`);
        return;
      }

      this.stats.completions++;
      this.abortRun = 0;
      this.down2(tick, "finished", `the route is played (${this.n} ticks)`);
      return;
    }

    if (ei >= 0 && selfLooked && (selfOff || mateOff)) {
      const why = this.predictedMiss(self, mate, ei, lag);
      if (why !== null) {
        this.fail(tick, out, why);
        return;
      }
    }
    const e = tick + lag - this.t0;

    if (!this.playing && !this.lagAsked && (((e % 2) + 2) % 2) === 1) {
      this.lagAsked = true;
      out.lagPlus = 1;
      this.lagGo = lag + 1;
      return;
    }
    if (e < 0) return;
    if (e >= this.n) return;

    if (!this.playing && e >= 2) {
      this.fail(tick, out, `the tapes' first decision was not made on time (this one plays tape tick ${e})`);
      return;
    }
    this.playing = true;
    out.input = this.plan[this.role][e];
  }

  inputAt(e: number): PlayerInput {
    if (e < 0) return this.idle;
    return this.plan[this.role][Math.min(e, this.n - 1)];
  }

  catchUp(self: TeeState, tick: number, lag: number, earliest: number = tick + 3): { tick: number; input: PlayerInput }[] {
    const out: { tick: number; input: PlayerInput }[] = [];
    if (this.phase !== "go" || this.ownDead || this.lastStep < 0 || !self.alive || lag !== this.lagGo) return out;
    let d = this.lastStep + 2;
    while (d < tick && d + lag - this.t0 < 0) {
      this.lastStep = d;
      d += 2;
    }
    if (d >= tick) return out;
    if (!this.playing && ((d + lag - this.t0) & 1) === 1) return out;
    if (d + 1 + lag < earliest) return out;
    for (; d < tick; d += 2) {
      const e = d + lag - this.t0;
      if (e >= this.n) break;
      const input = this.inputAt(e);
      out.push({ tick: d, input });
      this.lastStep = d;
      this.playing = true;

      if (input !== this.idle && d > this.lastActive) this.lastActive = d;
    }
    return out;
  }

  private fail(tick: number, out: DuoStep, why: string): void {
    this.stats.aborts++;
    out.send.push({ t: "duoAbort", tick, why });
    this.down2(tick, "aborted", why);
  }

  private down2(tick: number, why: "finished" | "aborted", note: string): void {
    this.phase = "down";
    this.downWhy = why;
    this.restartAt = tick + this.o.restartTicks;
    this.killAsked = -1;
    this.note(note);
    if (why === "aborted") {
      this.abortRun++;
      if (this.abortRun >= this.o.maxAborts) {
        this.gaveUpValue = true;
        this.gaveUpAt = tick;
        this.abortRun = 0;
        this.note(`${this.o.maxAborts} runs in a row missed, giving up for a while`);
      }
    }

    const sacrificed = this.runDied || (this.died !== null && this.t0 >= 0 && tick >= this.t0);
    this.ownDead = false;
    this.mateDead = false;
    this.runDied = false;
    if (this.stage !== null && !sacrificed) {

      this.phase = "wait";
      this.playing = false;
      this.mate = null;
      this.readySent = -1;
      this.settleSince = -1;
      this.tieSince = -1;
        this.waitingSaid = false;
      this.walkSince = -1;
      this.walkOffAt = -1;
      this.stageSaid = "";
    }
  }

  private deadWait(tick: number, out: DuoStep): void {
    const inbox = this.inbox;
    this.inbox = [];
    for (const m of inbox) {
      if (m.t === "duoAbort") {
        this.down2(tick, "aborted", `the other bot aborted at ${m.tick} after this tee's planned death: ${m.why}`);
        return;
      }
    }
    out.input = this.idle;
    if (tick - this.t0 < this.n + DEAD_END_TICKS) return;
    this.stats.completions++;
    this.abortRun = 0;
    this.down2(tick, "finished", `the route is played (${this.n} ticks): this tee died as planned at tick ${this.died?.tick ?? -1}`);
  }

  killHold: ((tick: number) => boolean) | null = null;

  private down(tick: number, lag: number, out: DuoStep): void {
    if (tick < this.restartAt) return;
    if (this.downWhy === "aborted" && tick - this.lastActive < lag + IDLE_BEFORE_KILL) return;
    if (this.downWhy === "finished" && this.killHold !== null && this.killHold(tick)) return;
    if (this.killAsked >= 0 && tick - this.killAsked < REASK_TICKS) return;
    if (tick - this.lastKill < this.o.killCooldownTicks) return;
    this.lastKill = tick;
    this.killAsked = tick;
    this.stats.kills++;
    out.kill = true;
    this.note(`/kill: ${this.downWhy === "finished" ? "the run is over, running it again" : "a miss, starting again"}`);
  }

  private startOf(role: number): { x: number; y: number } {
    const o = role * this.S;
    return { x: this.states[o + FLAT_POS_X], y: this.states[o + FLAT_POS_Y] };
  }

  private sectionOf(e: number): number {
    const gates = this.stitched.gateAt;
    for (let k = 0; k < gates.length; k++) if (gates[k] >= e) return k;
    return Math.max(0, gates.length - 1);
  }

  private deviation(tee: TeeState, role: number, idx: number): { who: number; why: string } | null {
    const o = (idx * 2 + role) * this.S;
    const st = this.states;
    const dx = tee.pos.x - st[o + FLAT_POS_X];
    const dy = tee.pos.y - st[o + FLAT_POS_Y];
    const dvx = tee.vel.x - st[o + FLAT_VEL_X];
    const dvy = tee.vel.y - st[o + FLAT_VEL_Y];
    if (Math.abs(dx) > this.o.tolPx || Math.abs(dy) > this.o.tolPx) return { who: role === this.role ? 0 : 1, why: `${Math.hypot(dx, dy).toFixed(1)} px away` };
    if (Math.abs(dvx) > this.o.tolSpeed || Math.abs(dvy) > this.o.tolSpeed) return { who: role === this.role ? 0 : 1, why: `speed off by ${Math.hypot(dvx, dvy).toFixed(2)} px/tick` };
    return null;
  }

  private offTape(tee: TeeState, role: number, idx: number): boolean {
    const o = (idx * 2 + role) * this.S;
    const st = this.states;
    return (
      Math.abs(tee.pos.x - st[o + FLAT_POS_X]) > ON_TAPE_PX ||
      Math.abs(tee.pos.y - st[o + FLAT_POS_Y]) > ON_TAPE_PX ||
      Math.abs(tee.vel.x - st[o + FLAT_VEL_X]) > ON_TAPE_SPEED ||
      Math.abs(tee.vel.y - st[o + FLAT_VEL_Y]) > ON_TAPE_SPEED
    );
  }

  predictLanding(self: TeeState, partner: TeeState | null, ei: number, lag: number, partnerIdle = false): { self: Float64Array; partner: Float64Array } | null {
    const land = ei + lag;
    if (land > this.n || land < 0 || ei < 0) return null;
    const sim = (this.predSim ??= duoWorld(this.col));
    const me = this.role;
    const other = 1 - me;
    const remap = (hooked: number, mate: number, simMate: number): number => (hooked === -1 ? -1 : hooked === mate ? simMate : NO_SIM_TEE);
    sim.applyTeeState(me, { ...self, id: me, hookedPlayer: remap(self.hookedPlayer, partner === null ? -2 : partner.id, other), ddnetFlags: simFlagsOf(self) });
    if (partner === null) sim.applyTeeState(other, { ...self, id: other, alive: false, hookState: 0, hookedPlayer: -1, ddnetFlags: simFlagsOf(self) });
    else sim.applyTeeState(other, { ...partner, id: other, hookedPlayer: remap(partner.hookedPlayer, self.id, me), ddnetFlags: simFlagsOf(partner) });

    sim.setHeldInput(me, ei > 0 ? this.plan[me][ei - 1] : this.idle);
    sim.setHeldInput(other, ei > 0 ? this.plan[other][ei - 1] : this.idle);
    this.switchSeed?.(sim);

    if (this.locked) sim.clockAt(this.t0 + ei);
    for (let k = 0; k < lag; k++) {
      const u = ei + k;
      sim.setInput(me, u < this.n ? this.plan[me][u] : this.idle);
      sim.setInput(other, partnerIdle || u >= this.n ? this.idle : this.plan[other][u]);
      sim.step();
    }
    if (!sim.isAlive(me)) return null;
    const out = { self: new Float64Array(this.S), partner: new Float64Array(this.S) };
    sim.saveFlat(me, out.self, 0, this.S);
    sim.saveFlat(other, out.partner, 0, this.S);
    return out;
  }

  predictedMiss(self: TeeState, partner: TeeState | null, ei: number, lag: number): string | null {
    const land = ei + lag;
    if (land > this.n || land < 0) return null;

    if (this.died !== null && this.died.tee === this.role && land >= this.died.tick - DEATH_TOL_TICKS) return null;
    const p = this.predictLanding(self, partner, ei, lag);
    if (p === null) return "the tee is predicted to die";
    const o = (land * 2 + this.role) * this.S;
    const st = this.states;
    const b = p.self;
    const dx = b[FLAT_POS_X] - st[o + FLAT_POS_X];
    const dy = b[FLAT_POS_Y] - st[o + FLAT_POS_Y];

    if (Math.abs(dx) > 2 * this.o.tolPx || Math.abs(dy) > 2 * this.o.tolPx) return `predicted ${Math.hypot(dx, dy).toFixed(1)} px off the tape at tick ${land}`;
    if (Math.abs(b[FLAT_VEL_X] - st[o + FLAT_VEL_X]) > 2 * this.o.tolSpeed || Math.abs(b[FLAT_VEL_Y] - st[o + FLAT_VEL_Y]) > 2 * this.o.tolSpeed) return `predicted speed off the tape at tick ${land}`;
    if ((b[FLAT_FREEZE_LEFT] > 0) !== (st[o + FLAT_FREEZE_LEFT] > 0) && Math.abs(dx) + Math.abs(dy) > ON_TAPE_PX) return `predicted frozen state off the tape at tick ${land}`;
    return null;
  }
}

const moving = (tee: TeeState): boolean => Math.abs(tee.vel.x) > PLACED_SPEED || Math.abs(tee.vel.y) > PLACED_SPEED;
