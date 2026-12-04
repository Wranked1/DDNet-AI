import type { Collision } from "../core/collision.ts";
import { CANTMOVE_DOWN, PHYSICAL_SIZE } from "../core/tuning.ts";
import type { Course } from "./goresCourse.ts";
import type { LedgeRef } from "./carryCut.ts";
import type { TileBox } from "./pathfind.ts";

const TILE = 32;

export const LAMBDA = 8;
export const MU = 0.5;

export const RADIUS = 8;

const BLOCK_TILES = 2;

export const WINDOW_BACK = 60;
export const WINDOW_EXTRA = 60;

export const REST_TICKS = 40;
export const REST_V = 0.6;
export const ZONE_STEPS = 2;

export const LEDGE_SPAN = 3;
export const ALONE_ZONE_STEPS = 4;
export const SETTLE_TICKS = 80;
export const REST_TRIP_TILES = 6;

export type RecTrack = {
  map: string;
  mapSha256: string;
  tick: Int32Array;
  x: [Float64Array, Float64Array];
  y: [Float64Array, Float64Array];
  vx: [Float64Array, Float64Array];
  vy: [Float64Array, Float64Array];
  frozen: [Uint8Array, Uint8Array];

  roped: [Uint8Array, Uint8Array];
};

export function recTrackOf(rec: unknown): RecTrack {
  const r = rec as { map?: unknown; mapSha256?: unknown; fields?: unknown; ticks?: unknown };
  if (!Array.isArray(r.fields) || !Array.isArray(r.ticks)) throw new Error("recGuide: not a dataset record (no fields/ticks)");
  const fields = r.fields as unknown[];
  const at = (name: string): number => {
    const i = fields.indexOf(name);
    if (i < 0) throw new Error(`recGuide: the record has no field ${name}`);
    return i;
  };
  const iTick = at("tick");
  const iX = [at("tee0.x"), at("tee1.x")];
  const iY = [at("tee0.y"), at("tee1.y")];
  const iFz = [at("tee0.frozen"), at("tee1.frozen")];
  const iHs = [at("tee0.hookState"), at("tee1.hookState")];
  const iHp = [at("tee0.hookedPartner"), at("tee1.hookedPartner")];
  const rows = (r.ticks as unknown[]).filter((row): row is unknown[] => Array.isArray(row) && typeof row[iTick] === "number" && typeof row[iX[0]] === "number" && typeof row[iY[0]] === "number" && typeof row[iX[1]] === "number" && typeof row[iY[1]] === "number");
  const n = rows.length;
  if (n === 0) throw new Error("recGuide: the record has no frame with both tees");
  const tick = new Int32Array(n);
  const x: [Float64Array, Float64Array] = [new Float64Array(n), new Float64Array(n)];
  const y: [Float64Array, Float64Array] = [new Float64Array(n), new Float64Array(n)];
  const frozen: [Uint8Array, Uint8Array] = [new Uint8Array(n), new Uint8Array(n)];
  const roped: [Uint8Array, Uint8Array] = [new Uint8Array(n), new Uint8Array(n)];
  for (let f = 0; f < n; f++) {
    const row = rows[f];
    tick[f] = row[iTick] as number;
    if (f > 0 && tick[f] <= tick[f - 1]) throw new Error(`recGuide: the record's ticks are not increasing at ${tick[f]}`);
    for (let k = 0; k < 2; k++) {
      x[k][f] = row[iX[k]] as number;
      y[k][f] = row[iY[k]] as number;
      frozen[k][f] = row[iFz[k]] ? 1 : 0;

      roped[k][f] = row[iHp[k]] && (row[iHs[k]] as number) > 0 ? 1 : 0;
    }
  }
  const vx: [Float64Array, Float64Array] = [new Float64Array(n), new Float64Array(n)];
  const vy: [Float64Array, Float64Array] = [new Float64Array(n), new Float64Array(n)];
  for (let k = 0; k < 2; k++) {
    for (let f = 0; f < n; f++) {
      const a = f > 0 && tick[f] - tick[f - 1] === 1 ? f - 1 : f;
      const b = f + 1 < n && tick[f + 1] - tick[f] === 1 ? f + 1 : f;
      const dt = tick[b] - tick[a];
      vx[k][f] = dt > 0 ? (x[k][b] - x[k][a]) / dt : 0;
      vy[k][f] = dt > 0 ? (y[k][b] - y[k][a]) / dt : 0;
    }
  }
  return { map: typeof r.map === "string" ? r.map : "", mapSha256: typeof r.mapSha256 === "string" ? r.mapSha256 : "", tick, x, y, vx, vy, frozen, roped };
}

