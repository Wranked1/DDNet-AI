import type { Collision } from "../core/collision.ts";
import { freezeTicksOf, pickupsOf } from "../core/collision.ts";
import { WEAPON_GUN, emptyInput } from "../core/types.ts";
import { CANTMOVE_DOWN, CANTMOVE_LEFT, CANTMOVE_RIGHT, CANTMOVE_UP, PHYSICAL_SIZE, SERVER_TICK_SPEED, TILE_SPEED_BOOST, TILE_SPEED_BOOST_OLD, TILE_SWITCHCLOSE, TILE_SWITCHOPEN, TILE_SWITCHTIMEDCLOSE, TILE_SWITCHTIMEDOPEN, TILE_TELECHECK, TILE_TELECHECKIN, TILE_TELECHECKINEVIL, TILE_TELECHECKOUT, TILE_ENTITY_POWERUP_NINJA, TILE_JETPACK_DISABLE, TILE_JETPACK_ENABLE, TILE_REFILL_JUMPS, TILE_TELEIN, TILE_TELEINEVIL, TILE_TELEOUT, TILE_WALLJUMP, TUNING } from "../core/tuning.ts";
import {
  restCheckpoint,
  BAND_RADIUS,
  BARE_WEIGHT,
  CELL_BLOCKED,
  CELL_FREE,
  CELL_TELE,
  CELL_THAW,
  CLEAR_MAX,
  CLEAR_WEIGHT,
  Heap,
  SPAWN_TILES,
  THAW_STATES,
  TILE_CP_FIRST,
  TILE_CP_LAST,
  TILE_FINISH,
  TILE_START,
  cellKinds,
  centreOf,
  checkpointGraph,
  clearance,
  courseField,
  front,
  sectionGoal,
  stateAfter,
  serverSpawnOf,
  supportOf,
  teleExits,
  thawCheck,
  thawStep,
  thawTouch,
  tilesOf,
} from "./goresCourse.ts";
import { laserOrderOpen } from "../core/clockwork.ts";
import type { CheckpointGraph, Course, Section } from "./goresCourse.ts";
import { GOALS_KEPT, courseStartOf, cutFrom, spawnRest } from "./goresMap.ts";
import type { CourseSource } from "./goresMap.ts";
import { DEFAULT_SEARCH, TELEPORT_PX, laserTilesOf, shotgunTilesOf, startState, unfreezeBelowOf, weaponTilesOf } from "./pathfind.ts";
import { FLAT_FREEZE_LEFT, FLAT_JETPACK, FLAT_POS_X, FLAT_POS_Y, FLAT_TELE_CHECKPOINT, FLAT_VEL_X, FLAT_VEL_Y, FLAT_WEAPON, PICKUP_REACH, SimWorld } from "../core/world.ts";
import { freezeOkFor } from "./goresJudge.ts";
import type { PathGoal, TileBox } from "./pathfind.ts";
import { raceLines } from "./race.ts";

const TILE = 32;

export const RACE_FREEZE_ENTRY_COST = (3 * SERVER_TICK_SPEED * DEFAULT_SEARCH.v) / TILE;
export const RACE_FREEZE_TILE_COST = 1;

export const RACE_STRUCK_COST = 500;

export const RACE_FREEZE_ENTRY_TICKS = 3 * SERVER_TICK_SPEED;

export const raceFreezeEntryTicksOf = (col: Collision): number => freezeTicksOf(col);
export const raceFreezeEntryCostOf = (col: Collision): number => (freezeTicksOf(col) * DEFAULT_SEARCH.v) / TILE;

export const RACE_DROP_MAX_TILES = 16;

export const RACE_COAST_MAX_TILES = 2;

export const RACE_CP_MAX_CELLS = 24_000_000;

export const RACE_CP_CAP_WHY = "the checkpoint layer is over its cap";

export const RACE_NO_WAY_WHY = "no way from a spawn through a start tile to a finish tile";

export const RACE_SPEEDUP_COST = 60;
export const RACE_SPEEDUP_STRONG = 4;
export const RACE_SPEEDUP_AGAINST = -0.5;

export const RACE_FALLS_LIFT_TILES = 48;

export const RACE_DEEP_COST = 1000;

export const RACE_NINJA_STOP_COST = 400;

export type CourseFlags = { stoppers: boolean; speedups: boolean; deepLast: boolean; struckLast: boolean; timeCps: boolean; doors: boolean; avoid?: readonly (readonly [number, number, number, number])[]; noClimb?: readonly (readonly [number, number, number, number])[]; timedV?: number; looseFalls?: boolean; lift?: boolean; finishTele: boolean; finishTeleLast?: boolean; wide?: boolean; firstExit?: boolean; wideLast?: boolean; firstExitLast?: boolean; touch?: readonly (readonly number[])[] };

export const RACE_CPS_ON_WAY = 0.5;

export const RACE_TOUCH_FIRST = 1000;
export const RACE_COURSE_FLAGS: CourseFlags = { stoppers: true, speedups: true, deepLast: true, struckLast: false, timeCps: false, doors: false, finishTele: false };

export type StepTables = { stopOnto: Uint8Array; stopHere: Uint8Array; anyStop: boolean; speedX: Float32Array; speedY: Float32Array; anySpeed: boolean; timeCps?: boolean; doors?: boolean; legsOnly?: boolean; avoid?: readonly number[]; noClimb?: Uint8Array; timedV?: number; looseFalls?: boolean; lift?: LiftTable; liftLax?: boolean; shape?: string; finishTele?: true; wide?: true; firstExit?: true; ninjaStops?: true; touch?: readonly (readonly number[])[] };

export function stepTablesOf(col: Collision, flags: CourseFlags): StepTables {
  const n = col.width * col.height;
  const t: StepTables = { stopOnto: new Uint8Array(n), stopHere: new Uint8Array(n), anyStop: false, speedX: new Float32Array(n), speedY: new Float32Array(n), anySpeed: false, timeCps: flags.timeCps === true, doors: flags.doors === true, ...(flags.finishTele === true ? { finishTele: true as const } : {}) };

  const boxTiles = (boxes: readonly (readonly [number, number, number, number])[]): number[] => {
    const tiles: number[] = [];
    for (const [x0, y0, x1, y1] of boxes) {
      for (let y = Math.max(0, Math.min(y0, y1)); y <= Math.min(col.height - 1, Math.max(y0, y1)); y++) {
        for (let x = Math.max(0, Math.min(x0, x1)); x <= Math.min(col.width - 1, Math.max(x0, x1)); x++) tiles.push(y * col.width + x);
      }
    }
    return tiles;
  };
  if (flags.avoid !== undefined && flags.avoid.length > 0) {
    const tiles = boxTiles(flags.avoid);
    if (tiles.length > 0) t.avoid = tiles;
  }
  if (flags.noClimb !== undefined && flags.noClimb.length > 0) {
    const tiles = boxTiles(flags.noClimb);
    if (tiles.length > 0) {
      t.noClimb = new Uint8Array(n);
      for (const i of tiles) t.noClimb[i] = 1;
    }
  }
  if (flags.timedV !== undefined) t.timedV = flags.timedV;
  if (flags.looseFalls === true) t.looseFalls = true;

  if (flags.wide === true) {
    t.wide = true;
    if (flags.firstExit === true) t.firstExit = true;
    if (pickupsOf(col).list.some((p) => p.tile === TILE_ENTITY_POWERUP_NINJA)) t.ninjaStops = true;
  }

  const touch = (flags.touch ?? []).map((set) => set.filter((i) => Number.isInteger(i) && i >= 0 && i < n)).filter((set) => set.length > 0);
  if (touch.length > 0) t.touch = touch;
  const shape = [...(t.avoid !== undefined ? [`avoid ${JSON.stringify(flags.avoid)}`] : []), ...(t.noClimb !== undefined ? [`noclimb ${JSON.stringify(flags.noClimb)}`] : []), ...(t.looseFalls === true ? ["falls"] : []), ...(t.wide === true ? [t.firstExit === true ? "wide first" : "wide"] : []), ...(t.touch !== undefined ? [`touch ${JSON.stringify(t.touch)}`] : [])];
  if (shape.length > 0) t.shape = shape.join("|");
  if (flags.stoppers) {
    for (let i = 0; i < n; i++) {
      t.stopOnto[i] = col.stopperBitsAt(i);
      t.stopHere[i] = col.stopperBitsAt(i, true);
      if (t.stopOnto[i] !== 0 || t.stopHere[i] !== 0) t.anyStop = true;
    }
  }
  if (flags.speedups) {
    for (let i = 0; i < n; i++) {
      const sp = col.speedupAt(i);
      if (sp === null || sp.force < RACE_SPEEDUP_STRONG) continue;
      t.speedX[i] = sp.dirX;
      t.speedY[i] = sp.dirY;
      t.anySpeed = true;
    }
  }
  return t;
}

export type LiftPush = { from: number; via: number[]; to: number; fly?: true; spent?: true };

function riseOf(v: number): number {
  let s = 0;
  for (let u = v; u > 0; u -= TUNING.gravity) s += u;
  return s;
}

export function liftRows(jumps: number): number {
  const rise = PHYSICAL_SIZE / 2 + riseOf(TUNING.groundJumpImpulse) + Math.max(0, jumps - 1) * riseOf(TUNING.airJumpImpulse);
  return Math.ceil(rise / TILE) - 1;
}

export const RACE_LIFT_MAX_CELLS = 48_000_000;

export const RACE_LIFT_AIR_ROWS = liftRows(2) - liftRows(1);

export const RACE_LIFT_RAY_DEG = 15;

const RACE_LIFT_THROW_TICKS = 400;

export type LiftRules = { AIR: number; FLY: number; A: number; airLand: (j: number, b: number) => number; airStep: (i: number, j: number, a: number, ox: number, oy: number) => number; airJump: (j: number, a: number, jp: Jump) => number; landMask: (j: number, a2: number) => number; stepFromMask: (i: number, ox: number, oy: number, m: number) => number; jumpFromMask: (m: number, jp: Jump) => number };
export function liftRulesOf(lt: LiftTable, lax: () => boolean = () => false, offFly: ReadonlySet<Jump> = new Set()): LiftRules {
  const AIR = RACE_LIFT_AIR_ROWS;
  const FLY = AIR + 1;
  const A = AIR + 2;
  const airLand = (j: number, b: number): number => {
    if (lt.fly[j] > 0) return FLY;
    if (b === FLY && lt.fly[j] === 0) return FLY;
    return lt.refill[j] === 1 ? 0 : b === FLY ? 0 : b;
  };
  const airStep = (i: number, j: number, a: number, ox: number, oy: number): number => {
    let b = a;
    if (oy < 0 && !lax()) {
      if (lt.frz[i] === 1 && (ox !== 0 || lt.lift[i] === 0)) return -1;
      if (lt.lift[i] === 0 && a !== FLY) {
        if (a >= AIR) return -1;
        b = a + 1;
      }
    }
    return airLand(j, b);
  };

  const airJump = (j: number, a: number, jp: Jump): number => {
    const b0 = jp.spent === true ? AIR : 0;
    if (jp.fly === true) return a === FLY ? airLand(j, b0) : -1;
    return airLand(j, a === FLY && !offFly.has(jp) ? FLY : b0);
  };
  const airAll = (1 << A) - 1;
  const flyBit = 1 << FLY;
  const nonFly = airAll & ~flyBit;
  const landMask = (j: number, a2: number): number => {
    const f = lt.fly[j];
    if (f > 0) return a2 === FLY ? airAll : 0;
    if (a2 === FLY) return f === 0 ? flyBit : 0;
    if (lt.refill[j] === 1) return a2 === 0 ? (f < 0 ? airAll : nonFly) : 0;
    return f < 0 && a2 === 0 ? 1 | flyBit : 1 << a2;
  };
  const stepFromMask = (i: number, ox: number, oy: number, m: number): number => {
    if (oy >= 0 || lax()) return m;
    if (lt.frz[i] === 1 && (ox !== 0 || lt.lift[i] === 0)) return 0;
    if (lt.lift[i] === 1) return m;
    return ((m & nonFly) >> 1) | (m & flyBit);
  };
  const jumpFromMask = (m: number, jp: Jump): number => {
    const b0 = jp.spent === true ? AIR : 0;
    const lands = ((m >> b0) & 1) !== 0;
    if (jp.fly === true) return lands ? flyBit : 0;
    return (lands ? nonFly : 0) | (offFly.has(jp) ? (lands ? flyBit : 0) : m & flyBit);
  };
  return { AIR, FLY, A, airLand, airStep, airJump, landMask, stepFromMask, jumpFromMask };
}

