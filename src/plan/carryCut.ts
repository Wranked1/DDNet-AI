import type { Collision } from "../core/collision.ts";
import { PHYSICAL_SIZE, TUNING } from "../core/tuning.ts";
import { cargoLedgesOf, stopFloorAt } from "./cargoPlan.ts";
import type { CargoLedge, TileBox } from "./cargoPlan.ts";
import type { Course, Section } from "./goresCourse.ts";
import type { PathGoal } from "./pathfind.ts";
import { ROPE_REACH_PX } from "./duoSearch.ts";

const TILE = 32;

const PHYSICAL_HALF = PHYSICAL_SIZE / 2;

export const ANCHOR_RAYS = 13;
const ANCHOR_STEP = 8;

export const BARE_ROWS = 8;

export const HOP_STEPS = 90;
export const THROW_ROWS = 6;

export const LAUNCH_AIR = 12;
export const LAUNCH_RUN = 4;
export const LAUNCH_PULL = 11;

export const LAUNCH_STEPS = 120;

export const HOP_COST = 10;

export const HOP_SQUARE = 10;
export const NARROW_TILES = 3;
export const NARROW_COST = 24;
export const BACK_WEIGHT = 1;
export const BACK_MAX = 60;

export const CHAIN_MARGIN = 40;

export type LedgeRef = { row: number; x0: number; x1: number; stop?: true };

export const START_DX = 8;
export const START_UP = 20;
export const START_DOWN = 2;

export class AnchorMap {
  readonly col: Collision;
  private readonly memo: Uint8Array;
  private readonly dirs: [number, number][] = [];
  private readonly through: boolean;
  constructor(col: Collision, through = false) {
    this.col = col;
    this.through = through;
    this.memo = new Uint8Array(col.width * col.height);
    for (let k = 0; k < ANCHOR_RAYS; k++) {
      const a = -Math.PI / 2 + (Math.PI * k) / (ANCHOR_RAYS - 1);
      this.dirs.push([Math.sin(a), -Math.cos(a)]);
    }
  }
  anchored(tx: number, ty: number): boolean {
    const { col } = this;
    if (tx < 0 || ty < 0 || tx >= col.width || ty >= col.height) return false;
    const i = ty * col.width + tx;
    if (this.memo[i] === 0) this.memo[i] = this.trace(tx, ty) ? 1 : 2;
    return this.memo[i] === 1;
  }
  private trace(tx: number, ty: number): boolean {
    const { col } = this;
    const x0 = tx * TILE + TILE / 2;
    const y0 = ty * TILE + TILE / 2;
    const reach = TUNING.hookLength;
    if (this.through) {
      for (const [dx, dy] of this.dirs) {
        const hit = col.intersectLineHook({ x: x0, y: y0 }, { x: x0 + dx * reach, y: y0 + dy * reach });
        if (hit.collision !== 0 && !col.isNoHook(hit.outPos.x, hit.outPos.y)) return true;
      }
      return false;
    }
    for (const [dx, dy] of this.dirs) {
      for (let d = ANCHOR_STEP; d <= reach; d += ANCHOR_STEP) {
        const x = x0 + dx * d;
        const y = y0 + dy * d;
        if (col.isSolid(x, y)) {
          if (!col.isNoHook(x, y)) return true;
          break;
        }
      }
    }
    return false;
  }
}

export function bareRise(course: Course, anchors: AnchorMap, from: number, to: number): number {
  const W = course.width;
  let run = 0;
  let best = 0;
  for (let p = from + 1; p <= to; p++) {
    const t = course.path[p];
    const x = t % W;
    const y = Math.floor(t / W);
    if (anchors.anchored(x, y)) {
      run = 0;
      continue;
    }
    if (y < Math.floor(course.path[p - 1] / W)) run++;
    best = Math.max(best, run);
  }
  return best;
}

export function ledgeProgress(course: Course, l: CargoLedge): number {
  let best = Infinity;
  for (let x = l.x0; x <= l.x1; x++) best = Math.min(best, course.toFinish[l.row * course.width + x]);
  return best;
}

export function ledgeHops(col: Collision, anchors: AnchorMap, from: CargoLedge, byTile: Map<number, number>, box: TileBox, maxSteps = HOP_STEPS, launch = false, rise = THROW_ROWS): Map<number, number> {
  const W = col.width;
  const open = (x: number, y: number): boolean => x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1 && !col.isSolid(x * TILE + TILE / 2, y * TILE + TILE / 2) && !col.isDeath(x * TILE + TILE / 2, y * TILE + TILE / 2);
  const grounded = (x: number, y: number): boolean => col.isSolid(x * TILE + TILE / 2, (y + 1) * TILE + TILE / 2);

  const base = new Map<number, number>();

  const front = new Map<number, [number, number, number][]>();
  const better = (k: number, b: number, d: number, s: number): boolean => {
    const f = front.get(k);
    if (f !== undefined) for (const [b2, d2, s2] of f) if (b2 <= b && d2 <= d && s2 <= s) return false;
    const kept = f === undefined ? [] : f.filter(([b2, d2, s2]) => !(b <= b2 && d <= d2 && s <= s2));
    kept.push([b, d, s]);
    front.set(k, kept);
    return true;
  };
  const out = new Map<number, number>();
  let frontier: [number, number, number, number, number, number][] = [];
  for (let x = from.x0; x <= from.x1; x++) {
    frontier.push([x, from.row, from.row, 0, 0, 0]);
    base.set(from.row * W + x, from.row);
    better(from.row * W + x, from.row, 0, 0);
  }
  for (let step = 0; step <= maxSteps && frontier.length > 0; step++) {
    const next: [number, number, number, number, number, number][] = [];
    for (const [x, y, b, sg, air, late] of frontier) {
      const id = byTile.get(y * W + x);
      if (id !== undefined && id !== from.id && !out.has(id)) out.set(id, step);
      if (step === maxSteps) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (!open(nx, ny)) continue;
          if (dx !== 0 && dy !== 0 && (!open(x + dx, y) || !open(x, y + dy))) continue;
          const g = grounded(nx, ny);
          const held = anchors.anchored(nx, ny) || g;
          if (dy < 0 && !held && b - ny > (launch ? THROW_ROWS : rise)) continue;
          const nb = held ? ny : b;
          const k = ny * W + nx;
          if (!launch) {
            const seen = base.get(k);
            if (seen !== undefined && seen >= nb) continue;
            base.set(k, nb);
            next.push([nx, ny, nb, 0, 0, 0]);
            continue;
          }

          const nsg = g ? 0 : Math.min(LAUNCH_RUN + 1, sg + 1);
          const nair = held ? 0 : air + 1;
          const nlate = held ? 0 : air === 0 ? (sg > LAUNCH_RUN ? 1 : 0) : late;

          if (nlate === 1 && nair > LAUNCH_AIR + LAUNCH_PULL) continue;
          if (held && !g && late === 1 && air > LAUNCH_AIR) continue;
          if (!better(k, nb, nlate === 1 ? nair : 0, nsg)) continue;
          next.push([nx, ny, nb, nsg, nair, nlate]);
        }
      }
    }
    frontier = next;
  }
  return out;
}

export type ChainStep = { ledge: CargoLedge; progress: number; steps: number; cost: number };

export function ledgeChain(col: Collision, course: Course, anchors: AnchorMap, ledges: readonly CargoLedge[], starts: readonly number[], target: number, box: TileBox, maxSteps = HOP_STEPS, launch = false, far?: FarHold, goals?: ReadonlySet<number>, square = HOP_SQUARE, rise = THROW_ROWS, unfielded = false): ChainStep[] | null {
  const W = col.width;
  const inBox = (l: CargoLedge): boolean => l.row >= box.y0 && l.row <= box.y1 && l.x1 >= box.x0 && l.x0 <= box.x1;
  const byTile = new Map<number, number>();
  const prog = new Map<number, number>();
  for (const l of ledges) {
    if (!inBox(l) || l.undeep) continue;
    const p = ledgeProgress(course, l);
    if (!Number.isFinite(p) && !unfielded) continue;
    prog.set(l.id, p);
    for (let x = l.x0; x <= l.x1; x++) byTile.set(l.row * W + x, l.id);
  }
  const dist = new Map<number, number>();
  for (const st of starts) {
    const s0 = ledges[st];
    dist.set(s0.id, 0);
    if (!prog.has(s0.id)) {
      prog.set(s0.id, ledgeProgress(course, s0));
      for (let x = s0.x0; x <= s0.x1; x++) byTile.set(s0.row * W + x, s0.id);
    }
  }
  const prev = new Map<number, { from: number; steps: number }>();
  const done = new Set<number>();

  for (;;) {
    let u = -1;
    let du = Infinity;
    for (const [id, d] of dist) if (!done.has(id) && d < du) [u, du] = [id, d];
    if (u < 0) return null;
    done.add(u);
    const pu = prog.get(u) ?? Infinity;
    if (prev.has(u) && (goals === undefined ? pu <= target : goals.has(u))) {
      const out: ChainStep[] = [];
      for (let v = u; ; ) {
        const pv = prev.get(v);
        out.unshift({ ledge: ledges[v], progress: prog.get(v) ?? Infinity, steps: pv?.steps ?? 0, cost: dist.get(v) ?? 0 });
        if (pv === undefined) break;
        v = pv.from;
      }
      return out;
    }
    for (const [v, steps] of far !== undefined ? parkHops(col, anchors, ledges[u], byTile, box, maxSteps, far) : ledgeHops(col, anchors, ledges[u], byTile, box, maxSteps, launch, rise)) {
      if (done.has(v)) continue;
      const pv = prog.get(v) ?? Infinity;
      const back = unfielded && (!Number.isFinite(pv) || !Number.isFinite(pu)) ? 0 : pv - pu;
      if (back > BACK_MAX && goals === undefined) continue;
      const lv = ledges[v];
      const w = lv.x1 - lv.x0 + 1;
      const cost = du + steps + (steps * steps) / square + HOP_COST + (w < NARROW_TILES ? NARROW_COST / w : 0) + BACK_WEIGHT * Math.max(0, back);
      if (cost < (dist.get(v) ?? Infinity)) {
        dist.set(v, cost);
        prev.set(v, { from: u, steps });
      }
    }
  }
}

export function dropRow(col: Collision, tx: number, ty: number): number {
  const px = tx * TILE + TILE / 2;
  for (let y = ty; y < col.height - 1; y++) {
    if (col.isDeath(px, y * TILE + TILE / 2)) return -1;
    if (col.isSolid(px, (y + 1) * TILE + TILE / 2)) return y;
  }
  return -1;
}

export type CarryCutNote = { from: number; to: number; chain: ChainStep[] | null; why?: string; way?: true; wayCapped?: true; chained?: number };

export function bareRuns(course: Course, anchors: AnchorMap, after: number): { a: number; b: number }[] {
  const W = course.width;
  const out: { a: number; b: number }[] = [];
  let run = 0;
  let first = -1;
  for (let p = Math.max(1, after + 1); p < course.path.length; p++) {
    const t = course.path[p];
    if (anchors.anchored(t % W, Math.floor(t / W))) {
      if (run >= BARE_ROWS) {
        let a = first - 1;
        while (a > after && course.free[a] !== 1) a--;
        if (a > after && (out.length === 0 || a >= out[out.length - 1].b)) out.push({ a, b: p });
      }
      run = 0;
      first = -1;
      continue;
    }
    if (first < 0) first = p;
    if (Math.floor(t / W) < Math.floor(course.path[p - 1] / W)) run++;
  }
  return out;
}

