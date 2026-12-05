import type { Collision } from "../core/collision.ts";
import { CANTMOVE_DOWN, CANTMOVE_LEFT, CANTMOVE_RIGHT, CANTMOVE_UP, TILE_TELECHECK, TILE_TELECHECKIN, TILE_TELECHECKINEVIL, TILE_TELECHECKOUT, TILE_TELEIN, TILE_TELEINEVIL, TILE_TELEOUT } from "../core/tuning.ts";
import { DEFAULT_SEARCH, unfreezeBelowOf } from "./pathfind.ts";
import type { PathGoal, TileBox } from "./pathfind.ts";
import type { CourseRecipe } from "./goresMap.ts";

const TILE = 32;
export const TILE_START = 33;
export const TILE_FINISH = 34;
export const TILE_CP_FIRST = 35;
export const TILE_CP_LAST = 59;

export const SPAWN_TILES = [192, 193, 194];

export const THAW_TILES = 2;

export const FREEZE_STEP_COST = 40;

export const CLEAR_WEIGHT = 0.8;
export const CLEAR_MAX = 3;

export const SUPPORT_UP = 11;
export const SUPPORT_SIDE = 8;
export const BARE_WEIGHT = 3;
export const GATE_HALF_TILES = 12;

export const BAND_RADIUS = 24;
export const BAND_DEPTH = 2;

export const THAW_TOUCH_TILES = 1;
export const THAW_DRIFT_TILES = 3;

export const THAW_STATES = THAW_DRIFT_TILES + 2;

export const CELL_FREE = 0;
export const CELL_BLOCKED = 1;
export const CELL_THAW = 2;
export const CELL_TELE = 3;

export type Course = {
  width: number;
  height: number;

  path: number[];

  along: number[];

  cps: { cp: number; at: number }[];

  teles: number[];

  startLine: number;

  free: Uint8Array;

  moved?: true;

  toFinish: Float64Array;

  fromServerSpawn: boolean;

  directed?: true;

  cuts?: number[];

  checks?: number[];

  vias?: { at: number; cut: number; tiles: number[]; door?: number; delay?: number; passTo?: number }[];

  legs?: string;

  lift?: true;
  liftNote?: string;

  flights?: number[];

  shape?: string;

  touch?: number[][];

  recipe?: CourseRecipe;

  firstExitOuts?: number[];

  softCheckIns?: number[];

  legsNote?: { doorsForced: number[]; cpsLeftOut: number[]; timed: { door: number; delay: number; at: number; passTo?: number }[]; hold: number[]; timedTooFar: number[]; notEnforced: number[]; allOpen?: true; gaveUp?: string; passRefused?: number[] };

  landFrozen?: number[];

  loose?: true;

  struck?: number[];

  thawAlong?: Float64Array;

  toFinishBefore?: Float64Array;

  checkAt?: Int16Array;
  checkStates?: number[];
  toFinishByCheck?: Float64Array[];
  toFinishBeforeByCheck?: (Float64Array | undefined)[];
};

export type Section = {
  idx: number;

  label: string;

  from: number;
  to: number;

  tiles: number;

  tele?: true;

  launch?: true;

  swing?: number;

  ledge?: { row: number; x0: number; x1: number; stop?: true }[];

  cross?: TileBox[];

  alone?: true;

  slide?: true;

  fly?: TileBox[];

  drag?: TileBox[];

  door?: true;

  plan?: { freeze?: "plain" | "all"; slideBox?: TileBox[]; glide?: true; swing?: true | "turn" | "fall" | "partner"; sacrifice?: number; way?: true; rec?: { from: number; to: number; stand?: true } };
};

export function startBoxesOf(col: Collision): TileBox[] {
  const W = col.width;
  const boxes: TileBox[] = [];
  for (const i of tilesOf(col, [TILE_START])) {
    const x = i % W;
    const y = (i - x) / W;
    const last = boxes[boxes.length - 1];
    if (last !== undefined && last.y0 === y && last.x1 === x - 1) last.x1 = x;
    else boxes.push({ x0: x, y0: y, x1: x, y1: y });
  }
  return boxes;
}

export const front = (col: Collision, i: number): number => (col.frontIndex === undefined ? 0 : col.frontIndex[i]);
export const centreOf = (col: Collision, i: number): { x: number; y: number } => ({ x: (i % col.width) * TILE + TILE / 2, y: Math.floor(i / col.width) * TILE + TILE / 2 });

export function cellKinds(col: Collision): Uint8Array {
  const W = col.width;
  const H = col.height;
  const kinds = new Uint8Array(W * H);
  const unfreeze = new Uint8Array(W * H);
  const fallU = unfreezeBelowOf(col);
  for (let i = 0; i < W * H; i++) {
    const c = centreOf(col, i);
    if (col.isUnFreeze(c.x, c.y)) unfreeze[i] = 1;
  }
  const thawNear = (x: number, y: number): boolean => {
    for (let dy = -THAW_TILES; dy <= THAW_TILES; dy++) {
      for (let dx = -THAW_TILES; dx <= THAW_TILES; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < W && ny < H && unfreeze[ny * W + nx] === 1) return true;
      }
    }
    return false;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const c = centreOf(col, i);
      const tt = col.teleType === undefined ? 0 : col.teleType[i];
      if (col.isSolid(c.x, c.y) || col.isDeath(c.x, c.y) || tt === TILE_TELEINEVIL || tt === TILE_TELECHECKINEVIL || tt === TILE_TELECHECKIN) kinds[i] = CELL_BLOCKED;

      else if (col.isAnyFreeze(c.x, c.y)) kinds[i] = col.isDeepFreeze(c.x, c.y) ? CELL_BLOCKED : thawNear(x, y) || fallU[i] === 1 ? CELL_THAW : CELL_BLOCKED;
      else if (tt === TILE_TELEIN && col.teleNumber !== undefined && col.teleNumber[i] !== 0) kinds[i] = CELL_TELE;
    }
  }
  return kinds;
}

export const TELE_EXIT_SPREAD = 8;

export const LOBBY_EXIT_REACH_TILES = 15;

