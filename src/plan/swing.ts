import type { Collision } from "../core/collision.ts";
import { HOOK_FLYING, HOOK_GRABBED, HOOK_IDLE } from "../core/characterCore.ts";
import { emptyInput } from "../core/types.ts";
import { FLAT_ALIVE, FLAT_FREEZE_LEFT, FLAT_HOOK_STATE, FLAT_HOOK_X, FLAT_HOOK_Y, FLAT_JUMPED, FLAT_POS_X, FLAT_POS_Y, FLAT_VEL_X, FLAT_VEL_Y, SimWorld } from "../core/world.ts";
import type { Course, Section } from "./goresCourse.ts";
import { HOOK_REACH_PX } from "./launch.ts";
import { MACRO_TICKS, THROW_DIRS, encodeMacro, fieldOf, goalReached, macroInput, replayProgram, teleportMove } from "./pathfind.ts";
import type { PathGoal, Route } from "./pathfind.ts";

const TILE = 32;
const HALF = 14;

export const SWING_SPAN_TILES = 160;

export const SWING_RUNUP_TILES = 96;

const CELL_PX = 12;
const CELL_V = 3;
const CELL_V_MAX = 31;

const THROWS = 6;

const FLIGHT_MIN_SPEED = 16;

const FLY_MAX = 260;
const RUN_MAX = 60;
const AIR_MAX = 120;
const FIRST_STEP = 8;

const FINE_LETGOES = 3000;

const HOP_STARTS = 24;
const HOP_BEAM = 12;
const HOP_MAX = 14;
const YIELD_TICKS = 50_000;

const SOUND_TICKS = 40;

const PASS_TOUCH_MAX = 120;
const PASS_AFTER_SLOTS = 50;

const ELITE_GAIN = Infinity;

const GRAVITY = 0.5;

const WALK_MAX = 80;

const ARCHIVE_SHARE = 0.6;

const VARIANT_SHARE = 0.2;

const BACK_FIELD = 40;

export const REHOOK_MIN_TILES = 3;

const ANCHOR_IDS = 255;

const DIR_X = Array.from({ length: THROW_DIRS }, (_, i) => Math.cos((i / THROW_DIRS) * 2 * Math.PI));
const DIR_Y = Array.from({ length: THROW_DIRS }, (_, i) => Math.sin((i / THROW_DIRS) * 2 * Math.PI));

export function holdingThrows(col: Collision, x: number, y: number, n: number): number[] {
  return holdingThrowsTo(col, x, y, n, -1);
}

function holdingThrowsTo(col: Collision, x: number, y: number, n: number, held: number): number[] {
  const W = col.width;
  const hx = held % W;
  const hy = Math.floor(held / W);
  const seen = new Set<number>();
  const angs: number[] = [];
  for (let a = 0; a < THROW_DIRS; a++) {
    for (let d = 8; d <= HOOK_REACH_PX; d += 4) {
      const px = x + DIR_X[a] * d;
      const py = y + DIR_Y[a] * d;
      if (px < 0 || py < 0 || px >= col.width * TILE || py >= col.height * TILE) break;
      if (!col.isSolid(px, py)) continue;
      const tile = Math.floor(py / TILE) * W + Math.floor(px / TILE);
      const far = held < 0 || Math.max(Math.abs((tile % W) - hx), Math.abs(Math.floor(tile / W) - hy)) >= REHOOK_MIN_TILES;
      if (far && !col.isNoHook(px, py) && !seen.has(tile)) {
        seen.add(tile);
        angs.push(a);
      }
      break;
    }
  }
  if (n <= 0 || angs.length <= n) return angs;
  return Array.from({ length: n }, (_, i) => angs[Math.floor(((i + 0.5) * angs.length) / n)]);
}

export function throwAnchoredAlong(col: Collision, path: readonly number[]): Uint8Array {
  const W = col.width;
  const out = new Uint8Array(path.length);
  for (let k = 0; k < path.length; k++) {
    const x = (path[k] % W) * TILE + TILE / 2;
    const y = Math.floor(path[k] / W) * TILE + TILE / 2;
    out[k] = holdingThrows(col, x, y, 1).length > 0 ? 1 : 0;
  }
  return out;
}

export function swingSpans(anchored: Uint8Array, along: ArrayLike<number>, minTiles = SWING_SPAN_TILES): [number, number][] {
  const out: [number, number][] = [];
  let k = 0;
  while (k < anchored.length) {
    if (anchored[k] === 1) {
      k++;
      continue;
    }
    const first = k;
    while (k + 1 < anchored.length && anchored[k + 1] === 0) k++;
    if (along[k] - along[first] >= minTiles) out.push([first, k]);
    k++;
  }
  return out;
}