export function perchLedge(col: Collision, l: { row: number; x0: number; x1: number; stop?: true }): boolean {
  return l.x0 === l.x1 && l.stop !== true && !col.isSolid((l.x0 - 1) * TILE + TILE / 2, l.row * TILE + TILE / 2) && !col.isSolid((l.x0 + 1) * TILE + TILE / 2, l.row * TILE + TILE / 2);
}

export function carryCut(col: Collision, course: Course, secs: readonly Section[], after: number, cutEvery: number, notes: CarryCutNote[] = [], launch = false, noPerch = false, carrierWay = false, chained = false): Section[] {
  if (after < 0) return secs.slice();
  const anchors = new AnchorMap(col);
  const W = course.width;
  const last = course.path.length - 1;
  let out: Section[] = secs.slice();
  for (const run of bareRuns(course, anchors, after)) {
    const b = run.b;
    let a = run.a;

    let k = out.findIndex((x) => x.from <= a && a < x.to);

    let on: readonly LedgeRef[] | null = null;
    if (chained && k >= 0 && k + 1 < out.length && out[k].ledge !== undefined && out[k + 1].ledge === undefined && out[k + 1].from === out[k].to && out[k].to < b) {
      on = out[k].ledge!;
      a = out[k].to;
      k++;
    }
    if (k < 0 || out[k].ledge !== undefined || out.some((x) => x.tele === true && x.to > a && x.from < b)) {
      notes.push({ from: run.a, to: b, chain: null, why: k < 0 ? "its gate is in no section" : "a teleporter's step or a ledge section in its range" });
      continue;
    }
    const xs: number[] = [];
    const ys: number[] = [];
    for (let p = a; p <= b; p++) {
      xs.push(course.path[p] % W);
      ys.push(Math.floor(course.path[p] / W));
    }

    const ga = course.path[a];
    const landX = ga % W;
    const landY = on !== null ? -1 : dropRow(col, landX, Math.floor(ga / W));
    if (landY >= 0) ys.push(landY);
    for (const l of on ?? []) {
      xs.push(l.x0, l.x1);
      ys.push(l.row);
    }
    const box: TileBox = { x0: Math.min(...xs) - CHAIN_MARGIN, y0: Math.min(...ys) - CHAIN_MARGIN, x1: Math.max(...xs) + CHAIN_MARGIN, y1: Math.max(...ys) + CHAIN_MARGIN };
    const found = cargoLedgesOf(col, box);

    const inArea = (l: CargoLedge): boolean =>
      on !== null ? !l.undeep && on.some((s) => s.row === l.row && s.x0 <= l.x1 && l.x0 <= s.x1) : landY >= 0 && l.x1 >= landX - START_DX && l.x0 <= landX + START_DX && l.row >= landY - START_UP && l.row <= landY + START_DOWN && !l.undeep;

    const ledges = noPerch ? found.filter((l) => inArea(l) || !perchLedge(col, l)).map((l, i) => ({ ...l, id: i })) : found;
    const area = ledges.filter(inArea);
    let chain: (ChainStep & { walk?: number })[] | null = area.length === 0 ? null : ledgeChain(col, course, anchors, ledges, area.map((l) => l.id), course.toFinish[course.path[b]], box, launch ? LAUNCH_STEPS : HOP_STEPS, launch);

    let way = false;
    const cw = { capped: false };
    if (carrierWay && chain !== null && chain.length >= 2 && landY >= 0 && chain.some((c, q) => q > 0 && hopNeedsDeep(col, anchors, chain![q - 1].ledge, c.ledge, box, launch ? LAUNCH_STEPS : HOP_STEPS, launch))) {

      const two = carrierChain(col, course, anchors, ledges, area.map((l) => l.id), Math.min(course.toFinish[course.path[b]], chain[chain.length - 1].progress), box, landY * W + landX, HOP_STEPS, undefined, cw);
      if (two !== null && two.length >= 2) {
        chain = two;
        way = true;
      }
    }
    if (chain === null || chain.length < 2) {
      notes.push({ from: run.a, to: b, chain: null, why: area.length === 0 ? (on !== null ? "no ledge of the chained run's start" : "no ledge under its gate") : "no chain of ledges to its end", ...(on !== null ? { chained: a } : {}) });
      continue;
    }

    const n = chain.length;
    const labels: number[] = [];
    let at = a;
    if (on !== null) labels.push(a);
    for (let q = on !== null ? 1 : 0; q < n; q++) {
      let p = at + 1;
      while (p < last && course.toFinish[course.path[p]] > chain[q].progress) p++;
      let lab = Math.max(at + 1, p);
      if (q === n - 1) lab = Math.max(lab, b);
      lab = Math.min(lab, last - (n - 1 - q));
      if (lab <= at) break;
      labels.push(lab);
      at = lab;
    }
    const end = labels[n - 1];

    let m = k;
    while (m < out.length && out[m].to <= end) m++;
    const into = m < out.length && out[m].from < end;
    if (labels.length < n || (into && out[m].tele === true)) {
      notes.push({ from: run.a, to: b, chain: null, why: labels.length < n ? "no room on the path for its labels" : "its last ledge is past a teleporter's step", ...(on !== null ? { chained: a } : {}) });
      continue;
    }
    notes.push({ from: run.a, to: b, chain, ...(way ? { way: true as const } : {}), ...(cw.capped ? { wayCapped: true as const } : {}), ...(on !== null ? { chained: a } : {}) });
    const sk = out[k];
    const made: Section[] = [];
    if (a > sk.from) made.push({ ...sk, to: a, tiles: course.along[a] - course.along[sk.from] });
    let from = a;
    for (let q = on !== null ? 1 : 0; q < n; q++) {
      const l = chain[q].ledge;
      const spans = (q === 0 ? [l, ...area.filter((x) => x.id !== l.id)] : [l]).map((x) => ({ row: x.row, x0: x.x0, x1: x.x1 }));

      const tiles = q === 0 ? Math.max(1, landY - Math.floor(ga / W)) : Math.max(chain[q].steps, chain[q].walk ?? 0);
      made.push({ idx: 0, label: `${sk.label}L${q}`, from, to: labels[q], tiles: Math.max(1, Math.min(2 * cutEvery, tiles)), ledge: spans });
      from = labels[q];
    }
    if (into) {
      made.push({ ...out[m], from: end, tiles: course.along[out[m].to] - course.along[end] });
      m++;
    }
    out = [...out.slice(0, k), ...made, ...out.slice(m)];
  }
  return out.map((x, q) => ({ ...x, idx: q }));
}

export function ledgeGoal(spans: readonly LedgeRef[]): PathGoal {
  const spots: { tx: number; ty: number }[] = [];
  for (const l of spans) for (let x = l.x0; x <= l.x1; x++) spots.push({ tx: x, ty: l.row });
  return { zone: spans.map((l) => ({ x0: l.x0, y0: l.row, x1: l.x1, y1: l.row })), spots, stop: false, cargoRest: spans.map((l) => ({ row: l.row, x0: l.x0, x1: l.x1, ...(l.stop === true ? { stop: true as const } : {}) })) };
}

export const HANG_TILES = 3;
export const ANCHOR_ROWS = 8;
export const FAR_REACH = 11;
export const PARK_START_UP = 3;
export const CROSS_TILES = 8;

export const PARK_TRIES = 4;

export const PARK_SQUARE = 5;
export const PARK_MARGIN = 24;

export function cappedHangs(col: Collision, course: Course, anchors: AnchorMap, after: number): { s: number; e: number }[] {
  const W = course.width;
  const c = (x: number, y: number): [number, number] => [x * TILE + TILE / 2, y * TILE + TILE / 2];
  const hang = (p: number): boolean => {
    const t = course.path[p];
    const x = t % W;
    const y = Math.floor(t / W);
    const [px, py] = c(x, y);
    if (col.isSolid(px, py) || col.isAnyFreeze(px, py) || col.isDeath(px, py)) return false;
    if (!col.isSolid(px, py - TILE) || col.isSolid(px, py + TILE)) return false;
    return !anchors.anchored(x, y);
  };
  const out: { s: number; e: number }[] = [];
  let s = -1;
  for (let p = Math.max(1, after + 1); p <= course.path.length; p++) {
    const ok = p < course.path.length && course.teles.indexOf(p) < 0 && hang(p);
    if (ok && s < 0) s = p;
    if (!ok && s >= 0) {
      if (p - s >= HANG_TILES) out.push({ s, e: p - 1 });
      s = -1;
    }
  }
  return out;
}

export const FAR_DETOUR = 2;

export const JUMP_ROWS = 9;
export const FAR_RISE = JUMP_ROWS + THROW_ROWS;
export class FarHold {
  private readonly col: Collision;
  private readonly memo: Uint8Array;
  private readonly sup: [number, number][];
  private readonly walks = new Map<number, Map<number, number>>();
  constructor(col: Collision, supports: Iterable<number>) {
    this.col = col;
    this.memo = new Uint8Array(col.width * col.height);
    this.sup = [];
    for (const t of supports) this.sup.push([t % col.width, Math.floor(t / col.width)]);
  }

  private walkOf(sx: number, sy: number): Map<number, number> {
    const { col } = this;
    const W = col.width;
    const k0 = sy * W + sx;
    const had = this.walks.get(k0);
    if (had !== undefined) return had;
    const open = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < W && y < col.height && !col.isSolid(x * TILE + TILE / 2, y * TILE + TILE / 2) && !col.isDeath(x * TILE + TILE / 2, y * TILE + TILE / 2);
    const out = new Map<number, number>([[k0, 0]]);
    let front = [k0];
    const most = Math.ceil(FAR_DETOUR * FAR_REACH + 2);
    for (let step = 1; step <= most && front.length > 0; step++) {
      const next: number[] = [];
      for (const k of front) {
        const x = k % W;
        const y = Math.floor(k / W);
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if ((dx === 0 && dy === 0) || !open(x + dx, y + dy)) continue;
            if (dx !== 0 && dy !== 0 && (!open(x + dx, y) || !open(x, y + dy))) continue;
            const n = (y + dy) * W + x + dx;
            if (out.has(n)) continue;
            out.set(n, step);
            next.push(n);
          }
        }
      }
      front = next;
    }
    this.walks.set(k0, out);
    return out;
  }

  side(tx: number, ty: number): number {
    const { col } = this;
    if (tx < 0 || ty < 0 || tx >= col.width || ty >= col.height) return 0;
    const i = ty * col.width + tx;
    if (this.memo[i] === 0) this.memo[i] = 1 + this.trace(tx, ty);
    return [0, 0, -1, 1, 2][this.memo[i]];
  }

  private trace(tx: number, ty: number): number {
    let left = false;
    let right = false;
    const a = { x: tx * TILE + TILE / 2, y: ty * TILE + TILE / 2 };
    for (const [sx, sy] of this.sup) {
      if (sy - ty > FAR_RISE || Math.hypot(sx - tx, sy - ty) > FAR_REACH) continue;
      const b = { x: sx * TILE + TILE / 2, y: sy * TILE + TILE / 2 };

      if (this.col.intersectLineHook(b, a).collision !== 0 || this.col.intersectLine(b, a).collision === 0) continue;
      const walk = this.walkOf(sx, sy).get(ty * this.col.width + tx);
      if (walk === undefined || walk > FAR_DETOUR * Math.hypot(sx - tx, sy - ty) + 2) {
        if (sx <= tx) left = true;
        if (sx >= tx) right = true;
        if (left && right) return 3;
      }
    }
    return left ? 1 : right ? 2 : 0;
  }
}

