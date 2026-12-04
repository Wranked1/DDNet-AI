import type { Collision } from "../core/collision.ts";
import { emptyInput } from "../core/types.ts";
import { DD_FLAT_COLLISION_DISABLED, DD_FLAT_HOOK_HIT_DISABLED, DD_FLAT_SOLO, FLAT_ALIVE, FLAT_FREEZE_LEFT, FLAT_POS_X, FLAT_POS_Y, FLAT_STRIDE, FLAT_TICK, FLAT_VEL_X, FLAT_VEL_Y, SimWorld } from "../core/world.ts";
import { PHYSICAL_SIZE } from "../core/tuning.ts";
import { duoWorld, jointFlagsOf, loadJoint } from "./duoReplay.ts";
import { spawnRest } from "./goresMap.ts";

export type SpawnPoint = { x: number; y: number };

export function spawnPointsOf(col: Collision): SpawnPoint[] {
  const out: SpawnPoint[] = [];
  const front = col.frontIndex;
  for (const kind of [192, 193, 194]) {
    for (let i = 0; i < col.tiles.length; i++) {
      const p = { x: (i % col.width) * 32 + 16, y: Math.floor(i / col.width) * 32 + 16 };
      if (col.tiles[i] === kind) out.push(p);
      if (front !== undefined && front[i] === kind) out.push(p);
    }
  }
  return out;
}

const PROXIMITY = 28;
const SPAWN_LOOK = 64;
const f32 = Math.fround;
const dist32 = (ax: number, ay: number, bx: number, by: number): number => {
  const dx = f32(ax - bx);
  const dy = f32(ay - by);
  return f32(Math.sqrt(f32(f32(dx * dx) + f32(dy * dy))));
};

export function serverSpawnPick(col: Collision, points: readonly SpawnPoint[], others: readonly { x: number; y: number }[]): { index: number; pos: { x: number; y: number } } | null {
  const shifts: [number, number][] = [[0, 0], [-32, 0], [0, -32], [32, 0], [0, 32]];
  let got: { index: number; pos: { x: number; y: number } } | null = null;
  let best = 0;
  const scoreOf = (x: number, y: number): number => {
    let s = 0;
    for (const o of others) {
      const d = dist32(x, y, o.x, o.y);
      s = f32(s + (d === 0 ? 1e9 : f32(1 / d)));
    }
    return s;
  };
  for (let j = 0; j < 2; j++) {
    for (let k = 0; k < points.length; k++) {
      const sp = points[k];
      let px = sp.x;
      let py = sp.y;
      if (j === 0) {
        const near = others.filter((o) => dist32(o.x, o.y, sp.x, sp.y) < SPAWN_LOOK + PROXIMITY);
        let result = -1;
        for (let idx = 0; idx < shifts.length && result === -1; idx++) {
          result = idx;
          const qx = sp.x + shifts[idx][0];
          const qy = sp.y + shifts[idx][1];

          for (const o of near) {
            if (col.isSolid(Math.round(qx), Math.round(qy)) || dist32(o.x, o.y, qx, qy) <= PROXIMITY) {
              result = -1;
              break;
            }
          }
        }
        if (result === -1) continue;
        px += shifts[result][0];
        py += shifts[result][1];
      }
      const s = scoreOf(px, py);
      if (got === null || (j === 0 && best > s)) {
        got = { index: k, pos: { x: px, y: py } };
        best = s;
      }
    }
  }
  return got;
}

export function duoSpawns(col: Collision, first: SpawnPoint): { a: SpawnPoint; b: SpawnPoint; aRest: Float64Array } | null {
  const points = spawnPointsOf(col);
  const aRest = spawnRest(col, first, false, true);
  const pick = serverSpawnPick(col, points, [{ x: aRest[FLAT_POS_X], y: aRest[FLAT_POS_Y] }]);
  if (pick === null) return null;
  if (pick.pos.x === first.x && pick.pos.y === first.y) return null;
  return { a: first, b: pick.pos, aRest };
}

export function spawnWalkDir(points: readonly SpawnPoint[], a: SpawnPoint, b: SpawnPoint): 1 | -1 {
  const others = points.filter((q) => q.x !== a.x || q.y !== a.y);
  const mx = others.length === 0 ? b.x : others.reduce((t, q) => t + q.x, 0) / others.length;
  return mx < a.x ? -1 : 1;
}