function lobbyLane(col: Collision, kinds: Uint8Array, l: readonly number[]): boolean {
  const W = col.width;
  const y0 = Math.floor(l[0] / W);
  let lo = l[0] % W;
  let hi = lo;
  let floor = -1;
  for (const i of l) {
    const x = i % W;
    if (Math.floor(i / W) !== y0) return false;
    if (x < lo) lo = x;
    if (x > hi) hi = x;
    let y = y0;
    while (y < col.height && kinds[y * W + x] === CELL_FREE) y++;
    if (y >= col.height) return false;
    const c = centreOf(col, y * W + x);
    if (!col.isSolid(c.x, c.y) || (floor >= 0 && y !== floor)) return false;
    floor = y;
  }
  if (hi - lo > LOBBY_EXIT_REACH_TILES) return false;
  for (let x = lo; x <= hi; x++) if (kinds[y0 * W + x] !== CELL_FREE) return false;
  return true;
}

export function teleExits(col: Collision, kinds: Uint8Array, looseExits?: Uint8Array, looseEvil = false, first = false): Int32Array {
  const n = col.width * col.height;
  const W = col.width;
  const exits = new Int32Array(n).fill(-1);
  const types = col.teleType;
  const numbers = col.teleNumber;
  if (types === undefined || numbers === undefined) return exits;
  const outs = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (types[i] !== TILE_TELEOUT || numbers[i] === 0) continue;
    let l = outs.get(numbers[i]);
    if (l === undefined) outs.set(numbers[i], (l = []));
    l.push(i);
  }

  const usable = new Map<number, number>();
  const usableEvil = new Map<number, number>();
  for (const [number, l] of outs) {
    const x0 = l[0] % W;
    const y0 = (l[0] - x0) / W;
    const together = l.every((i) => (kinds[i] === CELL_FREE || looseExits?.[i] === 1) && Math.max(Math.abs((i % W) - x0), Math.abs(Math.floor(i / W) - y0)) <= TELE_EXIT_SPREAD) || (first && (kinds[l[0]] === CELL_FREE || looseExits?.[l[0]] === 1));
    usable.set(number, together ? l[0] : -1);
    usableEvil.set(number, together || (looseEvil && lobbyLane(col, kinds, l)) ? l[0] : -1);
  }
  for (let i = 0; i < n; i++) {
    if (numbers[i] === 0) continue;
    if (types[i] === TILE_TELEIN) {
      if (kinds[i] !== CELL_TELE) continue;
    } else if (types[i] === TILE_TELEINEVIL) {
      const c = centreOf(col, i);
      if (col.isSolid(c.x, c.y) || col.isDeath(c.x, c.y)) continue;
      if (col.isAnyFreeze(c.x, c.y) && (looseExits === undefined || col.isDeepFreeze(c.x, c.y))) continue;
    } else continue;
    exits[i] = (types[i] === TILE_TELEINEVIL ? usableEvil : usable).get(numbers[i]) ?? -1;
  }
  return exits;
}

export type CheckpointGraph = { states: number; touch: Int16Array; soft: Uint8Array; checkIn: Uint8Array; checkIns: number[]; exitOf: number[] };

export function stateAfter(cp: CheckpointGraph, c: number, j: number): number {
  const t = cp.touch[j];
  return t < 0 ? c : cp.soft[j] === 1 ? (t === c ? c : 0) : t;
}

export function checkpointGraph(col: Collision, kinds: Uint8Array, looseExits?: Uint8Array, wide: { frozenIn?: boolean; softSet?: boolean; thawOut?: boolean; firstExit?: boolean } = {}): CheckpointGraph | null {
  const types = col.teleType;
  const numbers = col.teleNumber;
  if (types === undefined || numbers === undefined) return null;
  const n = col.width * col.height;
  const W = col.width;
  const checkIn = new Uint8Array(n);
  const checkIns: number[] = [];
  const outs = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const t = types[i];
    if (numbers[i] === 0 || (t !== TILE_TELECHECKIN && t !== TILE_TELECHECKINEVIL && t !== TILE_TELECHECKOUT)) continue;
    if (t === TILE_TELECHECKOUT) {
      let l = outs.get(numbers[i]);
      if (l === undefined) outs.set(numbers[i], (l = []));
      l.push(i);
      continue;
    }
    const c = centreOf(col, i);
    if (col.isSolid(c.x, c.y) || col.isDeath(c.x, c.y) || (col.isAnyFreeze(c.x, c.y) && (wide.frozenIn !== true || col.isDeepFreeze(c.x, c.y)))) continue;
    checkIn[i] = 1;
    checkIns.push(i);
  }
  if (checkIns.length === 0 || outs.size === 0) return null;

  const usable = (k: number): number => {
    const l = outs.get(k);
    if (l === undefined) return -1;
    const x0 = l[0] % W;
    const y0 = (l[0] - x0) / W;
    const lands = (i: number): boolean => kinds[i] === CELL_FREE || looseExits?.[i] === 1 || (wide.thawOut === true && kinds[i] === CELL_THAW);
    if (wide.firstExit === true && lands(l[0])) return l[0];
    return l.every((i) => lands(i) && Math.max(Math.abs((i % W) - x0), Math.abs(Math.floor(i / W) - y0)) <= TELE_EXIT_SPREAD) ? l[0] : -1;
  };

  const effective = (k: number): number => {
    for (let q = Math.min(k, 255); q >= 1; q--) if (outs.has(q)) return q;
    return 0;
  };
  const touch = new Int16Array(n).fill(-1);
  const soft = new Uint8Array(n);
  const ids = new Map<number, number>();
  const exitOf = [-1];
  const touched: { i: number; k: number }[] = [];
  const softPads: { i: number; k: number }[] = [];
  const deadFreeze = (i: number): boolean => {
    const c = centreOf(col, i);
    return kinds[i] === CELL_BLOCKED && col.isAnyFreeze(c.x, c.y) && !col.isDeepFreeze(c.x, c.y) && !col.isSolid(c.x, c.y) && !col.isDeath(c.x, c.y);
  };
  for (let i = 0; i < n; i++) {
    if (types[i] !== TILE_TELECHECK || numbers[i] === 0) continue;
    const k = effective(numbers[i]);
    const e = { i, k: usable(k) >= 0 ? k : 0 };
    if (kinds[i] === CELL_FREE) touched.push(e);

    else if (kinds[i] === CELL_THAW || looseExits?.[i] === 1 || deadFreeze(i)) (wide.softSet === true ? touched : softPads).push(e);
  }
  for (const k of [...new Set(touched.map((t) => t.k))].sort((a, b) => a - b)) {
    if (k === 0) continue;
    ids.set(k, exitOf.length);
    exitOf.push(usable(k));
  }
  if (ids.size === 0) return null;
  for (const { i, k } of touched) touch[i] = k === 0 ? 0 : (ids.get(k) as number);
  for (const { i, k } of softPads) {
    touch[i] = ids.get(k) ?? 0;
    soft[i] = 1;
  }
  return { states: exitOf.length, touch, soft, checkIn, checkIns, exitOf };
}

