import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { crc32 } from "node:zlib";
import type { Vec2 } from "../core/vmath.ts";
import { vnormalize } from "../core/vmath.ts";
import type { Collision } from "../core/collision.ts";
import type { SwitchTarget } from "../core/collision.ts";
import { freezeTicksOf } from "../core/collision.ts";
import { evolveCore, needsEvolve } from "../demo/reckoning.ts";
import type { ProjectileState, TeeState, WorldView } from "../core/types.ts";
import { CHARACTERFLAG_SOLO, CHARACTERFLAG_WEAPON_NINJA, WEAPON_GRENADE, WEAPON_GUN, WEAPON_HAMMER, WEAPON_LASER, WEAPON_NINJA, WEAPON_SHOTGUN } from "../core/types.ts";
import { PHYSICAL_SIZE, SERVER_TICK_SPEED, TUNING } from "../core/tuning.ts";
import { Projectile } from "../core/projectile.ts";
import { LASERTYPE_DRAGGER, LASERTYPE_FREEZE, LASERTYPE_GUN, LASERTYPE_PLASMA } from "../core/liveClock.ts";
import type { LiveLaser, LivePickup, LiveProjectile, LiveTee } from "../core/liveClock.ts";
import { loadMapCollision } from "../map/loadMap.ts";
import { calculateUuid, NETOBJTYPE_PROJECTILE } from "../demo/snapshot.ts";

export type SnapCharacterCore = {
  tick: number;
  x: number;
  y: number;
  vel_x: number;
  vel_y: number;
  angle: number;
  direction: number;
  jumped: number;
  hooked_player: number;
  hook_state: number;
  hook_tick: number;
  hook_x: number;
  hook_y: number;
  hook_dx: number;
  hook_dy: number;
};

export type SnapCharacter = {
  character_core: SnapCharacterCore;
  player_flags: number;
  health: number;
  armor: number;
  ammo_count: number;
  weapon: number;
  emote: number;
  attack_tick: number;
  client_id: number;
};

export type SnapDDNetCharacter = {
  m_Flags: number;
  m_FreezeEnd: number;
  m_Jumps: number;
  m_JumpedTotal?: number | null;

  m_FreezeStart?: number | null;

  m_StrongWeakID?: number | null;

  m_TeleCheckpoint?: number | null;

  m_NinjaActivationTick?: number | null;
};

export type SnapProjectile = { x: number; y: number; vel_x: number; vel_y: number; type_: number; start_tick: number };

export type SnapLaser = { x: number; y: number; from_x: number; from_y: number; start_tick: number };

export interface SnapshotSource {
  readonly AllObjCharacter: SnapCharacter[];
  getObjExDDNetCharacter(id: number): SnapDDNetCharacter | undefined;
  readonly AllProjectiles: SnapProjectile[];
  readonly AllObjLaser: SnapLaser[];

  readonly AllObjExGameInfo?: readonly { m_Flags2?: number | null }[];
}

export const GAMEINFOFLAG2_NO_WEAK_HOOK = 1 << 7;

export function decodeServerNoWeakHook(info: { m_Flags2?: number | null } | undefined): boolean | undefined {
  if (info === undefined || typeof info.m_Flags2 !== "number") return undefined;
  return (info.m_Flags2 & GAMEINFOFLAG2_NO_WEAK_HOOK) !== 0;
}

export type RawSnapItem = { readonly type_id: number; readonly id: number; readonly data: readonly number[] };

export function uuidInts(name: string): number[] {
  const h = Buffer.from(calculateUuid(name), "hex");
  return [0, 4, 8, 12].map((o) => h.readInt32BE(o));
}
const DDNET_PROJECTILE_UUID = uuidInts("ddnet-projectile@netobj.ddnet.tw");
const DDNET_LASER_UUID = uuidInts("laser@netobj.ddnet.tw");
const DDNET_PICKUP_UUID = uuidInts("pickup@netobj.ddnet.tw");

const DDNET_PLAYER_UUID = uuidInts("player@netobj.ddnet.tw");

const DDNET_SWITCH_STATE_UUID = uuidInts("switch-state@netobj.ddnet.tw");

