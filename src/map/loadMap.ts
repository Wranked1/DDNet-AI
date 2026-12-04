import { basename, extname } from "node:path";
import { Collision, DEFAULT_MAP_CONFIG } from "../core/collision.ts";
import type { MapConfig } from "../core/collision.ts";
import { consoleCommandName, consoleCommands, parseConsoleArgs, strToDouble, strToInt } from "./console.ts";
import { buildZoneTuning } from "../core/tuning.ts";
import type { TuneCommand } from "../core/tuning.ts";
import { DataFileReader } from "./datafile.ts";

export const MAPITEMTYPE_INFO = 1;
export const MAPITEMTYPE_LAYER = 5;
export const LAYERTYPE_TILES = 2;
export const TILESLAYERFLAG_GAME = 1 << 0;
export const TILESLAYERFLAG_TELE = 1 << 1;
export const TILESLAYERFLAG_SPEEDUP = 1 << 2;
export const TILESLAYERFLAG_FRONT = 1 << 3;
export const TILESLAYERFLAG_SWITCH = 1 << 4;
export const TILESLAYERFLAG_TUNE = 1 << 5;

export const MAX_MAP_TILES = 4_000_000;

export const MAX_MAP_TILES_OFFLINE = 16_000_000;
export const TILE_AIR = 0;
export const TILE_SOLID = 1;
export const TILE_DEATH = 2;
export const TILE_NOHOOK = 3;
export const TILE_NOLASER = 4;
export const TILE_FREEZE = 9;
export const TILE_UNFREEZE = 11;
export const TILE_DFREEZE = 12;
export const TILE_DUNFREEZE = 13;

const VERSION_TEEWORLDS_TILESKIP = 4;
const TILE_SIZE = 4;

const OFF_LAYER_TYPE = 4;
const OFF_TILEMAP_VERSION = 12;
const OFF_WIDTH = 16;
const OFF_HEIGHT = 20;
const OFF_FLAGS = 24;
const OFF_DATA = 56;

const OFF_TELE = 72;
const OFF_SPEEDUP = 76;
const OFF_TUNE = 88;

const OFF_TELE_V2 = 60;
const OFF_SPEEDUP_V2 = 64;
const OFF_FRONT = 80;
const OFF_SWITCH = 84;

const OFF_FRONT_V2 = 17 * 4;

const OFF_TUNE_V2 = 19 * 4;

const OFF_SWITCH_V2 = 18 * 4;
const MIN_DDRACE_TILEMAP_SIZE = OFF_TELE + 4;
const MIN_SPEEDUP_TILEMAP_SIZE = OFF_SPEEDUP + 4;
const MIN_FRONT_TILEMAP_SIZE = OFF_FRONT + 4;
const MIN_SWITCH_TILEMAP_SIZE = OFF_SWITCH + 4;
const MIN_TUNE_TILEMAP_SIZE = OFF_TUNE + 4;

const OFF_INFO_SETTINGS = 20;
const MIN_INFO_SETTINGS_SIZE = OFF_INFO_SETTINGS + 4;

const SPEEDUP_TILE_SIZE = 6;

const TELE_TILE_SIZE = 2;
const TUNE_TILE_SIZE = 2;

const SWITCH_TILE_SIZE = 4;
const MIN_TILEMAP_SIZE = OFF_DATA + 4;

export type TeleLayer = {

  numbers: Uint8Array;
  types: Uint8Array;
};

export type SpeedupLayer = {
  force: Uint8Array;
  maxSpeed: Uint8Array;
  angle: Int16Array;

  type: Uint8Array;
};

export type SwitchLayer = {
  number: Uint8Array;
  type: Uint8Array;
  flags: Uint8Array;
  delay: Uint8Array;
};

export type LoadedMap = {
  collision: Collision;
  width: number;
  height: number;
  name: string;
  tele?: TeleLayer;
  speedup?: SpeedupLayer;

  switch?: SwitchLayer;

  settings: MapSettings;

  layers: { tele: boolean; speedup: boolean; front: boolean; switch: boolean; tune: boolean };
};

export type MapSettings = { noWeakHook: boolean; tuneCommands: TuneCommand[]; switchOpen: number[]; svTeam?: 0 | 1 | 2 | 3; config: MapConfig };

const CONFIG_INTS: Readonly<Record<string, readonly [number, number]>> = {
  sv_no_weak_hook: [0, 1],
  sv_team: [0, 3],
  sv_freeze_delay: [1, 30],
  sv_hit: [0, 1],
  sv_endless_drag: [0, 1],
  sv_old_laser: [0, 1],
  sv_old_teleport_hook: [0, 1],
  sv_old_teleport_weapons: [0, 1],
  sv_teleport_hold_hook: [0, 1],
  sv_teleport_lose_weapons: [0, 1],
  sv_deepfly: [0, 1],
  sv_solo_server: [0, 1],
  sv_destroy_bullets_on_death: [0, 1],
  sv_destroy_lasers_on_death: [0, 1],
  sv_reset_pickups: [0, 1],
  sv_plasma_range: [1, 99999],
  sv_plasma_per_sec: [0, 50],
  sv_dragger_range: [1, 99999],
};