export function parkHops(col: Collision, anchors: AnchorMap, from: CargoLedge, byTile: Map<number, number>, box: TileBox, maxSteps: number, far: FarHold): Map<number, number> {
  const W = col.width;
  const open = (x: number, y: number): boolean => x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1 && !col.isSolid(x * TILE + TILE / 2, y * TILE + TILE / 2) && !col.isDeath(x * TILE + TILE / 2, y * TILE + TILE / 2);
  const grounded = (x: number, y: number): boolean => col.isSolid(x * TILE + TILE / 2, (y + 1) * TILE + TILE / 2) || stopFloorAt(col, x * TILE + TILE / 2, (y + 1) * TILE - PHYSICAL_HALF);

  const seen = new Map<number, [number, number][]>();
  const better = (k: number, b: number, sd: number): boolean => {
    const f = seen.get(k);
    if (f !== undefined) for (const [b2, s2] of f) if (b2 <= b && (s2 === 0 || s2 === sd)) return false;
    const kept = f === undefined ? [] : f.filter(([b2, s2]) => !(b <= b2 && (sd === 0 || sd === s2)));
    kept.push([b, sd]);
    seen.set(k, kept);
    return true;
  };
  const out = new Map<number, number>();
  let frontier: [number, number, number, number][] = [];
  for (let x = from.x0; x <= from.x1; x++) {
    frontier.push([x, from.row, from.row, 0]);
    better(from.row * W + x, from.row, 0);
  }
  for (let step = 0; step <= maxSteps && frontier.length > 0; step++) {
    const next: [number, number, number, number][] = [];
    for (const [x, y, b, sd] of frontier) {
      const id = byTile.get(y * W + x);
      if (id !== undefined && id !== from.id && !out.has(id)) out.set(id, step);
      if (step === maxSteps) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (!open(nx, ny)) continue;
          if (dx !== 0 && dy !== 0 && (!open(x + dx, y) || !open(x, y + dy))) continue;

          if (sd !== 0 && sd !== 2 && dx === -sd) continue;
          const held = anchors.anchored(nx, ny) || grounded(nx, ny);

          let nb = dy > 0 ? Math.max(b, ny) : b;
          let ns = sd;
          if (held) {
            nb = ny;
            ns = 0;
          } else if (dy < 0 && b - ny > THROW_ROWS) {
            const f = far.side(nx, ny);
            if (f === 0) continue;
            nb = ny;
            ns = f;
          }
          if (!better(ny * W + nx, nb, ns)) continue;
          next.push([nx, ny, nb, ns]);
        }
      }
    }
    frontier = next;
  }
  return out;
}

export function carrierReach(col: Collision, anchors: AnchorMap, t0: number, box: TileBox, fall = false): Set<number> {
  const W = col.width;
  const ok = (x: number, y: number): boolean => {
    if (x < box.x0 || x > box.x1 || y < box.y0 || y > box.y1) return false;
    const px = x * TILE + TILE / 2;
    const py = y * TILE + TILE / 2;
    return !col.isSolid(px, py) && !col.isDeath(px, py) && !col.isAnyFreeze(px, py);
  };
  const base = new Map<number, number>();
  const x0 = t0 % W;
  const y0 = Math.floor(t0 / W);
  if (!ok(x0, y0)) return new Set();
  base.set(t0, y0);
  let front: [number, number, number][] = [[x0, y0, y0]];
  while (front.length > 0) {
    const next: [number, number, number][] = [];
    for (const [x, y, b] of front) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if ((dx === 0 && dy === 0) || !ok(nx, ny)) continue;
          if (dx !== 0 && dy !== 0 && (!ok(x + dx, y) || !ok(x, y + dy))) continue;
          const held = col.isSolid(nx * TILE + TILE / 2, (ny + 1) * TILE + TILE / 2) || anchors.anchored(nx, ny);
          if (dy < 0 && !held && b - ny > JUMP_ROWS) continue;
          const nb = held ? ny : fall && dy > 0 ? Math.max(b, ny) : b;
          const k = ny * W + nx;
          const seen = base.get(k);

          if (seen !== undefined && seen <= nb) continue;
          base.set(k, nb);
          next.push([nx, ny, nb]);
        }
      }
    }
    front = next;
  }
  return new Set(base.keys());
}

export const CARRIER_STEPS = 90;
export const CARRIER_WEIGHT = 0.5;

export const CARRIER_BACK = 150;

const CARRIER_ROPE = ROPE_REACH_PX;

const standAt = (x: number, row: number): { x: number; y: number } => ({ x: x * TILE + TILE / 2, y: (row + 1) * TILE - PHYSICAL_HALF });

const ROPE_SIDE = 26;
const ropeTakes = (col: Collision, a: { x: number; y: number }, r: { x: number; y: number }): boolean =>
  col.intersectLineHook(a, r).collision === 0 || col.intersectLineHook(a, { x: r.x - ROPE_SIDE, y: r.y }).collision === 0 || col.intersectLineHook(a, { x: r.x + ROPE_SIDE, y: r.y }).collision === 0;

export function carrierStands(col: Collision, l: LedgeRef, box: TileBox): Set<number> {
  const W = col.width;
  const out = new Set<number>();
  const R = Math.ceil(CARRIER_ROPE / TILE) + 1;
  const rests: { x: number; y: number }[] = [];
  for (let x = l.x0; x <= l.x1; x++) rests.push(standAt(x, l.row));
  for (let y = Math.max(box.y0, l.row - R); y <= Math.min(box.y1, l.row + R); y++) {
    for (let x = Math.max(box.x0, l.x0 - R); x <= Math.min(box.x1, l.x1 + R); x++) {
      const px = x * TILE + TILE / 2;
      const py = y * TILE + TILE / 2;
      if (col.isSolid(px, py) || col.isDeath(px, py) || col.isAnyFreeze(px, py) || !col.isSolid(px, py + TILE)) continue;
      const s = standAt(x, y);
      if (rests.some((r) => Math.hypot(r.x - s.x, r.y - s.y) <= CARRIER_ROPE && ropeTakes(col, s, r))) out.add(y * W + x);
    }
  }
  return out;
}

export const HOLD_MOVE = 6;
export function cargoHolds(col: Collision, l: LedgeRef, box: TileBox): Set<number> {
  const W = col.width;
  const out = new Set<number>();
  const R = Math.ceil(CARRIER_ROPE / TILE) + 1;
  const wallL = col.isSolid((l.x0 - 1) * TILE + TILE / 2, l.row * TILE + TILE / 2);
  const wallR = col.isSolid((l.x1 + 1) * TILE + TILE / 2, l.row * TILE + TILE / 2);
  const y0 = Math.max(box.y0, l.row - R);
  const y1 = Math.min(box.y1, l.row + R);
  const x0 = Math.max(box.x0, l.x0 - R);
  const x1 = Math.min(box.x1, l.x1 + R);
  const bw = x1 - x0 + 1;
  for (let rx = l.x0; rx <= l.x1; rx++) {
    const r = standAt(rx, l.row);
    const within = (x: number, y: number): boolean => Math.hypot(r.x - (x * TILE + TILE / 2), r.y - (y * TILE + TILE / 2)) <= CARRIER_ROPE;

    const clear = new Uint8Array(bw * (y1 - y0 + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = { x: x * TILE + TILE / 2, y: y * TILE + TILE / 2 };
        if (!within(x, y) || col.isSolid(c.x, c.y) || !ropeTakes(col, c, r)) continue;
        clear[(y - y0) * bw + x - x0] = 1;
      }
    }
    for (let y = Math.max(y0, l.row + 1); y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const k = y * W + x;
        if (out.has(k) || !within(x, y)) continue;
        if (Math.abs(x - rx) > 1 && !(x < rx ? wallL : wallR)) continue;
        let near = false;
        for (let yy = Math.max(y0, y - HOLD_MOVE); yy <= Math.min(y1, y + HOLD_MOVE) && !near; yy++) {
          for (let xx = Math.max(x0, x - HOLD_MOVE); xx <= Math.min(x1, x + HOLD_MOVE); xx++) {
            if (clear[(yy - y0) * bw + xx - x0] === 1) {
              near = true;
              break;
            }
          }
        }
        if (near) out.add(k);
      }
    }
  }
  return out;
}

export const FREEZE_SLIDE = 6;
export function carrierWalk(col: Collision, anchors: AnchorMap, from: Iterable<number>, box: TileBox, holds: (k: number) => boolean, maxSteps = CARRIER_STEPS, thaw = false): Map<number, number> {
  const W = col.width;
  const inside = (x: number, y: number): boolean => x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;
  const free = (x: number, y: number): boolean => {
    if (!inside(x, y)) return false;
    const px = x * TILE + TILE / 2;
    const py = y * TILE + TILE / 2;
    return !col.isSolid(px, py) && !col.isDeath(px, py) && !col.isAnyFreeze(px, py);
  };
  const frost = (x: number, y: number): boolean => {
    if (!thaw || !inside(x, y)) return false;
    const px = x * TILE + TILE / 2;
    const py = y * TILE + TILE / 2;
    return !col.isSolid(px, py) && !col.isDeath(px, py) && col.isAnyFreeze(px, py) && !col.isDeepFreeze(px, py);
  };
  const ground = (x: number, y: number): boolean => col.isSolid(x * TILE + TILE / 2, (y + 1) * TILE + TILE / 2);
  const steps = new Map<number, number>();
  const base = new Map<number, number>();

  const iced = new Map<number, number>();
  let front: [number, number, number, number, number][] = [];
  for (const t of from) {
    const x = t % W;
    const y = Math.floor(t / W);
    if (!free(x, y) || base.has(t)) continue;
    base.set(t, y);
    steps.set(t, 0);
    front.push([x, y, y, -1, 0]);
  }

  for (let step = 1; step <= maxSteps && front.length > 0; step++) {
    const next: [number, number, number, number, number][] = [];
    const land = (nx: number, ny: number, left: number, way: number): void => {
      const k = ny * W + nx;
      if (free(nx, ny) && ground(nx, ny)) {

        const seen = base.get(k);
        if (seen !== undefined && seen <= ny) return;
        base.set(k, ny);
        if (!steps.has(k)) steps.set(k, step);
        next.push([nx, ny, ny, -1, 0]);
        return;
      }
      const had = iced.get(k);
      if (had !== undefined && had >= left) return;
      iced.set(k, left);
      if (!steps.has(k) && free(nx, ny)) steps.set(k, step);
      next.push([nx, ny, ny, left, way]);
    };
    for (const [x, y, b, left, way] of front) {
      if (left >= 0) {

        const dn = free(x, y + 1) || frost(x, y + 1);
        if (dn) land(x, y + 1, left, way);
        else if (way !== 0 && left > 0 && (free(x + way, y) || frost(x + way, y))) land(x + way, y, left - 1, way);
        continue;
      }
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (dx === 0 && dy === 0) continue;
          const into = free(nx, ny);
          if (!into && !frost(nx, ny)) continue;
          if (dx !== 0 && dy !== 0 && ((!free(x + dx, y) && !frost(x + dx, y)) || (!free(x, y + dy) && !frost(x, y + dy)))) continue;
          const k = ny * W + nx;
          if (!into) {

            if (dy < 0 && b - ny > JUMP_ROWS) continue;
            land(nx, ny, FREEZE_SLIDE, dx);
            continue;
          }
          const held = ground(nx, ny) || anchors.anchored(nx, ny) || holds(k);
          if (dy < 0 && !held && b - ny > JUMP_ROWS) continue;
          const nb = held ? ny : b;
          const seen = base.get(k);
          if (seen !== undefined && seen <= nb) continue;
          base.set(k, nb);
          if (!steps.has(k)) steps.set(k, step);
          next.push([nx, ny, nb, -1, 0]);
        }
      }
    }
    front = next;
  }
  return steps;
}

