export const SERVER_TICK_SPEED = 50;
export const PHYSICAL_SIZE = 28;
export const TICK_MS = 20;

function tune(v: number): number {
  return Math.trunc(v * 100) / 100;
}

export const TUNING = {
  groundControlSpeed: tune(10.0),
  groundControlAccel: tune(100.0 / SERVER_TICK_SPEED),
  groundFriction: tune(0.5),
  groundJumpImpulse: tune(13.2),
  airJumpImpulse: tune(12.0),
  airControlSpeed: tune(250.0 / SERVER_TICK_SPEED),
  airControlAccel: tune(1.5),
  airFriction: tune(0.95),
  hookLength: tune(380.0),
  hookFireSpeed: tune(80.0),
  hookDragAccel: tune(3.0),
  hookDragSpeed: tune(15.0),
  gravity: tune(0.5),

  velrampStart: tune(550),
  velrampRange: tune(2000),
  velrampCurvature: tune(1.4),

  gunCurvature: tune(0),
  gunSpeed: tune(1400.0),
  gunLifetime: tune(2.0),

  shotgunCurvature: tune(0),
  shotgunSpeed: tune(500.0),
  shotgunSpeeddiff: tune(0),
  shotgunLifetime: tune(0.2),

  grenadeCurvature: tune(7.0),
  grenadeSpeed: tune(1000.0),
  grenadeLifetime: tune(2.0),

  laserReach: tune(800.0),
  laserBounceDelay: tune(150),
  laserBounceNum: tune(1000),
  laserBounceCost: tune(0),
  laserDamage: tune(5),

  playerCollision: tune(1),
  playerHooking: tune(1),

  jetpackStrength: tune(400.0),
  shotgunStrength: tune(10.0),
  explosionStrength: tune(6.0),
  hammerStrength: tune(1.0),
  hookDuration: tune(1.25),

  hammerFireDelay: tune(125),
  gunFireDelay: tune(125),
  shotgunFireDelay: tune(500),
  grenadeFireDelay: tune(500),
  laserFireDelay: tune(800),
  ninjaFireDelay: tune(800),
  hammerHitFireDelay: tune(320),

  groundElasticityX: tune(0),
  groundElasticityY: tune(0),
} as const;

export type TuningParams = { -readonly [K in keyof typeof TUNING]: number };

export const TUNE_ZONE_COUNT = 256;

export type TuneCommand = { zone: number; name: string; value: number };

const CONSOLE_NAMES = new Map<string, string>(Object.keys(TUNING).map((k) => [k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), k]));

export function setTuneParam(target: TuningParams, name: string, value: number): boolean {
  const hit = CONSOLE_NAMES.get(name.toLowerCase());
  if (hit === undefined) return false;
  const fixed = Math.fround(Math.fround(value) * 100);
  const stored = fixed >= -2147483648 && fixed < 2147483648 ? Math.trunc(fixed) : -2147483648;
  (target as Record<string, number>)[hit] = stored / 100;
  return true;
}

export const TUNING_WIRE_ORDER: readonly string[] = [
  "ground_control_speed",
  "ground_control_accel",
  "ground_friction",
  "ground_jump_impulse",
  "air_jump_impulse",
  "air_control_speed",
  "air_control_accel",
  "air_friction",
  "hook_length",
  "hook_fire_speed",
  "hook_drag_accel",
  "hook_drag_speed",
  "gravity",
  "velramp_start",
  "velramp_range",
  "velramp_curvature",
  "gun_curvature",
  "gun_speed",
  "gun_lifetime",
  "shotgun_curvature",
  "shotgun_speed",
  "shotgun_speeddiff",
  "shotgun_lifetime",
  "grenade_curvature",
  "grenade_speed",
  "grenade_lifetime",
  "laser_reach",
  "laser_bounce_delay",
  "laser_bounce_num",
  "laser_bounce_cost",
  "laser_damage",
  "player_collision",
  "player_hooking",
  "jetpack_strength",
  "shotgun_strength",
  "explosion_strength",
  "hammer_strength",
  "hook_duration",
  "hammer_fire_delay",
  "gun_fire_delay",
  "shotgun_fire_delay",
  "grenade_fire_delay",
  "laser_fire_delay",
  "ninja_fire_delay",
  "hammer_hit_fire_delay",
  "ground_elasticity_x",
  "ground_elasticity_y",
];

export function tuningFromWire(ints: readonly number[]): { values: Record<string, number>; params: TuningParams } {
  const values: Record<string, number> = {};
  const params: TuningParams = { ...TUNING };
  const n = Math.min(ints.length, TUNING_WIRE_ORDER.length);
  for (let i = 0; i < n; i++) {
    const wire = ints[i];
    if (typeof wire !== "number" || !Number.isFinite(wire)) continue;
    const name = TUNING_WIRE_ORDER[i];
    const value = wire / 100;
    values[name] = value;
    const field = CONSOLE_NAMES.get(name);
    if (field !== undefined) (params as Record<string, number>)[field] = value;
  }
  return { values, params };
}

export function tuningDefault(name: string): number | undefined {
  return tuningValue(TUNING, name);
}

export function tuningValue(params: TuningParams, name: string): number | undefined {
  const field = CONSOLE_NAMES.get(name);
  return field === undefined ? undefined : (params as unknown as Record<string, number>)[field];
}

