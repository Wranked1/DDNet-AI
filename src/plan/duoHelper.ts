import type { Collision } from "../core/collision.ts";
import { TILE_TELECHECKIN, TILE_TELECHECKINEVIL, TILE_TELEIN, TILE_TELEINEVIL } from "../core/tuning.ts";
import { Heap } from "./goresCourse.ts";
import type { Course } from "./goresCourse.ts";
import type { PathGoal } from "./pathfind.ts";

const TILE = 32;

export const HELPER_V = 12;

export const ROUND_TUBE = 2;

export const ROUND_SAME = 5;
export const ROUND_OUT = 3;

export const ROUND_CLOSED_COST = 50;

export const ROUND_MIN_TILES = 6;

export const VANTAGE_REACH_PX = 360;
export const VANTAGE_AHEAD = 10;

export const VANTAGE_NEAR = 24;

export type WayRound = {

  field: Float64Array;

  tube: Uint8Array;
  same: Uint8Array;
  solid: Uint8Array;

  stretch: number;

  step: number;
  width: number;
};

export function stretchSteps(col: Collision, course: Course, from: number, to: number, reach: number): Uint8Array {
  const W = col.width;
  const H = col.height;
  const steps = new Uint8Array(W * H).fill(255);
  const solid = (x: number, y: number): boolean => col.isSolid(x * TILE + TILE / 2, y * TILE + TILE / 2);
  let front: number[] = [];
  for (let k = from + 1; k <= to - 1; k++) {
    const t = course.path[k];
    if (steps[t] === 0 || solid(t % W, Math.floor(t / W))) continue;
    steps[t] = 0;
    front.push(t);
  }
  for (let d = 1; d <= Math.min(reach, 254) && front.length > 0; d++) {
    const next: number[] = [];
    for (const i of front) {
      const x = i % W;
      const y = (i - x) / W;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const nx = x + ox;
          const ny = y + oy;
          if ((ox === 0 && oy === 0) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx;
          if (steps[j] !== 255 || solid(nx, ny)) continue;
          if (ox !== 0 && oy !== 0 && (solid(nx, y) || solid(x, ny))) continue;
          steps[j] = d;
          next.push(j);
        }
      }
    }
    front = next;
  }
  return steps;
}

export function roundField(col: Collision, goal: PathGoal, v: number, tube: Uint8Array | null): { field: Float64Array; solid: Uint8Array } {
  const W = col.width;
  const H = col.height;
  const step = TILE / v;
  const field = new Float64Array(W * H).fill(Infinity);
  const wall = new Uint8Array(W * H);
  const solid = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const px = (i % W) * TILE + TILE / 2;
    const py = Math.floor(i / W) * TILE + TILE / 2;
    if (col.isSolid(px, py)) {
      solid[i] = 1;
      wall[i] = 1;
      continue;
    }
    const tele = col.teleTypeAtIndex(i);
    if (col.isDeath(px, py) || col.isDeepFreeze(px, py) || ((tele === TILE_TELEIN || tele === TILE_TELEINEVIL || tele === TILE_TELECHECKIN || tele === TILE_TELECHECKINEVIL) && col.teleNumberAtIndex(i) !== 0)) wall[i] = 1;
  }
  const heap = new Heap();
  for (const b of goal.zone) {
    for (let ty = Math.max(0, b.y0); ty <= Math.min(H - 1, b.y1); ty++) {
      for (let tx = Math.max(0, b.x0); tx <= Math.min(W - 1, b.x1); tx++) {
        const i = ty * W + tx;

        if (wall[i] === 1 || field[i] === 0 || (goal.enter !== true && col.isAnyFreeze(tx * TILE + TILE / 2, ty * TILE + TILE / 2))) continue;
        field[i] = 0;
        heap.push(0, i);
      }
    }
  }
  while (heap.size > 0) {
    const i = heap.pop();
    const d = heap.lastKey;
    if (d > field[i]) continue;
    const x = i % W;
    const y = (i - x) / W;

    const into = tube !== null && tube[i] === 1 ? ROUND_CLOSED_COST : 1;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        if (ox === 0 && oy === 0) continue;
        const nx = x + ox;
        const ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (wall[j] === 1) continue;
        if (ox !== 0 && oy !== 0 && (solid[y * W + nx] === 1 || solid[ny * W + x] === 1)) continue;
        const c = d + (ox !== 0 && oy !== 0 ? step * Math.SQRT2 : step) * into;
        if (c < field[j]) {
          field[j] = c;
          heap.push(c, j);
        }
      }
    }
  }
  return { field, solid };
}

