import type { Collision } from "../core/collision.ts";
import { HOOK_FLYING, HOOK_GRABBED, HOOK_IDLE } from "../core/characterCore.ts";
import { TUNING } from "../core/tuning.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { hammerHit32, hammerStart32 } from "../core/world.ts";
import type { SimWorld } from "../core/world.ts";
import { HAMMER_PX, cargoRng, stopFloorAt } from "./cargoPlan.ts";
import { targetField } from "./carryCem.ts";
import type { TargetField } from "./carryCem.ts";
import { carrierStands } from "./carryCut.ts";
import type { LedgeRef } from "./carryCut.ts";
import { jointFlagsOf, loadJoint } from "./duoReplay.ts";

const TILE = 32;
const HALF = 14;
const FOOT = HALF + 5;
const REST_V = 0.05;
const REACH_PX = TUNING.hookLength - 4;

export const FLIGHT_TICKS = 110;
export const LAND_ROLL = 160;

export const PICK_COST = 0.5;
export const PICK_WIDE = 48;
export const PICK_NARROW = 3;

export const FAR_COST = 0.1;

export const TOW_PX = 250;
export const TOW_COST = 5;
export const TOW_JUMP_ROWS = 4;

export type LandMacro = { dur: number; dir: number; jump: number; hook: number; ang: number; hold: number; hammer: number; side: number };
export type LandOpts = {
  maxTicks: number;
  seed: number;
  timeLimitMs: number;
  clock: () => number;

  pairShare: number;

  rollout: number;

  maxCells: number;

  rejoin: boolean;

  tow: boolean;

  fineRest: boolean;

  fling: boolean;
  sling: boolean;
  exposed: boolean;

  anchor: TargetField | null;

  alone: boolean;

  slide: boolean;

  slideBox: readonly { x0: number; y0: number; x1: number; y1: number }[] | null;

  flying: boolean;

  reach: boolean;

  stands: TargetField | null;

  through: boolean;

  thaw: boolean;

  haul: boolean;

  glide: boolean;

  catchAim: boolean;

  cargoWay: { field: TargetField; weight: number; number?: number } | null;
};

const LANDOPT_RULES: { readonly [K in keyof LandOpts]?: { want: string; ok: (v: unknown) => boolean } } = {
  pairShare: { want: "a number over 0 and at most 1", ok: (v) => typeof v === "number" && v > 0 && v <= 1 },
  rollout: { want: "an integer of 1 or more", ok: (v) => typeof v === "number" && Number.isInteger(v) && v >= 1 },
  maxCells: { want: "an integer of 2 or more", ok: (v) => typeof v === "number" && Number.isInteger(v) && v >= 2 },
  rejoin: { want: "true or false", ok: (v) => typeof v === "boolean" },
  tow: { want: "true or false", ok: (v) => typeof v === "boolean" },
  fineRest: { want: "true or false", ok: (v) => typeof v === "boolean" },
  fling: { want: "true or false", ok: (v) => typeof v === "boolean" },
  sling: { want: "true or false", ok: (v) => typeof v === "boolean" },
  exposed: { want: "true or false", ok: (v) => typeof v === "boolean" },
  reach: { want: "true or false", ok: (v) => typeof v === "boolean" },
  through: { want: "true or false", ok: (v) => typeof v === "boolean" },
  thaw: { want: "true or false", ok: (v) => typeof v === "boolean" },
  haul: { want: "true or false", ok: (v) => typeof v === "boolean" },
  catchAim: { want: "true or false", ok: (v) => typeof v === "boolean" },
};
export const LANDOPT_KEYS: readonly string[] = Object.keys(LANDOPT_RULES);

export function landOptRefusal(k: string, v: unknown): string | null {
  const rule = Object.hasOwn(LANDOPT_RULES, k) ? LANDOPT_RULES[k as keyof LandOpts] : undefined;
  if (rule === undefined) return `${k}: not a landing option (${LANDOPT_KEYS.join(", ")})`;
  return rule.ok(v) ? null : `${k}: ${JSON.stringify(v)} is not ${rule.want}`;
}

export const THAW_WAIT = 320;
export const DEFAULT_LAND: LandOpts = { maxTicks: 20_000_000, seed: 1, timeLimitMs: Infinity, clock: () => performance.now(), pairShare: 0.6, rollout: 4, maxCells: 150_000, rejoin: true, tow: true, fineRest: false, fling: false, sling: false, exposed: false, anchor: null, alone: false, slide: false, slideBox: null, flying: false, reach: false, stands: null, through: false, thaw: false, haul: false, catchAim: false, glide: false, cargoWay: null };

export const CATCH_PX = 28;
export const CATCH_STEP = 0.01;
export const CATCH_TRIES = 40;

export const TRIG_GATE = 3;
export const FLING_V = 2;
export const FLING_COST = 0.5;
export const SLING_NEAR = 54;
export const SLING_V = 14.6;
export const SLING_SHARE = 0.15;

export const HAUL_SHARE = 0.3;
export const HAUL_CYCLE = 20;
export const HAUL_DEG = 15;

export const REFINE_D = 16;
export const REFINE_SLACK = 1;
export const REFINE_TRIES = 12;
export const REFINE_SHARE = 0.3;

export const CATCH_V = 9;

export const SLIDE_WEIGHT = 3;

export const FLY_FAR = 1;
export const FLY_VY: readonly number[] = [-8, 0, 8];

export const WAY_BOX = 60;

const BOX = { x: 28, y: 28 };
const NO_BOUNCE = { x: 0, y: 0 };
const roundAway = (v: number): number => (v >= 0 ? Math.floor(v + 0.5) : Math.ceil(v - 0.5));

export function flightOf(col: Collision, x: number, y: number, vx: number, vy: number, maxTicks: number, visit: ((x: number, y: number, vx: number, vy: number) => void) | null, hold = 0, airJumpY = NaN): { x: number; y: number; vx: number; vy: number; rest: boolean; dead: boolean; ticks: number } {
  const pos = { x, y };
  const vel = { x: vx, y: vy };
  let jumpLeft = !Number.isNaN(airJumpY);
  for (let t = 0; t < maxTicks; t++) {
    const grounded = col.isSolid(pos.x + HALF, pos.y + FOOT) || col.isSolid(pos.x - HALF, pos.y + FOOT);
    if (grounded && Math.abs(vel.x) < REST_V && Math.abs(vel.y) < REST_V && (hold === 0 || t > 0)) return { x: pos.x, y: pos.y, vx: vel.x, vy: vel.y, rest: true, dead: false, ticks: t };

    if (hold !== 0 && grounded && t > 0) return { x: pos.x, y: pos.y, vx: vel.x, vy: vel.y, rest: true, dead: false, ticks: t };
    vel.y += TUNING.gravity;
    if (hold === 0) vel.x *= grounded ? TUNING.groundFriction : TUNING.airFriction;
    else {
      const max = grounded ? TUNING.groundControlSpeed : TUNING.airControlSpeed;
      const acc = (grounded ? TUNING.groundControlAccel : TUNING.airControlAccel) * hold;

      if (acc < 0) {
        if (vel.x > -max) vel.x = Math.max(-max, vel.x + acc);
      } else if (vel.x < max) vel.x = Math.min(max, vel.x + acc);
      if (jumpLeft && vel.y > 0 && pos.y >= airJumpY) {
        vel.y = -TUNING.airJumpImpulse;
        jumpLeft = false;
      }
    }
    const sp = Math.hypot(vel.x, vel.y) * 50;
    const ramp = sp < TUNING.velrampStart ? 1 : 1 / Math.pow(TUNING.velrampCurvature, (sp - TUNING.velrampStart) / TUNING.velrampRange);
    vel.x *= ramp;
    col.moveBox(pos, vel, BOX, NO_BOUNCE);
    vel.x /= ramp;
    pos.x = roundAway(pos.x);
    pos.y = roundAway(pos.y);
    vel.x = roundAway(vel.x * 256) / 256;
    vel.y = roundAway(vel.y * 256) / 256;
    if (col.isDeath(pos.x, pos.y)) return { x: pos.x, y: pos.y, vx: vel.x, vy: vel.y, rest: false, dead: true, ticks: t + 1 };
    if (visit !== null && t % 2 === 1) visit(pos.x, pos.y, vel.x, vel.y);
  }
  return { x: pos.x, y: pos.y, vx: vel.x, vy: vel.y, rest: false, dead: false, ticks: maxTicks };
}