export function hopNeedsDeep(col: Collision, anchors: AnchorMap, a: CargoLedge, b: CargoLedge, box: TileBox, maxSteps: number, launch: boolean, rise = THROW_ROWS): boolean {
  const W = col.width;
  const byTile = new Map<number, number>();
  for (let x = b.x0; x <= b.x1; x++) byTile.set(b.row * W + x, b.id);
  for (let x = a.x0; x <= a.x1; x++) byTile.set(a.row * W + x, a.id);
  if (!ledgeHops(col, anchors, a, byTile, box, maxSteps, launch, rise).has(b.id)) return false;
  const shut = new Proxy(col, { get(t, k) { if (k === "isDeath") return (x: number, y: number): boolean => t.isDeath(x, y) || t.isDeepFreeze(x, y); const v = (t as unknown as Record<string | symbol, unknown>)[k]; return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v; } });
  return !ledgeHops(shut, anchors, a, byTile, box, maxSteps, launch, rise).has(b.id);
}

export const CARRIER_STATES = 5000;
export function carrierChain(col: Collision, course: Course, anchors: AnchorMap, ledges: readonly CargoLedge[], starts: readonly number[], target: number, box: TileBox, land: number, maxSteps = HOP_STEPS, trace?: (line: string) => void, out?: { capped: boolean }): (ChainStep & { walk: number })[] | null {
  const W = col.width;
  const inBox = (l: CargoLedge): boolean => l.row >= box.y0 && l.row <= box.y1 && l.x1 >= box.x0 && l.x0 <= box.x1;
  const byTile = new Map<number, number>();
  const prog = new Map<number, number>();
  for (const l of ledges) {
    if (!inBox(l) || l.undeep) continue;
    const p = ledgeProgress(course, l);
    if (!Number.isFinite(p)) continue;
    prog.set(l.id, p);
    for (let x = l.x0; x <= l.x1; x++) byTile.set(l.row * W + x, l.id);
  }
  for (const st of starts) {
    const s0 = ledges[st];
    if (!prog.has(s0.id)) {
      prog.set(s0.id, ledgeProgress(course, s0));
      for (let x = s0.x0; x <= s0.x1; x++) byTile.set(s0.row * W + x, s0.id);
    }
  }

  const thru = new AnchorMap(col, true);
  const standsMemo = new Map<number, Set<number>>();
  const holdsMemo = new Map<number, Set<number>>();
  const standsOf = (id: number): Set<number> => {
    let s = standsMemo.get(id);
    if (s === undefined) standsMemo.set(id, (s = carrierStands(col, ledges[id], box)));
    return s;
  };
  const holdsOf = (id: number): Set<number> => {
    let s = holdsMemo.get(id);
    if (s === undefined) holdsMemo.set(id, (s = cargoHolds(col, ledges[id], box)));
    return s;
  };
  type St = { ledge: number; stands: Set<number>; cost: number; prev: St | null; steps: number; walk: number; done: boolean };
  const kept = new Map<number, St[]>();
  const all: St[] = [];
  const push = (s: St): void => {
    const list = kept.get(s.ledge) ?? [];
    for (const o of list) if (o.cost <= s.cost && [...s.stands].every((t) => o.stands.has(t))) return;
    kept.set(s.ledge, [...list.filter((o) => !(s.cost <= o.cost && [...o.stands].every((t) => s.stands.has(t)))), s]);
    all.push(s);
  };
  for (const st of starts) {
    const id = ledges[st].id;
    const hu = holdsOf(id);
    const walk = carrierWalk(col, thru, [land], box, (k) => hu.has(k), CARRIER_STEPS, true);
    const sv = new Set([...standsOf(id)].filter((t) => walk.has(t)));
    if (sv.size > 0) push({ ledge: id, stands: sv, cost: 0, prev: null, steps: 0, walk: Math.min(...[...sv].map((t) => walk.get(t)!)), done: false });
  }
  const hopsMemo = new Map<number, Map<number, number>>();
  let pops = 0;
  for (;;) {
    let u: St | null = null;
    for (const s of all) if (!s.done && (kept.get(s.ledge) ?? []).includes(s) && (u === null || s.cost < u.cost)) u = s;
    if (u === null) return null;

    if (++pops > CARRIER_STATES) {
      if (out !== undefined) out.capped = true;
      trace?.(`the state cap: ${CARRIER_STATES} states taken, no chain`);
      return null;
    }
    u.done = true;
    const pu = prog.get(u.ledge) ?? Infinity;
    if (trace !== undefined) {
      const lu = ledges[u.ledge];
      trace(`r${lu.row} x${lu.x0}-${lu.x1} cost ${u.cost.toFixed(0)} steps ${u.steps} walk ${u.walk} stands ${u.stands.size} progress ${pu.toFixed(0)}${u.prev === null ? " (start)" : ` from r${ledges[u.prev.ledge].row} x${ledges[u.prev.ledge].x0}`}`);
    }
    if (u.prev !== null && pu <= target) {
      const chain: (ChainStep & { walk: number })[] = [];
      for (let v: St | null = u; v !== null; v = v.prev) chain.unshift({ ledge: ledges[v.ledge], progress: prog.get(v.ledge) ?? Infinity, steps: v.steps, cost: v.cost, walk: v.walk });
      return chain;
    }
    let hops = hopsMemo.get(u.ledge);
    if (hops === undefined) hopsMemo.set(u.ledge, (hops = ledgeHops(col, anchors, ledges[u.ledge], byTile, box, maxSteps, false, YANK_ROWS)));
    const hu = holdsOf(u.ledge);
    for (const [v, steps] of hops) {

      let seen = false;
      for (let q: St | null = u; q !== null; q = q.prev) if (q.ledge === v) seen = true;
      if (seen) continue;
      const pv = prog.get(v) ?? Infinity;
      const back = pv - pu;
      if (back > CARRIER_BACK) continue;
      const hv = holdsOf(v);
      const walk = carrierWalk(col, thru, u.stands, box, (k) => hu.has(k) || hv.has(k), CARRIER_STEPS, true);
      const sv = new Set([...standsOf(v)].filter((t) => walk.has(t)));
      if (sv.size === 0) continue;
      const w = Math.min(...[...sv].map((t) => walk.get(t)!));
      const lv = ledges[v];
      const wd = lv.x1 - lv.x0 + 1;
      const cost = u.cost + steps + (steps * steps) / HOP_SQUARE + HOP_COST + (wd < NARROW_TILES ? NARROW_COST / wd : 0) + BACK_WEIGHT * Math.max(0, back) + CARRIER_WEIGHT * w;
      push({ ledge: v, stands: sv, cost, prev: u, steps, walk: w, done: false });
    }
  }
}

export function parkSpotsOf(col: Collision, course: Course, ledges: readonly CargoLedge[], s: number, e: number): CargoLedge[] {
  const W = course.width;
  const hx: number[] = [];
  const hy: number[] = [];
  for (let p = s; p <= e; p++) {
    hx.push(course.path[p] % W);
    hy.push(Math.floor(course.path[p] / W));
  }
  const top = Math.min(...hy);
  const mid = (Math.min(...hx) + Math.max(...hx)) / 2;
  const q = course.path[s - 1];
  const throwAt = { x: (q % W) * TILE + TILE / 2, y: Math.floor(q / W) * TILE + TILE / 2 };
  const out: { l: CargoLedge; d: number }[] = [];
  for (const l of ledges) {
    for (let x = l.x0; x <= l.x1; x++) {
      const rest = { x: x * TILE + TILE / 2, y: (l.row + 1) * TILE - PHYSICAL_HALF };
      if (rest.y > top * TILE + TILE / 2 - ANCHOR_ROWS * TILE) continue;
      const d = Math.hypot(rest.x - throwAt.x, rest.y - throwAt.y);
      if (d > TUNING.hookLength) continue;
      if (col.intersectLineHook(throwAt, rest).collision !== 0) continue;

      const side = Math.abs(mid - x) <= 1 ? 0 : mid < x ? -1 : 1;
      if (side !== 0 && !col.isSolid((x + side) * TILE + TILE / 2, l.row * TILE + TILE / 2)) continue;
      out.push({ l: { id: l.id, row: l.row, x0: x, x1: x, undeep: l.undeep, ...(l.stop === true ? { stop: true as const } : {}) }, d });
    }
  }
  return out.sort((a, b) => a.d - b.d).map((x) => x.l);
}

export type ParkNote = { s: number; e: number; chain: ChainStep[] | null; zone?: TileBox[]; pull?: ChainStep[]; why?: string };

