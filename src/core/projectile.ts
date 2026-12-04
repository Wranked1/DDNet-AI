import type { Vec2 } from "./vmath.ts";
import { clamp, normalize32, roundToInt, roundToInt32, vadd, vdistance, vlength, vlength32, vmul, vnormalize, vsub } from "./vmath.ts";
import { float32 } from "./float.ts";
import type { Collision } from "./collision.ts";
import { SERVER_TICK_SPEED, TILE_ALLOW_BLUE_TELE_GUN, TILE_ALLOW_TELE_GUN, TILE_TELEIN, TILE_TELEINWEAPON, TUNING } from "./tuning.ts";
import type { TuningParams } from "./tuning.ts";
import type { WorldEvent } from "./types.ts";
import { WEAPON_GRENADE, WEAPON_GUN, WEAPON_LASER, WEAPON_SHOTGUN } from "./types.ts";

export interface EntityWorld {
  readonly tick: number;
  readonly collision: Collision;
  readonly svHit: boolean;
  isAlive(id: number): boolean;

  teePos(id: number): Vec2 | undefined;
  teeEntPos?(id: number): Vec2 | undefined;

  intersectCharacter(pos0: Vec2, pos1: Vec2, radius: number, excludeId: number, onlyId: number, collideWith?: number): { id: number; pos: Vec2 } | null;

  cannotCollide?(owner: number, target: number): boolean;

  telegunOf?(id: number): number;
  teleGun?(id: number, x: number, y: number, blue: boolean): void;

  findCharactersInRadius(pos: Vec2, radius: number): number[];

  applyForce(id: number, force: Vec2): void;

  setVelocity(id: number, vel: Vec2): void;
  unfreeze(id: number): void;

  hitsOthers(owner: number, weapon: number): boolean;

  explosionStrength(owner: number): number;

  readonly fng?: unknown;
  fngLaserHit?(owner: number, target: number, events: WorldEvent[]): void;
}

const STACKED_SHOTGUN_BUG_SPEED: Vec2 = { x: -2147483648.0, y: -2147483648.0 };

const F32 = Math.fround;

function calcPos(pos: Vec2, dir: Vec2, curvature: number, speed: number, time: number): Vec2 {
  if (float32) {
    const t = F32(F32(time) * F32(speed));
    return { x: F32(F32(pos.x) + F32(F32(dir.x) * t)), y: F32(F32(F32(pos.y) + F32(F32(dir.y) * t)) + F32(F32(F32(curvature) / 10000) * F32(t * t))) };
  }
  const t = time * speed;
  return { x: pos.x + dir.x * t, y: pos.y + dir.y * t + (curvature / 10000) * (t * t) };
}

function weaponCurvatureSpeed(type: number, tuning: TuningParams): { curvature: number; speed: number } {
  switch (type) {
    case WEAPON_GRENADE:
      return { curvature: tuning.grenadeCurvature, speed: tuning.grenadeSpeed };
    case WEAPON_GUN:
      return { curvature: tuning.gunCurvature, speed: tuning.gunSpeed };
    default:
      return { curvature: 0, speed: 0 };
  }
}

export function isGameLayerClipped(pos: Vec2, collision: Collision): boolean {
  const tx = Math.trunc(roundToInt(pos.x) / 32);
  const ty = Math.trunc(roundToInt(pos.y) / 32);
  return tx < -200 || tx > collision.width + 200 || ty < -200 || ty > collision.height + 200;
}

export function createExplosion(world: EntityWorld, pos: Vec2, owner: number, weapon: number, noDamage: boolean, events: WorldEvent[]): void {
  events.push({ kind: "explosion", pos: { ...pos }, owner });
  if (float32) {
    createExplosion32(world, pos, owner, noDamage);
    return;
  }

  const radius = 135.0;
  const innerRadius = 48.0;
  for (const id of world.findCharactersInRadius(pos, radius)) {
    const p = world.teeEntPos !== undefined ? world.teeEntPos(id) : world.teePos(id);
    if (!p) continue;
    const diff = vsub(p, pos);
    const len = vlength(diff);
    const forceDir = len ? vnormalize(diff) : { x: 0, y: 1 };
    const falloff = 1 - clamp((len - innerRadius) / (radius - innerRadius), 0, 1);
    const strength = world.explosionStrength(owner);
    const dmg = strength * falloff;
    if (Math.trunc(dmg) === 0) continue;

    if (world.hitsOthers(owner, WEAPON_GRENADE) || noDamage || owner === id) {
      if (owner !== -1 && owner !== id && world.cannotCollide?.(owner, id) === true) continue;
      world.applyForce(id, vmul(forceDir, dmg * 2));
    }
  }
}