export const MAX_SETTINGS_BYTES = 1 << 20;

export function readMapSettings(df: DataFileReader): MapSettings {
  const settings: MapSettings = { noWeakHook: false, tuneCommands: [], switchOpen: [], config: { ...DEFAULT_MAP_CONFIG } };
  for (const item of df.findItems(MAPITEMTYPE_INFO)) {
    if (item.id !== 0) continue;
    if (item.sizeBytes < MIN_INFO_SETTINGS_SIZE) break;
    const index = item.data.getInt32(OFF_INFO_SETTINGS, true);
    if (!(index > -1)) break;
    let raw: Buffer;
    try {

      if (df.dataSizeOf(index) > MAX_SETTINGS_BYTES) break;
      raw = df.getData(index);
    } catch {
      break;
    }
    for (const line of raw.toString("latin1").split("\0")) {
      for (const command of consoleCommands(line)) runSetting(settings, command);
    }
    break;
  }
  return settings;
}

function runSetting(settings: MapSettings, command: string): void {
  const { name, args } = consoleCommandName(command);
  if (name === "tune") {

    const a = parseConsoleArgs(args, "s[tuning] ?f[value]");
    if (a !== null && a.length === 2) settings.tuneCommands.push({ zone: 0, name: a[0], value: strToDouble(a[1]) as number });
    return;
  }
  if (name === "tune_zone") {

    const a = parseConsoleArgs(args, "i[zone] s[tuning] f[value]");
    if (a !== null) settings.tuneCommands.push({ zone: strToInt(a[0]) as number, name: a[1], value: strToDouble(a[2]) as number });
    return;
  }
  if (name === "switch_open") {

    const a = parseConsoleArgs(args, "i[switch]");
    if (a !== null) settings.switchOpen.push(strToInt(a[0]) as number);
    return;
  }
  const range = Object.hasOwn(CONFIG_INTS, name) ? CONFIG_INTS[name] : undefined;
  if (range === undefined) return;

  const a = parseConsoleArgs(args, "?i");
  if (a === null || a.length === 0) return;
  let v = strToInt(a[0]) as number;
  const [min, max] = range;
  if (min !== max) {
    if (v < min) v = min;
    if (max !== 0 && v > max) v = max;
  }
  const on = v !== 0;
  const c = settings.config;
  switch (name) {
    case "sv_no_weak_hook":
      settings.noWeakHook = on;
      break;
    case "sv_team":
      settings.svTeam = v as 0 | 1 | 2 | 3;
      break;
    case "sv_freeze_delay":
      c.freezeDelay = v;
      break;
    case "sv_hit":
      c.hit = on;
      break;
    case "sv_endless_drag":
      c.endlessDrag = on;
      break;
    case "sv_old_laser":
      c.oldLaser = on;
      break;
    case "sv_old_teleport_hook":
      c.oldTeleportHook = on;
      break;
    case "sv_old_teleport_weapons":
      c.oldTeleportWeapons = on;
      break;
    case "sv_teleport_hold_hook":
      c.teleportHoldHook = on;
      break;
    case "sv_teleport_lose_weapons":
      c.teleportLoseWeapons = on;
      break;
    case "sv_deepfly":
      c.deepfly = on;
      break;
    case "sv_solo_server":
      c.soloServer = on;
      break;
    case "sv_reset_pickups":
      c.resetPickups = on;
      break;
    case "sv_plasma_range":
      c.plasmaRange = v;
      break;
    case "sv_plasma_per_sec":
      c.plasmaPerSec = v;
      break;
    case "sv_dragger_range":
      c.draggerRange = v;
      break;
    case "sv_destroy_bullets_on_death":
      c.destroyBulletsOnDeath = on;
      break;
    case "sv_destroy_lasers_on_death":
      c.destroyLasersOnDeath = on;
      break;
  }
}

