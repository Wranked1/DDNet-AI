import type { Collision } from "../core/collision.ts";
import { HOOK_FLYING, HOOK_GRABBED, HOOK_IDLE } from "../core/characterCore.ts";
import type { CharacterCore } from "../core/characterCore.ts";
import { CFLAG_NOHOOK, PHYSICAL_SIZE, TILE_JETPACK_ENABLE, TILE_ENTITY_WEAPON_GRENADE, TILE_ENTITY_WEAPON_LASER, TILE_ENTITY_WEAPON_SHOTGUN, TILE_TELECHECKIN, TILE_TELECHECKINEVIL, TILE_TELEIN, TILE_TELEINEVIL, TILE_TELECHECKOUT, TILE_TELEOUT, TILE_SPEED_BOOST, TILE_SPEED_BOOST_OLD, TUNING, SERVER_TICK_SPEED } from "../core/tuning.ts";
import type { PlayerInput, TeeState } from "../core/types.ts";
import { WEAPON_GRENADE, WEAPON_GUN, WEAPON_LASER, WEAPON_NINJA, WEAPON_SHOTGUN, emptyInput } from "../core/types.ts";
import { freezeTicksOf, pickupsOf } from "../core/collision.ts";
import { laserOrderOpen, telegunInPlay } from "../core/clockwork.ts";
import { TRAJ_EVERY, libraryEntry, resolveAim, trajectoryNumbers } from "./segmentLibrary.ts";
import type { Candidate, LibraryEntry, SegmentLibrary } from "./segmentLibrary.ts";
import { SOLO_EXPAND_CAP, SOLO_PLAY_CAP, SOLO_RAYS, SOLO_RAY_FIELDS, SOLO_RAY_START_PX, SOLO_SUMMARY, WASM_SUMMARY_FIELDS, wasmMapForget, wasmSoloWorldOf } from "../core/wasmSim.ts";
import type { WasmSoloWorld } from "../core/wasmSim.ts";
import { FLAT_ALIVE, FLAT_DEEP_FROZEN, FLAT_FREEZE_LEFT, FLAT_JETPACK, FLAT_JUMPED, FLAT_WEAPON_GOT, FLAT_TICK, FLAT_HOOK_STATE, FLAT_HOOK_X, FLAT_HOOK_Y, FLAT_POS_X, FLAT_POS_Y, FLAT_PREV_X, FLAT_PREV_Y, FLAT_RELOAD, FLAT_STRIDE, FLAT_VEL_X, FLAT_VEL_Y, FLAT_WEAPON, NINJA_DURATION_TICKS, NINJA_FLAT_ACTIVATION_TICK, NINJA_FLAT_DIR_X, NINJA_FLAT_DIR_Y, NINJA_FLAT_HIT_0, NINJA_FLAT_LAST_WEAPON, NINJA_FLAT_MOVE_TIME, NINJA_FLAT_OLD_VEL, NINJA_SHIELD_TICK, SimWorld, flatStrideOf, ninjaFlatOffsetOf } from "../core/world.ts";

export type TileBox = { x0: number; y0: number; x1: number; y1: number };

export type PathBeyond = { cost: Float64Array; width: number; max: number; tx: number; ty: number; radius: number };

export type PathMinSpeed = { dx: number; dy: number; v: number };

export type CargoRestGoal = { row: number; x0: number; x1: number; stop?: true }[];

export type PathGoal = { zone: readonly TileBox[]; spots: readonly { tx: number; ty: number }[]; stop: boolean; enter?: boolean; thaw?: boolean; pass?: boolean; tele?: boolean; checkIn?: boolean; frozenIn?: boolean; field?: Float64Array; beyond?: PathBeyond; minSpeed?: PathMinSpeed; fieldOpen?: { door: number; field: Float64Array }; cargoRest?: CargoRestGoal; carrierZone?: readonly TileBox[]; cargoAlone?: true; cargoHeld?: true; carrierStop?: true; switchOff?: number; partnerPass?: true };

const TILE = 32;
const HALF = PHYSICAL_SIZE / 2;

const NO_KEYS: PlayerInput = emptyInput();

export function restSafe(sim: SimWorld, st: Float64Array, off: number, ticks: number): boolean {
  return restPlay(sim, st, off, ticks) >= 0;
}

function restPlay(sim: SimWorld, st: Float64Array, off: number, ticks: number): number {
  sim.loadFlat(0, st, off, sim.flatStride);
  sim.setInput(0, NO_KEYS);
  for (let t = 0; t < ticks; t++) {
    sim.step();
    if (!sim.isAlive(0) || sim.freezeTicksOf(0) > 0) return -(t + 1);
  }
  return ticks;
}

export function grounded(col: Collision, x: number, y: number): boolean {
  return col.isSolid(x + HALF, y + HALF + 5) || col.isSolid(x - HALF, y + HALF + 5);
}

export function speedAlong(d: { dx: number; dy: number }, vx: number, vy: number): number {
  return vx * d.dx + (vy > 0 && d.dy > 0 ? 0 : vy * d.dy);
}

export function goalReached(col: Collision, goal: PathGoal, x: number, y: number, vx: number, frozen: boolean, vy = 0): boolean {

  if (goal.cargoRest !== undefined) return false;
  if (frozen && goal.enter !== true) return false;
  const ms = goal.minSpeed;
  if (ms !== undefined && speedAlong(ms, vx, vy) < ms.v) return false;
  const tx = Math.trunc(x / TILE);
  const ty = Math.trunc(y / TILE);
  let inZone = false;
  for (const b of goal.zone) if (tx >= b.x0 && tx <= b.x1 && ty >= b.y0 && ty <= b.y1) inZone = true;
  if (!inZone) {
    const b = goal.beyond;
    if (b === undefined || Math.abs(tx - b.tx) > b.radius || Math.abs(ty - b.ty) > b.radius || tx < 0 || ty < 0 || tx >= b.width) return false;
    const c = b.cost[ty * b.width + tx];
    return c <= b.max;
  }
  if (goal.enter === true || goal.pass === true) return true;
  let near = false;
  for (const s of goal.spots) if (Math.max(Math.abs(x / TILE - (s.tx + 0.5)), Math.abs(y / TILE - (s.ty + 0.5))) <= 1) near = true;
  if (!near) return false;
  if (goal.stop && (!grounded(col, x, y) || Math.abs(vx) > 3)) return false;
  return true;
}

let frozenPass = false;
export function setFrozenPass(on: boolean): void {
  frozenPass = on;
}
export function frozenPassOn(): boolean {
  return frozenPass;
}

export function fieldZeroAt(col: Collision, goal: PathGoal, x: number, y: number): boolean {
  const f = goal.field;
  if (f === undefined) return false;
  const tx = Math.trunc(x / TILE);
  const ty = Math.trunc(y / TILE);
  if (tx < 0 || ty < 0 || tx >= col.width || ty >= col.height) return false;
  const v = f[ty * col.width + tx];
  return v !== undefined && v <= 0;
}

export type ZoneTable = { x0: number; y0: number; w: number; h: number; bits: Uint8Array };
const ZONE_TABLE_MAX_TILES = 1 << 20;
const zoneTables = new WeakMap<readonly TileBox[], ZoneTable | null>();
export function zoneTableOf(zone: readonly TileBox[]): ZoneTable | null {
  const kept = zoneTables.get(zone);
  if (kept !== undefined) return kept;
  let t: ZoneTable | null = null;
  if (zone.length > 0) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const b of zone) {
      x0 = Math.min(x0, b.x0);
      y0 = Math.min(y0, b.y0);
      x1 = Math.max(x1, b.x1);
      y1 = Math.max(y1, b.y1);
    }
    const X0 = Math.floor(x0);
    const Y0 = Math.floor(y0);
    const w = Math.ceil(x1) - X0 + 1;
    const h = Math.ceil(y1) - Y0 + 1;
    if (Number.isFinite(X0) && Number.isFinite(Y0) && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w * h <= ZONE_TABLE_MAX_TILES) {

      const bits = new Uint8Array(w * h);
      for (const b of zone) {
        const tx0 = Math.max(X0, Math.ceil(b.x0));
        const tx1 = Math.min(X0 + w - 1, Math.floor(b.x1));
        const ty0 = Math.max(Y0, Math.ceil(b.y0));
        const ty1 = Math.min(Y0 + h - 1, Math.floor(b.y1));
        for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) bits[(ty - Y0) * w + (tx - X0)] = 1;
      }
      t = { x0: X0, y0: Y0, w, h, bits };
    }
  }
  zoneTables.set(zone, t);
  return t;
}

export function goalReachedTabled(col: Collision, goal: PathGoal, table: ZoneTable | null, x: number, y: number, vx: number, frozen: boolean, vy: number): boolean {
  if (table === null) return goalReached(col, goal, x, y, vx, frozen, vy);

  if (goal.cargoRest !== undefined) return false;
  if (frozen && goal.enter !== true) return false;
  const ms = goal.minSpeed;
  if (ms !== undefined && speedAlong(ms, vx, vy) < ms.v) return false;
  const tx = Math.trunc(x / TILE);
  const ty = Math.trunc(y / TILE);

  const ix = tx - table.x0;
  const iy = ty - table.y0;
  const inZone = ix >= 0 && iy >= 0 && ix < table.w && iy < table.h && table.bits[iy * table.w + ix] === 1;
  if (!inZone) {
    const b = goal.beyond;
    if (b === undefined || Math.abs(tx - b.tx) > b.radius || Math.abs(ty - b.ty) > b.radius || tx < 0 || ty < 0 || tx >= b.width) return false;
    const c = b.cost[ty * b.width + tx];
    return c <= b.max;
  }
  if (goal.enter === true || goal.pass === true) return true;
  let near = false;
  for (const s of goal.spots) if (Math.max(Math.abs(x / TILE - (s.tx + 0.5)), Math.abs(y / TILE - (s.ty + 0.5))) <= 1) near = true;
  if (!near) return false;
  if (goal.stop && (!grounded(col, x, y) || Math.abs(vx) > 3)) return false;
  return true;
}

class MinHeap {
  ids: Int32Array;
  keys: Float64Array;
  len = 0;
  constructor(cap: number) {
    this.ids = new Int32Array(Math.max(16, cap));
    this.keys = new Float64Array(Math.max(16, cap));
  }
  clear(): void {
    this.len = 0;
  }
  push(id: number, key: number): void {
    if (this.len === this.ids.length) {
      const ids = new Int32Array(this.ids.length * 2);
      ids.set(this.ids);
      this.ids = ids;
      const keys = new Float64Array(this.keys.length * 2);
      keys.set(this.keys);
      this.keys = keys;
    }
    const { ids, keys } = this;
    let c = this.len++;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (keys[p] <= key) break;
      ids[c] = ids[p];
      keys[c] = keys[p];
      c = p;
    }
    ids[c] = id;
    keys[c] = key;
  }
  topKey(): number {
    return this.keys[0];
  }
  pop(): number {
    const { ids, keys } = this;
    const top = ids[0];
    const len = --this.len;
    if (len > 0) {
      const id = ids[len];
      const key = keys[len];
      let c = 0;
      for (;;) {
        const l = 2 * c + 1;
        if (l >= len) break;
        const r = l + 1;
        const m = r < len && keys[r] < keys[l] ? r : l;
        if (keys[m] >= key) break;
        ids[c] = ids[m];
        keys[c] = keys[m];
        c = m;
      }
      ids[c] = id;
      keys[c] = key;
    }
    return top;
  }
}

export const UNFREEZE_NEAR_TILES = 4;
export function unfreezeNear(col: Collision): Uint8Array {
  return drain(unfreezeNearGen(col, false));
}

const TABLE_ROWS_PER_YIELD = 8;
function* unfreezeNearGen(col: Collision, resumable: boolean): Generator<void, Uint8Array, void> {
  const TW = col.width;
  const TH = col.height;
  const near = new Uint8Array(TW * TH);
  const n = UNFREEZE_NEAR_TILES;
  for (let y = 0; y < TH; y++) {
    if (resumable && y % TABLE_ROWS_PER_YIELD === 0) yield;
    for (let x = 0; x < TW; x++) {
      if (!col.isUnFreeze(x * TILE + 16, y * TILE + 16)) continue;
      for (let dy = -n; dy <= n; dy++) {
        for (let dx = -n; dx <= n; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < TW && ny < TH) near[ny * TW + nx] = 1;
        }
      }
    }
  }
  return near;
}

export const UNFREEZE_BELOW_TILES = 16;
export function unfreezeBelow(col: Collision): Uint8Array {
  return drain(unfreezeBelowGen(col, false));
}
function* unfreezeBelowGen(col: Collision, resumable: boolean): Generator<void, Uint8Array, void> {
  const TW = col.width;
  const TH = col.height;
  const below = new Uint8Array(TW * TH);
  for (let x = 0; x < TW; x++) {
    if (resumable && x % TABLE_ROWS_PER_YIELD === 0) yield;

    let d = Infinity;
    for (let y = TH - 1; y >= 0; y--) {
      const px = x * TILE + 16;
      const py = y * TILE + 16;
      if (col.isSolid(px, py)) d = Infinity;
      else if (col.isUnFreeze(px, py)) d = 0;
      else d += 1;
      if (d <= UNFREEZE_BELOW_TILES) below[y * TW + x] = 1;
    }
  }
  return below;
}

export const DEAD_FREEZE_TICKS = 120;

export function deadFreezeTicksOf(col: Collision): number {
  return (freezeTicksOf(col) * DEAD_FREEZE_TICKS) / (3 * SERVER_TICK_SPEED);
}

export const RACE_FREEZE_TILE_TICKS = 30;

export function buildField(col: Collision, goal: PathGoal, v: number, nearU: Uint8Array, deadWall = false): Float64Array {
  return drain(buildFieldGen(col, goal, v, nearU, deadWall));
}

export const FIELD_POPS_PER_YIELD = 500;

export function drain<T>(g: Generator<unknown, T, void>): T {
  for (;;) {
    const r = g.next();
    if (r.done === true) return r.value;
  }
}

export function* buildFieldGen(col: Collision, goal: PathGoal, v: number, nearU: Uint8Array, deadWall = false): Generator<void, Float64Array, void> {
  const TW = col.width;
  const TH = col.height;
  const deadFreeze = deadFreezeTicksOf(col);
  const solidT = (x: number, y: number): boolean => col.isSolid(x * TILE + 16, y * TILE + 16);
  const freezeT = (x: number, y: number): boolean => col.isAnyFreeze(x * TILE + 16, y * TILE + 16);

  const fallU = deadWall ? yield* unfreezeBelowOfGen(col) : null;
  const teleIn = (i: number): boolean => {
    const t = col.teleTypeAtIndex(i);
    return (t === TILE_TELEIN || t === TILE_TELEINEVIL || t === TILE_TELECHECKIN || t === TILE_TELECHECKINEVIL) && col.teleNumberAtIndex(i) !== 0;
  };
  const wall = (x: number, y: number): boolean => {
    if (fallU === null) return false;
    const i = y * TW + x;
    return (freezeT(x, y) && nearU[i] === 0 && fallU[i] === 0) || teleIn(i);
  };
  const deathT = (x: number, y: number): boolean => col.isDeath(x * TILE + 16, y * TILE + 16);

  const field = new Float64Array(TW * TH);
  for (let i = 0; i < field.length; i += 131_072) {
    field.fill(Infinity, i, Math.min(field.length, i + 131_072));
    yield;
  }
  const heap = new MinHeap(1024);
  const inZone = (tx: number, ty: number): boolean => goal.zone.some((b) => tx >= b.x0 && tx <= b.x1 && ty >= b.y0 && ty <= b.y1);
  if (goal.enter === true || goal.pass === true) {

    const pass = goal.enter !== true;
    for (const b of goal.zone) {
      for (let ty = b.y0; ty <= b.y1; ty++) {
        for (let tx = b.x0; tx <= b.x1; tx++) {
          if (tx < 0 || ty < 0 || tx >= TW || ty >= TH || solidT(tx, ty) || deathT(tx, ty) || (pass && goal.tele !== true && freezeT(tx, ty)) || wall(tx, ty) || field[ty * TW + tx] === 0) continue;
          field[ty * TW + tx] = 0;
          heap.push(ty * TW + tx, 0);
        }
      }
    }
  } else {
    for (const s of goal.spots) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const tx = s.tx + dx;
          const ty = s.ty + dy;
          if (tx < 0 || ty < 0 || tx >= TW || ty >= TH) continue;
          if (solidT(tx, ty) || freezeT(tx, ty) || deathT(tx, ty) || !inZone(tx, ty)) continue;
          field[ty * TW + tx] = 0;
          heap.push(ty * TW + tx, 0);
        }
      }
    }
  }
  const step = TILE / v;
  yield;

  let tele = (goal.thaw === true || goal.tele === true) && !deadWall ? yield* teleEntrancesGen(col) : null;

  if (tele !== null && goal.checkIn === true && goal.tele === true && goal.zone.length === 1) {
    const exit = goal.zone[0].y0 * TW + goal.zone[0].x0;
    const entrance = tele.entrance.slice();
    const mine: number[] = [];
    for (let i = 0; i < entrance.length; i++) {
      if (i % 65_536 === 0) yield;
      const t = col.teleTypeAtIndex(i);
      if ((t !== TILE_TELECHECKIN && t !== TILE_TELECHECKINEVIL) || col.teleNumberAtIndex(i) === 0) continue;

      const x = i % TW;
      const y = (i - x) / TW;

      if (solidT(x, y) || deathT(x, y) || (freezeT(x, y) && (goal.frozenIn !== true || col.isDeepFreeze(x * TILE + 16, y * TILE + 16)))) continue;
      entrance[i] = 1;
      mine.push(i);
    }
    const byExit = new Map(tele.byExit);
    byExit.set(exit, [...(byExit.get(exit) ?? []), ...mine]);
    tele = { byExit, entrance };
  }
  let pops = 0;
  while (heap.len > 0) {
    if (++pops >= FIELD_POPS_PER_YIELD) {
      pops = 0;
      yield;
    }
    const d = heap.topKey();
    const i = heap.pop();
    if (d > field[i]) continue;
    if (tele !== null) {
      const ins = tele.byExit.get(i);
      if (ins !== undefined) {
        for (const e of ins) {
          if (d < field[e]) {
            field[e] = d;
            heap.push(e, d);
          }
        }
      }
    }
    const x = i % TW;
    const y = (i - x) / TW;

    const thaw = goal.thaw !== true && goal.enter !== true && freezeT(x, y) && nearU[i] === 0;

    const raceFreeze = goal.thaw === true && freezeT(x, y) ? RACE_FREEZE_TILE_TICKS : 0;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        if (ox === 0 && oy === 0) continue;
        const nx = x + ox;
        const ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= TW || ny >= TH) continue;
        if (solidT(nx, ny) || deathT(nx, ny)) continue;
        if (wall(nx, ny)) continue;
        if (ox !== 0 && oy !== 0 && (solidT(x + ox, y) || solidT(x, y + oy))) continue;
        let c = ox !== 0 && oy !== 0 ? step * Math.SQRT2 : step;
        if (thaw && !freezeT(nx, ny)) c += deadFreeze;
        c += raceFreeze;
        const ni = ny * TW + nx;
        if (tele !== null && tele.entrance[ni] === 1) continue;
        if (d + c < field[ni]) {
          field[ni] = d + c;
          heap.push(ni, d + c);
        }
      }
    }
  }
  return field;
}

type TeleEntrances = { byExit: Map<number, number[]>; entrance: Uint8Array };
const teleEntranceTables = new WeakMap<Collision, { revision: number; t: TeleEntrances }>();
function* teleEntrancesGen(col: Collision): Generator<void, TeleEntrances, void> {
  const kept = teleEntranceTables.get(col);
  if (kept !== undefined && kept.revision === col.revision) return kept.t;
  const revision = col.revision;
  const entrance = new Uint8Array(col.width * col.height);
  const byExit = new Map<number, number[]>();
  const types = col.teleType;
  const numbers = col.teleNumber;
  const t: TeleEntrances = { byExit, entrance };
  if (types === undefined || numbers === undefined) return t;
  for (let i = 0; i < types.length; i++) {
    if (i % 65_536 === 0) yield;
    if ((types[i] !== TILE_TELEIN && types[i] !== TILE_TELEINEVIL) || numbers[i] === 0) continue;
    const outs = col.teleOutsFor(numbers[i]);
    if (outs.length === 0) continue;
    const o = Math.trunc(outs[0].y / TILE) * col.width + Math.trunc(outs[0].x / TILE);
    entrance[i] = 1;
    const list = byExit.get(o) ?? [];
    list.push(i);
    byExit.set(o, list);
  }
  if (col.revision === revision) teleEntranceTables.set(col, { revision, t });
  return t;
}

export function trapFreeze(col: Collision): Uint8Array {
  return drain(trapFreezeGen(col, false));
}
function* trapFreezeGen(col: Collision, resumable: boolean): Generator<void, Uint8Array, void> {
  const TW = col.width;
  const TH = col.height;
  const trap = new Uint8Array(TW * TH);
  for (let x = 0; x < TW; x++) {
    if (resumable && x % TABLE_ROWS_PER_YIELD === 0) yield;
    let onSolid = true;
    for (let y = TH - 1; y >= 0; y--) {
      if (col.isSolid(x * TILE + 16, y * TILE + 16)) {
        onSolid = true;
        continue;
      }
      if (col.isAnyFreeze(x * TILE + 16, y * TILE + 16)) {
        if (onSolid) trap[y * TW + x] = 1;
        continue;
      }
      onSolid = false;
    }
  }
  return trap;
}

type MapTables = { revision: number; nearU: Uint8Array | null; fallU: Uint8Array | null; trap: Uint8Array | null; fields: Map<string, Float64Array> };
const mapTables = new WeakMap<Collision, MapTables>();

const MAX_FIELDS = 8;
function tablesOf(col: Collision): MapTables {
  let t = mapTables.get(col);
  if (t === undefined || t.revision !== col.revision) {
    t = { revision: col.revision, nearU: null, fallU: null, trap: null, fields: new Map() };
    mapTables.set(col, t);
  }
  return t;
}
export function unfreezeBelowOf(col: Collision): Uint8Array {
  const t = tablesOf(col);
  return (t.fallU ??= unfreezeBelow(col));
}

function* unfreezeBelowOfGen(col: Collision): Generator<void, Uint8Array, void> {
  const kept = tablesOf(col).fallU;
  if (kept !== null) return kept;
  const below = yield* unfreezeBelowGen(col, true);
  const t = tablesOf(col);
  t.fallU ??= below;
  return t.fallU;
}
export function unfreezeNearOf(col: Collision): Uint8Array {
  const t = tablesOf(col);
  return (t.nearU ??= unfreezeNear(col));
}
export function trapFreezeOf(col: Collision): Uint8Array {
  const t = tablesOf(col);
  return (t.trap ??= trapFreeze(col));
}