function createExplosion32(world: EntityWorld, pos: Vec2, owner: number, noDamage: boolean): void {
  const radius = 135.0;
  const innerRadius = 48.0;
  const px = F32(pos.x);
  const py = F32(pos.y);
  for (const id of world.findCharactersInRadius(pos, radius)) {
    const p = world.teeEntPos !== undefined ? world.teeEntPos(id) : world.teePos(id);
    if (!p) continue;
    const dx = F32(F32(p.x) - px);
    const dy = F32(F32(p.y) - py);
    let l = vlength32(dx, dy);
    let fx = 0;
    let fy = 1;
    if (l !== 0) {
      const n = normalize32(dx, dy);
      fx = n.x;
      fy = n.y;
    }
    let c = F32(F32(l - innerRadius) / F32(radius - innerRadius));
    c = c < 0 ? 0 : c > 1 ? 1 : c;
    l = F32(1 - c);
    const strength = F32(world.explosionStrength(owner));
    const dmg = F32(strength * l);
    if (Math.trunc(dmg) === 0) continue;
    if (world.hitsOthers(owner, WEAPON_GRENADE) || noDamage || owner === id) {
      if (owner !== -1 && owner !== id && world.cannotCollide?.(owner, id) === true) continue;
      world.applyForce(id, { x: F32(F32(fx * dmg) * 2), y: F32(F32(fy * dmg) * 2) });
    }
  }
}

export type ProjectileState2 = {
  id: number; type: number; owner: number; posX: number; posY: number; dirX: number; dirY: number;
  startTick: number; lifeSpan: number; explosive: boolean; markedForDestroy: boolean;

  tuneZone?: number;
};

export type LaserState2 = {
  id: number; owner: number; type: number; posX: number; posY: number; dirX: number; dirY: number;
  energy: number; bounces: number; evalTick: number; zeroEnergyBounceInLastTick: boolean; markedForDestroy: boolean;
  tuneZone?: number;

  fromX?: number; fromY?: number;
};

export class Projectile {
  readonly id: number;
  readonly type: number;
  readonly owner: number;

  pos: Vec2;
  readonly dir: Vec2;
  startTick: number;
  readonly explosive: boolean;
  readonly vel: Vec2;
  lifeSpan: number;
  markedForDestroy = false;

  readonly tuneZone: number;
  private readonly tuning: TuningParams;

  constructor(id: number, type: number, owner: number, pos: Vec2, dir: Vec2, startTick: number, lifeSpan: number, explosive: boolean, tuneZone = 0, tuning: TuningParams = TUNING) {
    this.id = id;
    this.type = type;
    this.owner = owner;
    this.pos = { ...pos };
    this.dir = { ...dir };
    this.startTick = startTick;
    this.lifeSpan = lifeSpan;
    this.explosive = explosive;
    this.tuneZone = tuneZone;
    this.tuning = tuning;
    const { speed } = weaponCurvatureSpeed(type, tuning);
    this.vel = vmul(dir, speed);
  }

  saveState(): ProjectileState2 {
    return { id: this.id, type: this.type, owner: this.owner, posX: this.pos.x, posY: this.pos.y, dirX: this.dir.x, dirY: this.dir.y, startTick: this.startTick, lifeSpan: this.lifeSpan, explosive: this.explosive, markedForDestroy: this.markedForDestroy, tuneZone: this.tuneZone };
  }

  static fromState(world: { readonly collision: Collision }, st: ProjectileState2): Projectile {
    const zone = st.tuneZone ?? 0;
    const p = new Projectile(st.id, st.type, st.owner, { x: st.posX, y: st.posY }, { x: st.dirX, y: st.dirY }, st.startTick, st.lifeSpan, st.explosive, zone, world.collision.tuningOfZone(zone));
    p.markedForDestroy = st.markedForDestroy;
    return p;
  }

  posAtTick(tick: number): Vec2 {
    const { curvature, speed } = weaponCurvatureSpeed(this.type, this.tuning);
    const time = float32 ? F32((tick - this.startTick) / SERVER_TICK_SPEED) : (tick - this.startTick) / SERVER_TICK_SPEED;
    return calcPos(this.pos, this.dir, curvature, speed, time);
  }