export function buildZoneTuning(commands: readonly TuneCommand[], base: TuningParams = TUNING): Map<number, TuningParams> {
  const zones = new Map<number, TuningParams>();
  for (const c of commands) {
    if (!Number.isInteger(c.zone) || c.zone < 0 || c.zone >= TUNE_ZONE_COUNT) continue;
    const t = zones.get(c.zone) ?? { ...base };
    if (!setTuneParam(t, c.name, c.value)) continue;
    zones.set(c.zone, t);
  }
  return zones;
}

export const TILE_AIR = 0;
export const TILE_SOLID = 1;
export const TILE_DEATH = 2;
export const TILE_NOHOOK = 3;
export const TILE_NOLASER = 4;
export const TILE_FREEZE = 9;
export const TILE_UNFREEZE = 11;

export const TILE_DFREEZE = 12;
export const TILE_DUNFREEZE = 13;

export const TILE_EHOOK_ENABLE = 17;
export const TILE_EHOOK_DISABLE = 18;
export const TILE_HIT_ENABLE = 19;
export const TILE_HIT_DISABLE = 20;

export const TILE_TUNE = 68;

export const TILE_SPEED_BOOST_OLD = 28;
export const TILE_SPEED_BOOST = 29;

export const TILE_TELEINEVIL = 10;
export const TILE_TELEIN = 26;
export const TILE_TELEOUT = 27;

export const TILE_TELECHECK = 29;
export const TILE_TELECHECKOUT = 30;
export const TILE_TELECHECKIN = 31;
export const TILE_TELECHECKINEVIL = 63;

export const TILE_TELE_LASER_DISABLE = 129;

export const TILE_TELE_GUN_ENABLE = 96;
export const TILE_TELE_GUN_DISABLE = 97;
export const TILE_TELE_GRENADE_ENABLE = 112;
export const TILE_TELE_GRENADE_DISABLE = 113;
export const TILE_TELE_LASER_ENABLE = 128;
export const TILE_TELEINWEAPON = 14;
export const TILE_LFREEZE = 144;
export const TILE_LUNFREEZE = 145;

export const TILE_WALLJUMP = 16;
export const TILE_REFILL_JUMPS = 32;
export const TILE_UNLIMITED_JUMPS_DISABLE = 89;
export const TILE_JETPACK_DISABLE = 90;
export const TILE_UNLIMITED_JUMPS_ENABLE = 105;
export const TILE_JETPACK_ENABLE = 106;

export const ENTITY_OFFSET = 255 - 16 * 4;
export const TILE_ENTITY_ARMOR_1 = ENTITY_OFFSET + 6;
export const TILE_ENTITY_HEALTH_1 = ENTITY_OFFSET + 7;
export const TILE_ENTITY_WEAPON_SHOTGUN = ENTITY_OFFSET + 8;
export const TILE_ENTITY_WEAPON_GRENADE = ENTITY_OFFSET + 9;
export const TILE_ENTITY_POWERUP_NINJA = ENTITY_OFFSET + 10;
export const TILE_ENTITY_WEAPON_LASER = ENTITY_OFFSET + 11;
export const TILE_ENTITY_ARMOR_SHOTGUN = ENTITY_OFFSET + 35;
export const TILE_ENTITY_ARMOR_GRENADE = ENTITY_OFFSET + 36;
export const TILE_ENTITY_ARMOR_NINJA = ENTITY_OFFSET + 37;
export const TILE_ENTITY_ARMOR_LASER = ENTITY_OFFSET + 38;

export const TILE_JUMP = 7;
export const TILE_SOLO_ENABLE = 21;
export const TILE_SOLO_DISABLE = 22;
export const TILE_SWITCHTIMEDOPEN = 22;
export const TILE_SWITCHTIMEDCLOSE = 23;
export const TILE_SWITCHOPEN = 24;
export const TILE_SWITCHCLOSE = 25;

export const TILE_SUBTRACT_TIME = 95;
export const TILE_ALLOW_TELE_GUN = 98;
export const TILE_ALLOW_BLUE_TELE_GUN = 99;
export const TILE_NPC_DISABLE = 88;
export const TILE_NPH_DISABLE = 91;
export const TILE_NPC_ENABLE = 104;

export const TILE_NPH_ENABLE = 107;

export const ENTITY_LASER_SHORT = 19;
export const ENTITY_LASER_LONG = 21;
export const ENTITY_DOOR = 49;

export const TILE_THROUGH_CUT = 5;
export const TILE_THROUGH = 6;
export const TILE_THROUGH_ALL = 66;
export const TILE_THROUGH_DIR = 67;

export const TILE_STOP = 60;
export const TILE_STOPS = 61;
export const TILE_STOPA = 62;

export const TILEFLAG_XFLIP = 1 << 0;
export const TILEFLAG_YFLIP = 1 << 1;
export const TILEFLAG_ROTATE = 1 << 3;
export const ROTATION_0 = 0;
export const ROTATION_90 = TILEFLAG_ROTATE;
export const ROTATION_180 = TILEFLAG_XFLIP | TILEFLAG_YFLIP;
export const ROTATION_270 = TILEFLAG_XFLIP | TILEFLAG_YFLIP | TILEFLAG_ROTATE;

export const CANTMOVE_LEFT = 1 << 0;
export const CANTMOVE_RIGHT = 1 << 1;
export const CANTMOVE_UP = 1 << 2;
export const CANTMOVE_DOWN = 1 << 3;

export const CFLAG_SOLID = 1 << 0;
export const CFLAG_DEATH = 1 << 1;
export const CFLAG_NOHOOK = 1 << 2;

export const CFLAG_TELEINHOOK = 1 << 4;

export const TILE_TELEINHOOK = 15;
