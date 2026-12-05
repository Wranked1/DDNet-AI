import type { Collision } from "./collision.ts";
import { pickupsOf } from "./collision.ts";
import { ENTITY_LASER_LONG, ENTITY_LASER_SHORT, ENTITY_OFFSET, PHYSICAL_SIZE, SERVER_TICK_SPEED, TILE_ALLOW_BLUE_TELE_GUN, TILE_ALLOW_TELE_GUN, TILE_ENTITY_WEAPON_GRENADE, TILE_JETPACK_ENABLE, TILE_NOHOOK, TILE_NOLASER, TILE_SOLID, TILE_SOLO_DISABLE, TILE_TELE_GRENADE_DISABLE, TILE_TELE_GRENADE_ENABLE, TILE_TELE_GUN_DISABLE, TILE_TELE_GUN_ENABLE, TILE_TELE_LASER_DISABLE, TILE_TELE_LASER_ENABLE, TILE_TELEIN, TILE_TELEINWEAPON } from "./tuning.ts";
import type { Vec2 } from "./vmath.ts";
import { roundToInt32 } from "./vmath.ts";

const F = Math.fround;

const PI_F = F(Math.PI);
const TWO_PI_F = F(PI_F * 2);

export const ENTITY_LASER_FAST_CCW = 12;
export const ENTITY_LASER_STOP = 15;
export const ENTITY_LASER_FAST_CW = 18;
export const ENTITY_LASER_C_SLOW = 22;
export const ENTITY_LASER_C_FAST = 24;
export const ENTITY_LASER_O_SLOW = 25;
export const ENTITY_LASER_O_FAST = 27;
export const ENTITY_PLASMAE = 29;
export const ENTITY_PLASMAF = 30;
export const ENTITY_PLASMA = 31;
export const ENTITY_PLASMAU = 32;
export const ENTITY_CRAZY_SHOTGUN_EX = 33;
export const ENTITY_CRAZY_SHOTGUN = 34;
export const ENTITY_DRAGGER_WEAK = 42;
export const ENTITY_DRAGGER_STRONG = 44;
export const ENTITY_DRAGGER_WEAK_NW = 45;
export const ENTITY_DRAGGER_STRONG_NW = 47;

const NO_F32 = new Float32Array(0);
const NO_I32 = new Int32Array(0);
const NO_U8 = new Uint8Array(0);
const TILEFLAG_XFLIP = 1;
const TILEFLAG_YFLIP = 2;
const TILEFLAG_ROTATE = 8;

export const LAYER_GAME = 0;
export const LAYER_FRONT = 1;
export const LAYER_SWITCH = 4;

const TILE_CP = 64;
const TILE_CP_F = 65;
const ROTATION_0 = 0;
const ROTATION_90 = 8;
const ROTATION_180 = 3;
const ROTATION_270 = 11;

export const LIGHT_EVAL_TICKS = Math.trunc(F(SERVER_TICK_SPEED * F(0.15)));

export const LIGHT_REACH = F(PHYSICAL_SIZE + 0);

type LightState = { x: number; y: number; r: number; cl: number; speed: number; lengthL: number; coreX: number; coreY: number };

const LIGHT_SLACK = 1024;
const LIGHT_CHECKPOINT = 65536;

export class Light {

  readonly tileX: number;
  readonly tileY: number;
  readonly layer: number;
  readonly number: number;

  readonly x0: number;
  readonly y0: number;
  readonly side: number;
  readonly length: number;
  readonly angularSpeed: number;
  readonly speed0: number;
  readonly curve0: number;

  readonly rot0: number;

  readonly steady: boolean;

  readonly onMover: boolean;

  private off = 0;
  private n = 0;

  private posX: Float32Array = NO_F32;
  private posY: Float32Array = NO_F32;
  private rot: Float32Array = NO_F32;
  private curve: Int32Array = NO_I32;
  private toX: Float32Array = NO_F32;
  private toY: Float32Array = NO_F32;

  private st: LightState;
  private stE = 0;
  private readonly checkpoints: LightState[] = [];

  constructor(tileX: number, tileY: number, layer: number, number: number, side: number, length: number, angularSpeed: number, speed: number, curve: number, col: Collision) {
    this.tileX = tileX;
    this.tileY = tileY;
    this.layer = layer;
    this.number = number;
    this.x0 = F(tileX * 32 + 16);
    this.y0 = F(tileY * 32 + 16);
    this.side = side;
    this.length = length;
    this.angularSpeed = angularSpeed;
    this.speed0 = speed;
    this.curve0 = curve;
    this.onMover = moverAt(col, this.x0, this.y0) !== null;
    this.steady = angularSpeed === 0 && speed === 0 && !this.onMover;

    this.rot0 = F(F(PI_F / 4) * side);
    this.st = { x: this.x0, y: this.y0, r: this.rot0, cl: curve, speed, lengthL: 0, coreX: 0, coreY: 0 };
    this.checkpoints.push({ ...this.st });
    this.keep(0);
  }

  static evalAt(serverTick: number): number {
    return serverTick < LIGHT_EVAL_TICKS ? 0 : Math.floor(serverTick / LIGHT_EVAL_TICKS);
  }

  beam(col: Collision, e: number, out: Float64Array): void {
    if (e === 0) {
      out[0] = out[2] = this.x0;
      out[1] = out[3] = this.y0;
      return;
    }
    const k = this.at(col, this.steady && e > 1 ? 1 : e);
    if (Number.isNaN(this.toX[k])) this.cast(col, k);
    out[0] = this.posX[k];
    out[1] = this.posY[k];
    out[2] = this.toX[k];
    out[3] = this.toY[k];
  }

  centreX(col: Collision, e: number): number {
    const k = this.at(col, this.steady && e > 1 ? 1 : e);
    return this.posX[k];
  }

  centreY(col: Collision, e: number): number {
    const k = this.at(col, this.steady && e > 1 ? 1 : e);
    return this.posY[k];
  }

  get kept(): number {
    return this.n;
  }

  prefetch(col: Collision, e: number, steps: number): boolean {
    if (this.steady) return true;
    const e0 = Math.max(0, e - LIGHT_SLACK);
    if (e0 >= this.off && e0 <= this.off + this.n - 1 + 2 * LIGHT_SLACK) return true;

    const k = Math.min(Math.floor(e0 / LIGHT_CHECKPOINT), this.checkpoints.length - 1);
    if (this.stE > e0 || this.stE < k * LIGHT_CHECKPOINT) {
      this.st = { ...this.checkpoints[k] };
      this.stE = k * LIGHT_CHECKPOINT;
    }
    for (let i = 0; i < steps && this.stE < e0; i++) this.advance(col);

    this.off = this.stE;
    this.n = 0;
    this.keep(0);
    return this.stE >= e0;
  }