export function restCheckpoint(col: Collision, course: Course, from: number): number {
  for (let q = Math.min(from, course.path.length - 1); q >= 0; q--) {
    const i = course.path[q];
    if (col.teleTypeAtIndex(i) === TILE_TELECHECK && col.teleNumberAtIndex(i) !== 0) return col.teleNumberAtIndex(i);
  }
  return 0;
}

export function clearance(kinds: Uint8Array, W: number, H: number): Uint8Array {
  const d = new Uint8Array(W * H).fill(CLEAR_MAX);
  const queue: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (kinds[i] === CELL_BLOCKED) {
      d[i] = 0;
      queue.push(i);
    }
  }
  for (let h = 0; h < queue.length; h++) {
    const i = queue[h];
    const x = i % W;
    const y = (i - x) / W;
    if (d[i] >= CLEAR_MAX - 1) continue;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const nx = x + ox;
        const ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (d[j] > d[i] + 1) {
          d[j] = d[i] + 1;
          queue.push(j);
        }
      }
    }
  }
  return d;
}

export function supportOf(col: Collision): Uint8Array {
  const W = col.width;
  const H = col.height;
  const sat = new Int32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      const c = centreOf(col, y * W + x);
      if (col.isSolid(c.x, c.y) && !col.isNoHook(c.x, c.y)) row++;
      sat[(y + 1) * (W + 1) + x + 1] = sat[y * (W + 1) + x + 1] + row;
    }
  }
  const boxSum = (x0: number, y0: number, x1: number, y1: number): number =>
    sat[(y1 + 1) * (W + 1) + x1 + 1] - sat[y0 * (W + 1) + x1 + 1] - sat[(y1 + 1) * (W + 1) + x0] + sat[y0 * (W + 1) + x0];
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (y + 1 < H && col.isSolid(x * TILE + TILE / 2, (y + 1) * TILE + TILE / 2) && !col.isAnyFreeze(x * TILE + TILE / 2, y * TILE + TILE / 2)) {
        out[i] = 1;
        continue;
      }
      if (y === 0) continue;
      if (boxSum(Math.max(0, x - SUPPORT_SIDE), Math.max(0, y - SUPPORT_UP), Math.min(W - 1, x + SUPPORT_SIDE), y - 1) > 0) out[i] = 1;
    }
  }
  return out;
}

export class Heap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size(): number {
    return this.vals.length;
  }
  push(k: number, v: number): void {
    const keys = this.keys;
    const vals = this.vals;
    let i = vals.length;
    keys.push(k);
    vals.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= k) break;
      keys[i] = keys[p];
      vals[i] = vals[p];
      i = p;
    }
    keys[i] = k;
    vals[i] = v;
  }

  lastKey = 0;
  pop(): number {
    const keys = this.keys;
    const vals = this.vals;
    const topV = vals[0];
    this.lastKey = keys[0];
    const k = keys.pop() as number;
    const v = vals.pop() as number;
    const n = vals.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && keys[r] < keys[l] ? r : l;
        if (keys[c] >= k) break;
        keys[i] = keys[c];
        vals[i] = vals[c];
        i = c;
      }
      keys[i] = k;
      vals[i] = v;
    }
    return topV;
  }
}

export function tilesOf(col: Collision, ids: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < col.width * col.height; i++) if (ids.includes(col.tiles[i]) || ids.includes(front(col, i))) out.push(i);
  return out;
}

export function serverSpawnOf(col: Collision): number {
  for (const id of SPAWN_TILES) {
    for (let i = 0; i < col.width * col.height; i++) if (col.tiles[i] === id || front(col, i) === id) return i;
  }
  return -1;
}

export function thawStep(kinds: Uint8Array, touch: Uint8Array, fallU: Uint8Array, W: number, i: number, j: number, s: number): number {
  if (kinds[j] === CELL_THAW) return 1;
  if (s === 0) return 0;
  if (touch[j] === 1) return 0;

  const dx = (j % W) - (i % W);
  const dy = Math.floor(j / W) - Math.floor(i / W);
  if (Math.abs(dx) > 1 || Math.abs(dy) > 1) return s;
  if (fallU[j] === 1 && dx === 0 && dy === 1) return s;
  return s <= THAW_DRIFT_TILES ? s + 1 : -1;
}

export function thawTouch(col: Collision): Uint8Array {
  const W = col.width;
  const H = col.height;
  const out = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const c = centreOf(col, i);
    if (!col.isUnFreeze(c.x, c.y)) continue;
    const x = i % W;
    const y = (i - x) / W;
    for (let dy = -THAW_TOUCH_TILES; dy <= THAW_TOUCH_TILES; dy++) {
      for (let dx = -THAW_TOUCH_TILES; dx <= THAW_TOUCH_TILES; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < W && ny < H) out[ny * W + nx] = 1;
      }
    }
  }
  return out;
}

export function thawCheck(col: Collision, path: readonly number[], kinds: Uint8Array = cellKinds(col), touch: Uint8Array = thawTouch(col)): number {
  const fallU = unfreezeBelowOf(col);
  let s = 0;
  for (let k = 1; k < path.length; k++) {
    s = thawStep(kinds, touch, fallU, col.width, path[k - 1], path[k], s);
    if (s < 0) return k;
  }
  return -1;
}