export function swingCut(course: Pick<Course, "along" | "cuts" | "checks" | "path">, sections: readonly Section[], spans: readonly [number, number][], runup = SWING_RUNUP_TILES, ahead = 0, keep: readonly number[] = []): Section[] {
  let out = sections.map((s) => ({ ...s }));
  for (const [s0, s1] of spans) {
    let e = s1 + 1;
    if (e >= course.path.length) continue;
    const a = out.findIndex((s) => s.from < s0 && course.along[s0] - course.along[s.from] <= runup);
    let m = out.findIndex((s) => s.to >= e);
    if (a < 0 || m < 0 || a > m) continue;
    const n = Math.floor(ahead);
    if (n > 0) {
      m = Math.min(out.length - 1, m + n);
      e = out[m].to;
    }
    if (out.slice(a, m + 1).some((s) => s.tele === true)) continue;
    const from = out[a].from;
    if ([...(course.cuts ?? []), ...(course.checks ?? []), ...keep].some((c) => c > from && c < e)) continue;
    const swing: Section = { idx: 0, label: `${out[a].label}W`, from, to: e, tiles: course.along[e] - course.along[from], swing: s0 };
    const rest: Section[] = out[m].to === e ? [] : [{ ...out[m], from: e, tiles: course.along[out[m].to] - course.along[e] }];
    out = [...out.slice(0, a), swing, ...rest, ...out.slice(m + 1)];
  }
  return out.map((s, idx) => ({ ...s, idx }));
}

export const SWING_SEARCH_KEYS = ["eliteGain", "energy", "fineLedge", "ledge", "variants", "loops", "rehook", "letOrder", "flightMin", "order", "halfLet", "freeLet", "saveJump", "keepJump", "passJump", "passLoose"] as const;
export type SwingSearchOpts = Pick<SwingOpts, (typeof SWING_SEARCH_KEYS)[number]>;

export type SwingOpts = {

  budget: number;
  cells: number;

  before: number;

  toFinish: Float64Array;

  v: number;

  max: number;

  log?: (line: string) => void;

  probe?: (st: Float64Array, node: number, parent: number) => void;

  eliteGain?: number;

  energy?: boolean;

  fineLedge?: number;

  entryRank?: (st: Float64Array) => number;

  ledge?: boolean;

  variants?: number;

  loops?: number;

  rehook?: boolean;
  letOrder?: "field";
  flightMin?: number;

  order?: "goal";

  halfLet?: boolean;

  freeLet?: boolean;

  saveJump?: boolean;

  keepJump?: boolean;

  passJump?: boolean;

  passLoose?: boolean;
};

class NodeHeap {
  private ids = new Int32Array(1 << 12);
  private keys = new Float64Array(1 << 12);
  size = 0;
  push(id: number, key: number): void {
    if (this.size === this.ids.length) {
      const ids = new Int32Array(this.ids.length * 2);
      ids.set(this.ids);
      this.ids = ids;
      const keys = new Float64Array(this.keys.length * 2);
      keys.set(this.keys);
      this.keys = keys;
    }
    let i = this.size++;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!this.less(id, key, this.ids[up], this.keys[up])) break;
      this.ids[i] = this.ids[up];
      this.keys[i] = this.keys[up];
      i = up;
    }
    this.ids[i] = id;
    this.keys[i] = key;
  }
  pop(): number {
    const top = this.ids[0];
    const n = --this.size;
    if (n > 0) {
      const id = this.ids[n];
      const key = this.keys[n];
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && this.less(this.ids[r], this.keys[r], this.ids[l], this.keys[l]) ? r : l;
        if (!this.less(this.ids[c], this.keys[c], id, key)) break;
        this.ids[i] = this.ids[c];
        this.keys[i] = this.keys[c];
        i = c;
      }
      this.ids[i] = id;
      this.keys[i] = key;
    }
    return top;
  }
  private less(a: number, ka: number, b: number, kb: number): boolean {
    return ka < kb || (ka === kb && a < b);
  }
}

class StatePool {
  private chunks: Float64Array[] = [];
  private readonly per: number;
  private readonly S: number;
  constructor(S: number, chunkStates = 65536) {
    this.S = S;
    this.per = chunkStates;
  }
  set(i: number, src: Float64Array): void {
    const c = Math.floor(i / this.per);
    while (this.chunks.length <= c) this.chunks.push(new Float64Array(this.per * this.S));
    this.chunks[c].set(src.subarray(0, this.S), (i % this.per) * this.S);
  }
  view(i: number): Float64Array {
    const c = Math.floor(i / this.per);
    const o = (i % this.per) * this.S;
    return this.chunks[c].subarray(o, o + this.S);
  }
}

