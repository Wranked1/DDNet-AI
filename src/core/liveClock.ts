import type { Collision } from "./collision.ts";
import { ENTITY_PLASMAE, ENTITY_PLASMAU, LIGHT_EVAL_TICKS, Light, MAX_CLOCK_BASE, PLASMA_ACCEL, PLASMA_LIFE, PLASMA_MAX_RATE, calcPos32, clockDependent, clockworkFullFor, clockworkOf, unportedOf } from "./clockwork.ts";
import type { CrazyBullet, Dragger, Gun } from "./clockwork.ts";
import { velocityRamp32 } from "./characterCore.ts";
import { ENTITY_OFFSET, SERVER_TICK_SPEED } from "./tuning.ts";
import { WEAPON_SHOTGUN } from "./types.ts";
import { normalize32 } from "./vmath.ts";

const F32 = Math.fround;

export const MAX_CLOCK_PERIOD = 50 * 3600;

export const WARM_STEPS = 20_000;

export const WARM_MS = 3;

export const LIVE_CLOCK_QUIET_TICKS = 16;

export const LIVE_CLOCK_MAX_WAIT = 1500;

export const LIVE_CLOCK_EVERY_MAX_ROLL = 15_000;

const quietVerdicts = new WeakMap<Collision, Map<string, string | null>>();
export function quietVerdict(col: Collision, base: number, state: Float64Array, roll: () => string | null, every?: number): string | null {
  let m = quietVerdicts.get(col);
  if (m === undefined) {
    m = new Map();
    quietVerdicts.set(col, m);
  }
  const key = `${base}|${every ?? ""}|${clockworkFullFor(col, true) ? 1 : 0}|${Array.from(state).join(",")}`;
  const kept = m.get(key);
  if (kept !== undefined) return kept;
  const v = roll();
  m.set(key, v);
  return v;
}

export function quietWindows(col: Collision, base: number, every?: number): { base: number; ticks: number }[] {
  const p = clockPeriodOf(col);
  if (p.kind === "periodic" && p.period > LIGHT_EVAL_TICKS) {
    if (every !== undefined && p.period > LIVE_CLOCK_MAX_WAIT) return [{ base, ticks: p.period + LIVE_CLOCK_QUIET_TICKS }];
    const w = Math.min(p.period, LIVE_CLOCK_MAX_WAIT);
    const b = base + p.period - w <= MAX_CLOCK_BASE ? base + p.period - w : Math.max(0, base - w);
    return [{ base: b, ticks: w + LIVE_CLOCK_QUIET_TICKS }];
  }
  if (p.kind === "exact") {
    const b0 = Math.max(0, base - LIVE_CLOCK_MAX_WAIT);
    return [{ base: b0, ticks: base - b0 + LIVE_CLOCK_QUIET_TICKS }];
  }
  const out: { base: number; ticks: number }[] = [];
  for (let shift = 0; shift < LIGHT_EVAL_TICKS; shift++) if (base + shift <= MAX_CLOCK_BASE) out.push({ base: base + shift, ticks: LIVE_CLOCK_QUIET_TICKS });
  return out;
}

export const GAMESTATEFLAG_PAUSED = 1 << 2;

export const LASERTYPE_FREEZE = 3;
export const LASERTYPE_DRAGGER = 4;
export const LASERTYPE_GUN = 5;
export const LASERTYPE_PLASMA = 6;

const PLASMA_CLOCKS = PLASMA_MAX_RATE + 1;

const LASER_SLACK_PX = 1;

export type ClockPeriod =

  | { kind: "none" }
  | { kind: "steady" }

  | { kind: "periodic"; period: number; from: number; what: string }

  | { kind: "exact"; why: string; never?: true };

const periods = new WeakMap<Collision, ClockPeriod>();

function gcd(a: number, b: number): number {
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}

export function clockPeriodOf(col: Collision): ClockPeriod {
  const kept = periods.get(col);
  if (kept !== undefined) return kept;
  const p = computePeriod(col);
  periods.set(col, p);
  return p;
}

export function clockPeriodKnown(col: Collision): boolean {
  return periods.has(col);
}

export function setClockPeriodForTest(col: Collision, p: ClockPeriod): void {
  periods.set(col, p);
}