export type LiveSwitches = { team: number; highest: number; status: Uint8Array; timers: { number: number; endTick: number }[] };

export const EXPLAYERFLAG_AFK = 1 << 0;
export const EXPLAYERFLAG_PAUSED = 1 << 1;
export const EXPLAYERFLAG_SPEC = 1 << 2;

function exTypeId(raw: readonly RawSnapItem[], uuid: readonly number[]): number {
  for (const it of raw) {
    if (it.type_id !== 0 || it.data.length < 4) continue;
    if (it.data[0] === uuid[0] && it.data[1] === uuid[1] && it.data[2] === uuid[2] && it.data[3] === uuid[3]) return it.id;
  }
  return -1;
}

const LASERTYPE_RIFLE = 0;
const LASERTYPE_SHOTGUN = 1;

const PROJECTILEFLAG_EXPLOSIVE = 1 << 2;
const PROJECTILEFLAG_NORMALIZE_VEL = 1 << 4;

export function projectileFromItem(type: number, id: number, f: ArrayLike<number>, tick: number): ProjectileState | undefined {
  let pos: Vec2;
  let dir: Vec2;
  let weapon: number;
  let startTick: number;
  let owner = -1;
  let explosive: boolean;
  if (type === NETOBJTYPE_PROJECTILE) {
    if (f.length < 6) return undefined;
    pos = { x: f[0], y: f[1] };
    dir = { x: f[2] / 100, y: f[3] / 100 };
    weapon = f[4];
    startTick = f[5];
    explosive = weapon === WEAPON_GRENADE;
  } else {
    if (f.length < 10) return undefined;
    pos = { x: f[0] / 100, y: f[1] / 100 };
    const flags = f[9];
    dir = (flags & PROJECTILEFLAG_NORMALIZE_VEL) !== 0 ? vnormalize({ x: f[2], y: f[3] }) : { x: f[2] / 1e6, y: f[3] / 1e6 };
    weapon = f[4];
    startTick = f[5];
    owner = f[6];
    explosive = (flags & PROJECTILEFLAG_EXPLOSIVE) !== 0;
  }
  const proj = new Projectile(id, weapon, owner, pos, dir, startTick, -1, explosive);
  return { id, type: weapon, owner, pos: proj.posAtTick(tick), vel: { ...proj.vel }, startTick, spawnPos: { ...pos }, dir: { ...dir } };
}

function jumpsLeftOf(jumps: number, jumped: number, jumpedTotal: number, pos: Vec2, collision: Collision): number {
  if (jumps <= 0) return 0;
  const grounded =
    collision.isSolid(pos.x + PHYSICAL_SIZE / 2, pos.y + PHYSICAL_SIZE / 2 + 5) ||
    collision.isSolid(pos.x - PHYSICAL_SIZE / 2, pos.y + PHYSICAL_SIZE / 2 + 5);
  if (grounded) return jumps;
  if (jumped & 2) return 0;
  return Math.max(0, jumps - 1 - jumpedTotal);
}

function fireDelayMs(weapon: number): number {
  switch (weapon) {
    case WEAPON_GUN:
      return TUNING.gunFireDelay;
    case WEAPON_SHOTGUN:
      return TUNING.shotgunFireDelay;
    case WEAPON_GRENADE:
      return TUNING.grenadeFireDelay;
    case WEAPON_LASER:
      return TUNING.laserFireDelay;
    default:
      return TUNING.hammerFireDelay;
  }
}

