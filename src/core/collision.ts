import type { Vec2 } from "./vmath.ts";
import { clamp, roundToInt, roundToInt32, vdistance, vlength } from "./vmath.ts";
import {
  CANTMOVE_DOWN,
  CANTMOVE_LEFT,
  CANTMOVE_RIGHT,
  CANTMOVE_UP,
  CFLAG_DEATH,
  CFLAG_NOHOOK,
  CFLAG_SOLID,
  ROTATION_0,
  ROTATION_180,
  ROTATION_270,
  ROTATION_90,
  TILEFLAG_ROTATE,
  TILEFLAG_XFLIP,
  TILEFLAG_YFLIP,
  ENTITY_DOOR,
  ENTITY_LASER_LONG,
  ENTITY_LASER_SHORT,
  ENTITY_OFFSET,
  TILE_AIR,
  TILE_ALLOW_BLUE_TELE_GUN,
  TILE_ALLOW_TELE_GUN,
  TILE_DEATH,
  TILE_DFREEZE,
  TILE_ENTITY_ARMOR_1,
  TILE_ENTITY_ARMOR_GRENADE,
  TILE_ENTITY_ARMOR_LASER,
  TILE_ENTITY_ARMOR_NINJA,
  TILE_ENTITY_ARMOR_SHOTGUN,
  TILE_ENTITY_HEALTH_1,
  TILE_ENTITY_POWERUP_NINJA,
  TILE_ENTITY_WEAPON_GRENADE,
  TILE_ENTITY_WEAPON_LASER,
  TILE_ENTITY_WEAPON_SHOTGUN,
  TILE_FREEZE,
  TILE_JUMP,
  TILE_LFREEZE,
  TILE_LUNFREEZE,
  TILE_NOHOOK,
  TILE_NOLASER,
  TILE_NPH_ENABLE,
  TILE_SOLID,
  TILE_SPEED_BOOST_OLD,
  TILE_STOP,
  TILE_STOPA,
  TILE_STOPS,
  TILE_SUBTRACT_TIME,
  TILE_SWITCHCLOSE,
  TILE_SWITCHOPEN,
  TILE_SWITCHTIMEDCLOSE,
  TILE_SWITCHTIMEDOPEN,
  TILE_TELECHECK,
  TILE_TELECHECKIN,
  TILE_TELECHECKINEVIL,
  TILE_TELECHECKOUT,
  TILE_TELEIN,
  TILE_TELEINEVIL,
  TILE_TELEOUT,
  TILE_TELEINHOOK,
  CFLAG_TELEINHOOK,
  TILE_TELE_LASER_DISABLE,
  TILE_THROUGH,
  TILE_THROUGH_ALL,
  TILE_THROUGH_CUT,
  TILE_THROUGH_DIR,
  TILE_UNFREEZE,
  TUNE_ZONE_COUNT,
  TUNING,
  SERVER_TICK_SPEED,
} from "./tuning.ts";
import type { TuningParams } from "./tuning.ts";
import { fngGameTile, isFngSpike } from "./fng.ts";
import { fl, float32 } from "./float.ts";

export function clampVel(moveRestriction: number, vel: Vec2): Vec2 {
  let x = vel.x;
  let y = vel.y;
  if (x > 0 && (moveRestriction & CANTMOVE_RIGHT) !== 0) x = 0;
  if (x < 0 && (moveRestriction & CANTMOVE_LEFT) !== 0) x = 0;
  if (y > 0 && (moveRestriction & CANTMOVE_DOWN) !== 0) y = 0;
  if (y < 0 && (moveRestriction & CANTMOVE_UP) !== 0) y = 0;
  return { x, y };
}

const MR_DIR_HERE = 0;
const MR_DX = [0, 1, 0, -1, 0];
const MR_DY = [0, 0, 1, 0, -1];
const MR_MASK = [0, CANTMOVE_RIGHT, CANTMOVE_DOWN, CANTMOVE_LEFT, CANTMOVE_UP];

function moveRestrictionsRaw(tile: number, flags: number): number {
  flags &= TILEFLAG_XFLIP | TILEFLAG_YFLIP | TILEFLAG_ROTATE;
  if (tile === TILE_STOP) {
    switch (flags) {
      case ROTATION_0: return CANTMOVE_DOWN;
      case ROTATION_90: return CANTMOVE_LEFT;
      case ROTATION_180: return CANTMOVE_UP;
      case ROTATION_270: return CANTMOVE_RIGHT;
      case TILEFLAG_YFLIP ^ ROTATION_0: return CANTMOVE_UP;
      case TILEFLAG_YFLIP ^ ROTATION_90: return CANTMOVE_RIGHT;
      case TILEFLAG_YFLIP ^ ROTATION_180: return CANTMOVE_DOWN;
      case TILEFLAG_YFLIP ^ ROTATION_270: return CANTMOVE_LEFT;
    }
    return 0;
  }
  if (tile === TILE_STOPS) {
    switch (flags) {
      case ROTATION_0:
      case ROTATION_180:
      case TILEFLAG_YFLIP ^ ROTATION_0:
      case TILEFLAG_YFLIP ^ ROTATION_180:
        return CANTMOVE_DOWN | CANTMOVE_UP;
      case ROTATION_90:
      case ROTATION_270:
      case TILEFLAG_YFLIP ^ ROTATION_90:
      case TILEFLAG_YFLIP ^ ROTATION_270:
        return CANTMOVE_LEFT | CANTMOVE_RIGHT;
    }
    return 0;
  }
  if (tile === TILE_STOPA) return CANTMOVE_LEFT | CANTMOVE_RIGHT | CANTMOVE_UP | CANTMOVE_DOWN;
  return 0;
}

function moveRestrictionsFor(direction: number, tile: number, flags: number): number {
  const result = moveRestrictionsRaw(tile, flags);
  if (direction === MR_DIR_HERE && tile === TILE_STOP) return result;
  return result & MR_MASK[direction];
}

function isStopper(tile: number): boolean {
  return tile === TILE_STOP || tile === TILE_STOPS || tile === TILE_STOPA;
}

function isHookThroughTile(tile: number): boolean {
  return tile === TILE_THROUGH_CUT || tile === TILE_THROUGH || tile === TILE_THROUGH_ALL || tile === TILE_THROUGH_DIR;
}

export const COORD_LIMIT = 4_194_304;
export const inRange = (v: number): boolean => v >= -COORD_LIMIT && v <= COORD_LIMIT;

const RAY_RUN = 16;

function buildSat(cells: Uint8Array, w: number, h: number): Uint32Array {
  const stride = w + 1;
  const sat = new Uint32Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += cells[y * w + x];
      sat[(y + 1) * stride + x + 1] = sat[y * stride + x + 1] + row;
    }
  }
  return sat;
}

function dilate(cells: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(cells.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (cells[y * w + x] === 0) continue;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) out[ny * w + nx] = 1;
      }
    }
  }
  return out;
}

type Derived = {

  restrictCell: Uint8Array;
  restrictNear: Uint8Array;

  deathNear: Uint8Array;

  exists: Uint8Array;
  existsSat: Uint32Array;

  solidSat: Uint32Array;
  hookSat: Uint32Array;
};

export type MapConfig = {

  freezeDelay: number;

  hit: boolean;

  endlessDrag: boolean;

  oldLaser: boolean;

  oldTeleportHook: boolean;

  oldTeleportWeapons: boolean;

  teleportHoldHook: boolean;

  teleportLoseWeapons: boolean;

  deepfly: boolean;

  soloServer: boolean;

  destroyBulletsOnDeath: boolean;
  destroyLasersOnDeath: boolean;

  resetPickups: boolean;

  plasmaRange: number;
  plasmaPerSec: number;

  draggerRange: number;
};

export const DEFAULT_MAP_CONFIG: Readonly<MapConfig> = Object.freeze({
  freezeDelay: 3,
  hit: true,
  endlessDrag: false,
  oldLaser: false,
  oldTeleportHook: false,
  oldTeleportWeapons: false,
  teleportHoldHook: false,
  teleportLoseWeapons: false,
  deepfly: true,
  soloServer: false,
  destroyBulletsOnDeath: true,
  destroyLasersOnDeath: false,
  resetPickups: false,
  plasmaRange: 700,
  plasmaPerSec: 3,
  draggerRange: 700,
});

export type MapRules = MapConfig & { noPlayerCollision: boolean; noPlayerHooking: boolean };

export function freezeTicksOf(col: { readonly rules: Readonly<MapRules> }): number {
  return col.rules.freezeDelay * SERVER_TICK_SPEED;
}

export const TILE_OLDLASER = 71;
export const TILE_NPC = 72;
export const TILE_EHOOK = 73;
export const TILE_NOHIT = 74;
export const TILE_NPH = 75;

export function rulesDiffOf(rules: Readonly<MapRules>, fields?: readonly (keyof MapRules)[]): string {
  const def: Readonly<MapRules> = { ...DEFAULT_MAP_CONFIG, noPlayerCollision: false, noPlayerHooking: false };
  const out: string[] = [];
  for (const k of fields ?? (Object.keys(def) as (keyof MapRules)[])) {
    if (rules[k] !== def[k]) out.push(`${k}=${typeof rules[k] === "boolean" ? (rules[k] ? 1 : 0) : rules[k]}`);
  }
  return out.join(" ");
}

export type CollisionExtras = {

  tileFlags?: Uint8Array;

  front?: { index: Uint8Array; flags: Uint8Array };

  noWeakHook?: boolean;

  svTeam?: 0 | 1 | 2 | 3;

  tune?: { number: Uint8Array; type: Uint8Array };

  zoneTuning?: ReadonlyMap<number, TuningParams>;

  fng?: boolean;

  switchLayer?: SwitchLayerData;

  switchOpen?: readonly number[];

  config?: Readonly<MapConfig>;
};