export function* prepareTablesGen(col: Collision): Generator<void, void, void> {
  if (tablesOf(col).nearU === null) {
    const near = yield* unfreezeNearGen(col, true);
    const t = tablesOf(col);
    t.nearU ??= near;
  }
  if (tablesOf(col).trap === null) {
    const trap = yield* trapFreezeGen(col, true);
    const t = tablesOf(col);
    t.trap ??= trap;
  }
}
function fieldKey(goal: PathGoal, v: number, deadWall: boolean): string {
  return `${goal.enter === true ? "enter|" : ""}${goal.pass === true ? "pass|" : ""}${goal.thaw === true ? "thaw|" : ""}${goal.tele === true ? "tele|" : ""}${goal.checkIn === true ? "cin|" : ""}${goal.frozenIn === true ? "fin|" : ""}${deadWall ? "wall|" : ""}${v}|${goal.zone.map((b) => `${b.x0},${b.y0},${b.x1},${b.y1}`).join(";")}|${goal.spots.map((s) => `${s.tx},${s.ty}`).join(";")}`;
}
export function fieldOf(col: Collision, goal: PathGoal, v: number, deadWall = false): Float64Array {
  return drain(fieldOfGen(col, goal, v, deadWall));
}

export function* fieldOfGen(col: Collision, goal: PathGoal, v: number, deadWall = false): Generator<void, Float64Array, void> {
  if (goal.field !== undefined) {

    yield* prepareTablesGen(col);
    return goal.field;
  }
  const key = fieldKey(goal, v, deadWall);
  const kept = tablesOf(col).fields.get(key);
  if (kept !== undefined) return kept;
  yield* prepareTablesGen(col);
  const nearU = unfreezeNearOf(col);
  yield;
  const f = yield* buildFieldGen(col, goal, v, nearU, deadWall);

  const t = tablesOf(col);
  if (t.revision === col.revision && t.nearU === nearU) {
    if (t.fields.size >= MAX_FIELDS && !t.fields.has(key)) t.fields.delete(t.fields.keys().next().value as string);
    t.fields.set(key, f);
  }
  return f;
}

export function prepareSearch(col: Collision, goal: PathGoal, v: number = DEFAULT_SEARCH.v): void {
  trapFreezeOf(col);
  fieldOf(col, goal, v);
}

export function preparedFields(col: Collision): number {
  const t = mapTables.get(col);
  return t === undefined || t.revision !== col.revision ? 0 : t.fields.size;
}

export const MACRO_TICKS = 4;

export type Macro = { dir: number; jump: number; hook: number; ang: number };

export const MACRO_WAIT = -1;
export const MACRO_ROOT = -2;

const HALF_FLAG = 1 << 24;
export const HALF_TICKS = 2;

export const THROW_DIRS = 64;

if (THROW_DIRS !== SOLO_RAYS) throw new Error(`pathfind: THROW_DIRS ${THROW_DIRS}, the module's rays ${SOLO_RAYS} (src/core/wasmSim.ts SOLO_RAYS, rust/ddsim lib.rs RAY_COUNT)`);
const ANG_X = new Float64Array(THROW_DIRS);
const ANG_Y = new Float64Array(THROW_DIRS);

const HOLD_X = new Float64Array(THROW_DIRS);
const HOLD_Y = new Float64Array(THROW_DIRS);
for (let i = 0; i < THROW_DIRS; i++) {
  ANG_X[i] = Math.cos((i / THROW_DIRS) * 2 * Math.PI);
  ANG_Y[i] = Math.sin((i / THROW_DIRS) * 2 * Math.PI);
}

export const encodeMacro = (m: Macro): number => (m.dir + 1) | (m.jump << 2) | (m.hook << 3) | (m.ang << 6);
export const decodeMacro = (c: number): Macro => ({ dir: (c & 3) - 1, jump: (c >> 2) & 1, hook: (c >> 3) & 7, ang: (c >> 6) & 63 });

export const FIRE_FLAG = 1 << 12;

export const ARM_FLAG = 1 << 22;
export const encodeArm = (m: Macro, weapon: number): number => encodeMacro(m) | ARM_FLAG | (weapon << 13);
export const armWeaponOf = (c: number): number => (c >= 0 && (c & ARM_FLAG) !== 0 ? (c >> 13) & 7 : -1);
export const encodeFire = (m: Macro, weapon: number, aim: number): number => encodeMacro(m) | FIRE_FLAG | (weapon << 13) | (aim << 16);
export const fireWeaponOf = (c: number): number => (c >= 0 && (c & FIRE_FLAG) !== 0 ? (c >> 13) & 7 : -1);
export const fireAimOf = (c: number): number => (c >> 16) & 63;

export const fireHeldAt = (c: number, t: number): boolean => c >= 0 && (c & FIRE_FLAG) !== 0 && (((c >> 13) & 7) === WEAPON_GUN || t < 2);

export function macroInput(code: number, t: number, startIdle: boolean, out: PlayerInput): PlayerInput {
  out.direction = 0;
  out.jump = 0;
  out.hook = 0;
  out.targetX = 0;
  out.targetY = -1;
  out.fire = 0;
  out.wantedWeapon = 0;
  if (code < 0) return out;
  const m = decodeMacro(code);
  if ((code & FIRE_FLAG) !== 0) {
    const a = fireAimOf(code);

    const w = (code >> 13) & 7;
    out.fire = w === WEAPON_GUN || t < 2 ? 1 : 0;
    out.wantedWeapon = w + 1;
    out.targetX = Math.round(ANG_X[a] * 256);
    out.targetY = Math.round(ANG_Y[a] * 256);
  } else if ((code & ARM_FLAG) !== 0) out.wantedWeapon = ((code >> 13) & 7) + 1;
  out.direction = m.dir;
  out.jump = m.jump === 1 && t < 2 ? 1 : 0;
  if (m.hook === 1) out.hook = 1;
  else if (m.hook === 3) out.hook = t < 2 ? 1 : 0;
  else if (m.hook === 2) {
    out.hook = startIdle || t >= 2 ? 1 : 0;
    out.targetX = Math.round(ANG_X[m.ang] * 256);
    out.targetY = Math.round(ANG_Y[m.ang] * 256);
  }
  return out;
}

const weaponTiles = new WeakMap<Collision, { revision: number; tiles: readonly number[] }>();
export function weaponTilesOf(col: Collision): readonly number[] {
  const kept = weaponTiles.get(col);
  if (kept !== undefined && kept.revision === col.revision) return kept.tiles;
  const found = new Set<number>();
  for (const p of pickupsOf(col).list) if (p.tile === TILE_ENTITY_WEAPON_GRENADE) found.add(Math.floor(p.y / TILE) * col.width + Math.floor(p.x / TILE));
  const front = col.frontIndex;
  const n = col.width * col.height;
  for (let i = 0; i < n; i++) if (col.rawTileAtIndex(i) === TILE_JETPACK_ENABLE || (front !== undefined && front[i] === TILE_JETPACK_ENABLE)) found.add(i);
  const out = [...found].sort((x, y) => x - y);
  weaponTiles.set(col, { revision: col.revision, tiles: out });
  return out;
}

export const mapHasWeapons = (col: Collision): boolean => weaponTilesOf(col).length > 0;

const shotgunTiles = new WeakMap<Collision, { revision: number; tiles: readonly number[] }>();
export function shotgunTilesOf(col: Collision): readonly number[] {
  const kept = shotgunTiles.get(col);
  if (kept !== undefined && kept.revision === col.revision) return kept.tiles;
  const found = new Set<number>();
  for (const p of pickupsOf(col).list) if (p.tile === TILE_ENTITY_WEAPON_SHOTGUN) found.add(Math.floor(p.y / TILE) * col.width + Math.floor(p.x / TILE));
  const out = [...found].sort((x, y) => x - y);
  shotgunTiles.set(col, { revision: col.revision, tiles: out });
  return out;
}
export const mapHasShotgun = (col: Collision): boolean => shotgunTilesOf(col).length > 0;

const laserTiles = new WeakMap<Collision, { revision: number; tiles: readonly number[] }>();
export function laserTilesOf(col: Collision): readonly number[] {
  const kept = laserTiles.get(col);
  if (kept !== undefined && kept.revision === col.revision) return kept.tiles;
  const found = new Set<number>();
  for (const p of pickupsOf(col).list) if (p.tile === TILE_ENTITY_WEAPON_LASER) found.add(Math.floor(p.y / TILE) * col.width + Math.floor(p.x / TILE));
  const out = [...found].sort((x, y) => x - y);
  laserTiles.set(col, { revision: col.revision, tiles: out });
  return out;
}
export const mapHasLaser = (col: Collision): boolean => laserTilesOf(col).length > 0;

export function describeProgram(codes: readonly number[], edgeTicks: readonly number[]): string {
  let at = 0;
  const parts: string[] = [];
  for (let e = 0; e < codes.length; e++) {
    const c = codes[e];
    if (c === MACRO_WAIT) parts.push(`${at}:wait${edgeTicks[e]}`);
    else {
      const m = decodeMacro(c);
      const rope = m.hook === 0 ? "" : m.hook === 1 ? "h" : m.hook === 3 ? "h2" : `T${Math.round((m.ang * 360) / THROW_DIRS)}`;
      const fw = fireWeaponOf(c);
      const aw = armWeaponOf(c);
      const shot = fw >= 0 ? `F${fw}@${Math.round((fireAimOf(c) * 360) / THROW_DIRS)}` : aw >= 0 ? `A${aw}` : "";
      parts.push(`${at}:${m.dir < 0 ? "L" : m.dir > 0 ? "R" : "-"}${m.jump ? "J" : ""}${rope}${shot}`);
    }
    at += edgeTicks[e];
  }
  return parts.join(" ");
}

export type PathSearchOpts = {

  maxNodes: number;

  maxExpansions: number;
  improveExpansions: number;

  timeLimitMs: number;

  w: number;

  v: number;

  pruneV?: number;

  pruneFieldV?: number;

  particles: number;
  dev: number;

  late: boolean;

  roots: boolean;

  maxAnchors: number;

  regionMargin: number;

  clearPx: number;
  clearCost: number;

  restTicks: number;

  gores: boolean;

  pickups?: boolean;

  anchorOrder: "spread" | "progress";

  throwJump: boolean;

  halfStep?: boolean;
  bucketCap?: number;

  corridor?: { states: Float64Array; lo: number; hi: number; px: number; graceTicks?: number } | null;

  weapons?: boolean;
  fireAims?: number;

  wasm?: boolean;

  shotgun?: boolean;

  shotgunLead?: boolean;

  laser?: boolean;
  log: boolean;
};

export const FIRE_AIMS = 6;
export const ROCKET_REACH = 80;
export const RELOAD_BUCKET = 8;

export const JET_AIMS = 8;

export const SHOTGUN_AIMS = 6;
export const SHOTGUN_WALL_PX = 400;
export const SHOTGUN_PASS_PX = 56;

export const SHOTGUN_LEAD_CACHE = 200_000;
export const SHOTGUN_WALL_CACHE = 20_000;

export const SHOT_FLIGHT_TICKS = 36;

export const FIRE_MAX_TICKS = MACRO_TICKS + SHOT_FLIGHT_TICKS;

export const FAR_REACH = 640;
export const FAR_AIMS = 4;

export function blastReachPx(strength: number): number {
  const s = Math.abs(strength);
  return s < 1 ? 0 : 48 + (135 - 48) * (1 - 1 / s);
}

export const CORRIDOR_GRACE_TICKS = 40;

export const REJOIN_PX = 12;
export const REJOIN_SPEED = 1.5;
export const REJOIN_PX_MAX = 96;

export const TELEPORT_PX = 64;

let fastMoves = false;
export function setFastMoves(on: boolean): void {
  fastMoves = on;
}
export function fastMovesOn(): boolean {
  return fastMoves;
}
export const FAST_MOVE_SLACK_PX = 16;
export const EXIT_START_PX = 2;

function rampAt(vx: number, vy: number): number {
  const value = Math.hypot(vx, vy) * 50;
  if (value < TUNING.velrampStart) return 1;
  return 1 / Math.pow(TUNING.velrampCurvature, (value - TUNING.velrampStart) / TUNING.velrampRange);
}

function speedupBoost(sp: { force: number; maxSpeed: number; type: number }, speed: number): number {
  if (sp.type === TILE_SPEED_BOOST_OLD) {
    if (sp.force === 255 && sp.maxSpeed !== 0) return Math.trunc(sp.maxSpeed / 5);
    return sp.force + 1;
  }
  if (sp.type === TILE_SPEED_BOOST) return Math.max(sp.force, speed) + 1;
  return 0;
}

export function teleportMove(col: Collision | null, wasX: number, wasY: number, x: number, y: number, vx0: number, vy0: number, vx1: number, vy1: number, fast = fastMoves): boolean {
  const dx = Math.abs(x - wasX);
  const dy = Math.abs(y - wasY);
  if (dx <= TELEPORT_PX && dy <= TELEPORT_PX) return false;
  if (!fast) return true;
  let ax = Math.max(Math.abs(vx0), Math.abs(vx1)) + FAST_MOVE_SLACK_PX;
  let ay = Math.max(Math.abs(vy0), Math.abs(vy1)) + FAST_MOVE_SLACK_PX;
  if (dx > ax || dy > ay) {

    const sp = col === null ? null : col.speedupAt(col.getMapIndex({ x: wasX, y: wasY }));
    const boost = sp === null ? 0 : speedupBoost(sp, Math.hypot(vx0, vy0));
    if (sp === null || boost === 0) return true;
    ax += Math.abs(sp.dirX) * boost;
    ay += Math.abs(sp.dirY) * boost;
    if (dx > ax || dy > ay) return true;
  }
  if (col === null) return false;

  const sx = x - vx1 * rampAt(vx1, vy1);
  const sy = y - vy1;
  const tx = Math.floor(sx / TILE);
  const ty = Math.floor(sy / TILE);
  if (tx < 0 || ty < 0 || tx >= col.width || ty >= col.height) return false;
  const t = col.teleTypeAtIndex(ty * col.width + tx);
  if (t !== TILE_TELEOUT && t !== TILE_TELECHECKOUT) return false;
  if (Math.abs(sx - (tx * TILE + TILE / 2)) > EXIT_START_PX || Math.abs(sy - (ty * TILE + TILE / 2)) > EXIT_START_PX) return false;

  return Math.abs(sx - wasX) > EXIT_START_PX || Math.abs(sy - wasY) > EXIT_START_PX;
}

export const wasmSoloStats = { refused: 0 };

const WASM_TS = -2;
const SCAN_PRUNED = 0;
const SCAN_GOAL = 1;
const SCAN_FULL = 2;
const SCAN_SHORT = 3;
const SOLO_PLAY_SUMMARY_STEP = 2 * WASM_SUMMARY_FIELDS;

const BEST_KEYS_FIRST = 1024;
const BEST_KEYS_OTHER = 16;

const THAW_WAIT_MAX_TICKS = 300;
const LYING_STILL_TICKS = 10;

export const DEFAULT_SEARCH: PathSearchOpts = {
  maxNodes: 300_000,
  maxExpansions: 80_000,
  improveExpansions: 15_000,
  timeLimitMs: 120_000,
  w: 1.0,
  v: 12,
  particles: 1,
  dev: 40,
  late: false,
  roots: false,
  maxAnchors: 6,
  regionMargin: 25,
  clearPx: 0,
  clearCost: 0,
  restTicks: 0,
  gores: false,
  anchorOrder: "spread",
  throwJump: false,
  log: false,
};

export type Route = {

  ticks: number;
  codes: number[];
  edgeTicks: number[];

  inputs: PlayerInput[];
  states: Float64Array;

  stride: number;
  expanded: number;
  nodes: number;
  ms: number;
  simTicks: number;

  freezes: number;

  rejoinAt?: number;

  stopped?: "time" | "nodes" | "expansions";

  segmentEnd?: boolean;
};

const KEY_CELLS = 2048;

export const NINJA_KEY_FIELDS = 8;
export const NINJA_KEY_BUCKET = 50;

const NINJA_NONE_SIG = new Array<number>(NINJA_KEY_FIELDS).fill(0).join(",");
export function ninjaKeyInto(buf: Float64Array, o: number, nj: number, out: Int32Array, at = 0): void {
  const held = buf[o + FLAT_WEAPON] === WEAPON_NINJA;
  if (!held) {
    for (let i = 0; i < NINJA_KEY_FIELDS; i++) out[at + i] = 0;
    return;
  }
  const act = buf[o + nj + NINJA_FLAT_ACTIVATION_TICK];
  const move = buf[o + nj + NINJA_FLAT_MOVE_TIME];
  const dashing = move > 0;
  const rem = NINJA_DURATION_TICKS - (buf[o + FLAT_TICK] - act);
  out[at] = 1;
  out[at + 1] = buf[o + nj + NINJA_FLAT_LAST_WEAPON];
  out[at + 2] = dashing ? move : 0;
  out[at + 3] = dashing ? Math.round(Math.atan2(buf[o + nj + NINJA_FLAT_DIR_Y], buf[o + nj + NINJA_FLAT_DIR_X]) * 32) : 0;
  out[at + 4] = dashing ? buf[o + nj + NINJA_FLAT_OLD_VEL] : 0;
  out[at + 5] = dashing && (buf[o + nj + NINJA_FLAT_HIT_0] !== 0 || buf[o + nj + NINJA_FLAT_HIT_0 + 1] !== 0 || buf[o + nj + NINJA_FLAT_HIT_0 + 2] !== 0 || buf[o + nj + NINJA_FLAT_HIT_0 + 3] !== 0) ? 1 : 0;
  out[at + 6] = Math.max(0, Math.min(64, buf[o + FLAT_RELOAD]));
  out[at + 7] = act === NINJA_SHIELD_TICK || rem < 0 ? 0 : 1 + Math.floor(rem / NINJA_KEY_BUCKET);
}

const NUM_KEY_MAP_KEEP = 1 << 16;

type BestMap = { get(k: number): number | undefined; set(k: number, v: number): unknown; clear(): void };

export class NumKeyMap implements BestMap {
  private keys: Float64Array;
  private vals: Float64Array;
  private used: Uint8Array;
  private mask: number;
  private count = 0;
  private nanVal: number | undefined = undefined;
  private readonly firstCap: number;

  constructor(capacity = 1024) {
    let cap = 16;
    while (cap < capacity * 2) cap *= 2;
    this.firstCap = cap;
    this.keys = new Float64Array(cap);
    this.vals = new Float64Array(cap);
    this.used = new Uint8Array(cap);
    this.mask = cap - 1;
  }

  get size(): number {
    return this.count + (this.nanVal === undefined ? 0 : 1);
  }

  private slot(k: number): number {
    const lo = k >>> 0;
    const hi = Math.floor(k / 4294967296) | 0;
    let h = Math.imul(lo ^ Math.imul(hi, 0x9e3779b1), 0x85ebca6b);
    h ^= h >>> 15;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 13;
    return h & this.mask;
  }

  get(k: number): number | undefined {
    if (k !== k) return this.nanVal;
    const keys = this.keys;
    const used = this.used;
    const mask = this.mask;
    for (let i = this.slot(k); ; i = (i + 1) & mask) {
      if (used[i] === 0) return undefined;
      if (keys[i] === k) return this.vals[i];
    }
  }

  set(k: number, v: number): this {
    if (k !== k) {
      this.nanVal = v;
      return this;
    }
    const keys = this.keys;
    const used = this.used;
    const mask = this.mask;
    let i = this.slot(k);
    for (; used[i] === 1; i = (i + 1) & mask) {
      if (keys[i] === k) {
        this.vals[i] = v;
        return this;
      }
    }
    used[i] = 1;
    keys[i] = k;
    this.vals[i] = v;
    if (++this.count * 2 > mask + 1) this.rehash((mask + 1) * 2);
    return this;
  }

  clear(): void {
    if (this.mask + 1 > NUM_KEY_MAP_KEEP) {
      this.keys = new Float64Array(this.firstCap);
      this.vals = new Float64Array(this.firstCap);
      this.used = new Uint8Array(this.firstCap);
      this.mask = this.firstCap - 1;
    } else if (this.count > 0) this.used.fill(0);
    this.count = 0;
    this.nanVal = undefined;
  }

  private rehash(cap: number): void {
    const keys = this.keys;
    const vals = this.vals;
    const used = this.used;
    this.keys = new Float64Array(cap);
    this.vals = new Float64Array(cap);
    this.used = new Uint8Array(cap);
    this.mask = cap - 1;
    for (let j = 0; j < used.length; j++) {
      if (used[j] === 0) continue;
      let i = this.slot(keys[j]);
      while (this.used[i] === 1) i = (i + 1) & this.mask;
      this.used[i] = 1;
      this.keys[i] = keys[j];
      this.vals[i] = vals[j];
    }
  }
}

export class PathSearcher {
  readonly col: Collision;
  readonly goal: PathGoal;
  readonly o: PathSearchOpts;
  readonly region: TileBox;
  private readonly sim: SimWorld;
  private restSim: SimWorld | null = null;
  private readonly core: CharacterCore;
  private readonly field: Float64Array;

  private readonly fieldOpen: Float64Array | null;
  private readonly openDoor: number;
  private readonly nearU: Uint8Array;

  private readonly fallU: Uint8Array | null;
  private readonly trap: Uint8Array;
  private readonly TW: number;
  private readonly TH: number;
  private readonly cellX0: number;
  private readonly cellY0: number;
  private readonly anchorCache = new Map<number, number[]>();
  private readonly P: number;

  private readonly S: number;
  private readonly W: number;
  private readonly nodeCap: number;

  private cap = 0;
  private pool = new Float64Array(0);
  private gArr = new Int32Array(0);
  private parent = new Int32Array(0);
  private codeArr = new Int32Array(0);
  private ticksArr = new Int16Array(0);
  private depthArr = new Int32Array(0);
  private readonly heap = new MinHeap(1024);
  private nNodes = 0;
  private readonly best: BestMap;

  private readonly bestEndless: BestMap;

  private readonly bestBySwitches = new Map<number, [BestMap, BestMap]>();
  private readonly buttons: boolean;

  private readonly ninjaAt: number;
  private readonly bestByNinja = new Map<BestMap, Map<string, BestMap>>();
  private readonly ninjaFlat: Float64Array;
  private readonly ninjaOut = new Int32Array(NINJA_KEY_FIELDS);

  private readonly wpn: boolean;

  private readonly telegun: boolean;

  private readonly shotgun: boolean;
  private readonly laser: boolean;
  private readonly bestByWeapons = new Map<number, [BestMap, BestMap]>();
  private readonly aimCache = new Map<number, number[]>();
  private readonly inp: PlayerInput = emptyInput();
  private readonly prevInp: PlayerInput = emptyInput();
  private readonly waitInp: PlayerInput = emptyInput();
  private readonly scratch: Float64Array;
  private readonly goalAt: Int32Array;
  private goalHit = false;
  private edgePen = 0;
  simTicks = 0;

  outOfStates = false;

  stoppedBy: Route["stopped"] = undefined;

  totalSim = 0;
  totalMs = 0;
  runs = 0;

  private rj: { states: Float64Array; total: number; grid: Map<number, number[]>; px: number; speed: number; reach: number; weapons: boolean } | null = null;
  private goalExtra = 0;
  private rejoinIdx = -1;
  private readonly regionAround: { tx: number; ty: number };

  private goalKind = 0;

  private readonly cor: CorridorGrid | null;
  private insideArr = new Uint8Array(0);
  private edgeArmed = false;
  private rootTick = 0;

