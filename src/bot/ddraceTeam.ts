import type { DuoMsg } from "../plan/duoDriver.ts";

export type TeamMode = 0 | 1 | 2 | 3;

export type TeamOpts = {

  lock: boolean;

  solo: boolean;

  maxTries: number;
  giveUpWait: number;

  joinWait: number;
  mateWait: number;
  lockWait: number;
  wordWait: number;

  changeDelay: number;
  voteWait: number;

  resendEvery: number;
  resendMax: number;

  finishWait: number;
  finishWaitFree: number;
};

export const TEAM_DEFAULTS: TeamOpts = {
  lock: true,
  solo: false,
  maxTries: 5,
  giveUpWait: 1500,
  joinWait: 100,
  mateWait: 500,
  lockWait: 100,
  wordWait: 400,
  changeDelay: 175,
  voteWait: 250,
  resendEvery: 25,
  resendMax: 40,
  finishWait: 300,
  finishWaitFree: 6000,
};

const LOCK_TRIES = 3;

const COMMAND_GAP_TICKS = 15;

const TEAM_MAX = 63;

const LOCK_COST = 250;
const LOCK_SCORE_LIMIT = 750;

const LEAVE_MAX_TICKS = 600;
const LEAVE_MAX_SENDS = 5;
const LEAVE_MATE_WAIT = 60;

const STATE_FRESH_TICKS = 25;

export type TeamEvent = "joined" | "locked" | "gaveUp" | "noWord" | "disabled" | "forced" | "mateWait";

export type TeamNames = { own: readonly string[]; mate: readonly string[] };

export type TeamIn = {
  tick: number;

  alive: boolean;
  pre: boolean;
  ownId: number;

  mateId: number;

  chatHeld?: boolean;
};

export type TeamStep = {

  hold: boolean;

  commands: string[];

  send: DuoMsg[];

  kill: boolean;
};

type Phase = "idle" | "word" | "join" | "mate" | "lock" | "unlock" | "in" | "up" | "gaveUp" | "leave";
type Refusal = "fast" | "vote" | "racing" | "dead" | "full" | "already" | "started" | "other";

const MUTED = /^You are not permitted to talk for the next (\d+) seconds?|^This server has an initial chat delay, you will be able to talk in (\d+) seconds?/u;

const JOINED = /^'(.*)' joined team (\d+)$/u;
const LOCKED = /^'(.*)' locked your team\./u;
const UNLOCKED = /^'(.*)' unlocked your team\.|^Your team was unlocked by an unlock team tile/u;
const TILE_UNLOCKED = /^Your team was unlocked by an unlock team tile/u;