export function parkCut(col: Collision, course: Course, secs: readonly Section[], after: number, cutEvery: number, notes: ParkNote[] = []): Section[] {
  if (after < 0) return secs.slice();
  const anchors = new AnchorMap(col);
  const W = course.width;
  const last = course.path.length - 1;
  let out: Section[] = secs.slice();
  for (const { s, e } of cappedHangs(col, course, anchors, after)) {
    const k = out.findIndex((x) => x.from <= s && s < x.to);
    if (k < 0 || out[k].ledge !== undefined || out[k].tele === true) {
      notes.push({ s, e, chain: null, why: k < 0 ? "its start is in no section" : "a ledge or teleporter section holds it" });
      continue;
    }
    const g = out[k].from;

    const zone: TileBox[] = [];
    let zoneEnd = -1;
    for (let p = e + 1; p <= Math.min(last, e + CROSS_TILES); p++) {
      const t = course.path[p];
      const x = t % W;
      const y = Math.floor(t / W);
      const px = x * TILE + TILE / 2;
      const py = y * TILE + TILE / 2;
      if (col.isSolid(px, py) || col.isAnyFreeze(px, py) || col.isDeath(px, py) || !col.isSolid(px, py + TILE)) continue;
      zone.push({ x0: x, y0: y, x1: x, y1: y });
      zoneEnd = p;
    }
    if (zone.length === 0) {
      notes.push({ s, e, chain: null, why: "no standable tile past it" });
      continue;
    }
    const xs: number[] = [];
    const ys: number[] = [];
    for (let p = g; p <= zoneEnd; p++) {
      xs.push(course.path[p] % W);
      ys.push(Math.floor(course.path[p] / W));
    }
    const box: TileBox = { x0: Math.min(...xs) - PARK_MARGIN, y0: Math.min(...ys) - PARK_MARGIN, x1: Math.max(...xs) + PARK_MARGIN, y1: Math.max(...ys) + PARK_MARGIN };
    const ledges = cargoLedgesOf(col, box, true);
    const parks = parkSpotsOf(col, course, ledges, s, e).slice(0, PARK_TRIES);
    if (parks.length === 0) {
      notes.push({ s, e, chain: null, why: "no park spot over it" });
      continue;
    }

    const behind = course.toFinish[course.path[s]];
    const reach = carrierReach(col, anchors, course.path[g], box);
    const supports: number[] = [];
    for (const l of ledges) {
      if (l.stop === true) continue;
      for (let x = l.x0; x <= l.x1; x++) {
        const t = l.row * W + x;
        if (reach.has(t) && Number.isFinite(course.toFinish[t]) && course.toFinish[t] > behind) supports.push(t);
      }
    }
    const far = new FarHold(col, supports);

    const ga = course.path[g];
    const landX = ga % W;
    const landY = dropRow(col, landX, Math.floor(ga / W));
    const area = landY < 0 ? [] : ledges.filter((l) => l.stop !== true && l.x1 >= landX - START_DX && l.x0 <= landX + START_DX && l.row >= landY - PARK_START_UP && l.row <= landY + START_DOWN && !l.undeep);
    if (area.length === 0) {
      notes.push({ s, e, chain: null, why: "no ledge under the start of its section" });
      continue;
    }

    let chain: ChainStep[] | null = null;
    let park: CargoLedge | null = null;
    for (const p of parks) {
      const list = [...ledges.filter((l) => !perchLedge(col, l) && !(l.row === p.row && l.x0 <= p.x0 && p.x0 <= l.x1 && (l.stop === true) === (p.stop === true))).map((l, i) => ({ ...l, id: i }))];
      const pid = list.length;
      list.push({ ...p, id: pid });

      const starts = list.filter((l) => area.some((a) => a.row === l.row && a.x0 === l.x0 && a.x1 === l.x1 && l.stop !== true)).map((l) => l.id);
      if (starts.length === 0) continue;
      const c = ledgeChain(col, course, anchors, list, starts, -Infinity, box, LAUNCH_STEPS, false, far, new Set([pid]), PARK_SQUARE);
      if (c !== null && c.length >= 2) {
        chain = c;
        park = p;
        break;
      }
    }
    if (chain === null || park === null) {
      notes.push({ s, e, chain: null, why: "no chain of ledges to a park spot" });
      continue;
    }

    const ke = out.findIndex((x) => x.from <= zoneEnd && zoneEnd < x.to);
    const gateTo = ke < 0 ? last : out[ke].to;
    const target = Math.min(course.toFinish[course.path[gateTo]], ledgeProgress(course, park) - 1);
    const plist = [...ledges.filter((l) => !(l.row === park!.row && l.x0 <= park!.x0 && park!.x0 <= l.x1)).map((l, i) => ({ ...l, id: i }))];
    const ppid = plist.length;
    plist.push({ ...park, id: ppid });
    const pull = ledgeChain(col, course, anchors, plist, [ppid], target, box, LAUNCH_STEPS, false, undefined, undefined, PARK_SQUARE);
    if (pull === null || pull.length < 2) {
      notes.push({ s, e, chain, zone, why: "no pull-out chain from the park spot" });
      continue;
    }

    const spans = (l: CargoLedge): { row: number; x0: number; x1: number; stop?: true }[] => [
      { row: l.row, x0: l.x0, x1: l.x1, ...(l.stop === true ? { stop: true as const } : {}) },
      ...(l.stop === true ? ledges.filter((o) => o.stop === true && Math.abs(o.row - l.row) === 1 && o.x0 <= l.x1 && l.x0 <= o.x1).map((o) => ({ row: o.row, x0: o.x0, x1: o.x1, stop: true as const })) : []),
    ];
    const made: Section[] = [];
    let at = g;
    for (let q = 1; q < chain.length; q++) {
      at++;
      made.push({ idx: 0, label: `${out[k].label}P${q}`, from: at - 1, to: at, tiles: Math.max(1, Math.min(2 * cutEvery, chain[q].steps)), ledge: spans(chain[q].ledge), ...(q === chain.length - 1 ? { alone: true as const } : {}) });
    }
    if (zoneEnd <= at) {
      notes.push({ s, e, chain, zone, pull, why: "no room on the path for its labels" });
      continue;
    }
    made.push({ idx: 0, label: `${out[k].label}X`, from: at, to: zoneEnd, tiles: Math.max(1, Math.min(2 * cutEvery, course.along[zoneEnd] - course.along[s - 1] + 2)), ledge: spans(park), cross: zone });
    at = zoneEnd;
    let ok = true;
    for (let q = 1; q < pull.length; q++) {
      let p = at + 1;
      while (p < last && course.toFinish[course.path[p]] > pull[q].progress) p++;
      const lab = Math.min(Math.max(at + 1, p), last - (pull.length - 1 - q));
      if (lab <= at) {
        ok = false;
        break;
      }
      made.push({ idx: 0, label: `${out[k].label}Q${q}`, from: at, to: lab, tiles: Math.max(1, Math.min(2 * cutEvery, pull[q].steps)), ledge: spans(pull[q].ledge) });
      at = lab;
    }
    const end = at;
    let m = k;
    while (m < out.length && out[m].to <= end) m++;
    const into = m < out.length && out[m].from < end;
    if (!ok || (into && out[m].tele === true) || out.slice(k, m + (into ? 1 : 0)).some((x) => x.ledge !== undefined)) {
      notes.push({ s, e, chain, zone, pull, why: !ok ? "no room on the path for its labels" : "its last ledge is past a teleporter's step or a ledge section" });
      continue;
    }
    notes.push({ s, e, chain, zone, pull });
    if (into) {
      made.push({ ...out[m], from: end, tiles: course.along[out[m].to] - course.along[end] });
      m++;
    }
    out = [...out.slice(0, k), ...made, ...out.slice(m)];
  }
  return out.map((x, q) => ({ ...x, idx: q }));
}

export const CARRY_MIN = 6;
export const YANK_ROWS = 20;

export const CORRIDOR_MARGIN = 48;

export function carryFloorTile(col: Collision, x: number, row: number): boolean {
  const cx = x * TILE + TILE / 2;
  const fy = (row + 1) * TILE + TILE / 2;
  if (!col.isSolid(cx, fy) || col.isSolid(cx, fy + TILE) || col.isDeath(cx, fy + TILE)) return false;
  return col.intersectLineHook({ x: cx, y: fy - TILE }, { x: cx, y: fy + TILE }).collision === 0;
}

export function carryFloors(col: Collision, ledges: readonly CargoLedge[]): LedgeRef[] {
  const out: LedgeRef[] = [];
  for (const l of ledges) {
    if (l.stop === true) continue;
    let s = -1;
    for (let x = l.x0; x <= l.x1 + 1; x++) {
      const ok = x <= l.x1 && carryFloorTile(col, x, l.row);
      if (ok && s < 0) s = x;
      if (!ok && s >= 0) {
        if (x - s >= CARRY_MIN) out.push({ row: l.row, x0: s, x1: x - 1 });
        s = -1;
      }
    }
  }
  return out;
}

const restOf = (x: number, row: number): { x: number; y: number } => ({ x: x * TILE + TILE / 2, y: (row + 1) * TILE - PHYSICAL_HALF });

export function corridorParks(col: Collision, course: Course, floors: readonly LedgeRef[], a: number, b: number): { row: number; x: number; held: number; floor: LedgeRef }[] {
  const W = course.width;
  const out: { row: number; x: number; held: number; floor: LedgeRef }[] = [];
  for (const f of floors) {
    for (const [x, side] of [
      [f.x0, -1],
      [f.x1, 1],
    ] as const) {
      if (!col.isSolid((x + side) * TILE + TILE / 2, f.row * TILE + TILE / 2)) continue;
      const rest = restOf(x, f.row);
      let held = -1;
      for (let p = a; p <= b; p++) {
        const t = course.path[p];
        const ty = Math.floor(t / W);
        if (ty <= f.row) continue;
        const q = { x: (t % W) * TILE + TILE / 2, y: ty * TILE + TILE / 2 };
        if (Math.hypot(q.x - rest.x, q.y - rest.y) > TUNING.hookLength || col.intersectLineHook(rest, q).collision !== 0) continue;
        held = p;
      }
      if (held >= 0) out.push({ row: f.row, x, held, floor: f });
    }
  }
  return out.sort((u, v) => v.held - u.held);
}

export function corridorZone(col: Collision, ledges: readonly CargoLedge[], x: number, row: number, reach: ReadonlySet<number>): TileBox[] {
  const rest = restOf(x, row);
  const out: TileBox[] = [];
  for (const l of ledges) {
    if (l.stop === true || l.row >= row) continue;
    for (let zx = l.x0; zx <= l.x1; zx++) {
      const z = restOf(zx, l.row);
      if (Math.hypot(z.x - rest.x, z.y - rest.y) > ROPE_REACH_PX || col.intersectLineHook(rest, z).collision !== 0) continue;
      if (reach.has(l.row * col.width + zx)) continue;
      out.push({ x0: zx, y0: l.row, x1: zx, y1: l.row });
    }
  }
  return out;
}

export type CorridorNote = { a: number; b: number; park?: { x: number; row: number }; chain?: ChainStep[]; zone?: TileBox[]; pull?: ChainStep[]; why?: string };