export function recTrackOfOne(map: string, mapSha256: string, tick: Int32Array, x: Float64Array, y: Float64Array, frozen: Uint8Array, roped: Uint8Array): RecTrack {
  const n = tick.length;
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);
  for (let f = 0; f < n; f++) {
    const a = f > 0 && tick[f] - tick[f - 1] === 1 ? f - 1 : f;
    const b = f + 1 < n && tick[f + 1] - tick[f] === 1 ? f + 1 : f;
    const dt = tick[b] - tick[a];
    vx[f] = dt > 0 ? (x[b] - x[a]) / dt : 0;
    vy[f] = dt > 0 ? (y[b] - y[a]) / dt : 0;
  }
  return { map, mapSha256, tick, x: [x, x], y: [y, y], vx: [vx, vx], vy: [vy, vy], frozen: [frozen, frozen], roped: [roped, roped] };
}

export function frameOf(track: RecTrack, t: number): number {
  let lo = 0;
  let hi = track.tick.length - 1;
  if (t >= track.tick[hi]) return hi;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (track.tick[m] < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

export function recCargoTee(track: RecTrack, f0: number, f1: number): number {
  const n = [0, 0];
  for (let f = f0; f <= f1; f++) for (let k = 0; k < 2; k++) n[k] += track.frozen[k][f];
  const span = f1 - f0 + 1;
  const k = n[0] >= n[1] ? 0 : 1;
  return n[k] * 2 >= span ? k : -1;
}

export function recRoles(track: RecTrack, f0: number, f1: number, xs: readonly number[], ys: readonly number[], cargo: number): [number, number] {
  const rc = cargo >= 0 ? recCargoTee(track, f0, f1) : -1;
  if (cargo >= 0 && rc >= 0) return cargo === rc ? [0, 1] : [1, 0];
  const d = (i: number, k: number): number => Math.hypot(xs[i] - track.x[k][f0], ys[i] - track.y[k][f0]);
  return d(0, 0) + d(1, 1) <= d(0, 1) + d(1, 0) ? [0, 1] : [1, 0];
}

export function courseIndexOf(col: Collision, course: Course): Int32Array {
  const W = course.width;
  const H = course.height;
  const idx = new Int32Array(W * H).fill(-1);
  const queue = new Int32Array(W * H);
  let head = 0;
  let tail = 0;
  for (let k = 0; k < course.path.length; k++) {
    const t = course.path[k];
    if (t < 0 || t >= W * H || idx[t] >= 0) continue;
    idx[t] = k;
    queue[tail++] = t;
  }
  while (head < tail) {
    const t = queue[head++];
    const x = t % W;
    const yy = (t - x) / W;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx;
      const ny = yy + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const n = ny * W + nx;
      if (idx[n] >= 0 || col.isSolid(nx * TILE + 16, ny * TILE + 16)) continue;
      idx[n] = idx[t];
      queue[tail++] = n;
    }
  }
  return idx;
}

export function courseIndexAt(idx: Int32Array, W: number, H: number, x: number, y: number): number {
  const tx = Math.floor(x / TILE);
  const ty = Math.floor(y / TILE);
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return -1;
  return idx[ty * W + tx];
}

export type RecWindow = { f0: number; f1: number; roles: [number, number]; dist: number };

export function recWindowOf(track: RecTrack, idx: Int32Array, W: number, H: number, xs: readonly number[], ys: readonly number[], cargo: number, from: number, to: number, extra = WINDOW_EXTRA): RecWindow | null {
  const n = track.tick.length;
  const far = new Int32Array(n);
  for (let f = 0; f < n; f++) far[f] = Math.max(courseIndexAt(idx, W, H, track.x[0][f], track.y[0][f]), courseIndexAt(idx, W, H, track.x[1][f], track.y[1][f]));
  let best = -1;
  let bestD = Infinity;
  let bestRoles: [number, number] = [0, 1];
  for (let f = 0; f < n; f++) {
    if (far[f] < from - WINDOW_BACK || far[f] > to) continue;

    const roles = recRoles(track, f, Math.min(n - 1, f + 400), xs, ys, cargo);
    const d = Math.hypot(xs[0] - track.x[roles[0]][f], ys[0] - track.y[roles[0]][f]) + Math.hypot(xs[1] - track.x[roles[1]][f], ys[1] - track.y[roles[1]][f]);
    if (d < bestD) {
      bestD = d;
      best = f;
      bestRoles = roles;
    }
  }
  if (best < 0) return null;
  let f1 = n - 1;
  for (let f = best + 1; f < n; f++) {
    if (far[f] >= to) {
      f1 = f;
      break;
    }
  }
  return { f0: best, f1: Math.min(n - 1, f1 + extra), roles: bestRoles, dist: bestD / TILE };
}

export type RecGuideOpts = { lambda: number; mu: number; radius: number };
export const DEFAULT_REC_GUIDE: RecGuideOpts = { lambda: LAMBDA, mu: MU, radius: RADIUS };

export class RecGuide {
  readonly f0: number;
  readonly f1: number;
  readonly roles: [number, number];
  readonly opts: RecGuideOpts;

  readonly lead: number;
  private readonly bx0: number;
  private readonly by0: number;
  private readonly bw: number;
  private readonly bh: number;
  private readonly start: Int32Array;
  private readonly items: Int32Array;

  private readonly px: [Float64Array, Float64Array];
  private readonly py: [Float64Array, Float64Array];
  private readonly pvx: [Float64Array, Float64Array];
  private readonly pvy: [Float64Array, Float64Array];
  private readonly prog: Float64Array;

  frame = -1;
  dev = 0;
  readonly one: boolean;
  constructor(track: RecTrack, f0: number, f1: number, roles: [number, number], opts: Partial<RecGuideOpts> = {}, one = false) {
    this.opts = { ...DEFAULT_REC_GUIDE, ...opts };
    this.one = one;
    this.f0 = f0;
    this.f1 = f1;
    this.roles = roles;
    const n = f1 - f0 + 1;
    const take = (a: [Float64Array, Float64Array]): [Float64Array, Float64Array] => [a[roles[0]].slice(f0, f1 + 1), a[roles[1]].slice(f0, f1 + 1)];
    this.px = take(track.x);
    this.py = take(track.y);
    this.pvx = take(track.vx);
    this.pvy = take(track.vy);
    this.prog = new Float64Array(n);
    for (let f = 0; f < n; f++) this.prog[f] = track.tick[f0 + f] - track.tick[f0];

    const len = [0, 0];
    for (let i = 0; i < 2; i++) for (let f = 1; f < n; f++) len[i] += Math.hypot(this.px[i][f] - this.px[i][f - 1], this.py[i][f] - this.py[i][f - 1]);
    this.lead = len[0] >= len[1] ? 0 : 1;
    const L = this.lead;
    const R = this.opts.radius * TILE;
    const B = BLOCK_TILES * TILE;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let f = 0; f < n; f++) {
      minX = Math.min(minX, this.px[L][f]);
      maxX = Math.max(maxX, this.px[L][f]);
      minY = Math.min(minY, this.py[L][f]);
      maxY = Math.max(maxY, this.py[L][f]);
    }
    this.bx0 = Math.floor((minX - R) / B);
    this.by0 = Math.floor((minY - R) / B);
    this.bw = Math.floor((maxX + R) / B) - this.bx0 + 1;
    this.bh = Math.floor((maxY + R) / B) - this.by0 + 1;
    const nb = this.bw * this.bh;

    const count = new Int32Array(nb + 1);
    const span = (v: number, lo: number): [number, number] => [Math.floor((v - R) / B) - lo, Math.floor((v + R) / B) - lo];
    for (let f = 0; f < n; f++) {
      const [ax, bx] = span(this.px[L][f], this.bx0);
      const [ay, by] = span(this.py[L][f], this.by0);
      for (let yy = ay; yy <= by; yy++) for (let xx = ax; xx <= bx; xx++) count[yy * this.bw + xx]++;
    }
    this.start = new Int32Array(nb + 1);
    for (let b = 0; b < nb; b++) this.start[b + 1] = this.start[b] + count[b];
    this.items = new Int32Array(this.start[nb]);
    const fill = this.start.slice(0, nb);
    for (let f = n - 1; f >= 0; f--) {
      const [ax, bx] = span(this.px[L][f], this.bx0);
      const [ay, by] = span(this.py[L][f], this.by0);
      for (let yy = ay; yy <= by; yy++) for (let xx = ax; xx <= bx; xx++) this.items[fill[yy * this.bw + xx]++] = f;
    }
  }

  get ticks(): number {
    return this.prog[this.prog.length - 1];
  }

  posOf(i: number, f: number): [number, number] {
    return [this.px[i][f], this.py[i][f]];
  }

  rate(x0: number, y0: number, vx0: number, vy0: number, x1: number, y1: number, vx1: number, vy1: number, lo = 0, hi = Infinity): number {
    const L = this.lead;
    const lx = L === 0 ? x0 : x1;
    const ly = L === 0 ? y0 : y1;
    const B = BLOCK_TILES * TILE;
    const bx = Math.floor(lx / B) - this.bx0;
    const by = Math.floor(ly / B) - this.by0;
    this.frame = -1;
    this.dev = 0;
    if (bx < 0 || by < 0 || bx >= this.bw || by >= this.bh) return 0;
    const b = by * this.bw + bx;
    const R = this.opts.radius * TILE;
    const lam = this.opts.lambda / TILE;
    const mu = this.opts.mu;
    let best = -Infinity;
    for (let j = this.start[b]; j < this.start[b + 1]; j++) {
      const f = this.items[j];
      if (f > hi) continue;
      if (f < lo) break;
      const p = this.prog[f];
      if (p <= best) break;
      const d0 = Math.hypot(x0 - this.px[0][f], y0 - this.py[0][f]);
      if (d0 > R) continue;
      const d1 = this.one ? 0 : Math.hypot(x1 - this.px[1][f], y1 - this.py[1][f]);
      if (d1 > R) continue;
      const s = p - lam * (d0 + d1) - mu * (Math.hypot(vx0 - this.pvx[0][f], vy0 - this.pvy[0][f]) + (this.one ? 0 : Math.hypot(vx1 - this.pvx[1][f], vy1 - this.pvy[1][f])));
      if (s > best) {
        best = s;
        this.frame = f;
        this.dev = (d0 + d1) / TILE;
      }
    }
    return best === -Infinity ? 0 : Math.max(0, best) + 1;
  }
}