  private teleGun(world: EntityWorld, colPos: Vec2, curPos: Vec2, newPos: Vec2, targetId: number, collide: boolean): void {
    if (this.owner < 0 || world.telegunOf === undefined || world.teleGun === undefined) return;
    const bits = world.telegunOf(this.owner);
    const type = this.type;
    if (!((type === WEAPON_GRENADE && (bits & 2) !== 0) || (type === WEAPON_GUN && (bits & 1) !== 0))) return;
    const col = world.collision;
    if (isGameLayerClipped(colPos, col)) return;
    const target = targetId !== -1 ? (world.teeEntPos !== undefined ? world.teeEntPos(targetId) : world.teePos(targetId)) : undefined;
    const at = target ?? colPos;
    const idx = Math.min(Math.max(Math.trunc(roundToInt32(at.x) / 32), 0), col.width - 1) + Math.min(Math.max(Math.trunc(roundToInt32(at.y) / 32), 0), col.height - 1) * col.width;
    const front = col.frontIndex !== undefined ? col.frontIndex[idx] : 0;
    const st = col.getSwitchType(idx);
    let sw = st === TILE_ALLOW_TELE_GUN;
    let blueSw = st === TILE_ALLOW_BLUE_TELE_GUN;
    if (sw || blueSw) {
      const delay = col.getSwitchDelay(idx);

      if ((delay === 1 && type !== WEAPON_GUN) || (delay === 2 && type !== WEAPON_GRENADE) || delay === 3) sw = blueSw = false;
    }
    if (!(front === TILE_ALLOW_TELE_GUN || front === TILE_ALLOW_BLUE_TELE_GUN || sw || blueSw || targetId !== -1)) return;
    const found = !collide ? nearestAirPosPlayer(col, target ?? colPos) : nearestAirPos(col, newPos, curPos);
    if (found !== null) world.teleGun(this.owner, found.x, found.y, front === TILE_ALLOW_BLUE_TELE_GUN || blueSw);
  }

  tick(world: EntityWorld, events: WorldEvent[]): void {
    const prevPos = this.posAtTick(world.tick - 1);
    const curPos = this.posAtTick(world.tick);

    const { collision, outPos, outBeforePos } = world.collision.intersectLine(prevPos, curPos);
    const collide = collision !== 0;

    let colPos = outPos;

    let targetId = -1;
    if (world.hitsOthers(this.owner, WEAPON_GRENADE)) {
      const hit = world.intersectCharacter(prevPos, outPos, 6.0, this.owner, -1, this.owner);
      if (hit) {
        targetId = hit.id;
        colPos = hit.pos;
      }
    }

    if (this.lifeSpan > -1) this.lifeSpan--;

    if (this.owner >= 0 && !world.isAlive(this.owner) && (this.type !== WEAPON_GRENADE || world.collision.rules.destroyBulletsOnDeath)) {
      this.markedForDestroy = true;
      return;
    }

    const outOfBounds = isGameLayerClipped(curPos, world.collision);
    if (targetId !== -1 || collide || outOfBounds) {
      if (this.explosive) {
        createExplosion(world, colPos, this.owner, this.type, this.owner === -1, events);
        this.teleGun(world, colPos, curPos, outBeforePos, targetId, collide);
        this.markedForDestroy = true;
        return;
      }

      if (targetId !== -1) world.applyForce(targetId, NO_FORCE);
      this.teleGun(world, colPos, curPos, outBeforePos, targetId, collide);
      this.markedForDestroy = true;
      return;
    }

    if (this.lifeSpan === -1) {
      if (this.explosive) {
        createExplosion(world, colPos, this.owner, this.type, this.owner === -1, events);
      }
      this.markedForDestroy = true;
      return;
    }

    const col = world.collision;
    const tt = col.teleType;
    const tn = col.teleNumber;
    if (tt !== undefined && tn !== undefined) {
      const f = Math.fround;
      const ddx = f(f(prevPos.x) - f(curPos.x));
      const ddy = f(f(prevPos.y) - f(curPos.y));
      const at = f(Math.sqrt(f(f(ddx * ddx) + f(ddy * ddy)))) === 0 ? curPos : prevPos;
      const nx = Math.min(Math.max(Math.trunc(Math.trunc(at.x) / 32), 0), col.width - 1);
      const ny = Math.min(Math.max(Math.trunc(Math.trunc(at.y) / 32), 0), col.height - 1);
      const idx = ny * col.width + nx;
      const z = tt[idx] === (col.rules.oldTeleportWeapons ? TILE_TELEIN : TILE_TELEINWEAPON) ? tn[idx] : 0;
      if (z !== 0) {
        const outs = col.teleOutsFor(z);
        if (outs.length > 0) {
          this.pos = { x: outs[0].x, y: outs[0].y };
          this.startTick = world.tick;
        }
      }
    }
  }
}