  growthPeriod(): { from: number; period: number } | null {
    if (this.steady) return { from: 1, period: 1 };
    if (this.angularSpeed !== 0 || this.onMover) return null;
    let cl = this.curve0;
    let speed = this.speed0;
    let lengthL = 0;
    const seen = new Map<string, number>();

    for (let e = 0; e < 100_000; e++) {
      const key = `${cl},${speed},${lengthL}`;
      const before = seen.get(key);
      if (before !== undefined) return { from: Math.max(1, before), period: e - before };
      seen.set(key, e);
      if ((cl >= this.length && speed > 0) || (cl <= 0 && speed < 0)) speed = -speed;
      cl += speed * LIGHT_EVAL_TICKS + lengthL;
      lengthL = 0;
      if (cl > this.length) {
        lengthL = cl - this.length;
        cl = this.length;
      } else if (cl < 0) {
        lengthL = 0 + cl;
        cl = 0;
      }
    }
    return null;
  }

  private at(col: Collision, e: number): number {
    if (e < this.off || e > this.off + this.n - 1 + 2 * LIGHT_SLACK) this.seek(col, Math.max(0, e - LIGHT_SLACK));
    while (this.off + this.n <= e) {
      this.advance(col);
      this.keep(this.n);
    }

    if (this.n > 4 * LIGHT_SLACK && e === this.off + this.n - 1) this.trim();
    return e - this.off;
  }

  private trim(): void {
    const drop = this.n - LIGHT_SLACK;
    this.posX.copyWithin(0, drop, this.n);
    this.posY.copyWithin(0, drop, this.n);
    this.rot.copyWithin(0, drop, this.n);
    this.curve.copyWithin(0, drop, this.n);
    this.toX.copyWithin(0, drop, this.n);
    this.toY.copyWithin(0, drop, this.n);
    this.off += drop;
    this.n -= drop;
  }

  private seek(col: Collision, e0: number): void {
    const k = Math.min(Math.floor(e0 / LIGHT_CHECKPOINT), this.checkpoints.length - 1);
    if (this.stE > e0 || this.stE < k * LIGHT_CHECKPOINT) {
      this.st = { ...this.checkpoints[k] };
      this.stE = k * LIGHT_CHECKPOINT;
    }
    while (this.stE < e0) this.advance(col);
    this.off = e0;
    this.n = 0;
    this.keep(0);
  }

  private keep(k: number): void {
    if (k >= this.posX.length) this.grow(k + 1);
    this.posX[k] = this.st.x;
    this.posY[k] = this.st.y;
    this.rot[k] = this.st.r;
    this.curve[k] = this.st.cl;
    this.toX[k] = Number.NaN;
    this.toY[k] = Number.NaN;
    this.n = k + 1;
  }

  private advance(col: Collision): void {
    const s = this.st;

    const mover = moverAt(col, s.x, s.y);
    if (mover !== null) {
      s.coreX = mover.x;
      s.coreY = mover.y;
    }
    s.x = F(s.x + s.coreX);
    s.y = F(s.y + s.coreY);

    if (s.speed !== 0) {
      if ((s.cl >= this.length && s.speed > 0) || (s.cl <= 0 && s.speed < 0)) s.speed = -s.speed;
      s.cl += s.speed * LIGHT_EVAL_TICKS + s.lengthL;
      s.lengthL = 0;
      if (s.cl > this.length) {
        s.lengthL = s.cl - this.length;
        s.cl = this.length;
      } else if (s.cl < 0) {
        s.lengthL = 0 + s.cl;
        s.cl = 0;
      }
    }
    s.r = F(s.r + F(this.angularSpeed * LIGHT_EVAL_TICKS));
    if (s.r > TWO_PI_F) s.r = F(s.r - TWO_PI_F);
    else if (s.r < 0) s.r = F(s.r + TWO_PI_F);
    this.stE++;
    if (this.stE % LIGHT_CHECKPOINT === 0 && this.stE / LIGHT_CHECKPOINT === this.checkpoints.length) this.checkpoints.push({ ...s });
  }

  private cast(col: Collision, k: number): void {
    const r = this.rot[k];
    const sx = F(Math.sin(r));
    const sy = F(Math.cos(r));

    const len = F(Math.sqrt(F(F(sx * sx) + F(sy * sy))));
    let nx = 0;
    let ny = 0;
    if (len !== 0) {
      const l = F(1 / len);
      nx = F(sx * l);
      ny = F(sy * l);
    }
    const cl = this.curve[k];
    const px = this.posX[k];
    const py = this.posY[k];
    const ex = F(px + F(nx * cl));
    const ey = F(py + F(ny * cl));
    const to = intersectNoLaser(col, px, py, ex, ey);
    this.toX[k] = to.x;
    this.toY[k] = to.y;
  }

  private grow(n: number): void {
    let cap = Math.max(64, this.posX.length);
    while (cap < n) cap *= 2;
    const g32 = (a: Float32Array): Float32Array => {
      const b = new Float32Array(cap);
      b.set(a);
      return b;
    };
    this.posX = g32(this.posX);
    this.posY = g32(this.posY);
    this.rot = g32(this.rot);
    this.toX = g32(this.toX);
    this.toY = g32(this.toY);
    const c = new Int32Array(cap);
    c.set(this.curve);
    this.curve = c;
  }
}

