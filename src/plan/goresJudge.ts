import type { Collision } from "../core/collision.ts";
import { freezeTicksOf } from "../core/collision.ts";
import { emptyInput } from "../core/types.ts";
import type { PlayerInput } from "../core/types.ts";
import { FLAT_ALIVE, FLAT_COLLIDING, FLAT_FREEZE_LEFT, FLAT_HOOK_STATE, FLAT_HOOK_TELE_BASE_X, FLAT_HOOK_TELE_BASE_Y, FLAT_NEW_HOOK, FLAT_POS_X, FLAT_POS_Y, FLAT_STRIDE, FLAT_VEL_X, FLAT_VEL_Y, SimWorld, flatStrideOf } from "../core/world.ts";
import { HOOK_GRABBED, HOOK_IDLE, HOOK_RETRACTED, HOOK_RETRACT_END, HOOK_RETRACT_START } from "../core/characterCore.ts";
import { goalReached, lateHashU, teleportMove } from "./pathfind.ts";
import { raceHit } from "./race.ts";
import { PHYSICAL_SIZE, SERVER_TICK_SPEED, TILE_TELEOUT, TUNING } from "../core/tuning.ts";
import type { PathGoal } from "./pathfind.ts";
import type { SourceKind } from "./goresMap.ts";

const TILE = 32;

export const FREEZE_OK_TICKS = 60;

export const FREEZE_WAIT_SLACK_TICKS = 10;
export const FREEZE_WAIT_OK_TICKS = 3 * SERVER_TICK_SPEED + FREEZE_WAIT_SLACK_TICKS;

export const RACE_FREEZE_OK_TICKS = 2 * 3 * SERVER_TICK_SPEED + FREEZE_WAIT_SLACK_TICKS;

export function freezeOkFor(kind: SourceKind | undefined, level: number, col?: Pick<Collision, "rules">): number {
  const thaw = col === undefined ? 3 * SERVER_TICK_SPEED : freezeTicksOf(col);
  return kind === "race" ? 2 * thaw + FREEZE_WAIT_SLACK_TICKS : level >= 1 ? thaw + FREEZE_WAIT_SLACK_TICKS : FREEZE_OK_TICKS;
}

export function thawWaitTicks(sim: SimWorld, end: Float64Array): number | null {
  if (end[FLAT_FREEZE_LEFT] <= 0) return 0;
  sim.loadFlat(0, end, 0, sim.flatStride);
  const idle = emptyInput();
  let px = end[FLAT_POS_X];
  let py = end[FLAT_POS_Y];
  let pvx = end[FLAT_VEL_X];
  let pvy = end[FLAT_VEL_Y];
  const horizon = freezeOkFor("race", 1, sim.collision);
  for (let t = 1; t <= horizon; t++) {
    sim.setInput(0, idle);
    sim.step();
    const core = sim.coreOf(0);
    if (!sim.isAlive(0) || core === undefined) return null;
    if (teleportMove(sim.collision, px, py, core.pos.x, core.pos.y, pvx, pvy, core.vel.x, core.vel.y)) return null;
    px = core.pos.x;
    py = core.pos.y;
    pvx = core.vel.x;
    pvy = core.vel.y;
    if (sim.freezeTicksOf(0) <= 0) return t + (t % 2);
  }
  return null;
}

let frozenDoom = false;
export function setFrozenDoom(on: boolean): void {
  frozenDoom = on;
}
export function frozenDoomOn(): boolean {
  return frozenDoom;
}

const FROZEN_FIRST_KEYS: readonly (readonly [number, number])[] = [[0, 0], [-1, 0], [1, 0], [0, 1], [-1, 1], [1, 1]];