const TEE_BOX: Vec2 = { x: 28, y: 28 };

function nearestAirPosPlayer(col: Collision, p: Vec2): Vec2 | null {
  for (let d = 5; d >= -1; d--) {
    const at = { x: p.x, y: Math.fround(p.y - d) };
    if (!col.testBox(at, TEE_BOX)) return at;
  }
  return null;
}

function nearestAirPos(col: Collision, pos: Vec2, prev: Vec2): Vec2 | null {
  const f = Math.fround;
  let x = f(pos.x);
  let y = f(pos.y);
  for (let k = 0; k < 16 && col.isSolid(roundToInt32(x), roundToInt32(y)); k++) {
    const n = normalize32(f(f(prev.x) - x), f(f(prev.y) - y));
    x = f(x - n.x);
    y = f(y - n.y);
  }
  const rx = roundToInt32(x);
  const ry = roundToInt32(y);
  const inX = rx % 32;
  const inY = ry % 32;
  const cx = f(f(rx - inX) + 16);
  const cy = f(f(ry - inY) + 16);
  const nx = f(cx + (inX < 16 ? -2 : 1));
  const ny = f(cy + (inY < 16 ? -2 : 1));
  if (!col.testBox({ x: nx, y }, TEE_BOX)) return { x: nx, y };
  if (!col.testBox({ x, y: ny }, TEE_BOX)) return { x, y: ny };
  return col.testBox({ x: nx, y: ny }, TEE_BOX) ? null : { x: nx, y: ny };
}

const NO_FORCE: Vec2 = { x: 0, y: 0 };

function pull(to: Vec2, at: Vec2, strength: number): Vec2 {
  if (float32) {
    const n = normalize32(F32(F32(to.x) - F32(at.x)), F32(F32(to.y) - F32(at.y)));
    const s = F32(strength);
    return { x: F32(n.x * s), y: F32(n.y * s) };
  }
  return vmul(vnormalize(vsub(to, at)), strength);
}

function sameSpot(a: Vec2, b: Vec2): boolean {
  return float32 ? F32(a.x) === F32(b.x) && F32(a.y) === F32(b.y) : a.x === b.x && a.y === b.y;
}

export class Laser {
  readonly id: number;
  readonly owner: number;
  readonly type: number;
  pos: Vec2;
  dir: Vec2;

  from: Vec2;
  energy: number;
  bounces = 0;
  evalTick = 0;
  zeroEnergyBounceInLastTick = false;
  markedForDestroy = false;

  readonly tuneZone: number;
  private readonly tuning: TuningParams;

  saveState(): LaserState2 {
    return { id: this.id, owner: this.owner, type: this.type, posX: this.pos.x, posY: this.pos.y, dirX: this.dir.x, dirY: this.dir.y, energy: this.energy, bounces: this.bounces, evalTick: this.evalTick, zeroEnergyBounceInLastTick: this.zeroEnergyBounceInLastTick, markedForDestroy: this.markedForDestroy, tuneZone: this.tuneZone, fromX: this.from.x, fromY: this.from.y };
  }

  static fromState(world: { readonly collision: Collision }, st: LaserState2, tuning?: TuningParams): Laser {
    const zone = st.tuneZone ?? 0;
    const l = new Laser(st.id, st.owner, st.type, { x: st.posX, y: st.posY }, { x: st.dirX, y: st.dirY }, st.energy, zone, tuning ?? world.collision.tuningOfZone(zone));
    l.pos = { x: st.posX, y: st.posY };
    l.dir = { x: st.dirX, y: st.dirY };
    l.energy = st.energy;
    l.bounces = st.bounces;
    l.evalTick = st.evalTick;
    l.zeroEnergyBounceInLastTick = st.zeroEnergyBounceInLastTick;
    l.markedForDestroy = st.markedForDestroy;
    l.from = { x: st.fromX ?? st.posX, y: st.fromY ?? st.posY };
    return l;
  }

  constructor(id: number, owner: number, type: number, pos: Vec2, dir: Vec2, startEnergy: number, tuneZone = 0, tuning: TuningParams = TUNING) {
    this.tuneZone = tuneZone;
    this.tuning = tuning;
    this.id = id;
    this.owner = owner;
    this.type = type;
    this.pos = { ...pos };
    this.dir = { ...dir };
    this.from = { ...pos };
    this.energy = startEnergy;
  }

