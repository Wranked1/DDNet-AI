import type { Collision } from "../core/collision.ts";
import { TILE_DEATH, TILE_FREEZE, TILE_NOHOOK, TILE_NPC_DISABLE, TILE_NPC_ENABLE, TILE_SOLID, TILE_SOLO_DISABLE, TILE_TELEIN, TILE_TELEINEVIL } from "../core/tuning.ts";
import type { Crossing, TileBox, WalkLeg, WallRoute } from "./crossing.ts";
import { hookableAnchor, inAnyBox, inBox, shiftBox, shiftCrossing, wallRouteOk } from "./crossing.ts";
import { findRoute, spawnTiles } from "../plan/route.ts";

export type WbSide = "left" | "right";

export type WbSideDef = {

  zone: readonly TileBox[];

  approach: readonly TileBox[];

  leash: readonly TileBox[];

  spots: readonly { tx: number; ty: number }[];

  watch: { tx: number; ty: number };

  crossing: Crossing;
};

export type WbDef = {
  name: string;
  left: WbSideDef;
  right: WbSideDef;

  avoid: readonly TileBox[];

  crossings: readonly Crossing[];

  size: { w: number; h: number };

  oneSided?: WbSide;

  noRouteNote?: string;

  guard?: false;
};

export const WB_LEASH_TILES = 3;

function grow(b: TileBox, n: number): TileBox {
  return { x0: b.x0 - n, y0: b.y0 - n, x1: b.x1 + n, y1: b.y1 + n };
}

function side(zone: TileBox[], approach: TileBox[], spots: { tx: number; ty: number }[], watch: { tx: number; ty: number }, crossing: Crossing): WbSideDef {
  return { zone, approach, leash: [...zone.map((b) => grow(b, WB_LEASH_TILES)), ...approach], spots, watch, crossing };
}

const MIRROR = 234;
const mirrorBox = (b: TileBox): TileBox => ({ x0: MIRROR - b.x1, y0: b.y0, x1: MIRROR - b.x0, y1: b.y1 });

const FROM: TileBox[] = [
  { x0: 103, y0: 29, x1: 131, y1: 35 },
  { x0: 107, y0: 36, x1: 127, y1: 50 },
];
const CHAMBER: TileBox = { x0: 108, y0: 36, x1: 126, y1: 50 };

const LEFT_WALL: WallRoute = {
  anchors: [
    { tx: 95, ty: 56 },
    { tx: 95, ty: 55 },
    { tx: 95, ty: 54 },
    { tx: 95, ty: 57 },
    { tx: 95, ty: 53 },
  ],
  shelf: [{ x0: 93, y0: 80, x1: 104, y1: 84 }],
  room: [{ x0: 99, y0: 59, x1: 107, y1: 63 }],
  lastRow: 58,
  missRow: 64,
};
const LEFT_TUBE: Crossing = {
  label: "the left freeze tube",
  from: FROM,
  chamber: CHAMBER,
  start: { tx: 104, ty: 35 },
  anchors: [
    { tx: 107, ty: 37 },
    { tx: 107, ty: 38 },
    { tx: 107, ty: 39 },
    { tx: 105, ty: 40 },
    { tx: 106, ty: 40 },
    { tx: 107, ty: 40 },
    { tx: 103, ty: 39 },
    { tx: 102, ty: 38 },
  ],

  directAnchors: [7, 0, 6],

  landing: [{ x0: 95, y0: 41, x1: 103, y1: 50 }],

  exit: [
    { x0: 87, y0: 51, x1: 92, y1: 63 },
    { x0: 87, y0: 64, x1: 91, y1: 65 },
  ],
  exitTile: { tx: 89, ty: 60 },

  hall: [
    { x0: 79, y0: 67, x1: 104, y1: 79 },
    { x0: 78, y0: 79, x1: 104, y1: 87 },
  ],
  hallTile: { tx: 90, ty: 79 },
  toward: -1,
  wall: LEFT_WALL,
};
const RIGHT_TUBE: Crossing = {
  label: "the right freeze tube",
  from: FROM,
  chamber: CHAMBER,
  start: { tx: 130, ty: 35 },
  anchors: LEFT_TUBE.anchors.map((a) => ({ tx: MIRROR - a.tx, ty: a.ty })),
  directAnchors: LEFT_TUBE.directAnchors,
  landing: LEFT_TUBE.landing.map(mirrorBox),
  exit: LEFT_TUBE.exit.map(mirrorBox),
  exitTile: { tx: MIRROR - LEFT_TUBE.exitTile.tx, ty: LEFT_TUBE.exitTile.ty },
  hall: (LEFT_TUBE.hall ?? []).map(mirrorBox),
  hallTile: { tx: MIRROR - 90, ty: 79 },
  toward: 1,
  wall: {
    ...LEFT_WALL,
    anchors: LEFT_WALL.anchors.map((a) => ({ tx: MIRROR - a.tx, ty: a.ty })),
    shelf: LEFT_WALL.shelf.map(mirrorBox),
    room: LEFT_WALL.room.map(mirrorBox),
  },
};

const L1: TileBox = { x0: 79, y0: 67, x1: 104, y1: 79 };
const L2: TileBox = { x0: 78, y0: 79, x1: 104, y1: 87 };
const LEFT_APPROACH: TileBox = { x0: 84, y0: 41, x1: 103, y1: 66 };

export const WB_GUARD = process.env.WB_GUARD !== "0";

export const WB_CHAIN = WB_GUARD && process.env.WB_CHAIN === "1";
const LEFT_SPOTS = WB_GUARD ? [{ tx: 83, ty: 79 }, { tx: 94, ty: 84 }, { tx: 101, ty: 84 }] : [{ tx: 94, ty: 84 }, { tx: 82, ty: 79 }, { tx: 101, ty: 84 }];

const RIGHT_SPOTS = WB_GUARD
  ? [{ tx: MIRROR - 83, ty: 79 }, { tx: MIRROR - 94, ty: 84 }, { tx: MIRROR - 101, ty: 84 }]
  : [{ tx: 152, ty: 79 }, { tx: MIRROR - 94, ty: 84 }, { tx: MIRROR - 101, ty: 84 }];

const LEFT_WATCH = { tx: 89, ty: 79 };