export type LiftTable = { lift: Uint8Array; pushes: LiftPush[]; refill: Uint8Array; fly: Int8Array; frz: Uint8Array; rows: Int16Array; src: Int16Array };
export function liftTableOf(col: Collision, tables: StepTables, sim: SimWorld): LiftTable {
  const W = col.width;
  const H = col.height;
  const n = W * H;
  const solid = new Uint8Array(n);
  const hookable = new Uint8Array(n);
  const frz = new Uint8Array(n);

  const dead = new Uint8Array(n);
  const teleMoves = (i: number): boolean => {
    const tt = col.teleType === undefined ? 0 : col.teleType[i];
    return tt === TILE_TELEIN || tt === TILE_TELEINEVIL || tt === TILE_TELECHECKIN || tt === TILE_TELECHECKINEVIL;
  };
  for (let i = 0; i < n; i++) {
    const c = centreOf(col, i);
    if (col.isSolid(c.x, c.y)) {
      solid[i] = 1;
      if (!col.isNoHook(c.x, c.y)) hookable[i] = 1;
      continue;
    }
    if (col.isDeath(c.x, c.y) || teleMoves(i)) dead[i] = 1;
    else if (col.isAnyFreeze(c.x, c.y)) frz[i] = 1;
  }
  const R = liftRows(1);
  const src = new Int16Array(n);

  const stand = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    if (solid[i] === 1 || dead[i] === 1 || frz[i] === 1) continue;
    const x = i % W;
    const below = i + W < n ? i + W : -1;
    const corner = (ox: number): boolean => below >= 0 && x + ox >= 0 && x + ox < W && solid[below + ox] === 1 && solid[i + ox] === 0;
    if ((below >= 0 && solid[below] === 1) || corner(-1) || corner(1) || (tables.stopHere[i] & CANTMOVE_DOWN) !== 0 || (below >= 0 && (tables.stopOnto[below] & CANTMOVE_DOWN) !== 0)) {
      src[i] = R;
      stand[i] = 1;
    }
  }

  const reach = TUNING.hookLength / TILE;
  const rays: [number, number][] = [];
  for (let a = 0; a <= 180; a += RACE_LIFT_RAY_DEG) rays.push([Math.cos((a * Math.PI) / 180), -Math.sin((a * Math.PI) / 180)]);
  const ropeAt = (i: number): boolean => {
    const x0 = (i % W) + 0.5;
    const y0 = Math.floor(i / W) + 0.5;
    for (const [dx, dy] of rays) {
      let tx = Math.floor(x0);
      let ty = Math.floor(y0);
      const sx = dx > 1e-9 ? 1 : dx < -1e-9 ? -1 : 0;
      const sy = dy > 1e-9 ? 1 : dy < -1e-9 ? -1 : 0;
      let mx = sx === 0 ? Infinity : (sx > 0 ? tx + 1 - x0 : x0 - tx) / Math.abs(dx);
      let my = sy === 0 ? Infinity : (sy > 0 ? ty + 1 - y0 : y0 - ty) / Math.abs(dy);
      const ddx = sx === 0 ? Infinity : 1 / Math.abs(dx);
      const ddy = sy === 0 ? Infinity : 1 / Math.abs(dy);
      for (;;) {
        let t: number;
        if (mx < my) {
          tx += sx;
          t = mx;
          mx += ddx;
        } else {
          ty += sy;
          t = my;
          my += ddy;
        }
        if (t > reach || tx < 0 || ty < 0 || tx >= W || ty >= H) break;
        const j = ty * W + tx;
        if (solid[j] === 1) {
          if (hookable[j] === 1) return true;
          break;
        }
      }
    }
    return false;
  };
  for (let i = 0; i < n; i++) if (solid[i] === 0 && dead[i] === 0 && frz[i] === 0 && src[i] < R && ropeAt(i)) src[i] = R;

  const refill = new Uint8Array(n);
  const flyAt = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    if (solid[i] === 1) continue;
    const ts = [col.tiles[i], front(col, i)];
    if (stand[i] === 1 || ts.includes(TILE_WALLJUMP) || ts.includes(TILE_REFILL_JUMPS)) refill[i] = 1;
    if (ts.includes(TILE_JETPACK_ENABLE)) flyAt[i] = 1;
    else if (ts.includes(TILE_JETPACK_DISABLE)) flyAt[i] = -1;
  }

  const pushes: LiftPush[] = [];
  const idle = emptyInput();
  const tileOf = (x: number, y: number): number => Math.floor(y / TILE) * W + Math.floor(x / TILE);
  const jumpIn = { ...emptyInput(), jump: 1 };

  const fly = (start: number, vy: number, jumpAt: number | null = null): { tiles: number[]; froze: boolean; thawed: boolean; spent: boolean } | null => {
    const st = startState(col, centreOf(col, start), 0);
    st[FLAT_VEL_X] = 0;
    st[FLAT_VEL_Y] = vy;
    st[FLAT_FREEZE_LEFT] = 0;
    sim.loadFlat(0, st, 0, sim.flatStride);

    if (jumpAt !== null) {
      for (let t = 0; t < 4; t++) {
        sim.setInput(0, idle);
        sim.step();
      }
    }
    const core0 = sim.coreOf(0);
    if (!sim.isAlive(0) || core0 === undefined) return null;
    const tiles = [start];
    let px = core0.pos.x;
    let py = core0.pos.y;
    if (tileOf(px, py) !== start) return null;
    let froze = false;
    for (let t = 0; t < RACE_LIFT_THROW_TICKS; t++) {
      sim.setInput(0, jumpAt !== null && (t === 0 || (jumpAt > 0 && t === jumpAt)) ? jumpIn : idle);
      sim.step();
      const core = sim.coreOf(0);
      if (!sim.isAlive(0) || core === undefined) return null;
      if (Math.abs(core.pos.x - px) > TELEPORT_PX || Math.abs(core.pos.y - py) > TELEPORT_PX) return null;

      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(core.pos.x - px), Math.abs(core.pos.y - py)) / (TILE / 4)));
      for (let k = 1; k <= steps; k++) {
        const tl = tileOf(px + ((core.pos.x - px) * k) / steps, py + ((core.pos.y - py) * k) / steps);
        if (tl !== tiles[tiles.length - 1]) tiles.push(tl);
      }
      px = core.pos.x;
      py = core.pos.y;
      const frozen = sim.freezeTicksOf(0) > 0;
      const spent = (core.jumped & 2) !== 0;
      if (frozen) froze = true;
      else if (froze) return { tiles, froze, thawed: true, spent };
      if (core.vel.y >= 0) return { tiles, froze, thawed: false, spent };
    }
    return { tiles, froze, thawed: false, spent: true };
  };

  const thrownFrom = new Set<number>();
  if (tables.anySpeed) {
    for (let p = 0; p < n; p++) {
      if (!(tables.speedY[p] < -0.5) || solid[p] === 1 || dead[p] === 1) continue;

      if (frz[p] === 1 || (p + W < n && frz[p + W] === 1)) {
        let e = p + W;
        while (e < n && frz[e] === 1) e += W;
        let s = e;
        for (let k = 0; k < R && s + W < n && solid[s] === 0 && dead[s] === 0 && frz[s] === 0 && solid[s + W] === 0; k++) s += W;
        if (s + W >= n || solid[s] === 1 || dead[s] === 1 || frz[s] === 1 || solid[s + W] === 0 || thrownFrom.has(s)) continue;
        thrownFrom.add(s);

        const best = new Map<number, { tiles: number[]; spent: boolean }>();
        for (let at = -1; at <= 24; at += at < 0 ? 3 : 2) {
          const f = fly(s, 0, at);
          if (f === null || !f.froze || !f.thawed || f.tiles.length < 3) continue;
          const to = f.tiles[f.tiles.length - 1];
          const had = best.get(to);
          if (had === undefined || (had.spent && !f.spent) || (had.spent === f.spent && f.tiles.length < had.tiles.length)) best.set(to, { tiles: f.tiles, spent: f.spent });
        }
        for (const [to, f] of best) pushes.push({ from: s, via: f.tiles.slice(1, -1), to, ...(f.spent ? { spent: true as const } : {}) });
        continue;
      }
      const f = fly(p, -1);
      if (f === null || f.froze) continue;
      let top = Math.floor(p / W);
      for (const t of f.tiles) top = Math.min(top, Math.floor(t / W));

      src[p] = Math.max(src[p], Math.floor(p / W) - top);
    }
  }

  const tele = teleMoves;
  const jetIn = { ...emptyInput(), fire: 1, targetX: 0, targetY: 1 };

  const jetJump = { ...jetIn, jump: 1 };

  const coasted = new Set<number>();
  for (let t = 0; t < n; t++) {
    if (flyAt[t] >= 0 || t + W >= n) continue;
    let foot = -1;
    for (let k = 1, d = t + W; k <= 64 && d < n && solid[d] === 0 && dead[d] === 0 && frz[d] === 0 && !tele(d); k++, d += W) foot = d;
    if (foot < 0 || coasted.has(foot)) continue;
    const st = startState(col, centreOf(col, foot), 0);
    st[FLAT_VEL_X] = 0;
    st[FLAT_VEL_Y] = 0;
    st[FLAT_FREEZE_LEFT] = 0;
    st[FLAT_JETPACK] = 1;
    st[FLAT_WEAPON] = WEAPON_GUN;
    sim.loadFlat(0, st, 0, sim.flatStride);
    const tiles = [foot];
    let px = st[FLAT_POS_X];
    let py = st[FLAT_POS_Y];
    let froze = false;
    let end = -1;
    let spent = true;
    for (let k = 0; k < RACE_LIFT_THROW_TICKS; k++) {
      sim.setInput(0, k === 0 ? jetJump : jetIn);
      sim.step();
      const core = sim.coreOf(0);
      if (!sim.isAlive(0) || core === undefined || Math.abs(core.pos.x - px) > TELEPORT_PX || Math.abs(core.pos.y - py) > TELEPORT_PX) break;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(core.pos.x - px), Math.abs(core.pos.y - py)) / (TILE / 4)));
      for (let q = 1; q <= steps; q++) {
        const tl = tileOf(px + ((core.pos.x - px) * q) / steps, py + ((core.pos.y - py) * q) / steps);
        if (tl !== tiles[tiles.length - 1]) tiles.push(tl);
      }
      px = core.pos.x;
      py = core.pos.y;
      const frozen = sim.freezeTicksOf(0) > 0;
      if (frozen) froze = true;
      else if (froze || core.vel.y >= 0) {
        end = tiles[tiles.length - 1];
        spent = (core.jumped & 2) !== 0;
        break;
      }

      if (core.vel.y >= 0) break;
    }
    if (end < 0 || !tiles.includes(t) || tiles.length < 3) continue;
    coasted.add(foot);
    pushes.push({ from: foot, via: tiles.slice(1, -1), to: end, fly: true, ...(spent ? { spent: true as const } : {}) });
  }

  const h = new Int16Array(n);
  for (let y = H - 1; y >= 0; y--) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (solid[i] === 1 || dead[i] === 1) continue;
      let v = frz[i] === 1 ? 0 : src[i];
      if (y + 1 < H) {
        const b = i + W;
        if (solid[b] === 0) v = Math.max(v, h[b] - 1);
        if (frz[i] === 0) {
          for (const ox of [-1, 1]) {
            if (x + ox < 0 || x + ox >= W) continue;
            const d = b + ox;

            if (solid[d] === 1 || frz[d] === 1 || (solid[i + ox] === 1 && solid[b] === 1)) continue;
            v = Math.max(v, h[d] - 1);
          }
        }
      }
      h[i] = v;
    }
  }
  const lift = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (h[i] >= 1) lift[i] = 1;
  return { lift, pushes, refill, fly: flyAt, frz, rows: h, src };
}

function stopsMove(t: StepTables, i: number, j: number, ox: number, oy: number): boolean {
  const bits = (ox < 0 ? CANTMOVE_LEFT : ox > 0 ? CANTMOVE_RIGHT : 0) | (oy < 0 ? CANTMOVE_UP : oy > 0 ? CANTMOVE_DOWN : 0);
  return ((t.stopOnto[j] | t.stopHere[i]) & bits) !== 0;
}

function stepForbidden(t: StepTables, W: number, i: number, j: number, ox: number, oy: number): boolean {
  if (!t.anyStop) return false;
  if (stopsMove(t, i, j, ox, oy)) return true;
  if (ox === 0 || oy === 0) return false;
  const a = Math.floor(i / W) * W + (j % W);
  const b = Math.floor(j / W) * W + (i % W);
  const viaA = !stopsMove(t, i, a, ox, 0) && !stopsMove(t, a, j, 0, oy);
  const viaB = !stopsMove(t, i, b, 0, oy) && !stopsMove(t, b, j, ox, 0);
  return !viaA && !viaB;
}

export type Why = { why: string; graph?: string; detail?: string; brief?: string };

export const RACE_ROLLOUT_ROUNDS = 24;

export const RACE_BAR_SCAN_TILES = 40;

export const RACE_SCAN_TILES = 2;

export function raceKinds(col: Collision): Uint8Array {
  const kinds = cellKinds(col);
  if (col.teleType !== undefined && col.teleNumber !== undefined) {
    for (let i = 0; i < kinds.length; i++) {
      if (col.teleType[i] !== TILE_TELEIN || col.teleNumber[i] === 0 || kinds[i] === CELL_TELE) continue;
      const c = centreOf(col, i);
      if (!col.isSolid(c.x, c.y) && !col.isDeath(c.x, c.y) && !col.isDeepFreeze(c.x, c.y)) kinds[i] = CELL_TELE;
    }
  }
  return kinds;
}

export function finishTeleExits(col: Collision, kinds: Uint8Array, exits: Int32Array, given?: Uint8Array): number {
  const types = col.teleType;
  const numbers = col.teleNumber;
  if (types === undefined || numbers === undefined) return 0;
  const n = col.width * col.height;

  const first = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    if (types[i] !== TILE_TELEOUT || numbers[i] === 0) continue;
    const onFinish = kinds[i] !== CELL_BLOCKED && (col.tiles[i] === TILE_FINISH || front(col, i) === TILE_FINISH);
    if (!first.has(numbers[i])) first.set(numbers[i], onFinish ? i : -1);
    else if (!onFinish) first.set(numbers[i], -1);
  }
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (exits[i] >= 0 || numbers[i] === 0) continue;
    const e = first.get(numbers[i]);
    if (e === undefined || e < 0) continue;
    if (types[i] === TILE_TELEIN) {
      if (kinds[i] !== CELL_TELE) continue;
    } else if (types[i] === TILE_TELEINEVIL) {
      const c = centreOf(col, i);
      if (col.isSolid(c.x, c.y) || col.isDeath(c.x, c.y) || col.isAnyFreeze(c.x, c.y)) continue;
    } else continue;
    exits[i] = e;
    if (given !== undefined) given[i] = 1;
    count++;
  }
  return count;
}

export function finishTeleOn(col: Collision): boolean {
  const kinds = raceKinds(col);
  return finishTeleExits(col, kinds, teleExits(col, kinds)) > 0;
}

export function isDeadFreeze(col: Collision, kinds: Uint8Array, i: number, deep = false): boolean {
  if (kinds[i] !== CELL_BLOCKED) return false;
  const tt = col.teleType === undefined ? 0 : col.teleType[i];
  if (tt === TILE_TELEINEVIL || tt === TILE_TELECHECKIN || tt === TILE_TELECHECKINEVIL) return false;
  const c = centreOf(col, i);
  return col.isAnyFreeze(c.x, c.y) && (deep || !col.isDeepFreeze(c.x, c.y)) && !col.isSolid(c.x, c.y) && !col.isDeath(c.x, c.y);
}

export type Jump = { to: number; via: number[]; cost: number; frozen: number; dir: number; struck?: true; push?: true; fly?: true; spent?: true };

export function jumpsOf(col: Collision, kinds: Uint8Array): Map<number, Jump[]> {
  const W = col.width;
  const H = col.height;
  const out = new Map<number, Jump[]>();
  const entryCost = raceFreezeEntryCostOf(col);
  const add = (e: number, to: number, via: number[], frozen: number, dir: number): void => {
    let l = out.get(e);
    if (l === undefined) out.set(e, (l = []));
    l.push({ to, via, cost: entryCost + frozen * RACE_FREEZE_TILE_COST + via.length + 1, frozen, dir });
  };
  const groundUnder = (t: number): boolean => {
    if (Math.floor(t / W) + 1 >= H) return false;
    const c = centreOf(col, t + W);
    return col.isSolid(c.x, c.y);
  };
  for (let e = 0; e < W * H; e++) {
    if (kinds[e] !== CELL_FREE) continue;
    const x = e % W;
    const y = (e - x) / W;

    if (y + 2 < H && isDeadFreeze(col, kinds, e + W)) {
      let j = y + 1;
      while (j < H && isDeadFreeze(col, kinds, j * W + x)) j++;
      const run = j - (y + 1);
      const land = j * W + x;
      if (run <= RACE_DROP_MAX_TILES && j + 1 < H && kinds[land] === CELL_FREE && groundUnder(land)) {
        const via: number[] = [];
        for (let t = e + W; t < land; t += W) via.push(t);
        add(e, land, via, run, 0);
      }
    }

    for (const dir of [-1, 1]) {
      let k = 0;
      while (k < RACE_COAST_MAX_TILES + 1 && x + dir * (k + 1) >= 0 && x + dir * (k + 1) < W && isDeadFreeze(col, kinds, e + dir * (k + 1))) k++;
      if (k < 1 || k > RACE_COAST_MAX_TILES) continue;
      let t = e + dir * (k + 1);
      if (kinds[t] !== CELL_FREE) continue;
      const via: number[] = [];
      for (let m = 1; m <= k; m++) via.push(e + dir * m);
      let fall = 0;
      let ok = true;
      while (!groundUnder(t)) {
        const next = t + W;
        if (Math.floor(t / W) + 1 >= H || fall >= RACE_DROP_MAX_TILES || kinds[next] !== CELL_FREE) {
          ok = false;
          break;
        }
        via.push(t);
        t = next;
        fall++;
      }
      if (ok) add(e, t, via, k, dir);
    }
  }
  return out;
}

export type RaceCourse = { course: Course; kinds: Uint8Array };

type Bans = { jumps: Set<string>; loose: Set<number> };
type Built = RaceCourse & { loose: Uint8Array; taken: { from: number; jp: Jump; at: number }[] };

export type Crossing = { tiles: ReadonlySet<number>; first: number; last: number; before: number; dx: number; dy: number; still?: true; into?: number; checkpoint?: number };

export const RACE_LAUNCH_SPEEDS = [6, 12];
export const RACE_WIDE_SPEEDS = [6, 10, 14, 18, 22, 26, 30];
export const RACE_WIDE_STEP_DEG = 15;

function launchAngles(c: Crossing, wide: boolean): number[] {
  const theta = Math.atan2(c.dy, c.dx);
  if (!wide) {
    const a = Math.round((theta / Math.PI) * 4);
    return [-1, 0, 1].map((o) => ((a + o) * Math.PI) / 4);
  }
  const n = 90 / RACE_WIDE_STEP_DEG;
  const out: number[] = [];
  for (let k = -n; k <= n; k++) out.push(theta + (k * RACE_WIDE_STEP_DEG * Math.PI) / 180);
  return out;
}

export function crossingThaws(col: Collision, sim: SimWorld, c: Crossing, wide: boolean, toFinish: Float64Array): boolean {
  const W = col.width;

  const raceFreezeOk = freezeOkFor("race", 1, col);
  const idle = emptyInput();
  const here = toFinish[c.last];
  const atCrossing = (tx: number, ty: number): boolean => {
    for (const t of c.tiles) if (Math.abs((t % W) - tx) <= 1 && Math.abs(Math.floor(t / W) - ty) <= 1) return true;
    return false;
  };
  const centre = (t: number): { x: number; y: number } => ({ x: (t % W) * TILE + TILE / 2, y: Math.floor(t / W) * TILE + TILE / 2 });
  const launch = (base: Float64Array, vx: number, vy: number, frozen: boolean): boolean => {
    const st = base.slice();
    st[FLAT_VEL_X] = vx;
    st[FLAT_VEL_Y] = vy;

    st[FLAT_FREEZE_LEFT] = frozen ? freezeTicksOf(col) : 0;
    sim.loadFlat(0, st, 0, sim.flatStride);
    let px = st[FLAT_POS_X];
    let py = st[FLAT_POS_Y];
    let seen = frozen;
    let still = 0;
    for (let t = 0; t < raceFreezeOk + (frozen ? 0 : RACE_ENTER_TICKS); t++) {
      sim.setInput(0, idle);
      sim.step();
      const core = sim.coreOf(0);
      if (!sim.isAlive(0) || core === undefined) return false;

      if (Math.abs(core.pos.x - px) > TELEPORT_PX || Math.abs(core.pos.y - py) > TELEPORT_PX) return c.into !== undefined && Math.trunc((core.pos.y - core.vel.y) / TILE) * W + Math.trunc((core.pos.x - core.vel.x) / TILE) === c.into;
      const moved = Math.abs(core.pos.x - px) + Math.abs(core.pos.y - py);
      px = core.pos.x;
      py = core.pos.y;
      if (sim.freezeTicksOf(0) > 0) {

        if (!seen && !atCrossing(Math.trunc(px / TILE), Math.trunc(py / TILE))) return false;
        seen = true;

        still = moved < 0.05 && col.isAnyFreeze(px, py) ? still + 1 : 0;
        if (still > 20) return false;
        continue;
      }

      if (!seen) continue;
      const tx = Math.trunc(px / TILE);
      const ty = Math.trunc(py / TILE);
      return !col.isAnyFreeze(px, py) && !c.tiles.has(ty * W + tx) && toFinish[ty * W + tx] < here;
    }
    return false;
  };
  const inside = startState(col, centre(c.first), 0);
  const before = wide && c.before >= 0 ? startState(col, centre(c.before), 0) : null;

  if (c.checkpoint !== undefined) {
    inside[FLAT_TELE_CHECKPOINT] = c.checkpoint;
    if (before !== null) before[FLAT_TELE_CHECKPOINT] = c.checkpoint;
  }
  if (c.still === true && launch(inside, 0, 0, true)) return true;
  for (const ang of launchAngles(c, wide)) {
    for (const speed of wide ? RACE_WIDE_SPEEDS : RACE_LAUNCH_SPEEDS) {
      const vx = Math.cos(ang) * speed;
      const vy = Math.sin(ang) * speed;
      if (launch(inside, vx, vy, true)) return true;
      if (before !== null && launch(before, vx, vy, false)) return true;
    }
  }
  return false;
}

const RACE_ENTER_TICKS = 40;

export const BOT_RACE_COURSE_MODE: "strict" | "fallback" = "fallback";

export const BOT_RACE_COURSE_FLAGS: Readonly<Partial<CourseFlags>> = { finishTeleLast: true };