function computePeriod(col: Collision): ClockPeriod {
  const clock = clockworkOf(col);
  if (clock === null) return { kind: "none" };
  if (unportedOf(col).size > 0) return { kind: "exact", why: `not simulated: ${[...unportedOf(col).keys()].join(", ")}` };
  if (clock.steady) return { kind: "steady" };
  let period = LIGHT_EVAL_TICKS;

  let from = 0;
  const what = new Set<string>();
  const lcm = (p: number): boolean => {
    period = (period / gcd(period, p)) * p;
    return period <= MAX_CLOCK_PERIOD;
  };
  for (const l of clock.lights) {
    if (l.steady) {

      from = Math.max(from, LIGHT_EVAL_TICKS);
      continue;
    }
    const g = l.growthPeriod();
    if (g === null) return { kind: "exact", why: l.onMover ? "a laser on a mover" : "a turning laser" };
    what.add("growing lasers");
    from = Math.max(from, g.from * LIGHT_EVAL_TICKS);
    if (!lcm(g.period * LIGHT_EVAL_TICKS)) return { kind: "exact", why: `a period past ${MAX_CLOCK_PERIOD} ticks` };
  }
  for (const d of clock.draggers) {
    if (!d.steady) return { kind: "exact", why: "a dragger on a mover" };
    what.add("draggers");
  }

  for (const s of clock.pickupSliders.values()) if (!s.steady) return { kind: "exact", why: "a pickup on a mover" };

  for (const g of clock.guns) {
    if (!g.steady) return { kind: "exact", why: "a turret on a mover" };
    what.add("plasma turrets");
    from = Math.max(from, clock.plasmaRate);
  }
  for (const b of clock.bullets) {
    const g = b.loopPeriod(col);
    if (g === null) return b.random ? { kind: "exact", why: "a crazy shotgun's bullet through a weapon teleporter whose exit the server picks at random", never: true } : { kind: "exact", why: "a crazy shotgun's bullet with no loop" };
    what.add("bullets");
    from = Math.max(from, g.from);
    if (!lcm(g.period)) return { kind: "exact", why: `a period past ${MAX_CLOCK_PERIOD} ticks` };
  }
  return { kind: "periodic", period, from, what: [...what].join(", ") };
}

export function loopsFound(col: Collision, steps = WARM_STEPS, ms = WARM_MS): boolean {
  const clock = clockworkOf(col);
  return clock === null || clock.followLoops(col, steps, ms);
}

export function periodLine(col: Collision): string {
  const p = clockPeriodOf(col);
  if (p.kind === "periodic") return `alike every ${p.period} ticks from tick ${p.from}: ${p.what}`;
  if (p.kind === "exact") return p.never === true ? `never alike, not even its origin's own tick: ${p.why}` : `exact, only its origin's own tick: ${p.why}`;
  return p.kind;
}

export function clockAlike(col: Collision, a: number, b: number, every?: number): boolean {
  const p = clockPeriodOf(col);
  if (p.kind === "exact" && p.never === true) return false;
  if (a === b) return true;
  if (p.kind === "none") return true;
  if (p.kind === "steady") return a >= LIGHT_EVAL_TICKS && b >= LIGHT_EVAL_TICKS;
  if (p.kind === "exact") return false;
  const period = every ?? p.period;
  return a >= p.from && b >= p.from && (((a - b) % period) + period) % period === 0;
}

export function clockEveryOk(col: Collision, every: number | undefined, origin: number): every is number {
  if (every === undefined || !Number.isInteger(every) || every < 1) return false;
  const p = clockPeriodOf(col);
  return p.kind === "periodic" && every < p.period && p.period % every === 0 && origin >= p.from;
}

export function nextAlike(col: Collision, origin: number, earliest: number, parity?: number, every?: number): number | null {
  const ok = (t: number): boolean => parity === undefined || ((t % 2) + 2) % 2 === parity;
  const p = clockPeriodOf(col);
  if (p.kind === "none" || p.kind === "steady") {
    let t = Math.max(earliest, p.kind === "steady" ? LIGHT_EVAL_TICKS : earliest);
    if (!ok(t)) t++;
    return t;
  }
  if (p.kind === "exact" && p.never === true) return null;
  if (p.kind === "exact" || origin < p.from) return origin >= earliest && ok(origin) ? origin : null;
  const period = every ?? p.period;
  const lo = Math.max(earliest, p.from);
  let t = origin + Math.ceil((lo - origin) / period) * period;
  if (ok(t)) return t;
  t += period;
  return ok(t) ? t : null;
}

export function noAlikeWhy(col: Collision): string {
  const p = clockPeriodOf(col);
  if (p.kind !== "exact") return "it is before the clockwork's period begins";
  return p.never === true ? `no tick is alike: ${p.why}` : "it plays only on that very tick";
}

export function liveSolveBase(col: Collision): number {
  const p = clockPeriodOf(col);
  return p.kind === "periodic" ? (p.from > 0 ? p.from : p.period) : 0;
}

export function periodicSolveBase(col: Collision): number | null {
  const clock = clockworkOf(col);
  if (clock === null || !clockDependent(col)) return null;
  if (clockPeriodOf(col).kind !== "periodic") return null;
  const base = liveSolveBase(col);
  return base > clock.base ? base : null;
}

export function periodicBaseNote(col: Collision, base: number): string {
  const p = clockPeriodOf(col);
  return p.kind === "periodic" && p.from === 0
    ? `base ${base}: the clockwork repeats from tick 0, and a search on the clock takes one whole period as its base (base 0 is the search's with the clockwork out, whose key and file a clock route does not share)`
    : `base ${base}: the clockwork repeats from tick ${base} on, and a route of an earlier base is played on no server`;
}