export const SPAWN_WALK_PX = 400;
export function spawnGiven(col: Collision, points: readonly SpawnPoint[], a: SpawnPoint, b: SpawnPoint): boolean {
  const gives = (o: { x: number; y: number }): boolean => {
    const pick = serverSpawnPick(col, points, [o]);
    return pick !== null && pick.pos.x === a.x && pick.pos.y === a.y;
  };
  if (gives({ x: a.x + spawnWalkDir(points, a, b) * SPAWN_WALK_PX, y: a.y })) return true;
  return points.some((q) => (q.x !== a.x || q.y !== a.y) && gives(q));
}

export const JOINT_SETTLE_MAX_TICKS = 400;
export const JOINT_SETTLE_STILL_TICKS = 3;

export function jointRestStart(col: Collision, posA: { x: number; y: number }, posB: { x: number; y: number }, out?: { flags: number }, aFrom?: { st: Float64Array; hidden: number }): Float64Array | null {
  const w = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
  const S = w.flatStride;
  const aHidden = { hidden: 0 };
  const a = aFrom?.st ?? spawnRest(col, posA, false, true, aHidden);
  w.addTee(0, posA);
  w.loadFlat(0, a, 0, S);
  w.setHiddenFlags(0, aFrom?.hidden ?? aHidden.hidden);
  w.addTee(1, posB);
  const idle = emptyInput();
  const prev = new Float64Array(2 * S);
  const cur = new Float64Array(2 * S);
  let still = 0;
  for (let t = 0; t < JOINT_SETTLE_MAX_TICKS; t++) {
    w.saveFlat(0, prev, 0, S);
    w.saveFlat(1, prev, S, S);
    w.setInput(0, idle);
    w.setInput(1, idle);
    w.step();
    w.saveFlat(0, cur, 0, S);
    w.saveFlat(1, cur, S, S);
    let same = true;
    for (let i = 0; i < 2; i++) {
      const o = i * S;
      if (cur[o + FLAT_ALIVE] !== 1) return null;
      if (cur[o + FLAT_POS_X] !== prev[o + FLAT_POS_X] || cur[o + FLAT_POS_Y] !== prev[o + FLAT_POS_Y] || cur[o + FLAT_VEL_X] !== prev[o + FLAT_VEL_X] || cur[o + FLAT_VEL_Y] !== prev[o + FLAT_VEL_Y]) same = false;
    }
    still = same ? still + 1 : 0;
    if (still >= JOINT_SETTLE_STILL_TICKS) {
      if (cur[FLAT_FREEZE_LEFT] > 0 || cur[S + FLAT_FREEZE_LEFT] > 0) return null;
      const tick = Math.max(cur[FLAT_TICK], cur[S + FLAT_TICK]);
      cur[FLAT_TICK] = tick;
      cur[S + FLAT_TICK] = tick;
      if (out !== undefined) out.flags = jointFlagsOf(w);
      return cur.slice();
    }
  }
  return null;
}

export function unreachableStart(col: Collision, J: Float64Array, flags: number): string | null {
  const w = duoWorld(col);
  loadJoint(w, J, 0, flags);
  const a = w.coreOf(0);
  const b = w.coreOf(1);
  if (a === undefined || b === undefined || !w.isAlive(0) || !w.isAlive(1)) return null;
  const collide = a.tuning.playerCollision && b.tuning.playerCollision && !a.collisionDisabled && !b.collisionDisabled && !a.solo && !b.solo;
  const d = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y);
  if (!collide || d >= PHYSICAL_SIZE) return null;
  return `the two tees begin ${Math.round(d * 10) / 10} px apart at (${a.pos.x},${a.pos.y}) and (${b.pos.x},${b.pos.y}), nearer than a tee's size (${PHYSICAL_SIZE} px), and collide: no server puts them there (a tee falling onto the other stops on its head)`;
}

export type WalkOff = { spawn: SpawnPoint; dir: 1 | -1; ticks: number };
export const WALK_OFF_GAP_PX = 40;
export const WALK_OFF_MAX_TICKS = 40;

const WALK_SETTLE_TICKS = 400;