const COPY_LOVE_BOX: WbDef = {
  name: "Copy Love Box",
  left: side([L1, L2], [LEFT_APPROACH], LEFT_SPOTS, LEFT_WATCH, LEFT_TUBE),
  right: side(
    [mirrorBox(L1), mirrorBox(L2)],
    [mirrorBox(LEFT_APPROACH)],
    RIGHT_SPOTS,
    { tx: MIRROR - LEFT_WATCH.tx, ty: LEFT_WATCH.ty },
    RIGHT_TUBE,
  ),
  avoid: [{ x0: 96, y0: 12, x1: 140, y1: 24 }],
  crossings: [LEFT_TUBE, RIGHT_TUBE],
  size: { w: 387, h: 250 },
};

const NO_ROUTE_NOTE = "routes kept out of the open room under the chamber";
export const MEGA_NO_ROUTE: TileBox = { x0: 96, y0: 51, x1: 138, y1: 63 };
const MEGA_LEFT_TUBE: Crossing = { ...LEFT_TUBE, noRoute: [MEGA_NO_ROUTE] };
const MEGA_RIGHT_TUBE: Crossing = { ...RIGHT_TUBE, noRoute: [MEGA_NO_ROUTE] };
const COPY_LOVE_BOX_MEGA: WbDef = {
  ...COPY_LOVE_BOX,
  name: "Copy Love Box Mega",
  noRouteNote: NO_ROUTE_NOTE,
  left: { ...COPY_LOVE_BOX.left, crossing: MEGA_LEFT_TUBE },
  right: { ...COPY_LOVE_BOX.right, crossing: MEGA_RIGHT_TUBE },
  crossings: [MEGA_LEFT_TUBE, MEGA_RIGHT_TUBE],
};

function shiftSide(s: WbSideDef, dx: number, dy: number): WbSideDef {
  return {
    zone: s.zone.map((b) => shiftBox(b, dx, dy)),
    approach: s.approach.map((b) => shiftBox(b, dx, dy)),
    leash: s.leash.map((b) => shiftBox(b, dx, dy)),
    spots: s.spots.map((p) => ({ tx: p.tx + dx, ty: p.ty + dy })),
    watch: { tx: s.watch.tx + dx, ty: s.watch.ty + dy },
    crossing: shiftCrossing(s.crossing, dx, dy),
  };
}

function shiftDef(d: WbDef, name: string, dx: number, dy: number, size: { w: number; h: number }): WbDef {
  const left = shiftSide(d.left, dx, dy);
  const right = shiftSide(d.right, dx, dy);
  return { name, left, right, avoid: d.avoid.map((b) => shiftBox(b, dx, dy)), crossings: [left.crossing, right.crossing], size, ...(d.noRouteNote !== undefined ? { noRouteNote: d.noRouteNote } : {}) };
}

function shiftSplitDef(d: WbDef, name: string, dxL: number, dxR: number, dy: number, size: { w: number; h: number }): WbDef {
  const l = shiftSide(d.left, dxL, dy);
  const r = shiftSide(d.right, dxR, dy);
  const across = (a: TileBox, b: TileBox): TileBox => ({ x0: a.x0, y0: Math.min(a.y0, b.y0), x1: b.x1, y1: Math.max(a.y1, b.y1) });
  const from = l.crossing.from.map((b, i) => across(b, r.crossing.from[i]));
  const chamber = across(l.crossing.chamber, r.crossing.chamber);
  const left = { ...l, crossing: { ...l.crossing, from, chamber } };
  const right = { ...r, crossing: { ...r.crossing, from, chamber } };
  const avoid = [dxL, dxR].flatMap((dx) => d.avoid.map((b) => shiftBox(b, dx, dy)));
  return { name, left, right, avoid, crossings: [left.crossing, right.crossing], size };
}

const COPY_THE_BOX_TF: WbDef = {
  ...shiftSplitDef(COPY_LOVE_BOX, "Copy The Box TF", 175, 177, 28, { w: 650, h: 400 }),
  avoid: [{ x0: 271, y0: 40, x1: 317, y1: 52 }],
};

const CLB2S_DY = 10;
const CLB2S_RIGHT_TUBE: Crossing = {
  ...shiftCrossing(RIGHT_TUBE, 0, CLB2S_DY),

  from: [
    { x0: 79, y0: 37, x1: 119, y1: 45 },
    { x0: 88, y0: 46, x1: 127, y1: 60 },
  ],

  chamber: { x0: 88, y0: 46, x1: 115, y1: 60 },

  approachDepth: 5,
  start: { tx: 117, ty: 45 },

  anchors: [
    { tx: 119, ty: 49 },
    { tx: 118, ty: 50 },
    { tx: 116, ty: 50 },
    { tx: 114, ty: 50 },
    { tx: 112, ty: 50 },
    { tx: 111, ty: 50 },
    { tx: 111, ty: 49 },
    { tx: 111, ty: 48 },
    { tx: 111, ty: 47 },
    { tx: 111, ty: 46 },
  ],

  directAnchors: [0, 1, 7],

  leadAim: true,

  landing: [{ x0: 132, y0: 51, x1: 139, y1: 60 }],

  jumpOff: [{ x0: 84, y0: 45, x1: 87, y1: 45 }],
};

const CLB2S_TUBE: TileBox = { x0: 129, y0: 51, x1: 131, y1: 60 };
const CLB2S_RIGHT: WbSideDef = { ...shiftSide(COPY_LOVE_BOX.right, 0, CLB2S_DY), crossing: CLB2S_RIGHT_TUBE };

const COPY_LOVE_BOX_2S: WbDef = {
  name: "Copy Love Box 2s",
  left: CLB2S_RIGHT,
  right: CLB2S_RIGHT,
  avoid: [{ x0: 81, y0: 6, x1: 113, y1: 19 }],
  crossings: [CLB2S_RIGHT_TUBE],
  size: { w: 425, h: 400 },
  oneSided: "right",
};

function shift2s(name: string, dx: number, dy: number, size: { w: number; h: number }): WbDef {
  const right = shiftSide(COPY_LOVE_BOX_2S.right, dx, dy);
  return { ...COPY_LOVE_BOX_2S, name, left: right, right, avoid: COPY_LOVE_BOX_2S.avoid.map((b) => shiftBox(b, dx, dy)), crossings: [right.crossing], size };
}

const ME_SPAWN_COMPLEX: TileBox = { x0: 17, y0: 149, x1: 95, y1: 186 };