export function decodeCharacter(
  item: SnapCharacter,
  ex: SnapDDNetCharacter | undefined,
  tick: number,
  collision: Collision,
  prev: TeeState | undefined,
  hammerHit = false,
): TeeState {

  const core = needsEvolve(item.character_core, tick)
    ? evolveCore(item.character_core, item.weapon, tick, collision)
    : item.character_core;
  const pos = { x: core.x, y: core.y };

  const freezeEnd = ex?.m_FreezeEnd ?? 0;
  let freezeTicksLeft = 0;

  if (freezeEnd === -1) freezeTicksLeft = freezeTicksOf(collision);
  else if (freezeEnd > 0) freezeTicksLeft = Math.max(1, freezeEnd - tick);
  const frozen = freezeTicksLeft > 0;

  let activeWeapon = item.weapon;

  if (activeWeapon === WEAPON_NINJA && frozen && (ex === undefined || (ex.m_Flags & CHARACTERFLAG_WEAPON_NINJA) === 0)) activeWeapon = prev?.activeWeapon ?? WEAPON_GUN;

  const jumps = ex?.m_Jumps ?? 2;
  const jumpedTotalRaw = ex?.m_JumpedTotal;

  const jumpedTotal = typeof jumpedTotalRaw === "number" && jumpedTotalRaw >= 0 ? jumpedTotalRaw : 0;

  const attackWeapon = prev !== undefined && prev.attackTick === item.attack_tick && prev.attackWeapon !== undefined ? prev.attackWeapon : activeWeapon;

  return {
    id: item.client_id,
    alive: true,
    pos,
    vel: { x: core.vel_x / 256, y: core.vel_y / 256 },
    hookState: core.hook_state,
    hookPos: { x: core.hook_x, y: core.hook_y },
    hookDir: { x: core.hook_dx / 256, y: core.hook_dy / 256 },
    hookedPlayer: core.hooked_player,
    jumped: core.jumped,
    jumpsLeft: jumpsLeftOf(jumps, core.jumped, jumpedTotal, pos, collision),
    direction: core.direction,
    angle: core.angle,
    activeWeapon,
    frozen,
    freezeTicksLeft,

    deepFrozen: freezeEnd === -1,
    attackTick: item.attack_tick,

    sinceAttack: Math.max(0, tick - item.attack_tick),
    attackWeapon,
    hookTick: core.hook_tick,
    jumpedTotal: typeof jumpedTotalRaw === "number" && jumpedTotalRaw >= 0 ? jumpedTotalRaw : undefined,

    reloadTicks: Math.max(0, item.attack_tick + Math.trunc(((attackWeapon === WEAPON_HAMMER ? (hammerHit ? TUNING.hammerHitFireDelay : TUNING.hammerFireDelay) : fireDelayMs(attackWeapon)) * SERVER_TICK_SPEED) / 1000) - tick),

    frozenFor: !frozen
      ? undefined
      : typeof ex?.m_FreezeStart === "number" && ex.m_FreezeStart > 0
        ? Math.max(0, tick - ex.m_FreezeStart)
        : Math.max(0, freezeTicksOf(collision) - freezeTicksLeft),

    ninjaFor:
      typeof ex?.m_NinjaActivationTick === "number" && ex.m_NinjaActivationTick !== -1 && (ex.m_Flags & CHARACTERFLAG_WEAPON_NINJA) !== 0
        ? Math.max(0, tick - ex.m_NinjaActivationTick)
        : undefined,

    jumps,
    ddnetFlags: ex?.m_Flags,
    strongWeakId: typeof ex?.m_StrongWeakID === "number" && ex.m_StrongWeakID >= 0 ? ex.m_StrongWeakID : undefined,

    teleCheckpoint: typeof ex?.m_TeleCheckpoint === "number" && ex.m_TeleCheckpoint >= 0 ? ex.m_TeleCheckpoint : undefined,
  };
}

const HAMMER_HIT_MEMORY = Math.trunc((TUNING.hammerHitFireDelay * SERVER_TICK_SPEED) / 1000);

export class LiveWorld implements WorldView {
  collision: Collision;
  tick = 0;
  selfId = -1;
  private readonly tees = new Map<number, TeeState>();
  private projectilesList: ProjectileState[] = [];
  private lasersList: ProjectileState[] = [];

  readonly clockLasers: LiveLaser[] = [];

  readonly clockProjectiles: LiveProjectile[] = [];
  readonly clockPickups: LivePickup[] = [];
  readonly clockTees: LiveTee[] = [];

  clockOn = false;

  private readonly flagsById = new Map<number, number>();

  switches: LiveSwitches | null = null;

  private hammerHitPoints: { x: number; y: number; tick: number }[] = [];
  private readonly hitAttack = new Map<number, number>();

  serverNoWeakHook: boolean | undefined = undefined;