export function randomExitsOn(col: Collision, course: Course): string {
  const only = new Set(course.firstExitOuts ?? []);
  const said = new Map<number, number>();
  let checkIns = 0;
  for (let k = 1; k < course.path.length; k++) {
    const b = course.path[k];
    if (!only.has(b)) continue;
    const a = course.path[k - 1];
    const t = col.teleTypeAtIndex(a);
    const n = col.teleNumberAtIndex(a);
    if ((t === TILE_TELECHECKIN || t === TILE_TELECHECKINEVIL) && col.teleTypeAtIndex(b) === TILE_TELECHECKOUT) checkIns++;
    else if ((t === TILE_TELEIN || t === TILE_TELEINEVIL) && col.teleTypeAtIndex(b) === TILE_TELEOUT && col.teleNumberAtIndex(b) === n) said.set(n, col.teleOutsFor(n).length);
  }
  const parts = [...said].sort((x, y) => x[0] - y[0]).map(([n, c]) => `teleporter ${n}: ${c} exits`);
  if (checkIns > 0) parts.push(`${checkIns} check-in${checkIns > 1 ? "s" : ""} to a checkpoint with several exits`);
  return parts.join(", ");
}

export function raceCourseOf(col: Collision, mode: "strict" | "fallback" = "strict", opts: { rounds?: number; cpMaxCells?: number; liftMaxCells?: number; flags?: Partial<CourseFlags> } = {}): RaceCourse | Why {

  if ((opts.flags?.wideLast === true || opts.flags?.firstExitLast === true) && opts.flags.wide !== true) {
    const { wideLast, firstExitLast, ...rest } = opts.flags;
    const first = raceCourseOf(col, mode, { ...opts, flags: rest });
    if (!("why" in first)) return first;
    for (const firstExit of [...(wideLast === true ? [false] : []), ...(firstExitLast === true ? [true] : [])]) {
      const wide = raceCourseOf(col, mode, { ...opts, flags: { ...rest, wide: true, firstExit } });
      if ("why" in wide) continue;
      const random = firstExit ? randomExitsOn(col, wide.course) : "";
      wide.course.liftNote = `no course by the default rules (${first.why}): the course with the wide rules${firstExit ? ` and the first exit${random !== "" ? ` (${random}: the server picks the exit at random)` : ""}` : ""}${wide.course.liftNote !== undefined ? `; ${wide.course.liftNote}` : ""}`;
      return wide;
    }
    return first;
  }

  if (opts.flags?.finishTeleLast === true && opts.flags.finishTele !== true) {
    const { finishTeleLast: _, ...rest } = opts.flags;
    const first = raceCourseOf(col, mode, { ...opts, flags: rest });
    if (!("why" in first) || !finishTeleOn(col)) return first;
    const tele = raceCourseOf(col, mode, { ...opts, flags: { ...rest, finishTele: true } });
    if ("why" in tele) return first;
    tele.course.liftNote = `no course without the finish teleporter (${first.why}): the course with it${tele.course.liftNote !== undefined ? `; ${tele.course.liftNote}` : ""}`;
    return tele;
  }

  const liftCap = opts.liftMaxCells ?? RACE_LIFT_MAX_CELLS;
  if (opts.flags?.lift === true && col.width * col.height * THAW_STATES * 2 * (RACE_LIFT_AIR_ROWS + 2) > liftCap) {
    const plain = raceCourseOf(col, mode, { ...opts, flags: { ...opts.flags, lift: false } });
    if (!("why" in plain)) plain.course.liftNote = `the lift rule's ${col.width * col.height * THAW_STATES * 2 * (RACE_LIFT_AIR_ROWS + 2)} states are over its cap of ${liftCap}: the course without it${plain.course.liftNote !== undefined ? `; ${plain.course.liftNote}` : ""}`;
    return plain;
  }
  const made = raceCourseOver(col, mode, opts);
  if (!("why" in made)) return made;
  if (opts.flags?.lift === true) {

    if (opts.flags.doors === true || opts.flags.timeCps === true || (opts.flags.touch ?? []).length > 0) {
      const lax = raceCourseOver(col, mode, { ...opts, lax: true });
      if (!("why" in lax)) return lax;
    }
    const plain = raceCourseOf(col, mode, { ...opts, flags: { ...opts.flags, lift: false } });
    if (!("why" in plain)) plain.course.liftNote = `no course with the lift rule (${made.why}): the course without it${plain.course.liftNote !== undefined ? `; ${plain.course.liftNote}` : ""}`;
    return plain;
  }

  if (opts.flags?.looseFalls === true) {
    const plain = raceCourseOver(col, mode, { ...opts, flags: { ...opts.flags, looseFalls: false } });
    if (!("why" in plain)) plain.course.liftNote = `no course with the frozen fall (${made.why}): the course without it`;
    return plain;
  }
  return made;
}

function raceCourseOver(col: Collision, mode: "strict" | "fallback", opts: { rounds?: number; cpMaxCells?: number; flags?: Partial<CourseFlags>; lax?: boolean }): RaceCourse | Why {
  const rounds = opts.rounds ?? RACE_ROLLOUT_ROUNDS;
  const cap = opts.cpMaxCells ?? RACE_CP_MAX_CELLS;
  const flags: CourseFlags = {
    stoppers: opts.flags?.stoppers ?? RACE_COURSE_FLAGS.stoppers,
    speedups: opts.flags?.speedups ?? RACE_COURSE_FLAGS.speedups,
    deepLast: opts.flags?.deepLast ?? RACE_COURSE_FLAGS.deepLast,
    struckLast: opts.flags?.struckLast ?? RACE_COURSE_FLAGS.struckLast,
    timeCps: opts.flags?.timeCps ?? RACE_COURSE_FLAGS.timeCps,
    doors: opts.flags?.doors ?? RACE_COURSE_FLAGS.doors,
    finishTele: opts.flags?.finishTele ?? RACE_COURSE_FLAGS.finishTele,
    ...(opts.flags?.avoid !== undefined ? { avoid: opts.flags.avoid } : {}),
    ...(opts.flags?.noClimb !== undefined ? { noClimb: opts.flags.noClimb } : {}),
    ...(opts.flags?.timedV !== undefined ? { timedV: opts.flags.timedV } : {}),
    ...(opts.flags?.looseFalls === true ? { looseFalls: true } : {}),
    ...(opts.flags?.lift === true ? { lift: true } : {}),
    ...(opts.flags?.touch !== undefined && opts.flags.touch.length > 0 ? { touch: opts.flags.touch } : {}),
    ...(opts.flags?.wide === true ? { wide: true, ...(opts.flags.firstExit === true ? { firstExit: true } : {}) } : {}),
  };

  const lastResorts: (() => Built | Why)[] = [];
  const tables = stepTablesOf(col, flags);

  if (flags.lift === true) {
    const own = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
    own.addTee(0, { x: 0, y: 0 });
    tables.lift = liftTableOf(col, tables, own);
    if (opts.lax === true) tables.liftLax = true;
  }
  const sim = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
  sim.addTee(0, { x: 0, y: 0 });

  const make = (cp: boolean, looseTele: boolean, keep?: (bans: Bans) => void, legsOnly = false): RaceCourse | Why => {
    const bans: Bans = { jumps: new Set(), loose: new Set() };
    keep?.(bans);
    const checked = new Map<string, boolean>();
    const t = legsOnly ? { ...tables, legsOnly: true } : tables;
    const settle = (combined: boolean): Built | { why: string } => {
      for (let round = 0; round < rounds; round++) {
        const built = courseWith(col, combined, bans, false, cp, cap, looseTele, t);
        if ("why" in built) return built;
        if (!strikeOut(col, sim, built, bans, checked)) return built;
      }

      const last = courseWith(col, combined, bans, false, cp, cap, looseTele, t);
      if ("why" in last) return last;
      return strikeOut(col, sim, last, bans, checked) ? { why: "the rollout did not settle" } : last;
    };

    const strict = looseTele && !cp ? { why: "no strict way" } : settle(false);
    if (mode === "strict" || !("why" in strict)) return strict;
    const combined = settle(true);
    if (!("why" in combined)) return combined;

    const pricedOf = (): Built | Why => courseWith(col, true, bans, true, cp, cap, looseTele, t);
    if (flags.struckLast) {
      lastResorts.push(pricedOf);
      return combined;
    }
    const priced = pricedOf();
    return "why" in priced ? combined : priced;
  };

  if (mode === "fallback" && (flags.timeCps || flags.doors || tables.touch !== undefined)) {
    const legs = make(false, false, undefined, true);
    if (!("why" in legs)) return legs;
  }
  let plainBans: Bans | null = null;
  const plain = make(false, false, (b) => {
    plainBans = b;
  });
  if (!("why" in plain)) return plain;

  let lands: RaceCourse | Why | null = null;
  if (mode === "fallback") {
    lands = make(false, true);
    if (!("why" in lands)) return lands;
  }

  const through = make(true, true);
  if (!("why" in through)) return through;

  for (const pricedOf of lastResorts) {
    const priced = pricedOf();
    if (!("why" in priced)) return priced;
  }

  const struckBy = plainBans as Bans | null;
  if (mode === "fallback" && flags.deepLast && struckBy !== null) {
    const kinds = raceKinds(col);
    const deepTiles: number[] = [];
    for (let i = 0; i < kinds.length; i++) {
      const c = centreOf(col, i);
      if (col.isDeepFreeze(c.x, c.y) && isDeadFreeze(col, kinds, i, true)) deepTiles.push(i);
    }
    if (deepTiles.length > 0) {
      const deepCourse = courseWith(col, true, { jumps: struckBy.jumps, loose: new Set([...struckBy.loose, ...deepTiles]) }, true, false, cap, false, tables, true);
      if (!("why" in deepCourse)) return deepCourse;
    }
  }

  if (through.why.startsWith(RACE_CP_CAP_WHY)) return through;
  if (plain.detail === undefined) return plain;

  const byDetail = new Map<string, { graphs: string[]; brief: string }>();
  for (const r of [plain, lands, through]) {
    if (r === null || !("why" in r) || r.detail === undefined || r.graph === undefined) continue;
    const had = byDetail.get(r.detail);
    if (had === undefined) byDetail.set(r.detail, { graphs: [r.graph], brief: r.brief ?? "" });
    else had.graphs.push(r.graph);
  }

  const said = [...byDetail].map(([detail, { graphs, brief }], k) => `${graphs.join(", ").replace(/, ([^,]*)$/, " and $1")} graph${graphs.length > 1 ? "s" : ""}: ${k === 0 ? detail : brief}`);
  return { why: `${RACE_NO_WAY_WHY} (${said.join("; ")})` };
}

function pushIndices(length: number, taken: readonly { jp: Jump; at: number }[]): Uint8Array | null {
  let out: Uint8Array | null = null;
  for (const { jp, at } of taken) {
    if (jp.push !== true) continue;
    out ??= new Uint8Array(length);
    for (let k = at; k < at + jp.via.length && k < length; k++) out[k] = 1;
  }
  return out;
}

export function rolloutLayerTag(course: Course, cost: Float64Array): string {
  const vias = course.vias;
  const legTag = (l: number): string => (vias === undefined ? `${l}` : `${vias.slice(0, l).map((w) => w.door ?? "c").join(",")}>${vias.slice(l).map((w) => w.tiles[0]).join(",")}`);
  const a = (course.toFinishByCheck ?? []).indexOf(cost);
  const states = course.checkStates ?? [];
  if (a >= 0) return `after${legTag(states[a])}${states.indexOf(states[a]) !== a ? "|fly" : ""}`;
  const before = (course.toFinishBeforeByCheck ?? []).indexOf(cost);
  if (before >= 0) return `before${legTag(states[before])}${states.indexOf(states[before]) !== before ? "|fly" : ""}`;
  return cost === course.toFinish ? "after" : "before";
}

function strikeOut(col: Collision, sim: SimWorld, b: Built, bans: Bans, checked: Map<string, boolean>): boolean {
  const path = b.course.path;
  const W = col.width;
  const inPush = pushIndices(path.length, b.taken);
  let any = false;

  const layerAt = (idx: number): number => b.course.checkAt?.[idx] ?? -1;
  const costAt = (idx: number): Float64Array => {
    const l = layerAt(idx);
    if (b.course.toFinishBefore !== undefined && idx <= b.course.startLine) return l < 0 ? b.course.toFinishBefore : ((b.course.toFinishBeforeByCheck as (Float64Array | undefined)[])[l] as Float64Array);
    return l < 0 ? b.course.toFinish : (b.course.toFinishByCheck as Float64Array[])[l];
  };
  const tagOf = (cost: Float64Array): string => rolloutLayerTag(b.course, cost);
  const holds = (c: Crossing, cost: Float64Array): boolean => {
    const key = `${c.first}|${c.last}|${c.before}|${c.dx},${c.dy}|${c.still === true ? "still|" : ""}${c.into ?? ""}|${c.checkpoint ?? ""}|${tagOf(cost)}`;
    let v = checked.get(key);
    if (v === undefined) {
      v = crossingThaws(col, sim, c, false, cost) || crossingThaws(col, sim, c, true, cost);
      checked.set(key, v);
    }
    return v;
  };
  for (const { from, jp, at } of b.taken) {
    if (jp.dir === 0) continue;
    const tiles = jp.via.slice(0, jp.frozen);
    const c: Crossing = { tiles: new Set(tiles), first: tiles[0], last: tiles[tiles.length - 1], before: from, dx: jp.dir, dy: 0, ...(b.course.checkAt !== undefined ? { checkpoint: restCheckpoint(col, b.course, at) } : {}) };

    if (!holds(c, costAt(b.course.checkAt === undefined ? path.indexOf(c.first) : at))) {
      bans.jumps.add(`${from}>${jp.to}`);
      any = true;
    }
  }
  for (let k = 0; k < path.length; k++) {
    if (b.loose[path[k]] !== 1 || (inPush !== null && inPush[k] === 1)) continue;
    let end = k;
    while (end + 1 < path.length && b.loose[path[end + 1]] === 1 && (inPush === null || inPush[end + 1] === 0)) end++;

    const exit = b.course.teles.includes(k);
    const prev = exit ? path[k] : path[Math.max(0, k - 1)];
    const next = path[Math.min(path.length - 1, end + 1)];
    const dx = (next % W) - (prev % W);
    const dy = Math.floor(next / W) - Math.floor(prev / W);
    const entranceType = exit ? col.teleTypeAtIndex(path[k - 1]) : 0;
    const evil = entranceType === TILE_TELECHECKINEVIL || entranceType === TILE_TELEINEVIL;
    const crossing: Crossing = { tiles: new Set(path.slice(k, end + 1)), first: path[k], last: path[end], before: exit ? -1 : k > 0 ? path[k - 1] : -1, dx, dy, ...(evil ? { still: true as const } : {}), ...(b.course.teles.includes(end + 2) ? { into: path[end + 2] } : {}), ...(b.course.checkAt !== undefined ? { checkpoint: restCheckpoint(col, b.course, k) } : {}) };
    const cost = costAt(k);
    if (!holds(crossing, cost)) {
      for (const i of crossing.tiles) bans.loose.add(i);
      any = true;

      if (crossing.tiles.size === 1) {
        const sx = Math.abs(dx) * 2 >= Math.abs(dy) ? Math.sign(dx) : 0;
        const sy = Math.abs(dy) * 2 >= Math.abs(dx) ? Math.sign(dy) : 0;
        const t0 = path[k];
        const x0 = t0 % W;
        const y0 = Math.floor(t0 / W);

        const tried = new Set<number>([t0]);
        const tryTile = (x: number, y: number): void => {
          if (x < 0 || y < 0 || x >= W || y >= col.height) return;
          const t = y * W + x;
          if (tried.has(t)) return;
          tried.add(t);
          if (b.loose[t] !== 1 || bans.loose.has(t)) return;
          const nx = x - sx;
          const ny = y - sy;
          const before = nx >= 0 && ny >= 0 && nx < W && ny < col.height ? ny * W + nx : -1;
          if (!holds({ tiles: new Set([t]), first: t, last: t, before, dx, dy }, cost)) {
            bans.loose.add(t);
            any = true;
          }
        };
        for (let oy = -RACE_SCAN_TILES; oy <= RACE_SCAN_TILES; oy++) for (let ox = -RACE_SCAN_TILES; ox <= RACE_SCAN_TILES; ox++) if (ox !== 0 || oy !== 0) tryTile(x0 + ox, y0 + oy);
        const along = (Math.abs(dx) >= Math.abs(dy) ? [[0, 1]] : []).concat(Math.abs(dy) >= Math.abs(dx) ? [[1, 0]] : []);
        for (const [ax, ay] of along) {
          for (const sign of [-1, 1]) {
            for (let step = 1; step <= RACE_BAR_SCAN_TILES; step++) {
              const x = x0 + sign * step * ax;
              const y = y0 + sign * step * ay;
              if (x < 0 || y < 0 || x >= W || y >= col.height || b.loose[y * W + x] !== 1) break;
              tryTile(x, y);
            }
          }
        }
      }
    }
    k = end;
  }
  return any;
}

type Scratch = { dist: ArrayBuffer | null; prev: ArrayBuffer | null };
type Detachable = ArrayBuffer & { transfer(length?: number): ArrayBuffer };

function scratchBuffer(s: Scratch, key: "dist" | "prev", bytes: number): ArrayBuffer {
  const b = s[key];
  if (b !== null && b.byteLength >= bytes) return b;

  const grown = b === null ? new ArrayBuffer(bytes) : (b as Detachable).transfer(bytes);
  s[key] = grown;
  return grown;
}

function scratchFree(s: Scratch, key: "dist" | "prev"): void {
  const b = s[key];
  s[key] = null;
  if (b !== null) (b as Detachable).transfer(0);
}