export function corridorCut(col: Collision, course: Course, secs: readonly Section[], after: number, cutEvery: number, notes: CorridorNote[] = []): Section[] {
  if (after < 0) return secs.slice();
  const anchors = new AnchorMap(col);
  const W = course.width;
  const last = course.path.length - 1;
  let out: Section[] = secs.slice();
  for (const { a, b } of bareRuns(course, anchors, after)) {
    const k = out.findIndex((x) => x.from <= a && a < x.to);

    if (k >= 0 && out[k].ledge !== undefined) continue;
    if (k < 0 || out.some((x) => (x.tele === true || x.ledge !== undefined) && x.to > a && x.from < b)) {
      notes.push({ a, b, why: k < 0 ? "its gate is in no section" : "a teleporter's step or a ledge section in its range" });
      continue;
    }
    const g = out[k].from;
    const xs: number[] = [];
    const ys: number[] = [];
    for (let p = g; p <= b; p++) {
      xs.push(course.path[p] % W);
      ys.push(Math.floor(course.path[p] / W));
    }
    const box: TileBox = { x0: Math.min(...xs) - CORRIDOR_MARGIN, y0: Math.min(...ys) - CORRIDOR_MARGIN, x1: Math.max(...xs) + CORRIDOR_MARGIN, y1: Math.max(...ys) + CORRIDOR_MARGIN };
    const ledges = cargoLedgesOf(col, box, true);
    const floors = carryFloors(col, ledges);
    const parks = corridorParks(col, course, floors, a, b);
    if (parks.length === 0) {
      notes.push({ a, b, why: floors.length === 0 ? "no carry floor by it" : "no park on a carry floor holds it" });
      continue;
    }
    const reachA = carrierReach(col, anchors, course.path[a], box, true);

    const ga = course.path[g];
    const landX = ga % W;
    const landY = dropRow(col, landX, Math.floor(ga / W));
    const area = landY < 0 ? [] : ledges.filter((l) => l.stop !== true && l.x1 >= landX - START_DX && l.x0 <= landX + START_DX && l.row >= landY - PARK_START_UP && l.row <= landY + START_DOWN && !l.undeep);
    if (area.length === 0) {
      notes.push({ a, b, why: "no ledge under the start of its section" });
      continue;
    }
    const behind = course.toFinish[course.path[a]];
    const reachG = carrierReach(col, anchors, ga, box);
    const supports: number[] = [];
    for (const l of ledges) {
      if (l.stop === true) continue;
      for (let x = l.x0; x <= l.x1; x++) {
        const t = l.row * W + x;
        if (reachG.has(t) && Number.isFinite(course.toFinish[t]) && course.toFinish[t] > behind) supports.push(t);
      }
    }
    const far = new FarHold(col, supports);

    const narrow = (l: CargoLedge): boolean => l.x1 - l.x0 + 1 < NARROW_TILES && l.stop !== true;

    let found: { park: (typeof parks)[number]; zone: TileBox[]; chain: ChainStep[]; pull: ChainStep[]; list: CargoLedge[] } | null = null;
    let why = "no zone over its park";
    for (const pk of parks) {
      const zone = corridorZone(col, ledges, pk.x, pk.row, reachA);
      if (zone.length === 0) continue;
      const list = [...ledges.filter((l) => !narrow(l) && !(l.row === pk.row && l.x0 <= pk.x && pk.x <= l.x1 && l.stop !== true)).map((l) => ({ ...l, id: 0 }))];

      for (const l of ledges) {
        if (l.stop === true || l.row !== pk.row || pk.x < l.x0 || pk.x > l.x1) continue;
        if (pk.x > l.x0) list.push({ ...l, x1: pk.x - 1, id: 0 });
        if (pk.x < l.x1) list.push({ ...l, x0: pk.x + 1, id: 0 });
      }
      list.forEach((l, i) => (l.id = i));
      const pid = list.length;
      list.push({ id: pid, row: pk.row, x0: pk.x, x1: pk.x, undeep: false });
      const starts = list.filter((l) => l.id !== pid && area.some((s) => s.row === l.row && s.x0 <= l.x1 && l.x0 <= s.x1)).map((l) => l.id);
      if (starts.length === 0) {
        why = "no ledge of its start area";
        continue;
      }
      const chain = ledgeChain(col, course, anchors, list, starts, -Infinity, box, LAUNCH_STEPS, false, far, new Set([pid]), PARK_SQUARE, THROW_ROWS, true);
      if (chain === null || chain.length < 2) {
        why = "no chain of ledges to its park";
        continue;
      }

      const kb = out.findIndex((x) => x.from <= b && b < x.to);
      const gateTo = kb < 0 ? last : out[kb].to;
      const target = Math.min(course.toFinish[course.path[b]], course.toFinish[course.path[gateTo]], ledgeProgress(course, list[pid]) - 1);
      const full = ledgeChain(col, course, anchors, list, [pid], target, box, LAUNCH_STEPS, false, undefined, undefined, PARK_SQUARE, YANK_ROWS, true);

      const pull = full === null ? null : full.filter((c, i) => i === 0 || !(c.ledge.row === full[i - 1].ledge.row && (c.ledge.x0 === full[i - 1].ledge.x1 + 1 || c.ledge.x1 === full[i - 1].ledge.x0 - 1)));
      if (pull === null || pull.length < 2) {
        why = "no pull-out chain from its park";
        continue;
      }
      found = { park: pk, zone, chain, pull, list };
      break;
    }
    if (found === null) {
      notes.push({ a, b, why });
      continue;
    }
    const { park, zone, chain, pull } = found;
    const span = (l: CargoLedge): LedgeRef[] => [{ row: l.row, x0: l.x0, x1: l.x1, ...(l.stop === true ? { stop: true as const } : {}) }];
    const tilesOf = (steps: number): number => Math.max(1, Math.min(2 * cutEvery, steps));
    const pathOf = (from: number, progress: number, room: number): number => {
      let p = from + 1;
      while (p < last && course.toFinish[course.path[p]] > progress) p++;
      return Math.min(Math.max(from + 1, p), last - room);
    };
    const made: Section[] = [];
    let at = g;

    for (let q = 1; q < chain.length; q++) {
      at++;
      const onPark = q === chain.length - 1;
      made.push({ idx: 0, label: `${out[k].label}C${q}`, from: at - 1, to: at, tiles: tilesOf(chain[q].steps), ledge: span(chain[q].ledge), ...(onPark ? { alone: true as const, slide: true as const } : {}) });
    }

    let zp = Infinity;
    for (const z of zone) zp = Math.min(zp, course.toFinish[z.y0 * W + z.x0]);
    const xl = Number.isFinite(zp) ? pathOf(at, zp, pull.length) : at + 1;
    if (xl <= at) {
      notes.push({ a, b, park: { x: park.x, row: park.row }, chain, zone, pull, why: "no room on the path for its labels" });
      continue;
    }

    made.push({ idx: 0, label: `${out[k].label}X`, from: at, to: xl, tiles: tilesOf(park.held - a), ledge: [{ row: park.row, x0: park.x, x1: park.x }], cross: zone, slide: true });
    at = xl;

    let reach = new Set<number>();
    for (const z of zone) for (const t of carrierReach(col, anchors, z.y0 * W + z.x0, box, true)) reach.add(t);
    let ok = true;
    for (let q = 1; q < pull.length; q++) {
      const l = pull[q].ledge;
      let mine = false;
      for (let x = l.x0; x <= l.x1 && !mine; x++) if (reach.has(l.row * W + x)) mine = true;
      const room = pull.length - 1 - q + (mine ? 0 : 1);
      const lab = pathOf(at, pull[q].progress, room);
      if (lab <= at) {
        ok = false;
        break;
      }
      made.push({ idx: 0, label: `${out[k].label}Q${q}`, from: at, to: lab, tiles: tilesOf(pull[q].steps), ledge: span(l), slide: true, ...(mine ? {} : { alone: true as const }) });
      at = lab;
      if (!mine) {
        if (at + 1 > last - (pull.length - 1 - q)) {
          ok = false;
          break;
        }
        const boxes: TileBox[] = [];
        for (let x = l.x0; x <= l.x1; x++) boxes.push({ x0: x, y0: l.row, x1: x, y1: l.row });
        made.push({ idx: 0, label: `${out[k].label}Q${q}X`, from: at, to: at + 1, tiles: tilesOf(pull[q].steps), ledge: span(l), cross: boxes, slide: true });
        at++;
      }
      reach = new Set<number>();
      for (let x = l.x0; x <= l.x1; x++) for (const t of carrierReach(col, anchors, l.row * W + x, box, true)) reach.add(t);
    }
    const end = at;
    let m = k;
    while (m < out.length && out[m].to <= end) m++;
    const into = m < out.length && out[m].from < end;
    if (!ok || (into && out[m].tele === true) || out.slice(k, m + (into ? 1 : 0)).some((x) => x.ledge !== undefined)) {
      notes.push({ a, b, park: { x: park.x, row: park.row }, chain, zone, pull, why: !ok ? "no room on the path for its labels" : "its last ledge is past a teleporter's step or a ledge section" });
      continue;
    }
    notes.push({ a, b, park: { x: park.x, row: park.row }, chain, zone, pull });
    if (into) {
      made.push({ ...out[m], from: end, tiles: course.along[out[m].to] - course.along[end] });
      m++;
    }
    out = [...out.slice(0, k), ...made, ...out.slice(m)];
  }
  return out.map((x, q) => ({ ...x, idx: q }));
}

export const HOLD_DEG = 75;
export const FLY_ZONE = 4;
export const FLY_CLEAR = 2;
export const FLY_MARGIN = 14;
export const FLY_PULL = 16;

export function heldTile(col: Collision, tx: number, ty: number): boolean {
  const x0 = tx * TILE + TILE / 2;
  const y0 = ty * TILE + TILE / 2;
  for (let k = 0; k < ANCHOR_RAYS; k++) {
    const a = -Math.PI / 2 + (Math.PI * k) / (ANCHOR_RAYS - 1);
    if (Math.abs(a) > (HOLD_DEG * Math.PI) / 180 + 1e-9) continue;
    const dx = Math.sin(a);
    const dy = -Math.cos(a);
    for (let d = ANCHOR_STEP; d <= TUNING.hookLength; d += ANCHOR_STEP) {
      const x = x0 + dx * d;
      const y = y0 + dy * d;
      if (col.isSolid(x, y)) {
        if (!col.isNoHook(x, y)) return true;
        break;
      }
    }
  }
  return false;
}

export function freezeHangs(col: Collision, course: Course, after: number): { s: number; e: number }[] {
  const W = course.width;
  const kind = (p: number): number => {
    const t = course.path[p];
    const x = t % W;
    const y = Math.floor(t / W);
    const px = x * TILE + TILE / 2;
    const py = y * TILE + TILE / 2;
    if (col.isSolid(px, py) || col.isAnyFreeze(px, py) || col.isDeath(px, py)) return 0;
    if (col.isSolid(px, py + TILE)) return 0;
    const iced = col.isAnyFreeze(px, py - TILE);
    if (!iced && !col.isSolid(px, py - TILE)) return 0;
    if (heldTile(col, x, y)) return 0;
    return iced ? 2 : 1;
  };
  const out: { s: number; e: number }[] = [];
  let s = -1;
  let iced = false;
  for (let p = Math.max(1, after + 1); p <= course.path.length; p++) {
    const k = p < course.path.length && course.teles.indexOf(p) < 0 ? kind(p) : 0;
    if (k !== 0 && s < 0) {
      s = p;
      iced = false;
    }
    if (k === 2) iced = true;
    if (k === 0 && s >= 0) {
      if (p - s >= HANG_TILES && iced) out.push({ s, e: p - 1 });
      s = -1;
    }
  }
  return out;
}

export type FlyNote = { s: number; e: number; mouth?: LedgeRef; zone?: number; box?: TileBox; pull?: LedgeRef[]; took?: string; why?: string };