export function runBase(col: Collision, routeBase: number, firstTick: number, t0: number, every?: number): number {
  const b = t0 - firstTick;

  return b >= 0 && b <= MAX_CLOCK_BASE && clockAlike(col, b, routeBase, every) ? b : routeBase;
}

export type ClockWrong =
  | { kind: "unported"; what: string }
  | { kind: "round"; tick: number }
  | { kind: "pause"; tick: number }
  | { kind: "laser"; tick: number; x: number; y: number }
  | { kind: "dragger"; tick: number; x: number; y: number }
  | { kind: "protocol"; version: number }
  | { kind: "turret"; tick: number; x: number; y: number }
  | { kind: "plasma"; tick: number; x: number; y: number }
  | { kind: "bullet"; tick: number; x: number; y: number }
  | { kind: "pickup"; tick: number; x: number; y: number };

export type LiveLaser = { toX: number; toY: number; fromX: number; fromY: number; type: number; owner: number; startTick?: number; subtype?: number; number?: number; id?: number };

export type LiveProjectile = { id: number; x0: number; y0: number; dirX: number; dirY: number; startTick: number; owner: number; weapon: number };
export type LivePickup = { x: number; y: number };
export type LiveTee = { id: number; x: number; y: number; solo: boolean; vx?: number; vy?: number };
export type LiveSeen = { projectiles?: readonly LiveProjectile[]; pickups?: readonly LivePickup[]; tees?: readonly LiveTee[] };

type LiveShot = { gun: number; cid: number; made: number; dirs: { x: number; y: number }[]; exact: boolean; place: TargetPlace | null };

type TargetPlace = { x: number; y: number; fine: { x: number; y: number; px: number; py: number; mx: number; my: number } | null };

const TEE_HISTORY_TICKS = 96;
type TeeSeen = { x: number; y: number; solo: boolean; vx?: number; vy?: number };

const PLASMA_SLACK_PX = 2;

const PLASMA_PLACE_PX = 2;
const PLASMA_PLACE_FAR_PX = 6;
const PLASMA_PIXEL_AGE = 8;

const LANDS_SLACK = 1 / 256;

export function plasmaFlownTo(gx: number, gy: number, dx: number, dy: number, age: number): { x: number; y: number } {
  let x = F32(gx);
  let y = F32(gy);
  let vx = F32(dx);
  let vy = F32(dy);
  for (let k = 0; k < age; k++) {
    x = F32(x + vx);
    y = F32(y + vy);
    vx = F32(vx * PLASMA_ACCEL);
    vy = F32(vy * PLASMA_ACCEL);
  }
  return { x, y };
}

function plasmaMiss(gx: number, gy: number, age: number, x: number, y: number): number {
  if (age === 0) return Math.trunc(gx) === x && Math.trunc(gy) === y ? 0 : Infinity;
  const len = plasmaFlownTo(0, 0, 1, 0, age).x;
  return Math.abs(Math.hypot(x - gx, y - gy) - len);
}

function draggerSubtype(d: Dragger): number {
  return (d.ignoreWalls ? 1 : 0) | (Math.min(2, Math.max(0, Math.round(d.strength - 1))) << 1);
}

function gunSubtype(g: Gun): number {
  return (g.explosive ? 1 : 0) | (g.freeze ? 2 : 0);
}

function turretTilesOf(col: Collision): Set<number> {
  const snap = col.snapshot();
  const is = (v: number): boolean => v - ENTITY_OFFSET >= ENTITY_PLASMAE && v - ENTITY_OFFSET <= ENTITY_PLASMAU;
  const out = new Set<number>();
  for (let i = 0; i < snap.tiles.length; i++) if (is(snap.tiles[i]) || (snap.front !== undefined && is(snap.front.index[i])) || (snap.switchLayer !== undefined && is(snap.switchLayer.type[i]))) out.add(i);
  return out;
}

function cellOf(x: number, y: number): number {
  return Math.floor(y / 64) * 65536 + Math.floor(x / 64);
}

function bulletNear(bullets: readonly CrazyBullet[], cells: Map<number, number[]>, rows: readonly number[], p: LiveProjectile, ct: number, ax: number, ay: number, serverTick: number): boolean {
  const cx = Math.floor(ax / 64);
  const cy = Math.floor(ay / 64);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const c = cells.get((cy + dy) * 65536 + (cx + dx));
      if (c === undefined) continue;
      for (const i of c) {
        const b = bullets[i];
        const r = rows[i];
        if (b.collideAt(r)) {

          if (p.startTick === serverTick && Math.abs(p.x0 - b.colXAt(r)) <= 12 && Math.abs(p.y0 - b.colYAt(r)) <= 12) return true;
          continue;
        }
        const q = calcPos32(p.x0, p.y0, p.dirX, p.dirY, b.curvature, b.speed, ct);
        if (Math.abs(q.x - b.curXAt(r)) <= 1 && Math.abs(q.y - b.curYAt(r)) <= 1) return true;
      }
    }
  }
  return false;
}