  private hitCharacter(world: EntityWorld, from: Vec2, to: Vec2, events: WorldEvent[]): boolean {
    const fng = this.type === WEAPON_LASER && world.fng !== undefined && world.fng !== null && world.fngLaserHit !== undefined;

    const oldLaser = world.collision.rules.oldLaser;
    const dontHitSelf = this.bounces === 0 || fng || oldLaser;
    const excludeId = dontHitSelf ? this.owner : -1;
    const onlyId = world.hitsOthers(this.owner, this.type) ? -1 : this.owner;
    const hit = world.intersectCharacter(from, to, 0, excludeId, onlyId, this.owner);
    if (!hit) return false;

    this.pos = { ...hit.pos };
    this.energy = -1;

    if (this.type === WEAPON_SHOTGUN && oldLaser) {

      const strength = this.tuning.shotgunStrength;
      const hitPos = world.teePos(hit.id);
      const ownerPos = this.owner >= 0 ? world.teePos(this.owner) : undefined;
      if (hitPos && ownerPos !== undefined) {
        if (!sameSpot(ownerPos, hitPos)) world.applyForce(hit.id, pull(ownerPos, hitPos, strength));
        else world.setVelocity(hit.id, STACKED_SHOTGUN_BUG_SPEED);
      } else if (hitPos) {
        world.applyForce(hit.id, NO_FORCE);
      }
    } else if (this.type === WEAPON_SHOTGUN) {
      const strength = this.tuning.shotgunStrength;
      const hitPos = world.teePos(hit.id);
      if (hitPos && !sameSpot(from, hitPos)) {
        world.applyForce(hit.id, pull(from, hitPos, strength));
      } else if (hitPos) {

        world.setVelocity(hit.id, STACKED_SHOTGUN_BUG_SPEED);
      }
    } else if (this.type === WEAPON_LASER) {
      if (fng) world.fngLaserHit!(this.owner, hit.id, events);
      else world.unfreeze(hit.id);
    }

    if (!fng) world.applyForce(hit.id, NO_FORCE);

    events.push({ kind: "laserHit", from: this.owner, to: hit.id, weapon: this.type });
    return true;
  }

  doBounce(world: EntityWorld, events: WorldEvent[], now: number = world.tick): void {
    this.evalTick = now;
    if (this.energy < 0) {
      this.markedForDestroy = true;
      return;
    }

    const rayStart = { ...this.pos };

    this.from = rayStart;
    const to = vadd(rayStart, vmul(this.dir, this.energy));
    const { collision, outBeforePos } = world.collision.intersectLine(rayStart, to);

    if (collision !== 0) {

      const hitTo = outBeforePos;
      if (!this.hitCharacter(world, rayStart, hitTo, events)) this.bounceAt(world.collision, rayStart, hitTo);
    } else {
      if (!this.hitCharacter(world, rayStart, to, events)) {
        this.pos = { ...to };
        this.energy = -1;
      }
    }
  }

  private bounceAt(collision: Collision, rayStart: Vec2, hitTo: Vec2): void {
    this.pos = { ...hitTo };

    const tempPos: Vec2 = { ...this.pos };
    const tempVel: Vec2 = vmul(this.dir, 4.0);
    collision.movePoint(tempPos, tempVel, 1.0, null);
    this.pos = tempPos;
    this.dir = vnormalize(tempVel);

    const dist = vdistance(rayStart, this.pos);
    if (dist === 0 && this.zeroEnergyBounceInLastTick) {
      this.energy = -1;
    } else {
      this.energy -= dist + this.tuning.laserBounceCost;
    }
    this.zeroEnergyBounceInLastTick = dist === 0;

    this.bounces++;
    if (this.bounces > this.tuning.laserBounceNum) this.energy = -1;
  }

  traceWalls(collision: Collision): void {
    if (this.energy < 0) return;
    const rayStart = { ...this.pos };
    this.from = rayStart;
    const to = vadd(rayStart, vmul(this.dir, this.energy));
    const hit = collision.intersectLine(rayStart, to);
    if (hit.collision !== 0) this.bounceAt(collision, rayStart, hit.outBeforePos);
    else {
      this.pos = { ...to };
      this.energy = -1;
    }
  }

  tick(world: EntityWorld, events: WorldEvent[]): void {
    if (this.owner >= 0 && world.collision.rules.destroyLasersOnDeath && !world.isAlive(this.owner)) this.markedForDestroy = true;
    const delayTicks = (SERVER_TICK_SPEED * this.tuning.laserBounceDelay) / 1000.0;
    if (world.tick - this.evalTick > delayTicks) {
      this.doBounce(world, events);
    }
  }
}