  constructor(collision: Collision) {
    this.collision = collision;

    collision.switchSeed = (sim) => this.seedSwitches(sim);
  }

  get noWeakHook(): boolean {
    return this.serverNoWeakHook ?? this.collision.noWeakHook;
  }

  setCollision(c: Collision): void {
    this.collision = c;
    c.switchSeed = (sim) => this.seedSwitches(sim);
  }

  noteHammerHits(points: readonly { x: number; y: number; tick: number }[]): void {
    for (const p of points) this.hammerHitPoints.push({ x: p.x, y: p.y, tick: p.tick });
    if (this.hammerHitPoints.length > 64) this.hammerHitPoints.splice(0, this.hammerHitPoints.length - 64);
  }

  private matchHammerHits(chars: readonly SnapCharacter[], tick: number): void {
    for (const [id, at] of this.hitAttack) if (at > tick || tick - at > HAMMER_HIT_MEMORY) this.hitAttack.delete(id);
    const points = this.hammerHitPoints;
    this.hammerHitPoints = [];
    if (points.length === 0) return;
    const fresh: { id: number; at: number; x: number; y: number; reach: number }[] = [];
    for (const c of chars) {
      const at = c.attack_tick;
      if (c.weapon !== WEAPON_HAMMER || at > tick || tick - at >= HAMMER_HIT_MEMORY) continue;
      if (at <= (this.tees.get(c.client_id)?.attackTick ?? -1)) continue;
      const core = needsEvolve(c.character_core, tick) ? evolveCore(c.character_core, c.weapon, tick, this.collision) : c.character_core;
      const aim = core.angle / 256;
      fresh.push({
        id: c.client_id,
        at,
        x: core.x + Math.cos(aim) * PHYSICAL_SIZE * 0.75,
        y: core.y + Math.sin(aim) * PHYSICAL_SIZE * 0.75,
        reach: PHYSICAL_SIZE + Math.hypot(core.vel_x, core.vel_y) / 256 * Math.max(1, tick - at) + 2,
      });
    }
    for (const p of points) {
      let best: (typeof fresh)[number] | undefined;
      let bestD = Infinity;
      for (const f of fresh) {
        const dt = p.tick - f.at;
        if (dt < 0 || dt > 2) continue;
        const d = Math.hypot(f.x - p.x, f.y - p.y);
        if (d <= f.reach && d < bestD) {
          best = f;
          bestD = d;
        }
      }
      if (best !== undefined) this.hitAttack.set(best.id, best.at);
    }
  }