export class LiveClock {
  readonly col: Collision;

  get period(): ClockPeriod {
    return clockPeriodOf(this.col);
  }

  wrong: string | null = null;
  wrongWhy: ClockWrong | null = null;

  get ready(): boolean {
    return this.warm && this.wrong === null && !this.warmup;
  }

  checked = 0;

  tick = -1;
  private warm = false;

  private warmup = false;

  private beams = new Map<string, number>();
  private readonly draggerCount: number;

  readonly roundMatters: boolean;

  turretsChecked = 0;
  plasmaChecked = 0;
  bulletsChecked = 0;
  pickupsChecked = 0;

  private shots = new Map<number, LiveShot>();
  private teeAt = new Map<number, Map<number, TeeSeen>>();
  private teamFire = new Map<number, Float64Array>();
  private soloFire = new Map<number, Float64Array>();

  private turretTiles: Set<number> | null = null;

  private tunes: { curvature: number; speed: number }[] | null = null;

  constructor(col: Collision) {
    this.col = col;
    const clock = clockworkOf(col);
    this.draggerCount = clock?.draggers.length ?? 0;
    this.roundMatters =
      clock !== null &&
      (clock.bullets.length > 0 || clock.lights.some((l) => !l.steady) || clock.draggers.some((d) => !d.steady) || clock.guns.some((g) => !g.steady) || [...clock.pickupSliders.values()].some((s) => !s.steady));
    if (unportedOf(col).size > 0) this.setWrong({ kind: "unported", what: [...unportedOf(col).keys()].join(", ") }, `not simulated: ${[...unportedOf(col).keys()].join(", ")}`);
  }

  refuse(why: ClockWrong, line: string): void {
    this.setWrong(why, line);
  }

  private setWrong(why: ClockWrong, line: string): void {
    if (this.wrong !== null) return;
    this.wrong = line;
    this.wrongWhy = why;
  }

  observe(serverTick: number, roundStart: number | undefined, lasers: readonly LiveLaser[], steps = WARM_STEPS, ms = WARM_MS, gameState?: { flags?: number; warmup?: number }, also?: LiveSeen): void {
    const clock = clockworkOf(this.col);
    if (clock === null) {
      this.warm = true;
      return;
    }

    if (serverTick < this.tick) {
      this.beams.clear();
      this.shots.clear();
      this.teeAt.clear();
      this.teamFire.clear();
      this.soloFire.clear();
    }
    this.tick = serverTick;
    if (also?.tees !== undefined) this.noteTees(serverTick, also.tees);
    if (this.roundMatters && roundStart !== undefined && roundStart > 0) this.setWrong({ kind: "round", tick: roundStart }, `the server began a new round at tick ${roundStart} (its lasers and bullets were made again then)`);
    if (this.roundMatters && gameState?.flags !== undefined && (gameState.flags & GAMESTATEFLAG_PAUSED) !== 0) this.setWrong({ kind: "pause", tick: serverTick }, `the server paused the game at tick ${serverTick} (its lasers and bullets stand still while the server's tick goes on)`);
    this.warmup = this.roundMatters && (gameState?.warmup ?? 0) > 0;
    if (!this.warm) this.warm = clock.prefetch(this.col, serverTick, steps, ms);

    const e = Light.evalAt(serverTick);
    const seen = new Set<string>();
    for (const l of lasers) {
      if (l.type !== LASERTYPE_DRAGGER) continue;
      const j = this.draggerAt(l.fromX, l.fromY, e, l.subtype, l.number);
      const atRest = l.fromX === l.toX && l.fromY === l.toY && l.owner < 0;
      if (j === -2) {
        if (this.warm) this.setWrong({ kind: "dragger", tick: serverTick, x: l.fromX, y: l.fromY }, `two draggers of the map's clockwork at (${l.fromX}, ${l.fromY}) that the snapshot's beam does not tell apart (tick ${serverTick})`);
        continue;
      }
      if (j < 0) {
        if (this.warm) this.setWrong({ kind: "dragger", tick: serverTick, x: l.fromX, y: l.fromY }, `a dragger at (${l.fromX}, ${l.fromY}) that the map's clockwork does not have there (tick ${serverTick})`);
        continue;
      }
      if (atRest) {
        this.checked++;
        continue;
      }
      if (l.owner < 0) continue;
      const k = `${j},${l.owner}`;
      seen.add(k);
      if (!this.beams.has(k)) this.beams.set(k, LIGHT_EVAL_TICKS * Math.floor(serverTick / LIGHT_EVAL_TICKS));
    }
    for (const k of [...this.beams.keys()]) if (!seen.has(k)) this.beams.delete(k);
    if (!this.warm || this.wrong !== null) return;

    for (const l of lasers) {
      if (l.type !== LASERTYPE_FREEZE) continue;
      const why = this.lightMismatch(l, serverTick);
      if (why !== null) {
        this.setWrong({ kind: "laser", tick: serverTick, x: l.toX, y: l.toY }, why);
        return;
      }
      this.checked++;
    }

    this.checkTurrets(lasers, serverTick);
    if (this.wrong === null) this.trackPlasma(lasers, serverTick);
    if (this.wrong === null && also?.projectiles !== undefined) this.checkBullets(also.projectiles, serverTick);
    if (this.wrong === null && also?.pickups !== undefined) this.checkPickups(also.pickups, serverTick);
  }