export type SwitchTarget = {
  readonly tick: number;
  setSwitch(team: number, number: number, active: boolean, endTick?: number): void;
  switchActive(team: number, number: number): boolean;
  switchEndTick(team: number, number: number): number;
};

export type SwitchLayerData = { number: Uint8Array; type: Uint8Array; flags: Uint8Array; delay: Uint8Array };

export type Door = { x: number; y: number; number: number; length: number; dirX: number; dirY: number };

export type CollisionSnapshot = {
  width: number;
  height: number;
  tiles: Uint8Array;
  tele: { types: Uint8Array; numbers: Uint8Array } | undefined;
  speedup: { force: Uint8Array; maxSpeed: Uint8Array; angle: Int16Array; type?: Uint8Array } | undefined;
  tileFlags: Uint8Array;
  front: { index: Uint8Array; flags: Uint8Array } | undefined;
  noWeakHook: boolean;
  svTeam?: 0 | 1 | 2 | 3;
  tune?: { number: Uint8Array; type: Uint8Array };
  zoneTuning?: ReadonlyMap<number, TuningParams>;

  fng?: boolean;
  switchLayer?: SwitchLayerData;
  switchOpen?: readonly number[];

  config?: Readonly<MapConfig>;
};

export class Collision {
  readonly width: number;
  readonly height: number;

  readonly tiles: Uint8Array;

  readonly fng: boolean;

  private readonly rawTiles: Uint8Array;

  private readonly spikeKinds: Uint8Array | undefined;

  readonly teleType: Uint8Array | undefined;
  readonly teleNumber: Uint8Array | undefined;

  private readonly speedupForce: Uint8Array | undefined;
  private readonly speedupMax: Uint8Array | undefined;
  private readonly speedupAngle: Int16Array | undefined;

  private readonly speedupType: Uint8Array | undefined;

  private readonly flags: Uint8Array;

  readonly tileFlags: Uint8Array;

  readonly frontIndex: Uint8Array | undefined;
  readonly frontFlags: Uint8Array | undefined;

  private readonly swNumber: Uint8Array | undefined;
  private readonly swType: Uint8Array | undefined;
  private readonly swDelay: Uint8Array | undefined;

  private readonly swRaw: SwitchLayerData | undefined;

  readonly highestSwitchNumber: number = 0;

  readonly hasSwitch: boolean = false;

  readonly doors: readonly Door[] = [];
  private readonly doorIndex: Uint8Array | undefined;
  private readonly doorFlags: Uint8Array | undefined;
  private readonly doorNumber: Uint8Array | undefined;

  readonly hasDoors: boolean = false;

  readonly switchButtonNumbers: readonly number[] = [];

  private readonly switchOpenSet: ReadonlySet<number>;

  switchSeed: ((sim: SwitchTarget) => void) | null = null;

  readonly hasHookTele: boolean = false;

  readonly hookTeleType: number = TILE_TELEINHOOK;

  readonly config: Readonly<MapConfig>;
  readonly rules: Readonly<MapRules>;

  private hookTeleSat: Uint32Array | undefined;

  readonly noWeakHook: boolean;

  readonly svTeam: 0 | 1 | 2 | 3 | undefined;

  private readonly svTeamSetting: 0 | 1 | 2 | 3 | undefined;

  readonly tuneNumber: Uint8Array | undefined;
  readonly tuneType: Uint8Array | undefined;

  private readonly zoneSets: readonly TuningParams[];
  private readonly zoneMap: ReadonlyMap<number, TuningParams> | undefined;

  readonly tuned: boolean;

  private hasHookThrough = false;
  private hasStoppers = false;

  private derivedTables: Derived | undefined;

  private tileRevision = 0;

  constructor(
    width: number,
    height: number,
    tiles: Uint8Array,
    tele?: { types: Uint8Array; numbers: Uint8Array },
    speedup?: { force: Uint8Array; maxSpeed: Uint8Array; angle: Int16Array; type?: Uint8Array },
    extras?: CollisionExtras,
  ) {
    this.width = width;
    this.height = height;
    this.fng = extras?.fng === true;
    this.rawTiles = tiles;

    this.tiles = this.fng ? new Uint8Array(tiles.length) : tiles;
    this.spikeKinds = this.fng ? new Uint8Array(tiles.length) : undefined;
    this.flags = new Uint8Array(tiles.length);
    this.tileFlags = extras?.tileFlags !== undefined && extras.tileFlags.length === tiles.length ? extras.tileFlags : new Uint8Array(tiles.length);
    const front = extras?.front;
    if (front !== undefined && front.index.length === tiles.length && front.flags.length === tiles.length) {
      this.frontIndex = front.index;
      this.frontFlags = front.flags;
      for (let i = 0; i < front.index.length; i++) {
        const t = front.index[i];
        if (isHookThroughTile(t)) this.hasHookThrough = true;
        if (isStopper(t)) this.hasStoppers = true;
      }
    }
    this.noWeakHook = extras?.noWeakHook ?? false;

    const config: Readonly<MapConfig> = this.fng ? DEFAULT_MAP_CONFIG : (extras?.config ?? DEFAULT_MAP_CONFIG);
    this.config = config;
    const rules: MapRules = { ...config, noPlayerCollision: false, noPlayerHooking: false };
    if (!this.fng) {
      const fi = this.frontIndex;
      for (let i = 0; i < tiles.length; i++) {
        for (let layer = 0; layer < 2; layer++) {
          const t = layer === 0 ? tiles[i] : fi !== undefined ? fi[i] : 0;
          if (t < TILE_OLDLASER || t > TILE_NPH) continue;
          if (t === TILE_OLDLASER) rules.oldLaser = true;
          else if (t === TILE_NPC) rules.noPlayerCollision = true;
          else if (t === TILE_EHOOK) rules.endlessDrag = true;
          else if (t === TILE_NOHIT) rules.hit = false;
          else rules.noPlayerHooking = true;
        }
      }
    }
    this.rules = Object.freeze(rules);

    this.svTeamSetting = extras?.svTeam;
    this.svTeam = rules.soloServer ? 3 : extras?.svTeam;
    const tune = extras?.tune;
    if (tune !== undefined && tune.number.length === tiles.length && tune.type.length === tiles.length) {
      this.tuneNumber = tune.number;
      this.tuneType = tune.type;
    }
    const zoneMap = extras?.zoneTuning !== undefined && extras.zoneTuning.size > 0 ? extras.zoneTuning : undefined;
    this.zoneMap = zoneMap;
    const zoneSets: TuningParams[] = new Array<TuningParams>(TUNE_ZONE_COUNT).fill(TUNING);
    let tuned = false;
    if (zoneMap !== undefined) {
      for (const [zone, set] of zoneMap) if (zone >= 0 && zone < TUNE_ZONE_COUNT) zoneSets[zone] = set;
      tuned = zoneMap.has(0);
      const tt = this.tuneType;
      const tn = this.tuneNumber;
      if (!tuned && tt !== undefined && tn !== undefined) {
        for (let i = 0; i < tt.length; i++) {
          if (tt[i] !== 0 && zoneMap.has(tn[i])) {
            tuned = true;
            break;
          }
        }
      }
    }

    if (rules.soloServer || rules.noPlayerCollision || rules.noPlayerHooking) {
      const changed = new Map<TuningParams, TuningParams>();
      for (let z = 0; z < TUNE_ZONE_COUNT; z++) {
        const solo = rules.soloServer;
        const coll0 = solo || (z === 0 && rules.noPlayerCollision);
        const hook0 = solo || (z === 0 && rules.noPlayerHooking);
        if (!coll0 && !hook0) continue;
        const base = zoneSets[z];

        let set = z === 0 ? undefined : changed.get(base);
        if (set === undefined) {
          set = { ...base };
          if (coll0) set.playerCollision = 0;
          if (hook0) set.playerHooking = 0;
          if (z !== 0) changed.set(base, set);
        }
        zoneSets[z] = set;
      }
      tuned = true;
    }
    this.zoneSets = zoneSets;
    this.tuned = tuned;
    for (let i = 0; i < tiles.length; i++) this.setTile(i, tiles[i]);
    if (tele !== undefined && tele.types.length === tiles.length) {
      this.teleType = tele.types;
      this.teleNumber = tele.numbers;
      const hookType = rules.oldTeleportHook ? TILE_TELEIN : TILE_TELEINHOOK;
      this.hookTeleType = hookType;
      for (let i = 0; i < tele.types.length; i++) {
        if (tele.types[i] === hookType && tele.numbers[i] !== 0) {
          this.hasHookTele = true;
          break;
        }
      }
    }
    if (speedup !== undefined && speedup.force.length === tiles.length) {
      this.speedupForce = speedup.force;
      this.speedupMax = speedup.maxSpeed;
      this.speedupAngle = speedup.angle;
      this.speedupType = speedup.type !== undefined && speedup.type.length === tiles.length ? speedup.type : undefined;
    }
    this.switchOpenSet = new Set(extras?.switchOpen ?? []);
    const sw = extras?.switchLayer;
    if (sw !== undefined && sw.number.length === tiles.length && sw.type.length === tiles.length && sw.flags.length === tiles.length && sw.delay.length === tiles.length) {
      this.swRaw = sw;
      this.hasSwitch = true;
      this.swNumber = sw.number;
      this.swDelay = sw.delay;

      const type = new Uint8Array(sw.type);
      let highest = 0;
      const buttons = new Set<number>();
      for (let i = 0; i < type.length; i++) {
        if (sw.number[i] > highest) highest = sw.number[i];
        const t = type[i];
        if (t <= TILE_NPH_ENABLE && !((t >= TILE_JUMP && t <= TILE_SUBTRACT_TIME) || t === TILE_ALLOW_TELE_GUN || t === TILE_ALLOW_BLUE_TELE_GUN)) type[i] = 0;
      }
      this.swType = type;
      this.highestSwitchNumber = highest;
      for (let i = 0; i < type.length; i++) {
        const t = type[i];
        if ((t === TILE_SWITCHTIMEDOPEN || t === TILE_SWITCHTIMEDCLOSE || t === TILE_SWITCHOPEN || t === TILE_SWITCHCLOSE) && sw.number[i] > 0) buttons.add(sw.number[i]);
      }
      this.switchButtonNumbers = Array.from(buttons).sort((a, b) => a - b);
      this.doorIndex = new Uint8Array(tiles.length);
      this.doorFlags = new Uint8Array(tiles.length);
      this.doorNumber = new Uint8Array(tiles.length);
      this.doors = this.buildDoors();
      if (this.doors.length > 0) {
        this.hasDoors = true;

        this.hasStoppers = true;
      }
    }
  }