function courseWith(col: Collision, combined: boolean, bans: Bans, priced: boolean, checkpoints: boolean, cap: number, looseTele: boolean, tables: StepTables, deep = false): Built | Why {
  const scratch: Scratch = { dist: null, prev: null };
  try {
    return courseOver(col, combined, bans, priced, checkpoints, cap, looseTele, tables, deep, scratch);
  } finally {
    scratchFree(scratch, "dist");
    scratchFree(scratch, "prev");
  }
}

function launchSpeed(col: Collision, i: number, s: { force: number; maxSpeed: number; type: number }): number {
  if (s.type === TILE_SPEED_BOOST_OLD) {
    if (s.maxSpeed === 0) return Infinity;
    return s.force === 255 ? Math.trunc(s.maxSpeed / 5) : Math.max(s.maxSpeed, 5) / 5;
  }
  if (s.type === TILE_SPEED_BOOST) {
    if (s.maxSpeed > 0) return s.maxSpeed / 5;
    const c = centreOf(col, i);
    const t = col.tuningOfZone(col.tuneZoneAt(c));
    return Math.max(t.velrampRange / (50 * Math.log(Math.max(t.velrampCurvature, 1.01))), t.velrampStart / 50);
  }
  return 0;
}

function courseOver(col: Collision, combined: boolean, bans: Bans, priced: boolean, checkpoints: boolean, cap: number, looseTele: boolean, tables: StepTables, deep: boolean, scratch: Scratch): Built | Why {
  const W = col.width;
  const H = col.height;

  const strict = raceKinds(col);

  const deadIn = new Uint8Array(tables.wide === true ? strict.length : 0);
  if (tables.wide === true && col.teleType !== undefined && col.teleNumber !== undefined) {
    for (let i = 0; i < strict.length; i++) {
      const tt = col.teleType[i];
      if ((tt !== TILE_TELEIN && tt !== TILE_TELEINEVIL) || col.teleNumber[i] === 0 || col.teleOutsFor(col.teleNumber[i]).length > 0) continue;
      const c = centreOf(col, i);
      if (col.isSolid(c.x, c.y) || col.isDeath(c.x, c.y) || col.isAnyFreeze(c.x, c.y)) continue;
      strict[i] = CELL_FREE;
      deadIn[i] = 1;
    }
  }

  if (tables.avoid !== undefined) for (const i of tables.avoid) strict[i] = CELL_BLOCKED;

  const firstExit = tables.firstExit === true;
  const exits = teleExits(col, strict, undefined, false, firstExit);

  const firstOuts: Set<number> | null = firstExit ? new Set() : null;
  if (firstOuts !== null) {
    const sure = teleExits(col, strict);
    for (let i = 0; i < strict.length; i++) if (exits[i] >= 0 && sure[i] < 0) firstOuts.add(exits[i]);
  }

  const finTeleIn = tables.finishTele === true ? new Uint8Array(strict.length) : null;
  if (finTeleIn !== null) finishTeleExits(col, strict, exits, finTeleIn);
  const entrances = strict.slice();
  const viaFreeze = new Uint8Array(strict.length);
  for (let i = 0; i < strict.length; i++) {

    if (strict[i] === CELL_TELE && exits[i] < 0) strict[i] = CELL_BLOCKED;
  }

  if (combined && looseTele) {
    const mask = new Uint8Array(strict.length);

    for (let i = 0; i < strict.length; i++) if (((!bans.loose.has(i) || priced) && isDeadFreeze(col, strict, i)) || (tables.wide === true && strict[i] === CELL_THAW)) mask[i] = 1;
    const wider = teleExits(col, entrances, mask, false, firstExit);

    const widerSure = firstOuts !== null ? teleExits(col, entrances, mask) : null;
    for (let i = 0; i < strict.length; i++) {
      if (firstOuts !== null && widerSure !== null && wider[i] >= 0) {
        if (widerSure[i] >= 0) firstOuts.delete(wider[i]);
        else firstOuts.add(wider[i]);
      }
      if (exits[i] >= 0 || wider[i] < 0) continue;
      exits[i] = wider[i];

      const c = centreOf(col, i);
      if (col.isAnyFreeze(c.x, c.y)) viaFreeze[i] = 1;
      if (strict[i] === CELL_BLOCKED && entrances[i] === CELL_TELE) strict[i] = CELL_TELE;
    }
  }
  const jumps = jumpsOf(col, strict);

  const stopped = (from: number, jp: Jump): boolean => {
    if (!tables.anyStop) return false;
    let a = from;
    for (const b of [...jp.via, jp.to]) {
      const dx = (b % W) - (a % W);
      const dy = Math.floor(b / W) - Math.floor(a / W);
      if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && stepForbidden(tables, W, a, b, dx, dy)) return true;
      a = b;
    }
    return false;
  };
  for (const [from, list] of jumps) {

    const kept: Jump[] = [];
    for (const jp of list) {
      if (stopped(from, jp)) continue;
      if (!bans.jumps.has(`${from}>${jp.to}`)) kept.push(jp);
      else if (priced) kept.push({ ...jp, cost: jp.cost + jp.frozen * RACE_STRUCK_COST, struck: true });
    }
    if (kept.length === 0) jumps.delete(from);
    else jumps.set(from, kept);
  }

  if (tables.lift !== undefined && tables.lift.pushes.length > 0) {
    const avoided = new Set(tables.avoid ?? []);
    for (const p of tables.lift.pushes) {
      if (strict[p.from] !== CELL_FREE || strict[p.to] === CELL_BLOCKED || avoided.has(p.to) || p.via.some((t) => avoided.has(t))) continue;
      let l = jumps.get(p.from);
      if (l === undefined) jumps.set(p.from, (l = []));
      l.push({ to: p.to, via: p.via, cost: p.via.length + 1, frozen: 0, dir: 0, push: true, ...(p.fly === true ? { fly: true as const } : {}), ...(p.spent === true ? { spent: true as const } : {}) });
    }
  }
  const kinds = strict.slice();
  const loose = new Uint8Array(W * H);

  const struckTile = new Uint8Array(W * H);

  const deepTile = new Uint8Array(W * H);
  if (combined) {
    for (let i = 0; i < kinds.length; i++) {
      const banned = bans.loose.has(i);
      if ((!banned || priced) && isDeadFreeze(col, strict, i, deep)) {
        loose[i] = 1;
        kinds[i] = CELL_THAW;
        if (banned) struckTile[i] = 1;
        if (deep && banned) {
          const c = centreOf(col, i);
          if (col.isDeepFreeze(c.x, c.y)) deepTile[i] = 1;
        }
      }
    }
  }

  const clear = clearance(strict, W, H);
  const support = supportOf(col);
  const allSpawns = tilesOf(col, SPAWN_TILES);
  const allStarts = tilesOf(col, [TILE_START]);
  const allFinish = tilesOf(col, [TILE_FINISH]);
  const isCheckIn = (i: number): boolean => col.teleNumber !== undefined && col.teleNumber[i] !== 0 && (col.teleTypeAtIndex(i) === TILE_TELECHECKIN || col.teleTypeAtIndex(i) === TILE_TELECHECKINEVIL);
  let sources = allSpawns.filter((i) => kinds[i] !== CELL_BLOCKED);

  const avoided = tables.avoid === undefined ? null : new Set(tables.avoid);
  const walledTele = (i: number): boolean => col.teleNumber !== undefined && col.teleNumber[i] !== 0 && (col.teleTypeAtIndex(i) === TILE_TELEINEVIL || isCheckIn(i)) && !(deadIn.length > 0 && deadIn[i] === 1);
  const onTele = (i: number): boolean => kinds[i] === CELL_BLOCKED && (avoided === null || !avoided.has(i)) && (exits[i] >= 0 || (checkpoints && isCheckIn(i)));
  const standStarts = allStarts.filter((i) => kinds[i] !== CELL_BLOCKED);
  const teleStart = allStarts.length > 0 && allStarts.every(walledTele);
  const startTiles = teleStart ? allStarts.filter(onTele) : standStarts;
  if (sources.length === 0) sources = standStarts;
  const teleFinish = allFinish.length > 0 && allFinish.every(walledTele);

  const finEnd = new Uint8Array(teleFinish ? W * H : 0);
  if (teleFinish) {
    for (const i of allFinish) {
      const c = centreOf(col, i);
      if (kinds[i] === CELL_BLOCKED && exits[i] < 0 && col.teleTypeAtIndex(i) === TILE_TELEINEVIL && !col.isSolid(c.x, c.y) && !col.isDeath(c.x, c.y) && (avoided === null || !avoided.has(i))) finEnd[i] = 1;
    }
  }
  const finish = new Set(teleFinish ? allFinish.filter((i) => onTele(i) || finEnd[i] === 1) : allFinish.filter((i) => kinds[i] !== CELL_BLOCKED));

  const graph = checkpoints ? "check-in" : looseTele ? "teleporter" : "plain";
  const countOf = (tiles: readonly number[]): string => `${tiles.length} tiles, ${tiles.filter((i) => kinds[i] === CELL_BLOCKED).length} walls, ${tiles.filter((i) => col.teleNumber !== undefined && col.teleNumber[i] !== 0 && col.teleTypeAtIndex(i) !== 0).length} on teleporters`;
  if (sources.length === 0) return { why: `no spawn or start tile a tee can stand on (${graph} graph: spawn ${countOf(allSpawns)}; start ${countOf(allStarts)})` };
  if (finish.size === 0) return { why: `no finish tile a tee can reach (${graph} graph: finish ${countOf(allFinish)})` };
  if (startTiles.length === 0) return { why: `no start line (${graph} graph: start ${countOf(allStarts)})` };
  const isStart = new Uint8Array(W * H);
  for (const i of startTiles) isStart[i] = 1;
  const server = serverSpawnOf(col);
  const attempts: number[][] = server >= 0 && kinds[server] !== CELL_BLOCKED && sources.length > 1 ? [[server], sources] : [sources];

  const { speedX, speedY, anySpeed } = tables;

  const looseFalls = tables.looseFalls === true;
  const pushed = new Uint8Array(looseFalls ? W * H : 0);
  if (looseFalls && anySpeed) {
    for (let i = 0; i < W * H; i++) {

      if (!(speedY[i] < -0.5)) continue;
      const sp = col.speedupAt(i);
      const rows = Math.min(RACE_FALLS_LIFT_TILES, Math.ceil(riseOf(2 * (sp === null ? 0 : sp.force) * -speedY[i]) / TILE));
      for (let k = 0, t = i; k <= rows && t >= 0 && kinds[t] !== CELL_BLOCKED; k++, t -= W) pushed[t] = 1;
    }
  }
  const noClimb = tables.noClimb;

  const ninjaStops = tables.ninjaStops === true;
  const forbidden = (i: number, j: number, ox: number, oy: number): boolean => (!ninjaStops && stepForbidden(tables, W, i, j, ox, oy)) || (oy < 0 && ((looseFalls && loose[i] === 1 && pushed[i] !== 1) || (noClimb !== undefined && noClimb[i] === 1)));

  const lift = tables.lift;
  const AIR = lift === undefined ? 0 : RACE_LIFT_AIR_ROWS;
  const FLY = AIR + 1;
  const A = lift === undefined ? 1 : AIR + 2;

  let liftLax = false;

  const offFly = new Set<Jump>();
  if (lift !== undefined) for (const list of jumps.values()) for (const jp of list) if (jp.via.some((t) => lift.fly[t] < 0)) offFly.add(jp);
  const rules = lift === undefined ? null : liftRulesOf(lift, () => liftLax, offFly);
  const airLand = (j: number, b: number): number => (rules as LiftRules).airLand(j, b);
  const airStep = (i: number, j: number, a: number, ox: number, oy: number): number => (rules as LiftRules).airStep(i, j, a, ox, oy);
  const airJump = (j: number, a: number, jp: Jump): number => (rules as LiftRules).airJump(j, a, jp);
  const landMask = (j: number, a2: number): number => (rules as LiftRules).landMask(j, a2);
  const stepFromMask = (i: number, ox: number, oy: number, m: number): number => (rules as LiftRules).stepFromMask(i, ox, oy, m);
  const jumpFromMask = (m: number, jp: Jump): number => (rules as LiftRules).jumpFromMask(m, jp);

  const entryCost = raceFreezeEntryCostOf(col);
  const entryTicks = raceFreezeEntryTicksOf(col);

  const stepCost = (i: number, j: number, len: number, ox = 0, oy = 0): number => {
    let base = len * (1 + CLEAR_WEIGHT * (CLEAR_MAX - clear[j]) + (support[j] === 0 ? BARE_WEIGHT : 0));
    if (anySpeed && len > 0 && (speedX[j] !== 0 || speedY[j] !== 0) && (ox * speedX[j] + oy * speedY[j]) / len < RACE_SPEEDUP_AGAINST) base += RACE_SPEEDUP_COST;
    if (ninjaStops && len > 0 && stepForbidden(tables, W, i, j, ox, oy)) base += RACE_NINJA_STOP_COST;
    if (loose[j] === 1) return base + entryCost + RACE_FREEZE_TILE_COST + (struckTile[j] === 1 ? RACE_STRUCK_COST : 0) + (deepTile[j] === 1 ? RACE_DEEP_COST : 0);
    if (strict[j] === CELL_THAW) return base + RACE_FREEZE_TILE_COST + (strict[i] === CELL_THAW ? 0 : entryCost);
    return base;
  };

  const exitPrice = (i: number, e: number): number => (loose[e] === 1 ? stepCost(i, e, 0) : viaFreeze[i] === 1 ? entryCost + RACE_FREEZE_TILE_COST : 0);
  const touch = thawTouch(col);
  const fallU = unfreezeBelowOf(col);

  const thaw = (i: number, j: number, s: number): number => thawStep(strict, touch, fallU, W, i, j, s);

  const jumpState = (cp: CheckpointGraph, c: number, jp: Jump): number => {
    let q = c;
    for (const t of jp.via) q = stateAfter(cp, q, t);
    return stateAfter(cp, q, jp.to);
  };

  const cells = (cp: CheckpointGraph | null, directed: boolean): number => W * H * (cp === null ? 1 : cp.states) * (directed ? THAW_STATES : 1) * 2 * A;

  const layer: CheckpointGraph | null = checkpoints ? checkpointGraph(col, strict, loose, tables.wide === true ? { frozenIn: true, softSet: true, thawOut: true, firstExit } : undefined) : null;

  if (firstOuts !== null && layer !== null) {
    const sure = checkpointGraph(col, strict, loose, { frozenIn: true, softSet: true, thawOut: true });
    for (let s = 1; s < layer.exitOf.length; s++) if (sure === null || !sure.exitOf.includes(layer.exitOf[s])) firstOuts.add(layer.exitOf[s]);
  }

  const inPrice = (i: number): number => {
    if (tables.wide !== true) return 0;
    const c = centreOf(col, i);
    return col.isAnyFreeze(c.x, c.y) ? entryCost + RACE_FREEZE_TILE_COST : 0;
  };
  if (checkpoints && layer === null) return { why: "no checkpoint teleporter a course can use" };
  if (layer !== null && cells(layer, false) > cap) return { why: `${RACE_CP_CAP_WHY} of ${cap} states (${W * H} tiles x ${layer.states} checkpoint states x 2 for the start bit = ${cells(layer, false)}; ${layer.checkIns.length} check-in tiles)` };

  const useLegs = !checkpoints && (tables.timeCps === true || tables.doors === true || tables.touch !== undefined);
  let doorWall: Uint8Array | null = null;
  const doorOf = new Int16Array(useLegs && tables.doors === true && col.hasDoors ? W * H : 0).fill(-1);
  const doorCells = new Map<number, number[]>();
  const openers = new Map<number, number[]>();

  const closers = new Map<number, number[]>();

  const openDelay = new Map<number, number>();
  const holdSkipped = new Set<number>();
  for (let i = 0; i < doorOf.length; i++) {
    const n = col.doorNumberAt(i);
    if (n < 0) continue;
    const c = centreOf(col, i);
    if (col.isSolid(c.x, c.y)) continue;
    doorOf[i] = n;
    let l = doorCells.get(n);
    if (l === undefined) doorCells.set(n, (l = []));
    l.push(i);
  }
  const openAtStart = [...doorCells.keys()].filter((n) => !col.switchActiveByDefault(n));
  for (let i = 0; i < doorOf.length && doorCells.size > 0; i++) {
    const ty = col.getSwitchType(i);
    const n = col.getSwitchNumber(i);

    if (n <= 0 || !doorCells.has(n) || kinds[i] === CELL_BLOCKED || doorOf[i] >= 0) continue;
    const into = ty === TILE_SWITCHCLOSE || ty === TILE_SWITCHTIMEDCLOSE ? openers : ty === TILE_SWITCHOPEN || ty === TILE_SWITCHTIMEDOPEN ? closers : null;
    if (into === null) continue;
    if (ty === TILE_SWITCHTIMEDCLOSE) {
      const delay = col.getSwitchDelay(i);
      if (delay === 0) {
        holdSkipped.add(n);
        continue;
      }
      openDelay.set(i, delay * SERVER_TICK_SPEED);
    }
    let l = into.get(n);
    if (l === undefined) into.set(n, (l = []));
    l.push(i);
  }

  const wallsMade = new Map<string, Uint8Array | null>();
  const setDoors = (open: ReadonlySet<number> | null, noFinish = false): void => {
    doorWall = null;
    if ((open === null || doorCells.size === 0) && !noFinish) return;
    const key = `${open === null ? "all" : [...open].sort((x, y) => x - y).join(",")}|${noFinish ? 1 : 0}`;
    const kept = wallsMade.get(key);
    if (kept !== undefined) {
      doorWall = kept;
      return;
    }
    const wall = new Uint8Array(W * H);
    let any = false;
    if (open !== null) {
      for (const [n, list] of doorCells) {
        for (const i of open.has(n) ? (closers.get(n) ?? []) : list) {
          wall[i] = 1;
          any = true;
        }
      }
    }
    if (noFinish) {
      for (const i of finish) wall[i] = 1;
      any = true;
    }
    if (any) doorWall = wall;
    wallsMade.set(key, doorWall);
  };

  const jumpThroughDoor = (jp: Jump): boolean => doorWall !== null && (doorWall[jp.to] === 1 || jp.via.some((t) => (doorWall as Uint8Array)[t] === 1));

  const forward = (from: readonly number[], directed: boolean, cp: CheckpointGraph | null, leg?: { target: ReadonlySet<number>; needStarted: boolean; begun: number; air?: number }): { end: number; prev: Int32Array; dist?: Float64Array; S: number; C: number } => {
    const S = (directed ? THAW_STATES : 1) * A;
    const C = cp === null ? 1 : cp.states;
    const n = W * H * C * S * 2;
    const dist = new Float64Array(scratchBuffer(scratch, "dist", n * 8), 0, n).fill(Infinity);
    const prev = new Int32Array(scratchBuffer(scratch, "prev", n * 4), 0, n).fill(-1);
    const heap = new Heap();
    for (const s of from) {
      const v = (s * C * S + (leg?.air ?? 0)) * 2 + (leg === undefined ? isStart[s] : leg.begun | isStart[s]);
      dist[v] = 0;
      heap.push(0, v);
    }
    let end = -1;
    while (heap.size > 0) {
      const v = heap.pop();
      const d = heap.lastKey;
      if (d > dist[v]) continue;
      const started = v & 1;
      const r = v >> 1;
      const s = r % S;
      const q = (r - s) / S;
      const c = q % C;
      const i = (q - c) / C;

      const a = s % A;
      const sT = (s - a) / A;
      if (leg === undefined ? started === 1 && finish.has(i) : (started === 1 || !leg.needStarted) && leg.target.has(i)) {
        end = v;
        break;
      }

      if (finEnd.length > 0 && finEnd[i] === 1) continue;

      const relax = (j: number, cost: number, s2: number, c2: number, over = 0): void => {
        const u = ((j * C + c2) * S + s2) * 2 + (started | isStart[j] | over);
        if (d + cost < dist[u]) {
          dist[u] = d + cost;
          prev[u] = v;
          heap.push(d + cost, u);
        }
      };

      const next = (j: number, cost: number, aj: number): void => {
        if (aj < 0) return;
        const s2 = directed ? thaw(i, j, sT) : 0;
        if (s2 >= 0) relax(j, cost, s2 * A + aj, cp === null ? c : stateAfter(cp, c, j));
      };
      if (exits[i] >= 0) {

        if (finTeleIn !== null && finTeleIn[i] === 1 && (started === 0 || (doorWall !== null && doorWall[exits[i]] === 1))) continue;
        next(exits[i], 1 + exitPrice(i, exits[i]), A === 1 ? 0 : airLand(exits[i], a));
        continue;
      }

      if (cp !== null && cp.checkIn[i] === 1) {

        if (cp.exitOf[c] >= 0) next(cp.exitOf[c], 1 + stepCost(i, cp.exitOf[c], 0) + inPrice(i), A === 1 ? 0 : airLand(cp.exitOf[c], a));
        continue;
      }

      if (sT === 0) {
        for (const jp of jumps.get(i) ?? []) {
          if (doorWall !== null && jumpThroughDoor(jp)) continue;
          const aj = A === 1 ? 0 : airJump(jp.to, a, jp);
          if (aj >= 0) relax(jp.to, jp.cost, aj, cp === null ? c : jumpState(cp, c, jp), jp.push === true && jp.via.some((t) => isStart[t] === 1) ? 1 : 0);
        }
      }
      const x = i % W;
      const y = (i - x) / W;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          if (ox === 0 && oy === 0) continue;
          const nx = x + ox;
          const ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx;
          if (kinds[j] === CELL_BLOCKED && exits[j] < 0 && !(cp !== null && cp.checkIn[j] === 1 && cp.exitOf[c] >= 0) && !(finEnd.length > 0 && finEnd[j] === 1 && (started | isStart[j]) === 1)) continue;
          if (ox !== 0 && oy !== 0 && (kinds[y * W + nx] === CELL_BLOCKED || kinds[ny * W + x] === CELL_BLOCKED)) continue;

          if (doorWall !== null && (doorWall[j] === 1 || (ox !== 0 && oy !== 0 && (doorWall[y * W + nx] === 1 || doorWall[ny * W + x] === 1)))) continue;
          if (forbidden(i, j, ox, oy)) continue;
          next(j, stepCost(i, j, ox !== 0 && oy !== 0 ? Math.SQRT2 : 1, ox, oy), A === 1 ? 0 : airStep(i, j, a, ox, oy));
        }
      }
    }
    return end < 0 ? { end, prev, dist, S, C } : { end, prev, S, C };
  };

  let taken: { from: number; jp: Jump; at: number }[] = [];

  let jumpAt = new Set<number>();

  let pathStates: number[] = [];

  let pathAirs: number[] = [];
  const pathOf = (end: number, prev: Int32Array, S: number, C: number): number[] => {
    taken = [];
    jumpAt = new Set();
    const states: number[] = [];
    for (let v = end; v >= 0; v = prev[v]) states.push(v >> 1);
    states.reverse();
    const cs = states.map((r) => ((r - (r % S)) / S) % C);
    const tiles = states.map((r, k) => ((r - (r % S)) / S - cs[k]) / C);
    const airs = states.map((r) => (r % S) % A);
    const path: number[] = [tiles[0]];
    pathStates = [cs[0]];
    pathAirs = [airs[0]];
    for (let k = 1; k < tiles.length; k++) {
      const a = tiles[k - 1];
      const b = tiles[k];
      if (exits[a] < 0) {

        const list = jumps.get(a) ?? [];
        const jp = A === 1 ? list.find((q) => q.to === b) : list.filter((q) => q.to === b && airJump(b, airs[k - 1], q) === airs[k]).reduce<Jump | undefined>((best, q) => (best === undefined || q.cost < best.cost ? q : best), undefined);
        if (jp !== undefined) {

          if (jp.push !== true) jumpAt.add(path.length);
          path.push(...jp.via);

          let q = cs[k - 1];
          for (const t of jp.via) {
            if (layer !== null) q = stateAfter(layer, q, t);
            pathStates.push(q);
            pathAirs.push(airs[k - 1]);
          }
          taken.push({ from: a, jp, at: path.length - jp.via.length });
        }
      }
      path.push(b);
      pathStates.push(cs[k]);
      pathAirs.push(airs[k]);
    }
    return path;
  };
  let path: number[] = [];
  let fromServerSpawn = false;
  let directed = false;

  let failed: { dist: Float64Array; S: number; C: number } | null = null;

  type Via = { at: number; cut: number; tiles: number[]; door?: number; delay?: number; passTo?: number };
  type LegPlan = { target: ReadonlySet<number>; needStarted: boolean; open: number[] | null; via: number[] | null; door?: number; lax?: true };
  type Chain = { path: number[]; air: number[]; legLax: boolean[]; taken: { from: number; jp: Jump; at: number }[]; jumpAt: Set<number>; vias: Via[]; legOpen: (number[] | null)[]; plan: LegPlan[]; doorsForced: number[]; cpsLeftOut: number[]; allOpen: boolean };
  type Failed = ReturnType<typeof forward>;
  const cpSets: number[][] = [];
  const cpNums: number[] = [];
  if (useLegs && tables.timeCps === true) {
    const byCp = new Map<number, number[]>();
    for (let i = 0; i < W * H; i++) {
      if (kinds[i] !== CELL_FREE) continue;
      for (const t of [col.tiles[i], front(col, i)]) {
        if (t < TILE_CP_FIRST || t > TILE_CP_LAST) continue;
        let l = byCp.get(t);
        if (l === undefined) byCp.set(t, (l = []));
        if (l[l.length - 1] !== i) l.push(i);
      }
    }
    for (const t of [...byCp.keys()].sort((x, y) => x - y)) {
      cpSets.push(byCp.get(t) as number[]);
      cpNums.push(t);
    }
  }

  if (useLegs) {
    (tables.touch ?? []).forEach((set, k) => {
      const walked = set.filter((i) => kinds[i] !== CELL_BLOCKED && kinds[i] !== CELL_TELE);
      if (walked.length === 0) return;
      cpSets.push(walked);
      cpNums.push(RACE_TOUCH_FIRST + k);
    });
  }
  let vias: Via[] = [];
  let legOpen: (number[] | null)[] = [];

  let legLax: boolean[] = [];
  let failedLeg: { dist: Float64Array; S: number; C: number } | null = null;
  const legSearchesMax = 4 * (cpSets.length + doorCells.size) + 8;

  const maxVias = Math.floor(cap / ((tables.lift !== undefined ? 3 : 2) * W * H)) - 1;
  let legSearches = 0;
  let legsWhy: string | null = null;

  let cpsUnreached: number[] = [];

  const cpsFor = (sources: readonly number[]): number[] => {
    cpsUnreached = [];
    if (cpSets.length === 0) return [];
    let all = cpSets.map((_, k) => k);
    setDoors(null);
    legSearches++;
    const r = forward(sources, false, null);
    if (r.end >= 0) {
      const present = new Set(cpNums);
      const touched = new Set<number>();
      for (const i of pathOf(r.end, r.prev, r.S, r.C)) for (const t of [col.tiles[i], front(col, i)]) if (present.has(t)) touched.add(t);

      const own = cpNums.filter((t) => t < RACE_TOUCH_FIRST).length;
      if (touched.size >= RACE_CPS_ON_WAY * own) {
        all = all.filter((k) => cpNums[k] >= RACE_TOUCH_FIRST);
        if (all.length === 0) return [];
      }
    }
    setDoors(null, true);
    legSearches++;
    const reach = forward(sources, false, null, { target: new Set<number>(), needStarted: false, begun: 0 });
    const dist = reach.dist;
    if (dist === undefined) return all;
    const per = reach.C * reach.S * 2;
    const reached = (i: number): boolean => {
      for (let q = 0; q < per; q++) if (Number.isFinite(dist[i * per + q])) return true;
      return false;
    };
    const kept = all.filter((k) => cpSets[k].some(reached));
    cpsUnreached = all.filter((k) => !kept.includes(k)).map((k) => cpNums[k]);
    return kept;
  };
  const chain = (sources: readonly number[], dir: boolean, fixed: LegPlan[] | null, cps: readonly number[], timedOff: ReadonlySet<number>): Chain | null => {
    const out: Chain = { path: [], air: [], legLax: [], taken: [], jumpAt: new Set(), vias: [], legOpen: [], plan: [], doorsForced: [], cpsLeftOut: [], allOpen: false };
    let cur: readonly number[] = sources;
    let begun = 0;

    let air = 0;

    const legTo = (target: ReadonlySet<number>, needStarted: boolean, open: ReadonlySet<number> | null, via: number[] | null, door?: number, lax = false): { tiles: number[] } | { failed: Failed | null } => {
      if (legsWhy !== null) return { failed: null };
      if (legSearches >= legSearchesMax) {
        legsWhy = `the legs' searches ran past ${legSearchesMax}`;
        return { failed: null };
      }
      if (via !== null && out.vias.length >= maxVias) {
        legsWhy = `more than ${maxVias} waypoints (the checkpoint layer's cap of ${cap} cells)`;
        return { failed: null };
      }
      legSearches++;
      setDoors(open, via !== null);
      liftLax = lax;
      const r = forward(cur, dir, null, { target, needStarted, begun, air });
      liftLax = false;
      if (r.end < 0) return { failed: r };
      const tiles = pathOf(r.end, r.prev, r.S, r.C);
      const off = out.path.length === 0 ? 0 : out.path.length - 1;
      for (const t of taken) out.taken.push({ ...t, at: t.at + off });
      for (const k of jumpAt) out.jumpAt.add(k + off);
      for (let k = out.path.length === 0 ? 0 : 1; k < tiles.length; k++) {
        out.path.push(tiles[k]);
        out.air.push(pathAirs[k]);
      }
      begun = r.end & 1;
      air = ((r.end >> 1) % r.S) % A === FLY ? FLY : 0;
      cur = [tiles[tiles.length - 1]];

      if (open === null && doorCells.size > 0) out.allOpen = true;
      out.plan.push({ target, needStarted, open: open === null ? null : [...open], via, ...(door !== undefined ? { door } : {}), ...(lax ? { lax: true as const } : {}) });
      out.legOpen.push(open === null ? null : [...open]);
      out.legLax.push(lax);
      if (via !== null) {
        const at = out.path.length - 1;
        const delay = door === undefined ? undefined : openDelay.get(out.path[at]);
        out.vias.push({ at, cut: at, tiles: via, ...(door !== undefined ? { door } : {}), ...(delay !== undefined ? { delay } : {}) });
      }
      return { tiles };
    };
    if (fixed !== null) {

      let lastOpen: number[] = openAtStart;
      for (const lp of fixed) {
        const got = legTo(lp.target, lp.needStarted, lp.open === null ? null : new Set(lp.open), lp.via, lp.door, lp.lax === true);
        if ("failed" in got) return null;
        if (lp.open !== null) lastOpen = lp.open;
        else {
          for (const t of got.tiles) {
            const n = doorOf.length > 0 ? doorOf[t] : -1;
            if (n >= 0 && !lastOpen.includes(n) && !out.doorsForced.includes(n)) out.doorsForced.push(n);
          }
        }
      }
      return out;
    }
    const open = new Set<number>(openAtStart);

    const press = (tiles: readonly number[]): void => {
      for (const t of tiles) {
        const ty = col.getSwitchType(t);
        const n = col.getSwitchNumber(t);
        if (n <= 0 || !doorCells.has(n)) continue;
        if (ty === TILE_SWITCHOPEN || ty === TILE_SWITCHTIMEDOPEN) open.delete(n);
      }
    };

    const usable = (n: number): number[] => (openers.get(n) ?? []).filter((o) => !(timedOff.has(n) && openDelay.has(o)));
    const targets: { set: ReadonlySet<number>; list: number[] | null; num: number }[] = [...cps.map((k) => ({ set: new Set(cpSets[k]) as ReadonlySet<number>, list: cpSets[k], num: cpNums[k] })), { set: finish, list: null, num: -1 }];
    for (const T of targets) {

      const snap = { path: out.path.length, taken: out.taken.length, jumpAt: new Set(out.jumpAt), vias: out.vias.length, legOpen: out.legOpen.length, plan: out.plan.length, open: [...open], cur, begun, air };
      let reached = false;

      let laxNow = false;
      const laxMore = (): boolean => {
        if (A === 1 || laxNow || T.list !== null || !combined || tables.liftLax !== true) return false;
        laxNow = true;
        return true;
      };
      for (let tries = 0; tries <= doorCells.size + (A > 1 && T.list === null ? 1 : 0) && !reached; tries++) {
        const got = legTo(T.set, true, open, T.list, undefined, laxNow);
        if (!("failed" in got)) {
          press(got.tiles);
          reached = true;
          break;
        }
        if (got.failed === null) return null;
        if (doorCells.size === 0) {
          if (laxMore()) continue;
          break;
        }

        const per = got.failed.C * got.failed.S * 2;
        const dist = got.failed.dist as Float64Array;
        const reach = new Float64Array(W * H);
        for (let i = 0; i < W * H; i++) {
          let d = Infinity;
          for (let q = 0; q < per; q++) d = Math.min(d, dist[i * per + q]);
          reach[i] = d;
        }

        const borders = (n: number): boolean => {
          for (const cell of doorCells.get(n) ?? []) {
            const x = cell % W;
            const y = (cell - x) / W;
            for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) if (x + ox >= 0 && y + oy >= 0 && x + ox < W && y + oy < H && Number.isFinite(reach[(y + oy) * W + x + ox])) return true;
          }
          return false;
        };

        const toward: number[] = [];
        if (legSearches < legSearchesMax) {
          legSearches++;
          setDoors(null, T.list !== null);
          liftLax = laxNow;
          const probe = forward(cur, dir, null, { target: T.set, needStarted: true, begun, air });
          liftLax = false;
          if (probe.end >= 0) {
            for (const t of pathOf(probe.end, probe.prev, probe.S, probe.C)) {
              const n = doorOf[t];
              if (n >= 0 && !open.has(n) && !toward.includes(n)) toward.push(n);
            }
          }
        }
        let bestN = -1;
        let bestD = Infinity;
        const consider = (n: number): void => {
          if (open.has(n) || !borders(n)) return;
          for (const o of usable(n)) {
            if (reach[o] < bestD) {
              bestD = reach[o];
              bestN = n;
            }
          }
        };
        for (const n of toward) {
          consider(n);
          if (bestN >= 0) break;
        }
        if (bestN < 0) for (const n of doorCells.keys()) consider(n);
        if (bestN < 0) {
          if (laxMore()) continue;
          break;
        }
        const buttons = usable(bestN);
        const toButton = legTo(new Set(buttons), false, open, buttons, bestN, laxNow);
        if ("failed" in toButton) {
          if (toButton.failed === null) return null;
          if (laxMore()) continue;
          break;
        }
        press(toButton.tiles);
        open.add(bestN);
      }
      if (reached) continue;
      if (T.list !== null) {

        out.path.length = snap.path;
        out.air.length = snap.path;
        out.taken.length = snap.taken;
        out.jumpAt = snap.jumpAt;
        out.vias.length = snap.vias;
        out.legOpen.length = snap.legOpen;
        out.legLax.length = snap.legOpen;
        out.plan.length = snap.plan;
        open.clear();
        for (const n of snap.open) open.add(n);
        cur = snap.cur;
        begun = snap.begun;
        air = snap.air;
        out.cpsLeftOut.push(T.num);
        continue;
      }

      let last = legTo(finish, true, null, null);
      if ("failed" in last && last.failed !== null && A > 1 && combined && tables.liftLax === true) last = legTo(finish, true, null, null, undefined, true);
      if ("failed" in last) {
        if (last.failed !== null) failedLeg = last.failed.dist === undefined ? null : { dist: last.failed.dist, S: last.failed.S, C: last.failed.C };
        return null;
      }
      for (const t of last.tiles) {
        const n = doorOf.length > 0 ? doorOf[t] : -1;
        if (n >= 0 && !open.has(n) && !out.doorsForced.includes(n)) out.doorsForced.push(n);
      }
    }
    return out;
  };

  const timedTooFar = (c: Chain): number => {
    for (const w of c.vias) {
      if (w.door === undefined || w.delay === undefined) continue;
      let len = 0;
      let waited = 0;
      for (let k = w.at + 1; k < c.path.length; k++) {
        const p = c.path[k - 1];
        const q = c.path[k];
        const dx = Math.abs((q % W) - (p % W));
        const dy = Math.abs(Math.floor(q / W) - Math.floor(p / W));

        if (dx <= 1 && dy <= 1) len += Math.hypot(dx, dy);
        const cq = centreOf(col, q);
        if (col.isUnFreeze(cq.x, cq.y)) waited = 0;
        else if ((loose[q] === 1 && loose[p] !== 1) || c.jumpAt.has(k)) waited += entryTicks;
        if (doorOf[q] === w.door) {
          if (len > ((w.delay - waited) * (tables.timedV ?? DEFAULT_SEARCH.v)) / TILE) return w.door;
          break;
        }
      }
    }
    return -1;
  };

  let legsOn = useLegs && (cpSets.length > 0 || doorCells.size > 0);
  if (legsOn && maxVias < 0) {
    legsOn = false;
    legsWhy = `two cost layers of the map's ${W * H} tiles are over the checkpoint layer's cap of ${cap} cells`;
  }

  const timedOff = new Set<number>();
  let legsMade: Chain | null = null;
  let legsLeftOut: number[] = [];
  for (let a = 0; legsOn && a < attempts.length && path.length === 0; a++) {
    const cps = cpsFor(attempts[a]);

    if (cps.length === 0 && doorCells.size === 0) {
      legsOn = false;
      break;
    }
    let made = chain(attempts[a], false, null, cps, timedOff);
    for (let d = made === null ? -1 : timedTooFar(made); made !== null && d >= 0 && !timedOff.has(d); d = made === null ? -1 : timedTooFar(made)) {
      timedOff.add(d);
      made = chain(attempts[a], false, null, cps, timedOff);
    }
    if (legsWhy !== null) {
      legsOn = false;
      break;
    }
    if (made === null) {
      failed = failedLeg;
      continue;
    }
    if ((made.vias.length + 1) * W * H > cap) {
      legsOn = false;
      legsWhy = `${made.vias.length} waypoints: a cost layer for each leg is over the checkpoint layer's cap of ${cap} cells`;
      break;
    }
    let use = made;
    failed = null;
    fromServerSpawn = attempts.length === 1 ? server >= 0 && attempts[0].length === 1 && attempts[0][0] === server : a === 0;
    if (thawCheck(col, made.path, strict, touch) >= 0) {
      const d = chain(attempts[a], true, made.plan, cps, timedOff);

      if (d !== null && timedTooFar(d) < 0) {
        use = d;
        directed = true;
      }

      legsWhy = null;
    }
    path = use.path;
    taken = use.taken;
    jumpAt = use.jumpAt;
    pathStates = path.map(() => 0);
    pathAirs = use.air;
    vias = use.vias;
    legOpen = use.legOpen;
    legLax = use.legLax;
    legsMade = use;
    legsLeftOut = [...cpsUnreached, ...made.cpsLeftOut];
  }

  if (tables.legsOnly === true && (!legsOn || path.length === 0 || (legsMade !== null && legsMade.doorsForced.length > 0))) return { why: `no chain of legs in the ${combined ? "loose" : "strict"} graph${legsWhy !== null ? ` (${legsWhy})` : legsMade !== null && legsMade.doorsForced.length > 0 ? ` (doors crossed shut: ${legsMade.doorsForced.join(",")})` : ""}` };

  if (legsOn && path.length === 0) {
    legsOn = false;
    failed = null;
    legsWhy ??= "no chain of legs reaches the finish";
  }

  const legsNote: NonNullable<Course["legsNote"]> | null = !useLegs
    ? null
    : {
        doorsForced: legsOn && legsMade !== null ? legsMade.doorsForced : [],
        cpsLeftOut: legsOn ? legsLeftOut : [],
        timed: vias.filter((w) => w.delay !== undefined).map((w) => ({ door: w.door as number, delay: w.delay as number, at: w.at })),
        hold: [...holdSkipped].filter((n) => !openers.has(n)),
        ...(legsOn && legsMade !== null && legsMade.allOpen ? { allOpen: true as const } : {}),
        timedTooFar: [...timedOff],
        notEnforced: [],
        ...(legsWhy !== null ? { gaveUp: legsWhy } : {}),
      };
  if (!legsOn) {
    vias = [];
    legOpen = [];
    legLax = [];
  }

  if (legsOn && path.length > 0) setDoors(legOpen[legOpen.length - 1] === null ? null : new Set(legOpen[legOpen.length - 1] as number[]));
  else setDoors(null);
  for (let a = 0; !legsOn && a < attempts.length && path.length === 0; a++) {
    const r = forward(attempts[a], false, layer);
    if (r.end < 0) {
      failed = r.dist === undefined ? null : { dist: r.dist, S: r.S, C: r.C };
      continue;
    }
    path = pathOf(r.end, r.prev, r.S, r.C);

    failed = null;
    fromServerSpawn = attempts.length === 1 ? server >= 0 && attempts[0].length === 1 && attempts[0][0] === server : a === 0;

    if (thawCheck(col, path, strict, touch) >= 0) {

      if (layer === null || cells(layer, true) <= cap) {
        const d = forward(attempts[a], true, layer);
        if (d.end >= 0) {
          path = pathOf(d.end, d.prev, d.S, d.C);
          directed = true;
        }
      }
    }
  }

  scratchFree(scratch, "prev");
  const cpUsed: CheckpointGraph | null = path.length > 0 ? layer : null;
  if (path.length === 0) {

    const per = failed === null ? 1 : failed.C * failed.S * 2;
    const seen = new Uint8Array(W * H);
    if (failed !== null) for (let v = 0; v < failed.dist.length; v++) if (failed.dist[v] < Infinity) seen[Math.floor(v / per)] |= (v & 1) === 1 ? 3 : 1;
    let spawnReach = 0;
    let afterStart = 0;
    for (let i = 0; i < seen.length; i++) {
      if ((seen[i] & 1) !== 0) spawnReach++;
      if ((seen[i] & 2) !== 0) afterStart++;
    }
    const startsReached = startTiles.filter((i) => (seen[i] & 2) !== 0).length;
    const checkIns = allStarts.filter(isCheckIn).length;
    const starts = allStarts.length === startTiles.length ? `${startTiles.length} start tiles` : `${allStarts.length} start tiles (${startTiles.length} usable${checkIns > 0 ? `, ${checkIns} of them check-ins${startTiles.some(isCheckIn) ? "" : ", not used"}` : ""})`;
    const detail = `${sources.length} spawn tiles reach ${spawnReach}; ${starts}, ${startsReached} reached; ${startsReached === 0 ? "the spawn cannot reach a start tile" : `${afterStart} tiles after the start, none of the ${finish.size} finish tiles`}`;
    return { why: `${RACE_NO_WAY_WHY} (${graph} graph: ${detail})`, graph, detail, brief: `${spawnReach} reached, ${startsReached} start tiles reached, ${afterStart} after the start` };
  }
  const along: number[] = [0];
  const teles: number[] = [];
  for (let k = 1; k < path.length; k++) {
    const dx = (path[k] % W) - (path[k - 1] % W);
    const dy = Math.floor(path[k] / W) - Math.floor(path[k - 1] / W);

    const tele = Math.abs(dx) > 1 || Math.abs(dy) > 1 || (cpUsed !== null && cpUsed.checkIn[path[k - 1]] === 1);
    if (tele) teles.push(k);
    along.push(along[k - 1] + (tele ? 0 : Math.hypot(dx, dy)));
  }
  const cps: { cp: number; at: number }[] = [];
  const seen = new Set<number>();
  let startLine = -1;
  for (let k = 0; k < path.length; k++) {
    const i = path[k];
    for (const t of [col.tiles[i], front(col, i)]) {
      if (t === TILE_START && startLine < 0) startLine = k;
      if (t >= TILE_CP_FIRST && t <= TILE_CP_LAST && !seen.has(t)) {
        seen.add(t);
        cps.push({ cp: t - TILE_CP_FIRST, at: k });
      }
    }
  }

  const inPush = pushIndices(path.length, taken);
  const free = new Uint8Array(path.length);

  for (let k = 0; k < path.length; k++) free[k] = kinds[path[k]] === CELL_FREE && (inPush === null || inPush[k] === 0) && (deadIn.length === 0 || deadIn[path[k]] !== 1) ? 1 : 0;

  for (const k of teles) {
    const entrance = centreOf(col, path[k - 1]);
    for (let j = k - 2; j >= 0 && !teles.includes(j + 1); j--) {
      const s = col.speedupAt(path[j]);
      if (s === null || s.dirX * ((path[j + 1] % W) - (path[j] % W)) + s.dirY * (Math.floor(path[j + 1] / W) - Math.floor(path[j] / W)) <= 0) break;
      const c = centreOf(col, path[j]);
      if (Math.hypot(c.x - entrance.x, c.y - entrance.y) >= launchSpeed(col, path[j], s) + TILE / 2) break;
      free[j] = 0;
    }
  }

  const teleLineCut = teleStart && startLine > 0 && kinds[path[startLine]] === CELL_BLOCKED && teles.includes(startLine + 1) && startLine + 1 < path.length - 1 ? startLine + 1 : -1;

  const checks: number[] = [];

  const softCheckIns: number[] = [];
  if (cpUsed !== null) {
    for (const k of teles) {
      if (k < 2 || cpUsed.checkIn[path[k - 1]] !== 1) continue;
      const c = pathStates[k - 1];
      let forced = false;
      for (let q = k - 2; q > 0; q--) {
        const t = cpUsed.touch[path[q]];
        if (t < 0) continue;
        if (t !== c) break;

        if (free[q] === 1) {
          if (!checks.includes(q)) checks.push(q);
          forced = true;
          break;
        }
      }
      if (!forced && tables.wide === true) softCheckIns.push(k);
    }
    checks.sort((a, b) => a - b);
  }

  const passRefused: number[] = [];
  for (const w of vias) {

    if (tables.looseFalls === true && w.cut === w.at && w.at > 0 && loose[path[w.at - 1]] === 1) w.cut = Math.min(path.length - 1, w.at + 1);
    while (w.cut < path.length - 1 && free[w.cut] !== 1) w.cut++;
    if (w.door !== undefined && w.delay !== undefined && w.cut !== w.at) {
      let last = -1;
      for (let k = w.at + 1; k < path.length; k++) {
        if (doorOf[path[k]] === w.door) last = k;
        else if (last >= 0 && k > last + 1) break;
      }
      if (last >= 0) {
        let to = last + 1;
        while (to < path.length - 1 && free[to] !== 1) to++;

        if (teles.some((k) => k > w.at && k <= to)) passRefused.push(w.door);
        else if (to < path.length - 1) {
          w.passTo = to;
          continue;
        }
      }
    }
    if (w.cut > 0 && w.cut < path.length - 1 && !checks.includes(w.cut)) checks.push(w.cut);
  }
  if (vias.length > 0) checks.sort((a, b) => a - b);

  const ins = new Map<number, number[]>();
  const jumpIns = new Map<number, { from: number; jp: Jump }[]>();
  for (let i = 0; i < exits.length; i++) {
    if (exits[i] >= 0) {
      let l = ins.get(exits[i]);
      if (l === undefined) ins.set(exits[i], (l = []));
      l.push(i);
    }
  }
  for (const [from, list] of jumps) {
    for (const jp of list) {
      let l = jumpIns.get(jp.to);
      if (l === undefined) jumpIns.set(jp.to, (l = []));
      l.push({ from, jp });
    }
  }
  const C = cpUsed === null ? 1 : cpUsed.states;

  type Raw = { dist: Float64Array; share: Float64Array; S: number };
  let rawWalkBytes = -1;

  const backwardRaw = (seeds: readonly { tile: number; cost: number; c?: number }[], dir: boolean, half: 0 | 1): Raw => {
    const S = (dir ? THAW_STATES : 1) * A;

    const n = W * H * C * S;

    const buf = scratchBuffer(scratch, "dist", n * 16);
    if (half === 1 && rawWalkBytes !== n * 16) throw new Error("raceCourse: the second walk backwards differs in size from the first");
    rawWalkBytes = n * 16;
    const dist = new Float64Array(buf, half * n * 8, n).fill(Infinity);
    const share = new Float64Array(W * H).fill(Infinity);
    const back = new Heap();
    for (const sd of seeds) {
      for (let c = sd.c ?? 0; c < (sd.c === undefined ? C : sd.c + 1); c++) {
        for (let s = 0; s < S; s++) {
          const u = (sd.tile * C + c) * S + s;
          if (sd.cost < dist[u]) {
            dist[u] = sd.cost;
            back.push(sd.cost, u);
          }
        }
      }
    }
    while (back.size > 0) {
      const v = back.pop();
      const d = back.lastKey;
      if (d > dist[v]) continue;
      const q = Math.floor(v / S);
      const s2 = v - q * S;
      const j = Math.floor(q / C);
      const c2 = q - j * C;
      const a2 = s2 % A;
      const t2 = (s2 - a2) / A;

      const touchJ = cpUsed !== null && cpUsed.touch[j] >= 0;
      const t = touchJ ? cpUsed.touch[j] : -1;
      const softJ = touchJ && cpUsed.soft[j] === 1;
      const c0 = touchJ ? 0 : c2;
      const c1 = touchJ ? C - 1 : c2;
      const okFrom = (k: number): boolean => (!touchJ ? true : softJ ? (c2 === 0 ? k !== t || t === 0 : c2 === t && k === t) : t === c2);

      const land = A === 1 ? 1 : landMask(j, a2);

      const relax = (i: number, c: number, oy = 2, ox = 0): void => {
        const m = A === 1 || oy === 2 ? land : stepFromMask(i, ox, oy, land);
        if (m === 0) return;
        for (let k = c0; k <= c1; k++) {
          if (!okFrom(k)) continue;
          for (let s = 0; s < S; s++) {
            const a = s % A;
            if (((m >> a) & 1) === 0) continue;
            if (dir && thaw(i, j, (s - a) / A) !== t2) continue;
            const u = (i * C + k) * S + s;
            if (d + c < dist[u]) {
              dist[u] = d + c;
              back.push(d + c, u);
            }
          }
        }
      };
      for (const i of ins.get(j) ?? []) {

        if (finTeleIn !== null && finTeleIn[i] === 1 && (half === 1 || (doorWall !== null && doorWall[j] === 1))) continue;
        relax(i, 1 + exitPrice(i, j));
      }

      if (cpUsed !== null && c2 > 0 && cpUsed.exitOf[c2] === j) for (const i of cpUsed.checkIns) relax(i, 1 + stepCost(i, j, 0) + inPrice(i));
      if (t2 === 0) {
        for (const { from, jp } of jumpIns.get(j) ?? []) {
          if (doorWall !== null && jumpThroughDoor(jp)) continue;

          const jm = A === 1 ? 1 : jumpFromMask(land, jp);
          for (let k = 0; k < C; k++) {
            if (cpUsed !== null && jumpState(cpUsed, k, jp) !== c2) continue;
            for (let a = 0; a < A; a++) {
              if (((jm >> a) & 1) === 0) continue;
              const u = (from * C + k) * S + a;
              if (d + jp.cost < dist[u]) {
                dist[u] = d + jp.cost;
                back.push(d + jp.cost, u);
              }
            }
          }
          const n = jp.via.length + 1;
          jp.via.forEach((t, m) => {
            share[t] = Math.min(share[t], d + (jp.cost * (n - 1 - m)) / n);
          });
        }
      }
      if (kinds[j] === CELL_BLOCKED && exits[j] < 0 && !(cpUsed !== null && cpUsed.checkIn[j] === 1) && !(finEnd.length > 0 && finEnd[j] === 1 && half === 0)) continue;

      if (doorWall !== null && doorWall[j] === 1) continue;
      const x = j % W;
      const y = (j - x) / W;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          if (ox === 0 && oy === 0) continue;
          const nx = x + ox;
          const ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const i = ny * W + nx;

          if (exits[i] >= 0 || kinds[i] === CELL_TELE || kinds[i] === CELL_BLOCKED) continue;
          if (ox !== 0 && oy !== 0 && (kinds[ny * W + x] === CELL_BLOCKED || kinds[y * W + nx] === CELL_BLOCKED)) continue;
          if (doorWall !== null && (doorWall[i] === 1 || (ox !== 0 && oy !== 0 && (doorWall[ny * W + x] === 1 || doorWall[y * W + nx] === 1)))) continue;
          if (forbidden(i, j, -ox, -oy)) continue;
          relax(i, stepCost(i, j, ox !== 0 && oy !== 0 ? Math.SQRT2 : 1, -ox, -oy), -oy, -ox);
        }
      }
    }
    return { dist, share, S };
  };

  const ownCost = (raw: Raw, dir: boolean, i: number, c: number, air = 0): number => {
    const { dist, share, S } = raw;
    const at = (a: number): number => {
      const fz = dir && strict[i] === CELL_THAW ? dist[(i * C + c) * S + A + a] : Infinity;
      return Number.isFinite(fz) ? fz : dist[(i * C + c) * S + a];
    };
    let own = at(air);
    if (A > 1 && air === 0 && !Number.isFinite(own)) own = at(FLY);
    return Number.isFinite(own) ? own : share[i];
  };

  const layerOf = (raw: Raw, dir: boolean, c: number, air = 0): Float64Array => {
    const out = new Float64Array(W * H);
    for (let i = 0; i < W * H; i++) out[i] = ownCost(raw, dir, i, c, air);
    return out;
  };

  const flyIdx = A > 1 && pathAirs.length === path.length ? pathAirs.map((a) => a === FLY) : null;
  const anyFly = flyIdx !== null && flyIdx.includes(true);

  let legAfter: Float64Array[] | null = null;
  let legBefore: (Float64Array | undefined)[] | null = null;

  let legFly: (Float64Array | null)[] | null = null;
  if (vias.length > 0) {
    const L = vias.length + 1;
    const after: Float64Array[] = new Array<Float64Array>(L);
    const afterFly: (Float64Array | null)[] = new Array<Float64Array | null>(L).fill(null);
    const flyLeg = new Array<boolean>(L).fill(false);
    if (anyFly) path.forEach((_, k) => (flyLeg[vias.filter((w) => w.at <= k).length] ||= (flyIdx as boolean[])[k]));
    const before: (Float64Array | undefined)[] = new Array<Float64Array | undefined>(L).fill(undefined);
    let lineCut = teleLineCut >= 0 ? teleLineCut : startLine;
    for (let k = startLine; teleLineCut < 0 && startLine > 0 && k < path.length - 1; k++) {
      if (free[k] === 1) {
        lineCut = k;
        break;
      }
    }

    const walk = (seeds: readonly { tile: number; cost: number }[], fly: number = -1): Float64Array => {
      const raw = backwardRaw(seeds, directed, 0);
      if (fly >= 0) afterFly[fly] = layerOf(raw, directed, 0, FLY);
      return layerOf(raw, directed, 0);
    };
    for (let l = L - 1; l >= 0; l--) {
      const open = legOpen[l];
      setDoors(open === null ? null : new Set(open), l < L - 1);
      liftLax = legLax[l] === true;
      if (l === L - 1) after[l] = walk([...finish].map((tile) => ({ tile, cost: 0 })), flyLeg[l] ? l : -1);
      else {
        const early = startLine > 0 && vias[l].at < startLine;

        const src = (early ? before[l + 1] : flyIdx !== null && flyIdx[vias[l].at] && afterFly[l + 1] !== null ? afterFly[l + 1] : after[l + 1]) as Float64Array;
        const touched = path[vias[l].at];
        after[l] = walk(Number.isFinite(src[touched]) ? [{ tile: touched, cost: src[touched] }] : [], flyLeg[l] ? l : -1);
        if (early) before[l] = after[l];
      }
      const first = l === 0 ? 0 : vias[l - 1].at;
      if (before[l] === undefined && startLine > 0 && first <= lineCut) before[l] = walk(startTiles.filter((t) => Number.isFinite(after[l][t])).map((tile) => ({ tile, cost: after[l][tile] })));
    }
    liftLax = false;
    legAfter = after;
    legBefore = before;
    if (anyFly) legFly = afterFly;
  }
  const rawMain = legAfter !== null ? null : backwardRaw([...finish].map((tile) => ({ tile, cost: 0 })), directed, 0);

  const layerStates = legAfter !== null ? legAfter.map((_, l) => l) : cpUsed === null ? (anyFly ? [0, 0] : []) : [...new Set([0, ...teles.filter((k) => cpUsed.checkIn[path[k - 1]] === 1).map((k) => pathStates[k - 1])])];
  const layerAir = layerStates.map(() => 0);
  if (legAfter === null && cpUsed === null && anyFly) layerAir[1] = FLY;
  const flyLayerOf: number[] = [];
  if (legFly !== null) {
    legFly.forEach((f, l) => {
      if (f === null) return;
      flyLayerOf[l] = layerStates.length;
      layerStates.push(l);
      layerAir.push(FLY);
    });
  }
  const legAt = (k: number): number => vias.filter((w) => w.at <= k).length;
  const checkAt =
    legAfter !== null
      ? Int16Array.from(path, (_, k) => (flyIdx !== null && flyIdx[k] && flyLayerOf[legAt(k)] !== undefined ? flyLayerOf[legAt(k)] : legAt(k)))
      : cpUsed === null
        ? anyFly
          ? Int16Array.from(flyIdx as boolean[], (f) => (f ? 1 : 0))
          : undefined
        : Int16Array.from(pathStates, (c) => Math.max(0, layerStates.indexOf(c)));
  const toFinishByCheck = legAfter !== null ? [...legAfter, ...(legFly ?? []).filter((f): f is Float64Array => f !== null)] : layerStates.map((c, l) => layerOf(rawMain as Raw, directed, c, layerAir[l]));
  const toFinish = checkAt === undefined ? layerOf(rawMain as Raw, directed, 0) : toFinishByCheck[checkAt[0]];

  const thawAlong = new Float64Array(path.length);
  for (let k = 1; k < path.length; k++) {
    const entry = loose[path[k]] === 1 && loose[path[k - 1]] !== 1 && (inPush === null || inPush[k] === 0);
    thawAlong[k] = thawAlong[k - 1] + (entry || jumpAt.has(k) ? entryTicks : 0);
  }

  const frozenLandings = teles.filter((k) => {
    const c = centreOf(col, path[k - 1]);
    const e = centreOf(col, path[k]);
    return col.isAnyFreeze(c.x, c.y) || col.isAnyFreeze(e.x, e.y);
  });
  const course: Course = {
    width: W,
    height: H,
    path,
    along,
    cps,
    teles,
    startLine,
    free,
    toFinish,
    fromServerSpawn,
    thawAlong,
    ...(directed ? { directed: true as const } : {}),
    ...(checks.length > 0 ? { checks } : {}),
    ...(vias.length > 0 ? { vias } : {}),

    ...(legsOn && path.length > 0 ? { legs: `${tables.doors === true ? "d" : ""}${tables.timeCps === true ? "c" : ""}${tables.touch !== undefined ? "t" : ""}` } : {}),
    ...(legsNote !== null ? { legsNote } : {}),

    ...(lift !== undefined ? { lift: true as const } : {}),
    ...(inPush !== null ? { flights: [...inPush.keys()].filter((k) => inPush[k] === 1) } : {}),

    ...(tables.shape !== undefined ? { shape: tables.shape } : {}),

    ...(tables.touch !== undefined ? { touch: tables.touch.map((set) => [...set]) } : {}),
    ...(firstOuts !== null && firstOuts.size > 0 ? { firstExitOuts: [...firstOuts].sort((a, b) => a - b) } : {}),
    ...(softCheckIns.length > 0 ? { softCheckIns } : {}),
    ...(lift !== undefined && legsOn && legLax.some((x) => x) ? { liftNote: `the lift rule gave way on ${legLax.filter((x) => x).length} of ${legLax.length} legs (searched without it, from path ${vias[legLax.indexOf(true) - 1]?.at ?? 0})` } : {}),
    ...(frozenLandings.length > 0 ? { landFrozen: frozenLandings } : {}),
    ...(checkAt !== undefined ? { checkAt, checkStates: layerStates, toFinishByCheck } : {}),
    ...(path.some((i, k) => loose[i] === 1 && (inPush === null || inPush[k] === 0)) ? { loose: true as const } : {}),
  };

  if (priced) {
    const struck: number[] = [];
    const strips = new Set<number>();
    for (const { jp } of taken) if (jp.struck === true) for (const t of jp.via.slice(0, jp.frozen)) strips.add(t);
    path.forEach((t, k) => {
      if (struckTile[t] === 1 || strips.has(t)) {
        struck.push(k);
        return;
      }

      if (k === 0) return;
      const a = path[k - 1];
      const dx = (t % W) - (a % W);
      const dy = Math.floor(t / W) - Math.floor(a / W);
      if (Math.abs(dx) === 1 && Math.abs(dy) === 1 && (struckTile[a + dx] === 1 || struckTile[a + dy * W] === 1)) struck.push(k);
    });
    if (struck.length > 0) course.struck = struck;
  }

  if (startLine > 0) {
    if (teleLineCut >= 0) course.cuts = [teleLineCut];
    for (let k = startLine; teleLineCut < 0 && k < path.length - 1; k++) {
      if (free[k] === 1) {
        course.cuts = [k];
        break;
      }
    }
    if (legBefore !== null) {

      const beforeAll = legFly === null ? legBefore : [...legBefore, ...legFly.flatMap((f, l) => (f === null ? [] : [(legBefore as (Float64Array | undefined)[])[l]]))];
      course.toFinishBeforeByCheck = beforeAll;
      course.toFinishBefore = beforeAll[(checkAt as Int16Array)[0]];
    } else {
      const seeds: { tile: number; cost: number; c?: number }[] = [];
      for (const tile of startTiles) {
        if (cpUsed === null) {
          if (Number.isFinite(toFinish[tile])) seeds.push({ tile, cost: toFinish[tile] });
          continue;
        }

        for (let c = 0; c < C; c++) {
          const cost = ownCost(rawMain as Raw, directed, tile, c);
          if (Number.isFinite(cost)) seeds.push({ tile, cost, c });
        }
      }
      const rawBefore = backwardRaw(seeds, directed, 1);
      if (checkAt === undefined) course.toFinishBefore = layerOf(rawBefore, directed, 0);
      else {

        const read = new Set<number>();
        for (let k = 0; k <= (course.cuts?.[0] ?? startLine); k++) read.add(checkAt[k]);
        course.toFinishBeforeByCheck = layerStates.map((c, l) => (read.has(l) ? layerOf(rawBefore, directed, c, layerAir[l]) : undefined));
        course.toFinishBefore = course.toFinishBeforeByCheck[checkAt[0]];
      }
    }
  }

  if (legsNote !== null) {
    legsNote.timed = vias.filter((w) => w.delay !== undefined).map((w) => ({ door: w.door as number, delay: w.delay as number, at: w.at, ...(w.passTo !== undefined ? { passTo: w.passTo } : {}) }));
    const lineCut = course.cuts?.[0];

    const passes = vias.filter((w) => w.passTo !== undefined);
    legsNote.notEnforced = vias.filter((w) => w.passTo === undefined).filter((w, k, all) => w.cut <= 0 || w.cut >= path.length - 1 || w.cut === lineCut || teles.includes(w.cut) || all.slice(k + 1).some((x) => x.cut === w.cut) || passes.some((x) => x.at < w.cut && w.cut < (x.passTo as number))).map((w) => w.at);
    if (passRefused.length > 0) legsNote.passRefused = passRefused;
  }
  return { course, kinds, loose, taken };
}