  plasmaFor(cid: number, serverTick: number, sameTeam: (other: number) => boolean = (other) => other === cid): { clocks: number[]; shots: { gun: number; age: number; dirX: number; dirY: number }[] } | undefined {
    const clock = clockworkOf(this.col);
    if (clock === null || clock.guns.length === 0) return undefined;
    const G = clock.guns.length;
    const rate = clock.plasmaRate;
    const clocks = new Array<number>(G).fill(0);
    const solo = this.soloFire.get(cid);
    for (let g = 0; g < G; g++) {
      let team = -Infinity;
      for (const [c, a] of this.teamFire) if (c === cid || sameTeam(c)) team = Math.max(team, a[g]);
      const tl = Math.max(0, team + rate - serverTick);
      const sl = solo === undefined ? 0 : Math.max(0, solo[g] + rate - serverTick);
      clocks[g] = (Number.isFinite(tl) ? tl : 0) + PLASMA_CLOCKS * sl;
    }
    const shots: { gun: number; age: number; dirX: number; dirY: number }[] = [];
    for (const s of this.shots.values()) if (s.cid === cid && s.dirs.length > 0) shots.push({ gun: s.gun, age: serverTick - s.made, dirX: s.dirs[0].x, dirY: s.dirs[0].y });
    return { clocks, shots };
  }

  foreignShots(ids: readonly number[], apart: (owner: number) => boolean = () => false): number[] {
    const out = new Set<number>();
    for (const s of this.shots.values()) if (!ids.includes(s.cid) && !apart(s.cid)) out.add(s.gun);
    return [...out].sort((a, b) => a - b);
  }

  private noteTees(serverTick: number, tees: readonly LiveTee[]): void {
    for (const t of tees) {
      let h = this.teeAt.get(t.id);
      if (h === undefined) {
        h = new Map();
        this.teeAt.set(t.id, h);
      }
      h.set(serverTick, t.vx === undefined || t.vy === undefined ? { x: t.x, y: t.y, solo: t.solo } : { x: t.x, y: t.y, solo: t.solo, vx: t.vx, vy: t.vy });
      for (const k of h.keys()) if (k < serverTick - TEE_HISTORY_TICKS) h.delete(k);
    }
  }

  private checkTurrets(lasers: readonly LiveLaser[], serverTick: number): void {
    const clock = clockworkOf(this.col);
    if (clock === null) return;
    const e = Light.evalAt(serverTick);
    for (const l of lasers) {
      if (l.type !== LASERTYPE_GUN) continue;
      if (!this.turretAt(clock.guns, l, e)) {
        this.setWrong({ kind: "turret", tick: serverTick, x: l.fromX, y: l.fromY }, `a plasma turret at (${l.fromX}, ${l.fromY}) that the map's clockwork does not have there (tick ${serverTick})`);
        return;
      }
      this.turretsChecked++;
    }
  }

  private turretAt(guns: readonly Gun[], l: LiveLaser, e: number): boolean {
    for (const g of guns) {
      if (l.subtype !== undefined && gunSubtype(g) !== l.subtype) continue;
      if (Math.trunc(g.x(this.col, e)) === l.fromX && Math.trunc(g.y(this.col, e)) === l.fromY) return true;
    }
    if ((l.fromX - 16) % 32 !== 0 || (l.fromY - 16) % 32 !== 0) return false;
    this.turretTiles ??= turretTilesOf(this.col);
    return this.turretTiles.has(((l.fromY - 16) / 32) * this.col.width + (l.fromX - 16) / 32);
  }

  private trackPlasma(lasers: readonly LiveLaser[], serverTick: number): void {
    const clock = clockworkOf(this.col);
    if (clock === null) return;
    const seen = new Set<number>();
    for (const l of lasers) {
      if (l.type !== LASERTYPE_PLASMA) continue;
      const id = l.id ?? -1;
      const made = l.startTick ?? -1;
      seen.add(id);
      const age = serverTick - made;
      const bad = (): void => this.setWrong({ kind: "plasma", tick: serverTick, x: l.toX, y: l.toY }, `a plasma bullet at (${l.toX}, ${l.toY}) fired on tick ${made} at client ${l.owner} that no turret of the map's clockwork puts there (tick ${serverTick})`);
      if (clock.guns.length === 0 || made < 0 || age < 0 || age > PLASMA_LIFE) {
        bad();
        return;
      }
      let s = this.shots.get(id);
      if (s !== undefined && (s.made !== made || s.cid !== l.owner)) s = undefined;
      if (s === undefined) {
        const found = this.findShot(clock.guns, l, made, age);
        if (found === null) {
          bad();
          return;
        }
        this.shots.set(id, found);
        this.noteFire(clock.guns.length, found);
      } else if (!this.shotStill(clock.guns[s.gun], s, l, age)) {
        bad();
        return;
      }
      this.plasmaChecked++;
    }
    for (const id of [...this.shots.keys()]) if (!seen.has(id)) this.shots.delete(id);
  }