export function wayRound(col: Collision, course: Course, from: number, to: number, goal: PathGoal, v: number): WayRound | null {
  if (to - from < ROUND_MIN_TILES) return null;
  const steps = stretchSteps(col, course, from, to, ROUND_SAME);
  const tube = new Uint8Array(steps.length);
  const same = new Uint8Array(steps.length);
  for (let i = 0; i < steps.length; i++) {
    if (steps[i] <= ROUND_TUBE) tube[i] = 1;
    if (steps[i] !== 255) same[i] = 1;
  }
  const W = col.width;
  for (const b of goal.zone) {
    for (let ty = Math.max(0, b.y0); ty <= Math.min(col.height - 1, b.y1); ty++) for (let tx = Math.max(0, b.x0); tx <= Math.min(W - 1, b.x1); tx++) tube[ty * W + tx] = 0;
  }
  const { field, solid } = roundField(col, goal, v, tube);
  return { field, tube, same, solid, stretch: to - from - 1, step: TILE / v, width: W };
}

export function roundAt(field: Float64Array, width: number, step: number, px: number, py: number): number {
  const tx = Math.floor(px / TILE);
  const ty = Math.floor(py / TILE);
  const height = field.length / width;
  if (tx < 0 || ty < 0 || tx >= width || ty >= height) return Infinity;
  let f = field[ty * width + tx];
  if (!Number.isFinite(f)) {
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const nx = tx + ox;
        const ny = ty + oy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) f = Math.min(f, field[ny * width + nx] + step);
      }
    }
  }
  return f;
}

export function roundOutside(r: WayRound, px: number, py: number): number | null {
  const W = r.width;
  const H = r.field.length / W;
  let sx = Math.floor(px / TILE);
  let sy = Math.floor(py / TILE);
  if (sx < 0 || sy < 0 || sx >= W || sy >= H) return null;
  if (!Number.isFinite(r.field[sy * W + sx])) {

    let best = -1;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const nx = sx + ox;
        const ny = sy + oy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        if (Number.isFinite(r.field[ny * W + nx]) && (best < 0 || r.field[ny * W + nx] < r.field[best])) best = ny * W + nx;
      }
    }
    if (best < 0) return null;
    sx = best % W;
    sy = (best - sx) / W;
  }

  const out = new Int32Array(W * H).fill(-1);
  const next: number[] = [];
  const nextOf = (i: number): void => {
    next.length = 0;
    const x = i % W;
    const y = (i - x) / W;
    const f = r.field[i];
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const nx = x + ox;
        const ny = y + oy;
        if ((ox === 0 && oy === 0) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (!(r.field[j] < f)) continue;
        if (ox !== 0 && oy !== 0 && (r.solid[y * W + nx] === 1 || r.solid[ny * W + x] === 1)) continue;
        const c = (ox !== 0 && oy !== 0 ? r.step * Math.SQRT2 : r.step) * (r.tube[j] === 1 ? ROUND_CLOSED_COST : 1);
        if (Math.abs(r.field[j] + c - f) <= 1e-6 * Math.max(1, f)) next.push(j);
      }
    }
  };
  const stack: number[] = [sy * W + sx];
  while (stack.length > 0) {
    const i = stack[stack.length - 1];
    if (out[i] >= 0) {
      stack.pop();
      continue;
    }
    const own = r.same[i] === 1 ? 0 : 1;
    if (r.field[i] === 0) {
      out[i] = own;
      stack.pop();
      continue;
    }
    nextOf(i);
    let least = -1;
    let waits = false;
    for (const j of next) {
      if (out[j] < 0) {
        stack.push(j);
        waits = true;
      } else if (least < 0 || out[j] < least) least = out[j];
    }
    if (waits) continue;

    out[i] = least < 0 ? W * H : own + least;
    stack.pop();
  }
  return out[sy * W + sx];
}

export function hasWayRound(r: WayRound, px: number, py: number): boolean {
  const f = roundAt(r.field, r.width, r.step, px, py);
  if (!Number.isFinite(f) || !(f < 0.5 * ROUND_CLOSED_COST * r.step * r.stretch)) return false;
  const out = roundOutside(r, px, py);
  return out !== null && out >= ROUND_OUT;
}