function moverAt(col: Collision, x: number, y: number): { x: number; y: number } | null {
  const nx = clampInt(Math.trunc(Math.trunc(x) / 32), 0, col.width - 1);
  const ny = clampInt(Math.trunc(Math.trunc(y) / 32), 0, col.height - 1);
  const i = ny * col.width + nx;
  const t = col.tiles[i];
  if (t !== TILE_CP && t !== TILE_CP_F) return null;
  let sx = 0;
  let sy = 0;
  switch (col.tileFlags[i]) {
    case ROTATION_0:
      sy = -4;
      break;
    case ROTATION_90:
      sx = 4;
      break;
    case ROTATION_180:
      sy = 4;
      break;
    case ROTATION_270:
      sx = -4;
      break;
  }
  if (t === TILE_CP_F) {
    sx = F(sx * 4);
    sy = F(sy * 4);
  }
  return { x: sx, y: sy };
}

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function intersectNoLaser(col: Collision, x0: number, y0: number, x1: number, y1: number): { x: number; y: number } {
  const ddx = F(x0 - x1);
  const ddy = F(y0 - y1);
  const distance = F(Math.sqrt(F(F(ddx * ddx) + F(ddy * ddy))));
  const steps = Math.ceil(distance);
  const rx = F(x1 - x0);
  const ry = F(y1 - y0);
  const w = col.width;
  const h = col.height;
  const tiles = col.tiles;
  const front = col.frontIndex;
  for (let i = 0; i < steps; i++) {
    const a = F(i / distance);
    const px = F(x0 + F(rx * a));
    const py = F(y0 + F(ry * a));
    const nx = clampInt(Math.trunc(roundToInt32(px) / 32), 0, w - 1);
    const ny = clampInt(Math.trunc(roundToInt32(py) / 32), 0, h - 1);
    const idx = ny * w + nx;
    const t = tiles[idx];
    if (t === TILE_SOLID || t === TILE_NOHOOK || t === TILE_NOLASER || (front !== undefined && front[idx] === TILE_NOLASER)) return { x: px, y: py };
  }
  return { x: x1, y: y1 };
}

export const BULLET_REACH = F(PHYSICAL_SIZE + F(1.0));

export function calcPos32(px: number, py: number, dx: number, dy: number, curvature: number, speed: number, time: number): Vec2 {
  const t = F(time * speed);
  return { x: F(px + F(dx * t)), y: F(F(py + F(dy * t)) + F(F(curvature / 10000) * F(t * t))) };
}

function gameLayerClipped32(col: Collision, x: number, y: number): boolean {
  const tx = Math.trunc(roundToInt32(x) / 32);
  const ty = Math.trunc(roundToInt32(y) / 32);
  return tx < -200 || tx > col.width + 200 || ty < -200 || ty > col.height + 200;
}

type BulletState = { x: number; y: number; dx: number; dy: number; startTick: number };

const BULLET_LOOP_CAP = 200_000;

const BULLET_SLICE_DIV = 100;
const BULLET_SLACK = 4096;
const BULLET_CHECKPOINT = 65536;

export class CrazyBullet {
  readonly tileX: number;
  readonly tileY: number;
  readonly layer: number;
  readonly number: number;
  readonly flags: number;
  readonly x0: number;
  readonly y0: number;
  readonly dirX0: number;
  readonly dirY0: number;

  readonly bouncing: number;

  readonly curvature: number;
  readonly speed: number;

  readonly explosive: boolean;

  private prevX: Float32Array = NO_F32;
  private prevY: Float32Array = NO_F32;
  private curX: Float32Array = NO_F32;
  private curY: Float32Array = NO_F32;
  private hit: Uint8Array = NO_U8;
  private colX: Float32Array = NO_F32;
  private colY: Float32Array = NO_F32;
  private off = 1;
  private n = 0;

  private st: BulletState;
  private stT = 0;

  loopFrom = 0;
  loopLength = 0;

  private starts: Map<string, number> | null = new Map();

  private free = false;

  private readonly checkpoints: BulletState[] = [];

  random = false;

  constructor(tileX: number, tileY: number, layer: number, number: number, flags: number, col: Collision, explosive = false) {
    this.tileX = tileX;
    this.tileY = tileY;
    this.layer = layer;
    this.number = number;
    this.flags = flags;
    this.explosive = explosive;
    this.x0 = F(tileX * 32 + 16);
    this.y0 = F(tileY * 32 + 16);

    let dir: number;
    if (flags === 0) dir = 0;
    else if (flags === TILEFLAG_ROTATE) dir = 1;
    else if (flags === (TILEFLAG_XFLIP | TILEFLAG_YFLIP)) dir = 2;
    else dir = 3;

    const deg = F(dir * F(PI_F / 2));
    this.dirX0 = F(Math.sin(deg));
    this.dirY0 = F(Math.cos(deg));
    this.bouncing = 2 - (dir % 2);
    const tuning = col.tuningOfZone(col.tuneZoneAt({ x: this.x0, y: this.y0 }));
    this.curvature = F(tuning.shotgunCurvature);
    this.speed = F(tuning.shotgunSpeed);
    this.st = { x: this.x0, y: this.y0, dx: this.dirX0, dy: this.dirY0, startTick: 0 };
    this.checkpoints.push({ ...this.st });
    this.starts?.set(key(this.st), 0);
  }

  get kept(): number {
    return this.n;
  }

  prefetch(col: Collision, serverTick: number, steps: number): boolean {
    if (!this.free) {

      if (this.loopLength === 0 && this.starts !== null) {
        this.fill(col, Math.min(BULLET_LOOP_CAP, this.off + this.n - 1 + steps));
        if (this.loopLength === 0 && this.off + this.n - 1 < BULLET_LOOP_CAP) return false;
      }
      const t = this.fold(serverTick);
      if (this.loopLength > 0 || t < this.off + this.n) return true;

      this.free = true;
      return false;
    }
    const t = this.fold(serverTick);
    const t0 = Math.max(1, t - BULLET_SLACK);
    if (t0 >= this.off && t0 <= this.off + this.n - 1 + 2 * BULLET_SLACK) return true;
    const k = Math.min(Math.floor((t0 - 1) / BULLET_CHECKPOINT), this.checkpoints.length - 1);
    if (this.stT >= t0 || this.stT < k * BULLET_CHECKPOINT) {
      this.st = { ...this.checkpoints[k] };
      this.stT = k * BULLET_CHECKPOINT;
    }
    for (let i = 0; i < steps && this.stT < t0 - 1; i++) this.tick(col, false);

    this.off = this.stT + 1;
    this.n = 0;
    return this.stT >= t0 - 1;
  }

  get loopKnown(): boolean {
    return this.starts === null || this.free;
  }

  followLoop(col: Collision, steps: number): boolean {
    if (this.loopKnown) return true;
    this.fill(col, Math.min(BULLET_LOOP_CAP, this.off + this.n - 1 + steps));
    return this.loopKnown;
  }

  loopPeriod(col: Collision): { from: number; period: number } | null {
    this.rowOf(col, BULLET_LOOP_CAP);
    if (this.random || this.loopLength === 0) return null;
    return { from: this.loopFrom + 1, period: this.loopLength };
  }

  rowOf(col: Collision, serverTick: number): number {
    let t = this.fold(serverTick);
    if (!this.free && t >= this.off + this.n) {
      this.fill(col, Math.min(t, BULLET_LOOP_CAP));

      t = this.fold(t);
      if (this.loopLength === 0 && t > BULLET_LOOP_CAP) this.free = true;
    }
    if (this.free) {
      if (t < this.off || t > this.off + this.n - 1 + 2 * BULLET_SLACK) this.seek(col, Math.max(1, t - BULLET_SLACK));
      if (t >= this.off + this.n) this.fill(col, t);
      if (this.n > 4 * BULLET_SLACK && t === this.off + this.n - 1) this.trim();
    }
    return t - this.off;
  }