export function frozenThaws(sim: SimWorld, end: Float64Array, freezeOk: number, behind?: () => ((x: number, y: number) => boolean) | null, rolled?: { ticks: number }): Float64Array[] | null {
  const S = sim.flatStride;
  const col = sim.collision;
  const keys = end[FLAT_FREEZE_LEFT] > 0 ? FROZEN_FIRST_KEYS.slice(0, 1) : FROZEN_FIRST_KEYS;
  const thaws: Float64Array[] = [];
  let back: ((x: number, y: number) => boolean) | null | undefined;
  for (const [dir, jump] of keys) {
    sim.loadFlat(0, end, 0, S);
    if (sim.entityCount() > 0) sim.clearEntities();
    sim.clearInputEdges(0);
    let px = end[FLAT_POS_X];
    let py = end[FLAT_POS_Y];
    let pvx = end[FLAT_VEL_X];
    let pvy = end[FLAT_VEL_Y];
    let thawed = false;
    for (let t = 1; t <= freezeOk + 1; t++) {
      const inp = emptyInput();
      if (t === 1) {
        inp.direction = dir;
        inp.jump = jump;
      }
      sim.setInput(0, inp);
      sim.step();
      if (rolled !== undefined) rolled.ticks++;
      const core = sim.coreOf(0);
      if (!sim.isAlive(0) || core === undefined) break;
      if (teleportMove(col, px, py, core.pos.x, core.pos.y, pvx, pvy, core.vel.x, core.vel.y)) break;
      px = core.pos.x;
      py = core.pos.y;
      pvx = core.vel.x;
      pvy = core.vel.y;
      if (sim.freezeTicksOf(0) > 0 || sim.isDeepFrozen(0)) continue;

      if (t === 1) return null;
      thawed = true;
      break;
    }
    if (!thawed) continue;
    if (behind !== undefined) {
      if (back === undefined) back = behind();
      if (back !== null && back(px, py)) continue;
    }
    const st = new Float64Array(S);
    sim.saveFlat(0, st, 0, S);
    thaws.push(st);
  }
  return thaws;
}

export function behindStart(col: Collision, goal: PathGoal, start: Float64Array): ((x: number, y: number) => boolean) | null {
  const f = goal.field;
  if (f === undefined) return null;
  const at = (x: number, y: number): number => {
    const tx = Math.trunc(x / 32);
    const ty = Math.trunc(y / 32);
    if (tx < 0 || ty < 0 || tx >= col.width || ty >= col.height) return Infinity;
    return f[ty * col.width + tx] ?? Infinity;
  };
  const s0 = at(start[FLAT_POS_X], start[FLAT_POS_Y]);
  if (!Number.isFinite(s0)) return null;
  return (x, y) => at(x, y) > s0;
}

export function doomedIdle(sim: SimWorld, col: Collision, end: Float64Array, ticks: number, ropeSave = false): boolean {
  sim.loadFlat(0, end, 0, sim.flatStride);
  const frozenAtStart = end[FLAT_FREEZE_LEFT] > 0;
  const idle = emptyInput();
  let px = end[FLAT_POS_X];
  let py = end[FLAT_POS_Y];
  let vx = end[FLAT_VEL_X];
  let vy = end[FLAT_VEL_Y];
  let moved = 1;
  for (let t = 0; t < ticks; t++) {
    sim.setInput(0, idle);
    sim.step();
    const core = sim.coreOf(0);
    if (!sim.isAlive(0) || core === undefined) return !(ropeSave && !frozenAtStart && ropeSaves(sim, col, end, ticks));
    if (teleportMove(col, px, py, core.pos.x, core.pos.y, vx, vy, core.vel.x, core.vel.y, true)) return false;
    moved = Math.abs(core.pos.x - px) + Math.abs(core.pos.y - py);
    px = core.pos.x;
    py = core.pos.y;
    vx = core.vel.x;
    vy = core.vel.y;
  }
  return frozenAtStart && moved < 0.05 && sim.freezeTicksOf(0) > 0 && col.isAnyFreeze(px, py);
}