export function raceSourceOrWhy(col: Collision, goalsKept: number = GOALS_KEPT, mode: "strict" | "fallback" = "strict", weapons = true, flags: Partial<CourseFlags> = {}): CourseSource | { why: string } {
  const r = raceCourseOf(col, mode, { flags });
  return "why" in r ? r : raceSourceFrom(col, r, goalsKept, weapons);
}

export function passCut(course: Course, secs: Section[]): Section[] {
  const passes = (course.vias ?? []).filter((w) => w.passTo !== undefined);
  if (passes.length === 0) return secs;
  let out = secs;
  for (const w of passes) {
    const i = out.findIndex((x) => x.from <= w.at && w.at < x.to);
    if (i < 0) continue;
    let j = i;
    while (j < out.length - 1 && out[j].to < (w.passTo as number) && out[j + 1].tele !== true && out[j + 1].from === out[j].to) j++;
    if (out[i].tele === true || out[j].to < (w.passTo as number)) continue;

    const end = w.passTo as number;
    const merged: Section = { ...out[i], to: end, tiles: course.along[end] - course.along[out[i].from], label: `${out[i].label}+door` };
    const rest: Section[] = end < out[j].to ? [{ ...out[j], from: end, tiles: course.along[out[j].to] - course.along[end], label: `${out[j].label}.door` }] : [];
    out = [...out.slice(0, i), merged, ...rest, ...out.slice(j + 1)];
  }
  return out.map((x, idx) => ({ ...x, idx }));
}