  private findShot(guns: readonly Gun[], l: LiveLaser, made: number, age: number): LiveShot | null {
    const hist = this.teeAt.get(l.owner);
    const aim = hist?.get(made - 1);
    const e = Light.evalAt(made);
    if (aim !== undefined) {
      for (const g of guns) {
        if (l.subtype !== undefined && gunSubtype(g) !== l.subtype) continue;
        const gx = g.x(this.col, e);
        const gy = g.y(this.col, e);
        const d = normalize32(F32(F32(aim.x) - gx), F32(F32(aim.y) - gy));
        const p = plasmaFlownTo(gx, gy, d.x, d.y, age);
        if (Math.trunc(p.x) === l.toX && Math.trunc(p.y) === l.toY) return { gun: g.index, cid: l.owner, made, dirs: [d], exact: true, place: { x: aim.x, y: aim.y, fine: null } };
      }

      return null;
    }
    const place = this.likelyPlace(hist, made);
    let best: LiveShot | null = null;
    let bestMiss = Infinity;
    for (const g of guns) {
      if (l.subtype !== undefined && gunSubtype(g) !== l.subtype) continue;
      const gx = g.x(this.col, e);
      const gy = g.y(this.col, e);

      const miss = plasmaMiss(gx, gy, age, l.toX, l.toY);
      if (miss > PLASMA_SLACK_PX) continue;
      const dirs = place === null ? [] : this.dirsAbout(gx, gy, place, age, l.toX, l.toY);
      if (dirs.length > 0) return { gun: g.index, cid: l.owner, made, dirs, exact: false, place };
      if (miss < bestMiss) {
        bestMiss = miss;
        best = { gun: g.index, cid: l.owner, made, dirs: [], exact: false, place };
      }
    }
    if (best === null) return null;
    best.dirs = this.guessDirs(clockworkOf(this.col)?.guns[best.gun], best, l, age);
    return best;
  }