  private segFieldAtMost: number | null = null;

  private wsolo: WasmSoloWorld | null = null;
  private goalTable: ZoneTable | null = null;

  private readonly typedKeys: boolean;

  wasmRefused = false;
  wasmEdges = 0;
  wasmFallbacks = 0;

  get flatStride(): number {
    return this.S;
  }

  constructor(col: Collision, goal: PathGoal, opts: Partial<PathSearchOpts>, regionAround: { tx: number; ty: number }) {
    this.col = col;
    this.goal = goal;
    this.regionAround = { ...regionAround };
    this.o = { ...DEFAULT_SEARCH, ...opts };
    if (this.o.particles < 1 || this.o.particles > 8) throw new Error(`particles ${this.o.particles}: 1 to 8`);

    this.sim = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: this.o.pickups ?? this.o.gores });
    this.sim.addTee(0, { x: regionAround.tx * TILE + 16, y: regionAround.ty * TILE + 16 });
    this.core = this.sim.coreOf(0) as CharacterCore;
    this.TW = col.width;
    this.TH = col.height;
    this.P = this.o.particles;
    this.S = this.sim.flatStride;
    this.W = this.S * this.P;
    this.buttons = col.switchButtonNumbers.length > 0;
    this.ninjaAt = ninjaFlatOffsetOf(col);
    this.ninjaFlat = new Float64Array(this.ninjaAt >= 0 ? this.S : 0);
    this.shotgun = this.o.shotgun === true && !laserOrderOpen(col);
    this.laser = this.o.laser === true && !laserOrderOpen(col);
    this.wpn = this.o.weapons === true && !this.o.gores && (this.o.pickups ?? false) && (mapHasWeapons(col) || (this.shotgun && mapHasShotgun(col)) || (this.laser && mapHasLaser(col)));
    this.telegun = telegunInPlay(col);

    this.nodeCap = Math.max(1, Math.floor((this.o.maxNodes * FLAT_STRIDE) / this.S));
    this.scratch = new Float64Array(this.W);
    this.goalAt = new Int32Array(this.P);
    const m = this.o.regionMargin;
    this.region = {
      x0: Math.min(regionAround.tx, ...goal.zone.map((b) => b.x0)) - m,
      x1: Math.max(regionAround.tx, ...goal.zone.map((b) => b.x1)) + m,
      y0: Math.min(regionAround.ty, ...goal.zone.map((b) => b.y0)) - m,
      y1: Math.max(regionAround.ty, ...goal.zone.map((b) => b.y1)) + m,
    };
    this.cellX0 = this.region.x0 * 4;
    this.cellY0 = this.region.y0 * 4;

    this.nearU = unfreezeNearOf(col);
    this.field = fieldOf(col, goal, this.o.v, this.o.gores);
    this.fieldOpen = goal.fieldOpen?.field ?? null;
    this.openDoor = goal.fieldOpen?.door ?? -1;
    this.fallU = this.o.gores ? unfreezeBelowOf(col) : null;
    this.trap = trapFreezeOf(col);
    this.cor = this.o.corridor ? buildCorridor(this.o.corridor, this.S) : null;

    if (this.o.wasm === true && this.P === 1 && !this.wpn && goal.fieldOpen === undefined) {
      try {
        this.wsolo = wasmSoloWorldOf(col, this.o.pickups ?? this.o.gores);
      } catch (e) {

        if (e instanceof WebAssembly.RuntimeError) wasmMapForget(col);
        this.wsolo = null;
        this.wasmRefused = true;
        wasmSoloStats.refused++;
        if (wasmSoloStats.refused === 1) console.error(`pathfind: PathSearchOpts.wasm is on and no module could be had (${e instanceof Error ? e.message : String(e)}): the TS core plays (said once a process)`);
      }
    }
    if (this.wsolo !== null) this.goalTable = zoneTableOf(goal.zone);

    this.typedKeys = this.wsolo !== null;
    this.best = this.newBest(BEST_KEYS_FIRST);
    this.bestEndless = this.newBest(BEST_KEYS_OTHER);
  }

  private newBest(capacity = BEST_KEYS_OTHER): BestMap {
    return this.typedKeys ? new NumKeyMap(capacity) : new Map<number, number>();
  }

  withOpts(opts: Partial<PathSearchOpts>): PathSearcher {
    return new PathSearcher(this.col, this.goal, { ...this.o, ...opts }, this.regionAround);
  }

  fieldAt(px: number, py: number): number {

    return this.fieldAtWith(px, py, this.fieldOpen !== null && !this.sim.switchActive(0, this.openDoor));
  }

  fieldAtWith(px: number, py: number, open: boolean): number {
    const tx = Math.floor(px / TILE);
    const ty = Math.floor(py / TILE);
    if (tx < 0 || ty < 0 || tx >= this.TW || ty >= this.TH) return Infinity;
    const field = open && this.fieldOpen !== null ? this.fieldOpen : this.field;
    let v = field[ty * this.TW + tx];
    if (!Number.isFinite(v)) {
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const nx = tx + ox;
          const ny = ty + oy;
          if (nx >= 0 && ny >= 0 && nx < this.TW && ny < this.TH) v = Math.min(v, field[ny * this.TW + nx] + TILE / this.o.v);
        }
      }
    }
    return v;
  }

  private h(): number {
    const c = this.core;
    let v = this.fieldAt(c.pos.x, c.pos.y);
    const left = this.sim.freezeTicksOf(0);
    if (left > 0) {
      const tx = Math.trunc(c.pos.x / TILE);
      const ty = Math.trunc(c.pos.y / TILE);
      if (tx >= 0 && ty >= 0 && tx < this.TW && ty < this.TH && this.nearU[ty * this.TW + tx] === 0) v = Math.max(v, left);
    }
    return v;
  }

  atGoal(w: SimWorld): boolean {
    const c = w.coreOf(0);
    if (c === undefined || !w.isAlive(0)) return false;
    return goalReached(this.col, this.goal, c.pos.x, c.pos.y, c.vel.x, w.freezeTicksOf(0) > 0, c.vel.y);
  }

  private bestOf(): BestMap {
    const base = this.bestOfBase();
    if (this.ninjaAt < 0) return base;

    let sig = NINJA_NONE_SIG;
    if (this.sim.activeWeaponOf(0) === WEAPON_NINJA) {
      this.sim.saveFlat(0, this.ninjaFlat, 0, this.S);
      ninjaKeyInto(this.ninjaFlat, 0, this.ninjaAt, this.ninjaOut);
      sig = this.ninjaOut.join(",");
    }
    let per = this.bestByNinja.get(base);
    if (per === undefined) this.bestByNinja.set(base, (per = new Map()));
    let m = per.get(sig);
    if (m === undefined) per.set(sig, (m = this.newBest()));
    return m;
  }

  ninjaKeyOfState(st: Float64Array, off = 0): string {
    if (this.ninjaAt < 0) return "";
    const out = new Int32Array(NINJA_KEY_FIELDS);
    ninjaKeyInto(st, off, this.ninjaAt, out);
    return out.join(",");
  }

  private bestOfBase(): BestMap {
    if (this.wpn) {

      const reload = Math.min(63, Math.ceil(this.sim.reloadOf(0) / RELOAD_BUCKET));

      const sig = (this.buttons ? this.sim.switchSignature(0) * 2048 : 0) + (this.sim.activeWeaponOf(0) & 7) * 256 + (this.core.jetpack ? 128 : 0) + ((this.sim.weaponBitsOf(0) >> WEAPON_GRENADE) & 1) * 64 + reload + (this.shotgun ? ((this.sim.weaponBitsOf(0) >> WEAPON_SHOTGUN) & 1) * 2 ** 43 : 0) + (this.telegun ? this.sim.telegunOf(0) * 2 ** 44 : 0) + (this.laser ? ((this.sim.weaponBitsOf(0) >> WEAPON_LASER) & 1) * 2 ** 48 : 0);
      let pair = this.bestByWeapons.get(sig);
      if (pair === undefined) this.bestByWeapons.set(sig, (pair = [this.newBest(), this.newBest()]));
      return this.core.endlessJump ? pair[1] : pair[0];
    }
    if (this.buttons) {
      const sig = this.sim.switchSignature(0);
      let pair = this.bestBySwitches.get(sig);
      if (pair === undefined) this.bestBySwitches.set(sig, (pair = [this.newBest(), this.newBest()]));
      return this.core.endlessJump ? pair[1] : pair[0];
    }
    return this.core.endlessJump ? this.bestEndless : this.best;
  }

  private keyOf(): number {
    const c = this.core;
    const cx = Math.max(0, Math.min(KEY_CELLS - 1, (c.pos.x >> 3) - this.cellX0));
    const cy = Math.max(0, Math.min(KEY_CELLS - 1, (c.pos.y >> 3) - this.cellY0));
    const vxb = Math.max(-63, Math.min(63, Math.round(c.vel.x))) + 64;
    const vyb = Math.max(-63, Math.min(63, Math.round(c.vel.y / 1.5))) + 64;
    const hs = c.hookState;
    const hp = hs === HOOK_GRABBED ? 2 : hs === HOOK_FLYING ? 1 : 0;
    let anc = 0;
    if (hp === 2) anc = ((c.hookPos.x >> 5) * 977 + (c.hookPos.y >> 5)) & 1023;
    else if (hp === 1) anc = (Math.round(Math.atan2(c.hookDir.y, c.hookDir.x) * 32) + 512) & 1023;
    const jb = c.jumped & 3;
    const left = this.sim.freezeTicksOf(0);
    const fz = left > 0 ? Math.min(7, 1 + (left >> 5)) : 0;
    return (((((((cx * KEY_CELLS + cy) * 128 + vxb) * 128 + vyb) * 4 + hp) * 1024 + anc) * 4 + jb) * 8) + fz;
  }

  private bucketOf(): number {
    const c = this.core;
    const hs = c.hookState;
    return (((Math.trunc(c.pos.y / TILE) * this.TW + Math.trunc(c.pos.x / TILE)) * 2 + ((c.jumped >> 1) & 1)) * 3 + (hs === HOOK_GRABBED ? 2 : hs === HOOK_FLYING ? 1 : 0)) * 2 + (c.endlessJump ? 1 : 0);
  }

  private bucketCount(buckets: Map<number, Map<number, number>>, add: boolean): number {
    const sig = this.buttons ? this.sim.switchSignature(0) : 0;
    let m = buckets.get(sig);
    if (m === undefined) buckets.set(sig, (m = new Map()));
    const b = this.bucketOf();
    const k = m.get(b) ?? 0;
    if (add) m.set(b, k + 1);
    return k;
  }

  keyOfState(st: Float64Array, off = 0): number {
    this.sim.loadFlat(0, st, off, this.S);
    return this.keyOf();
  }

  anchorSpec(): { maxAnchors: number; spread: boolean } {
    return { maxAnchors: this.o.maxAnchors, spread: this.o.anchorOrder !== "progress" };
  }

  anchorsFrom(x: number, y: number): number[] {
    const key = (x >> 3) * 8192 + (y >> 3);
    const cached = this.anchorCache.get(key);
    if (cached !== undefined) return cached;
    const groups: { tile: number; angs: number[] }[] = [];
    const reach = TUNING.hookLength - 4;
    const progress = this.o.anchorOrder === "progress";

    const rays = this.liveWasm() !== null ? this.hookRaysWasm(x, y, reach) : null;
    for (let i = 0; i < THROW_DIRS; i++) {
      let hitX: number;
      let hitY: number;
      if (rays !== null) {
        const o = rays.at + SOLO_RAY_FIELDS * i;
        const collision = rays.m[o];
        if (collision === 0 || (collision & CFLAG_NOHOOK) !== 0) continue;
        hitX = rays.m[o + 1];
        hitY = rays.m[o + 2];
        if (progress) {
          const r = this.col.intersectLineHook({ x: x + ANG_X[i] * SOLO_RAY_START_PX, y: y + ANG_Y[i] * SOLO_RAY_START_PX }, { x: x + ANG_X[i] * reach, y: y + ANG_Y[i] * reach });
          HOLD_X[i] = r.outBeforePos.x;
          HOLD_Y[i] = r.outBeforePos.y;
        }
      } else {
        const r = this.col.intersectLineHook({ x: x + ANG_X[i] * SOLO_RAY_START_PX, y: y + ANG_Y[i] * SOLO_RAY_START_PX }, { x: x + ANG_X[i] * reach, y: y + ANG_Y[i] * reach });
        if (r.collision === 0 || (r.collision & CFLAG_NOHOOK) !== 0) continue;
        if (progress) {
          HOLD_X[i] = r.outBeforePos.x;
          HOLD_Y[i] = r.outBeforePos.y;
        }
        hitX = r.outPos.x;
        hitY = r.outPos.y;
      }
      const tile = Math.trunc(hitY / TILE) * this.TW + Math.trunc(hitX / TILE);
      const g = groups.find((q) => q.tile === tile);
      if (g !== undefined) g.angs.push(i);
      else groups.push({ tile, angs: [i] });
    }
    let out = groups.map((g) => g.angs[Math.floor(g.angs.length / 2)]);
    if (out.length > this.o.maxAnchors) {
      out.sort((a, b) => a - b);
      const pick: number[] = [];
      if (progress) {

        const best = Math.ceil(this.o.maxAnchors / 2);
        const byField = out.map((a) => ({ a, f: this.fieldAt(HOLD_X[a], HOLD_Y[a]) })).sort((p, q) => p.f - q.f || p.a - q.a);
        for (let i = 0; i < best; i++) pick.push(byField[i].a);
        const rest = byField.slice(best).map((p) => p.a).sort((a, b) => a - b);
        const more = this.o.maxAnchors - best;
        for (let i = 0; i < more; i++) pick.push(rest[Math.floor((i * rest.length) / more)]);
        pick.sort((a, b) => a - b);
      } else {
        for (let i = 0; i < this.o.maxAnchors; i++) pick.push(out[Math.floor((i * out.length) / this.o.maxAnchors)]);
      }
      out = pick;
    }
    this.anchorCache.set(key, out);
    return out;
  }

  private hookRaysWasm(x: number, y: number, reach: number): { m: Float64Array; at: number } | null {
    const ws = this.wsolo as WasmSoloWorld;
    try {
      const at = ws.hookRays(x, y, reach);
      return { m: ws.mem(), at };
    } catch (e) {
      this.wasmTrapped(e);
      return null;
    }
  }

  macrosAt(st: Float64Array, off: number, out: number[]): number[] {
    this.sim.loadFlat(0, st, off, this.S);
    return this.macrosHere(out);
  }

  private macrosHere(out: number[]): number[] {
    out.length = 0;
    if (this.sim.freezeTicksOf(0) > 0) {
      out.push(MACRO_WAIT);
      return out;
    }
    const c = this.core;
    const attached = c.hookState === HOOK_GRABBED || c.hookState === HOOK_FLYING;
    const canJump = grounded(this.col, c.pos.x, c.pos.y) || (c.jumped & 2) === 0;
    for (let dir = -1; dir <= 1; dir++) {
      for (let jump = 0; jump <= (canJump ? 1 : 0); jump++) {
        out.push(encodeMacro({ dir, jump, hook: 0, ang: 0 }));
        if (attached) {
          out.push(encodeMacro({ dir, jump, hook: 1, ang: 0 }));
          out.push(encodeMacro({ dir, jump, hook: 3, ang: 0 }));
        }
      }
    }
    if (this.o.maxAnchors > 0) {
      const jumps = this.o.throwJump && canJump ? 1 : 0;
      for (const a of this.anchorsFrom(c.pos.x, c.pos.y)) for (let dir = -1; dir <= 1; dir++) for (let jump = 0; jump <= jumps; jump++) out.push(encodeMacro({ dir, jump, hook: 2, ang: a }));
    }

    if (this.wpn) {
      const hook = attached ? 1 : 0;
      const active = this.sim.activeWeaponOf(0);
      const bits = this.sim.weaponBitsOf(0);
      const ready = this.sim.reloadOf(0) === 0;
      if ((bits & (1 << WEAPON_GRENADE)) !== 0 && ready) {
        if (active === WEAPON_GRENADE) {
          for (const a of this.rocketAims(c.pos.x, c.pos.y)) for (let dir = -1; dir <= 1; dir++) for (let jump = 0; jump <= (canJump ? 1 : 0); jump++) out.push(encodeFire({ dir, jump, hook, ang: 0 }, WEAPON_GRENADE, a));
          if (c.tuning.explosionStrength < 0) for (const a of this.farAims(c.pos.x, c.pos.y)) for (let dir = -1; dir <= 1; dir++) out.push(encodeFire({ dir, jump: 0, hook, ang: 0 }, WEAPON_GRENADE, a));
        } else for (let dir = -1; dir <= 1; dir++) for (let jump = 0; jump <= (canJump ? 1 : 0); jump++) out.push(encodeArm({ dir, jump, hook, ang: 0 }, WEAPON_GRENADE));
      }

      if (this.shotgun && (bits & (1 << WEAPON_SHOTGUN)) !== 0 && ready) {
        if (active === WEAPON_SHOTGUN && this.o.shotgunLead === true) {

          const standing = grounded(this.col, c.pos.x, c.pos.y);
          for (let jump = 0; jump <= (canJump ? 1 : 0); jump++) {
            const vy = jump === 1 ? -(standing ? c.tuning.groundJumpImpulse : c.tuning.airJumpImpulse) : c.vel.y;
            for (const a of this.shotgunLeadAims(c.pos.x, c.pos.y, c.vel.x, vy, standing && jump === 0)) for (let dir = -1; dir <= 1; dir++) out.push(encodeFire({ dir, jump, hook, ang: 0 }, WEAPON_SHOTGUN, a));
          }
        } else if (active === WEAPON_SHOTGUN) {
          for (const a of this.shotgunAims(c.pos.x, c.pos.y)) for (let dir = -1; dir <= 1; dir++) for (let jump = 0; jump <= (canJump ? 1 : 0); jump++) out.push(encodeFire({ dir, jump, hook, ang: 0 }, WEAPON_SHOTGUN, a));
        } else for (let dir = -1; dir <= 1; dir++) out.push(encodeArm({ dir, jump: 0, hook, ang: 0 }, WEAPON_SHOTGUN));
      }

      if (this.laser && (bits & (1 << WEAPON_LASER)) !== 0 && ready) {
        if (active === WEAPON_LASER) {
          if (this.o.shotgunLead === true) {
            const standing = grounded(this.col, c.pos.x, c.pos.y);
            for (let jump = 0; jump <= (canJump ? 1 : 0); jump++) {
              const vy = jump === 1 ? -(standing ? c.tuning.groundJumpImpulse : c.tuning.airJumpImpulse) : c.vel.y;
              for (const a of this.shotgunLeadAims(c.pos.x, c.pos.y, c.vel.x, vy, standing && jump === 0)) for (let dir = -1; dir <= 1; dir++) out.push(encodeFire({ dir, jump, hook, ang: 0 }, WEAPON_LASER, a));
            }
          } else for (const a of this.shotgunAims(c.pos.x, c.pos.y)) for (let dir = -1; dir <= 1; dir++) for (let jump = 0; jump <= (canJump ? 1 : 0); jump++) out.push(encodeFire({ dir, jump, hook, ang: 0 }, WEAPON_LASER, a));
        } else for (let dir = -1; dir <= 1; dir++) out.push(encodeArm({ dir, jump: 0, hook, ang: 0 }, WEAPON_LASER));
      }

      if (c.jetpack) {
        if (active === WEAPON_GUN) {
          for (let a = 0; a < THROW_DIRS; a += THROW_DIRS / JET_AIMS) for (let dir = -1; dir <= 1; dir++) out.push(encodeFire({ dir, jump: 0, hook, ang: 0 }, WEAPON_GUN, a));
        } else if (ready) for (let dir = -1; dir <= 1; dir++) for (let jump = 0; jump <= (canJump ? 1 : 0); jump++) out.push(encodeArm({ dir, jump, hook, ang: 0 }, WEAPON_GUN));
      }
    }
    return out;
  }

  private readonly farCache = new Map<number, number[]>();
  farAims(x: number, y: number): number[] {
    const key = (x >> 3) * 8192 + (y >> 3);
    const cached = this.farCache.get(key);
    if (cached !== undefined) return cached;
    const start = PHYSICAL_SIZE * 0.75;
    const hit: number[] = [];
    for (let i = 0; i < THROW_DIRS; i += 2) {
      const r = this.col.intersectLine({ x: x + ANG_X[i] * start, y: y + ANG_Y[i] * start }, { x: x + ANG_X[i] * (start + FAR_REACH), y: y + ANG_Y[i] * (start + FAR_REACH) });
      if (r.collision === 0) continue;
      if (Math.hypot(r.outPos.x - x, r.outPos.y - y) <= start + ROCKET_REACH) continue;
      hit.push(i);
    }
    const out: number[] = [];
    for (let k = 0; k < Math.min(FAR_AIMS, hit.length); k++) out.push(hit[Math.floor((k * hit.length) / Math.min(FAR_AIMS, hit.length))]);
    this.farCache.set(key, out);
    return out;
  }

  private readonly shotgunCache = new Map<number, number[]>();
  shotgunAims(x: number, y: number): number[] {
    const key = (x >> 3) * 8192 + (y >> 3);
    const cached = this.shotgunCache.get(key);
    if (cached !== undefined) return cached;
    const tuning = this.core.tuning;
    const reach = tuning.laserReach;
    const best = new Map<number, { a: number; pass: number }>();
    for (let i = 0; i < THROW_DIRS; i += 2) {
      const from = { x, y };
      const r = this.col.intersectLine(from, { x: x + ANG_X[i] * reach, y: y + ANG_Y[i] * reach });
      if (r.collision === 0) continue;
      const d1 = Math.hypot(r.outBeforePos.x - x, r.outBeforePos.y - y);
      if (d1 > SHOTGUN_WALL_PX) continue;
      const pos = { x: r.outBeforePos.x, y: r.outBeforePos.y };
      const vel = { x: ANG_X[i] * 4, y: ANG_Y[i] * 4 };
      this.col.movePoint(pos, vel, 1.0, null);
      const len = Math.hypot(vel.x, vel.y);
      if (len === 0) continue;
      const ux = vel.x / len;
      const uy = vel.y / len;
      const energy = reach - (d1 + tuning.laserBounceCost);
      if (energy <= 0) continue;

      const along = Math.max(0, Math.min(energy, (x - pos.x) * ux + (y - pos.y) * uy));
      const nx = pos.x + ux * along;
      const ny = pos.y + uy * along;
      const pass = Math.hypot(nx - x, ny - y);
      if (pass > SHOTGUN_PASS_PX || along === 0) continue;
      if (this.col.intersectLine(pos, { x: nx, y: ny }).collision !== 0) continue;
      const sector = (Math.round((Math.atan2(pos.y - y, pos.x - x) / (2 * Math.PI)) * 8) + 8) & 7;
      const was = best.get(sector);
      if (was === undefined || pass < was.pass) best.set(sector, { a: i, pass });
    }
    const out = [...best.values()].sort((p, q) => p.pass - q.pass || p.a - q.a).slice(0, SHOTGUN_AIMS).map((p) => p.a);
    this.shotgunCache.set(key, out);
    return out;
  }

  private readonly shotgunLeadCache = new Map<number, number[]>();
  shotgunLeadAims(x: number, y: number, vx: number, vy: number, standing: boolean): number[] {
    const kx = Math.max(-64, Math.min(63, Math.round(vx / 2))) + 64;
    const ky = Math.max(-64, Math.min(63, Math.round(vy / 2))) + 64;
    const key = ((((x >> 3) * 8192 + (y >> 3)) * 128 + kx) * 128 + ky) * 2 + (standing ? 1 : 0);
    const cached = this.shotgunLeadCache.get(key);
    if (cached !== undefined) return cached;
    const tuning = this.core.tuning;
    const lead = Math.floor((SERVER_TICK_SPEED * tuning.laserBounceDelay) / 1000);
    const speed = Math.hypot(vx, vy) * 50;
    const ramp = speed < tuning.velrampStart ? 1 : 1 / Math.pow(tuning.velrampCurvature, (speed - tuning.velrampStart) / tuning.velrampRange);
    const px = x + vx * ramp * lead;
    const py = standing && vy >= 0 ? y : y + vy * lead + (tuning.gravity * lead * (lead + 1)) / 2;
    const walls = this.shotgunWalls(x, y);
    const best = new Map<number, { a: number; pass: number }>();
    for (let k = 0; k < walls.length; k += 6) {
      const bx = walls[k + 1];
      const by = walls[k + 2];
      const ux = walls[k + 3];
      const uy = walls[k + 4];
      const along = Math.max(0, Math.min(walls[k + 5], (px - bx) * ux + (py - by) * uy));
      if (along === 0) continue;
      const nx = bx + ux * along;
      const ny = by + uy * along;
      const pass = Math.hypot(nx - px, ny - py);
      if (pass > SHOTGUN_PASS_PX) continue;
      if (this.col.intersectLine({ x: bx, y: by }, { x: nx, y: ny }).collision !== 0) continue;
      const sector = (Math.round((Math.atan2(by - py, bx - px) / (2 * Math.PI)) * 8) + 8) & 7;
      const was = best.get(sector);
      if (was === undefined || pass < was.pass) best.set(sector, { a: walls[k], pass });
    }
    const out = [...best.values()].sort((p, q) => p.pass - q.pass || p.a - q.a).slice(0, SHOTGUN_AIMS).map((p) => p.a);
    if (this.shotgunLeadCache.size >= SHOTGUN_LEAD_CACHE) this.shotgunLeadCache.clear();
    this.shotgunLeadCache.set(key, out);
    return out;
  }

  private readonly shotgunWallCache = new Map<number, Float64Array>();
  private shotgunWalls(x: number, y: number): Float64Array {
    const key = (x >> 3) * 8192 + (y >> 3);
    const cached = this.shotgunWallCache.get(key);
    if (cached !== undefined) return cached;
    const tuning = this.core.tuning;
    const reach = tuning.laserReach;
    const found: number[] = [];
    for (let i = 0; i < THROW_DIRS; i++) {
      const r = this.col.intersectLine({ x, y }, { x: x + ANG_X[i] * reach, y: y + ANG_Y[i] * reach });
      if (r.collision === 0) continue;
      const d1 = Math.hypot(r.outBeforePos.x - x, r.outBeforePos.y - y);
      const energy = reach - (d1 + tuning.laserBounceCost);
      if (energy <= 0) continue;
      const pos = { x: r.outBeforePos.x, y: r.outBeforePos.y };
      const vel = { x: ANG_X[i] * 4, y: ANG_Y[i] * 4 };
      this.col.movePoint(pos, vel, 1.0, null);
      const len = Math.hypot(vel.x, vel.y);
      if (len === 0) continue;
      found.push(i, pos.x, pos.y, vel.x / len, vel.y / len, energy);
    }
    const out = Float64Array.from(found);
    if (this.shotgunWallCache.size >= SHOTGUN_WALL_CACHE) this.shotgunWallCache.clear();
    this.shotgunWallCache.set(key, out);
    return out;
  }

  rocketAims(x: number, y: number): number[] {
    const key = (x >> 3) * 8192 + (y >> 3);
    const cached = this.aimCache.get(key);
    if (cached !== undefined) return cached;
    const start = PHYSICAL_SIZE * 0.75;
    const best = new Map<number, { a: number; push: number }>();
    const reach = blastReachPx(this.core.tuning.explosionStrength);
    for (let i = 0; i < THROW_DIRS; i += 2) {
      const r = this.col.intersectLine({ x: x + ANG_X[i] * start, y: y + ANG_Y[i] * start }, { x: x + ANG_X[i] * (start + ROCKET_REACH), y: y + ANG_Y[i] * (start + ROCKET_REACH) });
      if (r.collision === 0) continue;
      const dx = x - r.outPos.x;
      const dy = y - r.outPos.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > reach) continue;
      const push = 1 - Math.min(1, Math.max(0, (d - 48) / (135 - 48)));
      const sector = (Math.round((Math.atan2(dy, dx) / (2 * Math.PI)) * 8) + 8) & 7;
      const was = best.get(sector);
      if (was === undefined || push > was.push) best.set(sector, { a: i, push });
    }
    const out = [...best.values()].sort((p, q) => q.push - p.push || p.a - q.a).slice(0, this.o.fireAims ?? FIRE_AIMS).map((p) => p.a);
    this.aimCache.set(key, out);
    return out;
  }

  private delay(j: number, d: number): number {
    if (j === 0) return 0;
    let x = (j * 2654435761 + d * 40503) >>> 0;
    x ^= x >>> 15;
    x = Math.imul(x, 2246822519) >>> 0;
    x ^= x >>> 13;
    return x & 1;
  }

  private inRegion(): boolean {
    const tx = this.core.pos.x / TILE;
    const ty = this.core.pos.y / TILE;
    const r = this.region;
    return tx >= r.x0 && tx <= r.x1 && ty >= r.y0 && ty <= r.y1;
  }

  private lyingInFreeze(): boolean {
    const c = this.core;
    return Math.abs(c.vel.x) < 0.3 && Math.abs(c.vel.y) < 0.6 && (this.col.isAnyFreeze(c.pos.x, c.pos.y) || this.sim.isDeepFrozen(0));
  }

  private goresEnds(frozen: boolean, wasX: number, wasY: number, wasVx: number, wasVy: number): boolean {
    const c = this.core;
    return this.goresEndsAt(frozen, c.pos.x, c.pos.y, wasX, wasY, wasVx, wasVy, c.vel.x, c.vel.y);
  }

  private teleported(wasX: number, wasY: number, wasVx: number, wasVy: number): boolean {
    const c = this.core;
    return teleportMove(this.col, wasX, wasY, c.pos.x, c.pos.y, wasVx, wasVy, c.vel.x, c.vel.y);
  }

  private clearancePenalty(): number {
    const c = this.core;
    const d = this.o.clearPx;
    const tx0 = Math.max(0, Math.trunc((c.pos.x - d) / TILE));
    const tx1 = Math.min(this.TW - 1, Math.trunc((c.pos.x + d) / TILE));
    const ty0 = Math.max(0, Math.trunc((c.pos.y - d) / TILE));
    const ty1 = Math.min(this.TH - 1, Math.trunc((c.pos.y + d) / TILE));
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) if (this.trap[ty * this.TW + tx] === 1) return this.o.clearCost;
    return 0;
  }

  private mayEnd(): boolean {
    if (this.rj !== null && this.rejoinCost() >= 0) return true;
    const at = this.segFieldAtMost;
    if (at === null || this.sim.freezeTicksOf(0) > 0) return false;
    const c = this.core;
    return grounded(this.col, c.pos.x, c.pos.y) && this.fieldAt(c.pos.x, c.pos.y) <= at;
  }

  setSegment(fieldAtMost: number | null): void {
    this.segFieldAtMost = fieldAtMost;
  }

  private segmentEnd(): boolean {
    const at = this.segFieldAtMost;
    if (at === null) return false;
    const sc = this.scratch;
    for (let j = 0; j < this.P; j++) {
      const o = j * this.S;
      if (sc[o + FLAT_FREEZE_LEFT] > 0 || !grounded(this.col, sc[o + FLAT_POS_X], sc[o + FLAT_POS_Y])) return false;
    }
    const f = this.fieldAt(sc[FLAT_POS_X], sc[FLAT_POS_Y]);
    if (!(f <= at)) return false;
    if (this.o.restTicks > 0) {
      if (this.restSim === null) {
        this.restSim = new SimWorld(this.col, { respawnDelayTicks: 1_000_000, pickups: this.o.pickups ?? this.o.gores });
        this.restSim.addTee(0, { x: 0, y: 0 });
      }
      const played = restPlay(this.restSim, sc, 0, this.o.restTicks);
      this.simTicks += Math.abs(played);
      if (played < 0) return false;
    }
    this.goalHit = true;
    this.goalKind = 2;
    this.goalExtra = Math.round(f);
    return true;
  }

  setRejoin(route: Route | null, lo: number, hi: number, tol?: { px?: number; speed?: number }, skip?: Uint8Array | null): void {
    if (route === null) {
      this.rj = null;
      return;
    }
    const px = tol?.px ?? REJOIN_PX;
    const speed = tol?.speed ?? REJOIN_SPEED;

    if (!(px >= 0 && px <= REJOIN_PX_MAX) || !(speed >= 0)) throw new Error(`rejoin tolerance px ${px}, speed ${speed}: px 0..${REJOIN_PX_MAX}, speed 0 or more`);
    const grid = new Map<number, number[]>();
    const N = route.states.length / this.S;
    hi = Math.min(hi, N - 1);
    for (let i = Math.max(0, lo); i <= hi; i++) {

      if (skip != null && skip[i] === 1) continue;
      const o = i * this.S;
      const k = Math.trunc(route.states[o + FLAT_POS_X] / TILE) * 8192 + Math.trunc(route.states[o + FLAT_POS_Y] / TILE);
      let l = grid.get(k);
      if (l === undefined) grid.set(k, (l = []));
      l.push(i);
    }

    this.rj = { states: route.states, total: N - 1, grid, px, speed, reach: Math.max(1, Math.ceil(px / TILE)), weapons: skip != null };
  }

  private rejoinCost(): number {
    const rj = this.rj;
    if (rj === null) return -1;
    const c = this.core;
    const fz = this.sim.freezeTicksOf(0) > 0;
    const hp = c.hookState === HOOK_GRABBED || c.hookState === HOOK_FLYING;
    const tx = Math.trunc(c.pos.x / TILE);
    const ty = Math.trunc(c.pos.y / TILE);
    const st = rj.states;
    const wGot = rj.weapons ? this.sim.weaponBitsOf(0) : 0;
    const jet = c.jetpack ? 1 : 0;
    let best = -1;
    const reach = rj.reach;
    for (let oy = -reach; oy <= reach; oy++) {
      for (let ox = -reach; ox <= reach; ox++) {
        const l = rj.grid.get((tx + ox) * 8192 + ty + oy);
        if (l === undefined) continue;
        for (const i of l) {
          const o = i * this.S;
          if (Math.abs(st[o + FLAT_POS_X] - c.pos.x) > rj.px || Math.abs(st[o + FLAT_POS_Y] - c.pos.y) > rj.px) continue;
          if (Math.abs(st[o + FLAT_VEL_X] - c.vel.x) > rj.speed || Math.abs(st[o + FLAT_VEL_Y] - c.vel.y) > rj.speed) continue;
          if (st[o + FLAT_FREEZE_LEFT] > 0 !== fz) continue;

          if (rj.weapons && (st[o + FLAT_WEAPON_GOT] !== wGot || st[o + FLAT_JETPACK] !== jet)) continue;
          const shs = st[o + FLAT_HOOK_STATE];
          if ((shs === HOOK_GRABBED || shs === HOOK_FLYING) !== hp) continue;
          const rem = rj.total - i;
          if (best < 0 || rem < best) {
            best = rem;
            this.rejoinIdx = i;
          }
        }
      }
    }
    return best;
  }

  private inTube(x: number, y: number): boolean {
    const c = this.cor as CorridorGrid;
    const cx = Math.floor(x / c.cell);
    const cy = Math.floor(y / c.cell);
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const l = c.grid.get((cx + ox) * CORRIDOR_ROW + cy + oy);
        if (l === undefined) continue;
        for (let i = 0; i < l.length; i += 2) {
          const dx = l[i] - x;
          const dy = l[i + 1] - y;
          if (dx * dx + dy * dy <= c.px2) return true;
        }
      }
    }
    return false;
  }

  private corridorOut(waiting: boolean): boolean {
    const c = this.core;
    if (this.inTube(c.pos.x, c.pos.y)) {
      this.edgeArmed = true;
      return false;
    }
    return this.edgeArmed || (!waiting && this.sim.tick - this.rootTick > (this.cor as CorridorGrid).grace);
  }

  private grow(need: number): void {
    if (need <= this.cap) return;
    const cap = Math.min(this.nodeCap + 1, Math.max(need, this.cap * 2, 4096));
    const pool = new Float64Array(cap * this.W);
    pool.set(this.pool);
    this.pool = pool;
    const g = new Int32Array(cap);
    g.set(this.gArr);
    this.gArr = g;
    const par = new Int32Array(cap);
    par.set(this.parent);
    this.parent = par;
    const code = new Int32Array(cap);
    code.set(this.codeArr);
    this.codeArr = code;
    const ticks = new Int16Array(cap);
    ticks.set(this.ticksArr);
    this.ticksArr = ticks;
    const depth = new Int32Array(cap);
    depth.set(this.depthArr);
    this.depthArr = depth;
    if (this.cor !== null) {
      const inside = new Uint8Array(cap);
      inside.set(this.insideArr);
      this.insideArr = inside;
    }
    this.cap = cap;
  }

  private resync(): void {
    const sc = this.scratch;
    for (let j = 0; j < this.P; j++) {
      const o = j * this.S;
      if (sc[o + FLAT_FREEZE_LEFT] > 0 || !grounded(this.col, sc[o + FLAT_POS_X], sc[o + FLAT_POS_Y])) return;
    }
    for (let j = 1; j < this.P; j++) sc.copyWithin(j * this.S, 0, this.S);
  }

  private playEdge(n: number, code: number, prevCode: number, depth: number, g: number, len = MACRO_TICKS): number {
    const { P, pool, sim, core, scratch, goalAt } = this;
    this.edgePen = 0;
    this.goalExtra = 0;
    this.goalHit = false;
    this.goalKind = 0;
    goalAt.fill(-1);
    const ws = this.cor === null && this.rj === null && !(this.o.clearCost > 0) ? this.liveWasm() : null;
    if (ws !== null) {
      const t = this.playEdgeWasm(ws, n, code, len);
      if (t !== WASM_TS) return t;
    }
    if (this.cor !== null) this.edgeArmed = this.insideArr[n] === 1;
    const base = n * this.W;
    if (code === MACRO_WAIT) {

      const e = this.waitInp;
      let maxT = 0;
      for (let j = 0; j < P; j++) {
        sim.loadFlat(0, pool, base + j * this.S, this.S);
        if (this.wpn) {
          sim.clearEntities();
          sim.clearInputEdges(0, fireHeldAt(prevCode, MACRO_TICKS - 1) ? 1 : 0);
        }
        let still = 0;
        let t = 0;
        while (sim.freezeTicksOf(0) > 0) {
          if (t >= THAW_WAIT_MAX_TICKS) return -1;
          const wasX = core.pos.x;
          const wasY = core.pos.y;
          const wasVx = core.vel.x;
          const wasVy = core.vel.y;
          sim.setInput(0, e);
          sim.step();
          this.simTicks++;
          t++;
          if (!sim.isAlive(0)) return -1;
          if (this.o.gores && this.teleported(wasX, wasY, wasVx, wasVy)) return -1;
          if (j === 0 && this.cor !== null && this.corridorOut(true)) return -1;
          if (this.lyingInFreeze()) {
            if (++still > LYING_STILL_TICKS) return -1;
          } else still = 0;
        }
        maxT = Math.max(maxT, t);
        sim.saveFlat(0, scratch, j * this.S, this.S);
      }

      if (maxT % 2 === 1) maxT++;
      for (let j = 0; j < P; j++) {
        sim.loadFlat(0, scratch, j * this.S, this.S);
        const extra = maxT - (sim.tick - pool[base + j * this.S + FLAT_TICK]);
        for (let t = 0; t < extra; t++) {
          const wasX = core.pos.x;
          const wasY = core.pos.y;
          const wasVx = core.vel.x;
          const wasVy = core.vel.y;
          sim.setInput(0, e);
          sim.step();
          this.simTicks++;
          if (!sim.isAlive(0)) return -1;
          if (this.o.gores && this.teleported(wasX, wasY, wasVx, wasVy)) return -1;
          if (j === 0 && this.cor !== null && this.corridorOut(true)) return -1;
        }
        if (this.atGoal(sim)) goalAt[j] = maxT;
        sim.saveFlat(0, scratch, j * this.S, this.S);
      }
      this.goalHit = goalAt.every((v) => v >= 0);
      if (!this.goalHit) this.segmentEnd();
      return maxT;
    }

    const firing = this.wpn && (code & FIRE_FLAG) !== 0;
    let playedTicks = len;
    for (let j = 0; j < P; j++) {
      sim.loadFlat(0, pool, base + j * this.S, this.S);
      if (this.wpn) {
        sim.clearEntities();
        sim.clearInputEdges(0, fireHeldAt(prevCode, MACRO_TICKS - 1) ? 1 : 0);
      }
      const dly = this.o.roots ? 0 : this.o.late ? Math.min(j, MACRO_TICKS - 1) : this.delay(j, depth);
      let startIdle = core.hookState === HOOK_IDLE;

      const ext = firing && P === 1;
      let t = 0;
      for (; t < len || (ext && t < len + SHOT_FLIGHT_TICKS && (sim.liveShotCount() > 0 || (t & 1) === 1)); t++) {
        let input: PlayerInput;
        if (t < dly) input = macroInput(prevCode, MACRO_TICKS - 1, false, this.prevInp);
        else {
          if (t === dly) startIdle = core.hookState === HOOK_IDLE;
          input = macroInput(code, t - dly, startIdle, this.inp);
        }
        const wasX = core.pos.x;
        const wasY = core.pos.y;
        const wasVx = core.vel.x;
        const wasVy = core.vel.y;
        sim.setInput(0, input);
        sim.step();
        this.simTicks++;
        if (!sim.isAlive(0)) return -1;
        const frozen = sim.freezeTicksOf(0) > 0;
        if (this.o.gores && this.goresEnds(frozen, wasX, wasY, wasVx, wasVy)) return -1;
        if (j === 0 && this.cor !== null && this.corridorOut(false)) return -1;
        if (j === 0 && this.o.clearCost > 0 && !frozen) this.edgePen += this.clearancePenalty();
        if (goalAt[j] < 0 && goalReached(this.col, this.goal, core.pos.x, core.pos.y, core.vel.x, frozen, core.vel.y) && !(firing && (fireHeldAt(code, t - dly) || sim.liveShotCount() > 0))) {
          goalAt[j] = t + 1;

          if (P === 1) {
            sim.saveFlat(0, scratch, 0, this.S);
            this.goalHit = true;
            this.rejoinIdx = -1;
            return t + 1;
          }
        }
        if (P === 1 && this.rj !== null && t % 2 === 1 && !(firing && (fireHeldAt(code, t - dly) || sim.liveShotCount() > 0))) {
          const rc = this.rejoinCost();
          if (rc >= 0) {
            sim.saveFlat(0, scratch, 0, this.S);
            this.goalHit = true;
            this.goalKind = 1;
            this.goalExtra = rc;
            return t + 1;
          }
        }
      }

      if (sim.freezeTicksOf(0) > 140 && this.lyingInFreeze()) return -1;
      if (firing && sim.liveShotCount() > 0) return -1;
      playedTicks = t;

      if (j === 0 && P > 1 && goalAt[0] < 0 && !this.mayEnd()) {
        if (!this.inRegion()) return -1;
        const b = this.bestOf().get(this.keyOf());
        if (b !== undefined && b <= g + len + Math.round(this.edgePen)) return -1;
      }
      sim.saveFlat(0, scratch, j * this.S, this.S);
    }

    const dev2 = this.o.dev * this.o.dev;
    for (let j = 1; j < P; j++) {
      const o = j * this.S;
      const dx = scratch[o + FLAT_POS_X] - scratch[FLAT_POS_X];
      const dy = scratch[o + FLAT_POS_Y] - scratch[FLAT_POS_Y];
      if (dx * dx + dy * dy > dev2) return -1;
      const fj = scratch[o + FLAT_FREEZE_LEFT];
      const f0 = scratch[FLAT_FREEZE_LEFT];
      if (fj > 0 !== f0 > 0 && Math.abs(fj - f0) > 4) return -1;
    }
    this.goalHit = goalAt.every((v) => v >= 0);

    if (!this.goalHit && P > 1 && this.rj !== null) {
      sim.loadFlat(0, scratch, 0, this.S);
      const rc = this.rejoinCost();
      if (rc >= 0) {
        this.goalHit = true;
        this.goalKind = 1;
        this.goalExtra = rc;
      }
    }
    if (!this.goalHit) this.segmentEnd();
    return firing && P === 1 ? playedTicks : len;
  }

  private liveWasm(): WasmSoloWorld | null {
    const ws = this.wsolo;
    if (ws !== null && ws.map.dead) this.wsolo = null;
    return this.wsolo;
  }

  private wasmTrapped(e: unknown): void {
    if (!(e instanceof WebAssembly.RuntimeError)) throw e;
    wasmMapForget(this.col);
    this.wsolo = null;
  }

  private playEdgeWasm(ws: WasmSoloWorld, n: number, code: number, len: number): number {
    try {
      const t = code === MACRO_WAIT ? this.waitWasm(ws, n * this.W) : this.macroWasm(ws, n * this.W, code, len);
      if (t === WASM_TS) this.wasmFallbacks++;
      else this.wasmEdges++;
      return t;
    } catch (e) {
      this.wasmTrapped(e);
      this.wasmFallbacks++;
      return WASM_TS;
    }
  }

  private scanTicks(m: Float64Array, at: number, step: number, len: number, played: number, x0: number, y0: number, vx0: number, vy0: number): number {
    let wasX = x0;
    let wasY = y0;
    let wasVx = vx0;
    let wasVy = vy0;
    for (let t = 0; t < len; t++) {
      if (t >= played) return t * 4 + SCAN_SHORT;
      const o = at + t * step;
      const x = m[o];
      const y = m[o + 1];
      if (m[o + 5] !== 1) return t * 4 + SCAN_PRUNED;
      const frozen = m[o + 4] > 0;
      if (this.o.gores && this.goresEndsAt(frozen, x, y, wasX, wasY, wasVx, wasVy, m[o + 2], m[o + 3])) return t * 4 + SCAN_PRUNED;
      if (goalReachedTabled(this.col, this.goal, this.goalTable, x, y, m[o + 2], frozen, m[o + 3])) return t * 4 + SCAN_GOAL;
      wasX = x;
      wasY = y;
      wasVx = m[o + 2];
      wasVy = m[o + 3];
    }
    return len * 4 + SCAN_FULL;
  }

  private endEdge(r: number, len: number, m: Float64Array, endAt: number): number {
    const t = r >> 2;
    const kind = r & 3;
    if (kind === SCAN_SHORT) throw new Error("PathSearcher.endEdge: a scan short of the edge's ticks (its caller plays the edge with the TS core)");
    if (kind === SCAN_PRUNED) {
      this.simTicks += t + 1;
      return -1;
    }
    if (kind === SCAN_GOAL) {
      this.simTicks += t + 1;
      this.goalAt[0] = t + 1;
      this.stateToScratch(m, endAt);
      this.goalHit = true;
      this.rejoinIdx = -1;
      return t + 1;
    }
    this.simTicks += len;

    if (m[endAt + FLAT_FREEZE_LEFT] > 140 && this.lyingInFreezeAt(m, endAt)) return -1;
    this.stateToScratch(m, endAt);
    this.segmentEnd();
    return len;
  }

  private macroWasm(ws: WasmSoloWorld, base: number, code: number, len: number): number {
    const pool = this.pool;

    const startIdle = pool[base + FLAT_HOOK_STATE] === HOOK_IDLE;
    ws.load(pool, base);
    for (let t = 0; t < len; t++) ws.setInput(t, macroInput(code, t, startIdle, this.inp));
    if (ws.play(len, false) < len) return WASM_TS;
    let m = ws.mem();
    const r = this.scanTicks(m, ws.summaryAt(0), SOLO_PLAY_SUMMARY_STEP, len, len, pool[base + FLAT_POS_X], pool[base + FLAT_POS_Y], pool[base + FLAT_VEL_X], pool[base + FLAT_VEL_Y]);
    if ((r & 3) === SCAN_PRUNED) return this.endEdge(r, len, m, -1);
    const t = r >> 2;
    if ((r & 3) === SCAN_GOAL && t < len - 1) {
      ws.reload();
      if (ws.play(t + 1, false) < t + 1) return WASM_TS;
    }
    ws.save();
    m = ws.mem();
    return this.endEdge(r, len, m, ws.endAt());
  }

  private waitWasm(ws: WasmSoloWorld, base: number): number {
    const pool = this.pool;
    if (!(pool[base + FLAT_FREEZE_LEFT] > 0)) return WASM_TS;
    const e = this.waitInp;
    ws.load(pool, base);
    for (let k = 0; k < SOLO_PLAY_CAP; k++) ws.setInput(k, e);
    let m = ws.mem();
    let wasX = pool[base + FLAT_POS_X];
    let wasY = pool[base + FLAT_POS_Y];
    let wasVx = pool[base + FLAT_VEL_X];
    let wasVy = pool[base + FLAT_VEL_Y];
    let t = 0;
    let still = 0;
    let end = -1;
    while (end < 0) {

      if (t >= THAW_WAIT_MAX_TICKS) {
        this.simTicks += t;
        return -1;
      }
      const want = Math.min(SOLO_PLAY_CAP, THAW_WAIT_MAX_TICKS - t);
      if (ws.play(want, true) < want) return WASM_TS;
      m = ws.mem();
      for (let k = 0; k < want; k++) {
        const o = ws.summaryAt(k);
        t++;
        if (this.waitTickEnds(m, o, wasX, wasY, wasVx, wasVy)) {
          this.simTicks += t;
          return -1;
        }
        const so = ws.stateAt(k);
        if (this.lyingInFreezeAt(m, so)) {
          if (++still > LYING_STILL_TICKS) {
            this.simTicks += t;
            return -1;
          }
        } else still = 0;
        wasX = m[o];
        wasY = m[o + 1];
        wasVx = m[o + 2];
        wasVy = m[o + 3];
        if (!(m[o + 4] > 0)) {
          end = so;
          break;
        }
      }
    }

    let maxT = t;
    if (maxT % 2 === 1) maxT++;
    const extra = maxT - (m[end + FLAT_TICK] - pool[base + FLAT_TICK]);
    let played = t;
    if (extra > 0) {
      if (extra > SOLO_PLAY_CAP) return WASM_TS;
      ws.load(m, end);
      if (ws.play(extra, true) < extra) return WASM_TS;
      m = ws.mem();
      for (let k = 0; k < extra; k++) {
        const o = ws.summaryAt(k);
        played++;
        if (this.waitTickEnds(m, o, wasX, wasY, wasVx, wasVy)) {
          this.simTicks += played;
          return -1;
        }
        wasX = m[o];
        wasY = m[o + 1];
        wasVx = m[o + 2];
        wasVy = m[o + 3];
      }
      end = ws.stateAt(extra - 1);
    }
    this.simTicks += played;
    if (m[end + FLAT_ALIVE] === 1 && goalReachedTabled(this.col, this.goal, this.goalTable, m[end + FLAT_POS_X], m[end + FLAT_POS_Y], m[end + FLAT_VEL_X], m[end + FLAT_FREEZE_LEFT] > 0, m[end + FLAT_VEL_Y])) this.goalAt[0] = maxT;
    this.stateToScratch(m, end);
    this.goalHit = this.goalAt[0] >= 0;
    if (!this.goalHit) this.segmentEnd();
    return maxT;
  }

  private waitTickEnds(m: Float64Array, o: number, wasX: number, wasY: number, wasVx: number, wasVy: number): boolean {
    if (m[o + 5] !== 1) return true;
    return this.o.gores && teleportMove(this.col, wasX, wasY, m[o], m[o + 1], wasVx, wasVy, m[o + 2], m[o + 3]);
  }

  private batchWs: WasmSoloWorld | null = null;
  private expandWasm(n: number, macros: readonly number[]): boolean {
    this.batchWs = null;
    const ws = this.liveWasm();
    if (ws === null || this.cor !== null || this.rj !== null || this.o.clearCost > 0 || macros.length === 0 || macros.length > SOLO_EXPAND_CAP || macros[0] === MACRO_WAIT) return false;
    try {
      ws.stage(this.pool, n * this.W);
      for (let k = 0; k < macros.length; k++) {
        const code0 = macros[k];
        const half = code0 >= HALF_FLAG;
        ws.setMacro(k, half ? code0 - HALF_FLAG : code0, half ? HALF_TICKS : MACRO_TICKS);
      }
      ws.expand(macros.length);
    } catch (e) {
      this.wasmTrapped(e);
      return false;
    }
    this.batchWs = ws;
    return true;
  }

  private playEdgeBatched(n: number, k: number, code: number, prevCode: number, depth: number, g: number, len: number): number {
    const ws = this.batchWs;
    if (ws === null || ws !== this.liveWasm()) return this.playEdge(n, code, prevCode, depth, g, len);
    let m = ws.mem();
    const played = m[ws.playedAt(k)];
    if (played < 0) return this.playEdge(n, code, prevCode, depth, g, len);
    const pool = this.pool;
    const base = n * this.W;
    const r = this.scanTicks(m, ws.expandSummaryAt(k, 0), SOLO_SUMMARY, len, played, pool[base + FLAT_POS_X], pool[base + FLAT_POS_Y], pool[base + FLAT_VEL_X], pool[base + FLAT_VEL_Y]);

    if ((r & 3) === SCAN_SHORT) return this.playEdge(n, code, prevCode, depth, g, len);
    let endAt = ws.expandStateAt(k);
    const t = r >> 2;
    if ((r & 3) === SCAN_GOAL && t < len - 1) {
      try {
        const startIdle = pool[base + FLAT_HOOK_STATE] === HOOK_IDLE;
        ws.load(pool, base);
        for (let u = 0; u <= t; u++) ws.setInput(u, macroInput(code, u, startIdle, this.inp));
        if (ws.play(t + 1, false) < t + 1) return this.playEdge(n, code, prevCode, depth, g, len);
        ws.save();
      } catch (e) {
        this.wasmTrapped(e);
        return this.playEdge(n, code, prevCode, depth, g, len);
      }
      m = ws.mem();
      endAt = ws.endAt();
    }

    this.edgePen = 0;
    this.goalExtra = 0;
    this.goalHit = false;
    this.goalKind = 0;
    this.goalAt.fill(-1);
    this.wasmEdges++;
    return this.endEdge(r, len, m, endAt);
  }

  private goresEndsAt(frozen: boolean, x: number, y: number, wasX: number, wasY: number, wasVx: number, wasVy: number, vx: number, vy: number): boolean {
    if (teleportMove(this.col, wasX, wasY, x, y, wasVx, wasVy, vx, vy)) return true;
    if (!frozen) return false;
    const tx = Math.trunc(x / TILE);
    const ty = Math.trunc(y / TILE);
    if (tx < 0 || ty < 0 || tx >= this.TW || ty >= this.TH) return true;
    const i = ty * this.TW + tx;
    return this.nearU[i] === 0 && (this.fallU === null || this.fallU[i] === 0);
  }

  private lyingInFreezeAt(m: Float64Array, at: number): boolean {
    return Math.abs(m[at + FLAT_VEL_X]) < 0.3 && Math.abs(m[at + FLAT_VEL_Y]) < 0.6 && (this.col.isAnyFreeze(m[at + FLAT_POS_X], m[at + FLAT_POS_Y]) || m[at + FLAT_DEEP_FROZEN] === 1);
  }

  private stateToScratch(m: Float64Array, at: number): void {
    const sc = this.scratch;
    for (let k = 0; k < this.S; k++) sc[k] = m[at + k];
  }

  search(starts: Float64Array, rootPrevCode: number, nodeBudget?: number): Route | null {
    return this.run(starts, rootPrevCode, nodeBudget, 1)[0] ?? null;
  }

  *searchGen(starts: Float64Array, rootPrevCode: number, nodeBudget?: number): Generator<number, Route | null, void> {
    return (yield* this.runGen(starts, rootPrevCode, nodeBudget, 1))[0] ?? null;
  }

  *searchManyGen(starts: Float64Array, rootPrevCode: number, nodeBudget: number, keep: number): Generator<number, Route[], void> {
    return yield* this.runGen(starts, rootPrevCode, nodeBudget, keep);
  }

  searchMany(starts: Float64Array, rootPrevCode: number, nodeBudget: number, keep: number): Route[] {
    return this.run(starts, rootPrevCode, nodeBudget, keep);
  }

  private run(starts: Float64Array, rootPrevCode: number, nodeBudget: number | undefined, keep: number): Route[] {
    const g = this.runGen(starts, rootPrevCode, nodeBudget, keep);
    for (;;) {
      const r = g.next();
      if (r.done === true) return r.value;
    }
  }

  private *runGen(starts: Float64Array, rootPrevCode: number, nodeBudget: number | undefined, keep: number): Generator<number, Route[], void> {
    const t0 = performance.now();
    const { P, o, heap } = this;
    const maxNodes = Math.min(this.nodeCap, nodeBudget ?? this.nodeCap);

    this.anchorCache.clear();
    this.best.clear();
    this.bestEndless.clear();
    this.bestBySwitches.clear();
    this.bestByWeapons.clear();
    this.bestByNinja.clear();
    this.aimCache.clear();
    this.farCache.clear();
    heap.clear();
    this.nNodes = 0;
    this.simTicks = 0;

    const goals: { node: number; parent: number; g: number; rejoin: number; segment: boolean }[] = [];
    let goalG = Infinity;
    let expanded = 0;
    let foundAtExp = 0;
    let stopped: Route["stopped"];
    let dropped = false;
    this.outOfStates = false;
    const add = (par: number, g: number, code: number, ticks: number, depth: number, src: Float64Array): number => {
      if (this.nNodes >= maxNodes) return -1;
      const n = this.nNodes++;
      this.grow(n + 1);

      if (this.typedKeys) {
        const pool = this.pool;
        const at = n * this.W;
        for (let k = 0; k < this.W; k++) pool[at + k] = src[k];
      } else this.pool.set(src.subarray(0, this.W), n * this.W);
      this.gArr[n] = g;
      this.parent[n] = par;
      this.codeArr[n] = code;
      this.ticksArr[n] = ticks;
      this.depthArr[n] = depth;
      return n;
    };
    const root = add(-1, 0, rootPrevCode, 0, 0, starts);
    this.sim.loadFlat(0, this.pool, 0, this.S);
    this.rootTick = this.sim.tick;

    if (this.cor !== null) this.insideArr[root] = 0;
    this.bestOf().set(this.keyOf(), 0);
    heap.push(root, o.w * this.h());
    const macros: number[] = [];
    const bucketCap = o.bucketCap ?? 0;
    const buckets = bucketCap > 0 ? new Map<number, Map<number, number>>() : null;

    const pruneShare = o.pruneV !== undefined && o.pruneV > 0 ? Math.min(1, (o.pruneFieldV ?? o.v) / o.pruneV) : 1;
    let lastLog = t0;
    let iter = 0;
    let yielded = 0;
    while (heap.len > 0) {
      if ((++iter & 3) === 0) {
        yield this.simTicks - yielded;
        yielded = this.simTicks;
      }
      const fTop = heap.topKey();
      const n = heap.pop();
      const g = this.gArr[n];

      if (g + ((fTop - g) / o.w) * pruneShare >= goalG) continue;
      if (goals.length > 0 && expanded - foundAtExp >= o.improveExpansions) break;
      this.sim.loadFlat(0, this.pool, n * this.W, this.S);

      if ((this.bestOf().get(this.keyOf()) ?? Infinity) < g) continue;
      if (buckets !== null) {
        if (this.bucketCount(buckets, false) >= bucketCap) continue;
        this.bucketCount(buckets, true);
      }
      if (expanded >= o.maxExpansions) {
        stopped = "expansions";
        break;
      }
      if (this.nNodes >= maxNodes - 100) {
        stopped = "nodes";
        break;
      }
      if ((expanded & 63) === 0 && performance.now() - t0 > o.timeLimitMs) {
        stopped = "time";
        break;
      }
      expanded++;
      const depth = this.depthArr[n];
      const prevCode = this.codeArr[n];
      this.macrosHere(macros);
      if (o.halfStep === true && macros[0] !== MACRO_WAIT) {
        const c = this.core;
        const attached = c.hookState === HOOK_GRABBED || c.hookState === HOOK_FLYING;
        const dir = prevCode >= 0 ? decodeMacro(prevCode).dir : 0;
        macros.push(HALF_FLAG + encodeMacro({ dir, jump: 0, hook: attached ? 1 : 0, ang: 0 }));
      }

      const batched = this.wsolo !== null && this.expandWasm(n, macros);
      for (let mi = 0; mi < macros.length; mi++) {
        const code0 = macros[mi];
        const half = code0 >= HALF_FLAG;
        const code = half ? code0 - HALF_FLAG : code0;
        const ticks = batched ? this.playEdgeBatched(n, mi, code, prevCode, depth, g, half ? HALF_TICKS : MACRO_TICKS) : this.playEdge(n, code, prevCode, depth, g, half ? HALF_TICKS : MACRO_TICKS);
        if (ticks < 0) continue;
        if (this.o.late && P > 1) this.resync();

        this.sim.loadFlat(0, this.scratch, 0, this.S);
        if (!this.inRegion()) continue;
        const g2 = g + ticks + Math.round(this.edgePen);
        if (g2 >= goalG) continue;
        if (this.goalHit) {
          const gTot = g2 + this.goalExtra;
          if (gTot >= goalG) continue;

          const same = goals.findIndex((q) => q.parent === n);
          if (same >= 0 && goals[same].g <= gTot) continue;
          const m = add(n, gTot, code, ticks, depth + 1, this.scratch);
          if (m >= 0) {
            if (this.cor !== null) this.insideArr[m] = this.edgeArmed ? 1 : 0;
            if (goals.length === 0) foundAtExp = expanded;
            if (same >= 0) goals.splice(same, 1);
            goals.push({ node: m, parent: n, g: gTot, rejoin: this.goalKind === 1 ? this.rejoinIdx : -1, segment: this.goalKind === 2 });
            goals.sort((a, b) => a.g - b.g);
            if (goals.length > keep) goals.length = keep;
            goalG = goals.length === keep ? goals[keep - 1].g : Infinity;
            if (o.log) console.error(`  goal ${gTot} ticks after ${((performance.now() - t0) / 1000).toFixed(1)} s, ${expanded} expanded`);
          }
          continue;
        }
        const k = this.keyOf();
        const seen = this.bestOf();
        const b = seen.get(k);

        if (b !== undefined && b <= g2) continue;

        if (buckets !== null && this.bucketCount(buckets, false) >= bucketCap) continue;
        seen.set(k, g2);
        const hv = this.h();
        if (!Number.isFinite(hv)) continue;
        const m = add(n, g2, code, ticks, depth + 1, this.scratch);
        if (m < 0) {
          dropped = true;
          continue;
        }
        if (this.cor !== null) this.insideArr[m] = this.edgeArmed ? 1 : 0;
        heap.push(m, g2 + o.w * hv);
      }
      if (o.log && performance.now() - lastLog > 5000) {
        lastLog = performance.now();
        console.error(`  ${((lastLog - t0) / 1000).toFixed(0)}s expanded ${expanded} nodes ${this.nNodes} open ${heap.len} best ${goalG === Infinity ? "-" : goalG}`);
      }
    }
    const ms = performance.now() - t0;
    this.outOfStates = goals.length === 0 && stopped === undefined && !dropped;
    this.stoppedBy = stopped;
    this.totalSim += this.simTicks;
    this.totalMs += ms;
    this.runs++;
    if (goals.length === 0 && o.log) console.error(`  no path: ${(ms / 1000).toFixed(1)} s, expanded ${expanded}, nodes ${this.nNodes}, sim ticks ${this.simTicks}${stopped !== undefined ? `, stopped by ${stopped}` : ""}`);
    const routes: Route[] = [];
    for (const q of goals) {
      const chain: number[] = [];
      for (let n = q.node; n > 0; n = this.parent[n]) chain.push(n);
      chain.reverse();
      const codes = chain.map((n) => this.codeArr[n]);
      const edgeTicks = chain.map((n) => this.ticksArr[n]);
      const route = replayProgram(this.sim, starts, codes, edgeTicks);
      routes.push({ ...route, expanded, nodes: this.nNodes, ms, simTicks: this.simTicks, rejoinAt: q.rejoin >= 0 ? q.rejoin : undefined, segmentEnd: q.segment || undefined, stopped });

      yield route.ticks;
    }
    return routes;
  }
}