  private trim(): void {
    const drop = this.n - BULLET_SLACK;
    this.prevX.copyWithin(0, drop, this.n);
    this.prevY.copyWithin(0, drop, this.n);
    this.curX.copyWithin(0, drop, this.n);
    this.curY.copyWithin(0, drop, this.n);
    this.hit.copyWithin(0, drop, this.n);
    this.colX.copyWithin(0, drop, this.n);
    this.colY.copyWithin(0, drop, this.n);
    this.off += drop;
    this.n -= drop;
  }

  private fold(t: number): number {
    return this.loopLength > 0 && t > this.loopFrom + this.loopLength ? this.loopFrom + 1 + ((t - this.loopFrom - 1) % this.loopLength) : t;
  }

  private seek(col: Collision, t0: number): void {
    const k = Math.min(Math.floor((t0 - 1) / BULLET_CHECKPOINT), this.checkpoints.length - 1);
    if (this.stT >= t0 || this.stT < k * BULLET_CHECKPOINT) {
      this.st = { ...this.checkpoints[k] };
      this.stT = k * BULLET_CHECKPOINT;
    }
    while (this.stT < t0 - 1) this.tick(col, false);
    this.off = t0;
    this.n = 0;
  }

  prevXAt(row: number): number {
    return this.prevX[row];
  }
  prevYAt(row: number): number {
    return this.prevY[row];
  }
  curXAt(row: number): number {
    return this.curX[row];
  }
  curYAt(row: number): number {
    return this.curY[row];
  }
  hitAt(row: number): boolean {
    return this.hit[row] !== 0;
  }
  collideAt(row: number): boolean {
    return (this.hit[row] & 1) !== 0;
  }
  colXAt(row: number): number {
    return this.colX[row];
  }
  colYAt(row: number): number {
    return this.colY[row];
  }

  teleOutsAt(col: Collision, row: number): readonly Vec2[] {
    return weaponTeleOuts(col, { x: this.prevX[row], y: this.prevY[row] }, { x: this.curX[row], y: this.curY[row] });
  }

  private fill(col: Collision, upTo: number): void {
    while (this.off + this.n <= upTo) {
      if (this.tick(col, true)) return;
    }
  }

  private tick(col: Collision, keepIt: boolean): boolean {
    const s = this.st;
    const t = this.stT + 1;

    const pt = F(F(t - s.startTick - 1) / SERVER_TICK_SPEED);
    const ct = F(F(t - s.startTick) / SERVER_TICK_SPEED);
    const prev = calcPos32(s.x, s.y, s.dx, s.dy, this.curvature, this.speed, pt);
    const cur = calcPos32(s.x, s.y, s.dx, s.dy, this.curvature, this.speed, ct);

    const line = col.intersectLineFloat(prev, cur);
    const collide = line.collision !== 0;
    if (keepIt) {
      const k = this.n;
      if (k >= this.prevX.length) this.grow(k + 1);
      this.prevX[k] = prev.x;
      this.prevY[k] = prev.y;
      this.curX[k] = cur.x;
      this.curY[k] = cur.y;
      this.hit[k] = (collide ? 1 : 0) | (gameLayerClipped32(col, cur.x, cur.y) ? 2 : 0);
      this.colX[k] = line.outPos.x;
      this.colY[k] = line.outPos.y;
      this.n = k + 1;
    }
    let started = false;
    if (collide && this.bouncing !== 0) {

      s.startTick = t;
      s.x = F(line.outBeforePos.x + -F(s.dx * 4));
      s.y = F(line.outBeforePos.y + -F(s.dy * 4));
      if (this.bouncing === 1) s.dx = -s.dx;
      else if (this.bouncing === 2) s.dy = -s.dy;
      if (Math.abs(s.dx) < F(1e-6)) s.dx = 0;
      if (Math.abs(s.dy) < F(1e-6)) s.dy = 0;
      s.x = F(s.x + s.dx);
      s.y = F(s.y + s.dy);
      started = true;
    }

    const outs = weaponTeleOuts(col, prev, cur);
    if (outs.length > 0) {
      if (outs.length > 1) this.random = true;
      s.x = F(outs[0].x);
      s.y = F(outs[0].y);
      s.startTick = t;
      started = true;
    }
    this.stT = t;
    if (t % BULLET_CHECKPOINT === 0 && t / BULLET_CHECKPOINT === this.checkpoints.length) this.checkpoints.push({ ...s });
    if (started && this.starts !== null) {
      const k = key(s);
      const before = this.starts.get(k);
      if (before !== undefined) {
        this.loopFrom = before;
        this.loopLength = t - before;
        this.starts = null;
        return true;
      }
      this.starts.set(k, t);
    }
    if (t >= BULLET_LOOP_CAP) this.starts = null;
    return false;
  }

  private grow(n: number): void {
    let cap = Math.max(1024, this.prevX.length);
    while (cap < n) cap *= 2;
    const g = (a: Float32Array): Float32Array => {
      const b = new Float32Array(cap);
      b.set(a);
      return b;
    };
    this.prevX = g(this.prevX);
    this.prevY = g(this.prevY);
    this.curX = g(this.curX);
    this.curY = g(this.curY);
    this.colX = g(this.colX);
    this.colY = g(this.colY);
    const h = new Uint8Array(cap);
    h.set(this.hit);
    this.hit = h;
  }
}

const NO_TELE_OUTS: readonly Vec2[] = Object.freeze([]);
function weaponTeleOuts(col: Collision, prev: Vec2, cur: Vec2): readonly Vec2[] {
  const tt = col.teleType;
  const tn = col.teleNumber;
  if (tt === undefined || tn === undefined) return NO_TELE_OUTS;
  const ddx = F(prev.x - cur.x);
  const ddy = F(prev.y - cur.y);
  const at = F(Math.sqrt(F(F(ddx * ddx) + F(ddy * ddy)))) === 0 ? cur : prev;
  const nx = clampInt(Math.trunc(Math.trunc(at.x) / 32), 0, col.width - 1);
  const ny = clampInt(Math.trunc(Math.trunc(at.y) / 32), 0, col.height - 1);
  const idx = ny * col.width + nx;
  const z = tt[idx] === (col.rules.oldTeleportWeapons ? TILE_TELEIN : TILE_TELEINWEAPON) ? tn[idx] : 0;
  return z === 0 ? NO_TELE_OUTS : col.teleOutsFor(z);
}