const ME_CLIMB_TOP: TileBox = { x0: 17, y0: 142, x1: 95, y1: 148 };
const ME_START_ROOM: TileBox = { x0: 17, y0: 130, x1: 115, y1: 141 };
const ME_SMALL_ROOM: TileBox = { x0: 32, y0: 93, x1: 57, y1: 101 };
const ME_TOP_ROOM: TileBox = { x0: 32, y0: 36, x1: 66, y1: 51 };
const ME_ARENA: TileBox = { x0: 191, y0: 45, x1: 250, y1: 64 };

const ME_MOUTH: TileBox = { x0: 176, y0: 52, x1: 190, y1: 63 };
const ME_LEGS: readonly WalkLeg[] = [

  { label: "the climb", from: [ME_SPAWN_COMPLEX], to: { zone: [{ x0: 17, y0: 144, x1: 95, y1: 148 }], spot: { tx: 43, ty: 148 }, alt: [{ tx: 48, ty: 148 }, { tx: 69, ty: 148 }] } },
  { label: "up into the start room", from: [ME_CLIMB_TOP], to: { zone: [{ x0: 17, y0: 131, x1: 115, y1: 141 }], spot: { tx: 39, ty: 141 } } },

  { label: "teleporter 13", from: [ME_START_ROOM], to: { zone: [{ x0: 33, y0: 94, x1: 56, y1: 100 }], spot: { tx: 36, ty: 100 }, tele: true, minSpeed: { dx: 1, dy: 0, v: 3 } } },

  { label: "teleporter 15", brake: true, from: [ME_SMALL_ROOM], to: { zone: [{ x0: 33, y0: 36, x1: 66, y1: 46 }], spot: { tx: 40, ty: 46 }, tele: true } },

  { label: "the corridor", brake: true, planWork: 1_000_000, from: [ME_TOP_ROOM, { x0: 48, y0: 52, x1: 161, y1: 63 }], to: { zone: [{ x0: 162, y0: 53, x1: 175, y1: 63 }], spot: { tx: 168, ty: 63 } } },
  { label: "into the arena", from: [{ x0: 162, y0: 52, x1: 190, y1: 63 }, ME_ARENA] },
];
const ME_WAY: Crossing = {
  label: "the way to the arena",
  from: ME_LEGS.flatMap((l) => l.from),
  chamber: ME_SPAWN_COMPLEX,
  start: { tx: 47, ty: 185 },
  anchors: [],
  landing: [],

  exit: [ME_ARENA, ME_MOUTH],
  exitTile: { tx: 197, ty: 63 },
  toward: 1,
  legs: ME_LEGS,

  needs: [
    { label: "the solo-off row of the top room's hole", box: { x0: 49, y0: 49, x1: 66, y1: 49 }, tile: TILE_SOLO_DISABLE },
    { label: "the collision-off column at the corridor's left end", box: { x0: 47, y0: 58, x1: 47, y1: 63 }, tile: TILE_NPC_DISABLE },
    { label: "the collision-on column beside it", box: { x0: 48, y0: 58, x1: 48, y1: 63 }, tile: TILE_NPC_ENABLE },
  ],
};
const ME_ZONE: TileBox[] = [ME_ARENA, ME_MOUTH];

const ME_APPROACH: TileBox[] = [{ x0: 162, y0: 52, x1: 175, y1: 63 }];

const ME_SPOTS = [
  { tx: 197, ty: 63 },
  { tx: 207, ty: 55 },
  { tx: 181, ty: 59 },
];

const ME_WATCH = { tx: 190, ty: 60 };
const ME_SIDE: WbSideDef = side(ME_ZONE, ME_APPROACH, ME_SPOTS, ME_WATCH, ME_WAY);
const MULTEASYMAP: WbDef = {
  name: "Multeasymap",
  left: ME_SIDE,
  right: ME_SIDE,

  avoid: [{ x0: 43, y0: 52, x1: 47, y1: 66 }],
  crossings: [ME_WAY],
  size: { w: 762, h: 212 },
  oneSided: "left",
  guard: false,
};

export const WAYBLOCKS: readonly WbDef[] = [COPY_LOVE_BOX, shiftDef(COPY_LOVE_BOX, "Copy Love Box JoniTee", 182, 212, { w: 600, h: 600 }), COPY_THE_BOX_TF, MULTEASYMAP];

export const HALL_X0 = 76;
export const HALL_Y0 = 64;
export const HALL_CORE: readonly string[] = [
  ".......#~~~.....~~~~....###############~~~~~###############....~~~~.....~~~#.......",
  ".......#~~~.....~~~#....#~~~~~~~~~~~...........~~~~~~~~~~~#....#~~~.....~~~#.......",
  "...########~~~~~####....#~...~~.....................~~...~#....####~~~~~########...",
  "...#~~~~~~~~~~~~~~~#~~~~##...~~.....................~~...##~~~~#~~~~~~~~~~~~~~~#...",
  "...#.........................~~.....................~~.........................#...",
  "...#.........................~~.....................~~.........................#...",
  "...#.........................~~.....................~~.........................#...",
  "####.........................~~.....................~~.........................####",
  "~~~~.........................~~.....................~~.........................~~~~",
  "~~~~.........................~~.....................~~.........................~~~~",
  "~~~~.........................~~.....................~~.........................~~~~",
  ".~~~.........................##.....................##.........................~~~.",
  ".~~~.........................#########################.........................~~~.",
  ".~~~.........................~~~~~~~~.........~~~~~~~~.........................~~~.",
  ".~~~.........................~~~~~~~...~~~~~...~~~~~~~.........................~~~.",
  ".~~~.........................~~~#~...~~~~~~~~~...~#~~~.........................~~~.",
  ".################............~~~#...~~~~~~~~~~~...#~~~............################.",
  "..~#~~~~~~~~~~~~~............~~~~###~~~~~~~~~~~###~~~~............~~~~~~~~~~~~~#~..",
  "..~#~~~~~~~~~~~~~............~~~~~~~~~~~~~~~~~~~~~~~~~............~~~~~~~~~~~~~#~..",
  "..~#~~~~~~~~~~~~~............~~.....................~~............~~~~~~~~~~~~~#~..",
  "..~#~~~~~~~~~~~~~............~~.....................~~............~~~~~~~~~~~~~#~..",
  "..~#########~~~##############~~.....................~~##############~~~#########~..",
  "..~~~~~~~~~#~~~#~~~~~~~~~~~~~~~.....................~~~~~~~~~~~~~~~#~~~#~~~~~~~~~..",
  "..~~~~~~~~##~~~##~~~~~~~~~~~~~~.....................~~~~~~~~~~~~~~##~~~##~~~~~~~~..",
  ".............................~~.....................~~.............................",
  ".............................~~.....................~~.............................",
  ".............................~~.....................~~.............................",
  ".............................~~.....................~~.............................",
  ".............................~~.....................~~.............................",
];