type CorridorGrid = { grid: Map<number, number[]>; cell: number; px2: number; grace: number };

const CORRIDOR_ROW = 1 << 16;

function buildCorridor(c: NonNullable<PathSearchOpts["corridor"]>, stride: number): CorridorGrid {
  if (!(c.px > 0 && c.px < Infinity)) throw new Error(`corridor px ${c.px}: above 0`);
  const grace = c.graceTicks ?? CORRIDOR_GRACE_TICKS;
  if (!(grace >= 0)) throw new Error(`corridor graceTicks ${grace}: 0 or more`);
  const N = Math.floor(c.states.length / stride);
  const hi = Math.min(Math.floor(c.hi), N - 1);
  const lo = Math.max(0, Math.ceil(c.lo));
  if (!(lo <= hi)) throw new Error(`corridor states ${c.lo}..${c.hi} of ${N}: none`);
  const grid = new Map<number, number[]>();
  for (let i = lo; i <= hi; i++) {
    const x = c.states[i * stride + FLAT_POS_X];
    const y = c.states[i * stride + FLAT_POS_Y];
    const k = Math.floor(x / c.px) * CORRIDOR_ROW + Math.floor(y / c.px);
    let l = grid.get(k);
    if (l === undefined) grid.set(k, (l = []));

    if (l.length >= 2 && l[l.length - 2] === x && l[l.length - 1] === y) continue;
    l.push(x, y);
  }
  return { grid, cell: c.px, px2: c.px * c.px, grace };
}