function key(s: BulletState): string {
  return `${s.x},${s.y},${s.dx},${s.dy}`;
}

export const DRAGGER_RANGE = F(F(700 - PHYSICAL_SIZE) + PHYSICAL_SIZE);

export function draggerReachOf(range: number): number {
  return F(F(F(range) - PHYSICAL_SIZE) + PHYSICAL_SIZE);
}
export const DRAGGER_STILL = 28;

export const MAX_FLAT_DRAGGERS = 1024;

export const MAX_CLOCK_BULLETS = 1024;

export const MAX_CLOCK_SLIDERS = 1024;

type MoverState = { x: number; y: number; coreX: number; coreY: number };

export class Slider {
  readonly tileX: number;
  readonly tileY: number;
  readonly x0: number;
  readonly y0: number;

  readonly steady: boolean;
  private off = 0;
  private n = 0;

  private posX: Float32Array = NO_F32;
  private posY: Float32Array = NO_F32;
  private st: MoverState;
  private stE = 0;
  private readonly checkpoints: MoverState[] = [];

  constructor(tileX: number, tileY: number, col: Collision) {
    this.tileX = tileX;
    this.tileY = tileY;

    this.x0 = F(tileX * 32 + 16);
    this.y0 = F(tileY * 32 + 16);
    this.steady = moverAt(col, this.x0, this.y0) === null;
    this.st = { x: this.x0, y: this.y0, coreX: 0, coreY: 0 };
    this.checkpoints.push({ ...this.st });
    if (!this.steady) this.keep(0);
  }

  x(col: Collision, e: number): number {
    if (this.steady) return this.x0;
    const k = this.at(col, e);
    return this.posX[k];
  }

  y(col: Collision, e: number): number {
    if (this.steady) return this.y0;
    const k = this.at(col, e);
    return this.posY[k];
  }

  get kept(): number {
    return this.n;
  }

  prefetch(col: Collision, e: number, steps: number): boolean {
    if (this.steady) return true;
    const e0 = Math.max(0, e - LIGHT_SLACK);
    if (e0 >= this.off && e0 <= this.off + this.n - 1 + 2 * LIGHT_SLACK) return true;
    const k = Math.min(Math.floor(e0 / LIGHT_CHECKPOINT), this.checkpoints.length - 1);
    if (this.stE > e0 || this.stE < k * LIGHT_CHECKPOINT) {
      this.st = { ...this.checkpoints[k] };
      this.stE = k * LIGHT_CHECKPOINT;
    }
    for (let i = 0; i < steps && this.stE < e0; i++) this.advance(col);
    this.off = this.stE;
    this.n = 0;
    this.keep(0);
    return this.stE >= e0;
  }

  private at(col: Collision, e: number): number {
    if (e < this.off || e > this.off + this.n - 1 + 2 * LIGHT_SLACK) this.seek(col, Math.max(0, e - LIGHT_SLACK));
    while (this.off + this.n <= e) {
      this.advance(col);
      this.keep(this.n);
    }
    if (this.n > 4 * LIGHT_SLACK && e === this.off + this.n - 1) {
      const drop = this.n - LIGHT_SLACK;
      this.posX.copyWithin(0, drop, this.n);
      this.posY.copyWithin(0, drop, this.n);
      this.off += drop;
      this.n -= drop;
    }
    return e - this.off;
  }

  private seek(col: Collision, e0: number): void {
    const k = Math.min(Math.floor(e0 / LIGHT_CHECKPOINT), this.checkpoints.length - 1);
    if (this.stE > e0 || this.stE < k * LIGHT_CHECKPOINT) {
      this.st = { ...this.checkpoints[k] };
      this.stE = k * LIGHT_CHECKPOINT;
    }
    while (this.stE < e0) this.advance(col);
    this.off = e0;
    this.n = 0;
    this.keep(0);
  }

  private keep(k: number): void {
    if (k >= this.posX.length) {
      let cap = Math.max(64, this.posX.length);
      while (cap <= k) cap *= 2;
      const gx = new Float32Array(cap);
      gx.set(this.posX);
      this.posX = gx;
      const gy = new Float32Array(cap);
      gy.set(this.posY);
      this.posY = gy;
    }
    this.posX[k] = this.st.x;
    this.posY[k] = this.st.y;
    this.n = k + 1;
  }

  private advance(col: Collision): void {
    const s = this.st;
    const mover = moverAt(col, s.x, s.y);
    if (mover !== null) {
      s.coreX = mover.x;
      s.coreY = mover.y;
    }
    s.x = F(s.x + s.coreX);
    s.y = F(s.y + s.coreY);
    this.stE++;
    if (this.stE % LIGHT_CHECKPOINT === 0 && this.stE / LIGHT_CHECKPOINT === this.checkpoints.length) this.checkpoints.push({ ...s });
  }
}

export class Dragger extends Slider {
  readonly layer: number;
  readonly number: number;

  index = 0;

  rank = 0;

  readonly strength: number;
  readonly ignoreWalls: boolean;

  constructor(tileX: number, tileY: number, layer: number, number: number, strength: number, ignoreWalls: boolean, col: Collision) {
    super(tileX, tileY, col);
    this.layer = layer;
    this.number = number;
    this.strength = strength;
    this.ignoreWalls = ignoreWalls;
  }
}

export const PLASMA_REACH = F(F(700) + PHYSICAL_SIZE);

export const PLASMA_RATE = Math.trunc(SERVER_TICK_SPEED / 3);
export const PLASMA_MAX_RATE = SERVER_TICK_SPEED;

export const PLASMA_LIFE = Math.trunc(F(SERVER_TICK_SPEED * F(1.5)));
export const PLASMA_ACCEL = F(1.1);

export const MAX_FLAT_GUNS = 1024;
export const MAX_PLASMA_SLOTS = 32;

export class Gun extends Slider {
  readonly layer: number;
  readonly number: number;

  readonly freeze: boolean;
  readonly explosive: boolean;

  index = 0;

  rank = 0;

  constructor(tileX: number, tileY: number, layer: number, number: number, freeze: boolean, explosive: boolean, col: Collision) {
    super(tileX, tileY, col);
    this.layer = layer;
    this.number = number;
    this.freeze = freeze;
    this.explosive = explosive;
  }
}