export type RecPhase = { f: number; tick: number; ledge: LedgeRef; cross: TileBox[]; alone: boolean; rest: boolean; stand: boolean; cargo: [number, number]; carrier: [number, number] };

export function zoneOf(col: Collision, tx: number, ty: number, steps: number, standing = false): TileBox[] {
  const seen = new Set<number>([ty * col.width + tx]);
  let front = [[tx, ty]];
  const out: TileBox[] = [{ x0: tx, y0: ty, x1: tx, y1: ty }];
  for (let k = 0; k < steps; k++) {
    const next: number[][] = [];
    for (const [x, y] of front) {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= col.width || ny >= col.height) continue;
        const key = ny * col.width + nx;
        if (seen.has(key) || col.isSolid(nx * TILE + 16, ny * TILE + 16)) continue;
        seen.add(key);
        next.push([nx, ny]);
        out.push({ x0: nx, y0: ny, x1: nx, y1: ny });
      }
    }
    front = next;
  }

  return standing ? out.filter((b, i) => i === 0 || col.isSolid(b.x0 * TILE + 16, (b.y0 + 1) * TILE + 16)) : out;
}

function standsAt(col: Collision, track: RecTrack, k: number, f: number): boolean {
  const half = PHYSICAL_SIZE / 2;
  const x = track.x[k][f];
  const y = track.y[k][f];

  return Math.abs(track.vy[k][f]) < REST_V && (col.isSolid(x + half - 2, y + half + 5) || col.isSolid(x - half + 2, y + half + 5));
}
export const ROPE_REACH = 380;