  updateFromSnapshot(unpacker: SnapshotSource, ownId: number, gameTick?: number, raw?: readonly RawSnapItem[]): void {
    this.selfId = ownId;
    this.serverNoWeakHook = decodeServerNoWeakHook(unpacker.AllObjExGameInfo?.[0]);
    const chars = unpacker.AllObjCharacter;

    let tick = gameTick ?? this.tick + 1;
    if (gameTick === undefined) {
      for (const c of chars) if (c.character_core.tick > tick) tick = c.character_core.tick;
    }
    this.tick = tick;

    this.matchHammerHits(chars, tick);
    for (const tee of this.tees.values()) tee.alive = false;
    for (const c of chars) {
      const id = c.client_id;
      const hit = this.hitAttack.get(id) === c.attack_tick;
      this.tees.set(id, decodeCharacter(c, unpacker.getObjExDDNetCharacter(id), tick, this.collision, this.tees.get(id), hit));
    }

    this.projectilesList = [];
    const projs = unpacker.AllProjectiles;
    for (let i = 0; i < projs.length; i++) {
      const p = projs[i];
      const dir = { x: p.vel_x / 100, y: p.vel_y / 100 };
      const proj = new Projectile(i, p.type_, -1, { x: p.x, y: p.y }, dir, p.start_tick, -1, p.type_ === WEAPON_GRENADE);
      this.projectilesList.push({
        id: i,
        type: p.type_,
        owner: -1,
        pos: proj.posAtTick(tick),
        vel: { ...proj.vel },
        dir: { ...proj.dir },
        startTick: p.start_tick,
        spawnPos: { x: p.x, y: p.y },
      });
    }

    const projType = raw === undefined ? -1 : exTypeId(raw, DDNET_PROJECTILE_UUID);
    this.clockProjectiles.length = 0;
    if (raw !== undefined && projType !== -1) {
      for (const it of raw) {
        if (it.type_id !== projType) continue;
        const p = projectileFromItem(projType, this.projectilesList.length, it.data, tick);
        if (p) {
          this.projectilesList.push(p);

          if (this.clockOn) this.clockProjectiles.push({ id: it.id, x0: p.spawnPos.x, y0: p.spawnPos.y, dirX: p.dir.x, dirY: p.dir.y, startTick: p.startTick, owner: p.owner, weapon: p.type });
        }
      }
    }

    const pickupType = !this.clockOn || raw === undefined ? -1 : exTypeId(raw, DDNET_PICKUP_UUID);
    this.clockPickups.length = 0;
    if (this.clockOn && raw !== undefined && pickupType !== -1) for (const it of raw) if (it.type_id === pickupType && it.data.length >= 2) this.clockPickups.push({ x: it.data[0], y: it.data[1] });
    this.clockTees.length = 0;
    if (this.clockOn) for (const t of this.tees.values()) if (t.alive) this.clockTees.push({ id: t.id, x: t.pos.x, y: t.pos.y, solo: ((t.ddnetFlags ?? 0) & CHARACTERFLAG_SOLO) !== 0, vx: t.vel.x, vy: t.vel.y });

    this.lasersList = [];
    const lasers = unpacker.AllObjLaser;
    for (let i = 0; i < lasers.length; i++) {
      const l = lasers[i];
      this.lasersList.push({

        spawnPos: { x: l.from_x, y: l.from_y },
        dir: { x: 0, y: 0 },
        id: i,
        type: WEAPON_LASER,
        owner: -1,
        pos: { x: l.x, y: l.y },
        vel: { x: l.x - l.from_x, y: l.y - l.from_y },
        startTick: l.start_tick,
      });
    }

    const laserType = raw === undefined ? -1 : exTypeId(raw, DDNET_LASER_UUID);

    this.clockLasers.length = 0;
    if (raw !== undefined && laserType !== -1) {
      for (const it of raw) {
        if (it.type_id !== laserType || it.data.length < 6) continue;
        const d = it.data;
        const kind = d.length > 6 ? d[6] : LASERTYPE_RIFLE;

        if (this.clockOn && (kind === LASERTYPE_FREEZE || kind === LASERTYPE_DRAGGER || kind === LASERTYPE_GUN || kind === LASERTYPE_PLASMA))
          this.clockLasers.push({ toX: d[0], toY: d[1], fromX: d[2], fromY: d[3], type: kind, owner: d[5], startTick: d[4], number: d.length > 7 ? d[7] : undefined, subtype: d.length > 8 ? d[8] : undefined, id: it.id });
        this.lasersList.push({
          spawnPos: { x: d[2], y: d[3] },
          dir: { x: 0, y: 0 },
          id: it.id,
          type: kind === LASERTYPE_RIFLE ? WEAPON_LASER : kind === LASERTYPE_SHOTGUN ? WEAPON_SHOTGUN : -1,
          owner: d[5],
          pos: { x: d[0], y: d[1] },
          vel: { x: d[0] - d[2], y: d[1] - d[3] },
          startTick: d[4],
        });
      }
    }

    this.switches = null;
    if (raw !== undefined) this.readSwitchState(raw);

    this.flagsById.clear();
    const playerType = raw === undefined ? -1 : exTypeId(raw, DDNET_PLAYER_UUID);
    if (raw !== undefined && playerType !== -1) {
      for (const it of raw) {
        if (it.type_id !== playerType || it.data.length < 1) continue;
        this.flagsById.set(it.id, it.data[0]);
      }
    }
  }