function countEntities(col: Collision, type: Uint8Array, lo: number, hi: number, notInWall: boolean): number {
  let n = 0;
  for (let i = 0; i < type.length; i++) {
    const e = type[i] - ENTITY_OFFSET;
    if (e < lo || e > hi) continue;
    if (notInWall && (col.tiles[i] === TILE_SOLID || col.tiles[i] === TILE_NOHOOK)) continue;
    n++;
  }
  return n;
}

function hasSoloDisable(game: Uint8Array, front: Uint8Array | undefined): boolean {
  for (let i = 0; i < game.length; i++) if (game[i] === TILE_SOLO_DISABLE || (front !== undefined && front[i] === TILE_SOLO_DISABLE)) return true;
  return false;
}

function gunsOfLayer(col: Collision, type: Uint8Array, numbers: Uint8Array | undefined, layer: number, out: Gun[]): void {
  const w = col.width;
  for (let i = 0; i < type.length; i++) {
    const e = type[i] - ENTITY_OFFSET;
    if (e < ENTITY_PLASMAE || e > ENTITY_PLASMAU) continue;
    const t = col.tiles[i];
    if (t === TILE_SOLID || t === TILE_NOHOOK) continue;
    out.push(new Gun(i % w, Math.trunc(i / w), layer, numbers !== undefined ? numbers[i] : 0, e === ENTITY_PLASMAF || e === ENTITY_PLASMA, e === ENTITY_PLASMAE || e === ENTITY_PLASMA, col));
  }
}

export function draggerBlocked(col: Collision, x0: number, y0: number, x1: number, y1: number, noWalls: boolean): boolean {
  const ddx = F(x0 - x1);
  const ddy = F(y0 - y1);
  const distance = F(Math.sqrt(F(F(ddx * ddx) + F(ddy * ddy))));
  const steps = Math.ceil(distance);
  const rx = F(x1 - x0);
  const ry = F(y1 - y0);
  const w = col.width;
  const h = col.height;
  const tiles = col.tiles;
  const front = col.frontIndex;
  for (let i = 0; i < steps; i++) {
    const a = F(i / distance);
    const px = F(x0 + F(rx * a));
    const py = F(y0 + F(ry * a));
    const nx = clampInt(Math.trunc(roundToInt32(px) / 32), 0, w - 1);
    const ny = clampInt(Math.trunc(roundToInt32(py) / 32), 0, h - 1);
    const idx = ny * w + nx;
    const t = tiles[idx];
    if (front !== undefined && front[idx] === TILE_NOLASER) return true;
    if (t === TILE_NOLASER || (!noWalls && (t === TILE_SOLID || t === TILE_NOHOOK))) return true;
  }
  return false;
}

function draggersOfLayer(col: Collision, type: Uint8Array, numbers: Uint8Array | undefined, layer: number, out: Dragger[]): void {
  const w = col.width;
  for (let i = 0; i < type.length; i++) {
    const e = type[i] - ENTITY_OFFSET;
    if (e < ENTITY_DRAGGER_WEAK || e > ENTITY_DRAGGER_STRONG_NW) continue;
    const nw = e >= ENTITY_DRAGGER_WEAK_NW;
    out.push(new Dragger(i % w, Math.trunc(i / w), layer, numbers !== undefined ? numbers[i] : 0, e - (nw ? ENTITY_DRAGGER_WEAK_NW : ENTITY_DRAGGER_WEAK) + 1, nw, col));
  }
}

function lightsOfLayer(col: Collision, type: Uint8Array, numbers: Uint8Array | undefined, layer: number, out: Light[]): void {
  const w = col.width;
  const h = col.height;

  const entity = (x: number, y: number): number => (x < 0 || x >= w || y < 0 || y >= h ? 0 : type[y * w + x] - ENTITY_OFFSET);
  const DX = [0, 1, 1, 1, 0, -1, -1, -1];
  const DY = [1, 1, 0, -1, -1, -1, 0, 1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const index = type[y * w + x] - ENTITY_OFFSET;
      if (index < ENTITY_LASER_FAST_CCW || index > ENTITY_LASER_FAST_CW) continue;
      let ind = index - ENTITY_LASER_STOP;
      let m: number;
      if (ind < 0) {
        ind = -ind;
        m = 1;
      } else if (ind === 0) m = 0;
      else m = -1;
      let angular = 0;
      if (ind === 1) angular = F(PI_F / 360);
      else if (ind === 2) angular = F(PI_F / 180);
      else if (ind === 3) angular = F(PI_F / 90);
      angular = F(angular * m);
      const number = numbers !== undefined ? numbers[y * w + x] : 0;
      for (let i = 0; i < 8; i++) {
        const side = entity(x + DX[i], y + DY[i]);
        if (side < ENTITY_LASER_SHORT || side > ENTITY_LASER_LONG) continue;
        const length = 32 * 3 + 32 * (side - ENTITY_LASER_SHORT) * 3;
        const side2 = entity(x + 2 * DX[i], y + 2 * DY[i]);
        let speed = 0;
        let curve = length;
        if (side2 >= ENTITY_LASER_C_SLOW && side2 <= ENTITY_LASER_C_FAST) {
          speed = 1 + (side2 - ENTITY_LASER_C_SLOW) * 2;
          curve = length;
        } else if (side2 >= ENTITY_LASER_O_SLOW && side2 <= ENTITY_LASER_O_FAST) {
          speed = 1 + (side2 - ENTITY_LASER_O_SLOW) * 2;
          curve = 0;
        }
        out.push(new Light(x, y, layer, number, i, length, angular, speed, curve, col));
      }
    }
  }
}

export class Clockwork {
  readonly lights: readonly Light[];
  readonly bullets: readonly CrazyBullet[];

  readonly draggers: readonly Dragger[];

  readonly guns: readonly Gun[];
  readonly plasmaSlots: number;

  readonly plasmaReach: number;
  readonly plasmaRate: number;

  readonly draggerReach: number;
  readonly draggerRelease: number;

  readonly pickupSliders: ReadonlyMap<number, Slider>;

  readonly unported: ReadonlyMap<string, number>;

  readonly steady: boolean;

  base = 0;
  private readonly beamOut = new Float64Array(4);