export function glideOf(col: Collision, x: number, y: number, vx: number, vy: number, dir: number, maxTicks: number, airJump = false, visit: ((x: number, y: number) => void) | null = null): { x: number; y: number; stuck: boolean } {
  const pos = { x, y };
  const vel = { x: vx, y: vy };
  let frozen = false;
  let jumpLeft = airJump;
  let hops = 0;
  const ground = (): boolean => col.isSolid(pos.x + HALF, pos.y + FOOT) || col.isSolid(pos.x - HALF, pos.y + FOOT);
  if (ground()) vel.y = -TUNING.groundJumpImpulse;
  for (let t = 0; t < maxTicks; t++) {
    let g = ground();
    if (g && t > 0 && !frozen && dir !== 0 && Math.abs(vel.x) >= GLIDE_RUN && hops < GLIDE_HOPS && vel.y >= 0) {
      vel.y = -TUNING.groundJumpImpulse;
      jumpLeft = true;
      hops++;
      g = false;
    } else if (g && t > 0) return { x: pos.x, y: pos.y, stuck: frozen && col.isFreeze(pos.x, pos.y) };
    vel.y += TUNING.gravity;
    if (frozen || dir === 0) vel.x *= g ? TUNING.groundFriction : TUNING.airFriction;
    else {
      const max = g ? TUNING.groundControlSpeed : TUNING.airControlSpeed;
      const acc = (g ? TUNING.groundControlAccel : TUNING.airControlAccel) * dir;
      if (acc < 0) {
        if (vel.x > -max) vel.x = Math.max(-max, vel.x + acc);
      } else if (vel.x < max) vel.x = Math.min(max, vel.x + acc);
    }
    if (jumpLeft && !frozen && !g && vel.y > 0 && col.isFreeze(pos.x + vel.x, pos.y + vel.y)) {
      vel.y = -TUNING.airJumpImpulse;
      jumpLeft = false;
    }
    const sp = Math.hypot(vel.x, vel.y) * 50;
    const ramp = sp < TUNING.velrampStart ? 1 : 1 / Math.pow(TUNING.velrampCurvature, (sp - TUNING.velrampStart) / TUNING.velrampRange);
    vel.x *= ramp;
    col.moveBox(pos, vel, BOX, NO_BOUNCE);
    vel.x /= ramp;
    if (col.isDeath(pos.x, pos.y) || col.isDeepFreeze(pos.x, pos.y)) return { x: pos.x, y: pos.y, stuck: true };
    if (col.isFreeze(pos.x, pos.y)) frozen = true;
    else if (col.isUnFreeze(pos.x, pos.y)) frozen = false;
    if (!frozen && visit !== null) visit(pos.x, pos.y);
  }
  return { x: pos.x, y: pos.y, stuck: frozen && col.isFreeze(pos.x, pos.y) };
}

export const GLIDE_TICKS = 160;
export const GLIDE_V = 4;
export const GLIDE_RUN = 10;
export const GLIDE_FAST = 13;
export const GLIDE_SPEED = 0.5;
export const GLIDE_HOPS = 2;

export const SET_BOX = 16;
export const SET_V = 2;
export const SET_VMAX = 24;

export const KICK_FAR = 2;

export function kickOf(dx: number, dy: number): [number, number] {
  const l = Math.hypot(dx, dy);
  const bx = l > 0 ? dx / l : 0;
  const by = (l > 0 ? dy / l : -1) - 1.1;
  const b = Math.hypot(bx, by);
  return [(bx / b) * 10, (by / b) * 10 - 1];
}

export class LandingSet {
  private readonly col: Collision;
  private readonly ledges: readonly LedgeRef[];
  private readonly memo = new Map<number, Float32Array | null>();
  private readonly n = (2 * SET_VMAX) / SET_V + 1;
  private readonly box: { x0: number; y0: number; x1: number; y1: number };

  cells = 0;
  flights = 0;
  constructor(col: Collision, ledges: readonly LedgeRef[]) {
    this.col = col;
    this.ledges = ledges;
    this.box = { x0: Math.min(...ledges.map((l) => l.x0)) - SET_BOX, x1: Math.max(...ledges.map((l) => l.x1)) + SET_BOX, y0: Math.min(...ledges.map((l) => l.row)) - SET_BOX, y1: Math.max(...ledges.map((l) => l.row)) + SET_BOX };
  }

  private table(tx: number, ty: number): Float32Array | null {
    const key = ty * this.col.width + tx;
    const had = this.memo.get(key);
    if (had !== undefined) return had;
    const { col, n } = this;
    const cx = tx * TILE + TILE / 2;
    const cy = ty * TILE + TILE / 2;
    let out: Float32Array | null = null;
    if (tx >= this.box.x0 && tx <= this.box.x1 && ty >= this.box.y0 && ty <= this.box.y1 && !col.isSolid(cx, cy)) {
      this.cells++;
      const hits: number[] = [];
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          this.flights++;
          const f = flightOf(col, cx, cy, -SET_VMAX + i * SET_V, -SET_VMAX + j * SET_V, FLIGHT_TICKS, null);
          if (f.rest && restsOnAny(col, this.ledges, f.x, f.y, 0, 0)) hits.push(i * n + j);
        }
      }
      if (hits.length > 0) {
        out = new Float32Array(n * n);
        for (let i = 0; i < n; i++) {
          for (let j = 0; j < n; j++) {
            let d = Infinity;
            for (const h of hits) d = Math.min(d, Math.hypot(Math.floor(h / n) - i, (h % n) - j));
            out[i * n + j] = d * SET_V;
          }
        }
      }
    }
    this.memo.set(key, out);
    return out;
  }

  inBox(x: number, y: number): boolean {
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    return tx >= this.box.x0 && tx <= this.box.x1 && ty >= this.box.y0 && ty <= this.box.y1;
  }

  dist(x: number, y: number, vx: number, vy: number): number {
    const t = this.table(Math.floor(x / TILE), Math.floor(y / TILE));
    if (t === null) return Infinity;
    const { n } = this;
    const fi = (vx + SET_VMAX) / SET_V;
    const fj = (vy + SET_VMAX) / SET_V;
    const i = Math.max(0, Math.min(n - 1, Math.round(fi)));
    const j = Math.max(0, Math.min(n - 1, Math.round(fj)));
    return t[i * n + j] + Math.hypot(Math.max(0, Math.abs(fi - (n - 1) / 2) - (n - 1) / 2), Math.max(0, Math.abs(fj - (n - 1) / 2) - (n - 1) / 2)) * SET_V;
  }

  lands(x: number, y: number, vx: number, vy: number): boolean {
    const f = flightOf(this.col, x, y, vx, vy, FLIGHT_TICKS, null);
    return f.rest && restsOnAny(this.col, this.ledges, f.x, f.y, 0, 0);
  }
}

export function restsOnAny(col: Collision, ledges: readonly LedgeRef[], x: number, y: number, vx: number, vy: number): boolean {
  if (Math.abs(vx) >= REST_V || Math.abs(vy) >= REST_V) return false;
  const ground = col.isSolid(x + HALF, y + FOOT) || col.isSolid(x - HALF, y + FOOT);
  if (!ground && !ledges.some((l) => l.stop === true)) return false;
  const row = Math.floor((y + FOOT) / TILE) - 1;
  for (const l of ledges) if (l.row === row && x >= l.x0 * TILE - HALF && x < (l.x1 + 1) * TILE + HALF && (ground || (l.stop === true && stopFloorAt(col, x, y)))) return true;
  return false;
}