export function loadMapCollision(path: string, opts?: { fng?: boolean; maxTiles?: number }): LoadedMap {
  const df = DataFileReader.open(path);
  const name = basename(path, extname(path));

  let game: { width: number; height: number; version: number; dataIndex: number } | undefined;
  let teleDataIndex = -1;
  let speedupDataIndex = -1;
  let frontDataIndex = -1;
  let switchDataIndex = -1;
  let tuneDataIndex = -1;
  const layers = { tele: false, speedup: false, front: false, switch: false, tune: false };
  for (const layer of df.findItems(MAPITEMTYPE_LAYER)) {
    if (layer.sizeBytes < MIN_TILEMAP_SIZE) continue;
    if (layer.data.getInt32(OFF_LAYER_TYPE, true) !== LAYERTYPE_TILES) continue;
    const flags = layer.data.getInt32(OFF_FLAGS, true);
    if ((flags & TILESLAYERFLAG_TELE) !== 0) {
      layers.tele = true;

      const off = layer.data.getInt32(OFF_TILEMAP_VERSION, true) <= 2 ? OFF_TELE_V2 : OFF_TELE;
      if (layer.sizeBytes >= (off === OFF_TELE_V2 ? off + 4 : MIN_DDRACE_TILEMAP_SIZE)) teleDataIndex = layer.data.getInt32(off, true);
    }
    if ((flags & TILESLAYERFLAG_SPEEDUP) !== 0) {
      layers.speedup = true;
      const off = layer.data.getInt32(OFF_TILEMAP_VERSION, true) <= 2 ? OFF_SPEEDUP_V2 : OFF_SPEEDUP;
      if (layer.sizeBytes >= (off === OFF_SPEEDUP_V2 ? off + 4 : MIN_SPEEDUP_TILEMAP_SIZE)) speedupDataIndex = layer.data.getInt32(off, true);
    }
    if ((flags & TILESLAYERFLAG_FRONT) !== 0) {
      layers.front = true;
      const version = layer.data.getInt32(OFF_TILEMAP_VERSION, true);
      const off = version <= 2 ? OFF_FRONT_V2 : OFF_FRONT;
      if (layer.sizeBytes >= (version <= 2 ? OFF_FRONT_V2 + 4 : MIN_FRONT_TILEMAP_SIZE)) frontDataIndex = layer.data.getInt32(off, true);
    }
    if ((flags & TILESLAYERFLAG_SWITCH) !== 0) {
      layers.switch = true;
      const version = layer.data.getInt32(OFF_TILEMAP_VERSION, true);
      const off = version <= 2 ? OFF_SWITCH_V2 : OFF_SWITCH;
      if (layer.sizeBytes >= (version <= 2 ? OFF_SWITCH_V2 + 4 : MIN_SWITCH_TILEMAP_SIZE)) switchDataIndex = layer.data.getInt32(off, true);
    }
    if ((flags & TILESLAYERFLAG_TUNE) !== 0) {
      layers.tune = true;
      const version = layer.data.getInt32(OFF_TILEMAP_VERSION, true);
      const off = version <= 2 ? OFF_TUNE_V2 : OFF_TUNE;
      if (layer.sizeBytes >= (version <= 2 ? OFF_TUNE_V2 + 4 : MIN_TUNE_TILEMAP_SIZE)) tuneDataIndex = layer.data.getInt32(off, true);
    }
    if ((flags & TILESLAYERFLAG_GAME) === 0) continue;
    if (game !== undefined) continue;
    game = {
      width: layer.data.getInt32(OFF_WIDTH, true),
      height: layer.data.getInt32(OFF_HEIGHT, true),
      version: layer.data.getInt32(OFF_TILEMAP_VERSION, true),
      dataIndex: layer.data.getInt32(OFF_DATA, true),
    };
  }
  if (game === undefined) {
    throw new Error(`map '${name}': no tiles layer with TILESLAYERFLAG_GAME found`);
  }

  const { width, height } = game;
  if (width <= 0 || height <= 0) {
    throw new Error(`map '${name}': invalid game layer size ${width}x${height}`);
  }
  if (width > 100000 || height > 100000 || width * height > (opts?.maxTiles ?? MAX_MAP_TILES)) {
    throw new Error(`map '${name}': game layer size ${width}x${height} exceeds the maximum allowed`);
  }
  const count = width * height;

  const tooBig = (index: number, limit: number): boolean => {
    try {
      return df.dataSizeOf(index) > limit;
    } catch {
      return false;
    }
  };
  if (tooBig(game.dataIndex, count * TILE_SIZE)) {
    throw new Error(`map '${name}': game layer data too large (${df.dataSizeOf(game.dataIndex)} bytes for ${width}x${height})`);
  }
  const blob = df.getData(game.dataIndex);
  const tiles = new Uint8Array(count);

  const tileFlags = new Uint8Array(count);

  if (game.version >= VERSION_TEEWORLDS_TILESKIP) {

    const srcCount = Math.floor(blob.length / TILE_SIZE);
    let dst = 0;
    let src = 0;
    while (dst < count && src < srcCount) {
      const index = blob[src * TILE_SIZE];
      const flags = blob[src * TILE_SIZE + 1];
      const skip = blob[src * TILE_SIZE + 2];
      for (let c = 0; c <= skip && dst < count; c++) {
        tileFlags[dst] = flags;
        tiles[dst++] = index;
      }
      src++;
    }
    if (dst < count) {
      throw new Error(`map '${name}': game layer tile stream ended early (${dst} of ${count} tiles)`);
    }
  } else {
    if (blob.length < count * TILE_SIZE) {
      throw new Error(`map '${name}': game layer data too small (${blob.length} bytes for ${width}x${height})`);
    }
    for (let i = 0; i < count; i++) {
      tiles[i] = blob[i * TILE_SIZE];
      tileFlags[i] = blob[i * TILE_SIZE + 1];
    }
  }

  let tele: TeleLayer | undefined;
  if (teleDataIndex >= 0 && !tooBig(teleDataIndex, count * TELE_TILE_SIZE)) {
    const raw = df.getData(teleDataIndex);

    if (raw.length >= count * TELE_TILE_SIZE) {
      const numbers = new Uint8Array(count);
      const types = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        numbers[i] = raw[i * TELE_TILE_SIZE];
        types[i] = raw[i * TELE_TILE_SIZE + 1];
      }
      tele = { numbers, types };
    }
  }

  let speedup: SpeedupLayer | undefined;
  if (speedupDataIndex >= 0 && !tooBig(speedupDataIndex, count * SPEEDUP_TILE_SIZE)) {
    const raw = df.getData(speedupDataIndex);
    if (raw.length >= count * SPEEDUP_TILE_SIZE) {
      const force = new Uint8Array(count);
      const maxSpeed = new Uint8Array(count);
      const angle = new Int16Array(count);
      const type = new Uint8Array(count);
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      for (let i = 0; i < count; i++) {
        force[i] = raw[i * SPEEDUP_TILE_SIZE];
        maxSpeed[i] = raw[i * SPEEDUP_TILE_SIZE + 1];
        type[i] = raw[i * SPEEDUP_TILE_SIZE + 2];
        angle[i] = view.getInt16(i * SPEEDUP_TILE_SIZE + 4, true);
      }
      speedup = { force, maxSpeed, angle, type };
    }
  }

  let front: { index: Uint8Array; flags: Uint8Array } | undefined;
  if (frontDataIndex >= 0 && !tooBig(frontDataIndex, count * TILE_SIZE)) {
    const raw = df.getData(frontDataIndex);
    if (raw.length >= count * TILE_SIZE) {
      const index = new Uint8Array(count);
      const flags = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        index[i] = raw[i * TILE_SIZE];
        flags[i] = raw[i * TILE_SIZE + 1];
      }
      front = { index, flags };
    }
  }

  let switchLayer: SwitchLayer | undefined;
  if (switchDataIndex >= 0 && !tooBig(switchDataIndex, count * SWITCH_TILE_SIZE)) {
    const raw = df.getData(switchDataIndex);
    if (raw.length >= count * SWITCH_TILE_SIZE) {
      const number = new Uint8Array(count);
      const type = new Uint8Array(count);
      const flags = new Uint8Array(count);
      const delay = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        number[i] = raw[i * SWITCH_TILE_SIZE];
        type[i] = raw[i * SWITCH_TILE_SIZE + 1];
        flags[i] = raw[i * SWITCH_TILE_SIZE + 2];
        delay[i] = raw[i * SWITCH_TILE_SIZE + 3];
      }
      switchLayer = { number, type, flags, delay };
    }
  }

  let tune: { number: Uint8Array; type: Uint8Array } | undefined;
  if (tuneDataIndex >= 0 && !tooBig(tuneDataIndex, count * TUNE_TILE_SIZE)) {
    const raw = df.getData(tuneDataIndex);
    if (raw.length >= count * TUNE_TILE_SIZE) {
      const number = new Uint8Array(count);
      const type = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        number[i] = raw[i * TUNE_TILE_SIZE];
        type[i] = raw[i * TUNE_TILE_SIZE + 1];
      }
      tune = { number, type };
    }
  }

  const settings = readMapSettings(df);
  const zoneTuning = buildZoneTuning(settings.tuneCommands);
  const collision = new Collision(width, height, tiles, tele, speedup, { tileFlags, front, noWeakHook: settings.noWeakHook, svTeam: settings.svTeam, config: settings.config, tune, zoneTuning, fng: opts?.fng === true, switchLayer, switchOpen: settings.switchOpen });
  return { collision, width, height, name, tele, speedup, switch: switchLayer, settings, layers };
}

export function tileCounts(map: LoadedMap): Map<number, number> {
  const counts = new Map<number, number>();
  for (const t of map.collision.tiles) {
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return counts;
}