export function refusalOf(text: string): Refusal | "disabled" | "mandatory" | null {
  if (/^Teams are disabled/u.test(text)) return "disabled";
  if (/^You have to be in a team with other tees to start/u.test(text)) return "mandatory";
  if (/^You can't change teams that fast/u.test(text)) return "fast";
  if (/^You are running a vote/u.test(text)) return "vote";
  if (/^You have started racing already/u.test(text)) return "racing";
  if (/^You can't change teams while you are dead/u.test(text)) return "dead";
  if (/^You are in this team already/u.test(text)) return "already";
  if (/^This team started already/u.test(text)) return "started";
  if (/^This team is locked using \/lock|^This team already has the maximum allowed size|^This team is currently saving|^Your team is currently saving|^Invalid team number|^No empty team left|^You have used practice mode already/u.test(text)) return "other";
  return null;
}

export class DdraceTeam {
  readonly role: 0 | 1;
  readonly o: TeamOpts;
  private mode: TeamMode | undefined;
  private duo = false;
  private key = "";
  private learned: "forced" | "off" | null = null;
  private phase: Phase = "idle";

  private team = 0;
  private tries = 0;
  private sentAt = -1;
  private sent = false;
  private retryAt = 0;
  private joinedAt = -1_000_000;
  private lastCmd = -1_000_000;

  private since = 0;
  private lockSentAt = -1;
  private lockTries = 0;
  private locked = false;
  private resends = 0;
  private wordAt = -1;
  private failedTeam = 0;
  private giveUpUntil = 0;
  private noWordSaid = false;
  private ownIdSeen = -1;
  private changedAt = -1_000_000;
  private lastWord = -1_000_000;
  private unlockPending = false;

  private tileUnlocked = false;

  private zeroed = false;
  private wordNew = false;
  private pendingWords: DuoMsg[] = [];

  private lockScore = 0;
  private lockScoreAt = 0;
  private muteSeconds = 0;
  private mutedUntil = 0;

  private leaveAt = 0;
  private leaveSends = 0;
  private leaveCmdAt = -1_000_000;
  private needUnlock = false;
  private leaveDone = false;
  private ownLeft = false;
  private unlockTries = 0;

  private teams: readonly number[] | null = null;
  private ownJoined = 0;
  private mateJoined = 0;
  private lockSeen = false;
  private unlockSeen = false;
  private refusal: Refusal | null = null;
  private mateIn = 0;
  private mateFailed = 0;
  private mateReady = false;
  private wantTeam = 0;
  private wantReady = false;

  private finishedAt = -1;
  private serverFinishAt = -1_000_000;
  private readonly events: TeamEvent[] = [];
  private readonly notes: string[] = [];

  constructor(role: 0 | 1, opts: Partial<TeamOpts> = {}) {
    this.role = role;
    this.o = { ...TEAM_DEFAULTS, ...opts };
  }

  configure(mode: TeamMode | undefined, duo: boolean, key: string): void {
    this.mode = mode;
    this.duo = duo;
    this.key = key;
    this.learned = null;
    this.reset();
  }

  private reset(): void {
    this.phase = this.needed ? (this.role === 0 ? "join" : "word") : "idle";
    this.team = 0;
    this.tries = 0;
    this.sent = false;
    this.sentAt = -1;
    this.retryAt = 0;
    this.lockTries = 0;
    this.lockSentAt = -1;
    this.locked = false;
    this.resends = 0;
    this.wordAt = -1;
    this.failedTeam = 0;
    this.noWordSaid = false;
    this.mateIn = 0;
    this.mateFailed = 0;
    this.mateReady = false;
    this.wantTeam = 0;
    this.wantReady = false;
    this.finishedAt = -1;
    this.refusal = null;
    this.ownJoined = 0;
    this.mateJoined = 0;
    this.lockSeen = false;
    this.unlockSeen = false;
    this.unlockPending = false;
    this.tileUnlocked = false;
    this.zeroed = false;
    this.unlockTries = 0;
    this.wordNew = false;
    this.pendingWords = [];
    this.lastWord = -1_000_000;
    this.leaveDone = false;
  }

  get needed(): boolean {
    if (this.learned === "off") return false;
    if (this.mode === 0 || this.mode === 3) return false;
    if (this.mode === 2 || this.learned === "forced" || this.o.solo) return true;
    return this.duo;
  }

  get solo(): boolean {
    return this.o.solo;
  }

  get state(): Phase {
    return this.phase;
  }

  get teamNumber(): number {
    return this.phase === "up" || this.phase === "lock" || this.phase === "unlock" || this.phase === "mate" || this.phase === "in" ? this.team : 0;
  }

  takeEvents(): TeamEvent[] {
    return this.events.splice(0, this.events.length);
  }

  takeNotes(): string[] {
    return this.notes.splice(0, this.notes.length);
  }

  private note(s: string): void {
    this.notes.push(s);
    if (this.notes.length > 50) this.notes.shift();
  }

  setTeams(teams: readonly number[] | null): void {
    this.teams = teams;
  }

  receive(m: DuoMsg): void {
    if (this.o.solo || (m.t !== "duoTeam" && m.t !== "duoTeamIn")) return;
    if (m.key !== this.key) return;

    if (!this.needed && this.learned !== "off" && this.mode !== 0 && this.mode !== 3) {
      this.learned = "forced";
      this.reset();
      this.events.push("forced");
      this.note("the other bot says the map wants a team: joining one");
    }
    if (m.t === "duoTeam" && this.role === 1) {
      this.wantTeam = m.team;
      this.wantReady = m.ready;
      this.wordNew = true;
    } else if (m.t === "duoTeamIn" && this.role === 0) {
      if (m.failed === true) this.mateFailed = m.team;
      else {
        this.mateIn = m.team;
        this.mateReady = m.ready;
      }
    }
  }

  hear(text: string, names: TeamNames): void {
    const mute = MUTED.exec(text);
    if (mute !== null) {
      this.muteSeconds = Math.max(this.muteSeconds, Number(mute[1] ?? mute[2]));
      return;
    }

    const by = /^'(.*)' has been muted for (\d+) seconds?/u.exec(text);
    if (by !== null && (names.own.includes(by[1]) || names.mate.includes(by[1]))) {
      this.muteSeconds = Math.max(this.muteSeconds, Number(by[2]));
      return;
    }
    const r = refusalOf(text);
    if (r === "disabled") {
      if (this.learned !== "off" && this.mode !== 0 && this.mode !== 3 && this.needed) {
        this.learned = "off";
        this.phase = "idle";
        this.events.push("disabled");
        this.note("the server says teams are disabled: no team is joined");
      }
      return;
    }
    if (r === "mandatory") {
      if (!this.needed && this.mode !== 0 && this.mode !== 3 && this.learned !== "off") {
        this.learned = "forced";
        this.reset();
        this.events.push("forced");
        this.note("the server wants a team to start (sv_team 2): joining one");

        if (this.role === 1) this.pendingWords.push({ t: "duoTeamIn", key: this.key, team: 0, ready: false });
      }
      return;
    }
    if (r !== null) {
      this.refusal = r;
      return;
    }
    const j = JOINED.exec(text);
    if (j !== null) {
      const n = Number(j[2]);
      if (names.own.includes(j[1])) {
        this.ownJoined = n;
        if (n === 0) this.ownLeft = true;
        if (n === 0 && (this.phase === "up" || this.phase === "in" || this.phase === "mate" || this.phase === "lock")) this.zeroed = true;
      }
      else if (names.mate.includes(j[1])) this.mateJoined = n;
      return;
    }
    if (LOCKED.test(text)) {
      this.lockSeen = true;
      this.tileUnlocked = false;
      return;
    }
    if (UNLOCKED.test(text)) this.unlockSeen = true;
    if (TILE_UNLOCKED.test(text)) this.tileUnlocked = true;
  }

  noteFinished(tick: number): void {
    this.finishedAt = tick;
  }

  noteServerFinish(tick: number): void {
    this.serverFinishAt = tick;
  }

  holdsKill(tick: number): boolean {

    if (this.o.solo || !this.needed || this.phase !== "up" || this.finishedAt < 0) return false;
    if (this.serverFinishAt >= this.finishedAt - 100) return false;
    return tick - this.finishedAt < (this.locked ? this.o.finishWait : this.o.finishWaitFree);
  }

  private numberFor(k: number): number {
    const base = this.ownIdSeen >= 0 ? this.ownIdSeen : 0;
    return 1 + ((base + k) % TEAM_MAX);
  }

  private teamOf(id: number): number | undefined {
    return this.teams !== null && id >= 0 && id < this.teams.length ? this.teams[id] : undefined;
  }

  private othersIn(n: number, i: TeamIn): boolean {
    const t = this.teams;
    if (t === null || n <= 0) return false;
    for (let id = 0; id < t.length; id++) if (t[id] === n && id !== i.ownId && id !== i.mateId) return true;
    return false;
  }

  private free(i: TeamIn, n: number): number {
    for (let k = 0; k < TEAM_MAX && this.othersIn(n, i); k++) n = 1 + (n % TEAM_MAX);
    return n;
  }

  private canLock(i: TeamIn): boolean {
    if (i.chatHeld === true || i.tick < this.mutedUntil) return false;
    if (i.tick > this.lockScoreAt) this.lockScore = Math.max(0, this.lockScore - (i.tick - this.lockScoreAt));
    this.lockScoreAt = i.tick;
    return this.lockScore + LOCK_COST <= LOCK_SCORE_LIMIT;
  }

  private sendLock(out: TeamStep, tick: number, arg: 0 | 1): void {
    this.lockScore += LOCK_COST;
    this.lockScoreAt = tick;
    this.say(out, tick, `/lock ${arg}`);
  }

  private ownIn(n: number, ownId: number): boolean {
    return this.ownJoined === n || this.teamOf(ownId) === n;
  }

  private mateInTeam(n: number, mateId: number): boolean {
    return this.mateIn === n || this.mateJoined === n || this.teamOf(mateId) === n;
  }

  private say(out: TeamStep, tick: number, line: string): void {
    out.commands.push(line);
    this.lastCmd = tick;
  }

  private giveUp(tick: number, out: TeamStep): void {
    this.phase = "gaveUp";
    this.giveUpUntil = tick + this.o.giveUpWait;
    this.events.push("gaveUp");
    this.note(`no team after ${this.tries} tries: standing for ${Math.round(this.o.giveUpWait / 50)} s`);
    out.hold = true;
  }

  step(i: TeamIn): TeamStep {
    const out: TeamStep = { hold: false, commands: [], send: [], kill: false };
    if (this.phase !== "leave" && !this.needed) return out;
    if (this.pendingWords.length > 0) out.send.push(...this.pendingWords.splice(0));
    try {
      if (this.muteSeconds > 0) this.muted(i);
      if (this.phase === "leave") this.leaveStep(i, out);
      else this.decide(i, out);
    } catch (e) {
      this.note(`team step failed: ${e instanceof Error ? e.message : String(e)}`);
      out.hold = false;
    }
    this.refusal = null;
    this.ownJoined = 0;
    this.mateJoined = 0;
    this.lockSeen = false;
    this.unlockSeen = false;
    this.wordNew = false;
    return out;
  }

  private decide(i: TeamIn, out: TeamStep): void {
    const { tick } = i;
    if (i.ownId >= 0) this.ownIdSeen = i.ownId;

    if (this.sentAt > tick) this.sentAt = tick;
    if (this.since > tick) this.since = tick;
    if (this.lockSentAt > tick) this.lockSentAt = tick;
    if (this.lastCmd > tick) this.lastCmd = tick;
    if (this.retryAt > tick + 5000) this.retryAt = tick;
    if (this.giveUpUntil > tick + this.o.giveUpWait) this.giveUpUntil = tick + this.o.giveUpWait;

    if (!i.alive || !i.pre) return;

    if (this.zeroed) {
      this.zeroed = false;
      if (this.phase === "up" || this.phase === "in" || this.phase === "mate" || this.phase === "lock") {
        this.note(`put in team 0 (an unlocked team's finish): joining team ${this.team} again`);
        this.rejoin(i.tick);
      }
    }
    this.checkLost(i);

    if (this.role === 1 && this.wantTeam > 0 && this.wantTeam !== this.failedTeam && this.wantTeam !== this.team && this.phase !== "gaveUp") {
      this.team = this.wantTeam;

      this.failedTeam = 0;
      this.tries = 0;
      this.sent = false;
      this.retryAt = 0;
      this.wordAt = tick;
      this.phase = "join";
      this.noWordSaid = false;
      this.locked = false;
    }
    switch (this.phase) {
      case "idle":
        return;
      case "gaveUp":
        out.hold = true;
        if (tick >= this.giveUpUntil) {
          this.reset();
          this.since = tick;
          out.hold = true;
        }
        return;
      case "word":
        return this.inWord(i, out);
      case "join":
        return this.inJoin(i, out);
      case "mate":
        return this.inMate(i, out);
      case "lock":
        return this.inLock(i, out);
      case "unlock":
        return this.inUnlock(i, out);
      case "leave":
        return;
      case "in":
        return this.inIn(i, out);
      case "up":
        return this.inUp(i, out);
    }
  }

  private muted(i: TeamIn): void {
    this.mutedUntil = Math.max(this.mutedUntil, i.tick + this.muteSeconds * 50 + 25);
    this.note(`muted for ${this.muteSeconds} s: no /lock till it is over`);
    this.muteSeconds = 0;
    if (this.phase === "lock" || this.phase === "unlock") {
      this.lockTries = Math.max(0, this.lockTries - 1);
      this.unlockTries = Math.max(0, this.unlockTries - 1);
      this.lockSentAt = -1;
    }
  }

  beginLeave(tick: number): boolean {
    const inTeam = this.team > 0 && (this.phase === "mate" || this.phase === "lock" || this.phase === "unlock" || this.phase === "in" || this.phase === "up" || (this.phase === "join" && this.sent));
    if (!inTeam) return false;
    this.phase = "leave";
    this.leaveAt = tick;
    this.leaveSends = 0;
    this.leaveCmdAt = -1_000_000;
    this.leaveDone = false;
    this.ownLeft = false;
    this.needUnlock = this.role === 0 && this.o.lock && (this.locked || this.lockTries > 0);
    this.unlockTries = 0;
    this.lockSentAt = -1;
    this.refusal = null;
    this.unlockSeen = false;
    return true;
  }

  get leaving(): boolean {
    return this.phase === "leave";
  }

  get left(): boolean {
    return this.leaveDone;
  }

  private leaveStep(i: TeamIn, out: TeamStep): void {
    const { tick } = i;
    const end = (done: boolean, why: string): void => {
      this.phase = "idle";
      this.leaveDone = done;
      this.note(done ? `left team ${this.team}${why}` : `could not leave team ${this.team}: ${why}`);
    };
    if (this.ownLeft || this.teamOf(i.ownId) === 0) return end(true, "");
    if (!i.alive) return;
    if (tick - this.leaveAt > LEAVE_MAX_TICKS || (this.leaveSends >= LEAVE_MAX_SENDS && tick - this.leaveCmdAt >= 100)) return end(false, "no answer");
    if (this.needUnlock) {
      if (this.unlockSeen || this.unlockTries >= LOCK_TRIES) this.needUnlock = false;
      else if ((this.lockSentAt < 0 || tick - this.lockSentAt >= this.o.lockWait) && tick - this.lastCmd >= COMMAND_GAP_TICKS && this.canLock(i)) {
        this.unlockTries++;
        this.lockSentAt = tick;
        this.sendLock(out, tick, 0);
      }
    }

    const ref = this.role === 0 ? (this.lockSentAt >= 0 ? this.lockSentAt : this.leaveAt) : this.leaveAt + LEAVE_MATE_WAIT - 50;
    if (this.needUnlock || tick - ref < 50) return;
    const r = this.refusal;
    if (r === "racing") {
      out.kill = true;
      this.leaveCmdAt = tick;
      return;
    }
    if (this.teams === null && this.leaveSends > 0 && r === null && tick - this.leaveCmdAt >= 150) return end(true, " (taken as done: nothing said otherwise)");
    if (tick - this.lastCmd >= COMMAND_GAP_TICKS && tick - this.leaveCmdAt >= 100) {
      this.leaveSends++;
      this.leaveCmdAt = tick;
      this.say(out, tick, "/team 0");
    }
  }

  noteRespawn(tick: number): void {
    if (!this.needed) return;
    this.finishedAt = -1;
    this.serverFinishAt = -1_000_000;

    if ((this.phase === "up" || this.phase === "in") && (!this.locked || this.tileUnlocked)) {
      this.note(this.tileUnlocked ? "respawned out of the team the unlock tile opened: joining again" : "respawned out of an unlocked team: joining again");
      this.rejoin(tick);
    }
  }

  private rejoin(tick: number): void {
    const keep = this.team;
    this.phase = "join";
    this.tileUnlocked = false;
    this.zeroed = false;
    this.team = keep;
    this.wantReady = false;
    this.tries = 0;
    this.sent = false;
    this.retryAt = 0;
    this.locked = false;
    this.lockTries = 0;
    this.lockSentAt = -1;
    this.mateReady = false;

    this.mateIn = 0;
    this.resends = 0;
    this.since = tick;
  }

  private checkLost(i: TeamIn): void {
    const own = this.teamOf(i.ownId);
    if (own === undefined || i.tick - this.changedAt < STATE_FRESH_TICKS) return;
    if (this.phase === "up" || this.phase === "in") {
      if (own !== this.team) {
        this.note(`not in team ${this.team} any more (in ${own}): joining again`);
        this.rejoin(i.tick);
        return;
      }
      const mate = this.teamOf(i.mateId);
      if (this.role === 0 && mate !== undefined && mate !== this.team) {

        this.note(`the other bot is not in team ${this.team}: waiting for it`);
        this.phase = "mate";
        this.since = i.tick;
        this.mateIn = 0;
        this.mateReady = false;
        this.resends = 0;
        this.lockTries = 0;
        if (this.locked) {
          this.locked = false;

          if (this.o.lock) {
            this.unlockPending = true;
            this.unlockTries = 0;
            this.lockSentAt = -1;
          }
        }
      }
    }
  }

  private inJoin(i: TeamIn, out: TeamStep): void {
    const { tick } = i;
    out.hold = true;
    if (this.role === 0 && i.mateId < 0 && !this.o.solo) return;
    if (this.team === 0) this.team = this.numberFor(0);

    if (!this.sent && this.othersIn(this.team, i)) {
      if (this.role === 0) this.team = this.free(i, this.team);
      else {
        this.note(`a stranger is in team ${this.team}`);
        this.failedTeam = this.team;
        out.send.push({ t: "duoTeamIn", key: this.key, team: this.team, ready: false, failed: true });
        this.team = 0;
        this.phase = "word";
        this.wordAt = tick;
        return;
      }
    }

    if (this.sent) {
      const r = this.refusal;
      if (r === "already" || this.ownIn(this.team, i.ownId)) return this.joined(i, out);
      if (r !== null) return this.refused(i, out, r);
      if (tick - this.sentAt >= this.o.joinWait) return this.refused(i, out, "other", "no answer");
      return;
    }
    if (tick < this.retryAt || tick - this.lastCmd < COMMAND_GAP_TICKS) return;
    if (this.tries >= this.o.maxTries) return this.giveUp(tick, out);
    this.tries++;
    this.sent = true;
    this.sentAt = tick;
    this.changedAt = tick;
    this.say(out, tick, `/team ${this.team}`);
  }

  private refused(i: TeamIn, out: TeamStep, r: Refusal, why = ""): void {
    const { tick } = i;
    this.sent = false;
    this.note(`/team ${this.team} refused (${r}${why === "" ? "" : `: ${why}`}), try ${this.tries} of ${this.o.maxTries}`);
    if (r === "fast") {
      this.retryAt = tick + this.o.changeDelay;
      return;
    }
    if (r === "vote") {
      this.retryAt = tick + this.o.voteWait;
      return;
    }
    if (r === "dead") {
      this.retryAt = tick + COMMAND_GAP_TICKS;
      this.tries = Math.max(0, this.tries - 1);
      return;
    }
    if (r === "racing") {
      out.kill = true;
      this.retryAt = tick + 100;
      return;
    }
    if (r === "started" && this.teamOf(i.mateId) === this.team) {

      this.retryAt = tick + 250;
      this.tries = Math.max(0, this.tries - 1);
      return;
    }

    if (this.tries >= this.o.maxTries) return this.giveUp(tick, out);
    if (this.role === 0) {
      this.team = this.free(i, 1 + (this.team % TEAM_MAX));
      this.retryAt = tick + COMMAND_GAP_TICKS;
    } else if (this.tries < 3) {

      this.retryAt = tick + 60;
    } else {
      this.failedTeam = this.team;
      out.send.push({ t: "duoTeamIn", key: this.key, team: this.team, ready: false, failed: true });
      this.team = 0;
      this.phase = "word";
      this.wordAt = tick;
    }
  }

  private joined(i: TeamIn, out: TeamStep): void {
    this.sent = false;
    this.changedAt = i.tick;
    this.joinedAt = i.tick;
    this.since = i.tick;
    this.resends = 0;
    this.note(`in team ${this.team}`);
    if (this.o.solo) {

      this.phase = this.o.lock ? "lock" : "up";
      if (this.phase === "up") this.nowUp(i, out);
      else out.hold = true;
      return;
    }
    if (this.role === 0) {
      this.phase = "mate";
      out.send.push({ t: "duoTeam", key: this.key, team: this.team, ready: false });
      this.lastWord = i.tick;
    } else {
      this.phase = "in";
      out.send.push({ t: "duoTeamIn", key: this.key, team: this.team, ready: false });
      this.lastWord = i.tick;
    }
    out.hold = true;
  }

  private inWord(i: TeamIn, out: TeamStep): void {
    const { tick } = i;
    if (this.wordAt < 0) this.wordAt = tick;
    out.hold = true;
    if (tick - this.wordAt < this.o.wordWait) return;

    const t = this.teams !== null && i.mateId >= 0 ? this.teams[i.mateId] : 0;
    if (t > 0 && t !== this.failedTeam) {
      this.team = t;
      this.tries = 0;
      this.sent = false;
      this.phase = "join";
      this.note(`no word from the first bot, joining its team ${t} off the teams state`);
      return;
    }
    out.hold = false;
    if (!this.noWordSaid) {
      this.noWordSaid = true;
      this.events.push("noWord");
      this.note("no team word from the first bot: playing on without a team");
    }
  }

  private inMate(i: TeamIn, out: TeamStep): void {
    const { tick } = i;
    out.hold = true;
    if (this.othersIn(this.team, i)) return this.strangerIn(i, out);

    if (this.unlockPending) {
      if (this.unlockSeen || this.unlockTries >= LOCK_TRIES) this.unlockPending = false;
      else if ((this.lockSentAt < 0 || tick - this.lockSentAt >= this.o.lockWait) && tick - this.lastCmd >= COMMAND_GAP_TICKS && this.canLock(i)) {
        this.unlockTries++;
        this.lockSentAt = tick;
        this.sendLock(out, tick, 0);
      }
    }
    if (this.mateFailed === this.team && this.team > 0) return this.nextNumber(i, out, "the other bot could not join it");
    if (this.mateInTeam(this.team, i.mateId)) {
      this.changedAt = tick;
      this.since = tick;
      this.phase = this.o.lock ? "lock" : "up";
      if (this.phase === "up") this.nowUp(i, out);
      return;
    }

    if (tick - this.since >= this.o.mateWait) {
      if (this.since === this.joinedAt) {
        this.note(`the other bot has not joined team ${this.team} yet: holding it`);
        this.events.push("mateWait");
      }
      this.since = tick;
      this.resends = 0;
    }
    this.resendWord(i, out, false);
  }

  private nextNumber(i: TeamIn, out: TeamStep, why: string): void {
    this.note(`team ${this.team} dropped (${why})`);
    if (this.tries >= this.o.maxTries) return this.giveUp(i.tick, out);
    this.team = this.free(i, 1 + (this.team % TEAM_MAX));
    this.mateFailed = 0;
    this.mateIn = 0;
    this.sent = false;
    this.phase = "join";
    this.retryAt = this.joinedAt + this.o.changeDelay;
    out.hold = true;
  }

  private resendWord(i: TeamIn, out: TeamStep, ready: boolean): void {
    if (this.o.solo || i.tick - this.lastWord < this.o.resendEvery || this.resends >= this.o.resendMax) return;
    this.lastWord = i.tick;
    this.resends++;
    if (this.role === 0) out.send.push({ t: "duoTeam", key: this.key, team: this.team, ready });
    else out.send.push({ t: "duoTeamIn", key: this.key, team: this.team, ready });
  }

  private strangerIn(i: TeamIn, out: TeamStep): void {
    this.note(`a stranger is in team ${this.team}`);
    if (this.locked || this.lockTries > 0) {
      this.phase = "unlock";
      this.unlockTries = 0;
      this.lockSentAt = -1;
      return this.inUnlock(i, out);
    }
    this.nextNumber(i, out, "a stranger is in it");
  }

  private inUnlock(i: TeamIn, out: TeamStep): void {
    const { tick } = i;
    out.hold = true;
    if (this.unlockSeen || this.unlockTries >= LOCK_TRIES) {
      this.locked = false;
      this.lockTries = 0;
      return this.nextNumber(i, out, "a stranger is in it");
    }
    if ((this.lockSentAt < 0 || tick - this.lockSentAt >= this.o.lockWait) && tick - this.lastCmd >= COMMAND_GAP_TICKS && this.canLock(i)) {
      this.unlockTries++;
      this.lockSentAt = tick;
      this.sendLock(out, tick, 0);
    }
  }

  private inLock(i: TeamIn, out: TeamStep): void {
    const { tick } = i;
    out.hold = true;
    if (this.othersIn(this.team, i)) return this.strangerIn(i, out);
    if (this.lockSeen) {
      this.locked = true;
      this.tileUnlocked = false;
      this.note(`team ${this.team} locked`);
      return this.nowUp(i, out);
    }
    if (this.lockSentAt < 0 || tick - this.lockSentAt >= this.o.lockWait) {
      if (this.lockTries >= LOCK_TRIES) {
        this.locked = true;
        this.tileUnlocked = false;
        this.note(`no answer to /lock after ${this.lockTries} tries: taken as locked`);
        return this.nowUp(i, out);
      }
      if (tick - this.lastCmd < COMMAND_GAP_TICKS || !this.canLock(i)) return;
      this.lockTries++;
      this.lockSentAt = tick;
      this.sendLock(out, tick, 1);
    }
  }

  private nowUp(i: TeamIn, out: TeamStep): void {
    this.phase = "up";
    this.resends = 0;
    this.lastWord = -1_000_000;
    this.events.push(this.locked ? "locked" : "joined");
    out.hold = false;
    this.resendWord(i, out, true);
  }

  private inIn(i: TeamIn, out: TeamStep): void {
    out.hold = true;

    if (this.othersIn(this.team, i)) {
      if (i.tick - this.lastWord >= this.o.resendEvery) {
        this.lastWord = i.tick;
        this.note(`a stranger is in team ${this.team}`);
        out.send.push({ t: "duoTeamIn", key: this.key, team: this.team, ready: false, failed: true });
      }
      this.failedTeam = this.team;
      return;
    }
    if (this.wantTeam === this.team && this.wantReady) {
      this.changedAt = i.tick;
      this.phase = "up";
      this.locked = this.o.lock;
      this.resends = 0;
      this.lastWord = -1_000_000;
      this.events.push(this.locked ? "locked" : "joined");
      out.hold = false;
      this.resendWord(i, out, true);
      return;
    }
    this.resendWord(i, out, false);
  }

  private inUp(i: TeamIn, out: TeamStep): void {
    const { tick } = i;

    if (this.role === 0) {
      if (this.othersIn(this.team, i)) return this.strangerIn(i, out);
      if (!this.mateReady || this.mateIn !== this.team) this.resendWord(i, out, true);

      if ((this.unlockSeen || this.tileUnlocked) && this.o.lock && this.locked) {

        if (this.tileUnlocked && this.finishedAt >= 0) {
          this.note("the unlock tile opened the team and the run finished: the server puts an unlocked team's finishers in team 0, joining again");
          this.rejoin(tick);
          out.hold = true;
          return;
        }
        this.locked = false;
        this.phase = "lock";
        this.lockTries = 0;
        this.lockSentAt = -1;
        out.hold = true;
      }
    } else {

      if (this.othersIn(this.team, i)) {
        out.hold = true;
        return;
      }
      if (this.wordNew && this.wantReady && this.wantTeam === this.team) {

        this.lastWord = tick;
        out.send.push({ t: "duoTeamIn", key: this.key, team: this.team, ready: true });
      }
    }
  }
}