export function passOf(course: Course, sec: Section): NonNullable<Course["vias"]>[number] | undefined {
  return course.vias?.find((w) => w.passTo !== undefined && sec.from <= w.at && w.at < sec.to && sec.to >= w.passTo);
}
function passGoal(course: Course, sec: Section, v: number, w: NonNullable<Course["vias"]>[number], goalOf: (sec: Section, v: number) => PathGoal): PathGoal {
  const base = goalOf(sec, v);
  const layers = course.toFinishByCheck;
  const at = course.checkAt;
  if (layers === undefined || at === undefined || base.field === undefined) return base;
  const before = layers[at[Math.max(0, w.at - 1)]];
  const toButton = courseField({ ...course, toFinish: before }, w.at, v);
  const after = base.field;
  const atButton = after[course.path[w.at]];
  const field = new Float64Array(after.length);
  for (let i = 0; i < field.length; i++) field[i] = Number.isFinite(before[i]) && Number.isFinite(toButton[i]) ? toButton[i] + atButton : after[i];
  return { ...base, field, fieldOpen: { door: w.door as number, field: after } };
}

export function legsNoteSaid(course: Course): string {
  const lifted = (course.lift === true ? "; lift rule" : "") + (course.liftNote !== undefined ? `; ${course.liftNote}` : "");
  return lifted + legsNoteOnly(course);
}
function legsNoteOnly(course: Course): string {
  const n = course.legsNote;
  if (n === undefined) return "";
  const parts: string[] = [];
  if (n.gaveUp !== undefined) parts.push(`legs given up (${n.gaveUp}): the default course`);
  if (n.allOpen === true) parts.push("a leg searched with every door open (the fallback)");
  if (n.doorsForced.length > 0) parts.push(`doors crossed shut (the finish with every door open): ${n.doorsForced.join(",")}`);
  const cpsOut = n.cpsLeftOut.filter((t) => t < RACE_TOUCH_FIRST);
  const touchOut = n.cpsLeftOut.filter((t) => t >= RACE_TOUCH_FIRST);
  if (cpsOut.length > 0) parts.push(`time checkpoints left out: ${cpsOut.join(",")}`);
  if (touchOut.length > 0) parts.push(`touched tiles left out (no way to them in their turn): set ${touchOut.map((t) => t - RACE_TOUCH_FIRST).join(",")}`);
  if (n.timed.length > 0) parts.push(`timed buttons: ${n.timed.map((t) => `door ${t.door} ${t.delay} ticks at path ${t.at}${t.passTo !== undefined ? ` (a pass through the door to ${t.passTo})` : ""}`).join("; ")}`);
  if (n.hold.length > 0) parts.push(`hold buttons (no opener for one tee): doors ${n.hold.join(",")}`);
  if (n.timedTooFar.length > 0) parts.push(`timed buttons too far from their doors: ${n.timedTooFar.join(",")}`);
  if (n.notEnforced.length > 0) parts.push(`waypoints not enforced (touch at path ${n.notEnforced.join(",")})`);
  if ((n.passRefused ?? []).length > 0) parts.push(`no timed pass across a teleporter between the touch and the pass's end (the plain cut): doors ${(n.passRefused ?? []).join(",")}`);
  return parts.length === 0 ? "" : `; legs: ${parts.join("; ")}`;
}