export function standable(col: Collision, tx: number, ty: number): boolean {
  if (tx < 0 || ty < 0 || tx >= col.width || ty + 1 >= col.height) return false;
  const px = tx * 32 + 16;
  const py = ty * 32 + 16;
  if (col.isSolid(px, py) || col.isFreeze(px, py) || col.isDeath(px, py)) return false;
  return col.isSolid(px, py + 32);
}

const HALL_W = HALL_CORE[0].length;
const HALL_H = HALL_CORE.length;

const hallClasses = Uint8Array.from(HALL_CORE.join(""), (c) => (c === "#" ? 1 : c === "~" ? 2 : c === "X" ? 3 : 0));

const HALL_MATCH = 0.95;

const SAMPLE_MIN = 0.8;
const sampleAt: number[] = [];
{
  let nonAir = 0;
  let air = 0;
  for (let i = 0; i < hallClasses.length; i++) {
    if (hallClasses[i] !== 0) {
      if (nonAir++ % 25 === 0) sampleAt.push(i);
    } else if (air++ % 150 === 0) sampleAt.push(i);
  }
}
const SAMPLE_X = Int32Array.from(sampleAt, (i) => i % HALL_W);
const SAMPLE_Y = Int32Array.from(sampleAt, (i) => Math.trunc(i / HALL_W));
const SAMPLE_C = Uint8Array.from(sampleAt, (i) => hallClasses[i]);

function hallGrid(col: Collision): Uint8Array {
  const tiles = col.tiles;
  const grid = new Uint8Array(col.width * col.height);
  for (let i = 0; i < grid.length; i++) {
    const t = tiles[i];
    grid[i] = t === TILE_SOLID || t === TILE_NOHOOK ? 1 : t === TILE_FREEZE ? 2 : t === TILE_DEATH ? 3 : 0;
  }
  return grid;
}

export function findHallOffset(col: Collision): { dx: number; dy: number; match: number } | null {
  const w = col.width;
  const h = col.height;
  if (w < HALL_W || h < HALL_H) return null;
  const grid = hallGrid(col);
  const n = SAMPLE_C.length;
  const sampleOff = new Int32Array(n);
  for (let k = 0; k < n; k++) sampleOff[k] = SAMPLE_Y[k] * w + SAMPLE_X[k];

  const sampleLimit = Math.floor(n * (1 - SAMPLE_MIN) + 1e-9);
  const total = HALL_W * HALL_H;
  const limit = Math.floor(total * (1 - HALL_MATCH) + 1e-9);
  let bestMis = limit + 1;
  let best: { dx: number; dy: number } | null = null;
  for (let oy = 0; oy + HALL_H <= h; oy++) {
    for (let ox = 0; ox + HALL_W <= w; ox++) {
      const base = oy * w + ox;
      let mis = 0;
      for (let k = 0; k < n && mis <= sampleLimit; k++) if (grid[base + sampleOff[k]] !== SAMPLE_C[k]) mis++;
      if (mis > sampleLimit) continue;

      mis = 0;
      const max = bestMis - 1;
      for (let y = 0; y < HALL_H && mis <= max; y++) {
        const g = base + y * w;
        const s = y * HALL_W;
        for (let x = 0; x < HALL_W; x++) if (grid[g + x] !== hallClasses[s + x]) mis++;
      }
      if (mis <= max) {
        bestMis = mis;
        best = { dx: ox - HALL_X0, dy: oy - HALL_Y0 };
      }
    }
  }
  return best === null ? null : { ...best, match: 1 - bestMis / total };
}

const HALF_COLS: readonly (readonly [number, number])[] = [[0, 40], [42, 82]];

const HALF_MATCH = 0.94;
const HALF_DX_APART = 2;

const HALF_SAMPLE_MIN = 0.8;
type HalfPattern = { x0: number; w: number; cls: Uint8Array; sx: Int32Array; sy: Int32Array; sc: Uint8Array };

function columnsPattern(c0: number, c1: number): HalfPattern {
  const w = c1 - c0 + 1;
  const cls = new Uint8Array(w * HALL_H);
  for (let y = 0; y < HALL_H; y++) for (let x = 0; x < w; x++) cls[y * w + x] = hallClasses[y * HALL_W + c0 + x];

  const at: number[] = [];
  let nonAir = 0;
  let air = 0;
  for (let i = 0; i < cls.length; i++) {
    if (cls[i] !== 0) {
      if (nonAir++ % 10 === 0) at.push(i);
    } else if (air++ % 60 === 0) at.push(i);
  }
  return { x0: HALL_X0 + c0, w, cls, sx: Int32Array.from(at, (i) => i % w), sy: Int32Array.from(at, (i) => Math.trunc(i / w)), sc: Uint8Array.from(at, (i) => cls[i]) };
}
const halfPatterns: HalfPattern[] = HALF_COLS.map(([c0, c1]) => columnsPattern(c0, c1));

const SIDE_COLS: readonly [number, number] = [54, 82];

const SIDE_MATCH = 0.95;
const sidePattern: HalfPattern = columnsPattern(SIDE_COLS[0], SIDE_COLS[1]);

type HalfScan = { p: HalfPattern; off: Int32Array; sampleLimit: number; limit: number };

function halfScan(p: HalfPattern, w: number, match = HALF_MATCH): HalfScan {
  const n = p.sc.length;
  const off = new Int32Array(n);
  for (let k = 0; k < n; k++) off[k] = p.sy[k] * w + p.sx[k];

  return { p, off, sampleLimit: Math.floor(n * (1 - HALF_SAMPLE_MIN) + 1e-9), limit: Math.floor(p.cls.length * (1 - match) + 1e-9) };
}

function halfMisAt(grid: Uint8Array, w: number, s: HalfScan, ox: number, oy: number): number {
  const p = s.p;
  const off = s.off;
  const sampleLimit = s.sampleLimit;
  const limit = s.limit;
  const base = oy * w + ox;
  let mis = 0;
  for (let k = 0; k < off.length && mis <= sampleLimit; k++) if (grid[base + off[k]] !== p.sc[k]) mis++;
  if (mis > sampleLimit) return -1;
  mis = 0;
  for (let y = 0; y < HALL_H && mis <= limit; y++) {
    const g = base + y * w;
    const r = y * p.w;
    for (let x = 0; x < p.w; x++) if (grid[g + x] !== p.cls[r + x]) mis++;
  }
  return mis <= limit ? mis : -1;
}