type Rules = { wall: Uint8Array; restr: Uint8Array | null; open: boolean };

function blocksCorner(rules: Rules, exits: Int32Array, c: number, j: number): boolean {
  return rules.wall[c] === 1 && !(rules.open && exits[c] >= 0 && exits[c] === exits[j]);
}

export function stopperTable(col: Collision, kinds: Uint8Array): Uint8Array | null {
  let out: Uint8Array | null = null;
  const n = col.width * col.height;
  for (let i = 0; i < n; i++) {
    if (kinds[i] === CELL_BLOCKED) continue;
    const r = col.getMoveRestrictions(centreOf(col, i), TILE);
    if (r === 0) continue;
    out ??= new Uint8Array(n);
    out[i] = r;
  }
  return out;
}

function stopped(restr: Uint8Array | null, a: number, ox: number, oy: number): boolean {
  if (restr === null) return false;
  const r = restr[a];
  if (r === 0) return false;
  return (ox > 0 && (r & CANTMOVE_RIGHT) !== 0) || (ox < 0 && (r & CANTMOVE_LEFT) !== 0) || (oy > 0 && (r & CANTMOVE_DOWN) !== 0) || (oy < 0 && (r & CANTMOVE_UP) !== 0);
}

export function courseOf(col: Collision): Course | null {
  const b = buildCourse(col, true);
  if (b.course === null || b.restr === null) return b.course;
  const { path } = b.course;
  const W = col.width;
  let held = false;
  for (let k = 1; k < path.length && !held; k++) {
    const dx = (path[k] % W) - (path[k - 1] % W);
    const dy = Math.floor(path[k] / W) - Math.floor(path[k - 1] / W);

    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) continue;
    held = stopped(b.restr, path[k - 1], dx, dy);
  }
  if (!held) return b.course;
  const aware = buildCourse(col, false).course;
  return aware === null ? null : { ...aware, moved: true };
}

function buildCourse(col: Collision, blind: boolean): { course: Course | null; restr: Uint8Array | null } {
  const out: { restr: Uint8Array | null } = { restr: null };
  const course = courseBody(col, blind, out);
  return { course, restr: out.restr };
}