export function replayProgram(sim: SimWorld, start: Float64Array, codes: readonly number[], edgeTicks: readonly number[], live: Uint8Array | null = null): Pick<Route, "ticks" | "codes" | "edgeTicks" | "inputs" | "states" | "freezes" | "stride"> {
  const S = sim.flatStride;
  sim.loadFlat(0, start, 0, S);

  if (sim.entityCount() > 0) sim.clearEntities();
  sim.clearInputEdges(0);
  const core = sim.coreOf(0) as CharacterCore;
  const total = edgeTicks.reduce((a, b) => a + b, 0);
  const inputs: PlayerInput[] = [];
  const states = new Float64Array((total + 1) * S);
  sim.saveFlat(0, states, 0, S);
  let ti = 0;
  let freezes = 0;
  let wasFrozen = sim.freezeTicksOf(0) > 0;
  for (let e = 0; e < codes.length; e++) {
    const startIdle = core.hookState === HOOK_IDLE;
    for (let t = 0; t < edgeTicks[e]; t++) {
      const inp = macroInput(codes[e], t, startIdle, emptyInput());
      inputs.push(inp);
      sim.setInput(0, inp);
      sim.step();
      ti++;
      sim.saveFlat(0, states, ti * S, S);
      if (live !== null) live[ti] = sim.liveShotCount() > 0 ? 1 : 0;
      const fr = sim.freezeTicksOf(0) > 0;
      if (fr && !wasFrozen) freezes++;
      wasFrozen = fr;
    }
  }
  return { ticks: inputs.length, codes: [...codes], edgeTicks: [...edgeTicks], inputs, states, freezes, stride: S };
}

export function shotLiveMask(codes: readonly number[], edgeTicks: readonly number[]): Uint8Array | null {
  return codes.some((c) => c >= 0 && (c & FIRE_FLAG) !== 0) ? new Uint8Array(edgeTicks.reduce((a, b) => a + b, 0) + 1) : null;
}

export function describeRoute(states: Float64Array, stride = FLAT_STRIDE): string {
  const n = states.length / stride;
  const parts: string[] = [];
  let was = false;
  for (let i = 0; i < n; i++) {
    const o = i * stride;
    const fz = states[o + FLAT_FREEZE_LEFT] > 0;
    const at = `(${Math.trunc(states[o + FLAT_POS_X] / TILE)},${Math.trunc(states[o + FLAT_POS_Y] / TILE)})`;
    if (fz && !was) parts.push(`freeze t${i} at ${at}`);
    if (!fz && was) parts.push(`thaw t${i} at ${at}`);
    was = fz;
  }
  return `${parts.join(", ")}; ropes on ${ropeTiles(states, stride).join(" ") || "none"}`;
}

export function ropeTiles(states: Float64Array, stride = FLAT_STRIDE): string[] {
  const n = states.length / stride;
  const ropes: string[] = [];
  for (let i = 1; i < n; i++) {
    const o = i * stride;
    if (states[o + FLAT_HOOK_STATE] !== HOOK_GRABBED || states[o - stride + FLAT_HOOK_STATE] === HOOK_GRABBED) continue;
    const tile = `(${Math.trunc(states[o + FLAT_HOOK_X] / TILE)},${Math.trunc(states[o + FLAT_HOOK_Y] / TILE)})`;
    if (!ropes.includes(tile)) ropes.push(tile);
  }
  return ropes;
}