export function recRests(track: RecTrack, f0: number, f1: number, cargoRec: number, col?: Collision): [number, number][] {
  const half = PHYSICAL_SIZE / 2;

  const held = (x: number, y: number): boolean => col === undefined || col.isSolid(x + half - 2, y + half + 5) || col.isSolid(x - half + 2, y + half + 5) || (col.getMoveRestrictions({ x, y }) & CANTMOVE_DOWN) !== 0;
  const out: [number, number][] = [];
  let a = -1;
  for (let f = f0; f <= f1 + 1; f++) {
    const still = f <= f1 && Math.abs(track.vx[cargoRec][f]) < REST_V && Math.abs(track.vy[cargoRec][f]) < REST_V && held(track.x[cargoRec][f], track.y[cargoRec][f]) && (f === f0 || track.tick[f] - track.tick[f - 1] === 1);
    if (still && a < 0) a = f;
    if (!still && a >= 0) {
      if (track.tick[f - 1] - track.tick[a] + 1 >= REST_TICKS) out.push([a, f - 1]);
      a = -1;
    }
  }
  return out;
}

export function recPhases(col: Collision, track: RecTrack, f0: number, f1: number, cargoRec: number, zone = ZONE_STEPS): RecPhase[] {
  const carrierRec = 1 - cargoRec;
  const out: RecPhase[] = [];
  const phaseAt = (f: number, rest: boolean, until: number): RecPhase => {

    let stands = standsAt(col, track, carrierRec, f);
    if (rest && !stands) {
      for (let g = f; g <= Math.min(until, f1) && track.tick[g] - track.tick[f] <= SETTLE_TICKS; g++) {
        if (standsAt(col, track, carrierRec, g)) {
          f = g;
          stands = true;
          break;
        }
      }
    }
    const cx = track.x[cargoRec][f];
    const cy = track.y[cargoRec][f];
    const kx = track.x[carrierRec][f];
    const ky = track.y[carrierRec][f];
    const tx = Math.floor(cx / TILE);
    const ty = Math.floor(cy / TILE);
    const ktx = Math.floor(kx / TILE);
    const kty = Math.floor(ky / TILE);

    const half = PHYSICAL_SIZE / 2;
    const row = Math.floor((cy + half + 5) / TILE) - 1;
    const stop = (col.getMoveRestrictions({ x: cx, y: cy }) & CANTMOVE_DOWN) !== 0;
    void ty;

    const rests = (x: number): boolean => !col.isSolid(x * TILE + 16, row * TILE + 16) && (col.isSolid(x * TILE + 16, (row + 1) * TILE + 16) || (col.getMoveRestrictions({ x: x * TILE + 16, y: row * TILE + 16 }) & CANTMOVE_DOWN) !== 0);
    let x0 = tx;
    let x1 = tx;
    if (!stop) {
      while (x0 > tx - LEDGE_SPAN && rests(x0 - 1)) x0--;
      while (x1 < tx + LEDGE_SPAN && rests(x1 + 1)) x1++;
    }
    const alone = Math.hypot(kx - cx, ky - cy) > ROPE_REACH;
    return { f, tick: track.tick[f], ledge: { row, x0, x1, ...(stop ? { stop: true as const } : {}) }, cross: zoneOf(col, ktx, kty, alone ? Math.max(zone, ALONE_ZONE_STEPS) : zone, stands), alone, rest, stand: stands, cargo: [cx, cy], carrier: [kx, ky] };
  };

  const push = (p: RecPhase): void => {
    if (track.frozen[carrierRec][p.f] === 0) out.push(p);
  };
  for (const [a, b] of recRests(track, f0, f1, cargoRec, col)) {
    let settled = a;
    if (a > f0) {
      const p = phaseAt(a, true, b);
      settled = p.f;
      push(p);
    }
    if (b < f1) {

      const trip = Math.hypot(track.x[carrierRec][b] - track.x[carrierRec][settled], track.y[carrierRec][b] - track.y[carrierRec][settled]);
      if (trip >= REST_TRIP_TILES * TILE) push(phaseAt(b, false, b));
    }
  }
  return out;
}