function courseBody(col: Collision, blind: boolean, out: { restr: Uint8Array | null }): Course | null {
  const W = col.width;
  const H = col.height;
  const kinds = cellKinds(col);
  const clear = clearance(kinds, W, H);
  const support = supportOf(col);
  let sources = tilesOf(col, SPAWN_TILES).filter((i) => kinds[i] !== CELL_BLOCKED);
  if (sources.length === 0) sources = tilesOf(col, [TILE_START]).filter((i) => kinds[i] !== CELL_BLOCKED);
  const finish = new Set(tilesOf(col, [TILE_FINISH]).filter((i) => kinds[i] !== CELL_BLOCKED));
  if (sources.length === 0 || finish.size === 0) return null;
  let exits = teleExits(col, kinds);

  const table = stopperTable(col, kinds);
  out.restr = table;
  const rules: Rules = { wall: kinds.map((k) => (k === CELL_BLOCKED ? 1 : 0)), restr: blind ? null : table, open: false };
  const { restr } = rules;

  const server = serverSpawnOf(col);
  const attempts: number[][] = server >= 0 && kinds[server] !== CELL_BLOCKED && sources.length > 1 ? [[server], sources] : [sources];
  const stepCost = (j: number, len: number): number => len * (1 + CLEAR_WEIGHT * (CLEAR_MAX - clear[j]) + (support[j] === 0 ? BARE_WEIGHT : 0)) + (kinds[j] === CELL_THAW ? FREEZE_STEP_COST : 0);
  const forward = (from: readonly number[], goal: ReadonlySet<number> = finish): { end: number; prev: Int32Array } => {
    const dist = new Float64Array(W * H).fill(Infinity);
    const prev = new Int32Array(W * H).fill(-1);
    const heap = new Heap();
    for (const s of from) {
      dist[s] = 0;
      heap.push(0, s);
    }
    let end = -1;
    while (heap.size > 0) {
      const i = heap.pop();
      const d = heap.lastKey;
      if (d > dist[i]) continue;
      if (goal.has(i)) {
        end = i;
        break;
      }
      const relax = (j: number, c: number): void => {
        if (d + c < dist[j]) {
          dist[j] = d + c;
          prev[j] = i;
          heap.push(d + c, j);
        }
      };

      if (exits[i] >= 0) {
        relax(exits[i], 1);
        continue;
      }
      if (kinds[i] === CELL_TELE) continue;
      const x = i % W;
      const y = (i - x) / W;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          if (ox === 0 && oy === 0) continue;
          const nx = x + ox;
          const ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx;
          if (kinds[j] === CELL_BLOCKED && exits[j] < 0) continue;
          if (ox !== 0 && oy !== 0 && (blocksCorner(rules, exits, y * W + nx, j) || blocksCorner(rules, exits, ny * W + x, j))) continue;
          if (stopped(restr, i, ox, oy)) continue;
          relax(j, stepCost(j, ox !== 0 && oy !== 0 ? Math.SQRT2 : 1));
        }
      }
    }
    return { end, prev };
  };
  let end = -1;
  let prev: Int32Array = new Int32Array(0);
  let fromServerSpawn = false;
  let usedFrom: readonly number[] = sources;
  for (let a = 0; a < attempts.length && end < 0; a++) {
    const r = forward(attempts[a]);
    end = r.end;
    prev = r.prev;
    usedFrom = attempts[a];
    fromServerSpawn = end >= 0 && (attempts.length === 1 ? server >= 0 && attempts[0].length === 1 && attempts[0][0] === server : a === 0);
  }

  if (end < 0) {
    const strictExits = exits;
    exits = teleExits(col, kinds, undefined, true);
    const reached = new Uint8Array(W * H);
    const flood = [...sources];
    for (const i of flood) reached[i] = 1;
    for (let h = 0; h < flood.length; h++) {
      const i = flood[h];
      const x = i % W;
      const y = (i - x) / W;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const nx = x + ox;
          const ny = y + oy;
          if ((ox === 0 && oy === 0) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx;
          if (reached[j] === 1 || kinds[j] === CELL_BLOCKED || kinds[j] === CELL_TELE) continue;
          if (ox !== 0 && oy !== 0 && (blocksCorner(rules, strictExits, y * W + nx, j) || blocksCorner(rules, strictExits, ny * W + x, j))) continue;
          if (stopped(restr, i, ox, oy)) continue;
          reached[j] = 1;
          flood.push(j);
        }
      }
    }
    for (let i = 0; i < exits.length; i++) {
      if (exits[i] < 0 || strictExits[i] >= 0) continue;
      const x = i % W;
      const y = (i - x) / W;
      let near = false;
      for (let oy = -1; oy <= 1 && !near; oy++) for (let ox = -1; ox <= 1 && !near; ox++) if ((ox !== 0 || oy !== 0) && x + ox >= 0 && y + oy >= 0 && x + ox < W && y + oy < H && reached[(y + oy) * W + x + ox] === 1) near = true;
      if (!near) exits[i] = -1;
    }

    rules.open = true;
    for (let a = 0; a < attempts.length && end < 0; a++) {
      const r = forward(attempts[a]);
      end = r.end;
      prev = r.prev;
      usedFrom = attempts[a];
      fromServerSpawn = end >= 0 && (attempts.length === 1 ? server >= 0 && attempts[0].length === 1 && attempts[0][0] === server : a === 0);
    }
  }
  if (end < 0) return null;
  const walked = (to: number, from: Int32Array): number[] => {
    const l: number[] = [];
    for (let i = to; i >= 0; i = from[i]) l.push(i);
    return l.reverse();
  };
  let path = walked(end, prev);

  const starts = new Set(tilesOf(col, [TILE_START]).filter((i) => kinds[i] !== CELL_BLOCKED));
  const overStart = (p: readonly number[]): boolean => starts.size === 0 || p.some((i) => starts.has(i));
  const touch = thawTouch(col);
  const freeAtEnd = (p: readonly number[]): boolean => {
    const fallU = unfreezeBelowOf(col);
    let s = 0;
    for (let k = 1; k < p.length && s >= 0; k++) s = thawStep(kinds, touch, fallU, W, p[k - 1], p[k], s);
    return s === 0;
  };

  const plain0 = path;
  let plainDetour = false;
  if (!overStart(path)) {
    const to = forward(usedFrom, starts);
    const on = to.end >= 0 ? forward([to.end]) : null;

    if (to.end >= 0 && on !== null && on.end >= 0 && freeAtEnd(walked(to.end, to.prev))) {
      path = walked(to.end, to.prev).concat(walked(on.end, on.prev).slice(1));
      plainDetour = true;
    }
  }

  let directed = false;

  let detour = plainDetour;
  let moved = plainDetour;
  if (thawCheck(col, path, kinds, touch) >= 0) {
    let d = directedPath(col, kinds, exits, finish, path[0], stepCost, touch, rules);
    let detourD = false;
    if (d !== null && !overStart(d)) {
      const d1 = directedPath(col, kinds, exits, starts, path[0], stepCost, touch, rules);
      const d2 = d1 === null ? null : directedPath(col, kinds, exits, finish, d1[d1.length - 1], stepCost, touch, rules);

      if (d1 !== null && d2 !== null && freeAtEnd(d1)) {
        d = d1.concat(d2.slice(1));
        detourD = true;
      }
    }
    if (d !== null) {
      path = d;
      directed = true;
      detour = detourD;
      moved = moved || detourD;
    }
  }

  if (moved && !detour) {
    const was = thawCheck(col, plain0, kinds, touch) < 0 ? plain0 : (directedPath(col, kinds, exits, finish, plain0[0], stepCost, touch, rules) ?? plain0);
    if (was.length === path.length && was.every((v, k) => v === path[k])) moved = false;
  }
  const along: number[] = [0];
  const teles: number[] = [];
  for (let k = 1; k < path.length; k++) {
    const dx = (path[k] % W) - (path[k - 1] % W);
    const dy = Math.floor(path[k] / W) - Math.floor(path[k - 1] / W);
    const tele = Math.abs(dx) > 1 || Math.abs(dy) > 1;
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
  const free = new Uint8Array(path.length);
  for (let k = 0; k < path.length; k++) free[k] = kinds[path[k]] === CELL_FREE ? 1 : 0;

  {
    const fallU = unfreezeBelowOf(col);
    let s = 0;
    for (let k = 1; k < path.length; k++) {
      s = thawStep(kinds, touch, fallU, W, path[k - 1], path[k], s);
      if (s !== 0) free[k] = 0;

      if (s < 0) s = 0;
    }
  }

  const startedCourse = (c: Course, before: (seeds: { tile: number; cost: number }[]) => Float64Array): Course => {
    const base: Course = moved ? { ...c, moved: true } : c;
    if (!detour || startLine <= 0) return base;
    const seeds = [...starts].filter((t) => Number.isFinite(c.toFinish[t])).map((tile) => ({ tile, cost: c.toFinish[tile] }));
    let cut = -1;
    for (let k = startLine; k < path.length - 1 && cut < 0; k++) if (free[k] === 1) cut = k;
    return { ...base, ...(cut >= 0 ? { cuts: [cut] } : {}), toFinishBefore: before(seeds) };
  };

  const plainIns = new Map<number, number[]>();
  const evilIns = new Map<number, number[]>();
  if (col.teleType !== undefined && col.teleNumber !== undefined) {
    const crossed = new Set<number>();
    for (const k of teles) if (col.teleType[path[k - 1]] === TILE_TELEINEVIL) crossed.add(col.teleNumber[path[k - 1]]);
    for (let i = 0; i < W * H; i++) {
      if (kinds[i] === CELL_TELE) {
        const n = col.teleNumber[i];
        let l = plainIns.get(n);
        if (l === undefined) plainIns.set(n, (l = []));
        l.push(i);
      } else if (exits[i] >= 0 && col.teleType[i] === TILE_TELEINEVIL && crossed.has(col.teleNumber[i])) {
        let l = evilIns.get(exits[i]);
        if (l === undefined) evilIns.set(exits[i], (l = []));
        l.push(i);
      }
    }
  }

  if (directed) {
    const directedCost = directedToFinish(col, kinds, exits, [...finish].map((tile) => ({ tile, cost: 0 })), stepCost, touch, plainIns, evilIns, rules);
    return startedCourse({ width: W, height: H, path, along, cps, teles, startLine, free, toFinish: directedCost, fromServerSpawn, directed: true as const }, (seeds) => directedToFinish(col, kinds, exits, seeds, stepCost, touch, plainIns, evilIns, rules));
  }

  const backward = (seeds: readonly { tile: number; cost: number }[]): Float64Array => {
    const cost = new Float64Array(W * H).fill(Infinity);
    const back = new Heap();
    for (const f of seeds) {
      cost[f.tile] = f.cost;
      back.push(f.cost, f.tile);
    }
    while (back.size > 0) {
      const j = back.pop();
      const d = back.lastKey;
      if (d > cost[j]) continue;
      const relax = (i: number, c: number): void => {
        if (d + c < cost[i]) {
          cost[i] = d + c;
          back.push(d + c, i);
        }
      };
      if (col.teleType !== undefined && col.teleNumber !== undefined && col.teleType[j] === TILE_TELEOUT) for (const i of plainIns.get(col.teleNumber[j]) ?? []) relax(i, 1);
      for (const i of evilIns.get(j) ?? []) relax(i, 1);
      const x = j % W;
      const y = (j - x) / W;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          if (ox === 0 && oy === 0) continue;
          const nx = x + ox;
          const ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const i = ny * W + nx;

          if (kinds[i] === CELL_BLOCKED || kinds[i] === CELL_TELE) continue;
          if (ox !== 0 && oy !== 0 && (blocksCorner(rules, exits, y * W + nx, j) || blocksCorner(rules, exits, ny * W + x, j))) continue;
          if (stopped(restr, i, -ox, -oy)) continue;
          relax(i, stepCost(j, ox !== 0 && oy !== 0 ? Math.SQRT2 : 1));
        }
      }
    }
    return cost;
  };
  const toFinish = backward([...finish].map((tile) => ({ tile, cost: 0 })));
  return startedCourse({ width: W, height: H, path, along, cps, teles, startLine, free, toFinish, fromServerSpawn }, (seeds) => backward(seeds));
}