  private buildDoors(): Door[] {
    const w = this.width;
    const h = this.height;
    const swType = this.swType as Uint8Array;
    const swNumber = this.swNumber as Uint8Array;
    const layers: { type: Uint8Array; number: Uint8Array | undefined }[] = [{ type: this.tiles, number: undefined }];
    if (this.frontIndex !== undefined) layers.push({ type: this.frontIndex, number: undefined });
    layers.push({ type: swType, number: swNumber });
    const F = Math.fround;
    const SIDE_DX = [0, 1, 1, 1, 0, -1, -1, -1];
    const SIDE_DY = [1, 1, 0, -1, -1, -1, 0, 1];
    const out: Door[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        for (const layer of layers) {
          const type = layer.type;
          if (type[i] < ENTITY_OFFSET || type[i] - ENTITY_OFFSET !== ENTITY_DOOR) continue;

          const entity = (ex: number, ey: number): number => (ex < 0 || ex >= w || ey < 0 || ey >= h ? 0 : type[ey * w + ex] - ENTITY_OFFSET);
          for (let k = 0; k < 8; k++) {
            const side = entity(x + SIDE_DX[k], y + SIDE_DY[k]);
            if (side < ENTITY_LASER_SHORT || side > ENTITY_LASER_LONG) continue;

            const rotation = F(F(F(Math.PI) / 4) * k);
            const door: Door = {
              x: x * 32 + 16,
              y: y * 32 + 16,
              number: layer.number !== undefined ? layer.number[i] : 0,
              length: 32 * 3 + 32 * (side - ENTITY_LASER_SHORT) * 3,
              dirX: F(Math.sin(rotation)),
              dirY: F(Math.cos(rotation)),
            };
            out.push(door);
            this.stopDoorCells(door);
          }
        }
      }
    }
    return out;
  }

  private stopDoorCells(door: Door): void {
    const w = this.width;
    const h = this.height;
    const F = Math.fround;
    const cell = (px: number, py: number): number => clamp(Math.trunc(px / 32), 0, w - 1) + clamp(Math.trunc(py / 32), 0, h - 1) * w;

    const own = cell(Math.trunc(door.x), Math.trunc(door.y));
    const t = this.tiles[own];
    if (t >= TILE_SOLID && t <= TILE_NOLASER) return;
    const fi = this.frontIndex;
    if (fi !== undefined && (fi[own] === TILE_DEATH || fi[own] === TILE_NOLASER)) return;
    const doorIndex = this.doorIndex as Uint8Array;
    const doorFlags = this.doorFlags as Uint8Array;
    const doorNumber = this.doorNumber as Uint8Array;
    for (let i = 0; i < door.length - 1; i++) {
      const cx = F(door.x + F(door.dirX * i));
      const cy = F(door.y + F(door.dirY * i));

      const rx = roundToInt32(cx);
      const ry = roundToInt32(cy);
      const c = cell(rx, ry);
      const tile = this.tiles[c];
      if (tile === TILE_SOLID || tile === TILE_NOHOOK) break;
      doorIndex[c] = TILE_STOPA;
      doorFlags[c] = 0;
      doorNumber[c] = door.number;
    }
  }

  getSwitchType(index: number): number {
    if (index < 0 || this.swType === undefined) return 0;
    return this.swType[index] ?? 0;
  }

  getSwitchNumber(index: number): number {
    if (index < 0 || this.swType === undefined || this.swNumber === undefined) return 0;
    const n = this.swNumber[index] ?? 0;
    return (this.swType[index] ?? 0) > 0 && n > 0 && n <= this.highestSwitchNumber ? n : 0;
  }

  getSwitchDelay(index: number): number {
    if (index < 0 || this.swType === undefined || this.swDelay === undefined) return 0;
    return (this.swType[index] ?? 0) > 0 ? (this.swDelay[index] ?? 0) : 0;
  }

  doorNumberAt(index: number): number {
    const di = this.doorIndex;
    if (di === undefined || index < 0 || index >= di.length || di[index] === 0) return -1;
    return (this.doorNumber as Uint8Array)[index];
  }

  switchActiveByDefault(number: number): boolean {
    return !(this.highestSwitchNumber > 0 && number >= 0 && number <= this.highestSwitchNumber && this.switchOpenSet.has(number));
  }

  snapshot(): CollisionSnapshot {
    const sp = this.speedupForce !== undefined && this.speedupMax !== undefined && this.speedupAngle !== undefined ? { force: this.speedupForce, maxSpeed: this.speedupMax, angle: this.speedupAngle, type: this.speedupType } : undefined;
    const tele = this.teleType !== undefined && this.teleNumber !== undefined ? { types: this.teleType, numbers: this.teleNumber } : undefined;
    const front = this.frontIndex !== undefined && this.frontFlags !== undefined ? { index: this.frontIndex, flags: this.frontFlags } : undefined;
    const tune = this.tuneNumber !== undefined && this.tuneType !== undefined ? { number: this.tuneNumber, type: this.tuneType } : undefined;
    const snap: CollisionSnapshot = { width: this.width, height: this.height, tiles: this.rawTiles, tele, speedup: sp, tileFlags: this.tileFlags, front, noWeakHook: this.noWeakHook, tune, zoneTuning: this.zoneMap };

    const svTeam = this.svTeamSetting;
    if (svTeam !== undefined) snap.svTeam = svTeam;
    if (this.config !== DEFAULT_MAP_CONFIG) snap.config = this.config;
    if (this.fng) snap.fng = true;
    if (this.swRaw !== undefined) {
      snap.switchLayer = this.swRaw;
      snap.switchOpen = Array.from(this.switchOpenSet);
    }
    return snap;
  }

  static fromSnapshot(s: CollisionSnapshot): Collision {
    return new Collision(s.width, s.height, s.tiles, s.tele, s.speedup, { tileFlags: s.tileFlags, front: s.front, noWeakHook: s.noWeakHook, svTeam: s.svTeam, tune: s.tune, zoneTuning: s.zoneTuning, fng: s.fng === true, switchLayer: s.switchLayer, switchOpen: s.switchOpen, config: s.config });
  }

  get revision(): number {
    return this.tileRevision;
  }

  private derived(): Derived | undefined {
    let d = this.derivedTables;
    if (d === undefined) {
      const n = this.width * this.height;
      if (this.width <= 0 || this.height <= 0 || this.tiles.length !== n) return undefined;
      d = this.derivedTables = this.buildDerived(n);
    }
    return d;
  }

  private buildDerived(n: number): Derived {
    const w = this.width;
    const h = this.height;
    const fi = this.frontIndex;
    const ff = this.frontFlags;
    const restrict = new Uint8Array(n);
    const death = new Uint8Array(n);
    const exists = new Uint8Array(n);
    const solid = new Uint8Array(n);
    const hook = new Uint8Array(n);
    const blocker = (t: number): boolean => t === TILE_THROUGH_ALL || t === TILE_THROUGH_DIR;
    for (let i = 0; i < n; i++) {
      const f = this.flags[i];
      restrict[i] = moveRestrictionsRaw(this.tiles[i], this.tileFlags[i]) !== 0 || (fi !== undefined && ff !== undefined && moveRestrictionsRaw(fi[i], ff[i]) !== 0) ? 1 : 0;
      death[i] = (f & 68) !== 0 ? 1 : 0;
      exists[i] = this.tileExistsExact(i) ? 1 : 0;
      solid[i] = f & 1;
      hook[i] = (f & 1) !== 0 || blocker(this.tiles[i]) || (fi !== undefined && blocker(fi[i])) ? 1 : 0;
    }
    return {
      restrictCell: restrict,
      restrictNear: dilate(restrict, w, h),
      deathNear: dilate(death, w, h),
      exists,
      existsSat: buildSat(exists, w, h),
      solidSat: buildSat(solid, w, h),
      hookSat: buildSat(hook, w, h),
    };
  }

  private cellX(v: number): number {
    const c = roundToInt(v) >> 5;
    return c < 0 ? 0 : c > this.width - 1 ? this.width - 1 : c;
  }

  private cellY(v: number): number {
    const c = roundToInt(v) >> 5;
    return c < 0 ? 0 : c > this.height - 1 ? this.height - 1 : c;
  }

  private cellX32(v: number): number {
    const c = roundToInt32(v) >> 5;
    return c < 0 ? 0 : c > this.width - 1 ? this.width - 1 : c;
  }

  private cellY32(v: number): number {
    const c = roundToInt32(v) >> 5;
    return c < 0 ? 0 : c > this.height - 1 ? this.height - 1 : c;
  }

  private satCount(sat: Uint32Array, cx0: number, cy0: number, cx1: number, cy1: number): number {
    const stride = this.width + 1;
    return sat[(cy1 + 1) * stride + cx1 + 1] + sat[cy0 * stride + cx0] - sat[cy0 * stride + cx1 + 1] - sat[(cy1 + 1) * stride + cx0];
  }

  private boxFree(sat: Uint32Array, minX: number, maxX: number, minY: number, maxY: number): boolean {
    if (!(inRange(minX) && inRange(maxX) && inRange(minY) && inRange(maxY))) return false;
    return this.satCount(sat, this.cellX(minX), this.cellY(minY), this.cellX(maxX), this.cellY(maxY)) === 0;
  }

  private runFree(sat: Uint32Array, x0: number, y0: number, rx: number, ry: number, end: number, i: number, j: number): boolean {
    const ai = i / end;
    const aj = j / end;
    const ax = x0 + rx * ai;
    const ay = y0 + ry * ai;
    const bx = x0 + rx * aj;
    const by = y0 + ry * aj;
    if (!(inRange(ax) && inRange(ay) && inRange(bx) && inRange(by))) return false;
    const cax = this.cellX(ax);
    const cbx = this.cellX(bx);
    const cay = this.cellY(ay);
    const cby = this.cellY(by);
    return this.satCount(sat, cax < cbx ? cax : cbx, cay < cby ? cay : cby, cax < cbx ? cbx : cax, cay < cby ? cby : cay) === 0;
  }

  private runFree32(sat: Uint32Array, x0: number, y0: number, rx: number, ry: number, end: number, i: number, j: number): boolean {

    const f = Math.fround;
    const ai = f(i / end);
    const aj = f(j / end);
    const ax = f(x0 + f(rx * ai));
    const ay = f(y0 + f(ry * ai));
    const bx = f(x0 + f(rx * aj));
    const by = f(y0 + f(ry * aj));
    if (!(inRange(ax) && inRange(ay) && inRange(bx) && inRange(by))) return false;
    const cax = this.cellX32(ax);
    const cbx = this.cellX32(bx);
    const cay = this.cellY32(ay);
    const cby = this.cellY32(by);
    return this.satCount(sat, cax < cbx ? cax : cbx, cay < cby ? cay : cby, cax < cbx ? cbx : cax, cay < cby ? cby : cay) === 0;
  }

  solidBoxFree(minX: number, maxX: number, minY: number, maxY: number): boolean {
    if (!(minX <= maxX && minY <= maxY)) return false;
    const sat = this.derived()?.solidSat;
    return sat !== undefined && this.boxFree(sat, minX, maxX, minY, maxY);
  }

  isHazard(x: number, y: number): boolean {
    return (this.flags[this.indexAt(x, y)] & 108) !== 0;
  }

  deathPossiblyNear(pos: Vec2): boolean {
    const d = this.derived();
    if (d === undefined || !inRange(pos.x) || !inRange(pos.y)) return true;
    return d.deathNear[this.indexAt(pos.x, pos.y)] !== 0;
  }

  speedupAt(index: number): { force: number; maxSpeed: number; dirX: number; dirY: number; type: number } | null {
    const f = this.speedupForce;
    if (f === undefined || index < 0 || index >= f.length || f[index] === 0) return null;

    const r = fl;
    const a = float32 ? r((this.speedupAngle?.[index] ?? 0) * r(r(Math.PI) / 180)) : ((this.speedupAngle?.[index] ?? 0) * Math.PI) / 180;
    return { force: f[index], maxSpeed: this.speedupMax?.[index] ?? 0, dirX: r(Math.cos(a)), dirY: r(Math.sin(a)), type: this.speedupType?.[index] ?? TILE_SPEED_BOOST_OLD };
  }

  stopperBitsAt(index: number, here = false): number {
    if (index < 0 || index >= this.tiles.length || !this.hasStoppers) return 0;
    let bits = here ? moveRestrictionsFor(MR_DIR_HERE, this.tiles[index], this.tileFlags[index]) : moveRestrictionsRaw(this.tiles[index], this.tileFlags[index]);
    if (this.frontIndex !== undefined && this.frontFlags !== undefined) bits |= here ? moveRestrictionsFor(MR_DIR_HERE, this.frontIndex[index], this.frontFlags[index]) : moveRestrictionsRaw(this.frontIndex[index], this.frontFlags[index]);
    return bits;
  }

  setTile(index: number, tile: number): void {
    if (index < 0 || index >= this.tiles.length) return;
    const spikes = this.spikeKinds;
    if (spikes !== undefined) {

      this.rawTiles[index] = tile;
      spikes[index] = isFngSpike(tile) ? tile : 0;
      tile = fngGameTile(tile);
    }
    this.tiles[index] = tile;
    let f = 0;
    if (tile === TILE_SOLID) f |= 1;
    else if (tile === TILE_NOHOOK) f |= 1 | 2;
    else if (tile === TILE_DEATH) f |= 4;
    const ft = this.frontIndex !== undefined ? this.frontIndex[index] : TILE_AIR;
    if (tile === TILE_FREEZE || ft === TILE_FREEZE) f |= 8;
    if (tile === TILE_UNFREEZE || ft === TILE_UNFREEZE) f |= 16;
    if (tile === TILE_DFREEZE || ft === TILE_DFREEZE) f |= 32;
    if (ft === TILE_DEATH) f |= 64;
    this.flags[index] = f;
    this.derivedTables = undefined;
    this.tileRevision++;
    if (isHookThroughTile(tile)) this.hasHookThrough = true;
    if (isStopper(tile)) this.hasStoppers = true;
  }

  teleAt(x: number, y: number): { type: number; number: number } {
    const t = this.teleType;
    if (t === undefined) return { type: 0, number: 0 };
    const tx = Math.min(this.width - 1, Math.max(0, Math.trunc((float32 ? roundToInt32(x) : roundToInt(x)) / 32)));
    const ty = Math.min(this.height - 1, Math.max(0, Math.trunc((float32 ? roundToInt32(y) : roundToInt(y)) / 32)));
    const i = ty * this.width + tx;
    return { type: t[i], number: this.teleNumber === undefined ? 0 : this.teleNumber[i] };
  }

  hasTele(): boolean {
    return this.teleType !== undefined;
  }

  teleTypeAtIndex(index: number): number {
    const t = this.teleType;
    return t === undefined || index < 0 || index >= t.length ? 0 : t[index];
  }

  teleNumberAtIndex(index: number): number {
    const n = this.teleNumber;
    return n === undefined || index < 0 || index >= n.length ? 0 : n[index];
  }

  teleOutsFor(number: number): Vec2[] {
    if (this.teleOuts === undefined) {
      this.teleOuts = this.collectTele(TILE_TELEOUT);
      this.teleCheckOuts = this.collectTele(TILE_TELECHECKOUT);
    }
    return this.teleOuts.get(number) ?? [];
  }

  teleCheckOutsFor(number: number): Vec2[] {
    if (this.teleCheckOuts === undefined) this.teleOutsFor(0);
    return this.teleCheckOuts?.get(number) ?? [];
  }

  private collectTele(type: number): Map<number, Vec2[]> {
    const outs = new Map<number, Vec2[]>();
    const t = this.teleType;
    const n = this.teleNumber;
    if (t !== undefined && n !== undefined) {
      for (let i = 0; i < t.length; i++) {
        if (t[i] !== type || n[i] === 0) continue;
        const list = outs.get(n[i]) ?? [];
        list.push({ x: (i % this.width) * 32 + 16, y: Math.trunc(i / this.width) * 32 + 16 });
        outs.set(n[i], list);
      }
    }
    return outs;
  }

  private teleCheckOuts: Map<number, Vec2[]> | undefined;
  private teleOuts: Map<number, Vec2[]> | undefined;

  getTileIndex(x: number, y: number): number {
    return this.tiles[this.indexAt(x, y)] ?? TILE_AIR;
  }

  getFrontTileIndex(x: number, y: number): number {
    const f = this.frontIndex;
    return f === undefined ? TILE_AIR : f[this.indexAt(x, y)] ?? TILE_AIR;
  }

  private colAt(x: number): number {
    const ix = x > 0 ? Math.trunc(x + 0.5) : Math.trunc(x - 0.5);
    let nx = ix >> 5;
    if (nx < 0) nx = 0;
    else if (nx > this.width - 1) nx = this.width - 1;
    return nx;
  }

  private rowAt(y: number): number {
    const iy = y > 0 ? Math.trunc(y + 0.5) : Math.trunc(y - 0.5);
    let ny = iy >> 5;
    if (ny < 0) ny = 0;
    else if (ny > this.height - 1) ny = this.height - 1;
    return ny;
  }

  private indexAt(x: number, y: number): number {
    const ix = x > 0 ? Math.trunc(x + 0.5) : Math.trunc(x - 0.5);
    const iy = y > 0 ? Math.trunc(y + 0.5) : Math.trunc(y - 0.5);

    let nx = ix >> 5;
    let ny = iy >> 5;
    if (nx < 0) nx = 0;
    else if (nx > this.width - 1) nx = this.width - 1;
    if (ny < 0) ny = 0;
    else if (ny > this.height - 1) ny = this.height - 1;
    return ny * this.width + nx;
  }

  getCollisionAt(x: number, y: number): number {
    const f = this.flags[this.indexAt(x, y)];
    return ((f & 1) === 0 ? 0 : CFLAG_SOLID) | ((f & 2) === 0 ? 0 : CFLAG_NOHOOK) | ((f & 4) === 0 ? 0 : CFLAG_DEATH);
  }

  private checkPoint(x: number, y: number): boolean {
    return (this.flags[this.indexAt(x, y)] & 1) !== 0;
  }

  isSolid(x: number, y: number): boolean {
    return (this.flags[this.indexAt(x, y)] & 1) !== 0;
  }

  isSolidEither(xa: number, xb: number, y: number): boolean {
    const row = this.rowAt(y) * this.width;
    return (this.flags[row + this.colAt(xa)] & 1) !== 0 || (this.flags[row + this.colAt(xb)] & 1) !== 0;
  }

  isDeath(x: number, y: number): boolean {
    return (this.flags[this.indexAt(x, y)] & 68) !== 0;
  }

  spikeAt(x: number, y: number): number {
    const s = this.spikeKinds;
    return s === undefined ? 0 : s[this.indexAt(x, y)];
  }

  spikeAtIndex(index: number): number {
    const s = this.spikeKinds;
    return s === undefined || index < 0 || index >= s.length ? 0 : s[index];
  }

  rawTileAtIndex(index: number): number {
    return index < 0 || index >= this.rawTiles.length ? 0 : this.rawTiles[index];
  }

  isFreeze(x: number, y: number): boolean {
    return (this.flags[this.indexAt(x, y)] & 8) !== 0;
  }

  solidCell(i: number): boolean {
    return (this.flags[i] & 1) !== 0;
  }

  hazardCell(i: number): boolean {
    return (this.flags[i] & (4 | 8 | 32 | 64)) !== 0;
  }

  isDeepFreeze(x: number, y: number): boolean {
    return (this.flags[this.indexAt(x, y)] & 32) !== 0;
  }

  isAnyFreeze(x: number, y: number): boolean {
    return (this.flags[this.indexAt(x, y)] & 40) !== 0;
  }

  isUnFreeze(x: number, y: number): boolean {
    return (this.flags[this.indexAt(x, y)] & 16) !== 0;
  }

  isNoHook(x: number, y: number): boolean {
    return (this.flags[this.indexAt(x, y)] & 2) !== 0;
  }

  testBox(pos: Vec2, size: Vec2): boolean {
    return this.testBoxAt(pos.x, pos.y, size.x * 0.5, size.y * 0.5);
  }

  private testBoxAt(x: number, y: number, halfX: number, halfY: number): boolean {
    const f = this.flags;
    const w = this.width;
    const left = this.colAt(x - halfX);
    const right = this.colAt(x + halfX);
    const top = this.rowAt(y - halfY) * w;
    const bottom = this.rowAt(y + halfY) * w;
    return ((f[top + left] | f[top + right] | f[bottom + left] | f[bottom + right]) & 1) !== 0;
  }

  moveBox(inoutPos: Vec2, inoutVel: Vec2, size: Vec2, elasticity: Vec2): boolean {
    if (float32) return this.moveBox32(inoutPos, inoutVel, size, elasticity);
    let posX = inoutPos.x;
    let posY = inoutPos.y;
    let velX = inoutVel.x;
    let velY = inoutVel.y;
    let grounded = false;
    const halfX = size.x * 0.5;
    const halfY = size.y * 0.5;

    const distance = Math.sqrt(velX * velX + velY * velY);

    const max = distance >= 2147483648 ? -2147483648 : Math.trunc(distance);

    if (distance > 0.00001) {
      const fraction = 1.0 / (max + 1);
      const elasticityX = clamp(elasticity.x, -1.0, 1.0);
      const elasticityY = clamp(elasticity.y, -1.0, 1.0);

      const sat = this.derived()?.solidSat;
      const padX = Math.abs(halfX);
      const padY = Math.abs(halfY);
      if (sat !== undefined && this.boxFree(sat, Math.min(posX, posX + velX) - padX - 2, Math.max(posX, posX + velX) + padX + 2, Math.min(posY, posY + velY) - padY - 2, Math.max(posY, posY + velY) + padY + 2)) {
        for (let i = 0; i <= max; i++) {
          if (velX === 0 && velY === 0) break;
          const newX = posX + velX * fraction;
          const newY = posY + velY * fraction;
          if (newX === posX && newY === posY) break;
          posX = newX;
          posY = newY;
        }
        inoutPos.x = posX;
        inoutPos.y = posY;
        inoutVel.x = velX;
        inoutVel.y = velY;
        return false;
      }

      for (let i = 0; i <= max; i++) {

        if (velX === 0 && velY === 0) {
          break;
        }

        let newX = posX + velX * fraction;
        let newY = posY + velY * fraction;

        if (newX === posX && newY === posY) {
          break;
        }

        if (this.testBoxAt(newX, newY, halfX, halfY)) {
          let hits = 0;

          if (this.testBoxAt(posX, newY, halfX, halfY)) {
            if (elasticityY > 0 && velY > 0) grounded = true;
            newY = posY;
            velY *= -elasticityY;
            hits++;
          }

          if (this.testBoxAt(newX, posY, halfX, halfY)) {
            newX = posX;
            velX *= -elasticityX;
            hits++;
          }

          if (hits === 0) {
            if (elasticityY > 0 && velY > 0) grounded = true;
            newY = posY;
            velY *= -elasticityY;
            newX = posX;
            velX *= -elasticityX;
          }
        }

        posX = newX;
        posY = newY;
      }
    }

    inoutPos.x = posX;
    inoutPos.y = posY;
    inoutVel.x = velX;
    inoutVel.y = velY;
    return grounded;
  }

  private moveBox32(inoutPos: Vec2, inoutVel: Vec2, size: Vec2, elasticity: Vec2): boolean {

    const f = Math.fround;
    let posX = f(inoutPos.x);
    let posY = f(inoutPos.y);
    let velX = f(inoutVel.x);
    let velY = f(inoutVel.y);
    let grounded = false;
    const halfX = size.x * 0.5;
    const halfY = size.y * 0.5;

    const distance = f(Math.sqrt(f(f(velX * velX) + f(velY * velY))));

    const max = distance >= 2147483648 ? -2147483648 : Math.trunc(distance);

    if (distance > 0.00001) {
      const fraction = f(1.0 / (max + 1));
      const elasticityX = clamp(f(elasticity.x), -1.0, 1.0);
      const elasticityY = clamp(f(elasticity.y), -1.0, 1.0);

      const sat = this.derived()?.solidSat;
      const padX = Math.abs(halfX);
      const padY = Math.abs(halfY);
      if (sat !== undefined && this.boxFree(sat, Math.min(posX, posX + velX) - padX - 2, Math.max(posX, posX + velX) + padX + 2, Math.min(posY, posY + velY) - padY - 2, Math.max(posY, posY + velY) + padY + 2)) {
        for (let i = 0; i <= max; i++) {
          if (velX === 0 && velY === 0) break;
          const newX = f(posX + f(velX * fraction));
          const newY = f(posY + f(velY * fraction));
          if (newX === posX && newY === posY) break;
          posX = newX;
          posY = newY;
        }
        inoutPos.x = posX;
        inoutPos.y = posY;
        inoutVel.x = velX;
        inoutVel.y = velY;
        return false;
      }

      for (let i = 0; i <= max; i++) {

        if (velX === 0 && velY === 0) {
          break;
        }

        let newX = f(posX + f(velX * fraction));
        let newY = f(posY + f(velY * fraction));

        if (newX === posX && newY === posY) {
          break;
        }

        if (this.testBoxAt(newX, newY, halfX, halfY)) {
          let hits = 0;

          if (this.testBoxAt(posX, newY, halfX, halfY)) {
            if (elasticityY > 0 && velY > 0) grounded = true;
            newY = posY;
            velY = f(velY * -elasticityY);
            hits++;
          }

          if (this.testBoxAt(newX, posY, halfX, halfY)) {
            newX = posX;
            velX = f(velX * -elasticityX);
            hits++;
          }

          if (hits === 0) {
            if (elasticityY > 0 && velY > 0) grounded = true;
            newY = posY;
            velY = f(velY * -elasticityY);
            newX = posX;
            velX = f(velX * -elasticityX);
          }
        }

        posX = newX;
        posY = newY;
      }
    }

    inoutPos.x = posX;
    inoutPos.y = posY;
    inoutVel.x = velX;
    inoutVel.y = velY;
    return grounded;
  }

  movePoint(inoutPos: Vec2, inoutVel: Vec2, elasticity: number, bounces: { count: number } | null): void {
    if (bounces) bounces.count = 0;

    const pos: Vec2 = { x: inoutPos.x, y: inoutPos.y };
    const vel: Vec2 = { x: inoutVel.x, y: inoutVel.y };
    if (this.checkPoint(pos.x + vel.x, pos.y + vel.y)) {
      let affected = 0;
      if (this.checkPoint(pos.x + vel.x, pos.y)) {
        inoutVel.x *= -elasticity;
        if (bounces) bounces.count++;
        affected++;
      }

      if (this.checkPoint(pos.x, pos.y + vel.y)) {
        inoutVel.y *= -elasticity;
        if (bounces) bounces.count++;
        affected++;
      }

      if (affected === 0) {
        inoutVel.x *= -elasticity;
        inoutVel.y *= -elasticity;
      }
    } else {
      inoutPos.x = pos.x + vel.x;
      inoutPos.y = pos.y + vel.y;
    }
  }

  tileExists(index: number): boolean {
    if (index < 0) return false;

    const e = this.derived()?.exists[index];
    if (e !== undefined) return e !== 0;
    return this.tileExistsExact(index);
  }

  private tileExistsExact(index: number): boolean {
    if (index < 0) return false;
    const t = this.tiles[index];
    if ((t >= TILE_FREEZE && t <= TILE_TELE_LASER_DISABLE) || (t >= TILE_LFREEZE && t <= TILE_LUNFREEZE)) return true;

    const fi = this.frontIndex;
    if (fi !== undefined) {
      const ft = fi[index];
      if ((ft >= TILE_FREEZE && ft <= TILE_TELE_LASER_DISABLE) || (ft >= TILE_LFREEZE && ft <= TILE_LUNFREEZE)) return true;
    }

    const ty = this.teleTypeAtIndex(index);
    if (ty === TILE_TELEIN || ty === TILE_TELEINEVIL || ty === TILE_TELECHECKINEVIL || ty === TILE_TELECHECK || ty === TILE_TELECHECKIN) return true;

    if (this.speedupForce !== undefined && index < this.speedupForce.length && this.speedupForce[index] !== 0) return true;
    if (this.tuneType !== undefined && index < this.tuneType.length && this.tuneType[index] !== 0) return true;

    if (this.doorIndex !== undefined && this.doorIndex[index] !== 0) return true;
    if (this.swType !== undefined && this.swType[index] !== 0) return true;
    return this.hasStoppers && this.tileExistsNext(index);
  }

  tuneZoneAt(pos: Vec2): number {
    const type = this.tuneType;
    if (type === undefined) return 0;
    const nx = clamp(Math.trunc(Math.trunc(pos.x) / 32), 0, this.width - 1);
    const ny = clamp(Math.trunc(Math.trunc(pos.y) / 32), 0, this.height - 1);
    const index = ny * this.width + nx;
    return type[index] !== 0 ? (this.tuneNumber as Uint8Array)[index] : 0;
  }

  tuningOfZone(zone: number): TuningParams {
    return this.zoneSets[zone] ?? TUNING;
  }

  private tileExistsNext(index: number): boolean {
    const n = this.tiles.length;
    const w = this.width;
    const left = index - 1 > 0 ? index - 1 : index;
    const right = index + 1 < n ? index + 1 : index;
    const below = index + w < n ? index + w : index;
    const above = index - w > 0 ? index - w : index;
    const layer = (idx: Uint8Array, fl: Uint8Array): boolean => {
      if ((idx[right] === TILE_STOP && fl[right] === ROTATION_270) || (idx[left] === TILE_STOP && fl[left] === ROTATION_90)) return true;
      if ((idx[below] === TILE_STOP && fl[below] === ROTATION_0) || (idx[above] === TILE_STOP && fl[above] === ROTATION_180)) return true;
      if (idx[right] === TILE_STOPA || idx[left] === TILE_STOPA || idx[right] === TILE_STOPS || idx[left] === TILE_STOPS) return true;
      if (idx[below] === TILE_STOPA || idx[above] === TILE_STOPA || idx[below] === TILE_STOPS || idx[above] === TILE_STOPS) return true;
      return false;
    };
    if (layer(this.tiles, this.tileFlags)) return true;
    if (this.frontIndex !== undefined && this.frontFlags !== undefined && layer(this.frontIndex, this.frontFlags)) return true;
    return this.doorIndex !== undefined && this.doorFlags !== undefined && layer(this.doorIndex, this.doorFlags);
  }

  getMoveRestrictions(pos: Vec2, distance = 18, overrideCenterIndex = -1, doors?: Uint8Array): number {
    if (doors === undefined || this.doorIndex === undefined) return this.getStopperRestrictions(pos, distance, overrideCenterIndex);
    const di = this.doorIndex;
    const dn = this.doorNumber as Uint8Array;
    let restrictions = this.getStopperRestrictions(pos, distance, overrideCenterIndex);
    for (let d = 0; d < 5; d++) {
      let index = this.indexAt(pos.x + MR_DX[d] * distance, pos.y + MR_DY[d] * distance);
      if (d === MR_DIR_HERE && overrideCenterIndex >= 0) index = overrideCenterIndex;
      if (di[index] === 0) continue;
      const n = dn[index];
      if (n <= this.highestSwitchNumber && doors[n] === 1) restrictions |= moveRestrictionsFor(d, TILE_STOPA, 0);
    }
    return restrictions;
  }

  private getStopperRestrictions(pos: Vec2, distance: number, overrideCenterIndex: number): number {
    if (!this.hasStoppers) return 0;

    if (distance >= 0 && distance <= 30 && inRange(pos.x) && inRange(pos.y)) {
      const d = this.derived();
      if (d !== undefined && (overrideCenterIndex < 0 || (overrideCenterIndex < d.restrictCell.length && d.restrictCell[overrideCenterIndex] === 0))) {
        if (d.restrictNear[this.indexAt(pos.x, pos.y)] === 0) return 0;
      }
    }
    let restrictions = 0;
    const fi = this.frontIndex;
    const ff = this.frontFlags;
    for (let d = 0; d < 5; d++) {
      let index = this.indexAt(pos.x + MR_DX[d] * distance, pos.y + MR_DY[d] * distance);
      if (d === MR_DIR_HERE && overrideCenterIndex >= 0) index = overrideCenterIndex;
      restrictions |= moveRestrictionsFor(d, this.tiles[index], this.tileFlags[index]);
      if (fi !== undefined && ff !== undefined) restrictions |= moveRestrictionsFor(d, fi[index], ff[index]);
    }
    return restrictions;
  }

  getMapIndex(pos: Vec2): number {
    const nx = clamp(Math.trunc(Math.trunc(pos.x) / 32), 0, this.width - 1);
    const ny = clamp(Math.trunc(Math.trunc(pos.y) / 32), 0, this.height - 1);
    const index = ny * this.width + nx;
    return this.tileExists(index) ? index : -1;
  }

  getMapIndices(prevPos: Vec2, pos: Vec2, out: number[]): number[] {
    if (float32) return this.getMapIndices32(prevPos, pos, out);

    if (out.length !== 0) out.length = 0;
    const d = vdistance(prevPos, pos);
    const end = Math.trunc(d + 1);
    if (d === 0) {
      const nx = clamp(Math.trunc(Math.trunc(pos.x) / 32), 0, this.width - 1);
      const ny = clamp(Math.trunc(Math.trunc(pos.y) / 32), 0, this.height - 1);
      const index = ny * this.width + nx;
      if (this.tileExists(index)) out.push(index);
      return out;
    }

    const dt = this.derived();
    if (dt !== undefined) {
      const loX = Math.min(prevPos.x, pos.x) - 1;
      const hiX = Math.max(prevPos.x, pos.x) + 1;
      const loY = Math.min(prevPos.y, pos.y) - 1;
      const hiY = Math.max(prevPos.y, pos.y) + 1;
      if (inRange(loX) && inRange(hiX) && inRange(loY) && inRange(hiY)) {
        const cx0 = clamp(Math.trunc(Math.trunc(loX) / 32), 0, this.width - 1);
        const cx1 = clamp(Math.trunc(Math.trunc(hiX) / 32), 0, this.width - 1);
        const cy0 = clamp(Math.trunc(Math.trunc(loY) / 32), 0, this.height - 1);
        const cy1 = clamp(Math.trunc(Math.trunc(hiY) / 32), 0, this.height - 1);
        if (this.satCount(dt.existsSat, cx0, cy0, cx1, cy1) === 0) return out;
      }
    }
    let lastIndex = 0;

    const exists = dt?.exists;
    for (let i = 0; i < end; i++) {
      const a = i / d;
      const tx = prevPos.x + (pos.x - prevPos.x) * a;
      const ty = prevPos.y + (pos.y - prevPos.y) * a;
      const nx = clamp(Math.trunc(Math.trunc(tx) / 32), 0, this.width - 1);
      const ny = clamp(Math.trunc(Math.trunc(ty) / 32), 0, this.height - 1);
      const index = ny * this.width + nx;
      if (lastIndex === index) continue;
      const e = exists === undefined ? undefined : exists[index];
      if (e !== undefined ? e !== 0 : this.tileExists(index)) {
        out.push(index);
        lastIndex = index;
      }
    }
    return out;
  }

  private getMapIndices32(prevPos: Vec2, pos: Vec2, out: number[]): number[] {

    if (out.length !== 0) out.length = 0;

    const f = Math.fround;
    const px = f(prevPos.x);
    const py = f(prevPos.y);
    const ddx = f(f(pos.x) - px);
    const ddy = f(f(pos.y) - py);
    const d = f(Math.sqrt(f(f(ddx * ddx) + f(ddy * ddy))));
    const end = Math.trunc(f(d + 1));
    if (d === 0) {
      const nx = clamp(Math.trunc(Math.trunc(pos.x) / 32), 0, this.width - 1);
      const ny = clamp(Math.trunc(Math.trunc(pos.y) / 32), 0, this.height - 1);
      const index = ny * this.width + nx;
      if (this.tileExists(index)) out.push(index);
      return out;
    }

    const dt = this.derived();
    if (dt !== undefined) {
      const loX = Math.min(prevPos.x, pos.x) - 1;
      const hiX = Math.max(prevPos.x, pos.x) + 1;
      const loY = Math.min(prevPos.y, pos.y) - 1;
      const hiY = Math.max(prevPos.y, pos.y) + 1;
      if (inRange(loX) && inRange(hiX) && inRange(loY) && inRange(hiY)) {
        const cx0 = clamp(Math.trunc(Math.trunc(loX) / 32), 0, this.width - 1);
        const cx1 = clamp(Math.trunc(Math.trunc(hiX) / 32), 0, this.width - 1);
        const cy0 = clamp(Math.trunc(Math.trunc(loY) / 32), 0, this.height - 1);
        const cy1 = clamp(Math.trunc(Math.trunc(hiY) / 32), 0, this.height - 1);
        if (this.satCount(dt.existsSat, cx0, cy0, cx1, cy1) === 0) return out;
      }
    }
    let lastIndex = 0;

    const exists = dt?.exists;
    for (let i = 0; i < end; i++) {
      const a = f(i / d);
      const tx = f(px + f(ddx * a));
      const ty = f(py + f(ddy * a));
      const nx = clamp(Math.trunc(Math.trunc(tx) / 32), 0, this.width - 1);
      const ny = clamp(Math.trunc(Math.trunc(ty) / 32), 0, this.height - 1);
      const index = ny * this.width + nx;
      if (lastIndex === index) continue;
      const e = exists === undefined ? undefined : exists[index];
      if (e !== undefined ? e !== 0 : this.tileExists(index)) {
        out.push(index);
        lastIndex = index;
      }
    }
    return out;
  }

  intersectLineTeleHook(pos0: Vec2, pos1: Vec2): { collision: number; outPos: Vec2; outBeforePos: Vec2; teleNr?: number } {
    const tt = this.teleType as Uint8Array;
    const tn = this.teleNumber as Uint8Array;
    let sat = this.hookTeleSat;
    if (sat === undefined) {
      const cells = new Uint8Array(tt.length);
      const hookType = this.hookTeleType;
      for (let i = 0; i < tt.length; i++) cells[i] = tt[i] === hookType && tn[i] !== 0 ? 1 : 0;
      sat = this.hookTeleSat = buildSat(cells, this.width, this.height);
    }
    if (this.boxFree(sat, Math.min(pos0.x, pos1.x) - 1, Math.max(pos0.x, pos1.x) + 1, Math.min(pos0.y, pos1.y) - 1, Math.max(pos0.y, pos1.y) + 1)) {
      return this.intersectLineHook(pos0, pos1);
    }
    const f = fl;
    const round = float32 ? roundToInt32 : roundToInt;

    const tx = pos0.x - pos1.x;
    const ty = pos0.y - pos1.y;
    let dx = 0;
    let dy = 0;
    if (Math.abs(tx) > Math.abs(ty)) dx = tx < 0 ? -32 : 32;
    else dy = ty < 0 ? -32 : 32;
    const x0 = f(pos0.x);
    const y0 = f(pos0.y);
    const rx = f(f(pos1.x) - x0);
    const ry = f(f(pos1.y) - y0);
    const distance = f(Math.sqrt(f(f(rx * rx) + f(ry * ry))));
    const end = Math.trunc(f(distance + 1));
    let lastX = x0;
    let lastY = y0;
    for (let k = 0; k <= end; k++) {
      const a = f(k / end);
      const px = f(x0 + f(rx * a));
      const py = f(y0 + f(ry * a));
      const ix = round(px);
      const iy = round(py);

      const nx = clamp(Math.trunc(ix / 32), 0, this.width - 1);
      const ny = clamp(Math.trunc(iy / 32), 0, this.height - 1);
      const index = ny * this.width + nx;
      if (tt[index] === this.hookTeleType && tn[index] !== 0) return { collision: CFLAG_TELEINHOOK, outPos: { x: px, y: py }, outBeforePos: { x: lastX, y: lastY }, teleNr: tn[index] };
      let hit = 0;
      if (this.checkPoint(ix, iy)) {
        if (!this.isThrough(ix, iy, dx, dy, pos0, pos1)) hit = this.getCollisionAt(ix, iy);
      } else if (this.isHookBlocker(ix, iy, pos0, pos1)) {
        hit = CFLAG_NOHOOK;
      }
      if (hit !== 0) return { collision: hit, outPos: { x: px, y: py }, outBeforePos: { x: lastX, y: lastY } };
      lastX = px;
      lastY = py;
    }
    return { collision: 0, outPos: { x: pos1.x, y: pos1.y }, outBeforePos: { x: pos1.x, y: pos1.y } };
  }

  intersectLineHook(pos0: Vec2, pos1: Vec2): { collision: number; outPos: Vec2; outBeforePos: Vec2; teleNr?: number } {
    if (float32) return this.intersectLineHook32(pos0, pos1);
    if (!this.hasHookThrough) return this.intersectLine(pos0, pos1);

    const tx = pos0.x - pos1.x;
    const ty = pos0.y - pos1.y;
    let dx = 0;
    let dy = 0;
    if (Math.abs(tx) > Math.abs(ty)) dx = tx < 0 ? -32 : 32;
    else dy = ty < 0 ? -32 : 32;
    const distance = vdistance(pos0, pos1);
    const end = Math.trunc(distance + 1);

    const x0 = pos0.x;
    const y0 = pos0.y;
    const rx = pos1.x - x0;
    const ry = pos1.y - y0;
    let lastX = x0;
    let lastY = y0;

    const sat = this.derived()?.hookSat;
    if (sat !== undefined) {
      if (this.boxFree(sat, Math.min(x0, pos1.x) - 1, Math.max(x0, pos1.x) + 1, Math.min(y0, pos1.y) - 1, Math.max(y0, pos1.y) + 1)) {
        return { collision: 0, outPos: { x: pos1.x, y: pos1.y }, outBeforePos: { x: pos1.x, y: pos1.y } };
      }
    }
    let i = 0;
    while (i <= end) {
      let runEnd = i;
      if (sat !== undefined && end > RAY_RUN) {
        runEnd = Math.min(i + RAY_RUN - 1, end);
        if (this.runFree(sat, x0, y0, rx, ry, end, i, runEnd)) {
          const a = runEnd / end;
          lastX = x0 + rx * a;
          lastY = y0 + ry * a;
          i = runEnd + 1;
          continue;
        }
      }
      for (let k = i; k <= runEnd; k++) {
        const a = k / end;
        const px = x0 + rx * a;
        const py = y0 + ry * a;
        const ix = roundToInt(px);
        const iy = roundToInt(py);

        let hit = 0;
        if (this.checkPoint(ix, iy)) {
          if (!this.isThrough(ix, iy, dx, dy, pos0, pos1)) hit = this.getCollisionAt(ix, iy);
        } else if (this.isHookBlocker(ix, iy, pos0, pos1)) {
          hit = CFLAG_NOHOOK;
        }
        if (hit !== 0) return { collision: hit, outPos: { x: px, y: py }, outBeforePos: { x: lastX, y: lastY } };

        lastX = px;
        lastY = py;
      }
      i = runEnd + 1;
    }
    return {
      collision: 0,
      outPos: { x: pos1.x, y: pos1.y },
      outBeforePos: { x: pos1.x, y: pos1.y },
    };
  }

  private intersectLineHook32(pos0: Vec2, pos1: Vec2): { collision: number; outPos: Vec2; outBeforePos: Vec2 } {
    if (!this.hasHookThrough) return this.intersectLine(pos0, pos1);

    const tx = pos0.x - pos1.x;
    const ty = pos0.y - pos1.y;
    let dx = 0;
    let dy = 0;
    if (Math.abs(tx) > Math.abs(ty)) dx = tx < 0 ? -32 : 32;
    else dy = ty < 0 ? -32 : 32;

    const f = Math.fround;
    const x0 = f(pos0.x);
    const y0 = f(pos0.y);
    const rx = f(f(pos1.x) - x0);
    const ry = f(f(pos1.y) - y0);
    const distance = f(Math.sqrt(f(f(rx * rx) + f(ry * ry))));
    const end = Math.trunc(f(distance + 1));
    let lastX = x0;
    let lastY = y0;

    const sat = this.derived()?.hookSat;
    if (sat !== undefined) {
      if (this.boxFree(sat, Math.min(x0, pos1.x) - 1, Math.max(x0, pos1.x) + 1, Math.min(y0, pos1.y) - 1, Math.max(y0, pos1.y) + 1)) {
        return { collision: 0, outPos: { x: pos1.x, y: pos1.y }, outBeforePos: { x: pos1.x, y: pos1.y } };
      }
    }
    let i = 0;
    while (i <= end) {
      let runEnd = i;
      if (sat !== undefined && end > RAY_RUN) {
        runEnd = Math.min(i + RAY_RUN - 1, end);
        if (this.runFree32(sat, x0, y0, rx, ry, end, i, runEnd)) {
          const a = f(runEnd / end);
          lastX = f(x0 + f(rx * a));
          lastY = f(y0 + f(ry * a));
          i = runEnd + 1;
          continue;
        }
      }
      for (let k = i; k <= runEnd; k++) {
        const a = f(k / end);
        const px = f(x0 + f(rx * a));
        const py = f(y0 + f(ry * a));
        const ix = roundToInt32(px);
        const iy = roundToInt32(py);

        let hit = 0;
        if (this.checkPoint(ix, iy)) {
          if (!this.isThrough(ix, iy, dx, dy, pos0, pos1)) hit = this.getCollisionAt(ix, iy);
        } else if (this.isHookBlocker(ix, iy, pos0, pos1)) {
          hit = CFLAG_NOHOOK;
        }
        if (hit !== 0) return { collision: hit, outPos: { x: px, y: py }, outBeforePos: { x: lastX, y: lastY } };

        lastX = px;
        lastY = py;
      }
      i = runEnd + 1;
    }
    return {
      collision: 0,
      outPos: { x: pos1.x, y: pos1.y },
      outBeforePos: { x: pos1.x, y: pos1.y },
    };
  }

  private isThrough(x: number, y: number, offsetX: number, offsetY: number, pos0: Vec2, pos1: Vec2): boolean {
    const index = this.indexAt(x, y);
    const fi = this.frontIndex;
    const ff = this.frontFlags;
    if (fi !== undefined && ff !== undefined) {
      const t = fi[index];
      if (t === TILE_THROUGH_ALL || t === TILE_THROUGH_CUT) return true;
      if (t === TILE_THROUGH_DIR) {
        const f = ff[index];
        if ((f === ROTATION_0 && pos0.y > pos1.y) || (f === ROTATION_90 && pos0.x < pos1.x) || (f === ROTATION_180 && pos0.y < pos1.y) || (f === ROTATION_270 && pos0.x > pos1.x)) return true;
      }
    }
    const offsetIndex = this.indexAt(x + offsetX, y + offsetY);
    return this.tiles[offsetIndex] === TILE_THROUGH || (fi !== undefined && fi[offsetIndex] === TILE_THROUGH);
  }

  private isHookBlocker(x: number, y: number, pos0: Vec2, pos1: Vec2): boolean {
    const index = this.indexAt(x, y);
    const blocks = (t: number, f: number): boolean => {
      if (t === TILE_THROUGH_ALL) return true;
      return t === TILE_THROUGH_DIR && ((f === ROTATION_0 && pos0.y < pos1.y) || (f === ROTATION_90 && pos0.x > pos1.x) || (f === ROTATION_180 && pos0.y > pos1.y) || (f === ROTATION_270 && pos0.x < pos1.x));
    };
    if (blocks(this.tiles[index], this.tileFlags[index])) return true;
    return this.frontIndex !== undefined && this.frontFlags !== undefined && blocks(this.frontIndex[index], this.frontFlags[index]);
  }

  intersectLine(pos0: Vec2, pos1: Vec2): { collision: number; outPos: Vec2; outBeforePos: Vec2 } {
    if (float32) return this.intersectLine32(pos0, pos1);
    const distance = vdistance(pos0, pos1);
    const end = Math.trunc(distance + 1);
    const x0 = pos0.x;
    const y0 = pos0.y;
    const dx = pos1.x - x0;
    const dy = pos1.y - y0;
    let lastX = x0;
    let lastY = y0;

    const sat = this.derived()?.solidSat;
    if (sat !== undefined) {
      if (this.boxFree(sat, Math.min(x0, pos1.x) - 1, Math.max(x0, pos1.x) + 1, Math.min(y0, pos1.y) - 1, Math.max(y0, pos1.y) + 1)) {
        return { collision: 0, outPos: { x: pos1.x, y: pos1.y }, outBeforePos: { x: pos1.x, y: pos1.y } };
      }
    }
    let i = 0;
    while (i <= end) {
      let runEnd = i;
      if (sat !== undefined && end > RAY_RUN) {
        runEnd = Math.min(i + RAY_RUN - 1, end);
        if (this.runFree(sat, x0, y0, dx, dy, end, i, runEnd)) {
          const a = runEnd / end;
          lastX = x0 + dx * a;
          lastY = y0 + dy * a;
          i = runEnd + 1;
          continue;
        }
      }
      for (let k = i; k <= runEnd; k++) {
        const a = k / end;
        const px = x0 + dx * a;
        const py = y0 + dy * a;
        const ix = roundToInt(px);
        const iy = roundToInt(py);

        if (this.checkPoint(ix, iy)) {
          return { collision: this.getCollisionAt(ix, iy), outPos: { x: px, y: py }, outBeforePos: { x: lastX, y: lastY } };
        }

        lastX = px;
        lastY = py;
      }
      i = runEnd + 1;
    }
    return {
      collision: 0,
      outPos: { x: pos1.x, y: pos1.y },
      outBeforePos: { x: pos1.x, y: pos1.y },
    };
  }

  intersectLineFloat(pos0: Vec2, pos1: Vec2): { collision: number; outPos: Vec2; outBeforePos: Vec2 } {
    return this.intersectLine32(pos0, pos1);
  }

  private intersectLine32(pos0: Vec2, pos1: Vec2): { collision: number; outPos: Vec2; outBeforePos: Vec2 } {

    const f = Math.fround;
    const x0 = f(pos0.x);
    const y0 = f(pos0.y);
    const dx = f(f(pos1.x) - x0);
    const dy = f(f(pos1.y) - y0);
    const distance = f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
    const end = Math.trunc(f(distance + 1));
    let lastX = x0;
    let lastY = y0;

    const sat = this.derived()?.solidSat;
    if (sat !== undefined) {
      if (this.boxFree(sat, Math.min(x0, pos1.x) - 1, Math.max(x0, pos1.x) + 1, Math.min(y0, pos1.y) - 1, Math.max(y0, pos1.y) + 1)) {
        return { collision: 0, outPos: { x: pos1.x, y: pos1.y }, outBeforePos: { x: pos1.x, y: pos1.y } };
      }
    }
    let i = 0;
    while (i <= end) {
      let runEnd = i;
      if (sat !== undefined && end > RAY_RUN) {
        runEnd = Math.min(i + RAY_RUN - 1, end);
        if (this.runFree32(sat, x0, y0, dx, dy, end, i, runEnd)) {
          const a = f(runEnd / end);
          lastX = f(x0 + f(dx * a));
          lastY = f(y0 + f(dy * a));
          i = runEnd + 1;
          continue;
        }
      }
      for (let k = i; k <= runEnd; k++) {
        const a = f(k / end);
        const px = f(x0 + f(dx * a));
        const py = f(y0 + f(dy * a));
        const ix = roundToInt32(px);
        const iy = roundToInt32(py);

        if (this.checkPoint(ix, iy)) {
          return { collision: this.getCollisionAt(ix, iy), outPos: { x: px, y: py }, outBeforePos: { x: lastX, y: lastY } };
        }

        lastX = px;
        lastY = py;
      }
      i = runEnd + 1;
    }
    return {
      collision: 0,
      outPos: { x: pos1.x, y: pos1.y },
      outBeforePos: { x: pos1.x, y: pos1.y },
    };
  }
}

