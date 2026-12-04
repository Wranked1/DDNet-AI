import type { Vec2 } from "../core/vmath.ts";
import { vdistance } from "../core/vmath.ts";
import { Collision } from "../core/collision.ts";
import { TILE_AIR, TILE_DEATH, TILE_FREEZE, TILE_NOHOOK, TILE_SOLID } from "../core/tuning.ts";
import { loadMapCollision } from "../map/loadMap.ts";
import type { Rng } from "../nn/rng.ts";

export type Arena = { collision: Collision; spawns: Vec2[]; name: string };

const TILE_PX = 32;
const MIN_SPAWN_DIST_PX = 12 * TILE_PX;
const MAX_SPAWN_DIST_PX = 25 * TILE_PX;

const MAP_MIN_SPAWN_DIST_PX = 1 * TILE_PX;

const MAP_MAX_SPAWN_DIST_PX = 30 * TILE_PX;

const VARIANT_WEIGHTS: [string, number][] = [
  ["pit", 0.35],
  ["freeze", 0.3],
  ["box", 0.2],
  ["towers", 0.15],
];

function pickVariant(rng: Rng): string {
  const r = rng.nextFloat();
  let acc = 0;
  for (const [name, weight] of VARIANT_WEIGHTS) {
    acc += weight;
    if (r < acc) return name;
  }
  return VARIANT_WEIGHTS[VARIANT_WEIGHTS.length - 1][0];
}

function randInt(rng: Rng, lo: number, hi: number): number {
  const h = Math.max(lo, hi);
  return lo + Math.floor(rng.nextFloat() * (h - lo + 1));
}

class Grid {
  readonly width: number;
  readonly height: number;
  readonly tiles: Uint8Array;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.tiles = new Uint8Array(width * height).fill(TILE_AIR);
  }

  set(x: number, y: number, v: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.tiles[y * this.width + x] = v;
  }

  get(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return TILE_SOLID;
    return this.tiles[y * this.width + x];
  }

  fillRect(x0: number, y0: number, x1: number, y1: number, v: number): void {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) this.set(x, y, v);
    }
  }
}

function addBorder(grid: Grid): void {
  const { width, height } = grid;
  grid.fillRect(0, 0, width - 1, 1, TILE_SOLID);
  grid.fillRect(0, height - 2, width - 1, height - 1, TILE_SOLID);
  grid.fillRect(0, 0, 1, height - 1, TILE_SOLID);
  grid.fillRect(width - 2, 0, width - 1, height - 1, TILE_SOLID);
}

type Platform = { x0: number; x1: number; row: number };

function addPlatforms(grid: Grid, rng: Rng, floorRow: number, count: number): Platform[] {
  const platforms: Platform[] = [];
  for (let i = 0; i < count; i++) {
    const len = randInt(rng, 4, 8);
    const x0 = randInt(rng, 4, grid.width - 6 - len);
    const row = randInt(rng, 6, floorRow - 4);
    grid.fillRect(x0, row, x0 + len - 1, row, TILE_SOLID);
    platforms.push({ x0, x1: x0 + len - 1, row });
  }
  return platforms;
}

function buildBox(grid: Grid, rng: Rng, floorRow: number): void {
  grid.fillRect(2, floorRow, grid.width - 3, floorRow, TILE_SOLID);
  addPlatforms(grid, rng, floorRow, randInt(rng, 2, 3));
}

function buildPit(grid: Grid, rng: Rng, floorRow: number): void {
  const width = grid.width;
  const gapWidth = Math.max(6, Math.round(width * 0.16));
  const gapStart = Math.round((width - gapWidth) / 2);
  const gapEnd = gapStart + gapWidth - 1;
  grid.fillRect(2, floorRow, gapStart - 1, floorRow, TILE_SOLID);
  grid.fillRect(gapEnd + 1, floorRow, width - 3, floorRow, TILE_SOLID);
  grid.fillRect(gapStart, floorRow + 2, gapEnd, floorRow + 2, TILE_DEATH);

  const bridgeRow = floorRow - randInt(rng, 4, 6);
  const bridgeX0 = Math.max(2, gapStart - 2);
  const bridgeX1 = Math.min(width - 3, gapEnd + 2);
  grid.fillRect(bridgeX0, bridgeRow, bridgeX1, bridgeRow, TILE_SOLID);

  addPlatforms(grid, rng, floorRow, randInt(rng, 2, 3));
}

function buildFreeze(grid: Grid, rng: Rng, floorRow: number): void {
  grid.fillRect(2, floorRow, grid.width - 3, floorRow, TILE_SOLID);
  const platforms = addPlatforms(grid, rng, floorRow, randInt(rng, 2, 3));

  const patchLen = randInt(rng, 6, 10);
  const patchStart = Math.round(grid.width * 0.42);
  grid.fillRect(patchStart, floorRow, patchStart + patchLen - 1, floorRow, TILE_FREEZE);

  const p = platforms[0];
  if (p) grid.fillRect(p.x0, p.row, p.x1, p.row, TILE_FREEZE);
}

function buildTowers(grid: Grid, rng: Rng, floorRow: number): void {
  grid.fillRect(2, floorRow, grid.width - 3, floorRow, TILE_SOLID);
  let x = randInt(rng, 4, 6);
  while (x < grid.width - 6) {
    const towerHeight = randInt(rng, 4, 10);
    const towerWidth = randInt(rng, 1, 2);
    grid.fillRect(x, floorRow - towerHeight, x + towerWidth - 1, floorRow - 1, TILE_SOLID);
    x += towerWidth + randInt(rng, 4, 8);
  }
}