  constructor(lights: Light[], bullets: CrazyBullet[], unported: ReadonlyMap<string, number>, draggers: Dragger[] = [], pickupSliders: ReadonlyMap<number, Slider> = new Map(), guns: Gun[] = [], plasmaRange = 700, plasmaPerSec = 3, draggerRange = 700) {
    this.lights = lights;
    this.bullets = bullets;
    this.draggers = draggers;
    this.guns = guns;
    this.plasmaReach = F(F(plasmaRange) + PHYSICAL_SIZE);
    this.draggerReach = draggerReachOf(draggerRange);
    this.draggerRelease = F(draggerRange);
    this.plasmaRate = plasmaPerSec > 0 ? Math.trunc(SERVER_TICK_SPEED / plasmaPerSec) : PLASMA_MAX_RATE;
    this.plasmaSlots = Math.min(MAX_PLASMA_SLOTS, Math.ceil((PLASMA_LIFE + 1) / this.plasmaRate) * guns.length);
    this.pickupSliders = pickupSliders;
    this.unported = unported;
    this.steady = bullets.length === 0 && draggers.length === 0 && guns.length === 0 && pickupSliders.size === 0 && lights.every((l) => l.steady);
    if (this.steady) this.base = LIGHT_EVAL_TICKS;
  }

  beamAt(col: Collision, j: number, serverTick: number): Float64Array {
    this.lights[j].beam(col, Light.evalAt(serverTick), this.beamOut);
    return this.beamOut;
  }

  randomBullets(col: Collision): number {
    const tt = col.teleType;
    const tn = col.teleNumber;
    if (tt === undefined || tn === undefined) return 0;
    let several = false;
    const wtype = col.rules.oldTeleportWeapons ? TILE_TELEIN : TILE_TELEINWEAPON;
    for (let i = 0; i < tt.length && !several; i++) if (tt[i] === wtype && tn[i] !== 0 && col.teleOutsFor(tn[i]).length > 1) several = true;
    if (!several) return 0;
    let n = 0;
    for (const b of this.bullets) {
      b.rowOf(col, BULLET_LOOP_CAP);
      if (b.random) n++;
    }
    return n;
  }

  prefetch(col: Collision, serverTick: number, steps: number, ms = 0, now: () => number = () => performance.now()): boolean {
    const e = Light.evalAt(serverTick);
    const until = now() + ms;

    let worked = false;
    const slice = (f: () => boolean): boolean => {
      for (let first = true; ; first = false) {
        if (f()) {
          if (!first) worked = true;
          return !(worked && now() >= until);
        }
        worked = true;
        if (now() >= until) return false;
      }
    };
    for (const l of this.lights) if (!slice(() => l.prefetch(col, e, steps))) return false;

    const bulletSteps = Math.max(1, Math.floor(steps / BULLET_SLICE_DIV));
    for (const b of this.bullets) if (!slice(() => b.prefetch(col, serverTick, bulletSteps))) return false;
    for (const d of this.draggers) if (!slice(() => d.prefetch(col, e, steps))) return false;
    for (const s of this.pickupSliders.values()) if (!slice(() => s.prefetch(col, e, steps))) return false;
    for (const g of this.guns) if (!slice(() => g.prefetch(col, e, steps))) return false;
    return true;
  }

  followLoops(col: Collision, steps: number, ms = 0, now: () => number = () => performance.now()): boolean {
    const until = now() + ms;
    const bulletSteps = Math.max(1, Math.floor(steps / BULLET_SLICE_DIV));
    for (const b of this.bullets) while (!b.followLoop(col, bulletSteps)) if (now() >= until) return false;
    return true;
  }
}

function bulletsOfLayer(col: Collision, type: Uint8Array, flags: Uint8Array, numbers: Uint8Array | undefined, layer: number, out: CrazyBullet[]): void {
  const w = col.width;
  for (let i = 0; i < type.length; i++) {
    const e = type[i] - ENTITY_OFFSET;
    if (e === ENTITY_CRAZY_SHOTGUN || e === ENTITY_CRAZY_SHOTGUN_EX) out.push(new CrazyBullet(i % w, Math.trunc(i / w), layer, numbers !== undefined ? numbers[i] : 0, flags[i], col, e === ENTITY_CRAZY_SHOTGUN_EX));
  }
}

function isTelegunTile(t: number): boolean {
  return t === TILE_TELE_GUN_ENABLE || t === TILE_TELE_GUN_DISABLE || t === TILE_ALLOW_TELE_GUN || t === TILE_ALLOW_BLUE_TELE_GUN || t === TILE_TELE_GRENADE_ENABLE || t === TILE_TELE_GRENADE_DISABLE || t === TILE_TELE_LASER_ENABLE || t === TILE_TELE_LASER_DISABLE;
}

export function telegunInPlay(col: Collision): boolean {
  return entitiesOf(col).telegun;
}
function findTelegun(col: Collision, snap: ReturnType<Collision["snapshot"]>): boolean {
  let tiles = false;
  for (let i = 0; i < snap.tiles.length && !tiles; i++) {
    const g = snap.tiles[i];
    const f = snap.front !== undefined ? snap.front.index[i] : 0;
    if ((isTelegunTile(g) && g !== TILE_ALLOW_TELE_GUN && g !== TILE_ALLOW_BLUE_TELE_GUN) || (isTelegunTile(f) && f !== TILE_ALLOW_TELE_GUN && f !== TILE_ALLOW_BLUE_TELE_GUN)) tiles = true;
  }
  return tiles && canFire(col, snap.tiles, snap.front?.index);
}

function weaponTeles(col: Collision, game: Uint8Array, front: Uint8Array | undefined, unported: Map<string, number>): void {
  const n = weaponTeleTiles(col, game, front, 2);
  if (n > 0) unported.set("weapon tele", n);
}

function canFire(col: Collision, game: Uint8Array, front: Uint8Array | undefined): boolean {
  if (pickupsOf(col).list.some((p) => p.tile === TILE_ENTITY_WEAPON_GRENADE)) return true;
  for (let i = 0; i < game.length; i++) if (game[i] === TILE_JETPACK_ENABLE || (front !== undefined && front[i] === TILE_JETPACK_ENABLE)) return true;
  return false;
}

export function weaponTeleTiles(col: Collision, game: Uint8Array, front: Uint8Array | undefined, exits: number): number {
  if (!col.hasTele() || !canFire(col, game, front)) return 0;
  const type = col.rules.oldTeleportWeapons ? TILE_TELEIN : TILE_TELEINWEAPON;
  let n = 0;
  for (let i = 0; i < game.length; i++) {
    if (col.teleTypeAtIndex(i) !== type) continue;
    const number = col.teleNumberAtIndex(i);
    if (number !== 0 && col.teleOutsFor(number).length >= exits) n++;
  }
  return n;
}

const clocks = new WeakMap<Collision, { clock: Clockwork | null; unported: ReadonlyMap<string, number>; telegun: boolean }>();