export function trackDist(st: Float64Array, e: number, c: CharacterCore, frozen: boolean): number {
  const hsR = st[e + FLAT_HOOK_STATE] === HOOK_GRABBED ? 2 : st[e + FLAT_HOOK_STATE] === HOOK_FLYING ? 1 : 0;
  const hsP = c.hookState === HOOK_GRABBED ? 2 : c.hookState === HOOK_FLYING ? 1 : 0;
  return (
    Math.abs(st[e + FLAT_POS_X] - c.pos.x) +
    Math.abs(st[e + FLAT_POS_Y] - c.pos.y) +
    4 * (Math.abs(st[e + FLAT_VEL_X] - c.vel.x) + Math.abs(st[e + FLAT_VEL_Y] - c.vel.y)) +
    (hsR !== hsP ? 60 : 0) +
    (st[e + FLAT_FREEZE_LEFT] > 0 !== frozen ? 60 : 0)
  );
}

export type FollowOpts = {

  horizon: number;

  offRoute: number;
  nnMax: number;

  replanNodes: number;
  maxReplans: number;
  rejoin: boolean;

  aimThrows: boolean;

  keepTrack: boolean;

  lateCheck: boolean;
};

export const DEFAULT_FOLLOW: FollowOpts = { horizon: 30, offRoute: 120, nnMax: 40, replanNodes: 5000, maxReplans: 30, rejoin: true, aimThrows: false, keepTrack: false, lateCheck: false };

export function grabPoints(route: Route): Float64Array {
  const stride = route.stride;
  const n = route.inputs.length;
  const st = route.states;
  const out = new Float64Array(n * 2).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (route.inputs[i].hook !== 1 || st[i * stride + FLAT_HOOK_STATE] !== HOOK_IDLE) continue;
    let j = i + 1;
    while (j <= n && st[j * stride + FLAT_HOOK_STATE] === HOOK_FLYING) j++;
    if (j > n || st[j * stride + FLAT_HOOK_STATE] !== HOOK_GRABBED) continue;
    out[2 * i] = st[j * stride + FLAT_HOOK_X];
    out[2 * i + 1] = st[j * stride + FLAT_HOOK_Y];
  }
  return out;
}

const AIM_SLACK_PX = 2;

function aimed(input: PlayerInput, x: number, y: number, gx: number, gy: number, out: PlayerInput): PlayerInput {
  Object.assign(out, input);
  out.targetX = Math.round(gx - x);
  out.targetY = Math.round(gy - y);
  if (out.targetX === 0 && out.targetY === 0) out.targetY = -1;
  return out;
}

export class RouteFollower {
  route: Route;

  clock = -1;
  replans = 0;
  rejoins = 0;
  replanMs = 0;
  maxDist = 0;
  private replanHold = -1;
  private readonly o: FollowOpts;
  private readonly roll: SimWorld;
  private readonly empty = emptyInput();
  private readonly aimBuf = emptyInput();

  private lastSent: PlayerInput = emptyInput();

  private grabs: Float64Array | null = null;
  readonly searcher: PathSearcher;
  private readonly S: number;

  constructor(searcher: PathSearcher, route: Route, opts: Partial<FollowOpts> = {}) {
    this.S = flatStrideOf(searcher.col);
    this.searcher = searcher;
    this.route = route;
    this.o = { ...DEFAULT_FOLLOW, ...opts };
    this.roll = new SimWorld(searcher.col, { respawnDelayTicks: 1_000_000 });
    this.roll.addTee(0, { x: 0, y: 0 });
    this.setRoute(route);
  }

  private setRoute(route: Route): void {
    this.route = route;
    this.grabs = this.o.aimThrows ? grabPoints(route) : null;
  }

  private inputAt(i: number, x: number, y: number, vx: number, vy: number, out: PlayerInput): PlayerInput {
    const input = this.route.inputs[i];
    const g = this.grabs;
    if (g === null || Number.isNaN(g[2 * i])) return input;
    const o = i * this.S;
    const st = this.route.states;
    if (Math.abs(st[o + FLAT_POS_X] - x) <= AIM_SLACK_PX && Math.abs(st[o + FLAT_POS_Y] - y) <= AIM_SLACK_PX) return input;
    return aimed(input, x + vx / 2, y + vy / 2, g[2 * i], g[2 * i + 1], out);
  }

  private rollCost(pred: Float64Array, a: number, late: PlayerInput | null): number {
    const cur = this.route;
    const N = cur.states.length / this.S;
    const roll = this.roll;
    const core = roll.coreOf(0) as CharacterCore;
    roll.loadFlat(0, pred, 0, this.S);
    let behind = 0;
    if (late !== null) {
      roll.setInput(0, late);
      roll.step();
      if (!roll.isAlive(0)) return Infinity;
      behind = 1;
    }
    let played = 0;
    let along = 0;
    for (let k = behind; k < this.o.horizon; k++) {
      const i = Math.min(a + k - behind, N - 2);
      roll.setInput(0, this.inputAt(i, core.pos.x, core.pos.y, core.vel.x, core.vel.y, this.aimBuf));
      roll.step();
      played++;
      if (!roll.isAlive(0)) return Infinity;
      if (k % 3 === 2) along += trackDist(cur.states, Math.min(a + played, N - 1) * this.S, core, roll.freezeTicksOf(0) > 0);
      if (this.searcher.atGoal(roll)) break;
    }
    let c = trackDist(cur.states, Math.min(a + played, N - 1) * this.S, core, roll.freezeTicksOf(0) > 0) + along / 10;
    if (roll.freezeTicksOf(0) > 0 && Math.abs(core.vel.x) < 0.3 && Math.abs(core.vel.y) < 0.6 && (this.searcher.col.isAnyFreeze(core.pos.x, core.pos.y) || roll.isDeepFrozen(0))) c += 1000;
    return c;
  }

  decide(pred: Float64Array, now: number): PlayerInput {
    const cur = this.route;
    const N = cur.states.length / this.S;
    const roll = this.roll;
    const core = roll.coreOf(0) as CharacterCore;
    const frozen = pred[FLAT_FREEZE_LEFT] > 0;
    const px = pred[FLAT_POS_X];
    const py = pred[FLAT_POS_Y];
    const pvx = pred[FLAT_VEL_X];
    const pvy = pred[FLAT_VEL_Y];
    let input: PlayerInput | null = null;

    let fallback: PlayerInput | null = null;
    let fallbackClock = -1;
    if (this.clock >= 0) {
      const lo = Math.max(0, this.clock - 1);
      const hi = Math.min(N - 2, this.clock + 1);
      let bestA = -1;
      let bestC = Infinity;
      for (const a of [this.clock, this.clock - 1, this.clock + 1]) {
        if (a < lo || a > hi) continue;
        let c = this.rollCost(pred, a, null);
        if (this.o.lateCheck && c < Infinity) c = Math.max(c, this.rollCost(pred, a, this.lastSent));
        if (c === Infinity) continue;
        c += 5 * Math.abs(a - this.clock);
        if (c < bestC) {
          bestC = c;
          bestA = a;
        }
      }
      if (bestA >= 0 && bestC <= this.o.offRoute) {
        input = this.inputAt(bestA, px, py, pvx, pvy, emptyInput());
        this.clock = bestA + 2;
        this.maxDist = Math.max(this.maxDist, bestC);
      } else if (bestA >= 0 && this.o.keepTrack) {
        fallback = this.inputAt(bestA, px, py, pvx, pvy, emptyInput());
        fallbackClock = bestA + 2;
      }
    } else {

      roll.loadFlat(0, pred, 0, this.S);
      let bi = -1;
      let bd = Infinity;
      for (let i = 0; i <= Math.min(N - 2, 40); i++) {
        const d = trackDist(cur.states, i * this.S, core, frozen);
        if (d < bd) {
          bd = d;
          bi = i;
        }
      }
      if (bi >= 0 && bd <= this.o.nnMax) {
        input = this.inputAt(bi, px, py, pvx, pvy, emptyInput());
        this.clock = bi + 2;
        this.maxDist = Math.max(this.maxDist, bd);
      }
    }
    return (this.lastSent = this.choose(input, pred, now, fallback, fallbackClock));
  }

  private choose(input: PlayerInput | null, pred: Float64Array, now: number, fallback: PlayerInput | null, fallbackClock: number): PlayerInput {
    if (input !== null) return input;
    if (pred[FLAT_FREEZE_LEFT] > 0 || this.replans >= this.o.maxReplans || now < this.replanHold) {
      if (fallback !== null) {
        this.clock = fallbackClock;
        return fallback;
      }
      if (this.clock >= 0) this.clock += 2;
      return this.empty;
    }
    return this.replan(pred, now, fallback, fallbackClock);
  }

  private replan(pred: Float64Array, now: number, fallback: PlayerInput | null, fallbackClock: number): PlayerInput {
    this.replans++;
    const t0 = performance.now();
    const s = this.searcher;

    const starts = particleStarts(s.col, pred, s.o.particles, s.o.late ? 0 : 2);
    const cur = this.route;
    if (this.o.rejoin) s.setRejoin(cur, 0, cur.states.length / this.S - 1);
    let r = s.search(starts, MACRO_ROOT, this.o.replanNodes);
    s.setRejoin(null, 0, 0);
    if (r !== null && r.rejoinAt !== undefined) {

      const ri = r.rejoinAt;
      const N0 = cur.states.length / this.S;
      const inputs = [...r.inputs, ...cur.inputs.slice(ri)];
      const states = new Float64Array((inputs.length + 1) * this.S);
      states.set(r.states.subarray(0, (r.inputs.length + 1) * this.S), 0);
      states.set(cur.states.subarray((ri + 1) * this.S, N0 * this.S), (r.inputs.length + 1) * this.S);
      r = { ...r, inputs, states, ticks: inputs.length };
      this.rejoins++;
    }
    this.replanMs += performance.now() - t0;
    if (r === null) {
      this.replanHold = now + 10;
      if (fallback !== null) {
        this.clock = fallbackClock;
        return fallback;
      }
      this.clock = -1;
      return this.empty;
    }
    this.setRoute(r);
    this.clock = 2;
    return this.inputAt(0, pred[FLAT_POS_X], pred[FLAT_POS_Y], pred[FLAT_VEL_X], pred[FLAT_VEL_Y], emptyInput());
  }
}

export type WalkResult = {

  arrive: number;
  died: boolean;
  replans: number;
  rejoins: number;
  freezes: number;
  maxDist: number;
  decisions: number;
  followMs: number;
  replanMs: number;

  end?: string;
};

export type LiveWalk = { lag: number; jitter: number; seed: number; maxTicks: number; onTick?: (world: SimWorld, t: number) => void };

export const PRED_OFFSETS = [-1, 0, 1, 2];
export function liveLoop(
  col: Collision,
  start: { x: number; y: number },
  walk: LiveWalk,
  decide: (preds: Float64Array, now: number) => PlayerInput,
  atGoal: (w: SimWorld) => boolean,
): { arrive: number; died: boolean; freezes: number; decisions: number; ms: number; end?: string } {
  const { lag, jitter, maxTicks } = walk;
  const S = flatStrideOf(col);
  const world = new SimWorld(col, { respawnDelayTicks: 1_000_000 });
  world.addTee(0, start);
  const pred = new SimWorld(col, { respawnDelayTicks: 1_000_000 });
  pred.addTee(0, start);
  let s = walk.seed * 7919 + 17;
  const rnd = (): number => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

  const pending: { at: number; input: PlayerInput }[] = [];
  const sentNom: { atNom: number; input: PlayerInput }[] = [];
  let held: PlayerInput = emptyInput();
  let heldNom: PlayerInput = emptyInput();
  let lastLanding = -1;
  let freezes = 0;
  let wasFrozen = false;
  let decisions = 0;
  let ms = 0;
  const snap = new Float64Array(S);
  const preds = new Float64Array(S * PRED_OFFSETS.length);
  const last = PRED_OFFSETS[PRED_OFFSETS.length - 1];
  for (let T = 0; T < maxTicks; T++) {
    if (T % 2 === 0) {
      decisions++;
      const tf = performance.now();
      world.saveFlat(0, snap, 0, S);
      pred.loadFlat(0, snap, 0, S);
      let h2 = heldNom;
      let pi = 0;
      while (pi < sentNom.length && sentNom[pi].atNom < T) pi++;
      for (let k = T; ; k++) {

        const off = k - T - lag;
        for (let n = 0; n < PRED_OFFSETS.length; n++) if (PRED_OFFSETS[n] === off || (PRED_OFFSETS[n] < -lag && k === T)) pred.saveFlat(0, preds, n * S, S);
        if (off >= last) break;
        while (pi < sentNom.length && sentNom[pi].atNom <= k) h2 = sentNom[pi++].input;
        pred.setInput(0, h2);
        pred.step();
      }
      const input = decide(preds, T);
      ms += performance.now() - tf;
      let at = T + lag + (rnd() < jitter ? 1 : 0);
      if (at < lastLanding) at = lastLanding;
      lastLanding = at;
      pending.push({ at, input });
      sentNom.push({ atNom: T + lag, input });
    }
    while (pending.length > 0 && pending[0].at <= T) held = (pending.shift() as { input: PlayerInput }).input;
    while (sentNom.length > 0 && sentNom[0].atNom <= T) heldNom = (sentNom.shift() as { input: PlayerInput }).input;
    world.setInput(0, held);
    world.step();
    walk.onTick?.(world, T);
    if (!world.isAlive(0)) return { arrive: -1, died: true, freezes, decisions, ms };
    const fr = world.freezeTicksOf(0) > 0;
    if (fr && !wasFrozen) freezes++;
    wasFrozen = fr;
    if (atGoal(world)) return { arrive: T + 1, died: false, freezes, decisions, ms };
  }
  const c = world.coreOf(0) as CharacterCore;
  return { arrive: -1, died: false, freezes, decisions, ms, end: `(${(c.pos.x / TILE).toFixed(1)},${(c.pos.y / TILE).toFixed(1)}) v(${c.vel.x.toFixed(1)},${c.vel.y.toFixed(1)}) frozen ${world.freezeTicksOf(0)}` };
}

export function followRoute(searcher: PathSearcher, route: Route, start: { x: number; y: number }, walk: LiveWalk & { follow?: Partial<FollowOpts> }): WalkResult {
  const follower = new RouteFollower(searcher, route, walk.follow);
  const S = flatStrideOf(searcher.col);
  const nominal = PRED_OFFSETS.indexOf(0) * S;
  const r = liveLoop(searcher.col, start, walk, (preds, now) => follower.decide(preds.subarray(nominal, nominal + S), now), (w) => searcher.atGoal(w));
  return {
    arrive: r.arrive,
    died: r.died,
    replans: follower.replans,
    rejoins: follower.rejoins,
    freezes: r.freezes,
    maxDist: follower.maxDist,
    decisions: r.decisions,
    followMs: r.ms - follower.replanMs,
    replanMs: follower.replanMs,
    end: r.end,
  };
}

export type SegmentOpts = {

  minDrop: number;

  lagOffsets: number[];
  nudges: [number, number][];

  candidates: number;

  jitterCopies: number;
  jitterRate: number;

  wideCandidates: number;
  wideImprove: number;

  lookahead: boolean;

  libraryMisses: number;

  libraryMaxMisses: number;

  libraryAsk: number;

  librarySpeed: boolean;

  restTicks: number;

  fastTier: boolean;

  libraryCut: boolean;

  recheck: boolean;
  recheckSlack: number;

  libraryTierBonus: number;

  settleTicks: number;

  libraryWay: boolean;

  libraryReach: number;

  libraryAll: number;

  adoptMisses: number;

  rollAhead: boolean;

  coast: "last" | "brake" | "smart";

  copiesSearch: boolean;

  nodes: number;
  thinNodes: number;

  onward: boolean;
  onwardNodes: number;

  fallback: "segment" | "way";

  grace: number;

  holdTicks: number;
  maxStalls: number;

  maxGrowth: number;

  sliceWork: number;
  planWork: number;
  sliceMs: number;
  planMs: number;
  maxRedo: number;
};

export const DEFAULT_SEGMENT: SegmentOpts = {

  minDrop: 20,
  lagOffsets: [-1, 1, 2],
  nudges: [
    [-6, 0],
    [6, 0],
    [0, -4],
    [0, 4],
  ],
  candidates: 8,
  wideCandidates: 0,
  wideImprove: 1500,
  lookahead: true,
  rollAhead: true,
  adoptMisses: 3,

  libraryMisses: 3,
  libraryMaxMisses: 15,
  libraryAsk: 48,
  librarySpeed: false,
  restTicks: 30,
  fastTier: true,
  libraryCut: true,
  settleTicks: 60,
  libraryTierBonus: Infinity,
  recheck: false,
  recheckSlack: 1,
  libraryWay: true,
  libraryReach: 80,
  libraryAll: 1,
  coast: "smart",
  jitterCopies: 8,
  jitterRate: 0.3,
  copiesSearch: false,
  nodes: 20_000,
  thinNodes: 20_000,
  onward: true,
  onwardNodes: 50_000,
  fallback: "segment",
  grace: 20,
  holdTicks: 10,
  maxStalls: 6,
  maxGrowth: 8,
  sliceWork: 6000,
  planWork: 200_000,
  sliceMs: 30,
  planMs: 1500,
  maxRedo: 3,
};

export function segmentCopies(o: SegmentOpts): number {
  return 1 + o.lagOffsets.length + o.nudges.length;
}

export const walkerStats = { searchDecisions: 0, maxDecisionMs: 0, sumDecisionMs: 0, capped: 0, library: 0, fast: 0, ahead: 0, plans: 0, libQueries: 0, libHits: 0, libEmpty: 0, libFailed: 0, waits: 0, rechecks: 0, switches: 0, maxRecheckMs: 0, maxStepCpuMs: 0, maxSliceCpuMs: 0 };

export const libraryLog: { sink: ((rec: Record<string, number | string | boolean>) => void) | null } = { sink: null };
export function resetWalkerStats(): void {
  walkerStats.searchDecisions = 0;
  walkerStats.maxDecisionMs = 0;
  walkerStats.maxStepCpuMs = 0;
  walkerStats.maxSliceCpuMs = 0;
  walkerStats.sumDecisionMs = 0;
  walkerStats.capped = 0;
  walkerStats.library = 0;
  walkerStats.fast = 0;
  walkerStats.ahead = 0;
  walkerStats.plans = 0;
  walkerStats.libQueries = 0;
  walkerStats.libHits = 0;
  walkerStats.libEmpty = 0;
  walkerStats.libFailed = 0;
  walkerStats.waits = 0;
  walkerStats.rechecks = 0;
  walkerStats.switches = 0;
  walkerStats.maxRecheckMs = 0;
}

type PlanEnd = { pick: Route | null; target: number; frozenAtStart: boolean; ahead: number; fast?: boolean };

const HOLD_EXTRA = 48;

const WALKER_ANCHORS = 3;

const WALKER_W = 1.3;

const WALKER_IMPROVE = 300;

const MAX_PLAN_TICKS = 40;

const ANY_END = 1e9;

const END_ENTRY = -2;

const FAST_MORE_MISSES = 1;
export const FAST_MAX_MISSES = 2;

const ALIGN_TRIES = [0, -1, 1];

const ADOPT_TRIES = [0, -1, 1];
const ADOPT_WINDOW = 2;

const ONWARD_TRIES = 2;

function lateMix(j: number, k: number): number {
  let x = (Math.imul(j + 1, 2654435761) + Math.imul(k, 40503)) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 2246822519) >>> 0;
  x ^= x >>> 13;
  return x;
}
export function lateHash(j: number, k: number): number {
  return lateMix(j, k) / 4294967296;
}
export function lateHashU(j: number, k: number): number {
  return (lateMix(j, k) >>> 0) / 4294967296;
}

export class SegmentWalker {

  readonly thin: PathSearcher;
  readonly copies: PathSearcher | null;
  private readonly onward: PathSearcher | null;
  private readonly wide: PathSearcher | null;
  private readonly o: SegmentOpts;
  private readonly roll: SimWorld;
  private restSim: SimWorld | null = null;

  private readonly S: number;
  private readonly NOMINAL: number;
  private readonly restBuf: Float64Array;

  private tape: PlayerInput[] | null = null;
  private rootAt = 0;
  private target = -1;
  private last: PlayerInput = emptyInput();
  private holdUntil = -1;

  private growth = 1;
  private stallRun = 0;
  searches = 0;

  private pending: Generator<number, PlanEnd, void> | null = null;

  private pendingLive = true;
  private pendingAt = 0;

  private pendingRolled = 0;
  private pendingFresh = true;
  private lagNow = 0;
  private decideAt = 0;
  private planTicks = 12;
  private pendingFrom = 0;
  private next: { tape: PlayerInput[]; target: number } | null = null;
  private lookTried: PlayerInput[] | null = null;

  private tapeBase = -1;

  private lookSawCands = false;
  private lookAsked = false;
  private tapeSeen: PlayerInput[] | null = null;

  private endIdx = -1;
  private playedTicks = 0;

  looks = 0;
  lookUsed = 0;
  private pendingWork = 0;
  private pendingMs = 0;
  private redo = 0;

  private work = 0;

  private waitThaw = false;
  private readonly brake: PlayerInput = emptyInput();
  private readonly stepLeft: PlayerInput = { ...emptyInput(), direction: -1 };
  private readonly stepRight: PlayerInput = { ...emptyInput(), direction: 1 };

  private holdIn: PlayerInput = emptyInput();

  capped = false;
  private readonly clock: () => number;

  private readonly library: SegmentLibrary | null;

  entryZone: readonly TileBox[] | null = null;

  private fastTape: PlayerInput[] | null = null;

  crowded = false;

  cacheHits = 0;

  trace: ((msg: string) => void) | null = null;

  verified = 0;
  robust = 0;
  thinFound = 0;

  deadEnds = 0;

  realigned = 0;

  widened = 0;

  get onPlan(): boolean {
    return this.tape !== null && !this.waitThaw && this.stallRun === 0 && (this.pending === null || !this.pendingLive);
  }

  get stuck(): boolean {
    return this.stallRun >= this.o.maxStalls;
  }
  stalls = 0;
  searchMs = 0;

  constructor(thin: PathSearcher, copies: PathSearcher | null, opts: Partial<SegmentOpts> = {}, clock: () => number = () => performance.now(), library: SegmentLibrary | null = null) {
    this.clock = clock;
    this.library = library;
    this.o = { ...DEFAULT_SEGMENT, ...opts };
    if (copies !== null && (!copies.o.roots || copies.o.particles !== segmentCopies(this.o))) throw new Error(`copies searcher: roots copies, ${segmentCopies(this.o)} particles`);
    if (thin.o.particles !== 1) throw new Error("thin searcher: one copy");
    this.thin = thin;
    this.S = thin.flatStride;
    this.NOMINAL = PRED_OFFSETS.indexOf(0) * this.S;
    this.restBuf = new Float64Array(this.S);
    this.copies = copies;

    this.onward = this.o.onward ? thin.withOpts({ w: 2.5, maxNodes: this.o.onwardNodes * this.o.maxGrowth, maxExpansions: 1e9, improveExpansions: 0, timeLimitMs: 1e9, particles: 1, late: false, roots: false, clearPx: 0, clearCost: 0 }) : null;
    this.wide = this.o.wideCandidates > 0 ? thin.withOpts({ improveExpansions: this.o.wideImprove }) : null;
    this.roll = new SimWorld(thin.col, { respawnDelayTicks: 1_000_000 });
    this.roll.addTee(0, { x: 0, y: 0 });
  }