export const ROPE_SAVE_STEPS = 9;
export const ROPE_SAVE_STEP_RAD = Math.PI / 8;
export const ROPE_AIM_PX = 256;
export const ROPE_RELEASE_TICKS = 2;
export const ROPE_SAVE_AIMS: readonly (readonly [number, number])[] = Array.from({ length: ROPE_SAVE_STEPS }, (_, k) => [Math.round(-Math.cos(k * ROPE_SAVE_STEP_RAD) * ROPE_AIM_PX), Math.round(-Math.sin(k * ROPE_SAVE_STEP_RAD) * ROPE_AIM_PX)] as const);
export const ropeHoldInput = (a: number): PlayerInput => ({ ...emptyInput(), hook: 1, targetX: ROPE_SAVE_AIMS[a][0], targetY: ROPE_SAVE_AIMS[a][1] });
export const ropeLetsGo = (hookState: number): boolean => hookState !== HOOK_IDLE && hookState !== HOOK_GRABBED;
export const ropeMissed = (hookState: number, attached: boolean): boolean => !attached && (hookState === HOOK_RETRACTED || (hookState >= HOOK_RETRACT_START && hookState <= HOOK_RETRACT_END));

export function ropeSaves(sim: SimWorld, col: Collision, end: Float64Array, ticks: number): boolean {
  const letGo = ropeLetsGo(end[FLAT_HOOK_STATE]);
  const idle = emptyInput();
  for (let a = 0; a < ROPE_SAVE_STEPS; a++) {
    sim.loadFlat(0, end, 0, sim.flatStride);
    sim.clearInputEdges(0);
    const hold = ropeHoldInput(a);
    let attached = end[FLAT_HOOK_STATE] === HOOK_GRABBED;
    let missed = false;
    for (let t = 0; t < ticks && sim.isAlive(0) && !missed; t++) {
      sim.setInput(0, letGo && t < ROPE_RELEASE_TICKS ? idle : hold);
      sim.step();
      const hs = sim.coreOf(0)?.hookState ?? HOOK_IDLE;
      if (hs === HOOK_GRABBED) attached = true;
      missed = ropeMissed(hs, attached);
    }
    const c = sim.coreOf(0);
    if (missed || !sim.isAlive(0) || c === undefined) continue;
    const frozen = sim.freezeTicksOf(0) > 0;
    if (!lostTee(col, c.pos.x, c.pos.y, frozen, c.vel.y) && !(frozen && col.isAnyFreeze(c.pos.x, c.pos.y))) return true;
  }
  return false;
}

export function lostTee(col: Collision, x: number, y: number, frozen: boolean, vy: number): boolean {
  if (x < 0 || y < 0 || x >= col.width * TILE || y >= col.height * TILE) return true;
  if (!frozen || vy <= 0.5) return false;
  const half = PHYSICAL_SIZE / 2;
  for (let py = y + TILE / 2; py < col.height * TILE; py += TILE) {
    if (col.isSolid(x - half, py) || col.isSolid(x, py) || col.isSolid(x + half, py)) return false;
    if (col.isDeath(x, py)) return true;
  }
  return true;
}

export function startTouched(col: Collision, states: Float64Array, ticks: number): boolean {
  const stride = flatStrideOf(col);
  for (let t = 1; t <= ticks; t++) {
    const o = t * stride;
    const p = (t - 1) * stride;
    if (raceHit(col, { x: states[p + FLAT_POS_X], y: states[p + FLAT_POS_Y] }, { x: states[o + FLAT_POS_X], y: states[o + FLAT_POS_Y] }).start) return true;
  }
  return false;
}

export const JITTER_COPIES = 8;
export const JITTER_RATE = 0.3;

export const GRACE_TICKS = 30;

const teleportedAt = (col: Collision | null, states: Float64Array, t: number, stride: number): boolean => {
  const o = t * stride;
  const p = (t - 1) * stride;
  return teleportMove(col, states[p + FLAT_POS_X], states[p + FLAT_POS_Y], states[o + FLAT_POS_X], states[o + FLAT_POS_Y], states[p + FLAT_VEL_X], states[p + FLAT_VEL_Y], states[o + FLAT_VEL_X], states[o + FLAT_VEL_Y]);
};

export function teleportsIn(states: Float64Array, ticks: number, stride = FLAT_STRIDE, col: Collision | null = null): number {
  let n = 0;
  for (let t = 1; t <= ticks; t++) if (teleportedAt(col, states, t, stride)) n++;
  return n;
}