export function* swingGen(col: Collision, goal: PathGoal, start: Float64Array, o: SwingOpts): Generator<number, Route[], void> {
  const sim = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
  sim.addTee(0, { x: 0, y: 0 });
  const S = sim.flatStride;
  const W = col.width;
  const field = fieldOf(col, goal, o.v);
  const fieldAt = (x: number, y: number): number => {
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    if (tx < 0 || ty < 0 || tx >= W || ty >= col.height) return Infinity;
    return field[ty * W + tx];
  };
  const courseAt = (x: number, y: number): number => {
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    if (tx < 0 || ty < 0 || tx >= W || ty >= col.height) return Infinity;
    return o.toFinish[ty * W + tx];
  };
  const core = sim.coreOf(0);
  if (core === undefined) return [];
  const inp = emptyInput();
  let played = 0;
  let unyielded = 0;
  const yieldDue = (): number => {
    const n = played - unyielded;
    if (n < YIELD_TICKS) return 0;
    unyielded = played;
    return n;
  };

  let limit = o.budget;
  const over = (): boolean => played >= limit;
  const grounded = (): boolean => col.isSolidEither(core.pos.x + HALF, core.pos.x - HALF, core.pos.y + HALF + 5);

  const soundBuf = new Float64Array(S);
  const soundInp = emptyInput();

  let loose = false;
  const soundHere = (): boolean => {
    sim.saveFlat(0, soundBuf, 0, S);
    const along = core.vel.x >= 0 ? 1 : -1;
    let ok = false;
    for (const [dir, jump] of [[along, 0], [along, 1], [0, 0], [-along, 0]]) {
      sim.loadFlat(0, soundBuf, 0, S);
      sim.clearInputEdges(0);
      let alive = true;
      for (let t = 0; t < SOUND_TICKS && alive; t++) {
        const wasX = core.pos.x;
        const wasY = core.pos.y;
        const wasVx = core.vel.x;
        const wasVy = core.vel.y;
        soundInp.direction = dir;
        soundInp.jump = jump === 1 && t < 2 ? 1 : 0;
        soundInp.hook = 0;
        soundInp.targetX = 0;
        soundInp.targetY = -1;
        sim.setInput(0, soundInp);
        sim.step();
        played++;
        if (!sim.isAlive(0) || teleportMove(col, wasX, wasY, core.pos.x, core.pos.y, wasVx, wasVy, core.vel.x, core.vel.y)) alive = false;
      }
      if (alive) {
        ok = true;
        break;
      }
    }
    sim.loadFlat(0, soundBuf, 0, S);
    return ok;
  };

  let loopsLeft = 0;
  let edgeLoops = 0;

  let tracking = false;
  let reachMin = Infinity;

  const playEdge = (code: number, n: number): number => {
    const idle = core.hookState === HOOK_IDLE;
    for (let t = 0; t < n; t++) {
      const wasX = core.pos.x;
      const wasY = core.pos.y;
      const wasVx = core.vel.x;
      const wasVy = core.vel.y;
      sim.setInput(0, macroInput(code, t, idle, inp));
      sim.step();
      played++;
      if (!sim.isAlive(0)) return -1;
      if (teleportMove(col, wasX, wasY, core.pos.x, core.pos.y, wasVx, wasVy, core.vel.x, core.vel.y)) {
        if (edgeLoops >= loopsLeft) return -1;
        edgeLoops++;
      }
      if (goalReached(col, goal, core.pos.x, core.pos.y, core.vel.x, sim.freezeTicksOf(0) > 0, core.vel.y) && (loose || soundHere())) return t + 1;
      if (tracking) {
        const f = fieldAt(core.pos.x, core.pos.y);
        if (f < reachMin) reachMin = f;
      }
    }
    return 0;
  };

  const pool = new StatePool(S);
  let parent = new Int32Array(1 << 16);
  let codeOf = new Int32Array(1 << 16);
  let ticksOf = new Int16Array(1 << 16);
  let loopsOf = new Int8Array(1 << 16);
  let nodes = 0;
  const grow = (): void => {
    if (nodes < parent.length) return;
    const p = new Int32Array(parent.length * 2);
    p.set(parent);
    parent = p;
    const c = new Int32Array(codeOf.length * 2);
    c.set(codeOf);
    codeOf = c;
    const t = new Int16Array(ticksOf.length * 2);
    t.set(ticksOf);
    ticksOf = t;
    const l = new Int8Array(loopsOf.length * 2);
    l.set(loopsOf);
    loopsOf = l;
  };

  let fastest = new Map<number, number>();
  const fineLedge = Math.max(0, o.fineLedge ?? 0);
  const measure = (st: Float64Array): number => (o.energy === true ? (st[FLAT_VEL_X] * st[FLAT_VEL_X] + st[FLAT_VEL_Y] * st[FLAT_VEL_Y]) / 2 - GRAVITY * st[FLAT_POS_Y] : Math.hypot(st[FLAT_VEL_X], st[FLAT_VEL_Y]));
  const vb = (v: number): number => Math.max(-CELL_V_MAX, Math.min(CELL_V_MAX, Math.round(v / CELL_V))) + CELL_V_MAX;

  const rehook = o.rehook === true;
  const anchorIds = new Map<number, number>();
  const anchorOf = (st: Float64Array): number => {
    if (st[FLAT_HOOK_STATE] !== HOOK_GRABBED) return 0;
    const tile = Math.floor(st[FLAT_HOOK_Y] / TILE) * W + Math.floor(st[FLAT_HOOK_X] / TILE);
    let id = anchorIds.get(tile);
    if (id === undefined) {
      id = Math.min(ANCHOR_IDS, anchorIds.size + 1);
      anchorIds.set(tile, id);
    }
    return id;
  };
  const keyOf = (st: Float64Array, looped = false): number => (rehook ? cellOf(st, looped) * 256 + anchorOf(st) : cellOf(st, looped));

  const REHOOK_CELL = 16;
  const reach = Math.ceil(HOOK_REACH_PX / TILE) + 1;
  const hookableNear = new Map<number, number[]>();
  const rehookKept = new Map<number, number[]>();
  const rehookThrows = (x: number, y: number, held: number): number[] => {
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    let near = hookableNear.get(ty * W + tx);
    if (near === undefined) {
      near = [];
      for (let yy = Math.max(0, ty - reach); yy <= Math.min(col.height - 1, ty + reach); yy++) {
        for (let xx = Math.max(0, tx - reach); xx <= Math.min(W - 1, tx + reach); xx++) {
          const cx = xx * TILE + TILE / 2;
          const cy = yy * TILE + TILE / 2;
          if (col.isSolid(cx, cy) && !col.isNoHook(cx, cy)) near.push(yy * W + xx);
        }
      }
      hookableNear.set(ty * W + tx, near);
    }
    const hx = held % W;
    const hy = Math.floor(held / W);
    if (!near.some((t) => Math.max(Math.abs((t % W) - hx), Math.abs(Math.floor(t / W) - hy)) >= REHOOK_MIN_TILES)) return [];
    const cx = Math.floor(x / REHOOK_CELL);
    const cy = Math.floor(y / REHOOK_CELL);
    const k = (cx * 16384 + cy) * 1_048_576 + held;
    let angs = rehookKept.get(k);
    if (angs === undefined) {
      angs = holdingThrowsTo(col, cx * REHOOK_CELL + REHOOK_CELL / 2, cy * REHOOK_CELL + REHOOK_CELL / 2, THROWS, held);
      rehookKept.set(k, angs);
    }
    return angs;
  };
  const cellOf = (st: Float64Array, looped: boolean): number => {
    const hs = st[FLAT_HOOK_STATE];
    const rope = hs === HOOK_GRABBED ? 2 : hs === HOOK_FLYING ? 1 : 0;

    const x = st[FLAT_POS_X];
    const y = st[FLAT_POS_Y];
    const fine = fineLedge > 0 && rope === 2 && (col.isSolidEither(x + HALF, x - HALF, y + HALF + 5) || col.isSolidEither(x + HALF, x - HALF, y - HALF - 5));
    const px = fine ? fineLedge : CELL_PX;
    const fx = Math.max(0, Math.floor(x / px));
    const fy = Math.max(0, Math.floor(y / px));

    return ((((((fx * 16384 + fy) * 64 + vb(st[FLAT_VEL_X])) * 64 + vb(st[FLAT_VEL_Y])) * 2 + ((st[FLAT_JUMPED] & 2) !== 0 ? 1 : 0)) * 4 + rope) * 2 + (looped ? 1 : 0)) * 2 + (fine ? 1 : 0);
  };

  const open = o.order === "goal" && Math.floor(o.variants ?? 0) <= 0 ? new NodeHeap() : null;
  const add = (st: Float64Array, from: number, code: number, ticks = MACRO_TICKS, loops = 0): void => {
    grow();
    open?.push(nodes, fieldAt(st[FLAT_POS_X], st[FLAT_POS_Y]));
    pool.set(nodes, st);
    parent[nodes] = from;
    codeOf[nodes] = code;
    ticksOf[nodes] = ticks;
    loopsOf[nodes] = loops;
    o.probe?.(st, nodes, from);
    nodes++;
  };

  const chainOf = (i: number): { codes: number[]; edgeTicks: number[] } => {
    const codes: number[] = [];
    const edgeTicks: number[] = [];
    for (let j = i; j > 0; j = parent[j]) {
      codes.push(codeOf[j]);
      edgeTicks.push(ticksOf[j]);
    }
    return { codes: codes.reverse(), edgeTicks: edgeTicks.reverse() };
  };
  const scratch = new Float64Array(S);
  const startField = courseAt(start[FLAT_POS_X], start[FLAT_POS_Y]);

  const hits: { codes: number[]; edgeTicks: number[]; loose?: boolean }[] = [];
  fastest.set(keyOf(start), measure(start));
  add(start, -1, 0);
  let elites = 0;
  const eliteGain = o.eliteGain ?? ELITE_GAIN;
  const flightMin = o.flightMin ?? FLIGHT_MIN_SPEED;
  const halfLet = o.halfLet === true;
  const holds = [-1, 0, 1].flatMap((dir) => [0, 1].map((jump) => encodeMacro({ dir, jump, hook: 1, ang: 0 })));
  const frees = [-1, 0, 1].flatMap((dir) => [0, 1].map((jump) => encodeMacro({ dir, jump, hook: 0, ang: 0 })));

  const keepChild = (from: number, code: number, ticks: number): void => {
    sim.saveFlat(0, scratch, 0, S);

    const cf = courseAt(scratch[FLAT_POS_X], scratch[FLAT_POS_Y]);
    if (cf > o.before && cf > startField + BACK_FIELD) return;

    if (o.saveJump === true && cf > o.before && (scratch[FLAT_JUMPED] & 2) !== 0) return;

    if (o.keepJump === true && (scratch[FLAT_JUMPED] & 2) !== 0) return;
    const loops = loopsOf[from] + edgeLoops;
    const k = keyOf(scratch, loops > 0);
    const sp = measure(scratch);
    const was = fastest.get(k);
    if (was !== undefined && sp < was + eliteGain) return;
    if (was !== undefined) elites++;
    fastest.set(k, sp);
    add(scratch, from, code, ticks, loops);
  };

  const grow_ = function* (first: number, q0: number, end: number, entries: number[] | null, lets: number[]): Generator<number, number, void> {
    let qi = q0;
    let extra = first;
    let expanded = 0;
    while ((extra >= 0 || (open !== null ? open.size > 0 : qi < nodes)) && played < end && nodes < o.cells && hits.length === 0) {
      let at: number;
      if (extra >= 0) {
        at = extra;
        extra = -1;
      } else at = open !== null ? open.pop() : qi++;
      expanded++;
      const st = pool.view(at);
      const hs = st[FLAT_HOOK_STATE];
      let offer: number[];
      if (hs === HOOK_GRABBED) {
        const tap = o.freeLet === true || courseAt(st[FLAT_POS_X], st[FLAT_POS_Y]) > o.before;
        if (!tap) {
          if (entries !== null) {
            entries.push(at);
            continue;
          }

          if (Math.hypot(st[FLAT_VEL_X], st[FLAT_VEL_Y]) >= flightMin && fieldAt(st[FLAT_POS_X] + st[FLAT_VEL_X] * 4, st[FLAT_POS_Y] + st[FLAT_VEL_Y] * 4) < fieldAt(st[FLAT_POS_X], st[FLAT_POS_Y])) lets.push(at);
          offer = holds;

          if (rehook) {
            const held = Math.floor(st[FLAT_HOOK_Y] / TILE) * W + Math.floor(st[FLAT_HOOK_X] / TILE);
            const angs = rehookThrows(st[FLAT_POS_X], st[FLAT_POS_Y], held);
            if (angs.length > 0) offer = [...holds, ...angs.flatMap((ang) => [-1, 0, 1].map((dir) => encodeMacro({ dir, jump: 0, hook: 2, ang })))];
          }
        } else offer = [...holds, ...frees];
      } else if (hs === HOOK_FLYING) offer = [...holds, ...frees];
      else {
        offer = [...frees];
        for (const ang of holdingThrows(col, st[FLAT_POS_X], st[FLAT_POS_Y], THROWS)) for (const dir of [-1, 0, 1]) offer.push(encodeMacro({ dir, jump: 0, hook: 2, ang }));
      }
      loopsLeft = (o.loops ?? 0) - loopsOf[at];
      for (const code of offer) {
        sim.loadFlat(0, st, 0, S);
        sim.clearInputEdges(0);
        edgeLoops = 0;
        const r = playEdge(code, MACRO_TICKS);
        if (r < 0) continue;
        if (r > 0) {
          const ch = chainOf(at);
          hits.push({ codes: [...ch.codes, code], edgeTicks: [...ch.edgeTicks, MACRO_TICKS] });
          break;
        }
        keepChild(at, code, MACRO_TICKS);
      }

      if (hs === HOOK_GRABBED && o.ledge !== false && hits.length === 0) {
        sim.loadFlat(0, st, 0, S);
        if (grounded()) {
          for (const dir of [-1, 1]) {
            const code = encodeMacro({ dir, jump: 0, hook: 1, ang: 0 });
            sim.loadFlat(0, st, 0, S);
            sim.clearInputEdges(0);
            edgeLoops = 0;
            let t = 0;
            let r = 0;
            while (t < WALK_MAX) {
              r = playEdge(code, 2);
              t += 2;
              if (r !== 0 || !grounded()) break;
            }
            if (r < 0 || t >= WALK_MAX) continue;
            if (r > 0) {
              const ch = chainOf(at);
              hits.push({ codes: [...ch.codes, code], edgeTicks: [...ch.edgeTicks, t] });
              break;
            }
            if (t > MACRO_TICKS) keepChild(at, code, t);
          }
        }
      }
      const n = yieldDue();
      if (n > 0) yield n;
    }
    loopsLeft = 0;
    edgeLoops = 0;
    return expanded;
  };
  const describe = (lets: readonly number[]): string =>
    [...lets]
      .sort((a, b) => Math.hypot(pool.view(b)[FLAT_VEL_X], pool.view(b)[FLAT_VEL_Y]) - Math.hypot(pool.view(a)[FLAT_VEL_X], pool.view(a)[FLAT_VEL_Y]))
      .slice(0, 3)
      .map((i) => {
        const v = pool.view(i);
        return `(${(v[FLAT_POS_X] / TILE).toFixed(1)},${(v[FLAT_POS_Y] / TILE).toFixed(1)} v ${v[FLAT_VEL_X].toFixed(1)},${v[FLAT_VEL_Y].toFixed(1)})`;
      })
      .join(" ");

  type Flight = { from: number; slots: number[]; st: Float64Array; score: number; dir: number };
  const save = (): Float64Array => {
    const b = new Float64Array(S);
    sim.saveFlat(0, b, 0, S);
    return b;
  };

  const fly = (st: Float64Array, lead: readonly number[], code: number, max: number, land: boolean, keep: boolean): { slots: number; end: "max" | "land" | "dead" | "hit"; states: Float64Array[] } => {
    sim.loadFlat(0, st, 0, S);
    sim.clearInputEdges(0);
    let air = !grounded();
    const states: Float64Array[] = [];
    for (let k = 0; k < max; k++) {
      const r = playEdge(k < lead.length ? lead[k] : code, 2);
      if (r < 0) return { slots: k + 1, end: "dead", states };
      if (r > 0) return { slots: k + 1, end: "hit", states };
      if (keep) states.push(save());
      const g = grounded();
      if (land && air && g) return { slots: k + 1, end: "land", states };
      if (!g) air = true;
    }
    return { slots: max, end: "max", states };
  };
  const rep = (code: number, n: number): number[] => Array.from({ length: Math.max(0, n) }, () => code);

  const programOf = (i: number, slots: readonly number[]): { codes: number[]; edgeTicks: number[] } => {
    const chain = chainOf(i);
    const codes = [...chain.codes];
    const edgeTicks = [...chain.edgeTicks];
    let last = -1;
    for (const c of slots) {
      const jump = ((c >> 2) & 1) === 1;
      if (c === last && !jump) edgeTicks[edgeTicks.length - 1] += 2;
      else {
        codes.push(c);
        edgeTicks.push(2);
      }
      last = c;
    }
    return { codes, edgeTicks };
  };
  const SLOTS = FLY_MAX / 2;

  const firstLanding = (i: number, step = FIRST_STEP, held = 0): Flight | null => {
    const st0 = pool.view(i).slice();
    const dir = st0[FLAT_VEL_X] >= 0 ? 1 : -1;
    const run = encodeMacro({ dir, jump: 0, hook: 0, ang: 0 });
    const jmp = encodeMacro({ dir, jump: 1, hook: 0, ang: 0 });
    const hold = encodeMacro({ dir, jump: 0, hook: 1, ang: 0 });
    const lead = rep(hold, held);
    const seq = (n: number): number[] => Array.from({ length: n }, (_, k) => (k < lead.length ? lead[k] : run));
    let best: Flight | null = null;
    const base = fly(st0, lead, run, SLOTS, true, true);
    if (base.end === "hit") {
      hits.push(programOf(i, seq(base.slots)));
      return null;
    }
    if (base.end === "land") best = { from: i, slots: seq(base.slots), st: base.states[base.states.length - 1], score: Infinity, dir };
    if (best !== null) best.score = fieldAt(best.st[FLAT_POS_X], best.st[FLAT_POS_Y]);
    for (let a = lead.length; a < base.states.length; a += step / 2) {
      const from = a === 0 ? st0 : base.states[a - 1];
      if ((from[FLAT_JUMPED] & 2) !== 0) continue;
      const f = fly(from, [jmp], run, SLOTS, true, false);
      const slots = [...seq(a), jmp, ...rep(run, f.slots - 1)];
      if (f.end === "hit") {
        hits.push(programOf(i, slots));
        return null;
      }
      if (f.end !== "land") continue;
      const st = save();
      const score = fieldAt(st[FLAT_POS_X], st[FLAT_POS_Y]);
      if (best === null || score < best.score) best = { from: i, slots, st, score, dir };
    }
    return best;
  };

  const hopsFrom = function* (f0: Flight): Generator<number, void, void> {
    let beam: Flight[] = [f0];
    for (let hop = 0; hop < HOP_MAX && beam.length > 0 && hits.length === 0 && !over(); hop++) {
      const kids: Flight[] = [];
      const kidSeen = new Set<number>();
      const keep = (nd: Flight, slots: number[], st: Float64Array): void => {
        const k = keyOf(st);
        if (kidSeen.has(k)) return;
        kidSeen.add(k);
        kids.push({ from: nd.from, slots: [...nd.slots, ...slots], st, score: fieldAt(st[FLAT_POS_X], st[FLAT_POS_Y]), dir: nd.dir });
      };
      for (const nd of beam) {
        if (hits.length > 0 || over()) break;
        const run = encodeMacro({ dir: nd.dir, jump: 0, hook: 0, ang: 0 });
        const jmp = encodeMacro({ dir: nd.dir, jump: 1, hook: 0, ang: 0 });

        const ground: Float64Array[] = [nd.st];
        const walk = fly(nd.st, [], run, RUN_MAX / 2, false, true);
        for (const s of walk.states) {
          sim.loadFlat(0, s, 0, S);
          if (!grounded()) break;
          ground.push(s);
        }
        if (walk.end === "hit") {
          hits.push(programOf(nd.from, [...nd.slots, ...rep(run, walk.slots)]));
          break;
        }
        for (let d = 0; d < ground.length && hits.length === 0 && !over(); d++) {
          const up = fly(ground[d], [jmp], run, SLOTS, true, true);
          const lead = [...rep(run, d), jmp];
          if (up.end === "hit") {
            hits.push(programOf(nd.from, [...nd.slots, ...lead, ...rep(run, up.slots - 1)]));
            break;
          }
          if (up.end === "land") keep(nd, [...lead, ...rep(run, up.slots - 1)], up.states[up.states.length - 1]);
          for (let j = 1; j < up.states.length && j * 2 < AIR_MAX; j++) {
            const s = up.states[j - 1];
            if ((s[FLAT_JUMPED] & 2) !== 0) continue;
            const f = fly(s, [jmp], run, SLOTS, true, false);
            const slots = [...lead, ...rep(run, j - 1), jmp, ...rep(run, f.slots - 1)];
            if (f.end === "hit") {
              hits.push(programOf(nd.from, [...nd.slots, ...slots]));
              break;
            }
            if (f.end === "land") keep(nd, slots, save());
          }
          const n = yieldDue();
          if (n > 0) yield n;
        }
      }
      kids.sort((p, q) => p.score - q.score);
      beam = kids.slice(0, HOP_BEAM);
    }
  };

  const passDoor = o.passJump === true && goal.fieldOpen !== undefined ? goal.fieldOpen.door : -1;
  const pass = { flown: 0, touched: 0, even: 0, jumps: 0, alive: 0 };

  const touchOf = (from: Float64Array, pre: readonly number[], run: number, marks: Float64Array[]): number => {
    sim.loadFlat(0, from, 0, S);
    sim.clearInputEdges(0);
    if (!sim.switchActive(0, passDoor)) return -1;
    for (let t = 0; t < PASS_TOUCH_MAX; t++) {
      if (t % 2 === 0) marks.push(save());
      const k = t >> 1;

      if (playEdge(k < pre.length ? pre[k] : run, 1) !== 0) return -1;
      if (!sim.switchActive(0, passDoor)) return t;
    }
    return -1;
  };

  const passJumpFrom = (i: number, before: readonly number[], at: Float64Array, jmp: number, afters: readonly number[]): boolean => {
    for (const after of afters) {
      if (over()) return false;
      pass.jumps++;
      loose = o.passLoose === true;
      const f = fly(at, [jmp], after, PASS_AFTER_SLOTS, false, false);
      loose = false;
      if (f.end === "hit") {
        hits.push({ ...programOf(i, [...before, jmp, ...rep(after, f.slots - 1)]), ...(o.passLoose === true ? { loose: true } : {}) });
        return true;
      }
      if (f.end === "max") pass.alive++;
    }
    return false;
  };

  const passFlight = (i: number, held: number): void => {
    const st0 = pool.view(i).slice();
    if ((st0[FLAT_JUMPED] & 2) !== 0) return;
    pass.flown++;
    const dir = st0[FLAT_VEL_X] >= 0 ? 1 : -1;
    const run = encodeMacro({ dir, jump: 0, hook: 0, ang: 0 });
    const jmp = encodeMacro({ dir, jump: 1, hook: 0, ang: 0 });
    const hold = encodeMacro({ dir, jump: 0, hook: 1, ang: 0 });
    const afters = [run, encodeMacro({ dir: 0, jump: 0, hook: 0, ang: 0 })];
    const lead = rep(hold, held);
    const marks: Float64Array[] = [];
    const T = touchOf(st0, lead, run, marks);
    if (T < 0) return;
    pass.touched++;
    const base = (n: number): number[] => Array.from({ length: n }, (_, k) => (k < lead.length ? lead[k] : run));
    const kT = T >> 1;
    if (T % 2 !== 0 || kT < lead.length) return;
    pass.even++;
    passJumpFrom(i, base(kT), marks[kT], jmp, afters);
  };
  const passSaid = (): string => `pass flights ${pass.flown} (touched ${pass.touched}, ${pass.even} jumpable; ${pass.jumps} jumps, ${pass.alive} alive after)`;

  const flightsOf = function* (lets: number[], end: number): Generator<number, string, void> {
    const lands: Flight[] = [];
    const speed = (i: number): number => {
      const st = pool.view(i);
      return Math.hypot(st[FLAT_VEL_X], st[FLAT_VEL_Y]);
    };

    const rising = (i: number): number => (pool.view(i)[FLAT_VEL_Y] < 0 ? 1 : 0);

    const near = (i: number): number => fieldAt(pool.view(i)[FLAT_POS_X], pool.view(i)[FLAT_POS_Y]);
    if (o.letOrder === "field") lets.sort((a, b) => near(a) - near(b) || speed(b) - speed(a) || a - b);
    else lets.sort((a, b) => rising(b) - rising(a) || speed(b) - speed(a) || a - b);
    limit = end;

    if (passDoor >= 0) {
      const passEnd = played + (end - played) / 2;
      for (const i of lets) {
        if (over() || hits.length > 0 || played >= passEnd) break;
        passFlight(i, 0);
        if (halfLet && hits.length === 0) passFlight(i, 1);
        const n = yieldDue();
        if (n > 0) yield n;
      }
      if (hits.length > 0) {
        limit = o.budget;
        return `let-goes ${lets.length}, ${passSaid()}`;
      }
    }
    const landEnd = played + (end - played) / 2;

    const reach = new Map<number, number>();
    const fineEnd = landEnd;
    const fineLast = played + ((end - played) * 7) / 10;
    for (const i of lets) {
      if (over() || hits.length > 0 || played >= fineEnd) break;
      tracking = true;
      reachMin = Infinity;
      const f = firstLanding(i);

      const g = halfLet && hits.length === 0 ? firstLanding(i, FIRST_STEP, 1) : null;
      tracking = false;
      reach.set(i, reachMin);
      if (f !== null) lands.push(f);
      if (g !== null) lands.push(g);
      const n = yieldDue();
      if (n > 0) yield n;
    }
    for (const i of [...reach.keys()].sort((a, b) => (reach.get(a) as number) - (reach.get(b) as number) || a - b).slice(0, FINE_LETGOES)) {
      if (over() || hits.length > 0 || played >= fineLast) break;
      const f = firstLanding(i, 2);
      const g = halfLet && hits.length === 0 ? firstLanding(i, 2, 1) : null;
      if (g !== null) lands.push(g);
      if (f !== null) {

        const was = lands.findIndex((l) => l.from === i);
        if (was >= 0) lands[was] = f;
        else lands.push(f);
      }
      const n = yieldDue();
      if (n > 0) yield n;
    }
    lands.sort((p, q) => p.score - q.score);
    for (const f of lands.slice(0, HOP_STARTS)) {
      if (over() || hits.length > 0) break;
      yield* hopsFrom(f);
    }
    limit = o.budget;
    return `let-goes ${lets.length} (fastest ${describe(lets)}), ${passDoor >= 0 ? `${passSaid()}, ` : ""}landings ${lands.length}${lands.length > 0 ? ` best at (${(lands[0].st[FLAT_POS_X] / TILE).toFixed(1)},${(lands[0].st[FLAT_POS_Y] / TILE).toFixed(1)})` : ""}`;
  };
  const variants = Math.max(0, Math.floor(o.variants ?? 0));
  if (variants === 0) {

    const lets: number[] = [];
    const expanded = yield* grow_(-1, 0, o.budget * ARCHIVE_SHARE, null, lets);
    const archived = played;
    const line = hits.length === 0 ? yield* flightsOf(lets, o.budget) : "a hit in the archive";
    o.log?.(`swing: archive ${nodes} states (${fastest.size} cells, ${elites} faster elites), ${expanded} expanded, ${archived} ticks; ${line}; hits ${hits.length}, ${played} ticks`);
  } else {

    const entries: number[] = [];
    yield* grow_(-1, 0, o.budget * VARIANT_SHARE, entries, []);
    const front = nodes;
    const seenEntry = new Set<number>();
    const ranked: number[] = [];

    const rank = (i: number): number => (o.entryRank !== undefined ? o.entryRank(pool.view(i)) : ((pool.view(i)[FLAT_JUMPED] & 2) === 0 ? 1000 : 0) - Math.hypot(pool.view(i)[FLAT_VEL_X], pool.view(i)[FLAT_VEL_Y]));
    for (const i of [...entries].sort((a, b) => rank(b) - rank(a) || a - b)) {
      const st = pool.view(i);
      const k = (((Math.floor(st[FLAT_POS_X] / TILE) * 4096 + Math.floor(st[FLAT_POS_Y] / TILE)) * 32 + Math.round(st[FLAT_VEL_X] / 6) + 16) * 32 + Math.round(st[FLAT_VEL_Y] / 6) + 16) * 2 + ((st[FLAT_JUMPED] & 2) !== 0 ? 1 : 0);
      if (seenEntry.has(k)) continue;
      seenEntry.add(k);
      ranked.push(i);
    }
    const each = Math.max(1, Math.floor((o.budget - played) / Math.max(1, Math.min(variants, ranked.length))));
    let tried = 0;
    for (const e of ranked) {
      if (tried >= variants || over() || hits.length > 0) break;
      tried++;
      const p0 = played;
      nodes = front;
      fastest = new Map<number, number>();
      const lets: number[] = [];
      const expanded = yield* grow_(e, front, p0 + each * ARCHIVE_SHARE, null, lets);
      const line = hits.length === 0 ? yield* flightsOf(lets, Math.min(o.budget, p0 + each)) : "a hit in the archive";
      const v = pool.view(e);
      o.log?.(`swing: variant ${tried}/${ranked.length} entry (${(v[FLAT_POS_X] / TILE).toFixed(1)},${(v[FLAT_POS_Y] / TILE).toFixed(1)} v ${v[FLAT_VEL_X].toFixed(1)},${v[FLAT_VEL_Y].toFixed(1)}${(v[FLAT_JUMPED] & 2) === 0 ? " air jump" : ""}): ${nodes - front} states, ${expanded} expanded; ${line}; hits ${hits.length}, ${played - p0} ticks`);
    }
    o.log?.(`swing: ${entries.length} entries (${ranked.length} cells), ${tried} variants, hits ${hits.length}, ${played} ticks`);
  }
  if (played > unyielded) yield played - unyielded;

  const out: Route[] = [];
  for (const h of hits) {
    if (out.length >= o.max) break;
    const r = replayProgram(sim, start, h.codes, h.edgeTicks);
    let cut = -1;
    for (let t = 1; t <= r.ticks; t++) {
      const q = t * S;
      if (goalReached(col, goal, r.states[q + FLAT_POS_X], r.states[q + FLAT_POS_Y], r.states[q + FLAT_VEL_X], r.states[q + FLAT_FREEZE_LEFT] > 0, r.states[q + FLAT_VEL_Y]) && (h.loose === true ? r.states[q + FLAT_ALIVE] === 1 : (sim.loadFlat(0, r.states, q, S), soundHere()))) {
        cut = t;
        break;
      }
    }
    if (cut < 0) continue;
    let at = 0;
    const cc: number[] = [];
    const ce: number[] = [];
    for (let e = 0; e < h.codes.length && at < cut; e++) {
      cc.push(h.codes[e]);
      ce.push(Math.min(h.edgeTicks[e], cut - at));
      at += h.edgeTicks[e];
    }
    out.push({ ticks: cut, codes: cc, edgeTicks: ce, inputs: r.inputs.slice(0, cut), states: r.states.slice(0, (cut + 1) * S), stride: S, expanded: 0, nodes: 0, ms: 0, simTicks: played, freezes: 0 });
  }
  return out;
}