export const WEAPON_NEAR_TILES = 8;

export function weaponsNearCourse(col: Collision, course: Course): boolean {
  const tiles = weaponTilesOf(col);
  if (tiles.length === 0) return false;
  const W = course.width;
  const H = course.height;
  const near = new Uint8Array(W * H);
  for (const t of course.path) {
    const tx = t % W;
    const ty = Math.floor(t / W);
    for (let y = Math.max(0, ty - WEAPON_NEAR_TILES); y <= Math.min(H - 1, ty + WEAPON_NEAR_TILES); y++) near.fill(1, y * W + Math.max(0, tx - WEAPON_NEAR_TILES), y * W + Math.min(W - 1, tx + WEAPON_NEAR_TILES) + 1);
  }
  return tiles.some((t) => t < near.length && near[t] === 1);
}

export function shotgunNearCourse(col: Collision, course: Course): boolean {
  if (laserOrderOpen(col)) return false;
  return tilesNearCourse(shotgunTilesOf(col), course);
}

function tilesNearCourse(tiles: readonly number[], course: Course): boolean {
  if (tiles.length === 0) return false;
  const W = course.width;
  return tiles.some((tile) => {
    const tx = tile % W;
    const ty = Math.floor(tile / W);
    return course.path.some((t) => Math.max(Math.abs((t % W) - tx), Math.abs(Math.floor(t / W) - ty)) <= WEAPON_NEAR_TILES);
  });
}

export function withShotgunLevel(col: Collision, source: CourseSource): CourseSource {
  if (source.kind !== "race" || source.weapons === true || !shotgunNearCourse(col, source.course)) return source;
  return { ...source, weapons: true };
}

export function laserNearCourse(col: Collision, course: Course): boolean {
  if (laserOrderOpen(col)) return false;
  return tilesNearCourse(laserTilesOf(col), course);
}
export function withLaserLevel(col: Collision, source: CourseSource): CourseSource {
  if (source.kind !== "race" || source.weapons === true || !laserNearCourse(col, source.course)) return source;
  return { ...source, weapons: true };
}