export function randomMacro(rng: () => number, solo: boolean, aim: number, last: LandMacro | null, tow = 0, canJump = false, sling = NaN, target = 0, anchor = false, haul = false): LandMacro {

  if (haul && !solo) return { dur: HAUL_CYCLE * (1 + Math.floor(rng() * 3)), dir: Math.floor(rng() * 3) - 1, jump: canJump && rng() < 0.2 ? 1 : 0, hook: 5, ang: 0, hold: 0.3 + 0.4 * rng(), hammer: 0, side: 0 };

  if (!Number.isNaN(sling) && target !== 0) return { dur: 20 + 2 * Math.floor(rng() * 21), dir: target, jump: 0, hook: 4, ang: sling, hold: 1, hammer: 0, side: 0 };

  if (tow !== 0 && rng() < 0.5) {
    const j = rng();
    return { dur: 8 + 2 * Math.floor(rng() * 27), dir: tow, jump: !canJump || j < 0.4 ? 0 : j < 0.75 ? 1 : 2, hook: 1, ang: 0, hold: 1, hammer: rng() < 0.5 ? 2 : 0, side: tow };
  }
  const dur = rng() < 0.6 ? 4 + 2 * Math.floor(rng() * 7) : 18 + 2 * Math.floor(rng() * 22);

  const same = last !== null && rng() < 0.5;
  const dir = same ? last.dir : Math.floor(rng() * 3) - 1;
  const j = rng();
  const jump = j < 0.62 ? 0 : j < 0.87 ? 1 : 2;
  let hook: number;
  const h = rng();
  if (solo && !anchor) hook = h < 0.3 ? 0 : h < 0.65 ? 2 : 3;
  else hook = h < 0.2 ? 0 : h < 0.5 ? 1 : h < 0.75 ? 2 : 3;
  if (same && last.hook !== 0 && !(solo && !anchor && last.hook === 1)) hook = last.hook === 2 && rng() < 0.5 ? 3 : last.hook;
  if (hook === 2 && Number.isNaN(aim)) hook = solo && !anchor ? 3 : 1;
  const hm = rng();
  const hammer = solo ? 0 : hm < 0.55 ? 0 : hm < 0.75 ? 1 : 2;
  return { dur, dir, jump, hook, ang: Number.isNaN(aim) ? 0 : aim, hold: rng() < 0.5 ? 1 : 0.25 + 0.75 * rng(), hammer, side: hammer !== 0 && rng() < 0.5 ? (rng() < 0.5 ? -1 : 1) : 0 };
}

export function anchorAimOf(col: Collision, rng: () => number, x: number, y: number, tries = 5, through = false): number {
  const reach = TUNING.hookLength;
  for (let k = 0; k < tries; k++) {
    const a = rng() < 0.67 ? (rng() - 0.5) * Math.PI : (rng() - 0.5) * 2 * Math.PI;
    const dx = Math.sin(a);
    const dy = -Math.cos(a);
    if (through) {
      if (hookThroughAnswers(col, x, y, dx, dy)) return a;
      continue;
    }
    for (let d = 12; d <= reach; d += 8) {
      const px = x + dx * d;
      const py = y + dy * d;
      if (col.isSolid(px, py)) {
        if (!col.isNoHook(px, py) && d > 40) return a;
        break;
      }
    }
  }
  return NaN;
}

const EXPOSED_BUCKET = 16;
const exposedMemo = new WeakMap<Collision, Map<number, number[]>>();
function exposedIn(col: Collision, bx: number, by: number): number[] {
  let m = exposedMemo.get(col);
  if (m === undefined) {
    m = new Map();
    exposedMemo.set(col, m);
  }
  const key = by * Math.ceil(col.width / EXPOSED_BUCKET) + bx;
  const had = m.get(key);
  if (had !== undefined) return had;
  const out: number[] = [];
  const solid = (x: number, y: number): boolean => x < 0 || y < 0 || x >= col.width || y >= col.height || col.isSolid(x * TILE + TILE / 2, y * TILE + TILE / 2);
  for (let y = by * EXPOSED_BUCKET; y < Math.min(col.height, (by + 1) * EXPOSED_BUCKET); y++) {
    for (let x = bx * EXPOSED_BUCKET; x < Math.min(col.width, (bx + 1) * EXPOSED_BUCKET); x++) {
      if (!solid(x, y) || col.isNoHook(x * TILE + TILE / 2, y * TILE + TILE / 2)) continue;
      if (!solid(x - 1, y) || !solid(x + 1, y) || !solid(x, y - 1) || !solid(x, y + 1)) out.push(y * col.width + x);
    }
  }
  m.set(key, out);
  return out;
}

export function hookThroughAnswers(col: Collision, x: number, y: number, dx: number, dy: number): boolean {
  const reach = TUNING.hookLength;
  const hit = col.intersectLineHook({ x, y }, { x: x + dx * reach, y: y + dy * reach });
  return hit.collision !== 0 && !col.isNoHook(hit.outPos.x, hit.outPos.y) && Math.hypot(hit.outPos.x - x, hit.outPos.y - y) > 40;
}

export function haulAimOf(col: Collision, x: number, y: number, dir = 0): number {
  const reach = TUNING.hookLength;
  let best = NaN;
  let top = Infinity;
  const n = Math.round(90 / HAUL_DEG);
  for (let k = -n; k <= n; k++) {
    const a = ((dir < 0 ? -k : k) * HAUL_DEG * Math.PI) / 180;
    const dx = Math.sin(a);
    const dy = -Math.cos(a);
    const hit = col.intersectLineHook({ x, y }, { x: x + dx * reach, y: y + dy * reach });
    if (hit.collision === 0 || col.isNoHook(hit.outPos.x, hit.outPos.y) || Math.hypot(hit.outPos.x - x, hit.outPos.y - y) <= 40) continue;
    if (hit.outPos.y < top - 0.5) {
      top = hit.outPos.y;
      best = a;
    }
  }
  return best;
}

export function catchAimOf(col: Collision, x: number, y: number, ax: number, ay: number, cx: number, cy: number): [number, number] | null {
  const reach = TUNING.hookLength;
  const passes = (a: number): boolean => {
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const hit = col.intersectLineHook({ x, y }, { x: x + dx * reach, y: y + dy * reach });
    const ex = hit.collision !== 0 ? hit.outPos.x : x + dx * reach;
    const ey = hit.collision !== 0 ? hit.outPos.y : y + dy * reach;
    const vx = ex - x;
    const vy = ey - y;
    const l2 = vx * vx + vy * vy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((cx - x) * vx + (cy - y) * vy) / l2)) : 0;
    return Math.hypot(x + vx * t - cx, y + vy * t - cy) < CATCH_PX;
  };
  const a0 = Math.atan2(ay - y, ax - x);
  for (let k = 0; k <= CATCH_TRIES; k++) {
    for (const a of k === 0 ? [a0] : [a0 + k * CATCH_STEP, a0 - k * CATCH_STEP]) {
      if (!passes(a)) continue;
      const tx = Math.round(Math.cos(a) * 256) + 0;
      const ty = Math.round(Math.sin(a) * 256) + 0;
      return tx === 0 && ty === 0 ? [0, -1] : [tx, ty];
    }
  }
  return null;
}