export function flyCut(col: Collision, course: Course, secs: readonly Section[], after: number, cutEvery: number, notes: FlyNote[] = []): Section[] {
  if (after < 0) return secs.slice();
  const W = course.width;
  const last = course.path.length - 1;
  const at = (x: number, y: number): [number, number] => [x * TILE + TILE / 2, y * TILE + TILE / 2];
  const open = (x: number, y: number): boolean => {
    const [px, py] = at(x, y);
    return x >= 0 && y >= 0 && x < W && y < course.height && !col.isSolid(px, py) && !col.isAnyFreeze(px, py) && !col.isDeath(px, py);
  };
  const iced = (x: number, y: number): boolean => {
    const [px, py] = at(x, y);
    return col.isAnyFreeze(px, py - TILE);
  };

  const clear = (x: number, y: number): boolean => {
    const [px, py] = at(x, y);
    for (let d = 1; d <= FLY_CLEAR; d++) if (col.isAnyFreeze(px, py + d * TILE) || col.isDeath(px, py + d * TILE)) return false;
    return true;
  };
  let out: Section[] = secs.slice();
  for (const { s, e } of freezeHangs(col, course, after)) {
    const k = out.findIndex((x) => x.from <= s && s < x.to);
    if (k < 0 || out[k].ledge !== undefined || out[k].tele === true) {
      notes.push({ s, e, why: k < 0 ? "its start is in no section" : "a ledge or teleporter section holds it" });
      continue;
    }
    const g = out[k].from;
    if (s <= g) {
      notes.push({ s, e, why: "no room on the path for the mouth's label" });
      continue;
    }

    const q = course.path[s - 1];
    const qx = q % W;
    const qy = Math.floor(q / W);
    const near = cargoLedgesOf(col, { x0: qx - FLY_MARGIN, y0: qy - FLY_MARGIN, x1: qx + FLY_MARGIN, y1: qy + FLY_MARGIN });
    const ml = near.find((l) => l.row === qy && l.x0 <= qx && qx <= l.x1);
    if (ml === undefined) {
      notes.push({ s, e, why: "no ledge at its mouth" });
      continue;
    }
    const mouth: LedgeRef = { row: ml.row, x0: ml.x0, x1: ml.x1 };

    let low = -Infinity;
    for (let p = s; p <= e; p++) low = Math.max(low, Math.floor(course.path[p] / W));
    const zp: number[] = [];
    for (let p = e + 1; p <= Math.min(last, e + CROSS_TILES); p++) {
      const t = course.path[p];
      const x = t % W;
      const y = Math.floor(t / W);
      if (open(x, y) && !iced(x, y) && clear(x, y) && heldTile(col, x, y) && y <= low) zp.push(p);
    }
    const ztiles = new Set<number>();
    for (const p of zp) {
      const t = course.path[p];
      const cx = t % W;
      const cy = Math.floor(t / W);
      for (let y = cy - FLY_ZONE; y <= Math.min(low, cy + FLY_ZONE); y++) for (let x = cx - FLY_ZONE; x <= cx + FLY_ZONE; x++) if (open(x, y) && !iced(x, y) && clear(x, y) && heldTile(col, x, y)) ztiles.add(y * W + x);
    }
    if (zp.length === 0 || ztiles.size === 0) {
      notes.push({ s, e, mouth, why: "no held tile past it" });
      continue;
    }
    const zone: TileBox[] = [...ztiles].sort((a, b) => a - b).map((t) => ({ x0: t % W, y0: Math.floor(t / W), x1: t % W, y1: Math.floor(t / W) }));
    const c = zp[zp.length - 1];

    const bx: number[] = [qx];
    const by: number[] = [qy];
    for (let p = s; p <= e; p++) {
      bx.push(course.path[p] % W);
      by.push(Math.floor(course.path[p] / W));
    }
    for (const z of zone) {
      bx.push(z.x0);
      by.push(z.y0);
    }
    const box: TileBox = { x0: Math.min(...bx) - FLY_MARGIN, y0: Math.min(...by) - FLY_MARGIN, x1: Math.max(...bx) + FLY_MARGIN, y1: Math.max(...by) + FLY_MARGIN };

    const nearZone = (l: { row: number; x0: number; x1: number }): boolean => zone.some((z) => l.row >= z.y0 - FLY_PULL && l.row <= z.y0 + FLY_PULL && l.x1 >= z.x0 - FLY_PULL && l.x0 <= z.x0 + FLY_PULL);
    const n = out.findIndex((x, i) => i > k && x.from >= e && x.ledge !== undefined);
    let pull: LedgeRef[] | null = null;
    let P = -1;
    let upto = -1;
    let took: string | undefined;
    let taken = -1;
    if (n >= 0 && out[n].ledge!.some(nearZone) && out.slice(k + 1, n).every((x) => x.ledge === undefined && x.tele !== true) && out[n].cross === undefined && out[n].fly === undefined && out[n].alone !== true) {
      pull = out[n].ledge!.map((l) => ({ ...l }));
      P = out[n].to;
      upto = n + 1;
      took = out[n].label;
      taken = n;
    } else {
      const zb: TileBox = { x0: Math.min(...zone.map((z) => z.x0)) - FLY_PULL, y0: Math.min(...zone.map((z) => z.y0)) - FLY_PULL, x1: Math.max(...zone.map((z) => z.x0)) + FLY_PULL, y1: Math.max(...zone.map((z) => z.y0)) + FLY_PULL };
      const past = course.toFinish[course.path[e]];
      const cand = cargoLedgesOf(col, zb).filter((l) => !l.undeep && nearZone(l) && ledgeProgress(course, l) < past && l.row <= low);
      if (cand.length > 0) {
        pull = cand.map((l) => ({ row: l.row, x0: l.x0, x1: l.x1 }));
        const worst = Math.max(...cand.map((l) => ledgeProgress(course, l)));
        let p = c + 1;
        while (p < last && course.toFinish[course.path[p]] > worst) p++;
        P = Math.min(Math.max(c + 1, p), last);
        let m = k;
        while (m < out.length && out[m].to <= P) m++;
        upto = m;
      }
    }
    if (pull === null || P <= c) {
      notes.push({ s, e, mouth, zone: zone.length, box, why: pull === null ? "no ledge for its pull-out" : "no room on the path for its labels" });
      continue;
    }
    if (out.slice(k, upto).some((x, i) => x.tele === true || (x.ledge !== undefined && k + i !== taken))) {
      notes.push({ s, e, mouth, zone: zone.length, box, pull, why: "a teleporter's step or a ledge section in its range" });
      continue;
    }
    const tilesOf = (a: number, b: number): number => Math.max(1, Math.min(2 * cutEvery, course.along[b] - course.along[a] + 2));
    const made: Section[] = [
      { idx: 0, label: `${out[k].label}M`, from: g, to: s, tiles: tilesOf(g, s), ledge: [mouth] },
      { idx: 0, label: `${out[k].label}F`, from: s, to: c, tiles: tilesOf(s - 1, c), ledge: [mouth], cross: zone, fly: [box] },
      { idx: 0, label: `${out[k].label}FQ`, from: c, to: P, tiles: tilesOf(c, Math.min(last, c + 2 * cutEvery)), ledge: pull },
    ];

    const into = upto < out.length && out[upto].from < P;
    if (into && out[upto].tele === true) {
      notes.push({ s, e, mouth, zone: zone.length, box, pull, why: "its pull-out's label is in a teleporter's step" });
      continue;
    }
    notes.push({ s, e, mouth, zone: zone.length, box, pull, ...(took !== undefined ? { took } : {}) });
    if (into) {
      made.push({ ...out[upto], from: P, tiles: course.along[out[upto].to] - course.along[P] });
      upto++;
    }
    out = [...out.slice(0, k), ...made, ...out.slice(upto)];
  }
  return out.map((x, q) => ({ ...x, idx: q }));
}

export const DOOR_DEPTH = 4;
export const DOOR_UP = 6;
export const DOOR_REST = 3;
export const DOOR_CROSS = 8;
export const DOOR_SHORT = 2;

export const DOOR_BOX = 20;
export const DOOR_BOX_UP = 30;
export type DoorNote = { k: number; ledge: LedgeRef; column: number; notch?: LedgeRef; pocket?: number; drag?: number; why?: string };

export function doorCut(col: Collision, course: Course, secs: readonly Section[], after: number, notes: DoorNote[] = []): Section[] {
  if (after < 0) return secs.slice();
  const W = col.width;
  const H = col.height;
  const at = (x: number, y: number): [number, number] => [x * TILE + TILE / 2, y * TILE + TILE / 2];
  const solid = (x: number, y: number): boolean => x < 0 || y < 0 || x >= W || y >= H || col.isSolid(...at(x, y));
  const freeze = (x: number, y: number): boolean => col.isAnyFreeze(...at(x, y));
  const R = Math.ceil(CARRIER_ROPE / TILE);
  let out: Section[] = secs.slice();
  for (let k = 0; k + 1 < out.length; k++) {
    const sec = out[k];
    if (sec.from < after || sec.ledge === undefined || sec.cross !== undefined || sec.alone === true || out[k + 1].ledge === undefined) continue;
    const l = sec.ledge[0];
    let found: { cx: number; nx: number; ny: number; side: number; depth: number } | null = null;
    for (const side of [-1, 1]) {

      const cx = side < 0 ? l.x0 - 1 : l.x1 + 1;
      if (solid(cx, l.row)) continue;
      let depth = 0;
      while (depth < 2 * DOOR_DEPTH && !solid(cx, l.row + 1 + depth) && solid(cx - 1, l.row + 1 + depth) && solid(cx + 1, l.row + 1 + depth)) depth++;
      let iced = false;
      for (let y = l.row; y <= l.row + depth; y++) if (freeze(cx, y)) iced = true;

      if (depth < DOOR_DEPTH || !iced || solid(cx, l.row + 1 + depth)) continue;
      const nx = cx + side;
      for (let ny = l.row - 1; ny >= l.row - DOOR_UP; ny--) {
        if (solid(nx, ny) || !solid(nx, ny + 1) || !solid(nx + side, ny) || !solid(nx, ny - 1) || !solid(cx, ny - 1)) continue;
        let clear = true;
        for (let y = ny; y <= l.row; y++) if (solid(cx, y)) clear = false;
        if (clear) {
          found = { cx, nx, ny, side, depth };
          break;
        }
      }
      if (found !== null) break;
    }

    if (found === null) continue;
    const { cx, nx, ny, side, depth } = found;
    const note: DoorNote = { k, ledge: { row: l.row, x0: l.x0, x1: l.x1 }, column: cx };
    notes.push(note);
    const notch: LedgeRef = { row: ny, x0: Math.min(nx, cx), x1: Math.max(nx, cx) };
    note.notch = notch;

    const ax = side < 0 ? nx : cx - side * DOOR_BOX;
    const bx = side < 0 ? cx - side * DOOR_BOX : nx;
    const corridor: TileBox = { x0: Math.min(ax, bx), y0: ny, x1: Math.max(ax, bx), y1: l.row };
    const flyBox: TileBox = { ...corridor, y0: ny - DOOR_BOX_UP };
    const inBox = (b: TileBox, x: number, y: number): boolean => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
    const box: TileBox = { x0: corridor.x0 - R, y0: flyBox.y0 - R, x1: corridor.x1 + R, y1: l.row + R };

    const reach = new Set<number>();
    {
      const t0 = (l.row + 1 + depth) * W + cx;
      const queue = [t0];
      reach.add(t0);
      while (queue.length > 0) {
        const t = queue.pop()!;
        const tx = t % W;
        const ty = Math.floor(t / W);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const x = tx + dx;
          const y = ty + dy;
          if (!inBox(box, x, y) || solid(x, y) || freeze(x, y) || col.isDeath(...at(x, y)) || reach.has(y * W + x)) continue;
          reach.add(y * W + x);
          queue.push(y * W + x);
        }
      }
    }
    const pocket: number[] = [];
    for (let q = 0; q < DOOR_REST; q++) {
      const x = cx - side * (1 + q);
      if (x < l.x0 || x > l.x1) break;
      for (const t of carrierStands(col, { row: l.row, x0: x, x1: x }, box)) {
        const tx = t % W;
        const ty = Math.floor(t / W);
        if (tx === cx || inBox(corridor, tx, ty) || !reach.has(t) || pocket.includes(t)) continue;
        pocket.push(t);
      }
    }
    note.pocket = pocket.length;
    if (pocket.length === 0) {
      note.why = "the ledge's rests by the column have no stand the carrier gets to from under it, outside the corridor";
      continue;
    }

    const near = side < 0 ? Math.min(...pocket.map((t) => t % W)) : Math.max(...pocket.map((t) => t % W));
    const zone: { tx: number; ty: number }[] = [];
    const sx = (nx + 0.5) * TILE;
    const sy = (ny + 1) * TILE - PHYSICAL_HALF;
    for (const t of reach) {
      const tx = t % W;
      const ty = Math.floor(t / W);
      if (ty <= ny - 2 && (tx - (near + side * DOOR_SHORT)) * side >= 0 && Math.hypot(tx * TILE + TILE / 2 - sx, ty * TILE + TILE / 2 - sy) <= CARRIER_ROPE) zone.push({ tx, ty });
    }
    zone.sort((p, q) => p.ty - q.ty || p.tx - q.tx);
    note.drag = zone.length;
    if (zone.length === 0) {
      note.why = "the pocket leads to no tile over the notch on its side";
      continue;
    }
    const tileBoxes = (tiles: readonly { tx: number; ty: number }[]): TileBox[] => tiles.map((p) => ({ x0: p.tx, y0: p.ty, x1: p.tx, y1: p.ty }));
    const pocketBoxes = tileBoxes(pocket.map((t) => ({ tx: t % W, ty: Math.floor(t / W) })));
    const doorZone: TileBox = { x0: Math.min(cx - side, cx - side * DOOR_CROSS), y0: ny, x1: Math.max(cx - side, cx - side * DOOR_CROSS), y1: l.row };
    const t = sec.to;
    const spans = sec.ledge.map((x) => ({ ...x }));
    const made: Section[] = [
      { idx: 0, label: `${sec.label}D0`, from: t, to: t + 1, tiles: DOOR_CROSS, ledge: spans, cross: pocketBoxes },
      { idx: 0, label: `${sec.label}D1`, from: t + 1, to: t + 2, tiles: DOOR_CROSS, ledge: [notch], alone: true, fly: [flyBox], drag: tileBoxes(zone) },
      { idx: 0, label: `${sec.label}D2`, from: t + 2, to: t + 3, tiles: DOOR_DEPTH, ledge: [notch], cross: [doorZone], door: true },
    ];

    const rest = out.slice(k + 1).map((x) => ({ ...x }));
    let prev = t + 3;
    for (const x of rest) {
      if (x.from >= prev) break;
      const len = Math.max(1, x.to - x.from);
      x.from = prev;
      if (x.to <= x.from) x.to = x.from + len;
      prev = x.to;
    }
    out = [...out.slice(0, k + 1), ...made, ...rest];
    k += made.length;
  }
  return out.map((x, q) => ({ ...x, idx: q }));
}