function directedToFinish(
  col: Collision,
  kinds: Uint8Array,
  exits: Int32Array,
  seeds: readonly { tile: number; cost: number }[],
  stepCost: (j: number, len: number) => number,
  touch: Uint8Array,
  plainIns: ReadonlyMap<number, number[]>,
  evilIns: ReadonlyMap<number, number[]>,
  rules: Rules,
): Float64Array {
  const { restr } = rules;
  const W = col.width;
  const H = col.height;
  const S = THAW_STATES;
  const fallU = unfreezeBelowOf(col);
  const dist = new Float64Array(W * H * S).fill(Infinity);
  const heap = new Heap();
  for (const f of seeds) {
    for (let s = 0; s < S; s++) {
      dist[f.tile * S + s] = f.cost;
      heap.push(f.cost, f.tile * S + s);
    }
  }
  while (heap.size > 0) {
    const v = heap.pop();
    const d = heap.lastKey;
    if (d > dist[v]) continue;
    const j = Math.floor(v / S);
    const s2 = v - j * S;

    const relax = (i: number, c: number): void => {
      for (let s = 0; s < S; s++) {
        if (thawStep(kinds, touch, fallU, W, i, j, s) !== s2) continue;
        const u = i * S + s;
        if (d + c < dist[u]) {
          dist[u] = d + c;
          heap.push(d + c, u);
        }
      }
    };
    if (col.teleType !== undefined && col.teleNumber !== undefined && col.teleType[j] === TILE_TELEOUT) for (const i of plainIns.get(col.teleNumber[j]) ?? []) relax(i, 1);
    for (const i of evilIns.get(j) ?? []) relax(i, 1);
    if (kinds[j] === CELL_BLOCKED && exits[j] < 0) continue;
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
        if (ox !== 0 && oy !== 0 && (blocksCorner(rules, exits, ny * W + x, j) || blocksCorner(rules, exits, y * W + nx, j))) continue;
        if (stopped(restr, i, -ox, -oy)) continue;
        relax(i, stepCost(j, ox !== 0 && oy !== 0 ? Math.SQRT2 : 1));
      }
    }
  }
  const out = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const fz = kinds[i] === CELL_THAW ? dist[i * S + 1] : Infinity;
    out[i] = Number.isFinite(fz) ? fz : dist[i * S];
  }
  return out;
}

function directedPath(col: Collision, kinds: Uint8Array, exits: Int32Array, finish: ReadonlySet<number>, start: number, stepCost: (j: number, len: number) => number, touch: Uint8Array, rules: Rules): number[] | null {
  const { restr } = rules;
  const W = col.width;
  const H = col.height;
  const S = THAW_STATES;
  const fallU = unfreezeBelowOf(col);
  const dist = new Float64Array(W * H * S).fill(Infinity);
  const prev = new Int32Array(W * H * S).fill(-1);
  const heap = new Heap();
  dist[start * S] = 0;
  heap.push(0, start * S);
  let end = -1;
  while (heap.size > 0) {
    const v = heap.pop();
    const d = heap.lastKey;
    if (d > dist[v]) continue;
    const i = Math.floor(v / S);
    const s = v - i * S;
    if (finish.has(i)) {
      end = v;
      break;
    }
    const relax = (j: number, c: number): void => {
      const s2 = thawStep(kinds, touch, fallU, W, i, j, s);
      if (s2 < 0) return;
      const u = j * S + s2;
      if (d + c < dist[u]) {
        dist[u] = d + c;
        prev[u] = v;
        heap.push(d + c, u);
      }
    };
    if (exits[i] >= 0) {
      relax(exits[i], 1);
      continue;
    }
    if (kinds[i] === CELL_TELE) continue;
    const x = i % W;
    const y = (i - x) / W;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        if (ox === 0 && oy === 0) continue;
        const nx = x + ox;
        const ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (kinds[j] === CELL_BLOCKED && exits[j] < 0) continue;
        if (ox !== 0 && oy !== 0 && (blocksCorner(rules, exits, y * W + nx, j) || blocksCorner(rules, exits, ny * W + x, j))) continue;
        if (stopped(restr, i, ox, oy)) continue;
        relax(j, stepCost(j, ox !== 0 && oy !== 0 ? Math.SQRT2 : 1));
      }
    }
  }
  if (end < 0) return null;
  const path: number[] = [];
  for (let v = end; v >= 0; v = prev[v]) path.push(Math.floor(v / S));
  path.reverse();
  return path;
}