export function walkOffRest(col: Collision, spawn: SpawnPoint, dir: 1 | -1, ticks: number): { from: { x: number; y: number }; st: Float64Array; hidden: number } | null {
  if (!Number.isInteger(ticks) || ticks < 2 || ticks > WALK_OFF_MAX_TICKS || ticks % 2 !== 0 || (dir !== 1 && dir !== -1)) return null;
  const w = new SimWorld(col, { respawnDelayTicks: 1_000_000, pickups: true });
  const S = w.flatStride;
  w.addTee(0, spawn);
  const idle = emptyInput();
  const prev = new Float64Array(S);
  const cur = new Float64Array(S);

  const settle = (need: number): boolean => {
    let still = 0;
    for (let t = 0; t < WALK_SETTLE_TICKS; t++) {
      w.saveFlat(0, prev, 0, S);
      w.setInput(0, idle);
      w.step();
      if (!w.isAlive(0)) return false;
      w.saveFlat(0, cur, 0, S);
      const same = cur[FLAT_POS_X] === prev[FLAT_POS_X] && cur[FLAT_POS_Y] === prev[FLAT_POS_Y] && cur[FLAT_VEL_X] === prev[FLAT_VEL_X] && cur[FLAT_VEL_Y] === prev[FLAT_VEL_Y];
      still = same ? still + 1 : 0;
      if (still >= need) return cur[FLAT_FREEZE_LEFT] <= 0;
    }
    return false;
  };
  if (!settle(JOINT_SETTLE_STILL_TICKS)) return null;

  const flagged = (): boolean => w.hiddenFlagsOf(0) !== 0 || (S > FLAT_STRIDE && (cur[DD_FLAT_SOLO] !== 0 || cur[DD_FLAT_COLLISION_DISABLED] !== 0 || cur[DD_FLAT_HOOK_HIT_DISABLED] !== 0));
  if (cur[FLAT_VEL_X] !== 0 || cur[FLAT_VEL_Y] !== 0 || flagged()) return null;
  const from = { x: cur[FLAT_POS_X], y: cur[FLAT_POS_Y] };
  const walk = { ...emptyInput(), direction: dir };
  for (let t = 0; t < ticks; t++) {
    w.setInput(0, walk);
    w.step();
    if (!w.isAlive(0)) return null;
  }
  if (!settle(JOINT_SETTLE_STILL_TICKS)) return null;
  if (flagged()) return null;
  const at = { x: cur[FLAT_POS_X], y: cur[FLAT_POS_Y] };
  if (pointSegmentDist(at, spawn, from) < WALK_OFF_GAP_PX) return null;
  return { from, st: cur.slice(), hidden: 0 };
}

export function walkOffStart(col: Collision, points: readonly SpawnPoint[], dirs: readonly (1 | -1)[], out?: { flags: number }): { J: Float64Array; walk: WalkOff } | null {
  const all = spawnPointsOf(col);
  for (const p of points) {
    for (const dir of dirs) {
      for (let ticks = 2; ticks <= WALK_OFF_MAX_TICKS; ticks += 2) {
        const r = walkOffRest(col, p, dir, ticks);
        if (r === null) continue;

        const away = serverSpawnPick(col, all, [{ x: r.from.x - dir * SPAWN_WALK_PX, y: r.from.y }]);
        if (away === null || away.pos.x !== p.x || away.pos.y !== p.y) continue;
        const pick = serverSpawnPick(col, all, [{ x: r.st[FLAT_POS_X], y: r.st[FLAT_POS_Y] }]);
        if (pick === null || pick.pos.x !== p.x || pick.pos.y !== p.y) continue;
        const J = jointRestStart(col, p, p, out, r);
        if (J === null) continue;

        if (J[FLAT_POS_X] !== r.st[FLAT_POS_X] || J[FLAT_POS_Y] !== r.st[FLAT_POS_Y] || J[J.length / 2 + FLAT_POS_X] !== r.from.x || J[J.length / 2 + FLAT_POS_Y] !== r.from.y) continue;
        return { J, walk: { spawn: { x: p.x, y: p.y }, dir, ticks } };
      }
    }
  }
  return null;
}

export function pointSegmentDist(p: { x: number; y: number }, u: { x: number; y: number }, v: { x: number; y: number }): number {
  const dx = v.x - u.x;
  const dy = v.y - u.y;
  const L = dx * dx + dy * dy;
  const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - u.x) * dx + (p.y - u.y) * dy) / L));
  return Math.hypot(p.x - (u.x + t * dx), p.y - (u.y + t * dy));
}