function entitiesOf(col: Collision): { clock: Clockwork | null; unported: ReadonlyMap<string, number>; telegun: boolean } {
  const kept = clocks.get(col);
  if (kept !== undefined) return kept;
  let clock: Clockwork | null = null;
  const unported = new Map<string, number>();
  let telegun = false;
  if (!col.fng) {
    const snap = col.snapshot();
    telegun = findTelegun(col, snap);
    const lights: Light[] = [];

    lightsOfLayer(col, snap.tiles, undefined, LAYER_GAME, lights);
    if (snap.front !== undefined) lightsOfLayer(col, snap.front.index, undefined, LAYER_FRONT, lights);
    if (snap.switchLayer !== undefined) lightsOfLayer(col, snap.switchLayer.type, snap.switchLayer.number, LAYER_SWITCH, lights);
    lights.sort((a, b) => a.tileY - b.tileY || a.tileX - b.tileX);

    const layers: [Uint8Array, Uint8Array | undefined, number][] = [[snap.tiles, undefined, LAYER_GAME]];
    if (snap.front !== undefined) layers.push([snap.front.index, undefined, LAYER_FRONT]);
    if (snap.switchLayer !== undefined) layers.push([snap.switchLayer.type, snap.switchLayer.number, LAYER_SWITCH]);
    const bullets: CrazyBullet[] = [];
    const nBullets = layers.reduce((n, [t]) => n + countEntities(col, t, ENTITY_CRAZY_SHOTGUN_EX, ENTITY_CRAZY_SHOTGUN, false), 0);
    if (nBullets > MAX_CLOCK_BULLETS) unported.set("crazy shotgun", nBullets);
    else {
      bulletsOfLayer(col, snap.tiles, snap.tileFlags, undefined, LAYER_GAME, bullets);
      if (snap.front !== undefined) bulletsOfLayer(col, snap.front.index, snap.front.flags, undefined, LAYER_FRONT, bullets);
      if (snap.switchLayer !== undefined) bulletsOfLayer(col, snap.switchLayer.type, snap.switchLayer.flags, snap.switchLayer.number, LAYER_SWITCH, bullets);
      bullets.sort((a, b) => a.tileY - b.tileY || a.tileX - b.tileX);
    }
    const draggers: Dragger[] = [];
    const nDraggers = layers.reduce((n, [t]) => n + countEntities(col, t, ENTITY_DRAGGER_WEAK, ENTITY_DRAGGER_STRONG_NW, false), 0);
    if (nDraggers > MAX_FLAT_DRAGGERS) unported.set("dragger", nDraggers);
    else for (const [t, numbers, layer] of layers) draggersOfLayer(col, t, numbers, layer, draggers);
    draggers.sort((a, b) => a.tileY - b.tileY || a.tileX - b.tileX);
    draggers.forEach((d, i) => (d.index = i));
    let guns: Gun[] = [];
    const nGuns = layers.reduce((n, [t]) => n + countEntities(col, t, ENTITY_PLASMAE, ENTITY_PLASMAU, true), 0);
    if (nGuns <= MAX_FLAT_GUNS) for (const [t, numbers, layer] of layers) gunsOfLayer(col, t, numbers, layer, guns);
    guns.sort((a, b) => a.tileY - b.tileY || a.tileX - b.tileX);

    if (col.rules.plasmaPerSec === 0) guns = [];

    if (guns.length > 0 && col.rules.soloServer && hasSoloDisable(snap.tiles, snap.front?.index)) {
      unported.set("plasma turret", guns.length);
      guns = [];
    }
    if (nGuns > MAX_FLAT_GUNS && col.rules.plasmaPerSec !== 0) unported.set("plasma turret", nGuns);
    guns.forEach((g, i) => (g.index = i));

    const made: (Dragger | Gun)[] = [...draggers, ...guns];
    made.sort((a, b) => a.tileY - b.tileY || a.tileX - b.tileX || a.layer - b.layer);
    made.forEach((m, i) => (m.rank = i));

    const pickupSliders = new Map<number, Slider>();
    const pickups = pickupsOf(col).list;
    let nMoving = 0;
    for (const p of pickups) if (p.moving) nMoving++;
    if (nMoving > MAX_CLOCK_SLIDERS) unported.set("moving pickup", nMoving);
    else for (const p of pickups) if (p.moving) pickupSliders.set(p.id, new Slider((p.x - 16) / 32, (p.y - 16) / 32, col));
    if (lights.length > 0 || bullets.length > 0 || draggers.length > 0 || guns.length > 0 || pickupSliders.size > 0) clock = new Clockwork(lights, bullets, unported, draggers, pickupSliders, guns, col.rules.plasmaRange, col.rules.plasmaPerSec, col.rules.draggerRange);
    weaponTeles(col, snap.tiles, snap.front?.index, unported);
  }
  const e = { clock, unported, telegun };
  clocks.set(col, e);
  return e;
}

export function clockworkOf(col: Collision): Clockwork | null {
  return entitiesOf(col).clock;
}

export function unportedOf(col: Collision): ReadonlyMap<string, number> {
  return entitiesOf(col).unported;
}

export function laserOrderOpen(col: Collision): boolean {
  const c = clockworkOf(col);
  return c !== null && (c.draggers.length > 0 || c.guns.length > 0);
}

export function clockDependent(col: Collision): boolean {
  const c = clockworkOf(col);
  return c !== null && (c.bullets.length > 0 || c.draggers.length > 0 || c.guns.length > 0 || c.pickupSliders.size > 0 || c.lights.some((l) => !l.steady));
}

export let clockworkFull = false;

export function setClockworkFull(on: boolean): void {
  clockworkFull = on;
}

const liveFull = new WeakSet<Collision>();

export function setClockworkLive(col: Collision, on: boolean): void {
  if (on) liveFull.add(col);
  else liveFull.delete(col);
}

export function clockworkFullFor(col: Collision, live = false): boolean {
  return clockworkFull || (live && liveFull.has(col));
}

export const MAX_CLOCK_BASE = 10 * 86400 * SERVER_TICK_SPEED;

export function setClockBase(col: Collision, base: number): void {
  if (!(Number.isInteger(base) && base >= 0 && base <= MAX_CLOCK_BASE)) throw new RangeError(`clock base ${base}: a whole number from 0 to ${MAX_CLOCK_BASE} (10 days of ticks)`);
  const clock = clockworkOf(col);
  if (clock !== null) clock.base = base;
}

export function resetClockBase(col: Collision): void {
  const clock = clockworkOf(col);
  if (clock !== null) clock.base = clock.steady ? LIGHT_EVAL_TICKS : 0;
}