const LANDING_PX = 1.5;
function rampOf(vx: number, vy: number): number {
  const value = Math.hypot(vx, vy) * 50;
  if (value < TUNING.velrampStart) return 1;
  return 1 / Math.pow(TUNING.velrampCurvature, (value - TUNING.velrampStart) / TUNING.velrampRange);
}
export function landingsAt(states: Float64Array, ticks: number, x: number, y: number, stride = FLAT_STRIDE): number {
  const tx = Math.floor(x / 32);
  const ty = Math.floor(y / 32);
  let n = 0;
  for (let t = 1; t <= ticks; t++) {
    const o = t * stride;
    const p = (t - 1) * stride;
    const vx = states[o + FLAT_VEL_X];
    const vy = states[o + FLAT_VEL_Y];

    const dx = states[o + FLAT_POS_X] - vx * rampOf(vx, vy) - x;
    const side = states[o + FLAT_COLLIDING];
    const walled =
      Math.abs(vx) < 0.001 &&
      ((side === 2 && dx < 0) || (side === 1 && dx > 0)) &&
      Math.abs(dx) <= TILE / 2 &&
      Math.hypot(states[o + FLAT_POS_X] - states[p + FLAT_POS_X], states[o + FLAT_POS_Y] - states[p + FLAT_POS_Y]) > Math.hypot(states[p + FLAT_VEL_X], states[p + FLAT_VEL_Y]) + TILE / 2;
    if ((Math.abs(dx) > LANDING_PX && !walled) || Math.abs(states[o + FLAT_POS_Y] - vy - y) > LANDING_PX) continue;
    if (Math.floor(states[p + FLAT_POS_X] / 32) !== tx || Math.floor(states[p + FLAT_POS_Y] / 32) !== ty) n++;
  }
  return n;
}

export function loopsOnLoneExits(col: Collision, states: Float64Array, ticks: number, stride = FLAT_STRIDE): boolean {
  for (let t = 1; t <= ticks; t++) {
    const o = t * stride;
    if (!teleportedAt(col, states, t, stride)) continue;
    const vx = states[o + FLAT_VEL_X];
    const vy = states[o + FLAT_VEL_Y];
    const cx = Math.floor((states[o + FLAT_POS_X] - vx * rampOf(vx, vy)) / TILE);
    const cy = Math.floor((states[o + FLAT_POS_Y] - vy) / TILE);
    let number = -1;
    let best = Infinity;
    for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) {
      if (x < 0 || y < 0 || x >= col.width || y >= col.height || col.teleTypeAtIndex(y * col.width + x) !== TILE_TELEOUT) continue;
      const d = Math.hypot(x - cx, y - cy);
      if (d < best) [best, number] = [d, col.teleNumberAtIndex(y * col.width + x)];
    }
    if (number <= 0 || col.teleOutsFor(number).length !== 1) return false;
  }
  return true;
}

const randomHookExitsKept = new WeakMap<Collision, readonly { x: number; y: number }[]>();
export function randomHookExits(col: Collision): readonly { x: number; y: number }[] {
  let kept = randomHookExitsKept.get(col);
  if (kept === undefined) {
    const out: { x: number; y: number }[] = [];
    if (col.hasHookTele) {
      const numbers = new Set<number>();

      for (let i = 0; i < col.width * col.height; i++) if (col.teleTypeAtIndex(i) === col.hookTeleType && col.teleNumberAtIndex(i) !== 0) numbers.add(col.teleNumberAtIndex(i));
      for (const n of numbers) {
        const outs = col.teleOutsFor(n);
        if (outs.length > 1) out.push(outs[0]);
      }
    }
    randomHookExitsKept.set(col, (kept = out));
  }
  return kept;
}

function hookOutOfRandom(exits: readonly { x: number; y: number }[], newHookBefore: boolean, baseXBefore: number, baseYBefore: number, newHook: boolean, baseX: number, baseY: number): boolean {
  if (!newHook || (newHookBefore && baseX === baseXBefore && baseY === baseYBefore)) return false;
  for (const e of exits) if (Math.abs(Math.hypot(baseX - e.x, baseY - e.y) - PHYSICAL_SIZE * 1.5) <= 0.01) return true;
  return false;
}