export function findHallHalves(col: Collision): { dxL: number; dxR: number; dy: number; matchL: number; matchR: number } | null {
  const w = col.width;
  const h = col.height;
  const [lp, rp] = halfPatterns;
  if (w < lp.w || h < HALL_H) return null;
  const grid = hallGrid(col);
  const ls = halfScan(lp, w);
  const rs = halfScan(rp, w);
  let best: { dxL: number; dxR: number; dy: number; misL: number; misR: number } | null = null;
  for (let oy = 0; oy + HALL_H <= h; oy++) {
    for (let ox = 0; ox + lp.w <= w; ox++) {
      const misL = halfMisAt(grid, w, ls, ox, oy);
      if (misL < 0) continue;
      const dxL = ox - lp.x0;
      for (let d = -HALF_DX_APART; d <= HALF_DX_APART; d++) {
        const rx = rp.x0 + dxL + d;
        if (d === 0 || rx < 0 || rx + rp.w > w) continue;
        const misR = halfMisAt(grid, w, rs, rx, oy);
        if (misR >= 0 && (best === null || misL + misR < best.misL + best.misR)) best = { dxL, dxR: dxL + d, dy: oy - HALL_Y0, misL, misR };
      }
    }
  }
  if (best === null) return null;
  return { dxL: best.dxL, dxR: best.dxR, dy: best.dy, matchL: 1 - best.misL / lp.cls.length, matchR: 1 - best.misR / rp.cls.length };
}

export type RightSide = { dx: number; dy: number; match: number; mis: number };

export function findRightSides(col: Collision): RightSide[] {
  const w = col.width;
  const h = col.height;
  const p = sidePattern;
  if (w < p.w || h < HALL_H) return [];
  const grid = hallGrid(col);
  const s = halfScan(p, w, SIDE_MATCH);
  const found: { dx: number; dy: number; mis: number }[] = [];
  for (let oy = 0; oy + HALL_H <= h; oy++) {
    for (let ox = 0; ox + p.w <= w; ox++) {
      const mis = halfMisAt(grid, w, s, ox, oy);
      if (mis >= 0) found.push({ dx: ox - p.x0, dy: oy - HALL_Y0, mis });
    }
  }

  return found.sort((a, b) => a.mis - b.mis).map((f) => ({ dx: f.dx, dy: f.dy, match: 1 - f.mis / p.cls.length, mis: f.mis }));
}

export function findRightSide(col: Collision): { dx: number; dy: number; match: number } | null {
  return findRightSides(col)[0] ?? null;
}

const LEFT_SIDE_COLS: readonly [number, number] = [0, 28];
const leftSidePattern: HalfPattern = columnsPattern(LEFT_SIDE_COLS[0], LEFT_SIDE_COLS[1]);

export type HallSides = { dx: number; dy: number; matchL: number; matchR: number };

export function findHallSides(col: Collision, rights: readonly RightSide[] = findRightSides(col)): HallSides[] {
  const w = col.width;
  if (w < HALL_W || col.height < HALL_H || rights.length === 0) return [];
  const grid = hallGrid(col);
  const ls = halfScan(leftSidePattern, w, SIDE_MATCH);
  const leftTiles = leftSidePattern.cls.length;
  const found: (HallSides & { mis: number })[] = [];
  for (const r of rights) {
    const lx = leftSidePattern.x0 + r.dx;

    if (lx < 0) continue;
    const misL = halfMisAt(grid, w, ls, lx, HALL_Y0 + r.dy);
    if (misL < 0) continue;
    found.push({ dx: r.dx, dy: r.dy, matchL: 1 - misL / leftTiles, matchR: r.match, mis: misL + r.mis });
  }

  return found.sort((a, b) => a.mis - b.mis).map(({ mis: _m, ...h }) => h);
}

const ROOM_Y0 = 51;
const ROOM_CORE: readonly string[] = [
  ".......#~~~........~####~~~#####~~~~~~~~~~~~~~~~~~~#####~~~####~........~~~#.......",
  ".......#~~~.......~~~~~~~~~#...#~~~~~~~~~~~~~~~~~~~#...#~~~~~~~~~.......~~~#.......",
  ".......#~~~......~~#############################################~~......~~~#.......",
  ".......#~~~......~~#...........................................#~~......~~~#.......",
  ".......#~~~......~~#...........................................#~~......~~~#.......",
  ".......#~~~......~~#...........................................#~~......~~~#.......",
  ".......#~~~......~~#############################################~~......~~~#.......",
  ".......#~~~......~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~......~~~#.......",
  ".......#~~~......~~#...........................................#~~......~~~#.......",
  ".......#~~~......~~~...........................................~~~......~~~#.......",
  ".......#~~~......~~~...........................................~~~......~~~#.......",
  ".......#~~~......~~~...........................................~~~......~~~#.......",
  ".......#~~~......~~#...........................................#~~......~~~#.......",
];
export const SIDES_ROOM_MATCH = 0.85;
const classesOf = (rows: readonly string[]): Uint8Array => Uint8Array.from(rows.join(""), (c) => (c === "#" ? 1 : c === "~" ? 2 : c === "X" ? 3 : 0));
const roomClasses = classesOf(ROOM_CORE);

export const MEGA_ROOM_CORE: readonly string[] = [
  ".......#~~..........~####~~#####~~~~~~~~~~~~~~~~~~~#####~~####~..........~~#.......",
  "########~~.........~~~~~~~~#...#...................#...#~~~~~~~~.........~~########",
  "~~~~~~~#~~........~~############~~~~~~~~~~~~~~~~~~~############~~........~~#~~~~~~~",
  ".....~~~~~........~~#~~##X~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~X##~~#~~........~~~~~.....",
  ".....~~~~~........~~#~##X~~~~.........................~~~~X##~#~~........~~~~~.....",
  ".....~~~~~........~~###X~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~X###~~........~~~~~.....",
  ".....~~~~~........~~~~~~...................................~~~~~~........~~~~~.....",
  ".....~~~~~........~~...........................................~~........~~~~~.....",
  ".....~~~~~........~~...........................................~~........~~~~~.....",
  ".....~~~~~........~~...........................................~~........~~~~~.....",
  ".....~~~~~........~~...........................................~~........~~~~~.....",
  ".....~~~~~........~~...........................................~~........~~~~~.....",
  ".....~~~~~........~~...........................................~~........~~~~~.....",
];
export const MEGA_ROOM_MATCH = 0.9;
const megaRoomClasses = classesOf(MEGA_ROOM_CORE);