export type Pickup = {

  id: number;

  tile: number;
  layer: number;

  number: number;
  x: number;
  y: number;

  moving: boolean;
};

export function isPickupTile(tile: number): boolean {
  return (
    tile === TILE_ENTITY_ARMOR_1 || tile === TILE_ENTITY_HEALTH_1 || tile === TILE_ENTITY_WEAPON_SHOTGUN || tile === TILE_ENTITY_WEAPON_GRENADE ||
    tile === TILE_ENTITY_POWERUP_NINJA || tile === TILE_ENTITY_WEAPON_LASER || tile === TILE_ENTITY_ARMOR_SHOTGUN || tile === TILE_ENTITY_ARMOR_GRENADE ||
    tile === TILE_ENTITY_ARMOR_NINJA || tile === TILE_ENTITY_ARMOR_LASER
  );
}

export class PickupMap {
  readonly list: Pickup[] = [];
  private readonly width: number;
  private readonly height: number;

  private readonly head: Int32Array;
  private readonly chain: Int32Array;

  constructor(col: Collision) {
    this.width = col.width;
    this.height = col.height;
    const front = col.frontIndex;
    for (let y = 0; y < col.height; y++) {
      for (let x = 0; x < col.width; x++) {
        const i = y * col.width + x;

        const moving = col.tiles[i] === 64 || col.tiles[i] === 65;
        if (isPickupTile(col.tiles[i])) this.list.push({ id: this.list.length, tile: col.tiles[i], layer: 0, number: 0, x: x * 32 + 16, y: y * 32 + 16, moving: false });
        if (front !== undefined && isPickupTile(front[i])) this.list.push({ id: this.list.length, tile: front[i], layer: 1, number: 0, x: x * 32 + 16, y: y * 32 + 16, moving });
        if (col.hasSwitch) {
          const st = col.getSwitchType(i);
          if (isPickupTile(st)) this.list.push({ id: this.list.length, tile: st, layer: 2, number: col.getSwitchNumber(i), x: x * 32 + 16, y: y * 32 + 16, moving });
        }
      }
    }
    this.head = new Int32Array(col.width * col.height).fill(-1);
    this.chain = new Int32Array(this.list.length).fill(-1);
    for (let k = this.list.length - 1; k >= 0; k--) {
      const cell = ((this.list[k].y - 16) / 32) * col.width + (this.list[k].x - 16) / 32;
      this.chain[k] = this.head[cell];
      this.head[cell] = k;
    }
  }