export function judgeStates(col: Collision, states: Float64Array, ticks: number, teleports = 0, freezeOk = FREEZE_OK_TICKS): { ok: boolean; why: string } {
  const stride = flatStrideOf(col);
  const exits = randomHookExits(col);
  let frozenRun = 0;
  let jumps = 0;
  let why = "";
  for (let t = 1; t <= ticks; t++) {
    const o = t * stride;
    const p = (t - 1) * stride;
    if (states[o + FLAT_ALIVE] !== 1 && why === "") why = "died";
    if (exits.length > 0 && why === "" && hookOutOfRandom(exits, states[p + FLAT_NEW_HOOK] === 1, states[p + FLAT_HOOK_TELE_BASE_X], states[p + FLAT_HOOK_TELE_BASE_Y], states[o + FLAT_NEW_HOOK] === 1, states[o + FLAT_HOOK_TELE_BASE_X], states[o + FLAT_HOOK_TELE_BASE_Y])) why = "random hook teleporter";
    if (teleportedAt(col, states, t, stride) && ++jumps > teleports && why === "") why = "teleported";
    frozenRun = states[o + FLAT_FREEZE_LEFT] > 0 ? frozenRun + 1 : 0;
    if (frozenRun > freezeOk && why === "") why = "froze";
  }
  return { ok: why === "", why: why === "" ? "pass" : why };
}

export function jitterHolds(col: Collision, goal: PathGoal, start: Float64Array, inputs: readonly PlayerInput[], copies = JITTER_COPIES, teleports = 0, freezeOk = FREEZE_OK_TICKS): number {
  const sim = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
  sim.addTee(0, { x: 0, y: 0 });
  const exits = randomHookExits(col);
  let ok = 0;
  const last = inputs.length - 1;
  if (last < 0) return 0;
  for (let j = 0; j < copies; j++) {
    sim.loadFlat(0, start, 0, sim.flatStride);

    if (sim.entityCount() > 0) sim.clearEntities();
    sim.clearInputEdges(0);
    let frozenRun = 0;
    let jumps = 0;
    let px = start[FLAT_POS_X];
    let py = start[FLAT_POS_Y];
    let pvx = start[FLAT_VEL_X];
    let pvy = start[FLAT_VEL_Y];
    let newHook = start[FLAT_NEW_HOOK] === 1;
    let baseX = start[FLAT_HOOK_TELE_BASE_X];
    let baseY = start[FLAT_HOOK_TELE_BASE_Y];
    let arrived = false;
    for (let t = 0; t <= last + GRACE_TICKS; t++) {

      const late = t % 2 === 0 && t > 0 && lateHashU(j, t >> 1) < JITTER_RATE;
      const k = Math.min(last, late ? t - 1 : t);
      sim.setInput(0, inputs[k]);
      sim.step();
      if (!sim.isAlive(0)) break;
      const c = sim.coreOf(0);
      if (c === undefined) break;
      if (teleportMove(col, px, py, c.pos.x, c.pos.y, pvx, pvy, c.vel.x, c.vel.y) && ++jumps > teleports) break;
      px = c.pos.x;
      py = c.pos.y;
      pvx = c.vel.x;
      pvy = c.vel.y;

      if (exits.length > 0) {
        if (hookOutOfRandom(exits, newHook, baseX, baseY, c.newHook, c.hookTeleBase.x, c.hookTeleBase.y)) break;
        newHook = c.newHook;
        baseX = c.hookTeleBase.x;
        baseY = c.hookTeleBase.y;
      }
      const frozen = sim.freezeTicksOf(0) > 0;
      frozenRun = frozen ? frozenRun + 1 : 0;
      if (frozenRun > freezeOk) break;
      if (goalReached(col, goal, c.pos.x, c.pos.y, c.vel.x, frozen, c.vel.y)) {
        arrived = true;
        break;
      }
    }
    if (arrived) ok++;
  }
  return ok / copies;
}