function roomMatchOf(col: Collision, dx: number, dy: number, classes: Uint8Array, w: number): number {
  const rows = classes.length / w;
  const tiles = col.tiles;
  let ok = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < w; x++) {
      const mx = HALL_X0 + dx + x;
      const my = ROOM_Y0 + dy + y;
      let got = 0;
      if (mx >= 0 && my >= 0 && mx < col.width && my < col.height) {
        const t = tiles[my * col.width + mx];
        got = t === TILE_SOLID || t === TILE_NOHOOK ? 1 : t === TILE_FREEZE ? 2 : t === TILE_DEATH ? 3 : 0;
      }
      if (got === classes[y * w + x]) ok++;
    }
  }
  return ok / classes.length;
}

export function roomMatch(col: Collision, dx: number, dy: number): number {
  return roomMatchOf(col, dx, dy, roomClasses, ROOM_CORE[0].length);
}

export function megaRoomMatch(col: Collision, dx: number, dy: number): number {
  return roomMatchOf(col, dx, dy, megaRoomClasses, MEGA_ROOM_CORE[0].length);
}

export type WbReasonCode = "hall" | "spots" | "anchors" | "start" | "exit" | "room" | "tube" | "legs";
export type WbReason = { code: WbReasonCode; detail: string };

function checkWbWhy(def: WbDef, col: Collision, whole: boolean): WbReason | null {
  for (const s of [def.left, def.right]) for (const p of s.spots) if (!standable(col, p.tx, p.ty)) return { code: "spots", detail: `spot (${p.tx},${p.ty}) is not standable` };
  for (const c of def.crossings) {
    for (const a of c.anchors) if (!hookableAnchor(col, a.tx, a.ty)) return { code: "anchors", detail: `rope anchor (${a.tx},${a.ty}) is not hookable` };
    const legsWhy = c.legs === undefined ? null : checkLegsWhy(c.legs, col) ?? checkNeedsWhy(c, col);
    if (legsWhy !== null) return legsWhy;
    if (!whole) continue;
    if (!standable(col, c.start.tx, c.start.ty)) return { code: "start", detail: `swing start (${c.start.tx},${c.start.ty}) is not standable` };
    for (const b of c.exit) {
      if (b.x0 < 0 || b.y0 < 0 || b.x1 >= col.width || b.y1 >= col.height) return { code: "exit", detail: `passage exit x ${b.x0}-${b.x1}, y ${b.y0}-${b.y1} is off the map` };
      for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) if (col.isFreeze(x * 32 + 16, y * 32 + 16) || col.isSolid(x * 32 + 16, y * 32 + 16)) return { code: "exit", detail: `passage exit tile (${x},${y}) is freeze or wall` };
    }
  }
  return null;
}

function checkLegsWhy(legs: readonly WalkLeg[], col: Collision): WbReason | null {
  for (const l of legs) {
    const to = l.to;
    if (to === undefined) continue;
    if (!standable(col, to.spot.tx, to.spot.ty)) return { code: "legs", detail: `${l.label}: spot (${to.spot.tx},${to.spot.ty}) is not standable` };

    for (const p of to.alt ?? []) {
      const px = p.tx * 32 + 16;
      const py = p.ty * 32 + 16;
      if (p.tx < 0 || p.ty < 0 || p.tx >= col.width || p.ty >= col.height || col.isSolid(px, py) || col.isFreeze(px, py)) return { code: "legs", detail: `${l.label}: spot (${p.tx},${p.ty}) is wall or freeze` };
    }
    if (to.tele !== true) continue;
    let door = false;
    for (const b of l.from) {
      for (let y = Math.max(0, b.y0); y <= Math.min(col.height - 1, b.y1) && !door; y++) {
        for (let x = Math.max(0, b.x0); x <= Math.min(col.width - 1, b.x1) && !door; x++) {
          const i = y * col.width + x;
          const t = col.teleTypeAtIndex(i);
          if (t !== TILE_TELEIN && t !== TILE_TELEINEVIL) continue;
          const outs = col.teleOutsFor(col.teleNumberAtIndex(i));
          door = outs.length > 0 && outs.every((o) => inAnyBox(to.zone, Math.trunc(o.x / 32), Math.trunc(o.y / 32)));
        }
      }
    }
    if (!door) return { code: "legs", detail: `${l.label}: no teleporter in its start that lets out in its zone` };
  }
  return null;
}

function checkNeedsWhy(c: Crossing, col: Collision): WbReason | null {
  for (const n of c.needs ?? []) {
    for (let y = n.box.y0; y <= n.box.y1; y++) {
      for (let x = n.box.x0; x <= n.box.x1; x++) {
        const i = y * col.width + x;
        const ok = x >= 0 && y >= 0 && x < col.width && y < col.height && (col.rawTileAtIndex(i) === n.tile || col.frontIndex?.[i] === n.tile);
        if (!ok) return { code: "legs", detail: `${n.label}: tile (${x},${y}) is not ${n.tile}` };
      }
    }
  }
  return null;
}

const sign = (n: number): string => (n >= 0 ? `+${n}` : `${n}`);