  within(x: number, y: number, reach: number, out: Pickup[], skipMoving = false): void {
    out.length = 0;
    if (this.list.length === 0) return;
    const x0 = Math.max(0, Math.floor((x - reach - 16) / 32));
    const x1 = Math.min(this.width - 1, Math.floor((x + reach - 16) / 32) + 1);
    const y0 = Math.max(0, Math.floor((y - reach - 16) / 32));
    const y1 = Math.min(this.height - 1, Math.floor((y + reach - 16) / 32) + 1);
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        for (let k = this.head[ty * this.width + tx]; k >= 0; k = this.chain[k]) {
          const p = this.list[k];
          if (skipMoving && p.moving) continue;
          const dx = p.x - x;
          const dy = p.y - y;
          if (Math.sqrt(dx * dx + dy * dy) >= reach) continue;

          let at = out.length;
          out.push(p);
          while (at > 0 && out[at - 1].id < p.id) {
            out[at] = out[at - 1];
            at--;
          }
          out[at] = p;
        }
      }
    }
  }
}

const pickupMaps = new WeakMap<Collision, { revision: number; map: PickupMap }>();
export function pickupsOf(col: Collision): PickupMap {
  const kept = pickupMaps.get(col);
  if (kept !== undefined && kept.revision === col.revision) return kept.map;
  const map = new PickupMap(col);
  pickupMaps.set(col, { revision: col.revision, map });
  return map;
}