  private likelyPlace(hist: Map<number, TeeSeen> | undefined, made: number): TargetPlace | null {
    if (hist === undefined) return null;
    const a = hist.get(made - 2);
    const b = hist.get(made);
    let fine: TargetPlace["fine"] = null;
    if (b !== undefined && b.vx !== undefined && b.vy !== undefined) {

      const tu = this.col.tuningOfZone(this.col.tuneZoneAt({ x: b.x, y: b.y }));
      const ramp = velocityRamp32(F32(F32(Math.sqrt(F32(F32(b.vx * b.vx) + F32(b.vy * b.vy)))) * 50), tu.velrampStart, tu.velrampRange, tu.velrampCurvature);
      const mx = F32(b.vx * ramp);
      fine = { x: b.x - mx, y: b.y - b.vy, px: b.x, py: b.y, mx, my: b.vy };
    }
    if (a !== undefined && b !== undefined) return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, fine };
    const one = a ?? b;
    if (one !== undefined) return { x: one.x, y: one.y, fine };
    let near: TargetPlace | null = null;
    let nearD = Infinity;
    for (const [k, p] of hist) {
      const d = Math.abs(k - (made - 1));
      if (d < nearD) {
        nearD = d;
        near = { x: p.x, y: p.y, fine: null };
      }
    }
    return near;
  }

  private dirsAbout(gx: number, gy: number, place: TargetPlace, age: number, x: number, y: number): { x: number; y: number }[] {
    const fine = place.fine;
    for (const [r, rf] of [
      [PLASMA_PLACE_PX, 1],
      [PLASMA_PLACE_FAR_PX, PLASMA_PLACE_FAR_PX],
    ]) {
      const px = new Map<string, { x: number; y: number; df: number; d: number }>();
      const about = (cx0: number, cy0: number, rr: number): void => {
        for (let cy = Math.ceil(cy0 - rr); cy <= Math.floor(cy0 + rr); cy++) {
          for (let cx = Math.ceil(cx0 - rr); cx <= Math.floor(cx0 + rr); cx++) {
            const k = `${cx},${cy}`;
            if (px.has(k)) continue;

            const lands = fine !== null && Math.abs(cx + fine.mx - fine.px) <= 0.5 + LANDS_SLACK && Math.abs(cy + fine.my - fine.py) <= 0.5 + LANDS_SLACK;
            px.set(k, { x: cx, y: cy, df: fine === null ? 0 : (lands ? 0 : 1) + Math.max(Math.abs(cx - fine.x), Math.abs(cy - fine.y)), d: (cx - place.x) ** 2 + (cy - place.y) ** 2 });
          }
        }
      };
      about(place.x, place.y, r);
      if (fine !== null) about(fine.x, fine.y, rf);
      const order = [...px.values()].sort((a, b) => a.df - b.df || a.d - b.d || a.y - b.y || a.x - b.x);
      const dirs: { x: number; y: number }[] = [];
      for (const c of order) {
        const d = normalize32(F32(F32(c.x) - gx), F32(F32(c.y) - gy));
        if (dirs.some((o) => o.x === d.x && o.y === d.y)) continue;
        const p = plasmaFlownTo(gx, gy, d.x, d.y, age);
        if (Math.trunc(p.x) === x && Math.trunc(p.y) === y) dirs.push(d);
      }
      if (dirs.length > 0) return dirs;
    }
    return [];
  }

  private guessDirs(g: Gun | undefined, s: LiveShot, l: LiveLaser, age: number): { x: number; y: number }[] {
    if (g === undefined) return [];
    const e = Light.evalAt(s.made);
    const gx = g.x(this.col, e);
    const gy = g.y(this.col, e);
    const at = s.place === null ? null : (s.place.fine ?? s.place);
    if (at !== null && (at.x !== gx || at.y !== gy)) return [normalize32(F32(F32(at.x) - gx), F32(F32(at.y) - gy))];
    if (age < PLASMA_PIXEL_AGE) return [];
    return [normalize32(F32(F32(l.toX + 0.5) - gx), F32(F32(l.toY + 0.5) - gy))];
  }

  private shotStill(g: Gun, s: LiveShot, l: LiveLaser, age: number): boolean {
    const e = Light.evalAt(s.made);
    const gx = g.x(this.col, e);
    const gy = g.y(this.col, e);
    if (s.dirs.length > 0) {
      const keep = s.dirs.filter((d) => {
        const p = plasmaFlownTo(gx, gy, d.x, d.y, age);
        return Math.trunc(p.x) === l.toX && Math.trunc(p.y) === l.toY;
      });
      if (keep.length > 0) {
        s.dirs = keep;
        return true;
      }
      if (s.exact) return false;
    }
    if (plasmaMiss(gx, gy, age, l.toX, l.toY) > PLASMA_SLACK_PX) return false;
    const dirs = s.place === null ? [] : this.dirsAbout(gx, gy, s.place, age, l.toX, l.toY);
    s.dirs = dirs.length > 0 ? dirs : this.guessDirs(g, s, l, age);
    return true;
  }

  private noteFire(G: number, s: LiveShot): void {
    const h = this.teeAt.get(s.cid);
    const solo = (h?.get(s.made - 1) ?? h?.get(s.made) ?? h?.get(s.made - 2))?.solo === true;
    const m = solo ? this.soloFire : this.teamFire;
    let a = m.get(s.cid);
    if (a === undefined) {
      a = new Float64Array(G).fill(-1e15);
      m.set(s.cid, a);
    }
    a[s.gun] = Math.max(a[s.gun], s.made);
  }

  private checkBullets(projs: readonly LiveProjectile[], serverTick: number): void {
    const clock = clockworkOf(this.col);
    if (clock === null || clock.bullets.length === 0) return;
    let cells: Map<number, number[]> | null = null;
    let rows: number[] = [];
    for (const p of projs) {
      if (p.owner !== -1 || p.weapon !== WEAPON_SHOTGUN) continue;
      if (cells === null) {
        cells = new Map();
        rows = new Array<number>(clock.bullets.length);
        for (let i = 0; i < clock.bullets.length; i++) {
          const b = clock.bullets[i];
          const r = b.rowOf(this.col, serverTick);
          rows[i] = r;
          const k = cellOf(b.curXAt(r), b.curYAt(r));
          const c = cells.get(k);
          if (c === undefined) cells.set(k, [i]);
          else c.push(i);
        }
      }
      const ct = F32(F32(serverTick - p.startTick) / SERVER_TICK_SPEED);

      let first: { x: number; y: number } | null = null;
      let near = false;
      for (const t of this.bulletTunes(clock.bullets)) {
        const ap = calcPos32(p.x0, p.y0, p.dirX, p.dirY, t.curvature, t.speed, ct);
        first ??= ap;
        if (bulletNear(clock.bullets, cells, rows, p, ct, ap.x, ap.y, serverTick)) {
          near = true;
          break;
        }
      }

      if (!near && p.startTick === serverTick) near = this.teleportedTo(clock.bullets, rows, p);
      if (!near) {
        const ax = Math.trunc(first?.x ?? p.x0);
        const ay = Math.trunc(first?.y ?? p.y0);
        this.setWrong({ kind: "bullet", tick: serverTick, x: ax, y: ay }, `a crazy shotgun's bullet at (${ax}, ${ay}) (its flight from tick ${p.startTick}) that no bullet of the map's clockwork is at (tick ${serverTick})`);
        return;
      }
      this.bulletsChecked++;
    }
  }

  private bulletTunes(bullets: readonly CrazyBullet[]): readonly { curvature: number; speed: number }[] {
    if (this.tunes !== null) return this.tunes;
    const seen = new Set<string>();
    const out: { curvature: number; speed: number }[] = [];
    for (const b of bullets) {
      const k = `${b.curvature},${b.speed}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ curvature: b.curvature, speed: b.speed });
    }
    this.tunes = out;
    return out;
  }

  private teleportedTo(bullets: readonly CrazyBullet[], rows: readonly number[], p: LiveProjectile): boolean {
    if (this.col.teleType === undefined) return false;
    for (let i = 0; i < bullets.length; i++) {
      for (const o of bullets[i].teleOutsAt(this.col, rows[i])) if (Math.abs(o.x - p.x0) <= 0.01 && Math.abs(o.y - p.y0) <= 0.01) return true;
    }
    return false;
  }

  private checkPickups(pickups: readonly LivePickup[], serverTick: number): void {
    const clock = clockworkOf(this.col);
    if (clock === null || clock.pickupSliders.size === 0) return;
    const e = Light.evalAt(serverTick);
    let at: { x: number; y: number }[] | null = null;
    for (const p of pickups) {
      if ((p.x - 16) % 32 === 0 && (p.y - 16) % 32 === 0) continue;
      at ??= [...clock.pickupSliders.values()].map((s) => ({ x: Math.trunc(s.x(this.col, e)), y: Math.trunc(s.y(this.col, e)) }));
      if (!at.some((m) => Math.abs(m.x - p.x) <= 1 && Math.abs(m.y - p.y) <= 1)) {
        this.setWrong({ kind: "pickup", tick: serverTick, x: p.x, y: p.y }, `a pickup at (${p.x}, ${p.y}) off its tile that no moving pickup of the map's clockwork is at (tick ${serverTick})`);
        return;
      }
      this.pickupsChecked++;
    }
  }

  dragFor(owner: number, serverTick: number): number[] | undefined {
    if (this.draggerCount === 0) return undefined;
    const out = new Array<number>(this.draggerCount).fill(-1);
    for (const [k, made] of this.beams) {
      const c = k.indexOf(",");
      if (Number(k.slice(c + 1)) !== owner) continue;
      out[Number(k.slice(0, c))] = Math.max(0, serverTick - made);
    }
    return out;
  }

  foreignBeams(ids: readonly number[], apart: (owner: number) => boolean = () => false): number[] {
    const out = new Set<number>();
    for (const k of this.beams.keys()) {
      const c = k.indexOf(",");
      const owner = Number(k.slice(c + 1));
      if (!ids.includes(owner) && !apart(owner)) out.add(Number(k.slice(0, c)));
    }
    return [...out].sort((a, b) => a - b);
  }

  private draggerAt(x: number, y: number, e: number, subtype?: number, number?: number): number {
    const clock = clockworkOf(this.col);
    if (clock === null) return -1;
    const ds = clock.draggers;
    const found: number[] = [];
    for (let j = 0; j < ds.length; j++) {
      const d = ds[j];

      if (!d.steady && !this.warm) continue;
      if (Math.trunc(d.x(this.col, e)) === x && Math.trunc(d.y(this.col, e)) === y) found.push(j);
    }
    if (found.length <= 1) return found[0] ?? -1;
    const fit = found.filter((j) => (subtype === undefined || draggerSubtype(ds[j]) === subtype) && (number === undefined || ds[j].number === number));
    return fit.length === 1 ? fit[0] : -2;
  }

  private lightMismatch(l: LiveLaser, serverTick: number): string | null {
    const clock = clockworkOf(this.col);
    if (clock === null) return `a laser at (${l.toX}, ${l.toY}) on a map without lasers`;
    const e = Light.evalAt(serverTick);
    let centre = false;
    let near: { x: number; y: number } | null = null;
    for (let j = 0; j < clock.lights.length; j++) {
      const light = clock.lights[j];
      if (Math.trunc(light.centreX(this.col, e)) !== l.toX || Math.trunc(light.centreY(this.col, e)) !== l.toY) continue;
      centre = true;
      const b = clock.beamAt(this.col, j, serverTick);
      const ex = Math.trunc(b[2]);
      const ey = Math.trunc(b[3]);
      if (Math.abs(ex - l.fromX) <= LASER_SLACK_PX && Math.abs(ey - l.fromY) <= LASER_SLACK_PX) return null;

      if (l.fromX === l.toX && l.fromY === l.toY && light.number > 0) return null;
      near = { x: ex, y: ey };
    }
    if (!centre) return `a laser at (${l.toX}, ${l.toY}) that the map's clockwork does not have there (tick ${serverTick})`;
    return `the laser at (${l.toX}, ${l.toY}) ends at (${l.fromX}, ${l.fromY}) on the server, the clockwork's at (${near?.x}, ${near?.y}) (tick ${serverTick}, eval ${e})`;
  }
}