function findWb(mapName: string, col?: Collision): { def: WbDef | null; named: boolean; why: WbReason | null } {
  const by = (def: WbDef | null, why: WbReason | null): { def: WbDef | null; named: boolean; why: WbReason | null } => ({ def, named: false, why: def === null ? why : null });
  const want = mapName.trim().toLowerCase();
  const def = WAYBLOCKS.find((d) => d.name.toLowerCase() === want);
  if (col === undefined) return { def: def ?? null, named: true, why: null };

  let namedWhy: WbReason | null = null;
  if (def !== undefined && col.width === def.size.w && col.height === def.size.h) {
    namedWhy = checkWbWhy(def, col, false);
    if (namedWhy === null) return { def: checkWalls(def, col), named: true, why: null };
  }
  const size = { w: col.width, h: col.height };
  const hall = findHallOffset(col);
  if (hall !== null) {
    const found = shiftDef(COPY_LOVE_BOX, `Copy Love Box hall at ${sign(hall.dx)},${sign(hall.dy)}`, hall.dx, hall.dy, size);
    const why = checkWbWhy(found, col, true);
    return by(why === null ? checkWalls(found, col) : null, why);
  }

  const rights = findRightSides(col);
  let sidesWhy: WbReason | null = null;
  for (const sides of findHallSides(col, rights)) {
    const rm = roomMatch(col, sides.dx, sides.dy);
    const mm = megaRoomMatch(col, sides.dx, sides.dy);
    const base = rm >= SIDES_ROOM_MATCH ? COPY_LOVE_BOX : mm >= MEGA_ROOM_MATCH ? COPY_LOVE_BOX_MEGA : null;
    if (base === null) {
      sidesWhy ??= { code: "room", detail: `both sides of the hall are there at ${sign(sides.dx)},${sign(sides.dy)} but the room over them agrees only ${rm.toFixed(3)} with Copy Love Box's (needs ${SIDES_ROOM_MATCH}) and ${mm.toFixed(3)} with Mega's (needs ${MEGA_ROOM_MATCH})` };
      continue;
    }
    const found = shiftDef(base, `${base.name} hall sides at ${sign(sides.dx)},${sign(sides.dy)}`, sides.dx, sides.dy, size);
    const why = checkWbWhy(found, col, true);
    if (why === null) return by(checkWalls(found, col), null);
    sidesWhy ??= why;
  }

  const halves = findHallHalves(col);
  if (halves === null) {
    const found = find2s(col, size, rights);
    return by(found.def, namedWhy ?? sidesWhy ?? found.why ?? { code: "hall", detail: "no copy of Copy Love Box's hall in its tiles (whole, its sides, its halves or Copy Love Box 2s's right hall)" });
  }
  const { dxL, dxR, dy } = halves;
  const split = shiftSplitDef(COPY_LOVE_BOX, `Copy Love Box hall at ${sign(dxL)}/${sign(dxR)},${sign(dy)}`, dxL, dxR, dy, size);
  const why = checkWbWhy(split, col, true);
  return by(why === null ? checkWalls(split, col) : null, why);
}

const GATE_MAX_NODES = 30000;
const routeEnters = new WeakMap<Collision, Map<string, boolean>>();

function spawnClusters(col: Collision): { x: number; y: number }[] {
  const spawns = spawnTiles(col);
  const key = (p: { x: number; y: number }): string => `${Math.trunc(p.x / 32)},${Math.trunc(p.y / 32)}`;
  const left = new Map(spawns.map((p) => [key(p), p]));
  const out: { x: number; y: number }[] = [];
  for (const p of spawns) {
    if (!left.has(key(p))) continue;
    out.push(p);
    const todo = [p];
    left.delete(key(p));
    for (let q = todo.pop(); q !== undefined; q = todo.pop()) {
      const qx = Math.trunc(q.x / 32);
      const qy = Math.trunc(q.y / 32);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const n = left.get(`${qx + dx},${qy + dy}`);
          if (n === undefined) continue;
          left.delete(`${qx + dx},${qy + dy}`);
          todo.push(n);
        }
    }
  }
  return out;
}

function routeEntersBox(col: Collision, spot: { tx: number; ty: number }, box: TileBox): boolean {
  let memo = routeEnters.get(col);
  if (memo === undefined) {
    memo = new Map();
    routeEnters.set(col, memo);
  }
  const key = `${spot.tx},${spot.ty}|${box.x0},${box.y0},${box.x1},${box.y1}`;
  let enters = memo.get(key);
  if (enters === undefined) {
    enters = false;
    const to = { x: spot.tx * 32 + 16, y: spot.ty * 32 + 16 };
    for (const p of spawnClusters(col)) {
      const r = findRoute(col, p, to, { nearTiles: 2, allowKill: true, throughFreeze: true, maxNodes: GATE_MAX_NODES });
      if (r !== null && r.steps.some((st) => inBox(box, st.x, st.y))) {
        enters = true;
        break;
      }
    }
    memo.set(key, enters);
  }
  return enters;
}

function routeGate(def: WbDef, col: Collision): WbDef {
  if (def.oneSided !== undefined) return def;
  const gate = (sd: WbSideDef, base: WbSideDef): WbSideDef => {
    if (sd.crossing.noRoute !== undefined || sd.spots.length === 0) return sd;
    const box = shiftBox(MEGA_NO_ROUTE, sd.crossing.start.tx - base.crossing.start.tx, sd.crossing.start.ty - base.crossing.start.ty);
    return routeEntersBox(col, sd.spots[0], box) ? { ...sd, crossing: { ...sd.crossing, noRoute: [box] } } : sd;
  };
  const left = gate(def.left, COPY_LOVE_BOX.left);
  const right = gate(def.right, COPY_LOVE_BOX.right);
  if (left === def.left && right === def.right) return def;
  return { ...def, left, right, crossings: [left.crossing, right.crossing], noRouteNote: NO_ROUTE_NOTE };
}

export function wayblockWithReason(mapName: string, col?: Collision): { def: WbDef | null; why: WbReason | null } {
  const { def, named, why } = findWb(mapName, col);
  return { def: def === null || col === undefined || named ? def : routeGate(def, col), why };
}

export function wayblockFor(mapName: string, col?: Collision): WbDef | null {
  return wayblockWithReason(mapName, col).def;
}

export function wayblockReason(mapName: string, col?: Collision): WbReason | null {
  return wayblockWithReason(mapName, col).why;
}

function find2s(col: Collision, size: { w: number; h: number }, rights: readonly RightSide[] = findRightSides(col)): { def: WbDef | null; why: WbReason | null } {
  let first: WbReason | null = null;
  for (const side of rights) {
    const dx = side.dx;
    const dy = side.dy - CLB2S_DY;
    const tube = shiftBox(CLB2S_TUBE, dx, dy);
    if (tube.x0 < 0 || tube.y0 < 0 || tube.x1 >= col.width || tube.y1 >= col.height) continue;
    let frozen = true;
    for (let y = tube.y0; y <= tube.y1 && frozen; y++) for (let x = tube.x0; x <= tube.x1 && frozen; x++) frozen = col.isFreeze(x * 32 + 16, y * 32 + 16);
    if (!frozen) {
      first ??= { code: "tube", detail: `right side of the hall at ${sign(side.dx)},${sign(side.dy)} has no freeze tube under the Copy Love Box 2s chamber (x ${tube.x0}-${tube.x1}, y ${tube.y0}-${tube.y1})` };
      continue;
    }
    const def = shift2s(`Copy Love Box 2s right hall at ${sign(side.dx)},${sign(side.dy)}`, dx, dy, size);
    const why = checkWbWhy(def, col, true);
    if (why === null) return { def: checkWalls(def, col), why: null };
    first ??= why;
  }
  return { def: null, why: first };
}