  private takeWork(): number {
    const w = this.work;
    this.work = 0;
    return w;
  }

  decide(preds: Float64Array, now: number, lag: number): PlayerInput {
    return resolveAim(this.decideRaw(preds, now, lag), preds[this.NOMINAL + FLAT_POS_X], preds[this.NOMINAL + FLAT_POS_Y]);
  }

  private decideRaw(preds: Float64Array, now: number, lag: number): PlayerInput {
    const at = now + lag;
    this.lagNow = lag;
    this.decideAt = this.clock();
    if (this.waitThaw) {
      if (preds[this.NOMINAL + FLAT_FREEZE_LEFT] > 0) return this.last;
      this.waitThaw = false;
    }
    if (this.pending !== null && this.pendingLive) return this.slice(preds, at, now);
    if (this.tape !== null) {
      const r = this.follow(preds, at);
      if (r !== null) return r;

      if (this.atEnd(preds)) {
        if (this.next !== null) {
          const k = this.adopt(preds, at, 0);
          if (k >= 0) return (this.last = (this.tape as PlayerInput[])[k]);
        }
        if (this.pending !== null && this.o.coast !== "last") {

          this.pending = null;
        } else if (this.pending !== null) {
          this.tape = null;
          this.pendingLive = true;
          this.pendingAt = at;
          this.pendingFrom = now;
          this.pendingMs = 0;
          this.pendingRolled = 0;
          this.pendingFresh = false;
          return this.slice(preds, at, now);
        }
      }
      this.trace?.(`program lost at ${now} (tick ${at - this.rootAt} of ${this.tape.length})`);
      this.dropLook();
    }
    if (now < this.holdUntil || this.stallRun >= this.o.maxStalls) return this.last;
    this.tape = null;
    this.startLive(preds, at, now);
    return this.slice(preds, at, now);
  }

  private follow(preds: Float64Array, at: number): PlayerInput | null {
    const tape = this.tape as PlayerInput[];
    const i = at - this.rootAt;
    if (i < -1) return this.hold();

    const upto = tape.length + (this.o.lookahead && this.target >= 0 ? this.o.grace : 0);

    if (this.next !== null && i >= this.endIdx && i <= this.endIdx + ADOPT_WINDOW) {
      const k = this.adopt(preds, at, i - this.endIdx);
      if (k >= 0) return (this.last = (this.tape as PlayerInput[])[k]);
    }

    for (const d of ALIGN_TRIES) {
      const k = i + d;
      if (k < 0 || k >= upto || !this.works(preds, k)) continue;
      if (d !== 0) {
        this.rootAt = at - k;
        this.realigned++;
      }
      if (this.o.recheck && k < tape.length - 2 && this.recheck(preds, at, k)) return this.tape === null ? null : (this.last = this.tape[0]);

      if (this.pending !== null) this.advanceLook();
      else this.startLook(preds, k);
      return (this.last = tape[Math.min(k, tape.length - 1)]);
    }
    return null;
  }

  private recheck(preds: Float64Array, at: number, k: number): boolean {
    const t0 = this.clock();
    const work = this.work;
    try {
      return this.recheckInner(preds, at, k);
    } finally {

      this.work = work;
      walkerStats.maxRecheckMs = Math.max(walkerStats.maxRecheckMs, this.clock() - t0);
    }
  }

  private recheckInner(preds: Float64Array, at: number, k: number): boolean {
    const tape = this.tape as PlayerInput[];
    const P = segmentCopies(this.o);
    const starts = this.copyStarts(preds);
    const minEnd = this.followEnd();
    walkerStats.rechecks++;
    let missed = 0;
    for (let j = 1; j < P; j++) if (!this.plays(tape, k, starts, j * this.S, this.target, true, -1, undefined, 0, minEnd)) missed++;
    for (let j = 0; j < this.o.jitterCopies; j++) if (!this.plays(tape, k, starts, 0, this.target, true, j, undefined, 0, minEnd)) missed++;
    if (this.tapeSeen !== tape) {
      this.tapeSeen = tape;
      this.tapeBase = missed;
      return false;
    }
    if (missed <= this.tapeBase + this.o.recheckSlack) {
      this.tapeBase = Math.min(this.tapeBase, missed);
      return false;
    }
    const g = this.libraryPick(starts, missed - 1);
    let r = g.next();
    while (r.done !== true) r = g.next();
    if (r.value === null) {

      this.tapeBase = missed - this.o.recheckSlack;
      return false;
    }
    walkerStats.switches++;
    this.trace?.(`switched at tape tick ${k}: ${missed} copies miss the program (${this.tapeBase} at first), the library's ${r.value.pick.inputs.length}-tick program for the state instead`);
    this.dropLook();
    this.lookTried = null;
    this.tape = r.value.pick.inputs;
    this.target = r.value.target;
    this.rootAt = at;
    this.tapeSeen = null;
    return true;
  }

  private startLive(preds: Float64Array, at: number, now: number): void {
    this.searches++;
    walkerStats.plans++;
    this.trace?.(`plan begun at ${at - this.lagNow} (tee ${preds[this.NOMINAL + FLAT_POS_X].toFixed(0)},${preds[this.NOMINAL + FLAT_POS_Y].toFixed(0)} v ${preds[this.NOMINAL + FLAT_VEL_X].toFixed(1)},${preds[this.NOMINAL + FLAT_VEL_Y].toFixed(1)} frozen ${preds[this.NOMINAL + FLAT_FREEZE_LEFT]}) ahead ${this.planTicks}`);
    const starts = this.copyStarts(preds);
    const ahead = this.o.rollAhead ? this.planTicks : 0;
    if (this.o.coast === "smart") this.holdIn = this.chooseHold(starts, Math.max(ahead, 12));
    if (this.o.coast !== "last") this.last = this.hold();
    this.pending = this.planGen(starts, ahead > 0 ? this.rolled(starts, ahead) : starts, ahead);
    this.pendingLive = true;
    this.pendingAt = at;
    this.pendingRolled = ahead;
    this.pendingFresh = true;
    this.pendingFrom = now;
    this.pendingWork = 0;
    this.pendingMs = 0;
  }

  private hold(): PlayerInput {
    return this.o.coast === "last" ? this.last : this.o.coast === "brake" ? this.brake : this.holdIn;
  }

  private chooseHold(starts: Float64Array, ticks: number): PlayerInput {
    const cands: PlayerInput[] = [this.brake, this.last, this.stepLeft, this.stepRight];
    let best = this.brake;
    let bestScore = Infinity;
    for (const c of cands) {
      let worst = 0;
      for (let j = 0; j < PRED_OFFSETS.length; j++) worst = Math.max(worst, this.holdScore(starts, j * this.S, c, ticks + HOLD_EXTRA));
      if (worst < bestScore) {
        bestScore = worst;
        best = c;
      }
    }
    return best;
  }

  private holdScore(st: Float64Array, off: number, input: PlayerInput, ticks: number): number {
    const roll = this.roll;
    const core = roll.coreOf(0) as CharacterCore;
    roll.loadFlat(0, st, off, this.S);
    for (let t = 0; t < ticks; t++) {
      if ((t & 1) === 0) roll.setInput(0, resolveAim(input, core.pos.x, core.pos.y));
      roll.step();
      if (!roll.isAlive(0)) return 1e6;
      if (roll.freezeTicksOf(0) > 0) return 1e5 - t;
    }
    const s = this.thin;
    return (grounded(s.col, core.pos.x, core.pos.y) ? 0 : 200) + 5 * Math.hypot(core.vel.x, core.vel.y);
  }

  private rolled(starts: Float64Array, ticks: number): Float64Array {
    const roll = this.roll;
    const core = roll.coreOf(0) as CharacterCore;
    const out = starts.slice();
    const hold = this.hold();
    for (let o = 0; o < out.length; o += this.S) {
      roll.loadFlat(0, starts, o, this.S);
      let alive = true;
      for (let t = 0; t < ticks && alive; t++) {
        if ((t & 1) === 0) roll.setInput(0, resolveAim(hold, core.pos.x, core.pos.y));
        roll.step();
        alive = roll.isAlive(0);
      }
      if (alive) roll.saveFlat(0, out, o, this.S);
    }
    return out;
  }

  private runSlice(): "more" | "capped" | PlanEnd {
    const t0 = this.clock();
    const cpu0 = process.cpuUsage();
    const r = this.runSliceInner();
    const cpu = process.cpuUsage(cpu0);
    if ((cpu.user + cpu.system) / 1000 > walkerStats.maxSliceCpuMs) walkerStats.maxSliceCpuMs = (cpu.user + cpu.system) / 1000;
    const took = this.clock() - t0;
    walkerStats.searchDecisions++;
    walkerStats.sumDecisionMs += took;
    if (took > walkerStats.maxDecisionMs) walkerStats.maxDecisionMs = took;
    return r;
  }

  private runSliceInner(): "more" | "capped" | PlanEnd {
    const plan = this.pending as Generator<number, PlanEnd, void>;
    const t0 = this.clock();
    let spent = 0;
    for (;;) {
      const r = plan.next();
      if (r.done === true) {
        const used = this.clock() - t0;
        this.searchMs += used;
        this.pendingMs += used;
        return r.value;
      }
      spent += r.value;
      this.pendingWork += r.value;
      const used = this.clock() - t0;
      if (this.pendingWork > this.o.planWork || this.pendingMs + used > this.o.planMs) {
        this.searchMs += used;
        walkerStats.capped++;
        return "capped";
      }

      if (spent >= this.o.sliceWork || this.clock() - this.decideAt > this.o.sliceMs) {
        this.searchMs += used;
        this.pendingMs += used;
        return "more";
      }
    }
  }

  private slice(preds: Float64Array, at: number, now: number): PlayerInput {
    const r = this.runSlice();
    if (r === "capped") {
      this.pending = null;
      this.capped = true;
      return this.hold();
    }
    if (r === "more") {
      walkerStats.waits++;
      return this.hold();
    }
    this.pending = null;
    this.trace?.(`plan done at ${now}: ${r.pick === null ? "nothing" : `${r.pick.inputs.length} ticks, ${this.pendingWork} work`}, ahead ${r.ahead}`);
    if (this.pendingFresh) this.planTicks = Math.max(0, Math.min(MAX_PLAN_TICKS, now - this.pendingFrom + 2));
    this.installed(r.pick, r.target, r.frozenAtStart, this.pendingAt + r.ahead, now);
    this.fastTape = r.fast === true ? this.tape : null;
    return this.landed(preds, at);
  }

  private landed(preds: Float64Array, at: number): PlayerInput {
    if (this.tape === null) {
      this.redo = 0;
      return this.last;
    }
    const r = this.follow(preds, at);
    if (r !== null) {
      this.redo = 0;
      return r;
    }
    this.rootAt = at;
    if (this.works(preds, 0)) {
      this.redo = 0;
      return (this.last = this.tape[0]);
    }
    this.tape = null;
    if (++this.redo > this.o.maxRedo) {
      this.capped = true;
      return this.last;
    }
    this.startLive(preds, at, at - this.lagNow);
    return this.hold();
  }

  private startLook(preds: Float64Array, k: number): void {
    const tape = this.tape as PlayerInput[];
    if (!this.o.lookahead || this.target < 0 || this.next !== null || this.lookTried === tape) return;
    this.lookTried = tape;
    const P = segmentCopies(this.o);
    const starts = this.copyStarts(preds);
    const ends = new Float64Array(P * this.S);
    for (let j = 0; j < P; j++) {

      if (!this.plays(tape, k, starts, j * this.S, ANY_END, true, -1, ends, j * this.S, tape.length - 1)) {
        if (j === 0) {
          return;
        }
        ends.copyWithin(j * this.S, 0, this.S);
      } else if (j === 0) this.endIdx = k + this.playedTicks;
    }
    this.takeWork();
    this.looks++;
    this.pending = this.planGen(ends, ends, 0);
    this.pendingLive = false;
    this.pendingWork = 0;
    this.pendingMs = 0;
    this.advanceLook();
  }

  private advanceLook(): void {
    const r = this.runSlice();
    if (r === "more") return;
    this.pending = null;
    if (r === "capped" || r.pick === null || r.pick.inputs.length === 0) return;
    this.next = { tape: r.pick.inputs, target: r.pick.segmentEnd === true ? r.target : -1 };
    this.trace?.(`segment searched ahead: ${r.pick.inputs.length} ticks (${this.pendingWork} work), its start at tape tick ${this.endIdx}`);
  }

  private dropLook(): void {
    if (this.pending !== null && !this.pendingLive) this.pending = null;
    this.next = null;
  }

  private atEnd(preds: Float64Array): boolean {
    this.roll.loadFlat(0, preds, this.NOMINAL, this.S);
    return this.ended(this.target);
  }

  private adopt(preds: Float64Array, at: number, late: number): number {
    const nx = this.next as { tape: PlayerInput[]; target: number };
    this.next = null;
    const starts = this.copyStarts(preds);
    const P = segmentCopies(this.o);
    const minEnd = nx.target >= 0 ? nx.tape.length - 1 : 0;
    for (const d of ADOPT_TRIES) {
      const k = late + d;
      if (k < 0 || k >= nx.tape.length) continue;

      let ok = this.plays(nx.tape, k, preds, this.NOMINAL, nx.target, false, -1, undefined, 0, minEnd);
      let misses = 0;
      for (let j = 1; j < P && ok; j++) if (!this.plays(nx.tape, k, starts, j * this.S, nx.target, true, -1, undefined, 0, minEnd)) ok = ++misses <= this.o.adoptMisses;
      for (let j = 0; j < this.o.jitterCopies && ok; j++) if (!this.plays(nx.tape, k, starts, 0, nx.target, true, j, undefined, 0, minEnd)) ok = ++misses <= this.o.adoptMisses;
      if (!ok) continue;
      this.tape = nx.tape;
      this.target = nx.target;
      this.rootAt = at - k;
      this.lookUsed++;
      walkerStats.ahead++;
      this.trace?.(`segment searched ahead taken at tape tick ${late} + ${d}`);
      return k;
    }
    return -1;
  }

  private ended(target: number): boolean {
    const s = this.thin;
    if (target === END_ENTRY) return this.entered();
    if (s.atGoal(this.roll)) return true;
    if (target < 0 || this.roll.freezeTicksOf(0) > 0) return false;
    const c = this.roll.coreOf(0) as CharacterCore;
    if (!(grounded(s.col, c.pos.x, c.pos.y) && s.fieldAt(c.pos.x, c.pos.y) <= target)) return false;
    if (this.o.restTicks === 0) return true;
    if (this.restSim === null) {
      this.restSim = new SimWorld(s.col, { respawnDelayTicks: 1_000_000 });
      this.restSim.addTee(0, { x: 0, y: 0 });
    }
    this.roll.saveFlat(0, this.restBuf, 0, this.S);
    const played = restPlay(this.restSim, this.restBuf, 0, this.o.restTicks);
    this.work += Math.abs(played);
    return played >= 0;
  }

  private entered(): boolean {
    const c = this.roll.coreOf(0) as CharacterCore;
    return this.roll.isAlive(0) && this.inEntry(c.pos.x, c.pos.y);
  }

  private inEntry(x: number, y: number): boolean {
    const zone = this.entryZone;
    if (zone === null) return false;
    const tx = Math.trunc(x / TILE);
    const ty = Math.trunc(y / TILE);
    for (const b of zone) if (tx >= b.x0 && tx <= b.x1 && ty >= b.y0 && ty <= b.y1) return true;
    return false;
  }

  private plays(tape: readonly PlayerInput[], i: number, st: Float64Array, off: number, target: number, atStart: boolean, jitter = -1, out?: Float64Array, outOff = 0, minEnd = 0, uniform = false): boolean {
    const roll = this.roll;
    const core = roll.coreOf(0) as CharacterCore;
    roll.loadFlat(0, st, off, this.S);
    this.playedTicks = 0;
    if (i >= minEnd && this.ended(target)) {
      if (out !== undefined) roll.saveFlat(0, out, outOff, this.S);
      return atStart;
    }
    let still = 0;

    let aimX = core.pos.x;
    let aimY = core.pos.y;
    let prevAimX = aimX;
    let prevAimY = aimY;
    for (let k = i; k < tape.length + this.o.grace; k++) {
      this.work++;
      if (((k - i) & 1) === 0) {
        prevAimX = aimX;
        prevAimY = aimY;
        aimX = core.pos.x;
        aimY = core.pos.y;
      }
      const late = jitter >= 0 && k > 0 && k % 2 === 0 && k < tape.length && (uniform ? lateHashU(jitter, k) : lateHash(jitter, k)) < this.o.jitterRate;
      const held = k - ((k - i) & 1);

      const before = late && ((k - i) & 1) === 0;
      roll.setInput(0, resolveAim(tape[Math.min(late ? k - 1 : held, tape.length - 1)], before ? prevAimX : aimX, before ? prevAimY : aimY));
      roll.step();
      if (!roll.isAlive(0)) return false;
      if (roll.freezeTicksOf(0) > 0 && Math.abs(core.vel.x) < 0.3 && Math.abs(core.vel.y) < 0.6 && (this.thin.col.isAnyFreeze(core.pos.x, core.pos.y) || roll.isDeepFrozen(0))) {
        if (++still > 10) return false;
      } else still = 0;
      if (k >= minEnd && this.ended(target)) {
        this.playedTicks = k - i + 1;
        if (out !== undefined) roll.saveFlat(0, out, outOff, this.S);
        return true;
      }
    }
    return false;
  }

  private works(preds: Float64Array, i: number): boolean {
    const tape = this.tape as PlayerInput[];
    if (tape === this.fastTape && !this.inEntry(preds[this.NOMINAL + FLAT_POS_X], preds[this.NOMINAL + FLAT_POS_Y])) return this.plays(tape, i, preds, this.NOMINAL, END_ENTRY, false);
    return this.plays(tape, i, preds, this.NOMINAL, this.target, false, -1, undefined, 0, this.followEnd());
  }

  private followEnd(): number {
    return this.o.lookahead && this.target >= 0 && this.tape !== null ? this.tape.length - 1 : 0;
  }

  private copyStarts(preds: Float64Array): Float64Array {
    const col = this.thin.col;
    const nominal = PRED_OFFSETS.indexOf(0) * this.S;
    const starts = new Float64Array(segmentCopies(this.o) * this.S);
    starts.set(preds.subarray(nominal, nominal + this.S), 0);
    let j = 1;
    for (const off of this.o.lagOffsets) {
      const n = PRED_OFFSETS.indexOf(off);
      if (n < 0) throw new Error(`lag offset ${off} not predicted`);
      starts.set(preds.subarray(n * this.S, (n + 1) * this.S), j++ * this.S);
    }
    for (const [dx, dy] of this.o.nudges) {
      const o = j++ * this.S;
      starts.set(preds.subarray(nominal, nominal + this.S), o);
      const x = preds[nominal + FLAT_POS_X] + dx;
      const y = preds[nominal + FLAT_POS_Y] + dy;

      if (col.isSolid(x - HALF, y - HALF) || col.isSolid(x + HALF, y - HALF) || col.isSolid(x - HALF, y + HALF) || col.isSolid(x + HALF, y + HALF)) continue;
      starts[o + FLAT_POS_X] = x;
      starts[o + FLAT_POS_Y] = y;
      starts[o + FLAT_PREV_X] += dx;
      starts[o + FLAT_PREV_Y] += dy;
    }
    return starts;
  }

  seedFrom(states: Float64Array, inputs: readonly PlayerInput[]): { added: number; grades: number[] } {
    const lib = this.library;
    const out = { added: 0, grades: [] as number[] };
    if (lib === null) return out;
    const S = this.S;
    const N = Math.min(states.length / S, inputs.length);
    const Pc = segmentCopies(this.o);
    let i = 2;
    while (i + 2 < N) {
      const field = this.thin.fieldAt(states[i * S + FLAT_POS_X], states[i * S + FLAT_POS_Y]);
      const target = field - this.o.minDrop;
      if (target < 0) break;
      let j = i + 1;
      for (; j < N; j++) {
        this.roll.loadFlat(0, states, j * S, this.S);
        if (this.ended(target)) break;
      }
      if (j >= N) break;
      const preds = new Float64Array(S * PRED_OFFSETS.length);
      for (let n = 0; n < PRED_OFFSETS.length; n++) preds.set(states.subarray((i + PRED_OFFSETS[n]) * S, (i + PRED_OFFSETS[n] + 1) * S), n * S);
      const starts = this.copyStarts(preds);

      let graded = -1;
      for (const shift of [0, 1]) {
        const tape: PlayerInput[] = [];
        for (let k = 0; k < j - i; k++) tape.push({ ...inputs[Math.min(i + k - (k & 1) + (shift === 1 ? 2 * (k & 1) : 0), N - 1)] });
        if (!this.plays(tape, 0, starts, 0, target, false)) continue;
        let missed = 0;
        for (let c = 1; c < Pc; c++) if (!this.plays(tape, 0, starts, c * S, target, true)) missed++;
        for (let c = 0; c < this.o.jitterCopies; c++) if (!this.plays(tape, 0, starts, 0, target, true, c)) missed++;
        if (graded < 0 || missed < graded) {
          graded = missed;
          if (missed <= this.o.libraryMaxMisses && lib.add(starts, 0, tape, missed, this.trajectoryOf(starts, tape))) out.added++;
        }
        if (missed === 0) break;
      }
      out.grades.push(graded);
      i = j;
    }
    return out;
  }

  private *planGen(starts0: Float64Array, starts1: Float64Array, ahead: number): Generator<number, PlanEnd, void> {
    const frozenAtStart = starts0[FLAT_FREEZE_LEFT] > 0;

    const tries: { starts: Float64Array; ahead: number; settled?: boolean }[] = [{ starts: starts0, ahead: 0 }];
    if (ahead > 0) tries.push({ starts: starts1, ahead });
    if (!frozenAtStart) {
      const down = this.settled(starts0);
      if (down !== null && down.ticks > Math.max(ahead, 3)) tries.push({ starts: down.starts, ahead: down.ticks, settled: true });
    }

    const tiers = this.library !== null && this.library.secondary !== null && this.o.libraryTierBonus === Infinity ? [1, 2] : [0];

    if (this.library !== null && this.library.fast !== null && this.o.fastTier && this.entryZone !== null && !this.crowded) tiers.unshift(3);
    this.lookSawCands = false;
    this.lookAsked = false;
    for (const tier of tiers) {
      for (const t of tries) {

        if (tier === 3 && t.settled === true) continue;

        if (tier === 3 && (!this.pendingLive || this.searches > 1)) continue;
        const got = yield* this.libraryPick(t.starts, Infinity, tier);
        if (got !== null) {
          walkerStats.libQueries++;
          walkerStats.libHits++;
          walkerStats.library++;
          if (tier === 3) walkerStats.fast++;
          this.cacheHits++;
          return { ...got, frozenAtStart, ahead: t.ahead, fast: tier === 3 };
        }
      }
    }
    if (this.lookAsked) {
      walkerStats.libQueries++;
      if (this.lookSawCands) walkerStats.libFailed++;
      else walkerStats.libEmpty++;
    }
    const found = yield* this.pickGen(starts1);
    return { ...found, frozenAtStart, ahead };
  }