export const WEAPON_GATE_TILES = 2;
export const SHOTGUN_GATE_TILES = 3;
export type WeaponGates = { gates: Map<number, number>; zones: Map<number, number[]>; skipped: { tile: number; at: number; why: string }[] };
export function weaponGatesOf(col: Collision, course: Course, near: number = WEAPON_GATE_TILES, opts: { shotgun?: boolean } = {}): WeaponGates {
  const W = course.width;
  const last = course.path.length - 1;

  const after = course.cuts?.[0] ?? Math.max(0, course.startLine);
  const forced = new Set([...(course.cuts ?? []), ...(course.checks ?? [])]);

  const gates = new Map<number, number>();
  const zones = new Map<number, number[]>();
  const skipped: WeaponGates["skipped"] = [];

  const shotguns = opts.shotgun === true && !laserOrderOpen(col) ? shotgunTilesOf(col) : [];
  for (const tile of [...weaponTilesOf(col), ...shotguns]) {
    const shotgun = shotguns.includes(tile);
    const reach = shotgun ? Math.max(near, SHOTGUN_GATE_TILES) : near;
    const tx = tile % W;
    const ty = Math.floor(tile / W);
    const cx = tx * 32 + 16;
    const cy = ty * 32 + 16;
    const onFreeze = shotgun && col.isAnyFreeze(cx, cy) && !col.isSolid(cx, cy) && !col.isDeath(cx, cy);
    let best = -1;
    let bestD = Infinity;
    for (let k = after + 1; k < last; k++) {
      if (course.free[k] !== 1 || course.teles.includes(k) || course.teles.includes(k + 1)) continue;
      const t = course.path[k];
      const d = Math.max(Math.abs((t % W) - tx), Math.abs(Math.floor(t / W) - ty));
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }

    if (best <= 0 || bestD > reach) continue;
    const skip = (why: string): void => {
      skipped.push({ tile, at: best, why });
    };
    if (!onFreeze && (col.isSolid(cx, cy) || col.isAnyFreeze(cx, cy) || col.isDeath(cx, cy))) skip("its tile is solid, freeze or death");
    else if (forced.has(best)) skip("its nearest path index is a forced cut or a checkpoint");
    else {

      const layer = course.checkAt === undefined || course.toFinishByCheck === undefined ? -1 : course.checkAt[best];
      const cost = layer < 0 ? course.toFinish : (course.toFinishByCheck as Float64Array[])[layer];
      if (onFreeze) {
        const zone = pickupZoneOf(col, tile, cost);
        if (zone.length === 0) skip("a shotgun on a freeze tile with no free tile in the pickup's reach that the course's cost reaches");
        else if (gates.has(best)) skip(`another weapon tile has its path index (${gates.get(best)})`);
        else {
          zones.set(best, zone);
          gates.set(best, tile);
        }
      } else if (!Number.isFinite(cost[tile])) skip("the course's cost does not reach its tile");
      else if (gates.has(best)) skip(`another weapon tile has its path index (${gates.get(best)})`);
      else gates.set(best, tile);
    }
  }
  return { gates, zones, skipped };
}

let weaponFloors = false;
export function setWeaponFloors(on: boolean): void {
  weaponFloors = on;
}

const JOIN_REACH = 3;
const joinsKept = new WeakMap<Float64Array, Int32Array>();
export function courseJoins(course: Course, cost: Float64Array): Int32Array {
  let j = joinsKept.get(cost);
  if (j !== undefined) return j;
  const W = course.width;
  const n = cost.length;
  const H = Math.floor(n / W);
  j = new Int32Array(n).fill(-1);
  const onPath = new Int32Array(n).fill(-1);
  course.path.forEach((t, k) => {
    if (onPath[t] < 0) onPath[t] = k;
  });
  const order: number[] = [];
  for (let i = 0; i < n; i++) if (Number.isFinite(cost[i])) order.push(i);

  order.sort((a, b) => cost[a] - cost[b] || (onPath[b] >= 0 ? 1 : 0) - (onPath[a] >= 0 ? 1 : 0));
  const joinOf = (i: number): number => {
    const x = i % W;
    const y = Math.floor(i / W);
    const c = cost[i];
    for (let r = 1; r <= JOIN_REACH; r++) {
      let best = -1;
      for (let yy = Math.max(0, y - r); yy <= Math.min(H - 1, y + r); yy++) {
        for (let xx = Math.max(0, x - r); xx <= Math.min(W - 1, x + r); xx++) {
          const k = yy * W + xx;
          if (k === i || !(cost[k] <= c) || j[k] < 0) continue;
          if (best < 0 || cost[k] < cost[best]) best = k;
        }
      }
      if (best >= 0) return j[best];
    }
    return -1;
  };
  let left: number[] = [];
  for (const i of order) {
    j[i] = onPath[i] >= 0 ? onPath[i] : joinOf(i);
    if (j[i] < 0) left.push(i);
  }

  for (let pass = 0; pass < 8 && left.length > 0; pass++) {
    const still = left.filter((i) => (j[i] = joinOf(i)) < 0);
    if (still.length === left.length) break;
    left = still;
  }
  joinsKept.set(cost, j);
  return j;
}

export function withWeaponGates(col: Collision, source: CourseSource, near: number = WEAPON_GATE_TILES, opts: { shotgun?: boolean; gates?: WeaponGates } = {}): CourseSource {
  const course = source.course;
  const W = course.width;
  const { gates, zones } = opts.gates ?? weaponGatesOf(col, course, near, opts);
  if (gates.size === 0) return source;
  const at = [...gates.keys()].sort((a, b) => a - b);
  const goals = new Map<string, PathGoal>();

  const masks = new WeakMap<Float64Array, Map<string, Uint8Array>>();
  const maskOf = (cost: Float64Array, g: number, floor: number): Uint8Array => {
    let byGate = masks.get(cost);
    if (byGate === undefined) {
      byGate = new Map();
      masks.set(cost, byGate);
    }
    const key = `${g}|${floor}`;
    let m = byGate.get(key);
    if (m === undefined) {
      const joins = courseJoins(course, cost);
      m = new Uint8Array(cost.length);
      for (let i = 0; i < m.length; i++) if (joins[i] >= g || cost[i] <= floor) m[i] = 1;
      byGate.set(key, m);
    }
    return m;
  };
  const floorBeyond = new WeakMap<Uint8Array, Float64Array>();
  const plainGoals = new Map<string, PathGoal>();
  const plainBases = new WeakMap<PathGoal, PathGoal>();

  const plainFloored = (sec: Section, base: PathGoal): PathGoal => {
    const b = base.beyond;
    const g = at.find((x) => x > sec.to);
    if (b === undefined || g === undefined) return base;
    let floor = Infinity;
    for (let k = sec.to + 1; k <= g; k++) {
      const c = b.cost[course.path[k]];
      if (Number.isFinite(c) && c < floor) floor = c;
    }
    if (!Number.isFinite(floor)) floor = -Infinity;
    const m = maskOf(b.cost, g, floor);
    let cost = floorBeyond.get(m);
    if (cost === undefined) {
      cost = b.cost.slice();
      for (let i = 0; i < m.length; i++) if (m[i] === 1) cost[i] = Infinity;
      floorBeyond.set(m, cost);
    }
    let field = base.field;
    if (field !== undefined) {
      field = field.slice();
      for (let i = 0; i < m.length; i++) if (m[i] === 1) field[i] = Infinity;
    }

    const zone: TileBox[] = [];
    for (const box of base.zone) {
      for (let y = box.y0; y <= box.y1; y++) {
        let run: TileBox | null = null;
        for (let x = box.x0; x <= box.x1; x++) {
          if (m[y * W + x] === 1) {
            run = null;
            continue;
          }
          if (run === null) {
            run = { x0: x, y0: y, x1: x, y1: y };
            zone.push(run);
          } else run.x1 = x;
        }
      }
    }
    return { ...base, zone, beyond: { ...b, cost }, ...(field !== undefined ? { field } : {}) };
  };
  return {
    ...source,
    cut: (every: number, fromPathIndex = 0): Section[] => {
      const out: Section[] = [];
      for (const sec of source.cut(every, fromPathIndex)) {
        let a = sec.from;
        let part = 0;
        if (sec.tele !== true) {
          for (const g of at) {
            if (g <= a || g >= sec.to) continue;

            if ((course.vias ?? []).some((w) => w.passTo !== undefined && w.at < g && g < w.passTo)) continue;
            out.push({ ...sec, from: a, to: g, tiles: course.along[g] - course.along[a], label: `${sec.label}.w${part}` });
            a = g;
            part++;
          }
        }
        out.push(part === 0 ? sec : { ...sec, from: a, tiles: course.along[sec.to] - course.along[a], label: `${sec.label}.w${part}` });
      }
      return out.map((sec, idx) => ({ ...sec, idx }));
    },
    goal: (sec: Section, v: number = DEFAULT_SEARCH.v): PathGoal => {
      const tile = sec.tele === true ? undefined : gates.get(sec.to);
      if (tile === undefined) {
        if (!weaponFloors || sec.tele === true) return source.goal(sec, v);
        const base = source.goal(sec, v);
        const key = `${sec.to}|${v}`;
        let g = plainGoals.get(key);

        if (g === undefined || plainBases.get(g) !== base) {
          g = plainFloored(sec, base);
          plainBases.set(g, base);
          if (plainGoals.size >= GOALS_KEPT) plainGoals.delete(plainGoals.keys().next().value as string);
          plainGoals.set(key, g);
        }
        return g;
      }
      const base = source.goal(sec, v);

      const key = `${sec.to}|${v}${base.fieldOpen !== undefined ? "|pass" : ""}`;
      let g = goals.get(key);
      if (g === undefined) {
        const tiles = zones.get(sec.to) ?? [tile];
        g = { zone: tiles.map((t) => ({ x0: t % W, y0: Math.floor(t / W), x1: t % W, y1: Math.floor(t / W) })), spots: [], stop: false, pass: true, ...(base.field !== undefined ? { field: base.field } : {}), ...(base.fieldOpen !== undefined ? { fieldOpen: base.fieldOpen } : {}) };
        goals.set(key, g);
      }
      return g;
    },
  };
}

export function pickupZoneOf(col: Collision, tile: number, cost: Float64Array): number[] {
  const W = col.width;
  const tx = tile % W;
  const ty = Math.floor(tile / W);
  const out: number[] = [];
  for (let y = ty - 1; y <= ty + 1; y++) {
    for (let x = tx - 1; x <= tx + 1; x++) {
      if ((x === tx && y === ty) || x < 0 || y < 0 || x >= W || y >= col.height) continue;
      if (Math.hypot((x - tx) * 32, (y - ty) * 32) > PICKUP_REACH) continue;
      const px = x * 32 + 16;
      const py = y * 32 + 16;
      if (col.isSolid(px, py) || col.isAnyFreeze(px, py) || col.isDeath(px, py)) continue;
      const tele = col.teleType?.[y * W + x] ?? 0;
      if (tele === TILE_TELEIN || tele === TILE_TELEINEVIL || tele === TILE_TELECHECKIN || tele === TILE_TELECHECKINEVIL) continue;
      if (!Number.isFinite(cost[y * W + x])) continue;
      out.push(y * W + x);
    }
  }
  return out;
}

export function raceGoalCost(course: Course, sec: Section): Float64Array {
  const before = course.toFinishBefore !== undefined && sec.to <= (course.cuts?.[0] ?? course.startLine);
  const layer = course.checkAt === undefined ? -1 : course.checkAt[course.checks?.includes(sec.to) === true ? sec.from : sec.to];
  if (before) return (layer < 0 ? course.toFinishBefore : course.toFinishBeforeByCheck?.[layer]) as Float64Array;
  return layer < 0 ? course.toFinish : (course.toFinishByCheck as Float64Array[])[layer];
}

export function raceSourceFrom(col: Collision, r: RaceCourse, goalsKept: number = GOALS_KEPT, weapons = true): CourseSource {
  const { course, kinds } = r;
  const W = course.width;
  const goals = new Map<string, PathGoal>();
  const cut = course.cuts?.[0];

  const inFlight = new Set(course.flights ?? []);
  const walked = new Set(course.path.filter((_, k) => !inFlight.has(k)));
  const flightTiles = new Set((course.flights ?? []).map((k) => course.path[k]).filter((t) => !walked.has(t)));
  const beyondCosts = new Map<Float64Array, Float64Array>();
  const beyondCost = (cost: Float64Array): Float64Array => {
    if (flightTiles.size === 0) return cost;
    let b = beyondCosts.get(cost);
    if (b === undefined) {
      b = cost.slice();
      for (const t of flightTiles) b[t] = Infinity;
      beyondCosts.set(cost, b);
    }
    return b;
  };

  const goalOf = (sec: Section, v: number, plain = false): PathGoal => {
    if (sec.tele === true) return sectionGoal(col, course, sec, kinds, v);

    const cost = raceGoalCost(course, sec);
    const c: Course = cost === course.toFinish ? course : { ...course, toFinish: cost };
    const tile = course.path[sec.to];

    const pass = plain ? undefined : passOf(course, sec);
    if (pass !== undefined && pass.door !== undefined) return passGoal(course, sec, v, pass, (x, u) => goalOf(x, u, true));
    const here = (course.vias ?? []).filter((w) => w.passTo === undefined && w.cut === sec.to && w.cut > 0 && w.cut < course.path.length - 1 && w.cut !== cut);
    if (here.length > 0) {
      const w = here[here.length - 1];
      const touch = course.path[w.at];
      const tx = touch % W;
      const ty = (touch - tx) / W;
      const zone: TileBox[] = [];
      for (const i of w.tiles) {
        const x = i % W;
        const y = (i - x) / W;
        if (Math.abs(x - tx) > BAND_RADIUS || Math.abs(y - ty) > BAND_RADIUS) continue;
        const last = zone[zone.length - 1];
        if (last !== undefined && last.y0 === y && last.x1 === x - 1) last.x1 = x;
        else zone.push({ x0: x, y0: y, x1: x, y1: y });
      }
      const field = Number.isFinite(c.toFinish[touch]) ? courseField(c, w.at, v) : undefined;
      const g: PathGoal = { zone, spots: [], stop: false, ...(w.cut !== w.at ? { enter: true } : { pass: true }) };
      return field === undefined ? g : { ...g, field };
    }

    if (course.checks !== undefined && course.checks.includes(sec.to)) {
      const number = col.teleNumberAtIndex(tile);
      const tx = tile % W;
      const ty = (tile - tx) / W;
      const pads: number[] = [];
      for (let y = Math.max(0, ty - BAND_RADIUS); y <= Math.min(course.height - 1, ty + BAND_RADIUS); y++) {
        for (let x = Math.max(0, tx - BAND_RADIUS); x <= Math.min(W - 1, tx + BAND_RADIUS); x++) {
          const i = y * W + x;
          if (i !== tile && (col.teleTypeAtIndex(i) !== TILE_TELECHECK || col.teleNumberAtIndex(i) !== number || kinds[i] !== CELL_FREE)) continue;
          pads.push(i);
        }
      }
      const onLine = sec.to === cut ? pads.filter((i) => col.tiles[i] === TILE_START || front(col, i) === TILE_START) : [];
      const zone: TileBox[] = [];
      for (const i of onLine.length > 0 ? onLine : pads) {
        const x = i % W;
        const y = (i - x) / W;
        const last = zone[zone.length - 1];
        if (last !== undefined && last.y0 === y && last.x1 === x - 1) last.x1 = x;
        else zone.push({ x0: x, y0: y, x1: x, y1: y });
      }
      const field = Number.isFinite(c.toFinish[tile]) ? courseField(c, sec.to, v) : undefined;
      const g: PathGoal = { zone, spots: [], stop: false, ...(onLine.length > 0 ? { enter: true } : { pass: true }) };
      return field === undefined ? g : { ...g, field };
    }

    if (cut !== undefined && sec.to === cut) {
      const field = Number.isFinite(c.toFinish[tile]) ? courseField(c, sec.to, v) : undefined;
      const g: PathGoal = { zone: raceLines(col).startBoxes, spots: [], stop: false, enter: true };
      return field === undefined ? g : { ...g, field };
    }
    const g = sectionGoal(col, c, sec, kinds, v);

    if (g.field !== undefined) for (const k of course.flights ?? []) if (k < sec.from && flightTiles.has(course.path[k])) g.field[course.path[k]] = Infinity;
    const top = c.toFinish[tile];

    if (sec.to === course.path.length - 1 || !Number.isFinite(top)) return g;
    return { ...g, beyond: { cost: beyondCost(c.toFinish), width: W, max: top, tx: tile % W, ty: Math.floor(tile / W), radius: BAND_RADIUS } };
  };
  return {
    kind: "race",
    course,
    kinds,
    cut: (every: number, fromPathIndex = 0): Section[] => passCut(course, cutFrom(course, every, fromPathIndex)),
    goal: (sec: Section, v: number = DEFAULT_SEARCH.v): PathGoal => {
      const pass = sec.tele === true ? undefined : passOf(course, sec);
      const key = sec.tele === true ? `tele|${sec.to}` : `gate|${sec.to}|${v}${pass !== undefined ? `|pass${pass.at}` : ""}`;
      let g = goals.get(key);
      if (g === undefined) {
        g = goalOf(sec, v);
        if (goals.size >= Math.max(1, goalsKept)) goals.delete(goals.keys().next().value as string);
        goals.set(key, g);
      }
      return g;
    },
    search: { gores: false, pickups: true },
    ...(weapons && weaponsNearCourse(col, course) ? { weapons: true as const } : {}),
    spawn: spawnRest(col, courseStartOf(course), true, true),
  };
}

export function raceSourceOf(col: Collision, goalsKept: number = GOALS_KEPT, mode: "strict" | "fallback" = "strict"): CourseSource | null {
  const r = raceSourceOrWhy(col, goalsKept, mode);
  return "why" in r ? null : r;
}
