import type { Vec2 } from "./vmath.ts";
import { vadd, vdistance, vmul, vnormalize, vsub, closestPointOnLineOrNull, closestPointOnLineOrNull32, vlength32, normalize32 } from "./vmath.ts";
import type { Collision, Pickup } from "./collision.ts";
import { clampVel, pickupsOf } from "./collision.ts";
import type { MapRules } from "./collision.ts";
import { CANTMOVE_DOWN, PHYSICAL_SIZE, SERVER_TICK_SPEED, TUNING, TILE_DEATH, TILE_DFREEZE, TILE_DUNFREEZE, TILE_EHOOK_DISABLE, TILE_EHOOK_ENABLE, TILE_FREEZE, TILE_HIT_DISABLE, TILE_HIT_ENABLE, TILE_JETPACK_DISABLE, TILE_JETPACK_ENABLE, TILE_LFREEZE, TILE_LUNFREEZE, TILE_REFILL_JUMPS, TILE_SPEED_BOOST, TILE_SPEED_BOOST_OLD, TILE_TELECHECK, TILE_TELECHECKIN, TILE_TELECHECKINEVIL, TILE_TELEIN, TILE_TELEINEVIL, TILE_UNFREEZE, TILE_UNLIMITED_JUMPS_DISABLE, TILE_UNLIMITED_JUMPS_ENABLE, TILE_WALLJUMP, TILE_ENTITY_ARMOR_1, TILE_ENTITY_ARMOR_GRENADE, TILE_ENTITY_ARMOR_LASER, TILE_ENTITY_ARMOR_NINJA, TILE_ENTITY_ARMOR_SHOTGUN, TILE_ENTITY_HEALTH_1, TILE_ENTITY_POWERUP_NINJA, TILE_ENTITY_WEAPON_GRENADE, TILE_ENTITY_WEAPON_LASER, TILE_ENTITY_WEAPON_SHOTGUN, TILE_JUMP, TILE_NPC_DISABLE, TILE_NPC_ENABLE, TILE_NPH_DISABLE, TILE_NPH_ENABLE, TILE_SOLO_DISABLE, TILE_SOLO_ENABLE, TILE_SWITCHCLOSE, TILE_SWITCHOPEN, TILE_SWITCHTIMEDCLOSE, TILE_SWITCHTIMEDOPEN, TILE_TELE_GRENADE_DISABLE, TILE_TELE_GRENADE_ENABLE, TILE_TELE_GUN_DISABLE, TILE_TELE_GUN_ENABLE, TILE_TELE_LASER_DISABLE, TILE_TELE_LASER_ENABLE } from "./tuning.ts";
import type { TuningParams } from "./tuning.ts";
import { COREEVENT_HOOK_RETRACT, CharacterCore, HOOK_RETRACTED } from "./characterCore.ts";
import type { CoreWorld } from "./characterCore.ts";
import type { PlayerInput, ProjectileState, TeeState, WorldEvent, WorldView } from "./types.ts";
import { NUM_WEAPONS, WEAPON_GRENADE, WEAPON_GUN, WEAPON_HAMMER, WEAPON_LASER, WEAPON_NINJA, WEAPON_SHOTGUN, blankTeeState, emptyInput, flagsHaveWeapon } from "./types.ts";
import { CHARACTERFLAG_TELEGUN_GRENADE, CHARACTERFLAG_TELEGUN_GUN, CHARACTERFLAG_TELEGUN_LASER, CHARACTERFLAG_COLLISION_DISABLED, CHARACTERFLAG_ENDLESS_HOOK, CHARACTERFLAG_ENDLESS_JUMP, CHARACTERFLAG_JETPACK, CHARACTERFLAG_GRENADE_HIT_DISABLED, CHARACTERFLAG_HAMMER_HIT_DISABLED, CHARACTERFLAG_HOOK_HIT_DISABLED, CHARACTERFLAG_LASER_HIT_DISABLED, CHARACTERFLAG_MOVEMENTS_DISABLED, CHARACTERFLAG_SHOTGUN_HIT_DISABLED, CHARACTERFLAG_SOLO, CHARACTERFLAG_WEAPON_NINJA } from "./types.ts";
import type { EntityWorld, LaserState2, ProjectileState2 } from "./projectile.ts";
import { fl, float32 } from "./float.ts";
import { Laser, Projectile, isGameLayerClipped } from "./projectile.ts";
import { FNG2_RULES, NO_TEAM, SPIKE_PRIORITY, isWrongSpike } from "./fng.ts";
import { BULLET_REACH, DRAGGER_STILL, LAYER_SWITCH, LIGHT_EVAL_TICKS, LIGHT_REACH, Light, MAX_FLAT_DRAGGERS, MAX_FLAT_GUNS, MAX_PLASMA_SLOTS, PLASMA_ACCEL, PLASMA_LIFE, PLASMA_MAX_RATE, clockworkFullFor, clockworkOf, draggerBlocked, telegunInPlay } from "./clockwork.ts";
import type { Clockwork, CrazyBullet, Dragger, Gun, Slider } from "./clockwork.ts";
import type { FngRules } from "./fng.ts";

const TILE_START = 33;
const START_PROBES: readonly (readonly [number, number])[] = [
  [1, -1],
  [1, 1],
  [-1, -1],
  [-1, 1],
];
const PICKUP_PHYSICS_RADIUS = 14;
const PICKUP_COLLISION_EXTRA_SIZE = 6;
export const PICKUP_REACH = PICKUP_PHYSICS_RADIUS + PICKUP_COLLISION_EXTRA_SIZE + PHYSICAL_SIZE;

export const NINJA_DURATION_TICKS = Math.trunc((15000 * SERVER_TICK_SPEED) / 1000);
export const NINJA_MOVE_TICKS = Math.trunc((200 * SERVER_TICK_SPEED) / 1000);
const NINJA_VELOCITY = 50;
const NINJA_HIT_RADIUS = PHYSICAL_SIZE * 2;
const NINJA_HIT_FORCE_Y = -10;
export const NINJA_OLD_VEL_MAX = 6000;

export const NINJA_SHIELD_TICK = -500;

const NINJA_BOX: Vec2 = { x: PHYSICAL_SIZE, y: PHYSICAL_SIZE };
const NINJA_ELASTICITY: Vec2 = { x: 0, y: 0 };

const INPUT_STATE_MASK = 0x3f;

function countPresses(prev: number, cur: number): number {
  prev &= INPUT_STATE_MASK;
  cur &= INPUT_STATE_MASK;
  let i = prev;
  let presses = 0;
  while (i !== cur) {
    i = (i + 1) & INPUT_STATE_MASK;
    if (i & 1) presses++;
  }
  return presses;
}

function weaponFireDelayMs(weapon: number, tuning: TuningParams): number {
  switch (weapon) {
    case WEAPON_HAMMER:
      return tuning.hammerFireDelay;
    case WEAPON_GUN:
      return tuning.gunFireDelay;
    case WEAPON_SHOTGUN:
      return tuning.shotgunFireDelay;
    case WEAPON_GRENADE:
      return tuning.grenadeFireDelay;
    case WEAPON_LASER:
      return tuning.laserFireDelay;

    case WEAPON_NINJA:
      return tuning.ninjaFireDelay;
    default:
      return 0;
  }
}

function fireDelayTicks(weapon: number, tuning: TuningParams): number {
  return Math.trunc((weaponFireDelayMs(weapon, tuning) * SERVER_TICK_SPEED) / 1000);
}

type WeaponSlot = { got: boolean; ammo: number };

function hasAmmo(slot: WeaponSlot): boolean {
  return slot.ammo !== 0;
}

function defaultWeapons(infiniteAmmo: boolean, allWeapons: boolean): WeaponSlot[] {
  const slots: WeaponSlot[] = [];
  for (let i = 0; i < NUM_WEAPONS; i++) slots.push({ got: false, ammo: 0 });
  const ammo = infiniteAmmo ? -1 : 10;
  slots[WEAPON_HAMMER] = { got: true, ammo: -1 };
  slots[WEAPON_GUN] = { got: true, ammo };
  if (allWeapons) {
    slots[WEAPON_SHOTGUN] = { got: true, ammo };
    slots[WEAPON_GRENADE] = { got: true, ammo };
    slots[WEAPON_LASER] = { got: true, ammo };
  }
  return slots;
}

function fngWeapons(): WeaponSlot[] {
  const slots: WeaponSlot[] = [];
  for (let i = 0; i < NUM_WEAPONS; i++) slots.push({ got: false, ammo: 0 });
  slots[WEAPON_HAMMER] = { got: true, ammo: -1 };
  slots[WEAPON_LASER] = { got: true, ammo: -1 };
  return slots;
}

export const TEAM_SUPER = 128;

type TeamSwitchers = { status: Uint8Array; endTick: Float64Array; type: Uint8Array };

function freezeTee(currentTick: number, rec: TeeRecord, seconds: number): boolean {
  if (seconds <= 0) return false;
  if (rec.freezeTicksLeft > seconds * SERVER_TICK_SPEED) return false;
  if (rec.freezeTicksLeft === 0 || rec.core.freezeStart < currentTick - SERVER_TICK_SPEED) {
    rec.freezeTicksLeft = seconds * SERVER_TICK_SPEED;
    rec.core.freezeStart = currentTick;
    return true;
  }
  return false;
}

const F32 = Math.fround;
const HAMMER_REACH32 = F32(F32(PHYSICAL_SIZE * 0.5) + PHYSICAL_SIZE);

export function hammerStart32(pos: Vec2, targetX: number, targetY: number): Vec2 {
  const l = vlength32(targetX, targetY);
  let dx = 0;
  let dy = 0;
  if (l !== 0) {
    const inv = F32(1.0 / l);
    dx = F32(F32(targetX) * inv);
    dy = F32(F32(targetY) * inv);
  }
  return { x: F32(F32(pos.x) + F32(F32(dx * PHYSICAL_SIZE) * 0.75)), y: F32(F32(pos.y) + F32(F32(dy * PHYSICAL_SIZE) * 0.75)) };
}

export function hammerHit32(start: Vec2, from: Vec2, target: Vec2, vel: Vec2, moveRestrictions: number, strength: number): Vec2 | null {
  if (!(vlength32(F32(F32(target.x) - start.x), F32(F32(target.y) - start.y)) < HAMMER_REACH32)) return null;
  const ex = F32(F32(target.x) - F32(from.x));
  const ey = F32(F32(target.y) - F32(from.y));
  const el = vlength32(ex, ey);
  let dirX = 0;
  let dirY = -1;
  if (el > 0) {
    const inv = F32(1.0 / el);
    dirX = F32(ex * inv);
    dirY = F32(ey * inv);
  }
  const bx = F32(dirX + 0);
  const by = F32(dirY + F32(-1.1));
  const binv = F32(1.0 / vlength32(bx, by));
  const vx = F32(vel.x);
  const vy = F32(vel.y);
  const temp = clampVel(moveRestrictions, { x: F32(vx + F32(F32(bx * binv) * 10.0)), y: F32(vy + F32(F32(by * binv) * 10.0)) });
  const s = F32(strength);
  const forceX = F32(F32(0 + F32(temp.x - vx)) * s);
  const forceY = F32(F32(-1 + F32(temp.y - vy)) * s);
  return clampVel(moveRestrictions, { x: F32(vx + forceX), y: F32(vy + forceY) });
}

function unfreezeTee(rec: TeeRecord): boolean {
  if (rec.freezeTicksLeft > 0) {
    rec.freezeTicksLeft = 0;
    rec.core.freezeStart = 0;

    rec.frozenLastTick = true;
    return true;
  }
  return false;
}

function applyJumpRules(core: CharacterCore): void {
  if (core.jumps === -1) core.jumped |= 2;
  else if (core.jumps === 0) core.jumped |= 2;
  else if (core.jumps === 1 && core.jumped > 0) core.jumped |= 2;
  else if (core.jumpedTotal < core.jumps - 1 && core.jumped > 1) core.jumped = 1;
}

function computeJumpsLeft(core: CharacterCore, collision: Collision): number {
  if (core.jumps <= 0) return 0;
  const grounded = collision.isSolidEither(core.pos.x + PHYSICAL_SIZE / 2, core.pos.x - PHYSICAL_SIZE / 2, core.pos.y + PHYSICAL_SIZE / 2 + 5);
  if (grounded) return core.jumps;

  if (core.endlessJump) return Math.max(1, core.jumps - 1);
  if (core.jumped & 2) return 0;
  return Math.max(0, core.jumps - 1 - core.jumpedTotal);
}

const TELEGUN_TILES: readonly (readonly [number, number, number])[] = [
  [1, TILE_TELE_GUN_ENABLE, TILE_TELE_GUN_DISABLE],
  [2, TILE_TELE_GRENADE_ENABLE, TILE_TELE_GRENADE_DISABLE],
  [4, TILE_TELE_LASER_ENABLE, TILE_TELE_LASER_DISABLE],
];

const NO_BEAMS = new Float64Array(0);
const NO_TARGETS = new Uint8Array(0);

class TeeRecord {
  readonly core: CharacterCore;
  alive = true;

  tuneZone = 0;
  spawnPos: Vec2;
  weapons: WeaponSlot[];
  queuedWeapon = -1;
  reloadTimer = 0;

  attackTick = -1000;
  freezeTicksLeft = 0;

  frozenLastTick = false;

  numInputs = 2;

  deepFrozen = false;

  teleCheckpoint = 0;

  lastRefillJumps = false;

  moveRestrictions = 0;

  team = 0;
  input: PlayerInput = emptyInput();
  prevInputForEdge: PlayerInput = emptyInput();

  frozenInput: PlayerInput = emptyInput();

  pendingCoreInput: PlayerInput | null = null;

  prevPos: Vec2;
  respawnAtTick: number | null = null;

  fngTeam = NO_TEAM;

  fngLaserReload = 0;

  fngInvincible = 0;

  fngToucher = -1;

  fngSpawnTick = -1000;

  lastWeapon = WEAPON_HAMMER;

  ninjaActivationTick = 0;
  ninjaDirX = 0;
  ninjaDirY = 0;
  ninjaMoveTime = 0;
  ninjaOldVel = 0;

  readonly ninjaHit = new Uint32Array(4);

  readonly entPos: Vec2 = { x: 0, y: 0 };

  dragBeam: Float64Array = NO_BEAMS;
  dragTarget: Uint8Array = NO_TARGETS;
  dragBeams = 0;

  telegun = 0;
  teleGunTeleport = false;
  teleGunX = 0;
  teleGunY = 0;
  teleGunBlue = false;

  constructor(core: CharacterCore, spawnPos: Vec2, infiniteAmmo: boolean, allWeapons: boolean) {
    this.core = core;
    this.spawnPos = { ...spawnPos };
    this.prevPos = { ...spawnPos };
    this.entPos.x = spawnPos.x;
    this.entPos.y = spawnPos.y;
    this.weapons = defaultWeapons(infiniteAmmo, allWeapons);
  }

  resetNinja(): void {
    this.lastWeapon = WEAPON_HAMMER;
    this.ninjaActivationTick = 0;
    this.ninjaDirX = 0;
    this.ninjaDirY = 0;
    this.ninjaMoveTime = 0;
    this.ninjaOldVel = 0;
    this.ninjaHit.fill(0);
  }
}

export type CoreState = {
  posX: number; posY: number; velX: number; velY: number;
  hookPosX: number; hookPosY: number; hookDirX: number; hookDirY: number;
  hookTeleBaseX: number; hookTeleBaseY: number;
  hookTick: number; hookState: number; hookedPlayer: number; attachedPlayers: number[];
  activeWeapon: number; newHook: boolean; jumped: number; jumpedTotal: number; jumps: number;
  direction: number; angle: number; triggeredEvents: number; colliding: number; leftWall: boolean;
  freezeStart: number; freezeEnd: number; isInFreeze: boolean; moveRestrictions: number;
  endlessHook: boolean; hammerHitDisabled: boolean; liveFrozen: boolean;
  shotgunHitDisabled?: boolean; grenadeHitDisabled?: boolean; laserHitDisabled?: boolean;
  jetpack?: boolean; endlessJump?: boolean;
  solo?: boolean; collisionDisabled?: boolean; hookHitDisabled?: boolean;
};

export type TeeStateSnapshot = {
  core: CoreState;
  alive: boolean;
  freezeTicksLeft: number;
  frozenLastTick: boolean;

  numInputs?: number;
  deepFrozen: boolean;
  lastRefillJumps?: boolean;
  teleCheckpoint: number;
  moveRestrictions: number;
  reloadTimer: number;
  attackTick: number;
  queuedWeapon: number;
  input: PlayerInput;
  prevInputForEdge: PlayerInput;
  prevPos: Vec2;
  spawnPos: Vec2;
  respawnAtTick: number | null;
  weapons: { got: boolean; ammo: number }[];
  tuneZone?: number;

  fng?: { team: number; laserReload: number; invincible: number; toucher: number; spawnTick: number };

  ddTeam?: number;

  ninja?: { lastWeapon: number; activationTick: number; dirX: number; dirY: number; moveTime: number; oldVel: number; hit: number[] };

  drag?: { beam: number[]; target: number[] };

  telegun?: number;
};

export type SwitchersState = Map<number, { status: number[]; endTick: number[]; type: number[] }>;

export type PlasmaState = { gun: number; cid: number; made: number; x: number; y: number; vx: number; vy: number; life: number; dirX: number; dirY: number };

export type SimState = {
  tick: number;
  nextEntityId: number;
  tees: Map<number, TeeStateSnapshot>;
  projectiles: ProjectileState2[];
  lasers: LaserState2[];

  plasma?: { shots: PlasmaState[]; team: [number, number[]][]; solo: [number, number[]][] };

  order?: number[];
  switchers?: SwitchersState;
};

export const FLAT_TICK = 0;
export const FLAT_POS_X = 1;
export const FLAT_POS_Y = 2;
export const FLAT_VEL_X = 3;
export const FLAT_VEL_Y = 4;
export const FLAT_HOOK_X = 5;
export const FLAT_HOOK_Y = 6;
export const FLAT_HOOK_DIR_X = 7;
export const FLAT_HOOK_DIR_Y = 8;
export const FLAT_HOOK_TICK = 9;
export const FLAT_HOOK_STATE = 10;
export const FLAT_JUMPED = 11;
export const FLAT_JUMPED_TOTAL = 12;
export const FLAT_DIRECTION = 13;
export const FLAT_ANGLE = 14;
export const FLAT_COLLIDING = 15;
export const FLAT_LEFT_WALL = 16;
export const FLAT_FREEZE_START = 17;
export const FLAT_IN_FREEZE = 18;
export const FLAT_CORE_MOVE_RESTRICTIONS = 19;
export const FLAT_ALIVE = 20;
export const FLAT_FREEZE_LEFT = 21;
export const FLAT_TELE_CHECKPOINT = 22;
export const FLAT_MOVE_RESTRICTIONS = 23;
export const FLAT_PREV_X = 24;
export const FLAT_PREV_Y = 25;
export const FLAT_HOOK_TELE_BASE_X = 26;
export const FLAT_HOOK_TELE_BASE_Y = 27;
export const FLAT_HOOKED_PLAYER = 28;
export const FLAT_NEW_HOOK = 29;
export const FLAT_JUMPS = 30;
export const FLAT_FREEZE_END = 31;
export const FLAT_DEEP_FROZEN = 32;
export const FLAT_FROZEN_LAST_TICK = 33;
export const FLAT_RELOAD = 34;
export const FLAT_WEAPON = 35;
export const FLAT_SPAWN_X = 36;
export const FLAT_SPAWN_Y = 37;

export const FLAT_RESPAWN_AT = 38;
export const FLAT_ENDLESS_HOOK = 39;
export const FLAT_HAMMER_HIT_DISABLED = 40;
export const FLAT_LIVE_FROZEN = 41;

export const FLAT_WEAPON_GOT = 42;
export const FLAT_AMMO_0 = 43;

export const FLAT_AMMO_1 = 44;
export const FLAT_AMMO_2 = 45;
export const FLAT_AMMO_3 = 46;
export const FLAT_AMMO_4 = 47;
export const FLAT_AMMO_5 = 48;
export const FLAT_QUEUED_WEAPON = FLAT_AMMO_0 + NUM_WEAPONS;
export const FLAT_ENDLESS_JUMP = FLAT_QUEUED_WEAPON + 1;
export const FLAT_JETPACK = FLAT_ENDLESS_JUMP + 1;
export const FLAT_LAST_REFILL_JUMPS = FLAT_JETPACK + 1;
export const FLAT_STRIDE = FLAT_LAST_REFILL_JUMPS + 1;