function checkWalls(def: WbDef, col: Collision): WbDef {
  if (def.crossings.every((c) => c.wall === undefined || wallRouteOk(col, c))) return def;
  const strip = (sd: WbSideDef): WbSideDef => {
    if (sd.crossing.wall === undefined || wallRouteOk(col, sd.crossing)) return sd;
    const { wall: _gone, ...crossing } = sd.crossing;
    return { ...sd, crossing };
  };
  const left = strip(def.left);

  const right = def.right === def.left ? left : strip(def.right);
  return { ...def, left, right, crossings: left === right ? [left.crossing] : [left.crossing, right.crossing] };
}

export function sideDef(def: WbDef, s: WbSide): WbSideDef {
  return (def.oneSided ?? s) === "left" ? def.left : def.right;
}

const BOTH_SIDES: readonly WbSide[] = ["left", "right"];
export function wbSides(def: WbDef): readonly WbSide[] {
  return def.oneSided === undefined ? BOTH_SIDES : [def.oneSided];
}

export function wbMeasuredOn(mapName: string): boolean {
  const want = mapName.trim().toLowerCase();
  return WAYBLOCKS.some((d) => d.name.toLowerCase() === want) || want === COPY_LOVE_BOX_2S.name.toLowerCase();
}

export type WbGuardGeom = {
  shelf: TileBox;
  column: TileBox;
  landing: TileBox;
  foot: TileBox;
  passage: TileBox;
  corridor: TileBox;
  job: { tx: number; ty: number };
  stepOff: { tx: number; ty: number };
};
const guardGeoms = new WeakMap<WbSideDef, WbGuardGeom>();
export function wbGuardGeom(def: WbDef, s: WbSide): WbGuardGeom {
  const sd = sideDef(def, s);
  let g = guardGeoms.get(sd);
  if (g === undefined) {
    const o = sd.watch;
    const sign = (def.oneSided ?? s) === "left" ? 1 : -1;
    const X = (x: number): number => o.tx + sign * (x - 89);
    const Y = (y: number): number => o.ty + (y - 79);
    const box = (x0: number, y0: number, x1: number, y1: number): TileBox => ({ x0: Math.min(X(x0), X(x1)), y0: Y(y0), x1: Math.max(X(x0), X(x1)), y1: Y(y1) });
    g = {
      shelf: box(92, 81, 104, 84),
      column: box(93, 68, 104, 80),
      landing: box(85, 76, 92, 79),
      foot: box(85, 66, 92, 78),
      passage: box(85, 41, 92, 65),
      corridor: box(73, 70, 77, 88),
      job: { tx: X(91), ty: Y(79) },
      stepOff: { tx: X(86), ty: Y(79) },
    };
    guardGeoms.set(sd, g);
  }
  return g;
}

export function otherSide(s: WbSide): WbSide {
  return s === "left" ? "right" : "left";
}

export function sideAt(def: WbDef, tx: number, ty: number): WbSide | null {
  for (const s of wbSides(def)) {
    const d = sideDef(def, s);
    if (inAnyBox(d.zone, tx, ty) || inAnyBox(d.approach, tx, ty)) return s;
  }
  return null;
}

export function inWbZone(def: WbDef, s: WbSide, tx: number, ty: number): boolean {
  const d = sideDef(def, s);
  return inAnyBox(d.zone, tx, ty) || inAnyBox(d.approach, tx, ty);
}

export function inWbHall(def: WbDef, s: WbSide, tx: number, ty: number): boolean {
  return sideDef(def, s).zone.some((b) => tx >= b.x0 - WB_LEASH_TILES && tx <= b.x1 + WB_LEASH_TILES && ty >= b.y0 - WB_LEASH_TILES && ty <= b.y1 + WB_LEASH_TILES);
}

export function inWbLeash(def: WbDef, s: WbSide, tx: number, ty: number): boolean {
  return inAnyBox(sideDef(def, s).leash, tx, ty) && !inAnyBox(def.avoid, tx, ty);
}

export function wbWalkAllowed(def: WbDef | null, tx: number, ty: number): boolean {
  return def === null || !inAnyBox(def.avoid, tx, ty);
}

export const WB_SWITCH_MARGIN = 2;

export const WB_SIDE_HOPPING = false;

export const WB_PROVISIONAL_TICKS = 5 * 50;
export const WB_SWITCH_TICKS = 5 * 50;

export class WbSideChooser {
  side: WbSide | null = null;
  private pendingSince = -1;

  private provisional = false;
  private pickedAt = -1;

  reset(): void {
    this.side = null;
    this.pendingSince = -1;
    this.provisional = false;
    this.pickedAt = -1;
  }

  adopt(side: WbSide): void {
    this.side = side;
    this.provisional = false;
    this.pendingSince = -1;
  }

  update(counts: { left: number; right: number }, here: WbSide | null, tick: number, nearer: WbSide): WbSide {
    if (this.provisional && (here === this.side || tick < this.pickedAt || tick - this.pickedAt >= WB_PROVISIONAL_TICKS)) this.provisional = false;
    if (this.side === null || (this.provisional && counts.left + counts.right > 0)) {
      this.side = counts.left < counts.right ? "left" : counts.right < counts.left ? "right" : (here ?? nearer);
      this.provisional = counts.left + counts.right === 0;
      this.pickedAt = tick;
      this.pendingSince = -1;
      return this.side;
    }

    if (!WB_SIDE_HOPPING) return this.side;
    if (tick < this.pendingSince) this.pendingSince = tick;
    const cur = this.side;
    const other = otherSide(cur);
    const lead = counts[other] - counts[cur];

    const wants = here === other ? lead >= 0 : lead >= WB_SWITCH_MARGIN;
    if (!wants) {
      this.pendingSince = -1;
      return cur;
    }
    if (this.pendingSince < 0) this.pendingSince = tick;
    if (tick - this.pendingSince >= WB_SWITCH_TICKS) {
      this.side = other;
      this.pendingSince = -1;
    }
    return this.side;
  }
}