function indexAt(course: Course, tiles: number, lo: number): number {
  let k = lo;
  while (k < course.path.length - 1 && course.along[k] < tiles) k++;
  return onFree(course, k);
}

function onFree(course: Course, k: number): number {
  while (k < course.path.length - 1 && course.free[k] === 0) k++;
  return k;
}

export function cutSections(course: Course, every: number, maxTiles = 2 * every): Section[] {
  const last = course.path.length - 1;

  const pieces: { from: number; to: number; label: string }[] = [];
  if (course.cps.length > 0) {
    const inside = course.cps.filter((c) => c.at > 0 && c.at < last);
    const cuts = [0, ...inside.map((c) => onFree(course, c.at)), last];
    const names = ["start", ...inside.map((c) => `cp${c.cp}`)];
    for (let n = 0; n + 1 < cuts.length; n++) {
      const from = cuts[n];
      const to = cuts[n + 1];
      if (to <= from) continue;
      const len = course.along[to] - course.along[from];
      if (len <= maxTiles) {
        pieces.push({ from, to, label: names[n] });
        continue;
      }
      const parts = Math.max(2, Math.round(len / every));
      let a = from;
      for (let p = 1; p <= parts; p++) {
        const b = p === parts ? to : Math.min(to, indexAt(course, course.along[from] + (len * p) / parts, a + 1));
        if (b > a) pieces.push({ from: a, to: b, label: `${names[n]}.${p - 1}` });
        a = b;
      }
    }
  } else {
    let a = 0;
    let n = 0;
    while (a < last) {
      let b = indexAt(course, course.along[a] + every, a + 1);

      if (course.along[last] - course.along[b] < every / 2) b = last;
      pieces.push({ from: a, to: b, label: `s${n++}` });
      a = b;
    }
  }

  const forced = course.checks === undefined ? course.cuts : [...(course.cuts ?? []), ...course.checks].sort((a, b) => a - b);
  if (forced !== undefined && forced.length > 0) {
    const split: typeof pieces = [];
    for (const p of pieces) {
      let a = p.from;
      let part = 0;
      for (const c of forced) {
        if (c <= a || c >= p.to) continue;
        split.push({ from: a, to: c, label: part === 0 ? p.label : `${p.label}.c${part}` });
        a = c;
        part++;
      }
      split.push({ from: a, to: p.to, label: part === 0 ? p.label : `${p.label}.c${part}` });
    }
    pieces.splice(0, pieces.length, ...split);
  }

  const out: Section[] = [];
  for (const p of pieces) {
    let a = p.from;
    let part = 0;
    for (const k of course.teles) {
      if (k <= a || k > p.to) continue;
      let e = k - 2;
      while (e > a && course.free[e] === 0) e--;
      if (e > a) out.push({ idx: out.length, label: part === 0 ? p.label : `${p.label}+${part}`, from: a, to: e, tiles: course.along[e] - course.along[a] });
      const from = Math.max(a, e);
      out.push({ idx: out.length, label: `${p.label}+tele${part}`, from, to: k, tiles: course.along[k] - course.along[from], tele: true });
      part++;
      a = k;
    }
    if (p.to > a) out.push({ idx: out.length, label: part === 0 ? p.label : `${p.label}+${part}`, from: a, to: p.to, tiles: course.along[p.to] - course.along[a] });
  }
  return out;
}

export const START_SNAP_TILES = 4;
export function sectionStart(col: Collision, course: Course, sec: Section): { x: number; y: number; grounded: boolean } {
  const W = col.width;
  for (let k = sec.from; k <= Math.min(sec.to - 1, sec.from + START_SNAP_TILES); k++) {
    const i = course.path[k];
    const x = i % W;
    const y = (i - x) / W;
    if (y + 1 >= col.height) continue;
    const c = centreOf(col, i);
    const below = { x: c.x, y: c.y + TILE };

    if (!col.isSolid(below.x, below.y) || col.isAnyFreeze(c.x, c.y) || col.isDeath(c.x, c.y)) continue;
    return { x: c.x, y: (y + 1) * TILE - 15, grounded: true };
  }
  const c = centreOf(col, course.path[sec.from]);
  return { ...c, grounded: false };
}

export function gateCells(col: Collision, course: Course, at: number, kinds: Uint8Array = cellKinds(col)): number[] {
  const W = col.width;
  const path = course.path;
  const k0 = Math.max(0, at - 2);
  const k1 = Math.min(path.length - 1, at + 2);
  let dx = (path[k1] % W) - (path[k0] % W);
  let dy = Math.floor(path[k1] / W) - Math.floor(path[k0] / W);

  if (Math.abs(dx) > 4 || Math.abs(dy) > 4 || (dx === 0 && dy === 0)) {
    dx = 1;
    dy = 0;
  }
  const len = Math.hypot(dx, dy);
  const px = -dy / len;
  const py = dx / len;
  const cx = (path[at] % W) + 0.5;
  const cy = Math.floor(path[at] / W) + 0.5;
  const cells = new Set<number>();
  const free = (i: number): boolean => kinds[i] === CELL_FREE;
  const cellAt = (x: number, y: number): number => {
    const tx = Math.floor(x);
    const ty = Math.floor(y);
    return tx < 0 || ty < 0 || tx >= W || ty >= col.height ? -1 : ty * W + tx;
  };

  const ax = Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : 0;
  const ay = Math.abs(dx) >= Math.abs(dy) ? 0 : Math.sign(dy);
  for (const side of [1, -1]) {

    for (let s = side === 1 ? 0 : 0.25; s <= GATE_HALF_TILES; s += 0.25) {
      const i = cellAt(cx + side * s * px, cy + side * s * py);
      if (i < 0 || !free(i)) break;
      cells.add(i);
      const j = cellAt(cx + side * s * px + ax, cy + side * s * py + ay);
      if (j >= 0 && free(j)) cells.add(j);
    }
  }

  cells.add(path[at]);
  return [...cells].sort((a, b) => a - b);
}