export const NINJA_FLAT_ACTIVATION_TICK = 0;
export const NINJA_FLAT_DIR_X = 1;
export const NINJA_FLAT_DIR_Y = 2;
export const NINJA_FLAT_MOVE_TIME = 3;
export const NINJA_FLAT_OLD_VEL = 4;
export const NINJA_FLAT_LAST_WEAPON = 5;
export const NINJA_FLAT_HIT_0 = 6;
export const NINJA_FLAT_FIELDS = NINJA_FLAT_HIT_0 + 4;
export const PLASMA_SLOT_CODE = 0;
export const PLASMA_SLOT_DIR_X = 1;
export const PLASMA_SLOT_DIR_Y = 2;
export const PLASMA_SLOT_FIELDS = 3;

export const PLASMA_CLOCK_RADIX = PLASMA_MAX_RATE + 1;
export const PLASMA_CODE_RADIX = PLASMA_LIFE + 1;
const PLASMA_NEVER = -1e15;

export const MAX_FLAT_STRIDE = FLAT_STRIDE + 3 + 2 * 255 + NINJA_FLAT_FIELDS + MAX_FLAT_DRAGGERS + MAX_FLAT_GUNS + PLASMA_SLOT_FIELDS * MAX_PLASMA_SLOTS + 1;

export type ShotsState = { projectiles: ProjectileState2[]; lasers: LaserState2[] };

export function mapHasNinja(col: Collision): boolean {
  for (const p of pickupsOf(col).list) if (p.tile === TILE_ENTITY_POWERUP_NINJA) return true;
  return false;
}

export function ninjaFlatOffsetOf(col: Collision): number {
  if (!mapHasNinja(col)) return -1;
  return FLAT_STRIDE + 3 + (col.hasSwitch ? 2 * col.switchButtonNumbers.length : 0);
}

export function flatStrideOf(col: Collision): number {
  const draggers = draggerCountOf(col);
  const plasma = plasmaBlockOf(col);
  const telegun = telegunInPlay(col) ? 1 : 0;
  const ninja = ninjaFlatOffsetOf(col);
  if (ninja >= 0) return ninja + NINJA_FLAT_FIELDS + draggers + plasma + telegun;
  return FLAT_STRIDE + (col.hasSwitch || draggers > 0 || plasma > 0 || telegun > 0 ? 3 + (col.hasSwitch ? 2 * col.switchButtonNumbers.length : 0) : 0) + draggers + plasma + telegun;
}

export function gunCountOf(col: Collision): number {
  return clockworkOf(col)?.guns.length ?? 0;
}
export function plasmaSlotsOf(col: Collision): number {
  return clockworkOf(col)?.plasmaSlots ?? 0;
}
function plasmaBlockOf(col: Collision): number {
  const g = gunCountOf(col);
  return g === 0 ? 0 : g + PLASMA_SLOT_FIELDS * plasmaSlotsOf(col);
}

export function plasmaFlatOffsetOf(col: Collision): number {
  const n = plasmaBlockOf(col);
  return n === 0 ? -1 : flatStrideOf(col) - n - (telegunInPlay(col) ? 1 : 0);
}

export function clockFlatSpansOf(col: Collision): [number, number][] {
  const out: [number, number][] = [];
  const dg = draggerFlatOffsetOf(col);
  if (dg >= 0) out.push([dg, dg + draggerCountOf(col)]);
  const pg = plasmaFlatOffsetOf(col);
  if (pg >= 0) out.push([pg, pg + plasmaBlockOf(col)]);
  return out;
}

export function clockUsedOf(col: Collision, states: Float64Array, S: number): { draggers: Set<number>; guns: Set<number> } {
  const draggers = new Set<number>();
  const guns = new Set<number>();
  const dg = draggerFlatOffsetOf(col);
  const nd = draggerCountOf(col);
  const pg = plasmaFlatOffsetOf(col);
  const G = gunCountOf(col);
  const K = plasmaSlotsOf(col);
  for (let o = 0; o + S <= states.length; o += S) {
    if (dg >= 0) for (let j = 0; j < nd; j++) if (states[o + dg + j] >= 2) draggers.add(j);
    if (pg < 0) continue;
    for (let g = 0; g < G; g++) if (states[o + pg + g] !== 0) guns.add(g);
    for (let k = 0; k < K; k++) {
      const code = states[o + pg + G + PLASMA_SLOT_FIELDS * k + PLASMA_SLOT_CODE];
      if (code >= 1) guns.add(Math.floor((code - 1) / (PLASMA_LIFE + 1)));
    }
  }
  return { draggers, guns };
}

export function draggerCountOf(col: Collision): number {
  return clockworkOf(col)?.draggers.length ?? 0;
}

export function draggerFlatOffsetOf(col: Collision): number {
  const n = draggerCountOf(col);
  return n === 0 ? -1 : flatStrideOf(col) - n - plasmaBlockOf(col) - (telegunInPlay(col) ? 1 : 0);
}

export function telegunFlatOffsetOf(col: Collision): number {
  return telegunInPlay(col) ? flatStrideOf(col) - 1 : -1;
}
export const DD_FLAT_SOLO = FLAT_STRIDE;
export const DD_FLAT_COLLISION_DISABLED = FLAT_STRIDE + 1;
export const DD_FLAT_HOOK_HIT_DISABLED = FLAT_STRIDE + 2;

export const HIDDEN_SOLO = 1;
export const HIDDEN_COLLISION_DISABLED = 2;
export const HIDDEN_HOOK_HIT_DISABLED = 4;
export const DD_FLAT_SWITCHES = FLAT_STRIDE + 3;

function copyInput(from: PlayerInput, to: PlayerInput): void {
  to.direction = from.direction;
  to.targetX = from.targetX;
  to.targetY = from.targetY;
  to.jump = from.jump;
  to.fire = from.fire;
  to.hook = from.hook;
  to.playerFlags = from.playerFlags;
  to.wantedWeapon = from.wantedWeapon;
  to.nextWeapon = from.nextWeapon;
  to.prevWeapon = from.prevWeapon;
}

export class SimWorld implements WorldView, CoreWorld, EntityWorld {
  readonly collision: Collision;
  tick = 0;

  readonly svHit: boolean;

  readonly rules: Readonly<MapRules>;

  readonly freezeSeconds: number;
  private readonly respawnDelayTicks: number;
  private readonly infiniteAmmo: boolean;
  private readonly allWeapons: boolean;

  private readonly pickups: boolean;

  private readonly immediateWish: boolean;

  private readonly earlyDescending: boolean;
  private readonly pickupScratch: Pickup[] = [];

  readonly noWeakHook: boolean;

  private readonly tuned: boolean;

  readonly ddTiles: boolean;

  private readonly switchers = new Map<number, TeamSwitchers>();

  private readonly flatExtra: number;

  private readonly ninjaFlatOff: number;
  private readonly tees = new Map<number, TeeRecord>();

  private order: TeeRecord[] = [];

  private byId: TeeRecord[] = [];
  private readonly tileIndices: number[] = [];
  private nextEntityId = 1;
  private projectilesList: Projectile[] = [];
  private lasersList: Laser[] = [];

  readonly fng: Readonly<FngRules> | null;

  private readonly fngLaserTuning: TuningParams | undefined;

  private readonly clock: Clockwork | null;
  private readonly clockFull: boolean;
  private readonly clockLights: readonly Light[];
  private readonly clockBullets: readonly CrazyBullet[];

  private readonly beamScratch: Float64Array | null;

  clockBase: number | null = null;

  private readonly clockDraggers: readonly Dragger[];
  private readonly dragFlatOff: number;
  private readonly dragFlatCount: number;

  private readonly telegunOff: number;

  private readonly dragList: number[] = [];
  private dragIsTarget = new Uint8Array(4);
  private dragCanStill = new Uint8Array(4);
  private readonly dragTeams: number[] = [];
  private readonly dragMinDist: number[] = [];
  private readonly dragClosest: number[] = [];

  private readonly clockGuns: readonly Gun[];
  private readonly plasmaFlatOff: number;
  private readonly plasmaFlatGuns: number;
  private readonly plasmaFlatSlots: number;

  private plasmas: PlasmaState[] = [];

  private readonly gunTeamFire = new Map<number, Float64Array>();
  private readonly gunSoloFire = new Map<number, Float64Array>();

  plasmaFired = 0;
  plasmaHits = 0;
  plasmaWalls = 0;

  private gunTargets = new Uint8Array(4);
  private readonly gunTeams: number[] = [];
  private readonly gunMinDist: number[] = [];
  private readonly gunClosest: number[] = [];
  private readonly runKeys: number[] = [];
  private readonly runRefs: number[] = [];
  private readonly runIdx: number[] = [];
  private readonly plasmaMine: PlasmaState[] = [];

  constructor(collision: Collision, options?: { respawnDelayTicks?: number; infiniteAmmo?: boolean; svHit?: boolean; allWeapons?: boolean; noWeakHook?: boolean; fng?: boolean | Partial<FngRules>; pickups?: boolean; immediateWish?: boolean; earlyDescending?: boolean; liveClock?: boolean }) {
    this.collision = collision;
    const fng = options?.fng;
    this.fng = fng === undefined || fng === false ? null : Object.freeze({ ...FNG2_RULES, ...(fng === true ? {} : fng) });
    this.fngLaserTuning = this.fng === null ? undefined : { ...TUNING, laserBounceNum: this.fng.laserBounceNum };
    this.respawnDelayTicks = options?.respawnDelayTicks ?? 0;
    this.infiniteAmmo = options?.infiniteAmmo ?? true;
    this.allWeapons = options?.allWeapons ?? false;
    this.pickups = options?.pickups ?? false;
    this.immediateWish = options?.immediateWish ?? false;
    this.earlyDescending = options?.earlyDescending === true;
    this.rules = collision.rules;
    this.svHit = (options?.svHit ?? true) && collision.rules.hit;
    this.freezeSeconds = collision.rules.freezeDelay;
    this.noWeakHook = options?.noWeakHook ?? collision.noWeakHook;
    this.tuned = collision.tuned;
    this.ddTiles = collision.hasSwitch;
    this.flatExtra = flatStrideOf(collision) - FLAT_STRIDE;
    this.ninjaFlatOff = ninjaFlatOffsetOf(collision);
    const clock = clockworkOf(collision);

    this.clockFull = clockworkFullFor(collision, options?.liveClock === true);
    this.clockLights = clock === null ? [] : this.clockFull ? clock.lights : clock.lights.filter((l) => l.steady);
    this.clockBullets = clock === null || !this.clockFull ? [] : clock.bullets;
    this.clockDraggers = clock === null || !this.clockFull ? [] : clock.draggers;
    this.clockGuns = clock === null || !this.clockFull ? [] : clock.guns;
    this.clock = this.clockLights.length > 0 || this.clockBullets.length > 0 || this.clockDraggers.length > 0 || this.clockGuns.length > 0 || (this.clockFull && clock !== null && clock.pickupSliders.size > 0) ? clock : null;
    this.dragFlatCount = draggerCountOf(collision);
    this.plasmaFlatGuns = gunCountOf(collision);
    this.plasmaFlatSlots = plasmaSlotsOf(collision);
    const plasmaBlock = this.plasmaFlatGuns === 0 ? 0 : this.plasmaFlatGuns + PLASMA_SLOT_FIELDS * this.plasmaFlatSlots;
    this.telegunOff = telegunInPlay(collision) ? FLAT_STRIDE + this.flatExtra - 1 : -1;
    this.plasmaFlatOff = plasmaBlock === 0 ? -1 : FLAT_STRIDE + this.flatExtra - plasmaBlock - (this.telegunOff >= 0 ? 1 : 0);
    this.dragFlatOff = this.dragFlatCount === 0 ? -1 : FLAT_STRIDE + this.flatExtra - this.dragFlatCount - plasmaBlock - (this.telegunOff >= 0 ? 1 : 0);
    this.beamScratch = this.clockLights.length > 0 ? new Float64Array(4) : null;
  }

  clockAt(serverTick: number): void {
    if (this.clock !== null && this.clockFull) this.clockBase = serverTick - this.tick;
  }

  get flatStride(): number {
    return FLAT_STRIDE + this.flatExtra;
  }

  private switchersOf(team: number): TeamSwitchers {
    let t = this.switchers.get(team);
    if (t === undefined) {
      const n = this.collision.highestSwitchNumber + 1;
      t = { status: new Uint8Array(n), endTick: new Float64Array(n), type: new Uint8Array(n).fill(TILE_SWITCHOPEN) };
      for (let i = 0; i < n; i++) t.status[i] = this.collision.switchActiveByDefault(i) ? 1 : 0;
      this.switchers.set(team, t);
    }
    return t;
  }

  private doorStatus(rec: TeeRecord): Uint8Array | undefined {
    if (!this.ddTiles || this.collision.highestSwitchNumber === 0 || rec.team === TEAM_SUPER) return undefined;
    return this.switchersOf(rec.team).status;
  }

  doorStatusOf(id: number): Uint8Array | undefined {
    const rec = this.tees.get(id);
    return rec === undefined ? undefined : this.doorStatus(rec);
  }

  switchActive(team: number, number: number): boolean {
    if (!this.ddTiles || number < 0 || number > this.collision.highestSwitchNumber) return false;
    return this.switchersOf(team).status[number] !== 0;
  }

  switchEndTick(team: number, number: number): number {
    if (!this.ddTiles || number < 0 || number > this.collision.highestSwitchNumber) return 0;
    return this.switchersOf(team).endTick[number];
  }

  switchSignature(id: number): number {
    const numbers = this.collision.switchButtonNumbers;
    const rec = this.tees.get(id);
    if (!this.ddTiles || numbers.length === 0 || rec === undefined) return 0;
    const sw = this.switchersOf(rec.team);
    let h = 2166136261;
    for (let k = 0; k < numbers.length; k++) {
      const n = numbers[k];
      const timed = sw.endTick[n] > 0 ? (sw.endTick[n] - this.tick <= 64 ? 2 : 1) : 0;
      h = Math.imul(h ^ (sw.status[n] + 2 * timed), 16777619);
    }
    return h >>> 0;
  }

  setSwitch(team: number, number: number, active: boolean, endTick = 0): void {
    if (!this.ddTiles || number < 0 || number > this.collision.highestSwitchNumber || this.collision.highestSwitchNumber === 0) return;
    const sw = this.switchersOf(team);
    sw.status[number] = active ? 1 : 0;
    sw.endTick[number] = endTick;
    sw.type[number] = active ? (endTick !== 0 ? TILE_SWITCHTIMEDOPEN : TILE_SWITCHOPEN) : endTick !== 0 ? TILE_SWITCHTIMEDCLOSE : TILE_SWITCHCLOSE;
  }

  setTeam(id: number, team: number): void {
    const rec = this.tees.get(id);
    if (rec !== undefined) rec.team = team;
  }

  addTee(id: number, spawnPos: Vec2): void {
    const core = new CharacterCore(id, this.collision, this);
    core.reset();
    core.pos = { ...spawnPos };
    core.activeWeapon = WEAPON_GUN;
    this.ddraceInit(core);
    const rec = new TeeRecord(core, spawnPos, this.infiniteAmmo, this.allWeapons);
    if (this.clockDraggers.length > 0) {
      rec.dragBeam = new Float64Array(this.clockDraggers.length).fill(-1);
      rec.dragTarget = new Uint8Array(this.clockDraggers.length);
    }
    if (this.fng !== null) this.fngSpawn(rec);
    this.enterZone(rec, spawnPos);
    this.tees.set(id, rec);
    this.order.unshift(rec);
    this.byId.push(rec);
    this.byId.sort((a, b) => a.core.id - b.core.id);
  }