export function exposedAimOf(col: Collision, rng: () => number, x: number, y: number, dir = 0, tries = 6, through = false): number {
  const reach = TUNING.hookLength;
  const near: number[] = [];
  const ahead: number[] = [];
  const B = EXPOSED_BUCKET * TILE;
  for (let by = Math.max(0, Math.floor((y - reach) / B)); by <= Math.floor((y + reach) / B); by++) {
    for (let bx = Math.max(0, Math.floor((x - reach) / B)); bx <= Math.floor((x + reach) / B); bx++) {
      for (const t of exposedIn(col, bx, by)) {
        const cx = (t % col.width) * TILE + TILE / 2;
        const cy = Math.floor(t / col.width) * TILE + TILE / 2;
        if (Math.hypot(cx - x, cy - y) > reach) continue;
        near.push(t);
        if (dir !== 0 && (cx - x) * dir > 0) ahead.push(t);
      }
    }
  }
  const pool = ahead.length > 0 ? ahead : near;
  for (let k = 0; k < tries && pool.length > 0; k++) {
    const t = pool[Math.floor(rng() * pool.length)];
    const px = (t % col.width) * TILE + TILE / 2 + (rng() - 0.5) * 28;
    const py = Math.floor(t / col.width) * TILE + TILE / 2 + (rng() - 0.5) * 28;
    const a = Math.atan2(px - x, -(py - y));
    const dx = Math.sin(a);
    const dy = -Math.cos(a);
    if (through) {
      if (hookThroughAnswers(col, x, y, dx, dy)) return a;
      continue;
    }
    for (let d = 12; d <= reach; d += 4) {
      const qx = x + dx * d;
      const qy = y + dy * d;
      if (col.isSolid(qx, qy)) {
        if (!col.isNoHook(qx, qy) && d > 40) return a;
        break;
      }
    }
  }
  return NaN;
}

export type FlingTrig = { lands: (x: number, y: number, vx: number, vy: number) => boolean; near: (x: number, y: number, vx: number, vy: number) => number };

export function varyMacro(rng: () => number, m: LandMacro): LandMacro {
  const dur = Math.max(4, Math.min(64, m.dur + 2 * (Math.floor(rng() * 9) - 4)));
  const hook = m.hook === 5 || m.hook === 4 || m.hook === 2 || rng() < 0.7 ? m.hook : [0, 1, 3][Math.floor(rng() * 3)];
  return {
    dur,
    dir: rng() < 0.8 ? m.dir : Math.floor(rng() * 3) - 1,
    jump: rng() < 0.5 ? m.jump : Math.floor(rng() * 3),
    hook,
    ang: m.ang,
    hold: rng() < 0.5 ? m.hold : rng() < 0.5 ? 1 : 0.3 + 0.7 * rng(),
    hammer: rng() < 0.6 ? m.hammer : rng() < 0.5 ? 0 : 2,
    side: rng() < 0.6 ? m.side : Math.floor(rng() * 3) - 1,
  };
}

export function reaches(from: { x: number; y: number }, to: { x: number; y: number }): boolean {
  let tx = Math.round(to.x - from.x) + 0;
  let ty = Math.round(to.y - from.y) + 0;
  if (tx === 0 && ty === 0) ty = -1;
  return hammerHit32(hammerStart32(from, tx, ty), from, to, { x: 0, y: 0 }, 0, TUNING.hammerStrength) !== null;
}

export function playMacro(w: SimWorld, pair: { cargo: 0 | 1; carrier: 0 | 1 }, m: LandMacro, solo: boolean, tape: PlayerInput[], trig: FlingTrig | null = null, anchor = false, reach = false, catchAim = false, mayDie: (() => boolean) | null = null): boolean {
  const { cargo, carrier } = pair;
  const cc = w.coreOf(carrier)!;
  const cg = w.coreOf(cargo)!;
  const idle = emptyInput();
  const held0 = cc.hookState !== HOOK_IDLE;
  const onCargo0 = cc.hookState === HOOK_GRABBED && cc.hookedPlayer === cargo;
  const hook = solo && !anchor && m.hook === 1 ? 0 : m.hook;

  const slingKeeps = hook === 4 && cc.hookState === HOOK_GRABBED && cc.hookedPlayer < 0;

  const fresh = hook === 2 || (hook === 4 && !slingKeeps) || (hook === 1 && !onCargo0);
  const gap = fresh && held0 ? 2 : 0;
  const hold = Math.max(2, 2 * Math.round((m.hold * m.dur) / 2));
  const mid = 2 * Math.floor(m.dur / 4);
  let swungAt = -1;
  let letGo = false;

  let flung = -1;
  let flingFire = false;
  let slung = -1;

  let haulAim = NaN;
  let inp: PlayerInput = idle;

  for (let t = 0; t < m.dur || (flung >= 0 && t <= flung + 3); t++) {
    if (t % 2 === 0) {
      const x: PlayerInput = { ...idle, wantedWeapon: 1 };
      const toCargo = (): void => {
        x.targetX = Math.round(cg.pos.x - cc.pos.x) + 0;
        x.targetY = Math.round(cg.pos.y - cc.pos.y) + 0;
        if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
      };
      toCargo();
      x.direction = m.dir;
      if (flung < 0 && trig !== null && !solo && w.freezeTicksOf(carrier) === 0) {
        if (trig.near(cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y) <= TRIG_GATE && trig.lands(cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y)) flung = t;
        else if (w.reloadOf(carrier) === 0 && (reach ? reaches(cc.pos, cg.pos) : Math.hypot(cg.pos.x - cc.pos.x, cg.pos.y - cc.pos.y) < HAMMER_PX)) {
          const start = hammerStart32(cc.pos, x.targetX, x.targetY);
          for (const pre of [false, true]) {
            const v = pre ? { x: cg.vel.x * TUNING.airFriction, y: cg.vel.y + TUNING.gravity } : cg.vel;
            const k = hammerHit32(start, cc.pos, cg.pos, v, 0, TUNING.hammerStrength);
            if (k === null) continue;

            const fx = pre ? k.x / TUNING.airFriction : k.x;
            const fy = pre ? k.y - TUNING.gravity : k.y;
            if (trig.near(cg.pos.x, cg.pos.y, fx, fy) <= TRIG_GATE && trig.lands(cg.pos.x, cg.pos.y, fx, fy)) {
              flung = t;
              flingFire = true;
              break;
            }
          }
        }
      }
      if (flung >= 0) {

        x.fire = flingFire && t < flung + 2 ? 1 : 0;
        inp = x;
      } else {
        x.jump = hook !== 4 && ((m.jump === 1 && t < 2) || (m.jump === 2 && t >= mid && t < mid + 2)) ? 1 : 0;
        if (hook === 3) {

          if (held0 && (cc.hookState === HOOK_GRABBED || cc.hookState === HOOK_FLYING) && !(solo && !anchor && cc.hookedPlayer === cargo)) x.hook = 1;
        } else if (hook === 4) {

          if (slung < 0 && t >= gap) {
            const onTile = cc.hookState === HOOK_GRABBED && cc.hookedPlayer < 0;
            if (onTile && (Math.hypot(cc.hookPos.x - cc.pos.x, cc.hookPos.y - cc.pos.y) < SLING_NEAR || cc.vel.x * m.dir >= SLING_V)) slung = t;
            else if (t >= gap + 4 && !onTile && cc.hookState !== HOOK_FLYING) slung = t;
          }
          if (slung < 0 && t >= gap) {
            x.hook = 1;
            if (!slingKeeps) {
              x.targetX = Math.round(Math.sin(m.ang) * 256) + 0;
              x.targetY = Math.round(-Math.cos(m.ang) * 256) + 0;
              if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
            }
          }
          if (slung >= 0 && t < slung + 2) x.jump = 1;
        } else if (hook === 5) {

          const ct = t % HAUL_CYCLE;
          const tileT = Math.max(4, Math.min(HAUL_CYCLE - 4, 2 * Math.round((m.hold * HAUL_CYCLE) / 2)));
          if (ct === 2) haulAim = haulAimOf(w.collision, cc.pos.x, cc.pos.y, m.dir);
          if (ct >= 2 && ct < tileT && !Number.isNaN(haulAim)) {
            x.hook = 1;
            if (cc.hookState === HOOK_IDLE || ct === 2) {
              x.targetX = Math.round(Math.sin(haulAim) * 256) + 0;
              x.targetY = Math.round(-Math.cos(haulAim) * 256) + 0;
              if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
            }
          } else if (ct >= tileT + 2) {
            x.hook = 1;
            if (cc.hookState === HOOK_IDLE || ct === tileT + 2) {
              const lead = Math.hypot(cg.pos.x - cc.pos.x, cg.pos.y - cc.pos.y) / TUNING.hookFireSpeed;
              x.targetX = Math.round(cg.pos.x + cg.vel.x * lead - cc.pos.x) + 0;
              x.targetY = Math.round(cg.pos.y + cg.vel.y * lead - cc.pos.y) + 0;
              if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
            }
          }
        } else if ((hook === 1 || hook === 2) && t >= gap && t < gap + hold) {
          x.hook = 1;
          if (hook === 1 && cc.hookState === HOOK_IDLE) {

            const lead = Math.hypot(cg.pos.x - cc.pos.x, cg.pos.y - cc.pos.y) / TUNING.hookFireSpeed;
            x.targetX = Math.round(cg.pos.x + cg.vel.x * lead - cc.pos.x) + 0;
            x.targetY = Math.round(cg.pos.y + cg.vel.y * lead - cc.pos.y) + 0;
            if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;

            if (catchAim) {
              const c = catchAimOf(w.collision, cc.pos.x, cc.pos.y, cc.pos.x + x.targetX, cc.pos.y + x.targetY, cg.pos.x, cg.pos.y);
              if (c !== null) {
                x.targetX = c[0];
                x.targetY = c[1];
              }
            }
          }
          if (hook === 2) {
            x.targetX = Math.round(Math.sin(m.ang) * 256) + 0;
            x.targetY = Math.round(-Math.cos(m.ang) * 256) + 0;
            if (x.targetX === 0 && x.targetY === 0) x.targetY = -1;
          }
        }
        if (letGo) x.hook = 0;
        if (!solo && m.hammer !== 0 && swungAt < 0 && t <= m.dur - 4 && w.reloadOf(carrier) === 0 && w.freezeTicksOf(carrier) === 0 && (reach ? reaches(cc.pos, cg.pos) : Math.hypot(cg.pos.x - cc.pos.x, cg.pos.y - cc.pos.y) < HAMMER_PX) && (cg.pos.x - cc.pos.x) * m.side >= 0) {
          swungAt = t;
          if (m.hammer === 2) letGo = true;
        }
        if (swungAt >= 0 && t < swungAt + 2) {
          toCargo();
          x.fire = 1;
          if (letGo) x.hook = 0;
        }
        inp = x;
      }
    }
    tape.push(inp);
    w.setInput(carrier, inp);
    w.setInput(cargo, idle);
    const dieOk = mayDie !== null && mayDie();
    w.step();
    if ((!w.isAlive(0) || !w.isAlive(1)) && !(dieOk && w.isAlive(carrier))) return false;
    if (flung >= 0 && t === flung + 3) return true;
  }
  return true;
}