export type SwingKind = true | "turn" | "fall" | "partner";

export type PlanSection = { ledge: LedgeRef[]; cross?: TileBox[]; alone?: true; freeze?: "plain" | "all"; slideBox?: TileBox[]; glide?: true; swing?: SwingKind; tiles?: number; sacrifice?: number; way?: true; rec?: { from: number; to: number; stand?: true } };

export type PlanEntry = { after: number; upto: number; sections: PlanSection[]; cut?: true };

export function planOfJson(v: unknown): PlanEntry[] {
  const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
  const isInt = (x: unknown, min = 0): x is number => typeof x === "number" && Number.isInteger(x) && x >= min;
  const only = (o: Record<string, unknown>, keys: readonly string[], at: string): void => {
    for (const k of Object.keys(o)) if (!keys.includes(k)) throw new Error(`${at}: unknown key "${k}"${k === "rec" ? " (the record plan's, not a hand plan's)" : ""}`);
  };
  const boxes = (x: unknown, at: string): TileBox[] => {
    if (!Array.isArray(x) || x.length === 0) throw new Error(`${at}: not a non-empty list of tile boxes`);
    return x.map((b, i) => {
      if (!isObj(b)) throw new Error(`${at}[${i}]: not a tile box {x0, y0, x1, y1}`);
      only(b, ["x0", "y0", "x1", "y1"], `${at}[${i}]`);
      if (!isInt(b.x0) || !isInt(b.y0) || !isInt(b.x1) || !isInt(b.y1) || b.x0 > b.x1 || b.y0 > b.y1) throw new Error(`${at}[${i}]: x0, y0, x1, y1 whole numbers with x0 <= x1 and y0 <= y1`);
      return { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
    });
  };
  if (!Array.isArray(v)) throw new Error("not a list of plan entries");
  return v.map((e, i) => {
    const at = `entry ${i}`;
    if (!isObj(e)) throw new Error(`${at}: not an object`);
    only(e, ["after", "upto", "sections", "cut"], at);
    if (!isInt(e.after) || !isInt(e.upto) || e.after >= e.upto) throw new Error(`${at}: after and upto whole numbers, after < upto`);
    if (e.cut !== undefined && e.cut !== true) throw new Error(`${at}: cut is true or absent`);
    if (!Array.isArray(e.sections) || e.sections.length === 0) throw new Error(`${at}: no sections`);
    const sections = e.sections.map((s, j): PlanSection => {
      const sa = `${at} section ${j}`;
      if (!isObj(s)) throw new Error(`${sa}: not an object`);
      only(s, ["ledge", "cross", "alone", "freeze", "slideBox", "glide", "swing", "tiles", "sacrifice", "way"], sa);
      if (!Array.isArray(s.ledge) || s.ledge.length === 0) throw new Error(`${sa}: ledge is not a non-empty list of {row, x0, x1, stop?}`);
      const ledge = s.ledge.map((l, q): LedgeRef => {
        if (!isObj(l)) throw new Error(`${sa} ledge[${q}]: not {row, x0, x1, stop?}`);
        only(l, ["row", "x0", "x1", "stop"], `${sa} ledge[${q}]`);
        if (!isInt(l.row) || !isInt(l.x0) || !isInt(l.x1) || l.x0 > l.x1) throw new Error(`${sa} ledge[${q}]: row, x0, x1 whole numbers with x0 <= x1`);
        if (l.stop !== undefined && l.stop !== true) throw new Error(`${sa} ledge[${q}]: stop is true or absent`);
        return { row: l.row, x0: l.x0, x1: l.x1, ...(l.stop === true ? { stop: true as const } : {}) };
      });
      const out: PlanSection = { ledge };
      if (s.cross !== undefined) out.cross = boxes(s.cross, `${sa} cross`);
      if (s.slideBox !== undefined) out.slideBox = boxes(s.slideBox, `${sa} slideBox`);
      for (const k of ["alone", "glide", "way"] as const) {
        if (s[k] === undefined) continue;
        if (s[k] !== true) throw new Error(`${sa}: ${k} is true or absent`);
        out[k] = true;
      }
      if (s.freeze !== undefined) {
        if (s.freeze !== "plain" && s.freeze !== "all") throw new Error(`${sa}: freeze is "plain" or "all"`);
        out.freeze = s.freeze;
      }
      if (s.swing !== undefined) {
        if (s.swing !== true && s.swing !== "turn" && s.swing !== "fall" && s.swing !== "partner") throw new Error(`${sa}: swing is true, "turn", "fall" or "partner"`);
        out.swing = s.swing;
      }
      for (const k of ["tiles", "sacrifice"] as const) {
        if (s[k] === undefined) continue;
        if (!isInt(s[k], 1)) throw new Error(`${sa}: ${k} is a positive whole number`);
        out[k] = s[k];
      }
      if (out.way === true && out.sacrifice !== undefined) throw new Error(`${sa}: way and sacrifice both`);
      if ((out.way === true || out.sacrifice !== undefined) && out.cross === undefined) throw new Error(`${sa}: ${out.way === true ? "way" : "sacrifice"} needs cross (the carrier's zone at the stage's end)`);
      return out;
    });
    return { after: e.after, upto: e.upto, sections, ...(e.cut === true ? { cut: true as const } : {}) };
  });
}
export type PlanNote = { after: number; upto: number; made: number; why?: string };
export const PLAN_TILES = 8;
export function planCut(secs: readonly Section[], plan: readonly PlanEntry[], notes: PlanNote[] = []): Section[] {
  let out: Section[] = secs.slice();

  const cutAt = (at: number, from: number): void => {
    const q = out.findIndex((x) => x.from < at && at < x.to && x.from >= from && x.tele !== true && x.ledge === undefined);
    if (q < 0) return;
    const x = out[q];
    const a = Math.max(1, Math.round((x.tiles * (at - x.from)) / (x.to - x.from)));
    out.splice(q, 1, { ...x, label: `${x.label}a`, to: at, tiles: a }, { ...x, label: `${x.label}b`, from: at, tiles: Math.max(1, x.tiles - a) });
  };
  for (const e of plan) {
    if (e.cut === true) {
      cutAt(e.after, -Infinity);
      cutAt(e.upto, e.after);
    }
    const k = out.findIndex((x) => x.to === e.after);
    const n = e.sections.length;
    if (k < 0 || n === 0 || e.upto - e.after < n) {
      notes.push({ after: e.after, upto: e.upto, made: 0, why: k < 0 ? "no section ends at its first label" : n === 0 ? "no sections" : "fewer labels than sections" });
      continue;
    }
    let m = k + 1;
    let end = e.upto;
    while (m < out.length && out[m].from < e.upto) end = Math.max(end, out[m++].to);
    const made: Section[] = e.sections.map((p, i) => ({
      idx: 0,
      label: `${out[k].label}P${i}`,
      from: e.after + i,
      to: i === n - 1 ? end : e.after + i + 1,
      tiles: p.tiles ?? PLAN_TILES,
      ledge: p.ledge.map((l) => ({ ...l })),
      ...(p.cross !== undefined ? { cross: p.cross.map((b) => ({ ...b })) } : {}),
      ...(p.alone === true ? { alone: true as const } : {}),
      plan: { ...(p.freeze !== undefined ? { freeze: p.freeze } : {}), ...(p.slideBox !== undefined ? { slideBox: p.slideBox.map((b) => ({ ...b })) } : {}), ...(p.glide === true ? { glide: true as const } : {}), ...(p.swing !== undefined ? { swing: p.swing } : {}), ...(p.sacrifice !== undefined ? { sacrifice: p.sacrifice } : {}), ...(p.way === true ? { way: true as const } : {}), ...(p.rec !== undefined ? { rec: { ...p.rec } } : {}) },
    }));
    out = [...out.slice(0, k + 1), ...made, ...out.slice(m)];
    notes.push({ after: e.after, upto: end, made: n });
  }
  return out.map((x, q) => ({ ...x, idx: q }));
}