  setSpawn(id: number, pos: Vec2): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;
    rec.spawnPos.x = pos.x;
    rec.spawnPos.y = pos.y;
  }

  orderByStrongWeak(ids: ReadonlyMap<number, number>): void {
    const known = this.order.filter((rec) => ids.has(rec.core.id));
    if (known.length < 2) return;
    known.sort((a, b) => (ids.get(a.core.id) as number) - (ids.get(b.core.id) as number));
    this.order = [...known, ...this.order.filter((rec) => !ids.has(rec.core.id))];
  }

  strongWeakIds(): Map<number, number> {
    const ids = new Map<number, number>();
    let n = 0;
    for (const rec of this.order) if (rec.alive) ids.set(rec.core.id, n++);
    return ids;
  }

  removeTee(id: number): void {
    this.tees.delete(id);
    this.order = this.order.filter((rec) => rec.core.id !== id);
    this.byId = this.byId.filter((rec) => rec.core.id !== id);
  }

  private enterZone(rec: TeeRecord, pos: Vec2): void {
    if (!this.tuned) return;
    const col = this.collision;
    rec.tuneZone = col.tuneZoneAt(pos);
    rec.core.tuning = col.tuningOfZone(rec.tuneZone);
  }

  private zoneOf(pos: Vec2): number {
    return this.tuned ? this.collision.tuneZoneAt(pos) : 0;
  }

  setInput(id: number, input: PlayerInput): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;

    const dst = rec.input;
    dst.direction = input.direction;
    dst.targetX = input.targetX;
    dst.targetY = input.targetY;

    if (dst.targetX === 0 && dst.targetY === 0) dst.targetY = -1;
    dst.jump = input.jump;
    dst.fire = input.fire;
    dst.hook = input.hook;
    dst.playerFlags = input.playerFlags;
    dst.wantedWeapon = input.wantedWeapon;
    dst.nextWeapon = input.nextWeapon;
    dst.prevWeapon = input.prevWeapon;
  }

  saveState(into?: SimState): SimState {
    const st: SimState = into ?? { tick: 0, tees: new Map(), projectiles: [], lasers: [], nextEntityId: 1 };
    st.tick = this.tick;
    st.nextEntityId = this.nextEntityId;
    const o = st.order ?? (st.order = []);
    o.length = 0;
    for (const rec of this.order) o.push(rec.core.id);
    for (const [id, rec] of this.tees) {
      let t = st.tees.get(id);
      if (t === undefined) {
        t = { core: {} as CoreState, alive: true, freezeTicksLeft: 0, frozenLastTick: false, deepFrozen: false, lastRefillJumps: false, teleCheckpoint: 0, moveRestrictions: 0, reloadTimer: 0, attackTick: 0, queuedWeapon: -1, input: emptyInput(), prevInputForEdge: emptyInput(), prevPos: { x: 0, y: 0 }, spawnPos: { x: 0, y: 0 }, respawnAtTick: null, weapons: [] };
        st.tees.set(id, t);
      }
      const c = rec.core;
      t.core = {
        posX: c.pos.x, posY: c.pos.y, velX: c.vel.x, velY: c.vel.y,
        hookPosX: c.hookPos.x, hookPosY: c.hookPos.y, hookDirX: c.hookDir.x, hookDirY: c.hookDir.y,
        hookTeleBaseX: c.hookTeleBase.x, hookTeleBaseY: c.hookTeleBase.y,
        hookTick: c.hookTick, hookState: c.hookState, hookedPlayer: c.hookedPlayer,
        attachedPlayers: Array.from(c.attachedPlayers),
        activeWeapon: c.activeWeapon, newHook: c.newHook, jumped: c.jumped, jumpedTotal: c.jumpedTotal,
        jumps: c.jumps, direction: c.direction, angle: c.angle, triggeredEvents: c.triggeredEvents,
        colliding: c.colliding, leftWall: c.leftWall, freezeStart: c.freezeStart, freezeEnd: c.freezeEnd,
        isInFreeze: c.isInFreeze, moveRestrictions: c.moveRestrictions,
        endlessHook: c.endlessHook, hammerHitDisabled: c.hammerHitDisabled, liveFrozen: c.liveFrozen,
        shotgunHitDisabled: c.shotgunHitDisabled, grenadeHitDisabled: c.grenadeHitDisabled, laserHitDisabled: c.laserHitDisabled,
        jetpack: c.jetpack, endlessJump: c.endlessJump,
      };
      t.core.solo = c.solo;
      t.core.collisionDisabled = c.collisionDisabled;
      t.core.hookHitDisabled = c.hookHitDisabled;
      if (this.ddTiles) t.ddTeam = rec.team;
      t.tuneZone = rec.tuneZone;
      t.alive = rec.alive;
      t.freezeTicksLeft = rec.freezeTicksLeft;
      t.frozenLastTick = rec.frozenLastTick;
      t.numInputs = rec.numInputs;
      t.deepFrozen = rec.deepFrozen;
      t.lastRefillJumps = rec.lastRefillJumps;
      t.teleCheckpoint = rec.teleCheckpoint;
      t.moveRestrictions = rec.moveRestrictions;
      t.reloadTimer = rec.reloadTimer;
      t.attackTick = rec.attackTick;
      t.queuedWeapon = rec.queuedWeapon;
      t.respawnAtTick = rec.respawnAtTick;
      copyInput(rec.input, t.input);
      copyInput(rec.prevInputForEdge, t.prevInputForEdge);
      t.prevPos.x = rec.prevPos.x;
      t.prevPos.y = rec.prevPos.y;
      t.spawnPos.x = rec.spawnPos.x;
      t.spawnPos.y = rec.spawnPos.y;

      if (t.weapons.length !== rec.weapons.length) t.weapons = rec.weapons.map((w) => ({ got: w.got, ammo: w.ammo }));
      else
        for (let w = 0; w < rec.weapons.length; w++) {
          t.weapons[w].got = rec.weapons[w].got;
          t.weapons[w].ammo = rec.weapons[w].ammo;
        }
      const nj = t.ninja ?? (t.ninja = { lastWeapon: 0, activationTick: 0, dirX: 0, dirY: 0, moveTime: 0, oldVel: 0, hit: [0, 0, 0, 0] });
      nj.lastWeapon = rec.lastWeapon;
      nj.activationTick = rec.ninjaActivationTick;
      nj.dirX = rec.ninjaDirX;
      nj.dirY = rec.ninjaDirY;
      nj.moveTime = rec.ninjaMoveTime;
      nj.oldVel = rec.ninjaOldVel;
      for (let w = 0; w < 4; w++) nj.hit[w] = rec.ninjaHit[w];
      if (rec.dragBeam.length > 0) {
        const d = t.drag;
        if (d === undefined || d.beam.length !== rec.dragBeam.length) t.drag = { beam: Array.from(rec.dragBeam), target: Array.from(rec.dragTarget) };
        else
          for (let j = 0; j < rec.dragBeam.length; j++) {
            d.beam[j] = rec.dragBeam[j];
            d.target[j] = rec.dragTarget[j];
          }
      }
      t.telegun = rec.telegun;
      if (this.fng !== null) {
        const f = t.fng ?? (t.fng = { team: NO_TEAM, laserReload: 0, invincible: 0, toucher: -1, spawnTick: 0 });
        f.team = rec.fngTeam;
        f.laserReload = rec.fngLaserReload;
        f.invincible = rec.fngInvincible;
        f.toucher = rec.fngToucher;
        f.spawnTick = rec.fngSpawnTick;
      }
    }
    st.projectiles = this.projectilesList.map((pr) => pr.saveState());
    st.lasers = this.lasersList.map((l) => l.saveState());
    if (this.clockGuns.length > 0) {
      st.plasma = {
        shots: this.plasmas.map((q) => ({ ...q })),
        team: Array.from(this.gunTeamFire, ([t, a]): [number, number[]] => [t, Array.from(a)]),
        solo: Array.from(this.gunSoloFire, ([c, a]): [number, number[]] => [c, Array.from(a)]),
      };
    }
    if (this.ddTiles) {

      const sw: SwitchersState = st.switchers ?? new Map();
      for (const team of Array.from(sw.keys())) if (!this.switchers.has(team)) sw.delete(team);
      for (const [team, t] of this.switchers) {
        const n = t.type.length;
        let e = sw.get(team);
        if (e === undefined || e.status.length !== n) {
          e = { status: new Array<number>(n), endTick: new Array<number>(n), type: new Array<number>(n) };
          sw.set(team, e);
        }
        for (let i = 0; i < n; i++) {
          e.status[i] = t.status[i];
          e.endTick[i] = t.endTick[i];
          e.type[i] = t.type[i];
        }
      }
      st.switchers = sw;
    }
    return st;
  }

  restoreState(st: SimState): void {
    this.tick = st.tick;
    this.nextEntityId = st.nextEntityId;
    if (st.order !== undefined) this.restoreOrder(st.order);
    for (const [id, t] of st.tees) {
      const rec = this.tees.get(id);
      if (rec === undefined) continue;
      const c = rec.core;
      const sc = t.core;
      c.pos.x = sc.posX; c.pos.y = sc.posY; c.vel.x = sc.velX; c.vel.y = sc.velY;
      c.hookPos.x = sc.hookPosX; c.hookPos.y = sc.hookPosY;
      c.hookDir.x = sc.hookDirX; c.hookDir.y = sc.hookDirY;
      c.hookTeleBase.x = sc.hookTeleBaseX; c.hookTeleBase.y = sc.hookTeleBaseY;
      c.hookTick = sc.hookTick; c.hookState = sc.hookState; c.hookedPlayer = sc.hookedPlayer;
      c.attachedPlayers.clear();
      for (const a of sc.attachedPlayers) c.attachedPlayers.add(a);
      c.activeWeapon = sc.activeWeapon; c.newHook = sc.newHook; c.jumped = sc.jumped;
      c.jumpedTotal = sc.jumpedTotal; c.jumps = sc.jumps; c.direction = sc.direction;
      c.angle = sc.angle; c.triggeredEvents = sc.triggeredEvents; c.colliding = sc.colliding;
      c.leftWall = sc.leftWall; c.freezeStart = sc.freezeStart; c.freezeEnd = sc.freezeEnd;
      c.isInFreeze = sc.isInFreeze;
      c.moveRestrictions = sc.moveRestrictions;
      c.endlessHook = sc.endlessHook;
      c.hammerHitDisabled = sc.hammerHitDisabled;
      c.shotgunHitDisabled = sc.shotgunHitDisabled === true;
      c.grenadeHitDisabled = sc.grenadeHitDisabled === true;
      c.laserHitDisabled = sc.laserHitDisabled === true;
      c.liveFrozen = sc.liveFrozen;
      c.jetpack = sc.jetpack === true;
      c.endlessJump = sc.endlessJump === true;
      c.solo = sc.solo === true;
      c.collisionDisabled = sc.collisionDisabled === true;
      c.hookHitDisabled = sc.hookHitDisabled === true;
      if (this.ddTiles) rec.team = t.ddTeam ?? 0;
      rec.tuneZone = t.tuneZone ?? 0;
      if (this.tuned) c.tuning = this.collision.tuningOfZone(rec.tuneZone);
      rec.alive = t.alive;
      rec.freezeTicksLeft = t.freezeTicksLeft;
      rec.frozenLastTick = t.frozenLastTick;
      rec.numInputs = t.numInputs ?? 2;
      rec.deepFrozen = t.deepFrozen;
      rec.lastRefillJumps = t.lastRefillJumps === true;
      rec.teleCheckpoint = t.teleCheckpoint;
      rec.moveRestrictions = t.moveRestrictions;
      rec.reloadTimer = t.reloadTimer;
      rec.attackTick = t.attackTick;
      rec.queuedWeapon = t.queuedWeapon;
      rec.respawnAtTick = t.respawnAtTick;
      copyInput(t.input, rec.input);
      copyInput(t.prevInputForEdge, rec.prevInputForEdge);
      rec.prevPos.x = t.prevPos.x;
      rec.prevPos.y = t.prevPos.y;
      rec.spawnPos.x = t.spawnPos.x;
      rec.spawnPos.y = t.spawnPos.y;
      for (let i = 0; i < rec.weapons.length && i < t.weapons.length; i++) {
        rec.weapons[i].got = t.weapons[i].got;
        rec.weapons[i].ammo = t.weapons[i].ammo;
      }
      rec.pendingCoreInput = null;
      const nj = t.ninja;
      if (nj !== undefined) {
        rec.lastWeapon = nj.lastWeapon;
        rec.ninjaActivationTick = nj.activationTick;
        rec.ninjaDirX = nj.dirX;
        rec.ninjaDirY = nj.dirY;
        rec.ninjaMoveTime = nj.moveTime;
        rec.ninjaOldVel = nj.oldVel;
        for (let w = 0; w < 4; w++) rec.ninjaHit[w] = nj.hit[w] ?? 0;
      }
      rec.telegun = t.telegun ?? 0;
      rec.teleGunTeleport = false;
      const dr = t.drag;
      if (rec.dragBeam.length > 0) {
        let beams = 0;
        for (let j = 0; j < rec.dragBeam.length; j++) {
          rec.dragBeam[j] = dr?.beam[j] ?? -1;
          rec.dragTarget[j] = dr?.target[j] ?? 0;
          if (rec.dragBeam[j] >= 0) beams++;
        }
        rec.dragBeams = beams;
      }
      const f = t.fng;
      if (f !== undefined) {
        rec.fngTeam = f.team;
        rec.fngLaserReload = f.laserReload;
        rec.fngInvincible = f.invincible;
        rec.fngToucher = f.toucher;
        rec.fngSpawnTick = f.spawnTick;
      }
    }
    this.projectilesList = st.projectiles.map((ps) => Projectile.fromState(this, ps));
    this.lasersList = st.lasers.map((ls) => Laser.fromState(this, ls, this.fngLaserTuning));
    if (this.clockGuns.length > 0) {

      const pl = st.plasma;
      this.plasmas = pl === undefined ? [] : pl.shots.map((q) => ({ ...q }));
      this.gunTeamFire.clear();
      this.gunSoloFire.clear();
      if (pl !== undefined) {
        for (const [t, a] of pl.team) this.gunTeamFire.set(t, Float64Array.from(a));
        for (const [c, a] of pl.solo) this.gunSoloFire.set(c, Float64Array.from(a));
      }
    }
    if (this.ddTiles && st.switchers !== undefined) {
      this.switchers.clear();
      for (const [team, t] of st.switchers) this.switchers.set(team, { status: Uint8Array.from(t.status), endTick: Float64Array.from(t.endTick), type: Uint8Array.from(t.type) });
    }
  }

  saveFlat(id: number, buf: Float64Array, off: number, stride = FLAT_STRIDE): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;
    const c = rec.core;
    buf[off + FLAT_TICK] = this.tick;
    buf[off + FLAT_POS_X] = c.pos.x;
    buf[off + FLAT_POS_Y] = c.pos.y;
    buf[off + FLAT_VEL_X] = c.vel.x;
    buf[off + FLAT_VEL_Y] = c.vel.y;
    buf[off + FLAT_HOOK_X] = c.hookPos.x;
    buf[off + FLAT_HOOK_Y] = c.hookPos.y;
    buf[off + FLAT_HOOK_DIR_X] = c.hookDir.x;
    buf[off + FLAT_HOOK_DIR_Y] = c.hookDir.y;
    buf[off + FLAT_HOOK_TICK] = c.hookTick;
    buf[off + FLAT_HOOK_STATE] = c.hookState;
    buf[off + FLAT_JUMPED] = c.jumped;
    buf[off + FLAT_JUMPED_TOTAL] = c.jumpedTotal;
    buf[off + FLAT_DIRECTION] = c.direction;
    buf[off + FLAT_ANGLE] = c.angle;
    buf[off + FLAT_COLLIDING] = c.colliding;
    buf[off + FLAT_LEFT_WALL] = c.leftWall ? 1 : 0;
    buf[off + FLAT_FREEZE_START] = c.freezeStart;
    buf[off + FLAT_IN_FREEZE] = c.isInFreeze ? 1 : 0;
    buf[off + FLAT_CORE_MOVE_RESTRICTIONS] = c.moveRestrictions;
    buf[off + FLAT_ALIVE] = rec.alive ? 1 : 0;
    buf[off + FLAT_FREEZE_LEFT] = rec.freezeTicksLeft;
    buf[off + FLAT_TELE_CHECKPOINT] = rec.teleCheckpoint;
    buf[off + FLAT_MOVE_RESTRICTIONS] = rec.moveRestrictions;
    buf[off + FLAT_PREV_X] = rec.prevPos.x;
    buf[off + FLAT_PREV_Y] = rec.prevPos.y;
    buf[off + FLAT_HOOK_TELE_BASE_X] = c.hookTeleBase.x;
    buf[off + FLAT_HOOK_TELE_BASE_Y] = c.hookTeleBase.y;
    buf[off + FLAT_HOOKED_PLAYER] = c.hookedPlayer;
    buf[off + FLAT_NEW_HOOK] = c.newHook ? 1 : 0;
    buf[off + FLAT_JUMPS] = c.jumps;
    buf[off + FLAT_FREEZE_END] = c.freezeEnd;
    buf[off + FLAT_DEEP_FROZEN] = rec.deepFrozen ? 1 : 0;
    buf[off + FLAT_FROZEN_LAST_TICK] = rec.frozenLastTick ? 1 : 0;
    buf[off + FLAT_RELOAD] = rec.reloadTimer;
    buf[off + FLAT_WEAPON] = c.activeWeapon;
    buf[off + FLAT_SPAWN_X] = rec.spawnPos.x;
    buf[off + FLAT_SPAWN_Y] = rec.spawnPos.y;
    buf[off + FLAT_RESPAWN_AT] = rec.respawnAtTick ?? -1;
    buf[off + FLAT_ENDLESS_HOOK] = c.endlessHook ? 1 : 0;
    buf[off + FLAT_HAMMER_HIT_DISABLED] = c.hammerHitDisabled ? 1 : 0;
    buf[off + FLAT_LIVE_FROZEN] = c.liveFrozen ? 1 : 0;
    let got = 0;
    for (let w = 0; w < rec.weapons.length; w++) {
      if (rec.weapons[w].got) got |= 1 << w;
      buf[off + FLAT_AMMO_0 + w] = rec.weapons[w].ammo;
    }
    buf[off + FLAT_WEAPON_GOT] = got;
    buf[off + FLAT_QUEUED_WEAPON] = rec.queuedWeapon;
    buf[off + FLAT_ENDLESS_JUMP] = c.endlessJump ? 1 : 0;
    buf[off + FLAT_JETPACK] = c.jetpack ? 1 : 0;
    buf[off + FLAT_LAST_REFILL_JUMPS] = rec.lastRefillJumps ? 1 : 0;
    if (this.flatExtra !== 0 && stride >= FLAT_STRIDE + this.flatExtra) {
      buf[off + DD_FLAT_SOLO] = c.solo ? 1 : 0;
      buf[off + DD_FLAT_COLLISION_DISABLED] = c.collisionDisabled ? 1 : 0;
      buf[off + DD_FLAT_HOOK_HIT_DISABLED] = c.hookHitDisabled ? 1 : 0;
      const numbers = this.collision.switchButtonNumbers;
      if (numbers.length !== 0) {
        const sw = this.switchersOf(rec.team);
        for (let k = 0; k < numbers.length; k++) {
          const n = numbers[k];
          buf[off + DD_FLAT_SWITCHES + 2 * k] = sw.status[n] + 2 * sw.type[n];
          buf[off + DD_FLAT_SWITCHES + 2 * k + 1] = sw.endTick[n];
        }
      }
      const nj = this.ninjaFlatOff;
      if (nj >= 0) {
        buf[off + nj + NINJA_FLAT_ACTIVATION_TICK] = rec.ninjaActivationTick;
        buf[off + nj + NINJA_FLAT_DIR_X] = rec.ninjaDirX;
        buf[off + nj + NINJA_FLAT_DIR_Y] = rec.ninjaDirY;
        buf[off + nj + NINJA_FLAT_MOVE_TIME] = rec.ninjaMoveTime;
        buf[off + nj + NINJA_FLAT_OLD_VEL] = rec.ninjaOldVel;
        buf[off + nj + NINJA_FLAT_LAST_WEAPON] = rec.lastWeapon;
        for (let w = 0; w < 4; w++) buf[off + nj + NINJA_FLAT_HIT_0 + w] = rec.ninjaHit[w];
      }

      const dg = this.dragFlatOff;
      if (dg >= 0) {
        const nd = rec.dragBeam.length;
        for (let j = 0; j < this.dragFlatCount; j++) buf[off + dg + j] = j < nd ? rec.dragTarget[j] + (rec.dragBeam[j] >= 0 ? 2 * (rec.dragBeam[j] + 1) : 0) : 0;
      }
      if (this.plasmaFlatOff >= 0) this.savePlasmaFlat(rec, buf, off + this.plasmaFlatOff);
      if (this.telegunOff >= 0) buf[off + this.telegunOff] = rec.telegun;
    }
  }

  loadFlat(id: number, buf: Float64Array, off: number, stride = FLAT_STRIDE): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;

    rec.numInputs = 2;
    const c = rec.core;
    this.tick = buf[off + FLAT_TICK];
    c.pos.x = buf[off + FLAT_POS_X];
    c.pos.y = buf[off + FLAT_POS_Y];
    c.vel.x = buf[off + FLAT_VEL_X];
    c.vel.y = buf[off + FLAT_VEL_Y];
    c.hookPos.x = buf[off + FLAT_HOOK_X];
    c.hookPos.y = buf[off + FLAT_HOOK_Y];
    c.hookDir.x = buf[off + FLAT_HOOK_DIR_X];
    c.hookDir.y = buf[off + FLAT_HOOK_DIR_Y];
    c.hookTick = buf[off + FLAT_HOOK_TICK];
    c.hookState = buf[off + FLAT_HOOK_STATE];
    c.jumped = buf[off + FLAT_JUMPED];
    c.jumpedTotal = buf[off + FLAT_JUMPED_TOTAL];
    c.direction = buf[off + FLAT_DIRECTION];
    c.angle = buf[off + FLAT_ANGLE];
    c.colliding = buf[off + FLAT_COLLIDING];
    c.leftWall = buf[off + FLAT_LEFT_WALL] === 1;
    c.freezeStart = buf[off + FLAT_FREEZE_START];
    c.isInFreeze = buf[off + FLAT_IN_FREEZE] === 1;
    c.moveRestrictions = buf[off + FLAT_CORE_MOVE_RESTRICTIONS];
    rec.alive = buf[off + FLAT_ALIVE] === 1;
    rec.freezeTicksLeft = buf[off + FLAT_FREEZE_LEFT];
    rec.teleCheckpoint = buf[off + FLAT_TELE_CHECKPOINT];
    rec.moveRestrictions = buf[off + FLAT_MOVE_RESTRICTIONS];
    rec.prevPos.x = buf[off + FLAT_PREV_X];
    rec.prevPos.y = buf[off + FLAT_PREV_Y];
    c.hookTeleBase.x = buf[off + FLAT_HOOK_TELE_BASE_X];
    c.hookTeleBase.y = buf[off + FLAT_HOOK_TELE_BASE_Y];
    c.setHookedPlayer(buf[off + FLAT_HOOKED_PLAYER]);
    c.newHook = buf[off + FLAT_NEW_HOOK] === 1;
    c.jumps = buf[off + FLAT_JUMPS];
    c.freezeEnd = buf[off + FLAT_FREEZE_END];
    rec.deepFrozen = buf[off + FLAT_DEEP_FROZEN] === 1;
    rec.frozenLastTick = buf[off + FLAT_FROZEN_LAST_TICK] === 1;
    rec.reloadTimer = buf[off + FLAT_RELOAD];
    c.activeWeapon = buf[off + FLAT_WEAPON];
    rec.spawnPos.x = buf[off + FLAT_SPAWN_X];
    rec.spawnPos.y = buf[off + FLAT_SPAWN_Y];
    const respawn = buf[off + FLAT_RESPAWN_AT];
    rec.respawnAtTick = respawn < 0 ? null : respawn;
    c.endlessHook = buf[off + FLAT_ENDLESS_HOOK] === 1;
    c.hammerHitDisabled = buf[off + FLAT_HAMMER_HIT_DISABLED] === 1;
    c.liveFrozen = buf[off + FLAT_LIVE_FROZEN] === 1;
    const got = buf[off + FLAT_WEAPON_GOT];
    for (let w = 0; w < rec.weapons.length; w++) {
      rec.weapons[w].got = (got & (1 << w)) !== 0;
      rec.weapons[w].ammo = buf[off + FLAT_AMMO_0 + w];
    }
    rec.queuedWeapon = buf[off + FLAT_QUEUED_WEAPON];
    c.endlessJump = buf[off + FLAT_ENDLESS_JUMP] === 1;
    c.jetpack = buf[off + FLAT_JETPACK] === 1;
    rec.lastRefillJumps = buf[off + FLAT_LAST_REFILL_JUMPS] === 1;
    if (this.flatExtra !== 0 && stride >= FLAT_STRIDE + this.flatExtra) {
      c.solo = buf[off + DD_FLAT_SOLO] === 1;
      c.collisionDisabled = buf[off + DD_FLAT_COLLISION_DISABLED] === 1;
      c.hookHitDisabled = buf[off + DD_FLAT_HOOK_HIT_DISABLED] === 1;
      const numbers = this.collision.switchButtonNumbers;
      if (numbers.length !== 0) {
        const sw = this.switchersOf(rec.team);
        for (let k = 0; k < numbers.length; k++) {
          const n = numbers[k];
          const packed = buf[off + DD_FLAT_SWITCHES + 2 * k];
          sw.status[n] = packed & 1;
          sw.type[n] = packed >> 1;
          sw.endTick[n] = buf[off + DD_FLAT_SWITCHES + 2 * k + 1];
        }
      }
      const nj = this.ninjaFlatOff;
      if (nj >= 0) {
        rec.ninjaActivationTick = buf[off + nj + NINJA_FLAT_ACTIVATION_TICK];
        rec.ninjaDirX = buf[off + nj + NINJA_FLAT_DIR_X];
        rec.ninjaDirY = buf[off + nj + NINJA_FLAT_DIR_Y];
        rec.ninjaMoveTime = buf[off + nj + NINJA_FLAT_MOVE_TIME];
        rec.ninjaOldVel = buf[off + nj + NINJA_FLAT_OLD_VEL];
        rec.lastWeapon = buf[off + nj + NINJA_FLAT_LAST_WEAPON];
        for (let w = 0; w < 4; w++) rec.ninjaHit[w] = buf[off + nj + NINJA_FLAT_HIT_0 + w];
      }
      const dg = this.dragFlatOff;
      const nd = rec.dragBeam.length;
      if (dg >= 0 && nd > 0) {
        let beams = 0;
        for (let j = 0; j < nd; j++) {
          const v = buf[off + dg + j];
          const beam = v >= 2 ? Math.floor(v / 2) - 1 : -1;
          rec.dragBeam[j] = beam;
          if (beam >= 0) beams++;
          rec.dragTarget[j] = v % 2 === 1 ? 1 : 0;

          if (rec.dragTarget[j] === 1) for (const other of this.byId) if (other !== rec && other.team === rec.team) other.dragTarget[j] = 0;
        }
        rec.dragBeams = beams;
      }
      if (this.plasmaFlatOff >= 0) this.loadPlasmaFlat(rec, buf, off + this.plasmaFlatOff);
      if (this.telegunOff >= 0) rec.telegun = buf[off + this.telegunOff];
    }

    this.enterZone(rec, c.pos);
    rec.pendingCoreInput = null;
  }

  private savePlasmaFlat(rec: TeeRecord, buf: Float64Array, o: number): void {
    const G = this.plasmaFlatGuns;
    const K = this.plasmaFlatSlots;
    if (this.clockGuns.length === 0) {
      buf.fill(0, o, o + G + PLASMA_SLOT_FIELDS * K);
      return;
    }
    const id = rec.core.id;
    const team = this.gunTeamFire.get(rec.team);
    const solo = this.gunSoloFire.get(id);
    for (let g = 0; g < G; g++) buf[o + g] = this.fireLeft(team === undefined ? PLASMA_NEVER : team[g]) + PLASMA_CLOCK_RADIX * this.fireLeft(solo === undefined ? PLASMA_NEVER : solo[g]);
    const mine = this.plasmaMine;
    mine.length = 0;
    for (const q of this.plasmas) if (q.cid === id) mine.push(q);
    mine.sort((a, b) => b.made - a.made || a.gun - b.gun);
    const s0 = o + G;
    for (let k = 0; k < K; k++) {
      const at = s0 + PLASMA_SLOT_FIELDS * k;
      if (k < mine.length) {
        const q = mine[k];
        buf[at + PLASMA_SLOT_CODE] = 1 + (this.tick - q.made) + PLASMA_CODE_RADIX * q.gun;
        buf[at + PLASMA_SLOT_DIR_X] = q.dirX;
        buf[at + PLASMA_SLOT_DIR_Y] = q.dirY;
      } else {
        buf[at + PLASMA_SLOT_CODE] = 0;
        buf[at + PLASMA_SLOT_DIR_X] = 0;
        buf[at + PLASMA_SLOT_DIR_Y] = 0;
      }
    }
    mine.length = 0;
  }

  private loadPlasmaFlat(rec: TeeRecord, buf: Float64Array, o: number): void {
    if (this.clockGuns.length === 0) return;
    const G = this.plasmaFlatGuns;
    const K = this.plasmaFlatSlots;
    const id = rec.core.id;
    const team = this.gunClocksOf(this.gunTeamFire, rec.team);
    const solo = this.gunClocksOf(this.gunSoloFire, id);
    for (let g = 0; g < G; g++) {
      const v = buf[o + g];
      const tl = v % PLASMA_CLOCK_RADIX;
      const sl = Math.floor(v / PLASMA_CLOCK_RADIX);
      const rate = (this.clock as Clockwork).plasmaRate;
      team[g] = tl > 0 ? this.tick + tl - rate : PLASMA_NEVER;
      solo[g] = sl > 0 ? this.tick + sl - rate : PLASMA_NEVER;
    }
    this.plasmas = this.plasmas.filter((q) => q.cid !== id);
    const s0 = o + G;
    for (let k = 0; k < K; k++) {
      const at = s0 + PLASMA_SLOT_FIELDS * k;
      const code = buf[at + PLASMA_SLOT_CODE];
      if (!(code >= 1)) continue;
      const age = (code - 1) % PLASMA_CODE_RADIX;
      const gun = Math.floor((code - 1) / PLASMA_CODE_RADIX);
      if (gun >= this.clockGuns.length) continue;
      this.plasmas.push(this.plasmaFlown(gun, id, this.tick - age, age, buf[at + PLASMA_SLOT_DIR_X], buf[at + PLASMA_SLOT_DIR_Y]));
    }
  }

  plasmaOverflow(): boolean {
    const K = this.plasmaFlatSlots;
    if (this.clockGuns.length === 0 || this.plasmas.length <= K) return false;
    for (const rec of this.tees.values()) {
      if (!rec.alive) continue;
      const id = rec.core.id;
      let n = 0;
      for (const q of this.plasmas) if (q.cid === id && ++n > K) return true;
    }
    return false;
  }

  private gunClocksOf(m: Map<number, Float64Array>, key: number): Float64Array {
    let a = m.get(key);
    if (a === undefined) {
      a = new Float64Array(this.clockGuns.length).fill(PLASMA_NEVER);
      m.set(key, a);
    }
    return a;
  }

  private fireLeft(last: number): number {
    const clock = this.clock as Clockwork;
    const base = this.clockBase ?? clock.base;
    const l = last === PLASMA_NEVER ? -base : last;
    const left = l + clock.plasmaRate - this.tick;
    return left > 0 ? left : 0;
  }

  private plasmaFlown(gun: number, cid: number, made: number, age: number, dirX: number, dirY: number): PlasmaState {
    const g = this.clockGuns[gun];
    const e = Light.evalAt(made + (this.clockBase ?? (this.clock as Clockwork).base));
    let x = g.x(this.collision, e);
    let y = g.y(this.collision, e);
    let vx = F32(dirX);
    let vy = F32(dirY);
    for (let k = 0; k < age; k++) {
      x = F32(x + vx);
      y = F32(y + vy);
      vx = F32(vx * PLASMA_ACCEL);
      vy = F32(vy * PLASMA_ACCEL);
    }
    return { gun, cid, made, x, y, vx, vy, life: PLASMA_LIFE - age, dirX: F32(dirX), dirY: F32(dirY) };
  }

  private restoreOrder(ids: readonly number[]): void {
    if (ids.length === this.order.length && this.order.every((r, i) => r.core.id === ids[i])) return;
    const listed: TeeRecord[] = [];
    for (const id of ids) {
      const rec = this.tees.get(id);
      if (rec !== undefined) listed.push(rec);
    }

    if (listed.length !== this.order.length) for (const rec of this.order) if (!listed.includes(rec)) listed.push(rec);
    this.order = listed;
  }

  holdNinja(id: number, activationTick: number): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;
    rec.core.activeWeapon = WEAPON_NINJA;
    if (this.ninjaFlatOff < 0) return;
    const slot = rec.weapons[WEAPON_NINJA];
    slot.got = true;
    slot.ammo = -1;
    rec.ninjaActivationTick = activationTick;
  }

  dropNinja(id: number): void {
    const rec = this.tees.get(id);
    if (rec === undefined || this.ninjaFlatOff < 0) return;
    const slot = rec.weapons[WEAPON_NINJA];
    if (!slot.got) return;
    slot.got = false;
    slot.ammo = 0;
    rec.ninjaDirX = 0;
    rec.ninjaDirY = 0;
    rec.ninjaActivationTick = 0;
    rec.ninjaMoveTime = 0;
    rec.ninjaOldVel = 0;
  }

  applyTeeState(id: number, st: TeeState): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;

    rec.numInputs = 2;
    const c = rec.core;
    c.pos.x = st.pos.x;
    c.pos.y = st.pos.y;
    c.vel.x = st.vel.x;
    c.vel.y = st.vel.y;
    c.hookState = st.hookState;
    c.hookPos.x = st.hookPos.x;
    c.hookPos.y = st.hookPos.y;
    c.hookDir.x = st.hookDir.x;
    c.hookDir.y = st.hookDir.y;
    c.hookedPlayer = st.hookedPlayer;

    c.newHook = false;
    c.hookTeleBase.x = 0;
    c.hookTeleBase.y = 0;

    if (st.hookTick !== undefined) c.hookTick = st.hookTick;
    c.jumped = st.jumped;

    c.jumps = st.jumps ?? 2;
    c.jumpedTotal = st.jumpedTotal ?? Math.max(0, c.jumps - st.jumpsLeft - (st.jumped & 1 ? 1 : 0));

    if (st.ddnetFlags !== undefined) {
      c.solo = (st.ddnetFlags & CHARACTERFLAG_SOLO) !== 0;
      c.collisionDisabled = (st.ddnetFlags & CHARACTERFLAG_COLLISION_DISABLED) !== 0;
      c.hookHitDisabled = (st.ddnetFlags & CHARACTERFLAG_HOOK_HIT_DISABLED) !== 0;
      c.endlessHook = (st.ddnetFlags & CHARACTERFLAG_ENDLESS_HOOK) !== 0;
      c.hammerHitDisabled = (st.ddnetFlags & CHARACTERFLAG_HAMMER_HIT_DISABLED) !== 0;
      c.shotgunHitDisabled = (st.ddnetFlags & CHARACTERFLAG_SHOTGUN_HIT_DISABLED) !== 0;
      c.grenadeHitDisabled = (st.ddnetFlags & CHARACTERFLAG_GRENADE_HIT_DISABLED) !== 0;
      c.laserHitDisabled = (st.ddnetFlags & CHARACTERFLAG_LASER_HIT_DISABLED) !== 0;
      c.liveFrozen = (st.ddnetFlags & CHARACTERFLAG_MOVEMENTS_DISABLED) !== 0;

      c.jetpack = (st.ddnetFlags & CHARACTERFLAG_JETPACK) !== 0;
      c.endlessJump = (st.ddnetFlags & CHARACTERFLAG_ENDLESS_JUMP) !== 0;

      if (this.telegunOff >= 0) rec.telegun = ((st.ddnetFlags & CHARACTERFLAG_TELEGUN_GUN) !== 0 ? 1 : 0) | ((st.ddnetFlags & CHARACTERFLAG_TELEGUN_GRENADE) !== 0 ? 2 : 0) | ((st.ddnetFlags & CHARACTERFLAG_TELEGUN_LASER) !== 0 ? 4 : 0);
    }
    if (st.teleCheckpoint !== undefined) rec.teleCheckpoint = st.teleCheckpoint;

    const df = st.dragFor;
    if (df !== undefined && rec.dragBeam.length > 0) {
      let beams = 0;
      for (let j = 0; j < rec.dragBeam.length; j++) {
        const since = df[j] ?? -1;
        rec.dragBeam[j] = since < 0 ? -1 : Math.max(0, this.tick - since);
        rec.dragTarget[j] = since < 0 ? 0 : 1;
        if (since >= 0) {
          beams++;

          if (!c.solo) for (const other of this.byId) if (other !== rec && other.team === rec.team && !other.core.solo) other.dragTarget[j] = 0;
        }
      }
      rec.dragBeams = beams;
    }

    const pf = st.plasmaFor;
    if (pf !== undefined && this.plasmaFlatOff >= 0 && this.clockGuns.length > 0) {
      const G = this.plasmaFlatGuns;
      const K = this.plasmaFlatSlots;
      const buf = new Float64Array(G + PLASMA_SLOT_FIELDS * K);
      for (let g = 0; g < G; g++) buf[g] = pf.clocks[g] ?? 0;
      const shots = pf.shots.filter((q) => q.gun >= 0 && q.gun < G && q.age >= 0 && q.age <= PLASMA_LIFE).sort((a, b) => a.age - b.age || a.gun - b.gun);
      for (let k = 0; k < K && k < shots.length; k++) {
        const q = shots[k];
        buf[G + PLASMA_SLOT_FIELDS * k + PLASMA_SLOT_CODE] = 1 + q.age + (PLASMA_LIFE + 1) * q.gun;
        buf[G + PLASMA_SLOT_FIELDS * k + PLASMA_SLOT_DIR_X] = q.dirX;
        buf[G + PLASMA_SLOT_FIELDS * k + PLASMA_SLOT_DIR_Y] = q.dirY;
      }
      this.loadPlasmaFlat(rec, buf, 0);
    }
    c.direction = st.direction;
    c.angle = st.angle;
    c.activeWeapon = st.activeWeapon;

    const ninjaHeld = st.ddnetFlags !== undefined ? (st.ddnetFlags & CHARACTERFLAG_WEAPON_NINJA) !== 0 : st.activeWeapon === WEAPON_NINJA;
    if (st.activeWeapon === WEAPON_NINJA && !ninjaHeld) c.activeWeapon = WEAPON_GUN;
    const ninjaSlot = rec.weapons[WEAPON_NINJA];
    if (ninjaHeld) {

      c.activeWeapon = WEAPON_NINJA;
      if (!ninjaSlot.got || st.ninjaFor !== undefined) this.holdNinja(id, this.tick - (st.ninjaFor ?? 0));
    } else this.dropNinja(id);
    rec.alive = st.alive;

    rec.attackTick = st.sinceAttack !== undefined ? this.tick - st.sinceAttack : st.attackTick;
    rec.freezeTicksLeft = st.frozen ? Math.max(1, st.freezeTicksLeft) : 0;

    if (st.reloadTicks !== undefined) rec.reloadTimer = st.reloadTicks;
    if (st.frozen && st.frozenFor !== undefined) c.freezeStart = this.tick - st.frozenFor;
    if (st.deepFrozen !== undefined) rec.deepFrozen = st.deepFrozen;

    rec.prevPos.x = st.pos.x - st.vel.x;
    rec.prevPos.y = st.pos.y - st.vel.y;

    const lastIndex = this.collision.getMapIndex(rec.prevPos);
    const fl = this.collision.frontIndex;
    rec.lastRefillJumps = lastIndex >= 0 && (this.collision.tiles[lastIndex] === TILE_REFILL_JUMPS || (fl !== undefined && fl[lastIndex] === TILE_REFILL_JUMPS));

    const doors = this.collision.hasDoors ? this.doorStatus(rec) : undefined;
    c.moveRestrictions = this.collision.getMoveRestrictions(rec.prevPos, 18, -1, doors);
    rec.moveRestrictions = this.collision.getMoveRestrictions(rec.prevPos, 18, this.collision.getMapIndex(rec.prevPos), doors);

    this.enterZone(rec, rec.prevPos);
    rec.pendingCoreInput = null;

    if (this.ddTiles) this.collision.switchSeed?.(this);
  }

  applyWeapons(id: number, st: TeeState): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;
    const flags = st.ddnetFlags;
    for (let w = WEAPON_HAMMER; w <= WEAPON_LASER; w++) {
      const slot = rec.weapons[w];
      const got = (flags !== undefined ? flagsHaveWeapon(flags, w) : slot.got) || w === st.activeWeapon;
      if (got && !slot.got) rec.weapons[w] = { got: true, ammo: this.infiniteAmmo ? -1 : 10 };
      else if (!got && slot.got) rec.weapons[w] = { got: false, ammo: 0 };
    }
    const fired = st.attackWeapon ?? st.activeWeapon;
    if (st.sinceAttack !== undefined && fired > WEAPON_HAMMER && fired <= WEAPON_LASER) {
      rec.reloadTimer = Math.max(0, fireDelayTicks(fired, rec.core.tuning) - st.sinceAttack);
    }
  }

  resetWeapons(id: number): void {
    const rec = this.tees.get(id);
    if (rec !== undefined) rec.weapons = defaultWeapons(this.infiniteAmmo, this.allWeapons);
  }

  hasWeapon(id: number, weapon: number): boolean {
    const slot = this.tees.get(id)?.weapons[weapon];
    return slot !== undefined && slot.got && hasAmmo(slot);
  }

  clearInputEdges(id: number, fire = 0, wish = 0): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;
    rec.prevInputForEdge.fire = fire;
    rec.prevInputForEdge.nextWeapon = 0;
    rec.prevInputForEdge.prevWeapon = 0;
    rec.prevInputForEdge.wantedWeapon = wish;
  }

  setHeldInput(id: number, input: PlayerInput): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;
    copyInput(input, rec.input);
    copyInput(input, rec.prevInputForEdge);
    if (rec.input.targetX === 0 && rec.input.targetY === 0) rec.input.targetY = -1;
    if (rec.prevInputForEdge.targetX === 0 && rec.prevInputForEdge.targetY === 0) rec.prevInputForEdge.targetY = -1;
  }

  entityCount(): number {
    return this.projectilesList.length + this.lasersList.length;
  }

  liveShotCount(): number {
    let n = 0;
    for (const l of this.lasersList) if (l.energy >= 0) n++;
    for (const p of this.projectilesList) if (p.explosive) n++;
    return n;
  }

  weaponBitsOf(id: number): number {
    const rec = this.tees.get(id);
    if (rec === undefined) return 0;
    let got = 0;
    for (let w = 0; w < rec.weapons.length; w++) if (rec.weapons[w].got) got |= 1 << w;
    return got;
  }

  activeWeaponOf(id: number): number {
    return this.tees.get(id)?.core.activeWeapon ?? -1;
  }

  clearEntities(): void {
    if (this.projectilesList.length > 0) this.projectilesList = [];
    if (this.lasersList.length > 0) this.lasersList = [];
  }

  saveShots(): ShotsState | null {
    if (this.projectilesList.length === 0 && this.lasersList.length === 0) return null;
    return { projectiles: this.projectilesList.map((p) => p.saveState()), lasers: this.lasersList.map((l) => l.saveState()) };
  }

  loadShots(shots: ShotsState | null): void {
    this.projectilesList = shots === null ? [] : shots.projectiles.map((ps) => Projectile.fromState(this, ps));
    this.lasersList = shots === null ? [] : shots.lasers.map((ls) => Laser.fromState(this, ls, this.fngLaserTuning));
  }

  lasersForTest(): readonly Laser[] {
    return this.lasersList;
  }

  coreOf(id: number): CharacterCore | undefined {
    return this.tees.get(id)?.core;
  }

  reset(): void {
    for (const rec of this.tees.values()) {
      rec.core.reset();
      rec.core.pos = { ...rec.spawnPos };
      rec.prevPos = { ...rec.spawnPos };
      rec.core.activeWeapon = WEAPON_GUN;
      this.ddraceInit(rec.core);
      rec.numInputs = 0;
      rec.alive = true;
      rec.weapons = defaultWeapons(this.infiniteAmmo, this.allWeapons);
      rec.resetNinja();
      rec.queuedWeapon = -1;
      rec.reloadTimer = 0;
      rec.attackTick = 0;
      rec.freezeTicksLeft = 0;
      rec.frozenLastTick = false;
      rec.deepFrozen = false;
      rec.lastRefillJumps = false;
      rec.teleCheckpoint = 0;
      rec.moveRestrictions = 0;
      rec.input = emptyInput();
      rec.prevInputForEdge = emptyInput();
      rec.respawnAtTick = null;
      rec.telegun = 0;
      rec.teleGunTeleport = false;

      rec.dragBeam.fill(-1);
      rec.dragTarget.fill(0);
      rec.dragBeams = 0;
      this.enterZone(rec, rec.spawnPos);
    }
    this.projectilesList = [];
    this.lasersList = [];

    this.plasmas = [];
    this.gunTeamFire.clear();
    this.gunSoloFire.clear();

    this.switchers.clear();
    this.tick = 0;
  }

  getTee(id: number): TeeState | undefined {
    const rec = this.tees.get(id);
    return rec ? this.snapshot(rec) : undefined;
  }

  allTees(): TeeState[] {
    const out: TeeState[] = [];
    for (const rec of this.tees.values()) out.push(this.snapshot(rec));
    return out;
  }

  projectiles(): ProjectileState[] {
    const out: ProjectileState[] = [];
    for (const p of this.projectilesList) {
      out.push({
        id: p.id,
        type: p.type,
        owner: p.owner,
        pos: p.posAtTick(this.tick),
        vel: { ...p.vel },
        dir: { ...p.dir },
        startTick: p.startTick,
        spawnPos: { ...p.pos },
      });
    }
    return out;
  }

  private snapshot(rec: TeeRecord): TeeState {
    return this.fill(rec, blankTeeState());
  }

  private fill(rec: TeeRecord, out: TeeState): TeeState {
    const c = rec.core;
    out.id = c.id;
    out.alive = rec.alive;
    out.pos.x = c.pos.x;
    out.pos.y = c.pos.y;
    out.vel.x = c.vel.x;
    out.vel.y = c.vel.y;
    out.hookState = c.hookState;
    out.hookPos.x = c.hookPos.x;
    out.hookPos.y = c.hookPos.y;
    out.hookDir.x = c.hookDir.x;
    out.hookDir.y = c.hookDir.y;
    out.hookedPlayer = c.hookedPlayer;
    out.jumped = c.jumped;
    out.jumpsLeft = computeJumpsLeft(c, this.collision);
    out.direction = c.direction;
    out.angle = c.angle;
    out.activeWeapon = c.activeWeapon;
    out.frozen = rec.freezeTicksLeft > 0;
    out.freezeTicksLeft = rec.freezeTicksLeft;
    out.attackTick = rec.attackTick;
    out.hookTick = c.hookTick;
    out.jumpedTotal = c.jumpedTotal;
    out.reloadTicks = rec.reloadTimer;
    out.frozenFor = rec.freezeTicksLeft > 0 ? this.tick - c.freezeStart : undefined;
    out.deepFrozen = rec.deepFrozen;
    return out;
  }

  readTee(id: number, out: TeeState): TeeState | undefined {
    const rec = this.tees.get(id);
    return rec === undefined ? undefined : this.fill(rec, out);
  }

  private liveCores: CharacterCore[] = [];
  allCores(): Iterable<CharacterCore> {
    const byId = this.byId;
    const kept = this.liveCores;
    let n = 0;
    let same = true;
    for (let i = 0; i < byId.length; i++) {
      const rec = byId[i];
      if (!rec.alive) continue;
      if (n >= kept.length || kept[n] !== rec.core) {
        same = false;
        break;
      }
      n++;
    }
    if (same && n === kept.length) return kept;
    const cores: CharacterCore[] = [];
    for (const rec of this.byId) if (rec.alive) cores.push(rec.core);
    this.liveCores = cores;
    return cores;
  }

  coreById(id: number): CharacterCore | undefined {
    const rec = this.tees.get(id);
    return rec && rec.alive ? rec.core : undefined;
  }

  isAlive(id: number): boolean {
    return this.tees.get(id)?.alive ?? false;
  }

  freezeTicksOf(id: number): number {
    return this.tees.get(id)?.freezeTicksLeft ?? 0;
  }

  hiddenFlagsOf(id: number): number {
    const rec = this.tees.get(id);
    if (rec === undefined || this.flatExtra !== 0) return 0;
    return (rec.core.solo ? HIDDEN_SOLO : 0) | (rec.core.collisionDisabled ? HIDDEN_COLLISION_DISABLED : 0) | (rec.core.hookHitDisabled ? HIDDEN_HOOK_HIT_DISABLED : 0);
  }

  setHiddenFlags(id: number, bits: number): void {
    const rec = this.tees.get(id);
    if (rec === undefined || this.flatExtra !== 0) return;
    rec.core.solo = (bits & HIDDEN_SOLO) !== 0;
    rec.core.collisionDisabled = (bits & HIDDEN_COLLISION_DISABLED) !== 0;
    rec.core.hookHitDisabled = (bits & HIDDEN_HOOK_HIT_DISABLED) !== 0;
  }

  clearHiddenFlags(id: number): void {
    this.setHiddenFlags(id, 0);
  }

  hasHiddenFlags(id: number): boolean {
    return this.hiddenFlagsOf(id) !== 0;
  }

  tuneZoneOf(id: number): number {
    return this.tees.get(id)?.tuneZone ?? 0;
  }

  setTuneZone(id: number, zone: number): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;
    rec.tuneZone = zone;
    if (this.tuned) rec.core.tuning = this.collision.tuningOfZone(zone);
  }

  reloadOf(id: number): number {
    return this.tees.get(id)?.reloadTimer ?? 0;
  }

  isDeepFrozen(id: number): boolean {
    return this.tees.get(id)?.deepFrozen ?? false;
  }

  teePos(id: number): Vec2 | undefined {
    const rec = this.tees.get(id);
    return rec && rec.alive ? rec.core.pos : undefined;
  }

  teeEntPos(id: number): Vec2 | undefined {
    const rec = this.tees.get(id);
    return rec && rec.alive ? rec.entPos : undefined;
  }

  intersectCharacter(pos0: Vec2, pos1: Vec2, radius: number, excludeId: number, onlyId: number, collideWith = -1): { id: number; pos: Vec2 } | null {
    if (float32) return this.intersectCharacter32(pos0, pos1, radius, excludeId, onlyId, collideWith);
    let closestLen = vdistance(pos0, pos1) * 100;
    let found: { id: number; pos: Vec2 } | null = null;
    for (const rec of this.order) {
      if (!rec.alive) continue;
      if (rec.core.id === excludeId) continue;
      if (onlyId !== -1 && rec.core.id !== onlyId) continue;

      if (collideWith !== -1 && rec.core.id !== collideWith && this.cannotCollide(collideWith, rec.core.id)) continue;

      const ip = closestPointOnLineOrNull(pos0, pos1, rec.entPos);
      if (ip === null) continue;
      const len = vdistance(rec.entPos, ip);
      if (len < PHYSICAL_SIZE + radius) {
        const len2 = vdistance(pos0, ip);
        if (len2 < closestLen) {
          closestLen = len2;
          found = { id: rec.core.id, pos: ip };
        }
      }
    }
    return found;
  }

  private intersectCharacter32(pos0: Vec2, pos1: Vec2, radius: number, excludeId: number, onlyId: number, collideWith: number): { id: number; pos: Vec2 } | null {
    const x0 = F32(pos0.x);
    const y0 = F32(pos0.y);
    let closestLen = F32(vlength32(F32(x0 - F32(pos1.x)), F32(y0 - F32(pos1.y))) * 100);
    const reach = F32(PHYSICAL_SIZE + F32(radius));
    let found: { id: number; pos: Vec2 } | null = null;
    for (const rec of this.order) {
      if (!rec.alive) continue;
      if (rec.core.id === excludeId) continue;
      if (onlyId !== -1 && rec.core.id !== onlyId) continue;
      if (collideWith !== -1 && rec.core.id !== collideWith && this.cannotCollide(collideWith, rec.core.id)) continue;

      const ip = closestPointOnLineOrNull32(pos0, pos1, rec.entPos);
      if (ip === null) continue;
      const len = vlength32(F32(F32(rec.entPos.x) - ip.x), F32(F32(rec.entPos.y) - ip.y));
      if (len < reach) {
        const len2 = vlength32(F32(x0 - ip.x), F32(y0 - ip.y));
        if (len2 < closestLen) {
          closestLen = len2;
          found = { id: rec.core.id, pos: ip };
        }
      }
    }
    return found;
  }

  cannotCollide(a: number, b: number): boolean {
    if (a === b) return false;
    if (this.rules.soloServer) return true;
    const ra = this.tees.get(a);
    const rb = this.tees.get(b);
    return (ra !== undefined && ra.alive && ra.core.solo) || (rb !== undefined && rb.alive && rb.core.solo);
  }

  findCharactersInRadius(pos: Vec2, radius: number): number[] {
    const out: number[] = [];
    const reach32 = float32 ? F32(F32(radius) + PHYSICAL_SIZE) : 0;
    for (const rec of this.order) {
      if (!rec.alive) continue;
      if (float32 ? vlength32(F32(F32(rec.entPos.x) - F32(pos.x)), F32(F32(rec.entPos.y) - F32(pos.y))) < reach32 : vdistance(rec.entPos, pos) < radius + PHYSICAL_SIZE) out.push(rec.core.id);
    }
    return out;
  }

  applyForce(id: number, force: Vec2): void {
    const rec = this.tees.get(id);
    if (!rec || !rec.alive) return;
    const v = rec.core.vel;
    rec.core.vel = clampVel(rec.moveRestrictions, float32 ? { x: F32(F32(v.x) + F32(force.x)), y: F32(F32(v.y) + F32(force.y)) } : vadd(v, force));
  }

  setVelocity(id: number, vel: Vec2): void {
    const rec = this.tees.get(id);
    if (!rec || !rec.alive) return;
    rec.core.vel = clampVel(rec.moveRestrictions, vel);
  }

  telegunOf(id: number): number {
    const rec = this.tees.get(id);
    return rec !== undefined && rec.alive ? rec.telegun : 0;
  }

  teleGun(id: number, x: number, y: number, blue: boolean): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;
    rec.teleGunTeleport = true;
    rec.teleGunX = x;
    rec.teleGunY = y;
    rec.teleGunBlue = blue;
  }

  unfreeze(id: number): void {
    const rec = this.tees.get(id);
    if (rec) unfreezeTee(rec);
  }

  setFngTeam(id: number, team: number): void {
    const rec = this.tees.get(id);
    if (rec !== undefined) rec.fngTeam = team;
  }

  fngTeamOf(id: number): number {
    return this.tees.get(id)?.fngTeam ?? NO_TEAM;
  }

  fngLaserReloadOf(id: number): number {
    return this.tees.get(id)?.fngLaserReload ?? 0;
  }

  fngInvincibleOf(id: number): number {
    return this.tees.get(id)?.fngInvincible ?? 0;
  }

  fngToucherOf(id: number): number {
    const rec = this.tees.get(id);
    return rec === undefined || rec.fngToucher === id ? -1 : rec.fngToucher;
  }

  fngMates(a: number, b: number): boolean {
    if (this.fng === null || !this.fng.teamplay) return false;
    const ta = this.tees.get(a)?.fngTeam ?? NO_TEAM;
    return ta !== NO_TEAM && ta === (this.tees.get(b)?.fngTeam ?? NO_TEAM);
  }

  private fngSpawn(rec: TeeRecord): void {
    const rules = this.fng as Readonly<FngRules>;
    rec.weapons = fngWeapons();
    rec.core.activeWeapon = WEAPON_LASER;
    rec.fngLaserReload = 0;
    rec.fngInvincible = rules.spawnInvincibleTicks;
    rec.fngToucher = -1;
    rec.fngSpawnTick = this.tick;
  }

  fngLaserHit(owner: number, target: number, events: WorldEvent[]): void {
    const rules = this.fng;
    const rec = this.tees.get(target);
    if (rules === null || rec === undefined || !rec.alive) return;
    if (rec.freezeTicksLeft > 0 || rec.fngInvincible > 0) return;
    if (owner === target || this.fngMates(owner, target)) return;
    rec.freezeTicksLeft = rules.hitFreezeTicks + 1;
    rec.core.freezeStart = this.tick;
    rec.fngToucher = owner;
    events.push({ kind: "freeze", id: target, by: owner });
  }

  private fngHammer(rec: TeeRecord, projStartPos: Vec2, events: WorldEvent[]): number {
    const rules = this.fng as Readonly<FngRules>;
    let hits = 0;
    for (const other of this.order) {
      if (other === rec || !other.alive) continue;
      if (vdistance(other.core.pos, projStartPos) >= PHYSICAL_SIZE * 0.5 + PHYSICAL_SIZE) continue;
      if (this.collision.intersectLine(projStartPos, other.core.pos).collision !== 0) continue;
      const toTarget = vdistance(other.core.pos, rec.core.pos);
      const hitDir = toTarget > 0 ? vnormalize(vsub(other.core.pos, rec.core.pos)) : { x: 0, y: -1 };
      const boost = vmul(vnormalize(vadd(hitDir, { x: 0, y: -1.1 })), 10.0);
      const mate = this.fngMates(rec.core.id, other.core.id);
      const melt = mate && other.freezeTicksLeft > 0;
      const sx = melt ? rules.meltScaleX : rules.hammerScaleX;
      const sy = melt ? rules.meltScaleY : rules.hammerScaleY;
      other.core.vel = { x: other.core.vel.x + boost.x * sx, y: other.core.vel.y + (boost.y - 1) * sy };
      if (mate) {
        other.fngToucher = -1;
        if (melt) {

          if (other.freezeTicksLeft - 1 < rules.meltTicks) unfreezeTee(other);
          else other.freezeTicksLeft = Math.max(2, other.freezeTicksLeft - rules.meltTicks);
        }
      } else other.fngToucher = rec.core.id;
      events.push(melt ? { kind: "hammerHit", from: rec.core.id, to: other.core.id, melt: true } : { kind: "hammerHit", from: rec.core.id, to: other.core.id });
      hits++;
    }
    return hits;
  }

  private fngRopeCredit(rec: TeeRecord): void {
    const rules = this.fng as Readonly<FngRules>;
    const held = rec.core.hookedPlayer;
    if (held < 0) return;
    const other = this.tees.get(held);
    if (other === undefined || !other.alive) return;
    if (this.fngMates(rec.core.id, held)) other.fngToucher = -1;
    else if (rec.core.hookTick >= rules.killTakeOverTicks) other.fngToucher = rec.core.id;
  }

  private fngSpikeDeath(rec: TeeRecord, touched: number, events: WorldEvent[]): void {
    const rules = this.fng as Readonly<FngRules>;
    let spike = 0;
    for (const s of SPIKE_PRIORITY) {
      if ((touched & (1 << s)) !== 0) {
        spike = s;
        break;
      }
    }
    const id = rec.core.id;
    const frozen = rec.freezeTicksLeft > 0;
    const t = rec.fngToucher;
    const killer = frozen && t >= 0 && t !== id ? this.tees.get(t) : undefined;
    const by = killer !== undefined ? t : id;
    if (killer !== undefined && rules.wrongSpikeFreezeTicks > 0 && isWrongSpike(spike, killer.fngTeam, rules) && killer.alive && killer.freezeTicksLeft === 0) {
      killer.freezeTicksLeft = rules.wrongSpikeFreezeTicks + 1;
      killer.core.freezeStart = this.tick;
      events.push({ kind: "freeze", id: t, by: -1 });
    }
    this.die(id, rec, by, events, spike, frozen);
  }

  hitsOthers(owner: number, weapon: number): boolean {
    const rec = this.tees.get(owner);
    if (rec === undefined || !rec.alive) return this.svHit;
    const c = rec.core;
    switch (weapon) {
      case WEAPON_SHOTGUN:
        return !c.shotgunHitDisabled;
      case WEAPON_GRENADE:
        return !c.grenadeHitDisabled;
      case WEAPON_LASER:
        return !c.laserHitDisabled;
      default:
        return true;
    }
  }

  explosionStrength(owner: number): number {
    const rec = this.tees.get(owner);
    if (rec === undefined || !this.tuned) return this.collision.tuningOfZone(0).explosionStrength;
    return this.collision.tuningOfZone(this.collision.tuneZoneAt(rec.core.pos)).explosionStrength;
  }

  setGrenades(list: readonly { owner: number; spawnPos: Vec2; dir: Vec2; ageTicks: number }[]): void {
    this.projectilesList = [];
    for (const g of list) {
      const owner = this.tees.has(g.owner) ? g.owner : -1;
      const zone = this.zoneOf(g.spawnPos);
      const tuning = this.collision.tuningOfZone(zone);
      const life = Math.trunc(SERVER_TICK_SPEED * tuning.grenadeLifetime);
      this.projectilesList.push(new Projectile(this.nextEntityId++, WEAPON_GRENADE, owner, g.spawnPos, g.dir, this.tick - g.ageTicks, life - g.ageTicks, true, zone, tuning));
    }
  }

  setLasers(list: readonly { state: LaserState2; ageTicks: number }[]): void {
    this.lasersList = list.map((l) => Laser.fromState(this, { ...l.state, id: this.nextEntityId++, evalTick: this.tick - l.ageTicks, markedForDestroy: false }));
  }

  laserSnaps(): { id: number; owner: number; type: number; from: Vec2; to: Vec2; startTick: number }[] {
    return this.lasersList.map((l) => ({ id: l.id, owner: l.owner, type: l.type, from: { x: Math.trunc(l.from.x), y: Math.trunc(l.from.y) }, to: { x: Math.trunc(l.pos.x), y: Math.trunc(l.pos.y) }, startTick: l.evalTick }));
  }

  private spawnProjectile(type: number, owner: number, pos: Vec2, dir: Vec2, lifeSpan: number, explosive: boolean, now: number): void {
    const zone = this.zoneOf(pos);
    this.projectilesList.push(new Projectile(this.nextEntityId++, type, owner, pos, dir, now, lifeSpan, explosive, zone, this.collision.tuningOfZone(zone)));
  }

  private spawnLaser(owner: number, type: number, pos: Vec2, dir: Vec2, energy: number, events: WorldEvent[], now: number): void {
    const zone = this.zoneOf(pos);
    const laser = new Laser(this.nextEntityId++, owner, type, pos, dir, energy, zone, this.fngLaserTuning ?? this.collision.tuningOfZone(zone));
    laser.doBounce(this, events, now);
    this.lasersList.push(laser);
  }

  private doWeaponSwitch(rec: TeeRecord): void {

    if ((rec.reloadTimer !== 0 && this.fng === null) || rec.queuedWeapon === -1) return;

    if (rec.weapons[WEAPON_NINJA].got || !rec.weapons[rec.queuedWeapon].got) return;
    this.setWeapon(rec, rec.queuedWeapon);
  }

  private setWeapon(rec: TeeRecord, weapon: number): void {
    if (weapon === rec.core.activeWeapon) return;
    rec.lastWeapon = rec.core.activeWeapon;
    rec.queuedWeapon = -1;
    rec.core.activeWeapon = weapon;
    if (rec.core.activeWeapon < 0 || rec.core.activeWeapon >= NUM_WEAPONS) rec.core.activeWeapon = 0;
  }

  private handleWeaponSwitch(rec: TeeRecord, input: PlayerInput): void {
    let wanted = rec.core.activeWeapon;
    if (rec.queuedWeapon !== -1) wanted = rec.queuedWeapon;

    let anything = false;
    for (let i = 0; i < NUM_WEAPONS - 1; i++) if (rec.weapons[i].got) anything = true;
    if (!anything) return;

    let next = countPresses(rec.prevInputForEdge.nextWeapon, input.nextWeapon);
    let prev = countPresses(rec.prevInputForEdge.prevWeapon, input.prevWeapon);

    if (next < 128) {
      while (next) {
        wanted = (wanted + 1) % NUM_WEAPONS;
        if (rec.weapons[wanted].got) next--;
      }
    }
    if (prev < 128) {
      while (prev) {
        wanted = wanted - 1 < 0 ? NUM_WEAPONS - 1 : wanted - 1;
        if (rec.weapons[wanted].got) prev--;
      }
    }

    if (input.wantedWeapon) wanted = (this.immediateWish ? input.wantedWeapon : rec.prevInputForEdge.wantedWeapon) - 1;

    if (wanted >= 0 && wanted < NUM_WEAPONS && wanted !== rec.core.activeWeapon && rec.weapons[wanted].got) {
      rec.queuedWeapon = wanted;
    }

    this.doWeaponSwitch(rec);
  }

  private fireWeapon(rec: TeeRecord, input: PlayerInput, events: WorldEvent[], stamp = this.tick): void {

    if ((this.fng !== null && rec.core.activeWeapon === WEAPON_LASER ? rec.fngLaserReload : rec.reloadTimer) !== 0) return;

    this.doWeaponSwitch(rec);

    const fullAuto = rec.core.activeWeapon === WEAPON_GRENADE || rec.core.activeWeapon === WEAPON_SHOTGUN || rec.core.activeWeapon === WEAPON_LASER || (rec.core.jetpack && rec.core.activeWeapon === WEAPON_GUN) || rec.frozenLastTick;

    if (!this.rules.deepfly && rec.core.activeWeapon === WEAPON_HAMMER && rec.deepFrozen) return;

    let willFire = countPresses(rec.prevInputForEdge.fire, input.fire) > 0;
    if (fullAuto && (input.fire & 1) !== 0 && rec.core.activeWeapon >= 0 && hasAmmo(rec.weapons[rec.core.activeWeapon])) {
      willFire = true;
    }
    if (!willFire) return;

    if (rec.freezeTicksLeft > 0) return;

    if (this.fng !== null && stamp - rec.fngSpawnTick < this.fng.spawnNoFireTicks) return;

    if (rec.core.activeWeapon < 0 || !hasAmmo(rec.weapons[rec.core.activeWeapon])) return;

    const dir = float32 ? normalize32(input.targetX, input.targetY) : vnormalize({ x: input.targetX, y: input.targetY });

    const shooter = this.fng !== null ? rec.core.pos : rec.entPos;
    const projStartPos = float32 ? hammerStart32(shooter, input.targetX, input.targetY) : vadd(shooter, vmul(dir, PHYSICAL_SIZE * 0.75));

    const tuning = rec.core.tuning;

    switch (rec.core.activeWeapon) {
      case WEAPON_HAMMER: {
        let hits = 0;
        if (this.fng !== null) {
          hits = this.fngHammer(rec, projStartPos, events);
          if (hits > 0) rec.reloadTimer = Math.trunc((tuning.hammerHitFireDelay * SERVER_TICK_SPEED) / 1000);
        } else if (!rec.core.hammerHitDisabled) {

          const start32 = float32 ? hammerStart32(rec.entPos, input.targetX, input.targetY) : null;
          for (const other of this.order) {
            if (other === rec || !other.alive) continue;
            if (start32 !== null) {

              if (rec.core.solo || other.core.solo || this.rules.soloServer) continue;

              const pushed = hammerHit32(start32, rec.entPos, other.entPos, other.core.vel, other.moveRestrictions, tuning.hammerStrength);
              if (pushed === null) continue;
              other.core.vel = pushed;
              unfreezeTee(other);
              events.push({ kind: "hammerHit", from: rec.core.id, to: other.core.id });
              hits++;
              continue;
            }

            if (vdistance(other.entPos, projStartPos) >= PHYSICAL_SIZE * 0.5 + PHYSICAL_SIZE) continue;

            if (rec.core.solo || other.core.solo || this.rules.soloServer) continue;

            const toTarget = vdistance(other.entPos, rec.entPos);
            const hitDir = toTarget > 0 ? vnormalize(vsub(other.entPos, rec.entPos)) : { x: 0, y: -1 };

            const strength = tuning.hammerStrength;
            let boost = vmul(vnormalize(vadd(hitDir, { x: 0, y: -1.1 })), 10.0);

            const mr = other.moveRestrictions;
            if (mr !== 0) boost = vsub(clampVel(mr, vadd(other.core.vel, boost)), other.core.vel);
            const force = vmul(vadd({ x: 0, y: -1 }, boost), strength);
            other.core.vel = clampVel(mr, vadd(other.core.vel, force));
            unfreezeTee(other);

            events.push({ kind: "hammerHit", from: rec.core.id, to: other.core.id });
            hits++;
          }
          if (hits > 0) {
            rec.reloadTimer = Math.trunc((tuning.hammerHitFireDelay * SERVER_TICK_SPEED) / 1000);
          }
        }
        events.push({ kind: "hammerFire", from: rec.core.id, hits });
        break;
      }
      case WEAPON_GUN: {
        const lifetime = Math.trunc(SERVER_TICK_SPEED * tuning.gunLifetime);
        this.spawnProjectile(WEAPON_GUN, rec.core.id, projStartPos, dir, lifetime, false, stamp);
        break;
      }
      case WEAPON_SHOTGUN: {

        this.spawnLaser(rec.core.id, WEAPON_SHOTGUN, this.fng !== null ? rec.core.pos : rec.entPos, dir, tuning.laserReach, events, stamp);
        break;
      }
      case WEAPON_GRENADE: {
        const lifetime = Math.trunc(SERVER_TICK_SPEED * tuning.grenadeLifetime);
        this.spawnProjectile(WEAPON_GRENADE, rec.core.id, projStartPos, dir, lifetime, true, stamp);
        break;
      }
      case WEAPON_LASER: {
        this.spawnLaser(rec.core.id, WEAPON_LASER, this.fng !== null ? rec.core.pos : rec.entPos, dir, tuning.laserReach, events, stamp);
        break;
      }
      case WEAPON_NINJA: {

        const F = fl;
        const tx = F(input.targetX);
        const ty = F(input.targetY);
        const divisor = F(Math.sqrt(F(F(tx * tx) + F(ty * ty))));
        if (divisor === 0) {
          rec.ninjaDirX = 0;
          rec.ninjaDirY = 0;
        } else {
          const l = F(1.0 / divisor);
          rec.ninjaDirX = F(tx * l);
          rec.ninjaDirY = F(ty * l);
        }
        rec.ninjaHit.fill(0);
        rec.ninjaMoveTime = NINJA_MOVE_TICKS;
        const vx = F(rec.core.vel.x);
        const vy = F(rec.core.vel.y);
        const speed = F(Math.sqrt(F(F(vx * vx) + F(vy * vy))));
        rec.ninjaOldVel = Math.trunc(Math.min(Math.max(speed, 0), NINJA_OLD_VEL_MAX));
        break;
      }
    }

    const slot = rec.weapons[rec.core.activeWeapon];
    if (slot.ammo > 0) slot.ammo--;

    rec.attackTick = stamp;
    if (this.fng !== null && rec.core.activeWeapon === WEAPON_LASER) {
      if (rec.fngLaserReload === 0) rec.fngLaserReload = this.fng.laserFireDelayTicks;
    } else if (rec.reloadTimer === 0 && rec.core.activeWeapon !== -1) {
      rec.reloadTimer = fireDelayTicks(rec.core.activeWeapon, tuning);
    }
  }

  private ddraceInit(core: CharacterCore): void {
    core.endlessHook = this.rules.endlessDrag;
    const off = !this.svHit;
    core.hammerHitDisabled = off;
    core.shotgunHitDisabled = off;
    core.grenadeHitDisabled = off;
    core.laserHitDisabled = off;
  }

  private respawnTee(rec: TeeRecord): void {

    this.order.splice(this.order.indexOf(rec), 1);
    this.order.unshift(rec);
    rec.core.reset();
    rec.core.pos = { ...rec.spawnPos };
    rec.prevPos = { ...rec.spawnPos };
    rec.core.activeWeapon = WEAPON_GUN;
    this.ddraceInit(rec.core);
    rec.alive = true;
    rec.weapons = defaultWeapons(this.infiniteAmmo, this.allWeapons);

    rec.resetNinja();
    rec.queuedWeapon = -1;
    rec.reloadTimer = 0;
    rec.freezeTicksLeft = 0;
    rec.frozenLastTick = false;
    rec.deepFrozen = false;
    rec.lastRefillJumps = false;
    rec.teleCheckpoint = 0;
    rec.moveRestrictions = 0;
    rec.respawnAtTick = null;
    rec.numInputs = -1;

    rec.telegun = 0;
    rec.teleGunTeleport = false;
    if (this.fng !== null) this.fngSpawn(rec);
    this.enterZone(rec, rec.spawnPos);
  }

  kill(id: number): void {
    const rec = this.tees.get(id);
    if (rec === undefined) return;
    this.die(id, rec, id, this.pendingEvents);
  }
  private readonly pendingEvents: WorldEvent[] = [];

  private die(id: number, rec: TeeRecord, by: number, events: WorldEvent[], spike = 0, frozen = false): void {
    if (!rec.alive) return;
    rec.alive = false;
    events.push(spike !== 0 ? { kind: "death", id, by, spike, frozen } : { kind: "death", id, by });
    if (this.respawnDelayTicks > 0) {
      rec.respawnAtTick = this.tick + this.respawnDelayTicks;
    }
  }

  private resetHook(rec: TeeRecord): void {
    const c = rec.core;
    c.setHookedPlayer(-1);
    c.hookState = HOOK_RETRACTED;
    c.triggeredEvents |= COREEVENT_HOOK_RETRACT;
    c.hookPos = { x: c.pos.x, y: c.pos.y };
  }

  private releaseHooked(id: number): void {
    for (const other of this.order) {
      const c = other.core;
      if (c.hookedPlayer !== id) continue;
      c.setHookedPlayer(-1);
      c.hookState = HOOK_RETRACTED;
      c.triggeredEvents |= COREEVENT_HOOK_RETRACT;
    }
  }

  private handleTile(rec: TeeRecord, index: number, events: WorldEvent[]): void {
    const col = this.collision;

    rec.moveRestrictions = col.getMoveRestrictions(rec.entPos, 18, index, col.hasDoors ? this.doorStatus(rec) : undefined);
    if (index < 0) {

      rec.lastRefillJumps = false;
      return;
    }
    const teleType = col.teleTypeAtIndex(index);
    const teleNumber = col.teleNumberAtIndex(index);
    if (teleType === TILE_TELECHECK && teleNumber !== 0) rec.teleCheckpoint = teleNumber;

    const tile = col.tiles[index];
    const ft = col.frontIndex !== undefined ? col.frontIndex[index] : 0;

    if (this.rules.resetPickups && this.onStartTile(rec, tile, ft)) this.resetPickups(rec);

    if ((tile === TILE_SOLO_ENABLE || ft === TILE_SOLO_ENABLE) && !rec.core.solo) rec.core.solo = true;
    else if ((tile === TILE_SOLO_DISABLE || ft === TILE_SOLO_DISABLE) && rec.core.solo) rec.core.solo = false;
    if ((tile === TILE_FREEZE || ft === TILE_FREEZE) && !rec.deepFrozen) {
      if (freezeTee(this.tick, rec, this.freezeSeconds)) {
        events.push({ kind: "freeze", id: rec.core.id, by: -1 });
      }
    } else if ((tile === TILE_UNFREEZE || ft === TILE_UNFREEZE) && !rec.deepFrozen) {
      unfreezeTee(rec);
    }
    if ((tile === TILE_DFREEZE || ft === TILE_DFREEZE) && !rec.deepFrozen) rec.deepFrozen = true;
    else if ((tile === TILE_DUNFREEZE || ft === TILE_DUNFREEZE) && rec.deepFrozen) rec.deepFrozen = false;

    if (tile === TILE_LFREEZE || ft === TILE_LFREEZE) rec.core.liveFrozen = true;
    else if (tile === TILE_LUNFREEZE || ft === TILE_LUNFREEZE) rec.core.liveFrozen = false;
    if (tile === TILE_EHOOK_ENABLE || ft === TILE_EHOOK_ENABLE) rec.core.endlessHook = true;
    else if (tile === TILE_EHOOK_DISABLE || ft === TILE_EHOOK_DISABLE) rec.core.endlessHook = false;

    if (tile === TILE_HIT_DISABLE || ft === TILE_HIT_DISABLE) {
      rec.core.hammerHitDisabled = true;
      rec.core.shotgunHitDisabled = true;
      rec.core.grenadeHitDisabled = true;
      rec.core.laserHitDisabled = true;
    } else if (tile === TILE_HIT_ENABLE || ft === TILE_HIT_ENABLE) {
      rec.core.hammerHitDisabled = false;
      rec.core.shotgunHitDisabled = false;
      rec.core.grenadeHitDisabled = false;
      rec.core.laserHitDisabled = false;
    }

    if ((tile === TILE_NPC_DISABLE || ft === TILE_NPC_DISABLE) && !rec.core.collisionDisabled) rec.core.collisionDisabled = true;
    else if ((tile === TILE_NPC_ENABLE || ft === TILE_NPC_ENABLE) && rec.core.collisionDisabled) rec.core.collisionDisabled = false;
    if ((tile === TILE_NPH_DISABLE || ft === TILE_NPH_DISABLE) && !rec.core.hookHitDisabled) rec.core.hookHitDisabled = true;
    else if ((tile === TILE_NPH_ENABLE || ft === TILE_NPH_ENABLE) && rec.core.hookHitDisabled) rec.core.hookHitDisabled = false;

    const core = rec.core;

    if ((tile === TILE_UNLIMITED_JUMPS_ENABLE || ft === TILE_UNLIMITED_JUMPS_ENABLE) && !core.endlessJump) core.endlessJump = true;
    else if ((tile === TILE_UNLIMITED_JUMPS_DISABLE || ft === TILE_UNLIMITED_JUMPS_DISABLE) && core.endlessJump) core.endlessJump = false;

    if (tile === TILE_WALLJUMP || ft === TILE_WALLJUMP) {
      if (core.vel.y > 0 && core.colliding !== 0 && core.leftWall) {
        core.leftWall = false;
        core.jumpedTotal = core.jumps >= 2 ? core.jumps - 2 : 0;
        core.jumped = 1;
      }
    }

    if ((tile === TILE_JETPACK_ENABLE || ft === TILE_JETPACK_ENABLE) && !core.jetpack) core.jetpack = true;
    else if ((tile === TILE_JETPACK_DISABLE || ft === TILE_JETPACK_DISABLE) && core.jetpack) core.jetpack = false;

    if (this.telegunOff >= 0) {
      const tg = rec.telegun;
      for (const [bit, on, off] of TELEGUN_TILES) {
        if ((tile === on || ft === on) && (tg & bit) === 0) rec.telegun |= bit;
        else if ((tile === off || ft === off) && (tg & bit) !== 0) rec.telegun &= ~bit;
      }
    }

    if (tile === TILE_REFILL_JUMPS || ft === TILE_REFILL_JUMPS) {
      if (!rec.lastRefillJumps) {
        core.jumpedTotal = 0;
        core.jumped = 0;
        rec.lastRefillJumps = true;
      }
    } else rec.lastRefillJumps = false;

    if (rec.core.vel.y > 0 && (rec.moveRestrictions & CANTMOVE_DOWN) !== 0) {
      rec.core.jumped = 0;
      rec.core.jumpedTotal = 0;
    }
    if (rec.moveRestrictions !== 0) rec.core.vel = clampVel(rec.moveRestrictions, rec.core.vel);

    if (this.ddTiles) this.handleSwitchTile(rec, index, events);

    const rules = this.rules;
    const oldTele = rules.oldTeleportHook || rules.oldTeleportWeapons;
    if (teleType === TILE_TELEIN || teleType === TILE_TELEINEVIL) {

      if (teleNumber === 0) return;

      if (teleType === TILE_TELEIN && oldTele) return;
      const outs = col.teleOutsFor(teleNumber);
      if (outs.length === 0) return;
      rec.core.pos = { x: outs[0].x, y: outs[0].y };

      if (teleType === TILE_TELEINEVIL) {
        if (oldTele) return;
        rec.core.vel = { x: 0, y: 0 };
        if (!rules.teleportHoldHook) {
          this.resetHook(rec);
          this.releaseHooked(rec.core.id);
        }
      } else if (!rules.teleportHoldHook) {
        this.resetHook(rec);
      }
      if (rules.teleportLoseWeapons) this.resetPickups(rec);
      return;
    }
    if (teleType === TILE_TELECHECKINEVIL || teleType === TILE_TELECHECKIN) {
      const evil = teleType === TILE_TELECHECKINEVIL;
      let dest: Vec2 | undefined;
      for (let k = rec.teleCheckpoint; k >= 1 && dest === undefined; k--) {
        const outs = col.teleCheckOutsFor(k);
        if (outs.length > 0) dest = outs[0];
      }

      rec.core.pos = dest !== undefined ? { x: dest.x, y: dest.y } : { x: rec.spawnPos.x, y: rec.spawnPos.y };
      if (evil) rec.core.vel = { x: 0, y: 0 };
      if (!rules.teleportHoldHook) {
        this.resetHook(rec);
        if (evil) this.releaseHooked(rec.core.id);
      }
    }
  }

  private onStartTile(rec: TeeRecord, tile: number, ft: number): boolean {
    if (tile === TILE_START || ft === TILE_START) return true;
    const col = this.collision;
    const p = rec.entPos;
    const off = fl(PHYSICAL_SIZE / 3);
    for (const [dx, dy] of START_PROBES) {
      const x = fl(p.x + dx * off);
      const y = fl(p.y + dy * off);
      if (col.getTileIndex(x, y) === TILE_START || col.getFrontTileIndex(x, y) === TILE_START) return true;
    }
    return false;
  }

  private resetPickups(rec: TeeRecord): void {
    for (let w = WEAPON_SHOTGUN; w < NUM_WEAPONS - 1; w++) {
      rec.weapons[w].got = false;
      if (rec.core.activeWeapon === w) rec.core.activeWeapon = WEAPON_GUN;
    }
  }

  private handleSwitchTile(rec: TeeRecord, index: number, events: WorldEvent[]): void {
    const col = this.collision;
    const type = col.getSwitchType(index);
    if (type === 0) return;
    const number = col.getSwitchNumber(index);
    const delay = col.getSwitchDelay(index);
    const team = rec.team;
    const core = rec.core;
    const notSuper = team !== TEAM_SUPER;

    const on = (): boolean => number === 0 || this.switchersOf(team).status[number] !== 0;

    if (type === TILE_SWITCHOPEN && notSuper && number > 0) {
      const sw = this.switchersOf(team);
      sw.status[number] = 1;
      sw.endTick[number] = 0;
      sw.type[number] = TILE_SWITCHOPEN;
    } else if (type === TILE_SWITCHTIMEDOPEN && notSuper && number > 0) {
      const sw = this.switchersOf(team);
      sw.status[number] = 1;
      sw.endTick[number] = this.tick + 1 + delay * SERVER_TICK_SPEED;
      sw.type[number] = TILE_SWITCHTIMEDOPEN;
    } else if (type === TILE_SWITCHTIMEDCLOSE && notSuper && number > 0) {
      const sw = this.switchersOf(team);
      sw.status[number] = 0;
      sw.endTick[number] = this.tick + 1 + delay * SERVER_TICK_SPEED;
      sw.type[number] = TILE_SWITCHTIMEDCLOSE;
    } else if (type === TILE_SWITCHCLOSE && notSuper && number > 0) {
      const sw = this.switchersOf(team);
      sw.status[number] = 0;
      sw.endTick[number] = 0;
      sw.type[number] = TILE_SWITCHCLOSE;
    } else if (type === TILE_FREEZE && notSuper) {

      if (on() && freezeTee(this.tick, rec, delay)) events.push({ kind: "freeze", id: core.id, by: -1 });
    } else if (type === TILE_DFREEZE && notSuper) {
      if (on()) rec.deepFrozen = true;
    } else if (type === TILE_DUNFREEZE && notSuper) {
      if (on()) rec.deepFrozen = false;
    } else if (type === TILE_LFREEZE && notSuper) {
      if (on()) core.liveFrozen = true;
    } else if (type === TILE_LUNFREEZE && notSuper) {
      if (on()) core.liveFrozen = false;
    } else if (type === TILE_HIT_ENABLE && delay === WEAPON_HAMMER && core.hammerHitDisabled) {
      core.hammerHitDisabled = false;
    } else if (type === TILE_HIT_DISABLE && delay === WEAPON_HAMMER && !core.hammerHitDisabled) {
      core.hammerHitDisabled = true;
    } else if (type === TILE_HIT_ENABLE && delay === WEAPON_SHOTGUN && core.shotgunHitDisabled) {
      core.shotgunHitDisabled = false;
    } else if (type === TILE_HIT_DISABLE && delay === WEAPON_SHOTGUN && !core.shotgunHitDisabled) {
      core.shotgunHitDisabled = true;
    } else if (type === TILE_HIT_ENABLE && delay === WEAPON_GRENADE && core.grenadeHitDisabled) {
      core.grenadeHitDisabled = false;
    } else if (type === TILE_HIT_DISABLE && delay === WEAPON_GRENADE && !core.grenadeHitDisabled) {
      core.grenadeHitDisabled = true;
    } else if (type === TILE_HIT_ENABLE && delay === WEAPON_LASER && core.laserHitDisabled) {
      core.laserHitDisabled = false;
    } else if (type === TILE_HIT_DISABLE && delay === WEAPON_LASER && !core.laserHitDisabled) {
      core.laserHitDisabled = true;
    } else if (type === TILE_JUMP) {

      core.jumps = delay === 255 ? -1 : delay;
    }
  }

  private expireSwitches(): void {
    for (const t of this.switchers.values()) {
      for (let n = 0; n < t.type.length; n++) {
        if (t.endTick[n] > this.tick) continue;
        if (t.type[n] === TILE_SWITCHTIMEDOPEN) {
          t.status[n] = 0;
          t.endTick[n] = 0;
          t.type[n] = TILE_SWITCHCLOSE;
        } else if (t.type[n] === TILE_SWITCHTIMEDCLOSE) {
          t.status[n] = 1;
          t.endTick[n] = 0;
          t.type[n] = TILE_SWITCHOPEN;
        }
      }
    }
  }

  private applySpeedup(rec: TeeRecord, index: number): void {
    const speed = this.collision.speedupAt(index);
    if (speed === null) return;
    if (speed.type === TILE_SPEED_BOOST) {
      this.applySpeedBoost(rec, speed);
      return;
    }
    if (speed.type !== TILE_SPEED_BOOST_OLD) return;
    const vel = rec.core.vel;
    const force = speed.force;
    let maxSpeed = speed.maxSpeed;

    const F = fl;
    if (force === 255 && maxSpeed !== 0) {
      const k = Math.trunc(maxSpeed / 5);
      vel.x = F(speed.dirX * k);
      vel.y = F(speed.dirY * k);
      return;
    }
    const mr = rec.moveRestrictions;
    if (maxSpeed > 0 && maxSpeed < 5) maxSpeed = 5;
    if (maxSpeed > 0) {

      const half = F(Math.asin(1));
      const oldAngle = (x: number, y: number): number => {
        let a: number;
        if (x > 0.0000001) a = -F(Math.atan(F(y / x)));
        else if (x < 0.0000001) a = F(F(Math.atan(F(y / x))) + F(2 * half));
        else if (y > 0.0000001) a = half;
        else a = -half;
        if (a < 0) a = F(F(4 * half) + a);
        return a;
      };
      const vx = F(vel.x);
      const vy = F(vel.y);
      const speederAngle = oldAngle(speed.dirX, speed.dirY);
      const teeAngle = oldAngle(vx, vy);

      const teeSpeed = F(Math.sqrt(vx * vx + vy * vy));
      const speedLeft = F(F(maxSpeed / 5) - F(F(Math.cos(F(speederAngle - teeAngle))) * teeSpeed));

      let add: number;
      if (Math.abs(Math.trunc(speedLeft)) > force && speedLeft > 0.0000001) add = force;
      else if (Math.abs(Math.trunc(speedLeft)) > force) add = -force;
      else add = speedLeft;
      vel.x = F(vx + F(speed.dirX * add));
      vel.y = F(vy + F(speed.dirY * add));
    } else {
      vel.x = F(F(vel.x) + F(speed.dirX * force));
      vel.y = F(F(vel.y) + F(speed.dirY * force));
    }

    if (mr !== 0) rec.core.vel = clampVel(mr, vel);
  }

  private applySpeedBoost(rec: TeeRecord, speed: { force: number; maxSpeed: number; dirX: number; dirY: number }): void {
    const maxSpeedScale = 5;
    let maxSpeed = speed.maxSpeed;
    if (maxSpeed === 0) {
      const t = rec.core.tuning;
      const rampSpeed = t.velrampRange / (50 * Math.log(Math.max(t.velrampCurvature, 1.01)));
      maxSpeed = Math.trunc(Math.max(rampSpeed, t.velrampStart / 50) * maxSpeedScale);
    }
    const vel = rec.core.vel;

    const F = fl;
    const vx = F(vel.x);
    const vy = F(vel.y);
    const directional = F(F(speed.dirX * vx) + F(speed.dirY * vy));
    const tempMaxSpeed = F(maxSpeed / maxSpeedScale);
    const add = F(directional + speed.force) > tempMaxSpeed ? F(tempMaxSpeed - directional) : speed.force;
    const next = { x: F(vx + F(speed.dirX * add)), y: F(vy + F(speed.dirY * add)) };
    rec.core.vel = clampVel(rec.moveRestrictions, next);
  }

  private handleTiles(rec: TeeRecord, events: WorldEvent[]): void {
    const pos = rec.entPos;
    const off = PHYSICAL_SIZE / 3;

    const deathHit =
      this.collision.deathPossiblyNear(pos) &&
      (this.collision.isDeath(pos.x + off, pos.y - off) ||
        this.collision.isDeath(pos.x + off, pos.y + off) ||
        this.collision.isDeath(pos.x - off, pos.y - off) ||
        this.collision.isDeath(pos.x - off, pos.y + off));

    const centre = this.collision.getTileIndex(pos.x, pos.y);
    const frontCentre = this.collision.getFrontTileIndex(pos.x, pos.y);
    rec.core.isInFreeze = deathHit || centre === TILE_FREEZE || centre === TILE_DFREEZE || centre === TILE_LFREEZE || centre === TILE_DEATH ||
      frontCentre === TILE_FREEZE || frontCentre === TILE_DFREEZE || frontCentre === TILE_LFREEZE || frontCentre === TILE_DEATH;

    if (deathHit && this.fng !== null && this.collision.fng) {

      const col = this.collision;
      const touched = (1 << col.spikeAt(pos.x + off, pos.y - off)) | (1 << col.spikeAt(pos.x + off, pos.y + off)) | (1 << col.spikeAt(pos.x - off, pos.y - off)) | (1 << col.spikeAt(pos.x - off, pos.y + off));
      if ((touched & ~1) !== 0) {
        this.fngSpikeDeath(rec, touched, events);
        return;
      }
    }
    if (deathHit || isGameLayerClipped(pos, this.collision)) {
      this.die(rec.core.id, rec, -1, events);
      return;
    }

    const currentIndex = this.collision.getMapIndex(pos);
    if (currentIndex >= 0) this.applySpeedup(rec, currentIndex);

    const indices = this.collision.getMapIndices(rec.prevPos, pos, this.tileIndices);
    if (indices.length > 0) {
      for (let i = 0; i < indices.length; i++) {
        this.handleTile(rec, indices[i], events);
        if (!rec.alive) return;
      }
    } else {
      this.handleTile(rec, currentIndex, events);
    }
  }

  private tickPickups(events: WorldEvent[]): void {
    const map = pickupsOf(this.collision);
    if (map.list.length === 0) return;
    const near = this.pickupScratch;
    const clock = this.clockFull ? this.clock : null;
    const sliders = clock === null ? null : clock.pickupSliders;
    const moving = sliders !== null && sliders.size > 0;
    const e = moving ? Light.evalAt(this.tick + (this.clockBase ?? (clock as Clockwork).base)) : 0;
    for (const rec of this.order) {
      if (!rec.alive) continue;
      map.within(rec.core.pos.x, rec.core.pos.y, PICKUP_REACH, near, moving);
      if (moving) {
        const ex = F32(rec.entPos.x);
        const ey = F32(rec.entPos.y);
        for (const [id, s] of sliders as ReadonlyMap<number, Slider>) {
          if (!(vlength32(F32(ex - s.x(this.collision, e)), F32(ey - s.y(this.collision, e))) < PICKUP_REACH)) continue;

          const p = map.list[id];
          let at = near.length;
          near.push(p);
          while (at > 0 && near[at - 1].id < p.id) {
            near[at] = near[at - 1];
            at--;
          }
          near[at] = p;
        }
      }
      for (let i = 0; i < near.length; i++) {
        const p = near[i];

        if (p.layer === 2 && p.number > 0 && !this.switchActive(rec.team, p.number)) continue;
        this.takePickup(rec, p, events);
      }
    }
  }

  private takePickup(rec: TeeRecord, pickup: Pickup, events: WorldEvent[]): void {
    const weapons = rec.weapons;
    const core = rec.core;
    switch (pickup.tile) {
      case TILE_ENTITY_HEALTH_1:

        if (freezeTee(this.tick, rec, this.freezeSeconds)) events.push({ kind: "freeze", id: core.id, by: -1 });
        break;
      case TILE_ENTITY_ARMOR_1: {

        let took = false;
        for (let w = WEAPON_SHOTGUN; w < NUM_WEAPONS; w++) {
          if (weapons[w].got) {
            weapons[w].got = false;
            weapons[w].ammo = 0;
            took = true;
          }
        }
        this.shieldNinja(rec);
        if (took) rec.lastWeapon = WEAPON_GUN;
        if (core.activeWeapon >= WEAPON_SHOTGUN) core.activeWeapon = WEAPON_HAMMER;
        break;
      }
      case TILE_ENTITY_ARMOR_SHOTGUN:
        this.takeShield(rec, WEAPON_SHOTGUN);
        break;
      case TILE_ENTITY_ARMOR_GRENADE:
        this.takeShield(rec, WEAPON_GRENADE);
        break;
      case TILE_ENTITY_ARMOR_NINJA:

        this.shieldNinja(rec);
        break;
      case TILE_ENTITY_ARMOR_LASER:
        this.takeShield(rec, WEAPON_LASER);
        break;
      case TILE_ENTITY_WEAPON_SHOTGUN:
        this.takeWeapon(rec, WEAPON_SHOTGUN);
        break;
      case TILE_ENTITY_WEAPON_GRENADE:
        this.takeWeapon(rec, WEAPON_GRENADE);
        break;
      case TILE_ENTITY_WEAPON_LASER:
        this.takeWeapon(rec, WEAPON_LASER);
        break;
      case TILE_ENTITY_POWERUP_NINJA:

        this.giveNinja(rec);
        break;
    }
  }

  private takeShield(rec: TeeRecord, weapon: number): void {
    const slot = rec.weapons[weapon];
    if (slot.got) {
      slot.got = false;
      slot.ammo = 0;
      rec.lastWeapon = WEAPON_GUN;
    }
    if (rec.core.activeWeapon === weapon) rec.core.activeWeapon = WEAPON_HAMMER;
  }

  private takeWeapon(rec: TeeRecord, weapon: number): void {
    const slot = rec.weapons[weapon];
    if (!slot.got || slot.ammo !== -1) {
      slot.ammo = -1;
      slot.got = true;
    }
  }

  private handleJetpack(rec: TeeRecord, input: PlayerInput): void {
    const core = rec.core;
    if (!core.jetpack || core.activeWeapon < 0) return;
    const slot = rec.weapons[core.activeWeapon];
    const fullAuto = core.activeWeapon === WEAPON_GRENADE || core.activeWeapon === WEAPON_SHOTGUN || core.activeWeapon === WEAPON_LASER || core.activeWeapon === WEAPON_GUN;
    let willFire = countPresses(rec.prevInputForEdge.fire, input.fire) > 0;
    if (fullAuto && (input.fire & 1) !== 0 && hasAmmo(slot)) willFire = true;
    if (!willFire) return;
    if (!hasAmmo(slot) || rec.freezeTicksLeft > 0) return;
    if (core.activeWeapon !== WEAPON_GUN) return;
    if (float32) {

      const tx = F32(input.targetX);
      const ty = F32(input.targetY);
      const divisor = F32(Math.sqrt(F32(F32(tx * tx) + F32(ty * ty))));
      let dx = 0;
      let dy = 0;
      if (divisor !== 0) {
        const l = F32(1.0 / divisor);
        dx = F32(tx * l);
        dy = F32(ty * l);
      }
      const push = F32(F32(F32(core.tuning.jetpackStrength) / 100.0) / F32(6.11));
      core.vel = clampVel(rec.moveRestrictions, { x: F32(F32(core.vel.x) + F32(-dx * push)), y: F32(F32(core.vel.y) + F32(-dy * push)) });
      return;
    }
    const dir = vnormalize({ x: input.targetX, y: input.targetY });
    const push = core.tuning.jetpackStrength / 100.0 / 6.11;
    core.vel = clampVel(rec.moveRestrictions, { x: core.vel.x + dir.x * -1.0 * push, y: core.vel.y + dir.y * -1.0 * push });
  }

  private giveNinja(rec: TeeRecord): void {
    const core = rec.core;
    rec.ninjaActivationTick = this.tick;
    rec.weapons[WEAPON_NINJA].got = true;
    rec.weapons[WEAPON_NINJA].ammo = -1;
    if (core.activeWeapon !== WEAPON_NINJA) rec.lastWeapon = core.activeWeapon;
    core.activeWeapon = WEAPON_NINJA;
  }

  private removeNinja(rec: TeeRecord): void {
    rec.ninjaDirX = 0;
    rec.ninjaDirY = 0;
    rec.ninjaActivationTick = 0;
    rec.ninjaMoveTime = 0;
    rec.ninjaOldVel = 0;
    rec.weapons[WEAPON_NINJA].got = false;
    rec.weapons[WEAPON_NINJA].ammo = 0;
    rec.core.activeWeapon = rec.lastWeapon;
    this.setWeapon(rec, rec.core.activeWeapon);
  }

  private shieldNinja(rec: TeeRecord): void {
    rec.ninjaDirX = 0;
    rec.ninjaDirY = 0;
    rec.ninjaActivationTick = NINJA_SHIELD_TICK;
    rec.ninjaMoveTime = 0;
  }

  private handleNinja(rec: TeeRecord): void {

    if (this.ninjaFlatOff < 0) return;
    const core = rec.core;
    if (core.activeWeapon !== WEAPON_NINJA) return;
    if (rec.ninjaActivationTick === NINJA_SHIELD_TICK || this.tick - rec.ninjaActivationTick > NINJA_DURATION_TICKS) {
      this.removeNinja(rec);
      return;
    }

    rec.ninjaMoveTime--;
    const F = fl;
    if (rec.ninjaMoveTime === 0) core.vel = { x: F(rec.ninjaDirX * rec.ninjaOldVel), y: F(rec.ninjaDirY * rec.ninjaOldVel) };
    if (rec.ninjaMoveTime <= 0) return;

    const pos = { x: core.pos.x, y: core.pos.y };
    const vel = { x: F(rec.ninjaDirX * NINJA_VELOCITY), y: F(rec.ninjaDirY * NINJA_VELOCITY) };
    NINJA_ELASTICITY.x = core.tuning.groundElasticityX;
    NINJA_ELASTICITY.y = core.tuning.groundElasticityY;
    this.collision.moveBox(pos, vel, NINJA_BOX, NINJA_ELASTICITY);
    core.pos = pos;
    core.vel = { x: 0, y: 0 };

    if (core.solo) return;
    const oldPos = rec.entPos;
    for (const other of this.order) {
      if (other === rec || !other.alive) continue;
      const dx = F(other.entPos.x - oldPos.x);
      const dy = F(other.entPos.y - oldPos.y);
      const dist = F(Math.sqrt(F(F(dx * dx) + F(dy * dy))));

      if (!(dist < NINJA_HIT_RADIUS + PHYSICAL_SIZE)) continue;

      if (other.team !== rec.team || this.rules.soloServer) continue;

      if (other.core.solo) continue;
      const id = other.core.id;
      const word = id >>> 5;
      const bit = (1 << (id & 31)) >>> 0;
      if (word < 4 && (rec.ninjaHit[word] & bit) !== 0) continue;

      if (dist > NINJA_HIT_RADIUS) continue;
      if (word < 4) rec.ninjaHit[word] |= bit;

      const v = other.core.vel;
      other.core.vel = clampVel(other.moveRestrictions, { x: F(v.x + 0), y: F(v.y + NINJA_HIT_FORCE_Y) });
    }
  }

  private tickEntities(events: WorldEvent[]): void {
    if (this.projectilesList.length > 0) {
      const nextProjectiles: Projectile[] = [];
      for (const p of this.projectilesList) {
        p.tick(this, events);
        if (!p.markedForDestroy) nextProjectiles.push(p);
      }
      this.projectilesList = nextProjectiles;
    }

    if (this.clockBullets.length > 0) this.tickBullets(this.clock as Clockwork, events);

    if (this.lasersList.length > 0) {
      const nextLasers: Laser[] = [];
      for (const l of this.lasersList) {
        l.tick(this, events);
        if (!l.markedForDestroy) nextLasers.push(l);
      }
      this.lasersList = nextLasers;
    }

    const guns = this.clockGuns.length > 0;
    if (guns) this.tickRuntime(this.clock as Clockwork, events);

    if (this.clockLights.length > 0) this.tickLights(this.clock as Clockwork, events);

    if (this.clockDraggers.length > 0) this.tickDraggers(this.clock as Clockwork, !guns);

    if (guns) this.tickGuns(this.clock as Clockwork);
  }

  private tickRuntime(clock: Clockwork, events: WorldEvent[]): void {
    const col = this.collision;
    const serverTick = this.tick + (this.clockBase ?? clock.base);
    const evalTick = serverTick % LIGHT_EVAL_TICKS === 0;
    const before = Light.evalAt(serverTick - 1);
    const keys = this.runKeys;
    const refs = this.runRefs;
    const idx = this.runIdx;
    keys.length = 0;
    refs.length = 0;
    idx.length = 0;

    const guns = this.clockGuns;
    const plasmas = this.plasmas;
    for (let k = 0; k < plasmas.length; k++) {
      const q = plasmas[k];
      keys.push((q.made * 4096 + (4095 - guns[q.gun].rank)) * 128 + q.cid);
      refs.push(k);
    }
    const draggers = this.clockDraggers;
    const nd = draggers.length;
    const byId = this.byId;
    for (let i = 0; i < byId.length; i++) {
      const rec = byId[i];
      if (rec.dragBeams === 0) continue;
      for (let j = 0; j < nd; j++) {
        if (rec.dragBeam[j] < 0) continue;
        keys.push((rec.dragBeam[j] * 4096 + (4095 - draggers[j].rank)) * 128 + rec.core.id);
        refs.push(-1 - (i * nd + j));
      }
    }
    for (let k = 0; k < keys.length; k++) idx.push(k);
    idx.sort((a, b) => keys[b] - keys[a]);
    let gone = 0;
    for (let n = 0; n < idx.length; n++) {
      const r = refs[idx[n]];
      if (r >= 0) {
        if (!this.plasmaTick(plasmas[r], events)) {
          plasmas[r].life = -1;
          gone++;
        }
        continue;
      }
      const i = Math.trunc((-1 - r) / nd);
      const j = (-1 - r) % nd;
      const rec = byId[i];
      if (rec.dragBeam[j] < 0) continue;
      const d = draggers[j];
      this.beamTick(rec, d, evalTick, d.x(col, before), d.y(col, before));
    }
    if (gone > 0) this.plasmas = plasmas.filter((q) => q.life >= 0);
  }

  private plasmaTick(q: PlasmaState, events: WorldEvent[]): boolean {
    if (q.life === 0) return false;
    const target = this.tees.get(q.cid);
    if (target === undefined || !target.alive) return false;
    q.life--;
    q.x = F32(q.x + q.vx);
    q.y = F32(q.y + q.vy);
    q.vx = F32(q.vx * PLASMA_ACCEL);
    q.vy = F32(q.vy * PLASMA_ACCEL);
    const nx = F32(q.x + q.vx);
    const ny = F32(q.y + q.vy);
    const g = this.clockGuns[q.gun];
    let alive = true;
    const hit = this.intersectCharacter32({ x: q.x, y: q.y }, { x: nx, y: ny }, 0, -1, -1, q.cid);
    if (hit !== null) {
      const rec = this.tees.get(hit.id) as TeeRecord;
      if (rec.team !== TEAM_SUPER) {
        if (g.freeze) {
          if (freezeTee(this.tick, rec, this.freezeSeconds)) events.push({ kind: "freeze", id: rec.core.id, by: -1 });
        } else unfreezeTee(rec);
        if (g.explosive) this.explosion32(q.x, q.y, q.cid, true, -1, events);
        this.plasmaHits++;
        alive = false;
      }
    }
    if (draggerBlocked(this.collision, q.x, q.y, nx, ny, false)) {
      if (g.explosive) this.explosion32(q.x, q.y, q.cid, true, -1, events);
      this.plasmaWalls++;
      alive = false;
    }
    return alive;
  }

  private tickGuns(clock: Clockwork): void {
    const e = Light.evalAt(this.tick + (this.clockBase ?? clock.base));
    const guns = this.clockGuns;
    for (let k = guns.length - 1; k >= 0; k--) this.gunFire(guns[k], e);
  }

  private gunFire(g: Gun, e: number): void {
    const col = this.collision;
    const gx = g.x(col, e);
    const gy = g.y(col, e);
    const byId = this.byId;
    const n = byId.length;
    if (this.gunTargets.length < n) this.gunTargets = new Uint8Array(2 * n);
    const targets = this.gunTargets;
    targets.fill(0, 0, n);
    const teams = this.gunTeams;
    const minDist = this.gunMinDist;
    const closest = this.gunClosest;
    teams.length = 0;
    minDist.length = 0;
    closest.length = 0;
    const solo = this.rules.soloServer;
    const tick = this.tick;
    const reach = (this.clock as Clockwork).plasmaReach;
    let any = false;
    for (let o = 0; o < this.order.length; o++) {
      const rec = this.order[o];
      if (!rec.alive) continue;
      const ex = F32(rec.entPos.x);
      const ey = F32(rec.entPos.y);
      const dist = vlength32(F32(ex - gx), F32(ey - gy));
      if (!(dist < reach)) continue;
      const team = rec.team;
      if (team === TEAM_SUPER) continue;
      if (g.layer === LAYER_SWITCH && g.number > 0 && !this.switchActive(team, g.number)) continue;
      const isSolo = solo || rec.core.solo;
      const clocks = isSolo ? this.gunClocksOf(this.gunSoloFire, rec.core.id) : this.gunClocksOf(this.gunTeamFire, team);
      if (this.fireLeft(clocks[g.index]) > 0) continue;
      if (col.intersectLineFloat({ x: gx, y: gy }, { x: ex, y: ey }).collision !== 0) continue;
      if (isSolo) {
        targets[byId.indexOf(rec)] = 1;
        clocks[g.index] = tick;
        any = true;
        continue;
      }
      const distance = Math.trunc(dist);
      let t = teams.indexOf(team);
      if (t < 0) {
        t = teams.length;
        teams.push(team);
        minDist.push(0);
        closest.push(-1);
      }
      if (minDist[t] === 0 || minDist[t] > distance) {
        minDist[t] = distance;
        closest[t] = byId.indexOf(rec);
      }
    }
    for (let t = 0; t < teams.length; t++) {
      if (closest[t] < 0) continue;
      targets[closest[t]] = 1;
      this.gunClocksOf(this.gunTeamFire, teams[t])[g.index] = tick;
      any = true;
    }
    if (!any) return;
    for (let i = 0; i < n; i++) {
      if (targets[i] === 0) continue;
      const rec = byId[i];
      const dir = normalize32(F32(F32(rec.entPos.x) - gx), F32(F32(rec.entPos.y) - gy));
      this.plasmas.push({ gun: g.index, cid: rec.core.id, made: tick, x: gx, y: gy, vx: dir.x, vy: dir.y, life: PLASMA_LIFE, dirX: dir.x, dirY: dir.y });
      this.plasmaFired++;
    }
  }

  private tickDraggers(clock: Clockwork, beams = true): void {
    const col = this.collision;
    const serverTick = this.tick + (this.clockBase ?? clock.base);
    const draggers = this.clockDraggers;
    const evalTick = serverTick % LIGHT_EVAL_TICKS === 0;
    const before = Light.evalAt(serverTick - 1);
    const list = this.dragList;
    for (let i = 0; i < (beams ? this.byId.length : 0); i++) {
      const rec = this.byId[i];
      if (rec.dragBeams === 0) continue;
      list.length = 0;
      for (let j = 0; j < draggers.length; j++) if (rec.dragBeam[j] >= 0) list.push(j);
      const made = rec.dragBeam;
      list.sort((a, b) => made[b] - made[a] || a - b);
      for (let k = 0; k < list.length; k++) {
        const d = draggers[list[k]];
        this.beamTick(rec, d, evalTick, d.x(col, before), d.y(col, before));
      }
    }
    if (!evalTick) return;
    const e = serverTick / LIGHT_EVAL_TICKS;
    for (let j = draggers.length - 1; j >= 0; j--) this.draggerEval(draggers[j], e);
  }

  private beamTick(rec: TeeRecord, d: Dragger, evalTick: boolean, px: number, py: number): void {
    const j = d.index;
    if (!rec.alive || (evalTick && d.layer === LAYER_SWITCH && d.number > 0 && !this.switchActive(rec.team, d.number))) {
      this.dropBeam(rec, j);
      return;
    }
    const ex = F32(rec.entPos.x);
    const ey = F32(rec.entPos.y);
    const dist = vlength32(F32(ex - px), F32(ey - py));
    if (!(dist < (this.clock as Clockwork).draggerRelease) || draggerBlocked(this.collision, px, py, ex, ey, d.ignoreWalls)) {
      this.dropBeam(rec, j);
      return;
    }
    if (dist > DRAGGER_STILL) {
      const dir = normalize32(F32(px - ex), F32(py - ey));
      const f = fl;
      const v = rec.core.vel;
      rec.core.vel = clampVel(rec.moveRestrictions, { x: f(v.x + F32(dir.x * d.strength)), y: f(v.y + F32(dir.y * d.strength)) });
    }
  }

  private dropBeam(rec: TeeRecord, j: number): void {
    if (rec.dragBeam[j] < 0) return;
    rec.dragBeam[j] = -1;
    rec.dragBeams--;
  }

  private draggerEval(d: Dragger, e: number): void {
    const col = this.collision;
    const j = d.index;
    const px = d.x(col, e);
    const py = d.y(col, e);
    const byId = this.byId;
    const n = byId.length;
    if (this.dragIsTarget.length < n) {
      this.dragIsTarget = new Uint8Array(2 * n);
      this.dragCanStill = new Uint8Array(2 * n);
    }
    const isTarget = this.dragIsTarget;
    const canStill = this.dragCanStill;
    isTarget.fill(0, 0, n);
    canStill.fill(0, 0, n);
    const teams = this.dragTeams;
    const minDist = this.dragMinDist;
    const closest = this.dragClosest;
    teams.length = 0;
    minDist.length = 0;
    closest.length = 0;
    for (let i = 0; i < n; i++) {
      const team = byId[i].team;
      if (team !== TEAM_SUPER && !teams.includes(team)) {
        teams.push(team);
        minDist.push(0);
        closest.push(-1);
      }
    }
    const solo = this.rules.soloServer;
    const reach = (this.clock as Clockwork).draggerReach;
    for (let o = 0; o < this.order.length; o++) {
      const rec = this.order[o];
      if (!rec.alive) continue;
      const ex = F32(rec.entPos.x);
      const ey = F32(rec.entPos.y);
      const dist = vlength32(F32(ex - px), F32(ey - py));
      if (!(dist < reach)) continue;
      const team = rec.team;
      if (team === TEAM_SUPER) continue;
      if (d.layer === LAYER_SWITCH && d.number > 0 && !this.switchActive(team, d.number)) continue;
      if (draggerBlocked(col, px, py, ex, ey, d.ignoreWalls)) continue;
      const at = byId.indexOf(rec);
      if (solo || rec.core.solo) {
        isTarget[at] = 1;
        continue;
      }
      const distance = Math.trunc(dist);
      const t = teams.indexOf(team);
      if (minDist[t] === 0 || minDist[t] > distance) {
        minDist[t] = distance;
        closest[t] = at;
      }
      canStill[at] = 1;
    }
    for (let t = 0; t < teams.length; t++) {
      let pick = -1;
      for (let i = 0; i < n && pick < 0; i++) if (byId[i].team === teams[t] && byId[i].dragTarget[j] === 1) pick = i;
      if (pick < 0 || canStill[pick] === 0) pick = closest[t];
      for (let i = 0; i < n; i++) if (byId[i].team === teams[t]) byId[i].dragTarget[j] = i === pick ? 1 : 0;
      if (pick >= 0) isTarget[pick] = 1;
    }
    for (let i = 0; i < n; i++) {
      const rec = byId[i];

      if (rec.team === TEAM_SUPER) rec.dragTarget[j] = 0;
      if (isTarget[i] === 1 && rec.dragBeam[j] < 0) {
        rec.dragBeam[j] = this.tick;
        rec.dragBeams++;
        this.beamTick(rec, d, true, px, py);
      } else if (isTarget[i] === 0 && rec.dragBeam[j] >= 0) this.dropBeam(rec, j);
    }
  }

  private tickBullets(clock: Clockwork, events: WorldEvent[]): void {
    const col = this.collision;
    const serverTick = this.tick + (this.clockBase ?? clock.base);
    if (serverTick < 1) return;
    const order = this.order;
    const bullets = this.clockBullets;
    for (let j = bullets.length - 1; j >= 0; j--) {
      const b = bullets[j];
      const row = b.rowOf(col, serverTick);
      if (b.explosive) {
        this.explodingBullet(b, row, events);
        continue;
      }
      const cx = b.curXAt(row);
      const cy = b.curYAt(row);
      let victims = 0;
      for (let i = 0; i < order.length; i++) {
        const rec = order[i];
        if (!rec.alive) continue;
        const dx = F32(F32(rec.entPos.x) - cx);
        const dy = F32(F32(rec.entPos.y) - cy);
        if (Math.abs(dx) < BULLET_REACH && Math.abs(dy) < BULLET_REACH && vlength32(dx, dy) < BULLET_REACH) victims++;
      }
      if (victims === 0) continue;
      let enter = b.hitAt(row);
      if (!enter && this.svHit) enter = this.intersectCharacter32({ x: b.prevXAt(row), y: b.prevYAt(row) }, { x: cx, y: cy }, 1.0, -1, -1, -1) !== null;
      if (!enter) continue;
      for (let i = 0; i < order.length; i++) {
        const rec = order[i];
        if (!rec.alive) continue;
        const dx = F32(F32(rec.entPos.x) - cx);
        const dy = F32(F32(rec.entPos.y) - cy);
        if (!(vlength32(dx, dy) < BULLET_REACH)) continue;
        if (b.layer === LAYER_SWITCH && !(b.number > 0 && this.switchActive(rec.team, b.number))) continue;
        if (freezeTee(this.tick, rec, this.freezeSeconds)) events.push({ kind: "freeze", id: rec.core.id, by: -1 });
      }
    }
  }

  private explodingBullet(b: CrazyBullet, row: number, events: WorldEvent[]): void {
    const order = this.order;
    const cx = b.curXAt(row);
    const cy = b.curYAt(row);
    const px = b.prevXAt(row);
    const py = b.prevYAt(row);

    const far = 164 + vlength32(F32(cx - px), F32(cy - py)) + 2;
    let near = false;
    for (let i = 0; i < order.length && !near; i++) {
      const rec = order[i];
      if (rec.alive && Math.abs(rec.entPos.x - cx) < far && Math.abs(rec.entPos.y - cy) < far) near = true;
    }
    if (!near) return;
    const collide = b.collideAt(row);
    let ex = b.colXAt(row);
    let ey = b.colYAt(row);
    let target = -1;
    if (this.svHit) {
      const t = this.intersectCharacter32({ x: px, y: py }, { x: ex, y: ey }, 1.0, -1, -1, -1);
      if (t !== null) {
        target = t.id;
        ex = t.pos.x;
        ey = t.pos.y;
      }
    }
    if (target < 0 && !b.hitAt(row)) return;
    if (target < 0 || collide) {
      this.explosion32(ex, ey, -1, true, target < 0 ? -1 : this.blastTeamOf(this.tees.get(target) as TeeRecord), events);
      return;
    }
    for (let i = 0; i < order.length; i++) {
      const rec = order[i];
      if (!rec.alive) continue;
      const dx = F32(F32(rec.entPos.x) - cx);
      const dy = F32(F32(rec.entPos.y) - cy);
      if (!(vlength32(dx, dy) < BULLET_REACH)) continue;
      if (b.layer === LAYER_SWITCH && !(b.number > 0 && this.switchActive(rec.team, b.number))) continue;
      if (freezeTee(this.tick, rec, this.freezeSeconds)) events.push({ kind: "freeze", id: rec.core.id, by: -1 });
    }
  }

  private blastTeamOf(rec: TeeRecord): number {
    return this.rules.soloServer ? -2 - rec.core.id : rec.team;
  }

  explosion32(x: number, y: number, owner: number, noDamage: boolean, activatedTeam: number, events: WorldEvent[]): void {
    events.push({ kind: "explosion", pos: { x, y }, owner });
    const ox = F32(x);
    const oy = F32(y);
    const reach = F32(135 + PHYSICAL_SIZE);
    const ownerRec = owner >= 0 ? this.tees.get(owner) : undefined;
    const ownerChar = ownerRec !== undefined && ownerRec.alive ? ownerRec : undefined;
    const hits = ownerChar !== undefined ? !ownerChar.core.grenadeHitDisabled : this.svHit;
    const strength = F32(this.explosionStrength(owner));
    const used: number[] = [];
    for (let i = 0; i < this.order.length; i++) {
      const rec = this.order[i];
      if (!rec.alive) continue;
      const dx = F32(F32(rec.entPos.x) - ox);
      const dy = F32(F32(rec.entPos.y) - oy);
      const l0 = vlength32(dx, dy);
      if (!(l0 < reach)) continue;
      let fx = 0;
      let fy = 1;
      if (l0 !== 0) {
        const n = normalize32(dx, dy);
        fx = n.x;
        fy = n.y;
      }
      let c = F32(F32(l0 - 48) / F32(135 - 48));
      c = c < 0 ? 0 : c > 1 ? 1 : c;
      const dmg = F32(strength * F32(1 - c));
      if (Math.trunc(dmg) === 0) continue;
      if (!(hits || noDamage || owner === rec.core.id)) continue;
      if (owner !== -1 && this.cannotCollide(rec.core.id, owner)) continue;
      const team = this.blastTeamOf(rec);
      if (owner === -1 && activatedTeam !== -1 && team !== activatedTeam) continue;
      if (!hits || noDamage) {
        if (team === TEAM_SUPER || used.includes(team)) continue;
        used.push(team);
      }
      this.applyForce(rec.core.id, { x: F32(F32(fx * dmg) * 2), y: F32(F32(fy * dmg) * 2) });
    }
  }

  private tickLights(clock: Clockwork, events: WorldEvent[]): void {
    const col = this.collision;

    const e = this.clockFull ? Light.evalAt(this.tick + (this.clockBase ?? clock.base)) : 1;
    const order = this.order;
    const beam = this.beamScratch as Float64Array;
    const lights = this.clockLights;
    for (let j = 0; j < lights.length; j++) {
      const light = lights[j];

      const cx = light.centreX(col, e);
      const cy = light.centreY(col, e);
      const far = light.length + LIGHT_REACH + 2;
      let near = false;
      for (let i = 0; i < order.length; i++) {
        const rec = order[i];
        if (rec.alive && Math.abs(rec.entPos.x - cx) < far && Math.abs(rec.entPos.y - cy) < far) {
          near = true;
          break;
        }
      }
      if (!near) continue;
      light.beam(col, e, beam);
      const from = { x: beam[0], y: beam[1] };
      const to = { x: beam[2], y: beam[3] };
      for (let i = 0; i < order.length; i++) {
        const rec = order[i];
        if (!rec.alive) continue;
        const ip = closestPointOnLineOrNull32(from, to, rec.entPos);
        if (ip === null) break;
        const len = vlength32(F32(F32(rec.entPos.x) - ip.x), F32(F32(rec.entPos.y) - ip.y));
        if (!(len < LIGHT_REACH)) continue;
        if (light.layer === LAYER_SWITCH && light.number > 0 && !this.switchActive(rec.team, light.number)) continue;
        if (freezeTee(this.tick, rec, this.freezeSeconds)) events.push({ kind: "freeze", id: rec.core.id, by: -1 });
      }
    }
  }

  private preTick(rec: TeeRecord, doDeferred: boolean): void {
    const input = rec.input;

    let coreInput = input;

    if (rec.core.liveFrozen) {
      const live = rec.frozenInput;
      copyInput(input, live);
      live.direction = 0;
      live.jump = 0;
      coreInput = live;
    }
    if (rec.freezeTicksLeft > 0) {
      rec.freezeTicksLeft--;
      if (rec.freezeTicksLeft === 1) {
        unfreezeTee(rec);

        if (this.fng !== null) {
          rec.fngInvincible = this.fng.thawInvincibleTicks;
          rec.fngToucher = -1;
        }
      }
      const frozen = rec.frozenInput;
      copyInput(input, frozen);
      frozen.direction = 0;
      frozen.jump = 0;
      frozen.hook = 0;
      coreInput = frozen;
    }
    rec.pendingCoreInput = coreInput;

    this.enterZone(rec, rec.core.pos);

    rec.core.input = coreInput;
    rec.core.tick(true, doDeferred);
  }

  step(): WorldEvent[] {
    this.tick++;

    const events: WorldEvent[] = this.pendingEvents.length === 0 ? [] : this.pendingEvents.splice(0);
    const order = this.order;

    const byId = this.byId;
    for (let i = 0; i < byId.length; i++) {
      const rec = byId[i];
      if (!rec.alive && rec.respawnAtTick !== null && this.tick >= rec.respawnAtTick) {
        this.respawnTee(rec);
      }
    }

    for (let i = 0; i < byId.length; i++) {
      const rec = byId[i];
      rec.entPos.x = rec.core.pos.x;
      rec.entPos.y = rec.core.pos.y;
    }

    const descending = this.earlyDescending;
    for (let i = 0; i < byId.length; i++) {
      const rec = byId[descending ? byId.length - 1 - i : i];
      if (!rec.alive) continue;
      const input = rec.input;

      if (rec.numInputs < 2) rec.numInputs++;
      if (rec.numInputs > 1) {
        this.handleWeaponSwitch(rec, input);
        this.fireWeapon(rec, input, events, this.tick - 1);
      }

      copyInput(input, rec.prevInputForEdge);
    }

    this.tickEntities(events);

    if (this.pickups) this.tickPickups(events);

    const noWeakHook = this.noWeakHook;
    if (noWeakHook) {
      for (let i = 0; i < order.length; i++) {
        const rec = order[i];
        if (!rec.alive) continue;
        this.preTick(rec, false);
      }
    }
    for (let i = 0; i < order.length; i++) {
      const rec = order[i];
      if (!rec.alive) continue;
      const input = rec.input;

      if (noWeakHook) rec.core.tickDeferred();
      else this.preTick(rec, true);

      this.handleNinja(rec);
      this.handleJetpack(rec, input);
      if (this.fng !== null) {

        const reloading = (rec.core.activeWeapon === WEAPON_LASER ? rec.fngLaserReload : rec.reloadTimer) > 0;
        if (rec.reloadTimer > 0) rec.reloadTimer--;
        if (rec.fngLaserReload > 0) rec.fngLaserReload--;
        if (!reloading) this.fireWeapon(rec, input, events);
        if (rec.fngInvincible > 0) rec.fngInvincible--;
        this.fngRopeCredit(rec);
      } else if (rec.reloadTimer > 0) rec.reloadTimer--;
      else this.fireWeapon(rec, input, events);

      if (rec.core.endlessHook) rec.core.hookTick = 0;
      rec.frozenLastTick = false;
      if (rec.deepFrozen) freezeTee(this.tick, rec, this.freezeSeconds);
      applyJumpRules(rec.core);

      if (rec.core.endlessJump && rec.core.jumped > 1) rec.core.jumped = 1;

      this.handleTiles(rec, events);

      if (rec.teleGunTeleport) {
        if (rec.alive) {
          rec.core.pos = { x: rec.teleGunX, y: rec.teleGunY };
          if (!rec.teleGunBlue) rec.core.vel = { x: 0, y: 0 };
        }
        rec.teleGunTeleport = false;
        rec.teleGunBlue = false;
      }
      rec.prevPos.x = rec.core.pos.x;
      rec.prevPos.y = rec.core.pos.y;
    }

    for (let i = 0; i < order.length; i++) {
      const rec = order[i];
      if (!rec.alive) continue;
      rec.core.move();
      rec.core.quantize();
    }

    if (this.ddTiles) this.expireSwitches();

    return events;
  }
}