  private readSwitchState(raw: readonly RawSnapItem[]): void {
    this.switches = null;
    const type = exTypeId(raw, DDNET_SWITCH_STATE_UUID);
    if (type === -1) return;
    for (const it of raw) {
      if (it.type_id !== type || it.data.length < 9) continue;
      const highest = Math.min(255, Math.max(0, it.data[0], this.collision.highestSwitchNumber));
      const status = new Uint8Array(highest + 1);
      for (let n = 0; n <= highest; n++) status[n] = n < 256 ? (it.data[1 + (n >> 5)] >>> (n & 31)) & 1 : 0;
      const timers: { number: number; endTick: number }[] = [];
      if (it.data.length >= 17) {
        for (let j = 0; j < 4; j++) {
          const number = it.data[9 + j];
          const endTick = it.data[13 + j];
          if (endTick > 0 && number >= 0 && number <= highest) timers.push({ number, endTick });
        }
      }
      this.switches = { team: it.id, highest, status, timers };
      return;
    }
  }

  seedSwitches(sim: SwitchTarget, team = 0): void {
    const sw = this.switches;
    if (sw === null) return;
    const left = new Map<number, number>();
    for (const t of sw.timers) left.set(t.number, t.endTick - this.tick);
    for (let n = 0; n <= sw.highest; n++) {
      const rest = left.get(n);

      if (rest === undefined && sim.switchActive(team, n) === (sw.status[n] === 1) && sim.switchEndTick(team, n) > sim.tick) continue;
      sim.setSwitch(team, n, sw.status[n] === 1, rest !== undefined && rest > 0 ? sim.tick + rest : 0);
    }
  }

  playerFlags(id: number): number {
    return this.flagsById.get(id) ?? 0;
  }

  serverAfk(id: number): boolean {
    return (this.playerFlags(id) & EXPLAYERFLAG_AFK) !== 0;
  }

  notPlaying(id: number): boolean {
    return (this.playerFlags(id) & (EXPLAYERFLAG_PAUSED | EXPLAYERFLAG_SPEC)) !== 0;
  }

  getTee(id: number): TeeState | undefined {
    return this.tees.get(id);
  }

  allTees(): TeeState[] {
    return Array.from(this.tees.values());
  }

  projectiles(): ProjectileState[] {
    return this.projectilesList;
  }

  applyDrag(beams: (id: number) => number[] | undefined): void {
    for (const tee of this.tees.values()) tee.dragFor = beams(tee.id);
  }

  applyPlasma(of: (id: number) => TeeState["plasmaFor"]): void {
    for (const tee of this.tees.values()) tee.plasmaFor = of(tee.id);
  }

  lasers(): ProjectileState[] {
    return this.lasersList;
  }
}

export type MapClientLike = {
  map?: { mapBuffer?: Buffer; map_name?: string; downloading?: boolean; crc?: number } | undefined;
  lastMapDetails?: { map_name: string; map_crc?: number; map_size?: number };
};

export function mapCollisionFromClient(client: MapClientLike, fallbackMapDir: string): Collision | null {
  const map = client.map;
  const rawName = map?.map_name ?? client.lastMapDetails?.map_name;
  const name = rawName ? basename(rawName) : undefined;

  if (map?.mapBuffer && map.mapBuffer.length > 0 && !map.downloading) {

    const dir = mkdtempSync(join(tmpdir(), "ddnet-ai-map-"));
    try {
      const tmp = join(dir, `${name ?? "map"}.map`);
      writeFileSync(tmp, map.mapBuffer);
      return loadMapCollision(tmp).collision;
    } catch {

    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  if (name !== undefined) {
    const path = join(fallbackMapDir, `${name}.map`);
    if (existsSync(path)) {
      try {

        const d = client.lastMapDetails;
        const named = d !== undefined && d.map_name === rawName;
        const wantSize = named ? d.map_size : undefined;
        const wantCrc = named && typeof d.map_crc === "number" ? d.map_crc : map?.crc;
        if (typeof wantSize === "number" || typeof wantCrc === "number") {
          const bytes = readFileSync(path);
          if (typeof wantSize === "number" && bytes.length !== wantSize) return null;
          if (typeof wantCrc === "number" && crc32(bytes) >>> 0 !== wantCrc >>> 0) return null;
        }
        return loadMapCollision(path).collision;
      } catch {
        return null;
      }
    }
  }
  return null;
}