  private settled(starts: Float64Array): { ticks: number; starts: Float64Array } | null {
    if (this.o.settleTicks <= 0) return null;
    const roll = this.roll;
    const core = roll.coreOf(0) as CharacterCore;
    roll.loadFlat(0, starts, 0, this.S);
    const hold = this.hold();
    let still = 0;
    for (let t = 1; t <= this.o.settleTicks; t++) {
      if ((t & 1) === 1) roll.setInput(0, resolveAim(hold, core.pos.x, core.pos.y));
      roll.step();
      if (!roll.isAlive(0) || roll.freezeTicksOf(0) > 0) return null;
      still = grounded(this.thin.col, core.pos.x, core.pos.y) && Math.hypot(core.vel.x, core.vel.y) < 0.5 ? still + 1 : 0;
      if (still >= 3) return { ticks: t, starts: this.rolled(starts, t) };
    }
    return null;
  }

  private *libraryPick(starts: Float64Array, maxMissed = Infinity, tier = 0): Generator<number, { pick: Route; target: number } | null, void> {
    if (this.library === null) return null;
    if (this.thin.fieldAt(starts[FLAT_POS_X], starts[FLAT_POS_Y]) - this.o.minDrop < 0) return null;
    if (tier === 3) return this.library.fast === null ? null : yield* this.libraryPickFrom(this.library.fast, starts, maxMissed);
    if (tier === 1) return yield* this.libraryPickFrom(this.library, starts, maxMissed);
    if (tier === 2 && this.library.secondary !== null) return yield* this.libraryPickFrom(this.library.secondary, starts, maxMissed);
    const second = this.library.secondary;
    const bonus = this.o.libraryTierBonus;
    if (second !== null && bonus < Infinity) {

      const ask = (l: SegmentLibrary): Candidate[] => l.candidates(starts, 0, this.o.libraryAsk, this.o.libraryReach, this.o.libraryWay);
      const both = [...ask(this.library).map((c) => ({ c, k: c.d - bonus })), ...ask(second).map((c) => ({ c, k: c.d }))];
      both.sort((x, y) => x.k - y.k);
      return yield* this.libraryPickFrom(this.library, starts, maxMissed, both.slice(0, this.o.libraryAsk).map((x) => x.c));
    }
    const first = yield* this.libraryPickFrom(this.library, starts, maxMissed);
    if (first !== null || second === null) return first;
    return yield* this.libraryPickFrom(second, starts, maxMissed);
  }

  private *libraryPickFrom(lib: SegmentLibrary, starts: Float64Array, maxMissed: number, list?: Candidate[]): Generator<number, { pick: Route; target: number } | null, void> {
    this.lookAsked = true;
    const field = this.thin.fieldAt(starts[FLAT_POS_X], starts[FLAT_POS_Y]);
    const Pc = segmentCopies(this.o);
    const cands = list ?? lib.candidates(starts, 0, this.o.libraryAsk, this.o.libraryReach, this.o.libraryWay);

    const ok: { tape: PlayerInput[]; misses: number; target: number; d: number; speed: number }[] = [];
    const end = new Float64Array(this.S);
    let hit: { tape: PlayerInput[]; target: number } | null = null;
    const walker = this;

    const isFast = lib === this.library?.fast;
    const judge = function* (c: { tape: PlayerInput[]; misses: number; target: number; d: number }): Generator<number, boolean, void> {

      const allowed = Math.min(c.misses + (isFast ? FAST_MORE_MISSES : walker.o.libraryMisses), maxMissed);
      const end = isFast ? END_ENTRY : c.target;
      let missed = 0;

      for (let j = 1; j < Pc && missed <= allowed; j++) {
        if (!walker.plays(c.tape, 0, starts, j * walker.S, end, true)) missed++;
        yield walker.takeWork();
      }
      for (let j = 0; j < walker.o.jitterCopies && missed <= allowed; j++) {
        if (!walker.plays(c.tape, 0, starts, 0, end, true, j, undefined, 0, 0, isFast)) missed++;
        yield walker.takeWork();
      }
      if (missed > allowed) {
        if (isFast) walker.trace?.(`fast program: ${missed} copies miss it (${allowed} allowed)`);
        return false;
      }
      hit = c;
      walker.trace?.(`library program: ${c.tape.length} ticks, ${isFast ? "fast" : lib === walker.library ? "first" : "second"} tier, ${c.d.toFixed(0)} px from the state, ${missed} copies miss it`);
      return true;
    };
    for (const { tape, misses, from, d } of cands) {
      if (misses > this.o.libraryMaxMisses) continue;

      const target = this.thin.fieldAt(from.x, from.y) - this.o.minDrop;
      if (target < 0) continue;

      const held = isFast ? this.plays(tape, 0, starts, 0, END_ENTRY, false) : this.plays(tape, 0, starts, 0, target, false, -1, end, 0);
      const played = isFast ? tape.length : this.playedTicks;

      yield this.takeWork();
      if (isFast && !held) this.trace?.(`fast program: the nominal copy does not come through (${d.toFixed(0)} px from the state)`);
      if (!held) continue;

      const cut = this.o.libraryCut && this.o.lookahead && played < tape.length ? tape.slice(0, played) : tape;
      const c = { tape: cut, misses, target, d, speed: (field - this.thin.fieldAt(end[FLAT_POS_X], end[FLAT_POS_Y])) / Math.max(1, played) };
      ok.push(c);
      if (!this.o.librarySpeed && (yield* judge(c))) break;
    }
    if (this.o.librarySpeed) {
      yield this.takeWork();
      ok.sort((x, y) => y.speed - x.speed);
      for (const c of ok) if (yield* judge(c)) break;
    }
    if (cands.length > 0) this.lookSawCands = true;
    if (libraryLog.sink !== null) {
      const pr = lib.probe(starts, 0);
      libraryLog.sink({ x: Math.round(starts[FLAT_POS_X]), y: Math.round(starts[FLAT_POS_Y]), vx: Math.round(starts[FLAT_VEL_X] * 10) / 10, vy: Math.round(starts[FLAT_VEL_Y] * 10) / 10, hook: starts[FLAT_HOOK_STATE], jumped: starts[FLAT_JUMPED], frozen: starts[FLAT_FREEZE_LEFT] > 0, live: this.pendingLive, tileEntries: pr.tile, kindEntries: pr.kind, nearest: pr.nearest === Infinity ? -1 : Math.round(pr.nearest * 10) / 10, cands: cands.length, held: ok.length, allc: Pc - 1 + this.o.jitterCopies, outcome: hit !== null ? "hit" : cands.length === 0 ? "empty" : "failed" });
    }
    const got = hit as { tape: PlayerInput[]; target: number } | null;
    return got === null ? null : { pick: { inputs: got.tape, segmentEnd: true } as Route, target: got.target };
  }

  private trajectoryOf(starts: Float64Array, tape: readonly PlayerInput[], upto = Infinity): number[] {
    const roll = this.roll;
    roll.loadFlat(0, starts, 0, this.S);
    const buf = new Float64Array(this.S);
    const out: number[] = [];
    const core = roll.coreOf(0) as CharacterCore;
    for (let k = 0; k + 1 < Math.min(tape.length, upto); k++) {
      roll.setInput(0, resolveAim(tape[k - (k & 1)], core.pos.x, core.pos.y));
      roll.step();
      if (!roll.isAlive(0)) break;
      if ((k + 1) % TRAJ_EVERY === 0) {
        roll.saveFlat(0, buf, 0, this.S);
        out.push(...trajectoryNumbers(buf, 0));
      }
    }
    return out;
  }

  fastEntry(starts: Float64Array, tape: readonly PlayerInput[]): LibraryEntry | null {
    const target = this.thin.fieldAt(starts[FLAT_POS_X], starts[FLAT_POS_Y]) - this.o.minDrop;
    if (!(target >= 0) || !this.plays(tape, 0, starts, 0, END_ENTRY, false)) return null;
    const entryAt = this.playedTicks;
    if (!this.plays(tape, 0, starts, 0, target, false, -1, undefined, 0, entryAt)) return null;
    const cut = this.playedTicks < tape.length ? tape.slice(0, this.playedTicks) : tape;

    const S = this.S;
    const preds = new Float64Array(S * PRED_OFFSETS.length);
    for (let n = 0; n < PRED_OFFSETS.length; n++) preds.set(starts.subarray(0, S), n * S);
    const cs = this.copyStarts(preds);
    let missed = 0;
    for (let c = 1; c < segmentCopies(this.o); c++) if (!this.plays(cut, 0, cs, c * S, END_ENTRY, true)) missed++;
    for (let j = 0; j < this.o.jitterCopies; j++) if (!this.plays(cut, 0, cs, 0, END_ENTRY, true, j, undefined, 0, 0, true)) missed++;
    if (missed > FAST_MAX_MISSES) return null;

    return libraryEntry(starts, 0, cut, missed, this.trajectoryOf(starts, cut, entryAt + 8));
  }

  private *pickGen(starts: Float64Array): Generator<number, { pick: Route | null; target: number }, void> {
    const walker = this;
    const thin = this.thin;
    const field = thin.fieldAt(starts[FLAT_POS_X], starts[FLAT_POS_Y]);
    const target = field - this.o.minDrop;
    const seg = target >= 0 ? target : null;
    let pick: Route | null = null;
    let fallback: Route | null = null;
    const thinNodes = this.o.thinNodes * this.growth;
    const onwardNodes = this.o.onwardNodes * this.growth;
    if (this.o.candidates > 0) {
      thin.setSegment(seg);
      let cands = yield* thin.searchManyGen(starts.subarray(0, this.S), MACRO_ROOT, thinNodes, this.o.candidates);
      thin.setSegment(null);
      const P = segmentCopies(this.o);

      const onwardOk = new Map<Route, boolean>();
      let onwardFails = 0;
      const onwardSearcher = this.onward;
      const thinS = this.S;
      const goesOn = function* (c: Route): Generator<number, boolean, void> {
        if (onwardSearcher === null || c.segmentEnd !== true) return true;
        let ok = onwardOk.get(c);
        if (ok === undefined) {
          if (onwardFails >= ONWARD_TRIES) return true;
          ok = (yield* onwardSearcher.searchGen(c.states.subarray(c.ticks * thinS), MACRO_ROOT, onwardNodes)) !== null;
          onwardOk.set(c, ok);
          if (!ok) {
            walker.deadEnds++;
            onwardFails++;
          }
        }
        return ok;
      };

      const all = P - 1 + this.o.jitterCopies;
      let graded: Route | null = null;
      let gradedHeld = -1;

      let anyHeld: Route | null = null;
      let anyHeldN = -1;
      const tried = new Set<string>();
      let stored = 0;
      for (let pass = 0; pass < 2 && pick === null; pass++) {
        if (pass === 1) {

          if (this.wide === null || cands.length === 0) break;
          this.wide.setSegment(seg);
          cands = yield* this.wide.searchManyGen(starts.subarray(0, this.S), MACRO_ROOT, thinNodes, this.o.wideCandidates);
          this.wide.setSegment(null);
          this.widened++;
        }
        for (const c of cands) {
          const id = c.codes.join(",");
          if (tried.has(id)) continue;
          tried.add(id);
          const t = c.segmentEnd === true ? target : -1;
          let held = 0;

          for (let j = 1; j < P; j++) {
            if (this.plays(c.inputs, 0, starts, j * this.S, t, true)) held++;
            yield this.takeWork();
          }
          for (let j = 0; j < this.o.jitterCopies; j++) {
            if (this.plays(c.inputs, 0, starts, 0, t, true, j)) held++;
            yield this.takeWork();
          }
          if (held === all && (yield* goesOn(c))) {
            if (pick === null) {
              pick = c;
              this.verified++;
            }
            if (this.library !== null && seg !== null && c.segmentEnd === true) {

              this.library.learnedTier()?.add(starts, 0, c.inputs, 0, this.trajectoryOf(starts, c.inputs));
              stored++;
            }

            if (this.o.libraryAll <= 1 || stored >= this.o.libraryAll) break;
            continue;
          }
          if (held > gradedHeld && (yield* goesOn(c))) {
            graded = c;
            gradedHeld = held;
          }
          if (held > anyHeldN) {
            anyHeld = c;
            anyHeldN = held;
          }
        }
      }
      if (graded === null) graded = anyHeld;

      if (pick === null) fallback = this.o.fallback === "segment" ? graded : (cands[0] ?? null);

      if (pick === null && fallback !== null && fallback === graded && graded.segmentEnd === true && seg !== null && this.library !== null) this.library.learnedTier()?.add(starts, 0, graded.inputs, all - (graded === anyHeld ? anyHeldN : gradedHeld), this.trajectoryOf(starts, graded.inputs));
    }
    if (pick === null && this.copies !== null && this.o.copiesSearch) {
      this.copies.setSegment(seg);
      pick = this.copies.search(starts, MACRO_ROOT, this.o.nodes);
      this.copies.setSegment(null);
      if (pick !== null) this.robust++;
    }
    if (pick === null && this.o.candidates === 0) {

      thin.setSegment(seg);
      fallback = yield* thin.searchGen(starts.subarray(0, this.S), MACRO_ROOT, thinNodes);
      thin.setSegment(null);
    }
    const onwardWay = this.onward;
    const way = function* (): Generator<number, void, void> {
      if (pick !== null || onwardWay === null) return;
      pick = yield* onwardWay.searchGen(starts.subarray(0, walker.S), MACRO_ROOT, onwardNodes);
      if (pick !== null) walker.thinFound++;
    };
    if (this.o.fallback === "way") yield* way();
    if (pick === null && fallback !== null) {
      pick = fallback;
      this.thinFound++;
    }
    yield* way();
    return { pick, target };
  }

  private installed(pick: Route | null, target: number, frozenAtStart: boolean, at: number, now: number): PlayerInput {
    if (pick === null || pick.inputs.length === 0) {
      this.stalls++;
      this.tape = null;
      this.holdUntil = now + this.o.holdTicks;

      if (frozenAtStart) this.waitThaw = true;
      else {
        this.growth = Math.min(this.o.maxGrowth, this.growth * 2);
        this.stallRun++;
      }
      return this.last;
    }
    this.growth = 1;
    this.stallRun = 0;
    this.tape = pick.inputs;
    this.rootAt = at;
    this.target = pick.segmentEnd === true ? target : -1;
    return this.tape[0];
  }
}

export type SegmentWalkResult = { arrive: number; died: boolean; freezes: number; decisions: number; ms: number; searches: number; verified: number; robust: number; thinFound: number; deadEnds: number; realigned: number; stalls: number; searchMs: number; end?: string };

export function walkSegments(thin: PathSearcher, copies: PathSearcher | null, start: { x: number; y: number }, walk: LiveWalk & { segment?: Partial<SegmentOpts> }): SegmentWalkResult {
  const walker = new SegmentWalker(thin, copies, walk.segment);
  const r = liveLoop(thin.col, start, walk, (preds, now) => walker.decide(preds, now, walk.lag), (w) => thin.atGoal(w));
  return { ...r, searches: walker.searches, verified: walker.verified, robust: walker.robust, thinFound: walker.thinFound, deadEnds: walker.deadEnds, realigned: walker.realigned, stalls: walker.stalls, searchMs: walker.searchMs };
}

export type PathWalkPhase = "walking" | "arrived" | "failed";

export function segOptsFrom(v: string | undefined, warn: (msg: string) => void = (m) => console.error(m)): Partial<SegmentOpts> {
  if (v === undefined) return {};
  try {
    const o = JSON.parse(v) as unknown;
    if (typeof o === "object" && o !== null && !Array.isArray(o)) return o as Partial<SegmentOpts>;
    warn(`PATHFIND_SEG ignored: not an object of segment options: ${v}`);
  } catch (e) {
    warn(`PATHFIND_SEG ignored: ${(e as Error).message}`);
  }
  return {};
}
const SEG_ENV = segOptsFrom(process.env.PATHFIND_SEG);

export const WALKER_MAX_TICKS = 1200;

export class PathWalker {
  readonly goal: PathGoal;

  readonly startTile: { tx: number; ty: number };

  readonly maxTicks: number;
  private walked = 0;
  private lastTick = -1;
  overTime = false;
  private phaseValue: PathWalkPhase = "walking";
  private why = "";
  private readonly walker: SegmentWalker;
  private readonly sim: SimWorld;
  private readonly S: number;
  private readonly preds: Float64Array;
  private sent: { tick: number; input: PlayerInput }[] = [];
  private readonly empty = emptyInput();

  constructor(col: Collision, goal: PathGoal, regionAround: { tx: number; ty: number }, opts: { search?: Partial<PathSearchOpts>; segment?: Partial<SegmentOpts>; clock?: () => number; library?: SegmentLibrary | null; trace?: (msg: string) => void; maxTicks?: number; entry?: readonly TileBox[] } = {}) {
    this.S = flatStrideOf(col);
    this.preds = new Float64Array(this.S * PRED_OFFSETS.length);
    this.goal = goal;
    this.startTile = { ...regionAround };
    this.maxTicks = opts.maxTicks ?? WALKER_MAX_TICKS;
    const seg = { ...DEFAULT_SEGMENT, ...SEG_ENV, ...opts.segment };
    const thin = new PathSearcher(col, goal, { clearPx: 12, clearCost: 1, maxAnchors: WALKER_ANCHORS, w: WALKER_W, restTicks: seg.restTicks, ...opts.search, particles: 1, late: false, roots: false, maxNodes: seg.thinNodes * seg.maxGrowth, maxExpansions: 1e9, improveExpansions: opts.search?.improveExpansions ?? WALKER_IMPROVE, timeLimitMs: 1e9 }, regionAround);
    this.walker = new SegmentWalker(thin, null, seg, opts.clock, opts.library ?? null);
    this.walker.trace = opts.trace ?? null;
    this.walker.entryZone = opts.entry ?? null;
    this.sim = new SimWorld(col, { respawnDelayTicks: 1_000_000 });
    this.sim.addTee(0, { x: 0, y: 0 });
  }

  get phase(): PathWalkPhase {
    return this.phaseValue;
  }

  get done(): boolean {
    return this.phaseValue !== "walking";
  }

  seedFrom(states: Float64Array, inputs: readonly PlayerInput[]): { added: number; grades: number[] } {
    return this.walker.seedFrom(states, inputs);
  }

  fastEntry(starts: Float64Array, tape: readonly PlayerInput[]): LibraryEntry | null {
    return this.walker.fastEntry(starts, tape);
  }

  set crowded(v: boolean) {
    this.walker.crowded = v;
  }

  get onPlan(): boolean {
    return this.phaseValue === "walking" && this.walker.onPlan;
  }

  get capped(): boolean {
    return this.walker.capped;
  }

  get reason(): string {
    return this.why;
  }

  get doing(): string {
    const w = this.walker;
    return `segments: ${w.verified} held, ${w.cacheHits} from the library, ${w.lookUsed} searched ahead, ${w.thinFound} as found, ${w.stalls} not found`;
  }

  step(self: TeeState, tick: number, lag: number): PlayerInput {
    if (this.done) return this.empty;
    if (this.lastTick >= 0 && tick > this.lastTick) this.walked += tick - this.lastTick;
    this.lastTick = tick;
    if (self.alive && goalReached(this.walker.thin.col, this.goal, self.pos.x, self.pos.y, self.vel.x, self.frozen)) {
      this.phaseValue = "arrived";
      this.why = `at the goal (${Math.trunc(self.pos.x / TILE)},${Math.trunc(self.pos.y / TILE)})`;
      return this.empty;
    }
    if (this.walker.capped) {
      this.phaseValue = "failed";
      this.why = `the search is over its CPU bound at (${Math.trunc(self.pos.x / TILE)},${Math.trunc(self.pos.y / TILE)})`;
      return this.empty;
    }
    if (this.walker.stuck) {
      this.phaseValue = "failed";
      this.why = `no way found from (${Math.trunc(self.pos.x / TILE)},${Math.trunc(self.pos.y / TILE)}) in ${this.walker.stalls} searches`;
      return this.empty;
    }
    if (this.walked > this.maxTicks) {
      this.phaseValue = "failed";
      this.overTime = true;
      this.why = `not at the goal after ${this.walked} ticks of walking (the cap is ${this.maxTicks}) at (${Math.trunc(self.pos.x / TILE)},${Math.trunc(self.pos.y / TILE)})`;
      return this.empty;
    }

    const cpu0 = process.cpuUsage();
    this.predict(self, tick, lag);
    const input = this.walker.decide(this.preds, tick, lag);
    const used = process.cpuUsage(cpu0);
    const usedMs = (used.user + used.system) / 1000;
    if (usedMs > walkerStats.maxStepCpuMs) walkerStats.maxStepCpuMs = usedMs;
    this.sent.push({ tick, input });

    while (this.sent.length > 0 && this.sent[0].tick + lag + 4 < tick) this.sent.shift();
    return input;
  }

  private predict(self: TeeState, tick: number, lag: number): void {
    const sim = this.sim;
    sim.applyTeeState(0, { ...self, id: 0 });
    const last = PRED_OFFSETS[PRED_OFFSETS.length - 1];
    let held = this.empty;
    for (const s of this.sent) if (s.tick + lag <= tick) held = s.input;
    for (let k = 0; ; k++) {
      const off = k - lag;
      for (let n = 0; n < PRED_OFFSETS.length; n++) if (PRED_OFFSETS[n] === off || (PRED_OFFSETS[n] < -lag && k === 0)) sim.saveFlat(0, this.preds, n * this.S, this.S);
      if (off >= last) break;
      for (const s of this.sent) if (s.tick + lag === tick + k) held = s.input;
      sim.setInput(0, held);
      sim.step();
    }
  }
}

export function particleStarts(col: Collision, st: Float64Array, particles: number, nudgePx: number): Float64Array {
  const S = flatStrideOf(col);
  const starts = new Float64Array(S * particles);
  for (let j = 0; j < particles; j++) {
    starts.set(st.subarray(0, S), j * S);
    const nx = j === 0 ? 0 : (j % 2 === 1 ? nudgePx : -nudgePx) * Math.ceil(j / 2);
    const x = st[FLAT_POS_X] + nx;
    const y = st[FLAT_POS_Y];
    if (nx === 0 || col.isSolid(x - HALF, y - HALF) || col.isSolid(x + HALF, y - HALF) || col.isSolid(x - HALF, y + HALF) || col.isSolid(x + HALF, y + HALF)) continue;
    starts[j * S + FLAT_POS_X] = x;
    starts[j * S + FLAT_PREV_X] = st[FLAT_PREV_X] + nx;
  }
  return starts;
}

export function startState(col: Collision, pos: { x: number; y: number }, ticks: number): Float64Array {
  const w = new SimWorld(col, { respawnDelayTicks: 1_000_000 });
  w.addTee(0, pos);
  const e = emptyInput();
  for (let i = 0; i < ticks; i++) {
    w.setInput(0, e);
    w.step();
  }
  const S = w.flatStride;
  const st = new Float64Array(S);
  w.saveFlat(0, st, 0, S);
  return st;
}