type Node = { J: Float64Array; flags: number; parent: Node | null; seg: PlayerInput[]; ticks: number; s: number; n: number; idx: number; last: LandMacro | null };

export type LandCounters = { simTicks: number; plays: number; picks: number; cells: number; checks: number; died: number; pairTicks: number; landedAt: number; best: number; bestCargo: [number, number] | null; bestFlight: number; flightFrom: [number, number] | null; soloBest: number; bestCarrier: [number, number] | null; flings: number; slings: number; setCells: number; setFlights: number; bestKick: number; kickFrom: [number, number, number, number] | null; refines: number; refineTicks: number };
export type LandResult = {
  found: { tapes: [PlayerInput[], PlayerInput[]]; ticks: number } | null;

  landed: { ticks: number; cargo: [number, number]; carrier: [number, number]; tape: PlayerInput[]; end: Float64Array; flags: number } | null;
  counters: LandCounters;

  nearest: PlayerInput[] | null;
};

export function landCarry(col: Collision, w: SimWorld, J: Float64Array, flags: number, pair: { cargo: 0 | 1; carrier: 0 | 1 }, ledges: readonly LedgeRef[], field: TargetField, done: (st: Float64Array, S: number) => boolean, opts: Partial<LandOpts> = {}): LandResult {
  const o: LandOpts = { ...DEFAULT_LAND, ...opts };
  const S = w.flatStride;
  const { cargo, carrier } = pair;
  const cc = w.coreOf(carrier)!;
  const cg = w.coreOf(cargo)!;
  const rng = cargoRng(o.seed);
  const t0 = o.clock();
  const idle = emptyInput();
  const counters: LandCounters = { simTicks: 0, plays: 0, picks: 0, cells: 0, checks: 0, died: 0, pairTicks: 0, landedAt: -1, best: Infinity, bestCargo: null, bestFlight: Infinity, flightFrom: null, soloBest: Infinity, bestCarrier: null, flings: 0, slings: 0, setCells: 0, setFlights: 0, bestKick: Infinity, kickFrom: null, refines: 0, refineTicks: 0 };

  const set = o.fling ? new LandingSet(col, ledges) : null;
  let nearest: PlayerInput[] | null = null;
  const trig: FlingTrig | null =
    set === null
      ? null
      : {
          lands: (x, y, vx, vy) => {
            const r = set.lands(x, y, vx, vy);
            if (r) counters.flings++;
            return r;
          },
          near: (x, y, vx, vy) => set.dist(x, y, vx, vy),
        };
  const fieldAt = (x: number, y: number): number => {
    const f = field.at(x, y);
    return Number.isFinite(f) ? f : 999;
  };
  const grounded = (c: { pos: { x: number; y: number } }): boolean => col.isSolid(c.pos.x + HALF, c.pos.y + FOOT) || col.isSolid(c.pos.x - HALF, c.pos.y + FOOT);
  const cargoOnTarget = (): boolean => restsOnAny(col, ledges, cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y);
  const save = (): Float64Array => {
    const st = new Float64Array(2 * S);
    w.saveFlat(0, st, 0, S);
    w.saveFlat(1, st, S, S);
    return st;
  };
  const tapeOf = (n: Node): PlayerInput[] => {
    const segs: PlayerInput[][] = [];
    for (let x: Node | null = n; x !== null; x = x.parent) segs.push(x.seg);
    const out: PlayerInput[] = [];
    for (let i = segs.length - 1; i >= 0; i--) for (const p of segs[i]) out.push(p);
    return out;
  };
  const bucket = (v: number, edges: readonly number[]): number => {
    let b = 0;
    while (b < edges.length && v >= edges[b]) b++;
    return b;
  };
  const out = (found: LandResult["found"], landed: LandResult["landed"]): LandResult => {
    if (set !== null) {
      counters.setCells = set.cells;
      counters.setFlights = set.flights;
    }
    return { found, landed, counters, nearest };
  };
  const spent = (): boolean => counters.simTicks >= o.maxTicks || o.clock() - t0 > o.timeLimitMs;

  const way = o.cargoWay;
  const sacNo = way === null ? undefined : way.number;
  const sacOn = (): boolean => sacNo === undefined || (w.doorStatusOf(carrier)?.[sacNo] ?? 1) !== 0;
  const mayDie = sacNo === undefined ? null : (): boolean => !sacOn();

  const wayCargo = (): number => {
    if (way === null) return 0;
    const fa = (x: number, y: number): number => {
      const v = way.field.at(x, y);
      return Number.isFinite(v) ? v : 999;
    };
    if (cc.hookState === HOOK_GRABBED && cc.hookedPlayer === cargo) return fa(cg.pos.x, cg.pos.y);
    let hit = false;
    const f = flightOf(col, cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y, FLIGHT_TICKS, (x, y) => {
      if (sacNo !== undefined && way.field.at(x, y) === 0) hit = true;
    });
    return hit ? 0 : fa(f.x, f.y);
  };

  const standsMemo = new Map<number, TargetField | null>();
  const wayStands = (): number => {
    const tx = Math.floor(cg.pos.x / TILE);
    const ty = Math.floor(cg.pos.y / TILE);
    const key = ty * col.width + tx;
    let f = standsMemo.get(key);
    if (f === undefined) {
      const box = { x0: tx - WAY_BOX, y0: ty - WAY_BOX, x1: tx + WAY_BOX, y1: ty + WAY_BOX };
      const tiles = [...carrierStands(col, { row: ty, x0: tx, x1: tx }, box)].map((i) => ({ tx: i % col.width, ty: Math.floor(i / col.width) }));
      f = tiles.length === 0 ? null : targetField(col, tiles, box, undefined, true, true, true);
      standsMemo.set(key, f);
    }
    const v = f === null ? Infinity : f.at(cc.pos.x, cc.pos.y);
    return Number.isFinite(v) ? v : 999;
  };

  const anchorMode = o.anchor !== null;
  const carrierAt = (x: number, y: number): number => {
    const f = (o.anchor ?? field).at(x, y);
    return Number.isFinite(f) ? f : 999;
  };

  const restY = Math.min(...ledges.map((l) => (l.row + 1) * TILE - HALF - 1));
  const midX = ledges.reduce((a, l) => a + ((l.x0 + l.x1 + 1) / 2) * TILE, 0) / ledges.length;

  const rollUntil = (ok: () => boolean, max: number): number => {
    for (let r = 0; r <= max; r++) {
      if (r % 2 === 0 && ok()) return r;
      if (r === max) break;
      w.setInput(carrier, idle);
      w.setInput(cargo, idle);
      w.step();
      counters.simTicks++;
      if (!w.isAlive(0) || !w.isAlive(1)) return -1;
    }
    return -1;
  };

  const thawOut = (seg: PlayerInput[]): boolean => {
    if (w.isDeepFrozen(carrier)) return false;
    for (let r = 0; r <= THAW_WAIT; r++) {
      if ((seg.length & 1) === 0 && w.freezeTicksOf(carrier) === 0) return true;
      if (r === THAW_WAIT) break;
      seg.push(idle);
      w.setInput(carrier, idle);
      w.setInput(cargo, idle);
      const dieOk = mayDie !== null && mayDie();
      w.step();
      counters.simTicks++;
      if (!w.isAlive(carrier) || (!w.isAlive(cargo) && !dieOk) || w.isDeepFrozen(carrier)) return false;
    }
    return false;
  };

  const search = (root: Node, solo: boolean, budget: number, keyOf: () => string, scoreOf: () => number, endOf: (n: Node) => Node | null, note: (n: Node) => void, towDir: () => number): Node | null => {
    const cells = new Map<string, Node>();
    const list: Node[] = [];
    const put = (n: Node, key: string): boolean => {
      const had = cells.get(key);
      if (had === undefined) {
        n.idx = list.length;
        list.push(n);
        cells.set(key, n);
        return true;
      }
      if (n.s < had.s - 1e-9 || (n.s <= had.s + 1e-9 && n.ticks < had.ticks)) {
        n.idx = had.idx;
        n.n = n.s < had.s - 0.5 ? 0 : had.n;
        list[had.idx] = n;
        cells.set(key, n);
        return true;
      }
      return false;
    };
    loadJoint(w, root.J, 0, root.flags);
    root.s = scoreOf();
    put(root, keyOf());
    const pick = (): Node => {
      const k = rng() < 0.5 ? PICK_WIDE : PICK_NARROW;
      let best = list[Math.floor(rng() * list.length)];
      for (let i = 1; i < k; i++) {
        const c = list[Math.floor(rng() * list.length)];
        if (c.s + PICK_COST * c.n < best.s + PICK_COST * best.n) best = c;
      }
      best.n++;
      return best;
    };
    while (counters.simTicks < budget && !spent()) {
      let at = pick();
      counters.picks++;
      for (let r = 0; r < o.rollout; r++) {
        loadJoint(w, at.J, 0, at.flags);

        const aim = o.exposed && rng() < 0.5 ? exposedAimOf(col, rng, cc.pos.x, cc.pos.y, 0, 6, o.through) : anchorAimOf(col, rng, cc.pos.x, cc.pos.y, 5, o.through);
        const side = midX < cc.pos.x ? -1 : 1;

        const holdsAhead = cc.hookState === HOOK_GRABBED && cc.hookedPlayer < 0 && (cc.hookPos.x - cc.pos.x) * side > 0;
        const sl = o.sling && rng() < SLING_SHARE ? (holdsAhead ? 0 : exposedAimOf(col, rng, cc.pos.x, cc.pos.y, side, 6, o.through)) : NaN;

        const roped = solo && (anchorMode || o.stands !== null);
        const m = randomMacro(rng, solo, aim, at.last, towDir(), (cc.jumped & 2) === 0 || grounded(cc), sl, side, roped, o.haul && !solo && rng() < HAUL_SHARE);
        if (m.hook === 4) counters.slings++;
        const seg: PlayerInput[] = [];
        const alive = playMacro(w, pair, m, solo, seg, solo ? null : trig, roped, o.reach, o.catchAim, mayDie);
        counters.plays++;
        counters.simTicks += seg.length;
        if (!alive) {
          counters.died++;
          break;
        }
        if (w.freezeTicksOf(carrier) > 0 && !(o.thaw && thawOut(seg))) break;
        if (w.isDeepFrozen(carrier)) break;
        const n: Node = { J: save(), flags: jointFlagsOf(w), parent: at, seg, ticks: at.ticks + seg.length, s: 0, n: 0, idx: -1, last: m };
        n.s = scoreOf();
        const key = keyOf();
        note(n);
        const end = endOf(n);
        if (end !== null) return end;
        put(n, key);

        if (!solo && set !== null && lastKd <= REFINE_D && lastKd <= refineFloor + REFINE_SLACK && counters.refineTicks < REFINE_SHARE * counters.simTicks) {
          refineFloor = Math.min(refineFloor, lastKd);
          counters.refines++;
          for (let q = 0; q < REFINE_TRIES; q++) {
            loadJoint(w, at.J, 0, at.flags);
            const v = varyMacro(rng, m);
            const s2: PlayerInput[] = [];
            const ok = playMacro(w, pair, v, false, s2, trig, false, o.reach, o.catchAim, mayDie);
            counters.plays++;
            counters.simTicks += s2.length;
            counters.refineTicks += s2.length;
            if (!ok) {
              counters.died++;
              continue;
            }
            if (w.freezeTicksOf(carrier) > 0) {

              const before = s2.length;
              const thawed = o.thaw && thawOut(s2);
              counters.refineTicks += s2.length - before;
              if (!thawed) continue;
            }
            if (w.isDeepFrozen(carrier)) continue;
            const c: Node = { J: save(), flags: jointFlagsOf(w), parent: at, seg: s2, ticks: at.ticks + s2.length, s: 0, n: 0, idx: -1, last: v };
            c.s = scoreOf();
            const k2 = keyOf();
            note(c);
            const e2 = endOf(c);
            if (e2 !== null) return e2;
            put(c, k2);
          }
        }
        at = n;
      }

      if (list.length > o.maxCells) {
        const order = list.slice().sort((a, b) => a.s + PICK_COST * a.n - (b.s + PICK_COST * b.n));
        const keep = new Set(order.slice(0, Math.floor(o.maxCells * 0.8)));
        for (const [k, v] of cells) if (!keep.has(v)) cells.delete(k);
        list.length = 0;
        for (const v of cells.values()) {
          v.idx = list.length;
          list.push(v);
        }
      }
      counters.cells = Math.max(counters.cells, list.length);
    }
    return null;
  };

  const pairKey = (): string => {
    const dx = cc.pos.x - cg.pos.x;
    const dy = cc.pos.y - cg.pos.y;
    const far = Math.hypot(dx, dy) > REACH_PX + 24;
    const rest = grounded(cg) && Math.abs(cg.vel.x) < 1 && Math.abs(cg.vel.y) < 1 ? 1 : 0;

    const rel = far
      ? `F${Math.floor(cc.pos.x / 128)},${Math.floor(cc.pos.y / 128)}`
      : rest === 1 && o.fineRest
        ? `R${Math.floor(cc.pos.x / 48)},${Math.floor(cc.pos.y / 48)},${Math.max(-10, Math.min(10, Math.round(cc.vel.x / 1.5)))}${bucket(cc.vel.y, [-6, 0, 6])}`
        : `${bucket(dx, [-160, -48, 48, 160])}${bucket(dy, [-160, -48, 48, 160])}`;
    const hk = cc.hookState === HOOK_GRABBED ? (cc.hookedPlayer === cargo ? 1 : 2) : 0;

    const sp = set !== null && set.inBox(cg.pos.x, cg.pos.y) ? `f${bucket(cg.vel.x, [-20, -17, -14, -11, -8, -5, -2, 2, 6])}${bucket(cg.vel.y, [-16, -12, -8, -4, 0, 4])}` : `${bucket(cg.vel.x, [-10, -4, 4, 10])}${bucket(cg.vel.y, [-10, -3, 3])}`;
    return `${Math.floor(cg.pos.x / 64)},${Math.floor(cg.pos.y / 64)},${sp}${rest},${rel},${bucket(cc.vel.x, [-12.5, -9, -5, 5, 9, 12.5])}${(cc.jumped & 2) !== 0 ? 1 : 0}${grounded(cc) ? 1 : 0}${hk}`;
  };

  let wouldLand = false;
  let lastKd = Infinity;
  let refineFloor = Infinity;

  const towOf = (): number => {
    if (!o.tow) return 0;
    const dx = cg.pos.x - cc.pos.x;
    const dir = midX < cc.pos.x ? -1 : 1;
    const roped = cc.hookState === HOOK_GRABBED && cc.hookedPlayer === cargo;

    const d = Math.hypot(dx, cg.pos.y - cc.pos.y);
    const catchable = o.fling && d < REACH_PX && cc.vel.x * dir > CATCH_V;
    return (roped || catchable || (d < TOW_PX && dx * dir > -40)) && (cc.vel.x * dir > 2 || !grounded(cc)) ? dir : 0;
  };
  const pairScore = (): number => {
    wouldLand = false;
    lastKd = Infinity;
    let s = fieldAt(cg.pos.x, cg.pos.y);
    const moving = !(grounded(cg) && Math.abs(cg.vel.x) < REST_V && Math.abs(cg.vel.y) < REST_V);
    if (moving) {

      let kd = Infinity;
      let kAt: [number, number, number, number] = [cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y];
      if (set !== null) {
        kd = set.dist(cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y);
        const dd = Math.hypot(cg.pos.x - cc.pos.x, cg.pos.y - cc.pos.y);
        if (kd !== Infinity && dd < 4 * HAMMER_PX) {
          const [kx, ky] = kickOf(cg.pos.x - cc.pos.x, cg.pos.y - cc.pos.y);
          const d = set.dist(cg.pos.x, cg.pos.y, cg.vel.x + kx, cg.vel.y + ky) + (KICK_FAR * Math.max(0, dd - HAMMER_PX)) / TILE;
          if (d < kd) {
            kd = d;
            kAt = [cg.pos.x, cg.pos.y, cg.vel.x + kx, cg.vel.y + ky];
          }
        }
      }
      const f = flightOf(col, cg.pos.x, cg.pos.y, cg.vel.x, cg.vel.y, FLIGHT_TICKS, (x, y, vx, vy) => {
        const v = fieldAt(x, y);
        if (v < s) s = v;
        if (set !== null) {
          const d = set.dist(x, y, vx, vy);
          if (d < kd) {
            kd = d;
            kAt = [x, y, vx, vy];
          }
        }
      });
      if (f.rest && restsOnAny(col, ledges, f.x, f.y, 0, 0)) {
        wouldLand = true;
        return 0;
      }
      if (s < counters.bestFlight) {
        counters.bestFlight = s;
        counters.flightFrom = [cg.pos.x, cg.pos.y];
      }
      lastKd = kd;
      if (kd < counters.bestKick) {
        counters.bestKick = kd;
        counters.kickFrom = kAt;
      }

      if (FLING_COST + kd / FLING_V < s) s = FLING_COST + kd / FLING_V;
    }

    const dist = Math.hypot(cg.pos.x - cc.pos.x, cg.pos.y - cc.pos.y);
    const dir = towOf();
    if (dir !== 0) {
      const g = grounded(cc);
      let t = fieldAt(cc.pos.x, cc.pos.y);
      flightOf(col, cc.pos.x, cc.pos.y, cc.vel.x, g ? -TUNING.groundJumpImpulse : cc.vel.y, FLIGHT_TICKS, (x, y) => {
        const v = fieldAt(x, y);
        if (v < t) t = v;
      }, dir, (cc.jumped & 2) === 0 || g ? restY + TOW_JUMP_ROWS * TILE : NaN);
      if (t + TOW_COST < s) s = t + TOW_COST;
    }
    return s + FAR_COST * (Math.max(0, dist - REACH_PX) / TILE);
  };
  const root: Node = { J: J.slice(), flags, parent: null, seg: [], ticks: 0, s: 0, n: 0, idx: -1, last: null };

  const pairEnd = (n: Node): Node | null => {
    if (cargoOnTarget() && w.freezeTicksOf(carrier) === 0) return n;
    if (!wouldLand) return null;
    counters.checks++;
    const r = rollUntil(cargoOnTarget, LAND_ROLL);
    if (r < 0 || w.freezeTicksOf(carrier) > 0 || w.isDeepFrozen(carrier)) return null;
    return { J: save(), flags: jointFlagsOf(w), parent: n, seg: Array.from({ length: r }, () => idle), ticks: n.ticks + r, s: 0, n: 0, idx: -1, last: null };
  };
  loadJoint(w, J, 0, flags);
  let landedNode: Node | null = cargoOnTarget() ? root : null;

  if (landedNode === null && anchorMode && o.flying) landedNode = root;

  if (landedNode === null && anchorMode) return out(null, null);
  if (landedNode === null) {
    landedNode = search(root, false, Math.floor(o.maxTicks * o.pairShare), pairKey, pairScore, pairEnd, (n) => {
      if (n.s < counters.best) {
        counters.best = n.s;
        counters.bestCargo = [cg.pos.x, cg.pos.y];
      }
      if (set !== null && lastKd < Infinity && lastKd <= counters.bestKick) nearest = tapeOf(n);
    }, towOf);
  }
  counters.pairTicks = counters.simTicks;
  if (landedNode === null) return out(null, null);
  counters.landedAt = counters.simTicks;
  loadJoint(w, landedNode.J, 0, landedNode.flags);
  const landed: LandResult["landed"] = { ticks: landedNode.ticks, cargo: [cg.pos.x, cg.pos.y], carrier: [cc.pos.x, cc.pos.y], tape: tapeOf(landedNode), end: landedNode.J, flags: landedNode.flags };
  const finish = (n: Node): LandResult => {
    const tape = tapeOf(n);
    const none = Array.from({ length: tape.length }, () => emptyInput());
    return out({ tapes: carrier === 0 ? [tape, none] : [none, tape], ticks: tape.length }, landed);
  };

  const standsNear = (): boolean => cargoOnTarget() && w.freezeTicksOf(carrier) === 0 && grounded(cc) && Math.abs(cc.vel.x) < REST_V && Math.abs(cc.vel.y) < REST_V && Math.hypot(cc.pos.x - cg.pos.x, cc.pos.y - cg.pos.y) <= REACH_PX - 8;
  const soloEnd = (n: Node): Node | null => {

    if (anchorMode && o.flying) {
      if (w.freezeTicksOf(carrier) > 0 || w.isDeepFrozen(carrier)) return null;
      return done(save(), S) ? n : null;
    }
    if (!cargoOnTarget()) return null;
    if (o.alone) {
      if (w.freezeTicksOf(carrier) > 0 || w.isDeepFrozen(carrier)) return null;
      const st = save();
      return done(st, S) ? n : null;
    }
    if (!(grounded(cc) && Math.hypot(cc.pos.x - cg.pos.x, cc.pos.y - cg.pos.y) <= REACH_PX - 8)) return null;
    counters.checks++;
    const r = rollUntil(standsNear, 40);
    if (r < 0) return null;
    const st = save();
    if (!done(st, S)) return null;
    return { J: st, flags: jointFlagsOf(w), parent: n, seg: Array.from({ length: r }, () => idle), ticks: n.ticks + r, s: 0, n: 0, idx: -1, last: null };
  };
  {
    const e = soloEnd(landedNode);
    if (e !== null) return finish(e);
  }
  if (!o.rejoin) return out(null, landed);
  const cargoOnRow = (): boolean => {

    if (o.slideBox !== null) {
      const tx = Math.floor(cg.pos.x / TILE);
      const ty = Math.floor(cg.pos.y / TILE);
      return o.slideBox.some((b) => tx >= b.x0 && tx <= b.x1 && ty >= b.y0 && ty <= b.y1);
    }
    const row = Math.floor((cg.pos.y + FOOT) / TILE) - 1;
    return ledges.some((l) => l.row === row && cg.pos.x >= l.x0 * TILE - HALF && cg.pos.x < (l.x1 + 1) * TILE + HALF);
  };
  const soloKey = (): string => {
    const hk = cc.hookState === HOOK_GRABBED ? 1 : 0;

    if (anchorMode && o.flying && !sacOn()) return `S|${Math.floor(cc.pos.x / 48)},${Math.floor(cc.pos.y / 48)},${Math.max(-10, Math.min(10, Math.round(cc.vel.x / 1.5)))},${bucket(cc.vel.y, [-6, 0, 6])}${(cc.jumped & 2) !== 0 ? 1 : 0}${grounded(cc) ? 1 : 0}${hk === 0 ? 0 : 2}`;
    if (anchorMode && o.flying) return `${Math.floor(cg.pos.x / 64)},${Math.floor(cg.pos.y / 64)},${bucket(cg.vel.y, FLY_VY)}|${Math.floor(cc.pos.x / 48)},${Math.floor(cc.pos.y / 48)},${Math.max(-10, Math.min(10, Math.round(cc.vel.x / 1.5)))},${bucket(cc.vel.y, [-6, 0, 6])}${(cc.jumped & 2) !== 0 ? 1 : 0}${grounded(cc) ? 1 : 0}${hk === 0 ? 0 : cc.hookedPlayer === cargo ? 1 : 2}`;

    if (anchorMode && o.slide) return `${Math.floor(cg.pos.x / 64)}${o.slideBox !== null ? `,${Math.floor(cg.pos.y / 64)}` : ""}|${Math.floor(cc.pos.x / 48)},${Math.floor(cc.pos.y / 48)},${Math.max(-10, Math.min(10, Math.round(cc.vel.x / 1.5)))},${bucket(cc.vel.y, [-6, 0, 6])}${(cc.jumped & 2) !== 0 ? 1 : 0}${grounded(cc) ? 1 : 0}${hk}`;

    const hold = o.stands !== null && hk !== 0 ? (cc.hookedPlayer === cargo ? 1 : 2) : hk;
    return `${Math.floor(cc.pos.x / 48)},${Math.floor(cc.pos.y / 48)},${Math.max(-10, Math.min(10, Math.round(cc.vel.x / 1.5)))},${bucket(cc.vel.y, [-6, 0, 6])}${(cc.jumped & 2) !== 0 ? 1 : 0}${grounded(cc) ? 1 : 0}${hold}`;
  };
  const soloScore = (): number => {

    if (anchorMode && o.flying) {

      if (!sacOn()) return carrierAt(cc.pos.x, cc.pos.y);
      if (!cargoOnRow()) return 9999;
      const far = (FLY_FAR * Math.max(0, Math.hypot(cc.pos.x - cg.pos.x, cc.pos.y - cg.pos.y) - REACH_PX)) / TILE;
      if (way === null) return carrierAt(cc.pos.x, cc.pos.y) + far;

      const still = !(cc.hookState === HOOK_GRABBED && cc.hookedPlayer === cargo) && grounded(cg) && Math.abs(cg.vel.x) < REST_V && Math.abs(cg.vel.y) < REST_V;
      return (still ? wayStands() : carrierAt(cc.pos.x, cc.pos.y)) + far + way.weight * wayCargo();
    }

    if (!cargoOnTarget() && !(anchorMode && o.slide && cargoOnRow())) return 9999;

    if (anchorMode && !o.slide) {
      let s0 = carrierAt(cc.pos.x, cc.pos.y);
      if (!o.glide) return s0;

      const down = carrierAt(cc.pos.x - TILE, cc.pos.y) < carrierAt(cc.pos.x + TILE, cc.pos.y) ? -1 : 1;
      const lack = GLIDE_SPEED * Math.max(0, GLIDE_FAST - down * cc.vel.x);
      if (cc.hookState === HOOK_GRABBED || Math.abs(cc.vel.x) < GLIDE_V) return s0 + lack;

      const air = (cc.jumped & 2) === 0 || grounded(cc);
      for (const now of air ? [true, false] : [false]) {
        const f = glideOf(col, cc.pos.x, cc.pos.y, cc.vel.x, cc.vel.y, cc.vel.x < 0 ? -1 : 1, GLIDE_TICKS, now, (x, y) => {
          s0 = Math.min(s0, carrierAt(x, y));
        });
        if (!f.stuck) s0 = Math.min(s0, carrierAt(f.x, f.y));
      }
      return s0 + lack;
    }

    if (anchorMode) return carrierAt(cc.pos.x, cc.pos.y) + SLIDE_WEIGHT * fieldAt(cg.pos.x, cg.pos.y) + Math.max(0, Math.hypot(cc.pos.x - cg.pos.x, cc.pos.y - cg.pos.y) - REACH_PX) / TILE;

    const st = o.stands;
    const at = st === null ? fieldAt : (x: number, y: number): number => {
      const f = st.at(x, y);
      return Number.isFinite(f) ? f : 999;
    };
    let s = at(cc.pos.x, cc.pos.y);
    const g = grounded(cc);
    const dir = st !== null ? (cc.vel.x < 0 ? -1 : 1) : midX < cc.pos.x ? -1 : 1;

    if (cc.vel.x * dir > 4 || !g) {
      const air = (cc.jumped & 2) === 0 || g;
      const f = flightOf(col, cc.pos.x, cc.pos.y, cc.vel.x, g ? -TUNING.groundJumpImpulse : cc.vel.y, FLIGHT_TICKS, (x, y) => {
        const v = at(x, y);
        if (v < s) s = v;
      }, dir, air ? restY : NaN);
      const v = at(f.x, f.y);
      if (v < s) s = v;
    }
    return s;
  };
  const soloRoot: Node = { J: landedNode.J, flags: landedNode.flags, parent: landedNode, seg: [], ticks: landedNode.ticks, s: 0, n: 0, idx: -1, last: null };

  const end = search(soloRoot, !(anchorMode && o.flying), o.maxTicks, soloKey, soloScore, soloEnd, (n) => {
    if (n.s < counters.soloBest) {
      counters.soloBest = n.s;
      counters.bestCarrier = [cc.pos.x, cc.pos.y];
    }
  }, () => 0);
  return end === null ? out(null, landed) : finish(end);
}