export function bandCells(col: Collision, course: Course, at: number, kinds: Uint8Array = cellKinds(col)): number[] {
  const W = col.width;
  const H = col.height;
  const f = course.toFinish;
  const s = course.path[at];
  const top = f[s];
  if (!Number.isFinite(top)) return [s];
  const sx = s % W;
  const sy = (s - sx) / W;
  const cells: number[] = [];
  for (let y = Math.max(0, sy - BAND_RADIUS); y <= Math.min(H - 1, sy + BAND_RADIUS); y++) {
    for (let x = Math.max(0, sx - BAND_RADIUS); x <= Math.min(W - 1, sx + BAND_RADIUS); x++) {
      const i = y * W + x;
      if (kinds[i] !== CELL_FREE || !(f[i] <= top)) continue;
      let edge = false;
      for (let oy = -BAND_DEPTH; oy <= BAND_DEPTH && !edge; oy++) {
        for (let ox = -BAND_DEPTH; ox <= BAND_DEPTH; ox++) {
          const nx = x + ox;
          const ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx;

          if (kinds[j] !== CELL_BLOCKED && f[j] > top && Number.isFinite(f[j])) {
            edge = true;
            break;
          }
        }
      }
      if (edge) cells.push(i);
    }
  }
  return cells;
}

export function courseField(course: Course, to: number, v: number): Float64Array {
  const f = course.toFinish;
  const path = course.path;
  const step = TILE / v;

  const cost = new Float64Array(to + 1);
  const left = new Float64Array(to + 1);

  const wait = new Float64Array(to + 1);
  for (let k = 0; k <= to; k++) {
    cost[k] = f[path[k]];
    left[k] = course.along[to] - course.along[k];
    if (course.thawAlong !== undefined) wait[k] = course.thawAlong[to] - course.thawAlong[k];
  }

  for (let k = to - 1; k >= 0; k--) if (cost[k] < cost[k + 1]) cost[k] = cost[k + 1];
  const top = cost[to];
  const field = new Float64Array(f.length);
  for (let i = 0; i < field.length; i++) {
    const c = f[i];
    if (!(c > top)) {
      field[i] = c <= top ? 0 : Infinity;
      continue;
    }
    if (c === Infinity) {
      field[i] = Infinity;
      continue;
    }
    if (c >= cost[0]) {

      field[i] = (left[0] + (c - cost[0])) * step + wait[0];
      continue;
    }

    let lo = 0;
    let hi = to;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cost[mid] >= c) lo = mid;
      else hi = mid;
    }
    const span = cost[lo] - cost[hi];
    const t = span > 0 ? (cost[lo] - c) / span : 0;
    field[i] = (left[lo] + t * (left[hi] - left[lo])) * step + wait[lo] + t * (wait[hi] - wait[lo]);
  }
  return field;
}

export function sectionGoal(col: Collision, course: Course, sec: Section, kinds: Uint8Array = cellKinds(col), v: number = DEFAULT_SEARCH.v): PathGoal {
  const W = col.width;
  if (sec.tele === true) {
    const i = course.path[sec.to];
    const x = i % W;

    const entranceType = col.teleTypeAtIndex(course.path[Math.max(0, sec.to - 1)]);
    const checkIn = entranceType === TILE_TELECHECKIN || entranceType === TILE_TELECHECKINEVIL;

    const at = centreOf(col, course.path[Math.max(0, sec.to - 1)]);
    const frozenIn = checkIn && col.isAnyFreeze(at.x, at.y);
    return { zone: [{ x0: x, y0: (i - x) / W, x1: x, y1: (i - x) / W }], spots: [], stop: false, ...(course.landFrozen?.includes(sec.to) === true ? { enter: true } : { pass: true }), tele: true, ...(checkIn ? { checkIn: true } : {}), ...(frozenIn ? { frozenIn: true } : {}) };
  }
  const field = Number.isFinite(course.toFinish[course.path[sec.to]]) ? courseField(course, sec.to, v) : undefined;
  let cells = [...new Set([...gateCells(col, course, sec.to, kinds), ...bandCells(col, course, sec.to, kinds)])].sort((a, b) => a - b);

  if (course.flights !== undefined && course.flights.length > 0) {
    const inF = new Set(course.flights);
    const walked = new Set(course.path.filter((_, k) => !inF.has(k)));
    const fl = new Set(course.flights.map((k) => course.path[k]).filter((t) => !walked.has(t)));
    cells = cells.filter((i) => !fl.has(i));
  }

  if (sec.to === course.path.length - 1) {
    const isFinish = (i: number): boolean => col.tiles[i] === TILE_FINISH || front(col, i) === TILE_FINISH;
    const finish = cells.filter(isFinish);
    if (finish.length > 0) {
      const last = course.path[sec.to];
      const before = course.path[Math.max(0, sec.to - 2)];
      const dx = (last % W) - (before % W);
      const dy = Math.floor(last / W) - Math.floor(before / W);
      const step = Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : Math.sign(dy) * W;
      const past = step === 0 ? [] : finish.map((i) => i + step).filter((i) => i >= 0 && i < kinds.length && kinds[i] === CELL_FREE && !isFinish(i) && (Math.abs(step) !== 1 || Math.floor(i / W) === Math.floor((i - step) / W)));
      cells = [...new Set([...finish, ...past])].sort((a, b) => a - b);
    }
  }
  const zone: TileBox[] = [];
  for (const i of cells) {
    const x = i % W;
    const y = (i - x) / W;
    const last = zone[zone.length - 1];
    if (last !== undefined && last.y0 === y && last.x1 === x - 1) last.x1 = x;
    else zone.push({ x0: x, y0: y, x1: x, y1: y });
  }
  return field === undefined ? { zone, spots: [], stop: false, pass: true } : { zone, spots: [], stop: false, pass: true, field };
}