export type Vantage = { back: (hx: number, hy: number, ox: number, oy: number) => number; through: (ox: number, oy: number) => number; tiles: number };
export function stretchVantage(col: Collision, course: Course, from: number, to: number, r: WayRound, field: (x: number, y: number) => number, v: number, span: number): Vantage {
  const W = col.width;
  const H = col.height;
  const step = TILE / v;
  const cx = (i: number): number => (i % W) * TILE + TILE / 2;
  const cy = (i: number): number => Math.floor(i / W) * TILE + TILE / 2;
  const first = course.path[from];
  const side = 0.5 * roundAt(r.field, W, r.step, cx(first), cy(first));

  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < W * H; i++) {
    if (!(r.field[i] < side) || r.tube[i] === 1) continue;
    const x = i % W;
    const y = (i - x) / W;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const none: Vantage = { tiles: 0, back: () => Infinity, through: () => 0 };
  if (x1 < 0) return none;

  const gate = new Uint8Array(bw * bh);
  let tiles = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * W + x;
      if (!(r.field[i] < side) || r.tube[i] === 1) continue;
      const tele = col.teleTypeAtIndex(i);
      const free = !col.isAnyFreeze(cx(i), cy(i)) && !col.isDeath(cx(i), cy(i)) && !((tele === TILE_TELEIN || tele === TILE_TELEINEVIL || tele === TILE_TELECHECKIN || tele === TILE_TELECHECKINEVIL) && col.teleNumberAtIndex(i) !== 0);
      gate[(y - y0) * bw + (x - x0)] = free ? 2 : 1;
      if (free) tiles++;
    }
  }
  if (tiles === 0) return none;

  const reach = Math.ceil(VANTAGE_REACH_PX / TILE);
  const sightOf = (p: number, out: number[]): number[] => {
    const px = p % W;
    const py = (p - px) / W;
    const pc = { x: cx(p), y: cy(p) };
    for (let y = Math.max(y0, py - reach); y <= Math.min(y1, py + reach); y++) {
      for (let x = Math.max(x0, px - reach); x <= Math.min(x1, px + reach); x++) {
        const g = (y - y0) * bw + (x - x0);
        if (gate[g] !== 2) continue;
        const c = { x: x * TILE + TILE / 2, y: y * TILE + TILE / 2 };
        if (Math.hypot(c.x - pc.x, c.y - pc.y) > VANTAGE_REACH_PX || col.intersectLineHook(c, pc).collision !== 0) continue;
        out.push(g);
      }
    }
    return out;
  };

  const fieldTo = (targets: readonly number[]): Float32Array => {
    const f = new Float32Array(bw * bh).fill(Infinity);
    const heap = new Heap();
    for (const g of targets) {
      if (f[g] === 0) continue;
      f[g] = 0;
      heap.push(0, g);
    }
    while (heap.size > 0) {
      const g = heap.pop();
      const d = heap.lastKey;
      if (d > f[g]) continue;
      const bx = g % bw;
      const by = (g - bx) / bw;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const nx = bx + ox;
          const ny = by + oy;
          if ((ox === 0 && oy === 0) || nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
          const n = ny * bw + nx;
          if (gate[n] === 0) continue;
          if (ox !== 0 && oy !== 0 && (r.solid[(by + y0) * W + nx + x0] === 1 || r.solid[(ny + y0) * W + bx + x0] === 1)) continue;

          const c = Math.fround(d + (ox !== 0 && oy !== 0 ? step * Math.SQRT2 : step));
          if (c < f[n]) {
            f[n] = c;
            heap.push(c, n);
          }
        }
      }
    }
    return f;
  };

  const mouth: number[] = [];
  for (let k = from + 1; k <= Math.min(to - 1, from + VANTAGE_AHEAD); k++) sightOf(course.path[k], mouth);
  const mouthField = mouth.length > 0 ? fieldTo(mouth) : null;

  let sx0 = W;
  let sy0 = H;
  let sx1 = -1;
  let sy1 = -1;
  for (let k = from; k <= to; k++) {
    const t = course.path[k];
    const x = t % W;
    const y = (t - x) / W;
    sx0 = Math.min(sx0, x);
    sx1 = Math.max(sx1, x);
    sy0 = Math.min(sy0, y);
    sy1 = Math.max(sy1, y);
  }
  sx0 = Math.max(0, sx0 - VANTAGE_NEAR);
  sy0 = Math.max(0, sy0 - VANTAGE_NEAR);
  sx1 = Math.min(W - 1, sx1 + VANTAGE_NEAR);
  sy1 = Math.min(H - 1, sy1 + VANTAGE_NEAR);
  const sw = sx1 - sx0 + 1;
  const sh = sy1 - sy0 + 1;

  const partners = (i: number): boolean => {
    if (r.solid[i] === 1 || (r.tube[i] !== 1 && r.field[i] < side)) return false;
    const tele = col.teleTypeAtIndex(i);
    return !col.isDeath(cx(i), cy(i)) && !col.isDeepFreeze(cx(i), cy(i)) && !((tele === TILE_TELEIN || tele === TILE_TELEINEVIL || tele === TILE_TELECHECKIN || tele === TILE_TELECHECKINEVIL) && col.teleNumberAtIndex(i) !== 0);
  };
  const sights = new Map<number, number[]>();
  const toSeen = new Float32Array(sw * sh).fill(Infinity);
  const seenOf = new Int32Array(sw * sh).fill(-1);
  {
    const heap = new Heap();
    for (let y = sy0; y <= sy1; y++) {
      for (let x = sx0; x <= sx1; x++) {
        const i = y * W + x;
        if (!partners(i)) continue;
        const list = sightOf(i, []);
        if (list.length === 0) continue;
        sights.set(i, list);
        const b = (y - sy0) * sw + (x - sx0);
        toSeen[b] = 0;
        seenOf[b] = i;
        heap.push(0, b);
      }
    }
    while (heap.size > 0) {
      const b = heap.pop();
      const d = heap.lastKey;
      if (d > toSeen[b]) continue;
      const bx = b % sw;
      const by = (b - bx) / sw;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const nx = bx + ox;
          const ny = by + oy;
          if ((ox === 0 && oy === 0) || nx < 0 || ny < 0 || nx >= sw || ny >= sh) continue;
          if (!partners((ny + sy0) * W + nx + sx0)) continue;
          if (ox !== 0 && oy !== 0 && (r.solid[(by + sy0) * W + nx + sx0] === 1 || r.solid[(ny + sy0) * W + bx + sx0] === 1)) continue;
          const c = Math.fround(d + (ox !== 0 && oy !== 0 ? step * Math.SQRT2 : step));
          const n = ny * sw + nx;
          if (c < toSeen[n]) {
            toSeen[n] = c;
            seenOf[n] = seenOf[b];
            heap.push(c, n);
          }
        }
      }
    }
  }

  const boxOf = (tx: number, ty: number): number => (tx < sx0 || ty < sy0 || tx > sx1 || ty > sy1 ? -1 : (ty - sy0) * sw + (tx - sx0));

  const bySeen = new Map<number, Float32Array>();
  const entry = field(cx(first), cy(first));
  return {
    tiles,
    back: (hx, hy, ox, oy) => {
      const hxT = Math.floor(hx / TILE) - x0;
      const hyT = Math.floor(hy / TILE) - y0;
      if (hxT < 0 || hyT < 0 || hxT >= bw || hyT >= bh) return Infinity;

      const b = boxOf(Math.floor(ox / TILE), Math.floor(oy / TILE));
      const q = b < 0 ? -1 : seenOf[b];
      let f = mouthField;
      if (q >= 0) {
        let known = bySeen.get(q);
        if (known === undefined) {
          known = fieldTo(sights.get(q) as number[]);
          bySeen.set(q, known);
        }
        f = known;
      }
      return f === null ? Infinity : f[hyT * bw + hxT];
    },
    through: (ox, oy) => {
      const tx = Math.floor(ox / TILE);
      const ty = Math.floor(oy / TILE);
      if (tx < 0 || ty < 0 || tx >= W || ty >= H) return 0;
      const i = ty * W + tx;
      if (!Number.isFinite(entry)) return 0;
      if (r.tube[i] !== 1 && r.field[i] < side) return entry + span + Math.max(0, side - r.field[i]);
      const f = field(ox, oy);
      if (!Number.isFinite(f)) return 0;

      const b = boxOf(tx, ty);
      const away = sights.size === 0 ? 0 : b < 0 ? span : Math.min(span, toSeen[b]);
      return Math.max(0, entry + span - f - away);
    },
  };
}