function findSpawnCandidates(grid: Grid): Vec2[] {
  const out: Vec2[] = [];
  for (let y = 1; y < grid.height - 1; y++) {
    for (let x = 1; x < grid.width - 1; x++) {
      if (grid.get(x, y) !== TILE_AIR) continue;
      if (grid.get(x, y + 1) !== TILE_SOLID) continue;
      out.push({ x: x * TILE_PX + TILE_PX / 2, y: y * TILE_PX + TILE_PX / 2 });
    }
  }
  return out;
}

function pickSpawnPair(
  candidates: Vec2[],
  rng: Rng,
  minDist: number = MIN_SPAWN_DIST_PX,
  maxDist: number = MAX_SPAWN_DIST_PX,
): [Vec2, Vec2] {
  if (candidates.length < 2) throw new Error("arena: fewer than 2 valid spawn candidates");
  for (let attempt = 0; attempt < 200; attempt++) {
    const a = candidates[Math.floor(rng.nextFloat() * candidates.length)];
    const b = candidates[Math.floor(rng.nextFloat() * candidates.length)];
    if (a === b) continue;
    const d = vdistance(a, b);
    if (d >= minDist && d <= maxDist) return [a, b];
  }

  const pick = Math.floor(rng.nextFloat() * candidates.length) % candidates.length;
  const other = (pick + 1 + Math.floor(rng.nextFloat() * (candidates.length - 1))) % candidates.length;
  let best: [Vec2, Vec2] = [candidates[pick], candidates[other]];
  let bestScore = Infinity;
  const n = Math.min(candidates.length, 200);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const d = vdistance(candidates[i], candidates[j]);
      const score = d < minDist ? minDist - d : d > maxDist ? d - maxDist : 0;
      if (score < bestScore) {
        bestScore = score;
        best = [candidates[i], candidates[j]];
        if (score === 0) return best;
      }
    }
  }
  return best;
}

export function makeArena(rng: Rng, opts?: { variant?: string; width?: number; height?: number }): Arena {
  const variant = opts?.variant ?? pickVariant(rng);
  const width = opts?.width ?? 48 + Math.floor(rng.nextFloat() * 6);
  const height = opts?.height ?? 28 + Math.floor(rng.nextFloat() * 5);
  const grid = new Grid(width, height);
  addBorder(grid);
  const floorRow = height - 5;

  if (variant === "pit") buildPit(grid, rng, floorRow);
  else if (variant === "freeze") buildFreeze(grid, rng, floorRow);
  else if (variant === "towers") buildTowers(grid, rng, floorRow);
  else buildBox(grid, rng, floorRow);

  const candidates = findSpawnCandidates(grid);
  const spawns = pickSpawnPair(candidates, rng);

  return { collision: new Collision(width, height, grid.tiles), spawns, name: variant };
}

const ENTITY_OFFSET = 191;
const TILE_SPAWN = ENTITY_OFFSET + 1;
const TILE_SPAWN_RED = ENTITY_OFFSET + 2;
const TILE_SPAWN_BLUE = ENTITY_OFFSET + 3;

type ParsedMap = { collision: Collision; candidates: Vec2[]; name: string };
const mapCache = new Map<string, ParsedMap>();

export function arenaFromMap(path: string, rng: Rng): Arena {
  let cached = mapCache.get(path);
  if (cached === undefined) {
    const map = loadMapCollision(path);
    const { collision, width, height, name } = map;
    const entitySpawns: Vec2[] = [];
    const standable: Vec2[] = [];
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const tile = collision.tiles[y * width + x];
        if (tile === TILE_SPAWN || tile === TILE_SPAWN_RED || tile === TILE_SPAWN_BLUE) {
          entitySpawns.push({ x: x * TILE_PX + TILE_PX / 2, y: y * TILE_PX + TILE_PX / 2 });
          continue;
        }
        if (tile !== TILE_AIR) continue;

        const below = collision.tiles[(y + 1) * width + x];
        if (below !== TILE_SOLID && below !== TILE_NOHOOK) continue;
        standable.push({ x: x * TILE_PX + TILE_PX / 2, y: y * TILE_PX + TILE_PX / 2 });
      }
    }

    const candidates = entitySpawns.length >= 2 ? entitySpawns : standable;
    cached = { collision, candidates, name };
    mapCache.set(path, cached);
  }
  const spawns = pickSpawnPair(cached.candidates, rng, MAP_MIN_SPAWN_DIST_PX, MAP_MAX_SPAWN_DIST_PX);
  return { collision: cached.collision, spawns, name: cached.name };
}

export function crowdArenaFromMap(path: string, rng: Rng, n: number): Arena {
  for (let attempt = 0; attempt < 64; attempt++) {
    const arena = arenaFromMap(path, rng);
    const pool = mapCache.get(path)?.candidates ?? [];
    const spawns = arena.spawns.slice(0, Math.max(1, n));
    while (spawns.length < n) {
      const free = pool.filter((c) => spawns.every((s) => (s.x !== c.x || s.y !== c.y) && vdistance(s, c) <= MAP_MAX_SPAWN_DIST_PX));
      if (free.length === 0) break;
      spawns.push(free[Math.floor(rng.nextFloat() * free.length)]);
    }
    if (spawns.length === n) return { ...arena, spawns };
  }
  throw new Error(`${path}: no ${n} spawn tiles within ${MAP_MAX_SPAWN_DIST_PX}px of each other`);
}