export function farIndices(track: RecTrack, idx: Int32Array, W: number, H: number): Int32Array {
  const n = track.tick.length;
  const far = new Int32Array(n);
  for (let f = 0; f < n; f++) far[f] = Math.max(courseIndexAt(idx, W, H, track.x[0][f], track.y[0][f]), courseIndexAt(idx, W, H, track.x[1][f], track.y[1][f]));
  return far;
}

export function teeIndices(track: RecTrack, idx: Int32Array, W: number, H: number, k: number): Int32Array {
  const n = track.tick.length;
  const out = new Int32Array(n);
  for (let f = 0; f < n; f++) out[f] = courseIndexAt(idx, W, H, track.x[k][f], track.y[k][f]);
  return out;
}

export const ALIGN_BACK = 120;
export const PHASE_EXTRA = 20;
export function recWindowAt(track: RecTrack, xs: readonly number[], ys: readonly number[], cargo: number, fromTick: number, toTick: number): RecWindow {
  const n = track.tick.length;
  const a = Math.max(0, frameOf(track, fromTick) - ALIGN_BACK);
  const b = frameOf(track, toTick);
  const roles = recRoles(track, a, b, xs, ys, cargo);
  let best = a;
  let bestD = Infinity;
  for (let f = a; f <= b; f++) {
    const d = Math.hypot(xs[0] - track.x[roles[0]][f], ys[0] - track.y[roles[0]][f]) + Math.hypot(xs[1] - track.x[roles[1]][f], ys[1] - track.y[roles[1]][f]);
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return { f0: best, f1: Math.min(n - 1, Math.max(best + 1, b + PHASE_EXTRA)), roles, dist: bestD / TILE };
}

export type RecPlanSection = { ledge: LedgeRef[]; cross: TileBox[]; alone?: true; rec: { from: number; to: number; stand?: true } };

export const REST_LOOK = 3000;
export function recPlanOf(col: Collision, track: RecTrack, far: Int32Array, after: number, upto: number, start?: { xs: readonly number[]; ys: readonly number[]; cargo: number }, cargoIdxOf: (tee: number) => Int32Array = () => far, toRest = false): { sections: RecPlanSection[]; f0: number; f1: number } | { why: string } {
  const n = track.tick.length;
  let f0 = -1;
  if (start !== undefined) {
    let bestD = Infinity;
    for (let f = 0; f < n; f++) {
      if (far[f] < after - WINDOW_BACK || far[f] > upto) continue;
      const roles = recRoles(track, f, Math.min(n - 1, f + 400), start.xs, start.ys, start.cargo);
      const d = Math.hypot(start.xs[0] - track.x[roles[0]][f], start.ys[0] - track.y[roles[0]][f]) + Math.hypot(start.xs[1] - track.x[roles[1]][f], start.ys[1] - track.y[roles[1]][f]);
      if (d < bestD) {
        bestD = d;
        f0 = f;
      }
    }
  } else {
    for (let f = 0; f < n; f++) {
      if (far[f] >= after) {
        f0 = f;
        break;
      }
    }
  }
  if (f0 < 0) return { why: `the record never reaches ${after}` };

  const cargoRec = recCargoTee(track, f0, n - 1);
  if (cargoRec < 0) return { why: "no tee of the record is frozen on most of the rest of the record: no carry" };
  const cargoIdx = cargoIdxOf(cargoRec);
  let f1 = n - 1;
  for (let f = f0 + 1; f < n; f++) {
    if (cargoIdx[f] >= upto) {
      f1 = f;
      break;
    }
  }
  let phases = recPhases(col, track, f0, f1, cargoRec);
  if (toRest) {

    const next = recRests(track, f1, Math.min(n - 1, f1 + REST_LOOK), cargoRec, col).find(([a]) => a > f0);
    if (next === undefined) return { why: `the record's cargo does not rest within ${REST_LOOK} frames past ${upto}` };
    const more = recPhases(col, track, f0, next[1], cargoRec);
    const last = more.findIndex((p) => p.rest && p.f >= next[0]);
    if (last < 0) return { why: "the record's next rest makes no phase (its carrier is frozen there)" };
    phases = more.slice(0, last + 1);
    f1 = phases[phases.length - 1].f;
  }
  if (phases.length === 0) return { why: "the record's cargo does not rest in the stretch" };
  if (phases.length > upto - after) return { why: `${phases.length} phases, ${upto - after} labels` };
  const sections = phases.map((p, i) => ({ ledge: [p.ledge], cross: p.cross, ...(p.alone ? { alone: true as const } : {}), rec: { from: i === 0 ? track.tick[f0] : phases[i - 1].tick, to: p.tick, ...(p.stand ? { stand: true as const } : {}) } }));
  return { sections, f0, f1 };
}

export type AnchorSection = { label: string; from: number; to: number; tiles: number; tele?: true; ledge?: unknown };
export function anchorCut<T extends AnchorSection>(secs: readonly T[], after: number, upto: number): T[] {
  const out = secs.slice();
  const at = (label: number, from: number): void => {
    const q = out.findIndex((x) => x.from < label && label < x.to && x.from >= from && x.tele !== true && x.ledge === undefined);
    if (q < 0) return;
    const x = out[q];
    const a = Math.max(1, Math.round((x.tiles * (label - x.from)) / (x.to - x.from)));
    out.splice(q, 1, { ...x, label: `${x.label}a`, to: label, tiles: a }, { ...x, label: `${x.label}b`, from: label, tiles: Math.max(1, x.tiles - a) });
  };
  at(after, -Infinity);
  at(upto, after);
  return out;
}
