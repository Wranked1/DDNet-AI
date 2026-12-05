import { readFileSync } from "node:fs";
import type { Collision } from "./collision.ts";
import { pickupsOf } from "./collision.ts";
import { LIGHT_EVAL_TICKS, clockworkFull, clockworkOf } from "./clockwork.ts";
import type { Clockwork, Slider } from "./clockwork.ts";
import { float32 } from "./float.ts";
import { TUNING, TUNE_ZONE_COUNT } from "./tuning.ts";
import type { TuningParams } from "./tuning.ts";
import type { PlayerInput } from "./types.ts";
import type { Vec2 } from "./vmath.ts";
import { FLAT_ALIVE, FLAT_POS_Y, FLAT_RESPAWN_AT, FLAT_STRIDE, draggerFlatOffsetOf, flatStrideOf, ninjaFlatOffsetOf, plasmaFlatOffsetOf, plasmaSlotsOf, telegunFlatOffsetOf } from "./world.ts";

export const WASM_TUNING_KEYS: readonly (keyof TuningParams)[] = [
  "groundControlSpeed", "groundControlAccel", "groundFriction", "groundJumpImpulse", "airJumpImpulse", "airControlSpeed", "airControlAccel",
  "airFriction", "hookLength", "hookFireSpeed", "hookDragAccel", "hookDragSpeed", "gravity", "velrampStart", "velrampRange", "velrampCurvature",
  "gunCurvature", "gunSpeed", "gunLifetime", "shotgunCurvature", "shotgunSpeed", "shotgunSpeeddiff", "shotgunLifetime", "grenadeCurvature",
  "grenadeSpeed", "grenadeLifetime", "laserReach", "laserBounceDelay", "laserBounceNum", "laserBounceCost", "laserDamage", "playerCollision",
  "playerHooking", "jetpackStrength", "shotgunStrength", "explosionStrength", "hammerStrength", "hookDuration", "hammerFireDelay", "gunFireDelay",
  "shotgunFireDelay", "grenadeFireDelay", "laserFireDelay", "ninjaFireDelay", "hammerHitFireDelay", "groundElasticityX", "groundElasticityY",
];

const L_TILES = 0;
const L_FLAGS = 1;
const L_TILE_FLAGS = 2;
const L_FRONT_INDEX = 3;
const L_FRONT_FLAGS = 4;
const L_TELE_TYPE = 5;
const L_TELE_NUMBER = 6;
const L_SPEEDUP_FORCE = 7;
const L_SPEEDUP_MAX = 8;
const L_SPEEDUP_TYPE = 9;
const L_TUNE_NUMBER = 10;
const L_TUNE_TYPE = 11;
const L_SW_NUMBER = 12;
const L_SW_TYPE = 13;
const L_SW_DELAY = 14;
const L_DOOR_INDEX = 15;
const L_DOOR_NUMBER = 16;
const L_RESTRICT_CELL = 17;
const L_RESTRICT_NEAR = 18;
const L_DEATH_NEAR = 19;
const L_EXISTS = 20;

const MAP_CFG_INTS = 25;

export const WASM_INPUT_FIELDS = 10;

export const WASM_SUMMARY_FIELDS = 8;

export const WASM_ANOMALY: Readonly<Record<number, string>> = { 1: "a gun, shotgun, grenade or laser shot (not ported)", 2: "a weapon number the TS reads as undefined", 3: "a DDRace team other than 0" };

type Exports = {
  memory: WebAssembly.Memory;
  ddsim_alloc(bytes: number): number;
  ddsim_free(ptr: number, bytes: number): void;
  map_new(w: number, h: number): void;
  map_layer_ptr(kind: number): number;
  map_sat_ptr(kind: number): number;
  map_speedup_dir_ptr(axis: number): number;
  map_tuning_ptr(): number;
  map_switch_default_ptr(n: number): number;
  map_buttons_ptr(count: number): number;
  map_tele_out(kind: number, number: number, x: number, y: number): void;
  map_pickup(id: number, tile: number, x: number, y: number, number: number, moving: number): void;
  map_pickup_slider(id: number, x0: number, y0: number): void;
  map_clock_light(tileX: number, tileY: number, layer: number, number: number, x0: number, y0: number, rot0: number, length: number, angular: number, speed: number, curve: number, steady: number): void;
  map_clock_bullet(layer: number, number: number, x0: number, y0: number, dirX0: number, dirY0: number, bouncing: number, curvature: number, speed: number, explosive: number): void;
  map_clock_dragger(layer: number, number: number, x0: number, y0: number, strength: number, ignoreWalls: number, steady: number, rank: number): void;
  map_clock_gun(layer: number, number: number, x0: number, y0: number, freeze: number, explosive: number, rank: number, steady: number): void;
  map_clock_base(base: number): void;
  map_finish(cfg: number, buttonCount: number): number;
  world_new(respawnDelay: number, opts: number): number;
  world_load_joint(h: number, st: number, flags: number): void;
  world_load_flat(h: number, tee: number, p: number): void;
  world_save_flat(h: number, tee: number, p: number): void;
  world_save_joint(h: number, p: number): void;
  world_set_input(h: number, tee: number, p: number): void;
  world_step(h: number): void;
  world_free(h: number): void;
  ex_free(e: number): void;
  ddsim_layout(): number;
  world_step_inputs(h: number, p: number): void;
  world_set_hidden_flags(h: number, tee: number, bits: number): void;
  world_view(h: number, p: number): void;
  ex_new(h: number, cfg: number, longHold: number, nLong: number): number;
  ex_ptr(e: number, kind: number): number;
  ex_goal(e: number, bits: number, msx: number, msy: number, msv: number, btx: number, bty: number, brad: number, bwidth: number, bmax: number, nZones: number, nSpots: number, nCost: number): void;
  ex_root(e: number, flags: number): void;
  ex_run(e: number, rng: number, quota: number): number;
  cl_init(e: number, flags: number, maxSlots: number): void;
  cl_play(e: number, nSlots: number, first: number, rec: number, from: number): number;
  cl_adopt(e: number): void;
  world_play(h: number, inputs: number, ticks: number, states: number, summary: number): number;
  world_hidden_flags(h: number): number;
  world_tune_zone(h: number, tee: number): number;
  world_set_tune_zone(h: number, tee: number, zone: number): void;
  world_clear_input_edges(h: number, tee: number, fire: number, wish: number): void;
  world_anomaly(h: number): number;
  test_hypot_own(x: number, y: number): number;
  test_hypot(x: number, y: number): number;
  ddsim_hypot_by_js(on: number): void;
  rays_ang_ptr(): number;
  rays_aim_ptr(): number;
  world_solo_expand(h: number, load: number, n: number, codes: number, lens: number, summary: number, states: number, played: number): void;
  rays_hook(x: number, y: number, reach: number, out: number): void;
  test_tick_deferred(h: number, tee: number): void;
  test_move(h: number, tee: number): void;
  test_hammer(mx: number, my: number, tx: number, ty: number, px: number, py: number, vx: number, vy: number, mr: number, strength: number, out: number): number;
};

let compiled: WebAssembly.Module | null = null;
export const WASM_PATH = new URL("./ddsim.wasm", import.meta.url);
function wasmModule(): WebAssembly.Module {
  if (compiled === null) compiled = new WebAssembly.Module(readFileSync(WASM_PATH));
  return compiled;
}

let hypotOwn: boolean | null = null;
function hypotIsEngines(ex: Exports): boolean {
  if (hypotOwn !== null) return hypotOwn;
  let g = 0x1f123bb5;
  const u = (): number => {
    g = (Math.imul(g, 1664525) + 1013904223) >>> 0;
    return g / 4294967296;
  };
  const special = [0, -0, NaN, Infinity, -Infinity, 1, -1, 5e-324, 1.7976931348623157e308, 2.2250738585072014e-308];
  const kinds: (() => number)[] = [() => (u() - 0.5) * 80, () => (u() - 0.5) * 4000, () => Math.fround((u() - 0.5) * 64), () => Math.round((u() - 0.5) * 800), () => (u() - 0.5) * 1e-300, () => (u() - 0.5) * 1e300, () => special[Math.floor(u() * special.length)]];
  hypotOwn = true;
  for (let k = 0; k < 4096 && hypotOwn; k++) {
    const x = kinds[Math.floor(u() * kinds.length)]();
    const y = kinds[Math.floor(u() * kinds.length)]();
    if (!Object.is(ex.test_hypot_own(x, y), Math.hypot(x, y))) hypotOwn = false;
  }
  return hypotOwn;
}

type CollisionTables = {
  flags: Uint8Array;
  speedupForce: Uint8Array | undefined;
  speedupMax: Uint8Array | undefined;
  speedupType: Uint8Array | undefined;
  swNumber: Uint8Array | undefined;
  swType: Uint8Array | undefined;
  swDelay: Uint8Array | undefined;
  doorIndex: Uint8Array | undefined;
  doorNumber: Uint8Array | undefined;
  hasStoppers: boolean;
  hasHookThrough: boolean;
  derived(): { restrictCell: Uint8Array; restrictNear: Uint8Array; deathNear: Uint8Array; exists: Uint8Array; existsSat: Uint32Array; solidSat: Uint32Array; hookSat: Uint32Array } | undefined;
};
function collisionTables(col: Collision): CollisionTables {
  const c = col as unknown as CollisionTables;
  const need = (ok: boolean, what: string): void => {
    if (!ok) throw new Error(`wasmSim: Collision has no ${what} (a field renamed? src/core/wasmSim.ts reads it by name)`);
  };
  need(c.flags instanceof Uint8Array && c.flags.length === col.width * col.height, "flags table");
  need(typeof c.hasStoppers === "boolean" && typeof c.hasHookThrough === "boolean", "hasStoppers / hasHookThrough");
  need(typeof c.derived === "function", "derived()");
  if (col.hasSwitch) need(c.swType instanceof Uint8Array && c.swNumber instanceof Uint8Array && c.swDelay instanceof Uint8Array && c.doorIndex instanceof Uint8Array && c.doorNumber instanceof Uint8Array, "switch layer / door table");
  return c;
}

export class WasmMap {
  readonly col: Collision;
  readonly stride: number;
  readonly revision: number;

  dead = false;
  private readonly ex: Exports;
  private buf: ArrayBuffer | null = null;
  private f64v: Float64Array = new Float64Array(0);

  private readonly clock: Clockwork | null;
  private clockBase = 0;

  readonly full: boolean;

  constructor(col: Collision) {
    if (!float32) throw new Error("wasmSim: only the float physics are ported (setFloat32(true), core/float.ts)");
    const keys = Object.keys(TUNING);
    if (keys.length !== WASM_TUNING_KEYS.length || keys.some((k, i) => k !== WASM_TUNING_KEYS[i])) throw new Error("wasmSim: TUNING's keys are not the order rust/ddsim/src/map.rs reads");
    this.col = col;
    this.revision = col.revision;
    this.clock = clockworkOf(col);

    this.full = clockworkFull;

    const env = {
      js_atan2: Math.atan2,
      js_pow: Math.pow,
      js_atan: Math.atan,
      js_cos: Math.cos,
      js_sin: Math.sin,
      js_asin: Math.asin,
      js_log: Math.log,
      js_hypot: Math.hypot,
      js_end: (): number => this.onEnd(),
      js_anchors: (x: number, y: number): number => this.onAnchors(x, y),
    };
    this.ex = new WebAssembly.Instance(wasmModule(), { env }).exports as unknown as Exports;

    const want = [FLAT_STRIDE, WASM_TUNING_KEYS.length, TUNE_ZONE_COUNT, WASM_INPUT_FIELDS, WASM_SUMMARY_FIELDS, VIEW_FIELDS, REC.STATE, EX_CFG_LEN, STAT.LEN, EX_CLASSES, SOLO_MACRO_TICKS, SOLO_SUMMARY, SOLO_RAYS];
    const lay = new Uint32Array(this.ex.memory.buffer, this.ex.ddsim_layout(), want.length);
    for (let k = 0; k < want.length; k++) if (lay[k] !== want[k]) throw new Error(`wasmSim: src/core/ddsim.wasm lays out ${Array.from(lay).join(",")}, this wrapper ${want.join(",")} (rebuild it: rust/ddsim/build.sh)`);

    if (!hypotIsEngines(this.ex)) this.ex.ddsim_hypot_by_js(1);
    this.stride = flatStrideOf(col);
    this.load(col);
  }

  syncClock(): void {
    const clock = this.clock;
    if (clock !== null && this.full && clock.base !== this.clockBase) {
      this.ex.map_clock_base(clock.base);
      this.clockBase = clock.base;
    }
  }

  onEnd: () => number = () => {
    throw new Error("wasmSim: js_end with no explorer");
  };
  onAnchors: (x: number, y: number) => number = () => 0;

  f64(): Float64Array {
    if (this.buf !== this.ex.memory.buffer) {
      this.buf = this.ex.memory.buffer;
      this.f64v = new Float64Array(this.buf);
    }
    return this.f64v;
  }

  get exports(): Exports {
    return this.ex;
  }

  private u8At(ptr: number, n: number): Uint8Array {
    return new Uint8Array(this.ex.memory.buffer, ptr, n);
  }

  private load(col: Collision): void {
    const ex = this.ex;
    const t = collisionTables(col);
    const w = col.width;
    const h = col.height;
    const n = w * h;
    ex.map_new(w, h);
    const put = (kind: number, src: Uint8Array | undefined): void => {
      if (src === undefined) return;
      if (src.length !== n) throw new Error(`wasmSim: layer ${kind} has ${src.length} cells, the map ${n}`);
      const p = ex.map_layer_ptr(kind);
      this.u8At(p, n).set(src);
    };
    put(L_TILES, col.tiles);
    put(L_FLAGS, t.flags);
    put(L_TILE_FLAGS, col.tileFlags);
    put(L_FRONT_INDEX, col.frontIndex);
    put(L_FRONT_FLAGS, col.frontFlags);
    put(L_TELE_TYPE, col.teleType);
    put(L_TELE_NUMBER, col.teleNumber);
    put(L_SPEEDUP_FORCE, t.speedupForce);
    put(L_SPEEDUP_MAX, t.speedupMax);
    put(L_SPEEDUP_TYPE, t.speedupType);
    put(L_TUNE_NUMBER, col.tuneNumber);
    put(L_TUNE_TYPE, col.tuneType);
    put(L_SW_NUMBER, t.swNumber);
    put(L_SW_TYPE, t.swType);
    put(L_SW_DELAY, t.swDelay);
    put(L_DOOR_INDEX, t.doorIndex);
    put(L_DOOR_NUMBER, t.doorNumber);
    const d = t.derived();
    if (d === undefined) throw new Error("wasmSim: a degenerate map (no derived tables)");
    put(L_RESTRICT_CELL, d.restrictCell);
    put(L_RESTRICT_NEAR, d.restrictNear);
    put(L_DEATH_NEAR, d.deathNear);
    put(L_EXISTS, d.exists);
    const sats = [d.existsSat, d.solidSat, d.hookSat];
    for (let k = 0; k < 3; k++) {
      const p = ex.map_sat_ptr(k);
      new Uint32Array(ex.memory.buffer, p, sats[k].length).set(sats[k]);
    }

    if (t.speedupForce !== undefined) {
      const px = ex.map_speedup_dir_ptr(0);
      const py = ex.map_speedup_dir_ptr(1);
      const dx = new Float64Array(ex.memory.buffer, px, n);
      const dy = new Float64Array(ex.memory.buffer, py, n);
      for (let i = 0; i < n; i++) {
        const s = col.speedupAt(i);
        if (s === null) continue;
        dx[i] = s.dirX;
        dy[i] = s.dirY;
      }
    }

    const tp = ex.map_tuning_ptr();
    const tv = new Float64Array(ex.memory.buffer, tp, (TUNE_ZONE_COUNT + 1) * WASM_TUNING_KEYS.length);
    for (let z = 0; z <= TUNE_ZONE_COUNT; z++) {
      const set = z < TUNE_ZONE_COUNT ? col.tuningOfZone(z) : TUNING;
      for (let k = 0; k < WASM_TUNING_KEYS.length; k++) tv[z * WASM_TUNING_KEYS.length + k] = set[WASM_TUNING_KEYS[k]];
    }

    const highest = col.highestSwitchNumber;
    const sd = this.u8At(ex.map_switch_default_ptr(highest + 1), highest + 1);
    for (let i = 0; i <= highest; i++) sd[i] = col.switchActiveByDefault(i) ? 1 : 0;
    const buttons = col.switchButtonNumbers;
    const bp = ex.map_buttons_ptr(buttons.length);
    new Uint32Array(ex.memory.buffer, bp, Math.max(1, buttons.length)).set(buttons);

    if (col.hasTele()) {
      for (let k = 1; k < 256; k++) {
        const o = col.teleOutsFor(k);
        if (o.length > 0) ex.map_tele_out(0, k, o[0].x, o[0].y);
        const c = col.teleCheckOutsFor(k);
        if (c.length > 0) ex.map_tele_out(1, k, c[0].x, c[0].y);
      }
    }

    for (const p of pickupsOf(col).list) ex.map_pickup(p.id, p.tile, p.x, p.y, p.layer === 2 ? p.number : 0, p.moving ? 1 : 0);

    const clock = clockworkOf(col);
    if (clock !== null) {
      for (const l of clock.lights) if (this.full || l.steady) ex.map_clock_light(l.tileX, l.tileY, l.layer, l.number, l.x0, l.y0, l.rot0, l.length, l.angularSpeed, l.speed0, l.curve0, l.steady ? 1 : 0);
      if (this.full) for (const b of clock.bullets) ex.map_clock_bullet(b.layer, b.number, b.x0, b.y0, b.dirX0, b.dirY0, b.bouncing, b.curvature, b.speed, b.explosive ? 1 : 0);

      if (this.full) for (const d of clock.draggers) ex.map_clock_dragger(d.layer, d.number, d.x0, d.y0, d.strength, d.ignoreWalls ? 1 : 0, d.steady ? 1 : 0, d.rank);

      if (this.full) for (const g of clock.guns) ex.map_clock_gun(g.layer, g.number, g.x0, g.y0, g.freeze ? 1 : 0, g.explosive ? 1 : 0, g.rank, g.steady ? 1 : 0);

      if (this.full) for (const id of [...clock.pickupSliders.keys()].sort((a, b) => a - b)) ex.map_pickup_slider(id, (clock.pickupSliders.get(id) as Slider).x0, (clock.pickupSliders.get(id) as Slider).y0);
      this.clockBase = this.full ? clock.base : LIGHT_EVAL_TICKS;
      ex.map_clock_base(this.clockBase);
    }
    const rules = col.rules;
    const cfg = [
      col.frontIndex !== undefined ? 1 : 0,
      col.teleType !== undefined ? 1 : 0,
      t.speedupForce !== undefined ? 1 : 0,
      t.speedupType !== undefined ? 1 : 0,
      col.tuneType !== undefined ? 1 : 0,
      col.tuned ? 1 : 0,
      col.hasSwitch ? 1 : 0,
      col.hasDoors ? 1 : 0,
      t.hasStoppers ? 1 : 0,
      t.hasHookThrough ? 1 : 0,
      col.noWeakHook ? 1 : 0,
      highest,
      this.stride,
      ninjaFlatOffsetOf(col),
      col.hasHookTele ? 1 : 0,

      (rules.hit ? 1 : 0) | (rules.endlessDrag ? 2 : 0) | (rules.oldTeleportHook ? 4 : 0) | (rules.oldTeleportWeapons ? 8 : 0) | (rules.teleportHoldHook ? 16 : 0) | (rules.teleportLoseWeapons ? 32 : 0) | (rules.deepfly ? 64 : 0) | (rules.soloServer ? 128 : 0) | (rules.resetPickups ? 256 : 0),
      rules.freezeDelay,
      col.hookTeleType,

      draggerFlatOffsetOf(col),

      telegunFlatOffsetOf(col),

      plasmaFlatOffsetOf(col),
      plasmaSlotsOf(col),

      rules.plasmaRange,
      clock?.plasmaRate ?? 0,

      rules.draggerRange,
    ];
    if (cfg.length !== MAP_CFG_INTS) throw new Error(`wasmSim: ${cfg.length} map settings, map_finish reads ${MAP_CFG_INTS}`);
    const cp = ex.ddsim_alloc(MAP_CFG_INTS * 4);
    new Int32Array(ex.memory.buffer, cp, MAP_CFG_INTS).set(cfg);
    const r = ex.map_finish(cp, buttons.length);
    ex.ddsim_free(cp, MAP_CFG_INTS * 4);
    if (r !== 0) throw new Error(`wasmSim: map_finish failed (${r})`);
  }

  world(): WasmWorld {
    return new WasmWorld(this);
  }
}

const maps = new WeakMap<Collision, WasmMap>();
export function wasmMapOf(col: Collision): WasmMap | null {
  if (!float32) throw new Error("wasmSim: only the float physics are ported (setFloat32(true), core/float.ts)");
  if (col.fng || col.switchSeed !== null) return null;
  const kept = maps.get(col);
  if (kept !== undefined && kept.revision === col.revision && kept.full === clockworkFull) return kept;
  const m = new WasmMap(col);
  maps.set(col, m);
  return m;
}

export function wasmMapForget(col: Collision): void {
  const m = maps.get(col);
  if (m !== undefined) m.dead = true;
  maps.delete(col);
}

export class WasmWorld {
  readonly map: WasmMap;
  readonly stride: number;
  readonly handle: number;
  private readonly ex: Exports;

  private readonly jointPtr: number;
  private readonly inputPtr: number;

  private playCap = 0;
  private inPtr = 0;
  private stPtr = 0;
  private smPtr = 0;

  lastPlay = 0;

  constructor(map: WasmMap) {
    this.map = map;
    this.ex = map.exports;
    this.stride = map.stride;

    this.handle = this.ex.world_new(1_000_000, 1 | 2 | 4 | (map.col.noWeakHook ? 8 : 0));
    this.jointPtr = this.ex.ddsim_alloc(2 * this.stride * 8);
    this.inputPtr = this.ex.ddsim_alloc(WASM_INPUT_FIELDS * 8);
  }

  loadJoint(st: Float64Array, off = 0, flags = 0): void {
    this.map.syncClock();
    const S2 = 2 * this.stride;
    this.map.f64().set(st.subarray(off, off + S2), this.jointPtr / 8);
    this.ex.world_load_joint(this.handle, this.jointPtr, flags);
  }

  saveJoint(out: Float64Array, off = 0): void {
    this.ex.world_save_joint(this.handle, this.jointPtr);
    const S2 = 2 * this.stride;
    const m = this.map.f64();
    out.set(m.subarray(this.jointPtr / 8, this.jointPtr / 8 + S2), off);
  }

  setInput(tee: number, inp: PlayerInput): void {
    const m = this.map.f64();
    writeInput(m, this.inputPtr / 8, inp);
    this.ex.world_set_input(this.handle, tee, this.inputPtr);
  }

  step(): void {
    this.ex.world_step(this.handle);
  }

  private ensure(ticks: number): void {
    if (ticks <= this.playCap) return;
    const cap = Math.max(ticks, this.playCap * 2, 64);
    if (this.playCap > 0) {
      this.ex.ddsim_free(this.inPtr, this.playCap * 2 * WASM_INPUT_FIELDS * 8);
      this.ex.ddsim_free(this.stPtr, this.playCap * 2 * this.stride * 8);
      this.ex.ddsim_free(this.smPtr, this.playCap * 2 * WASM_SUMMARY_FIELDS * 8);
    }
    this.inPtr = this.ex.ddsim_alloc(wasmBytes(cap * 2 * WASM_INPUT_FIELDS * 8));
    this.stPtr = this.ex.ddsim_alloc(wasmBytes(cap * 2 * this.stride * 8));
    this.smPtr = this.ex.ddsim_alloc(wasmBytes(cap * 2 * WASM_SUMMARY_FIELDS * 8));
    this.playCap = cap;
  }

  play(tapes: readonly [readonly PlayerInput[], readonly PlayerInput[]], ticks: number, idle: PlayerInput, states?: Float64Array): number {
    this.ensure(ticks);
    const m = this.map.f64();
    const base = this.inPtr / 8;
    for (let t = 0; t < ticks; t++) {
      writeInput(m, base + t * 2 * WASM_INPUT_FIELDS, tapes[0][t] ?? idle);
      writeInput(m, base + t * 2 * WASM_INPUT_FIELDS + WASM_INPUT_FIELDS, tapes[1][t] ?? idle);
    }
    const r = this.ex.world_play(this.handle, this.inPtr, ticks, states === undefined ? 0 : this.stPtr, 0);
    this.lastPlay = r;
    if (states !== undefined && r > 0) {
      const S2 = 2 * this.stride;
      const mm = this.map.f64();
      states.set(mm.subarray(this.stPtr / 8, this.stPtr / 8 + r * S2), S2);
    }
    return r;
  }

  playRaw(ticks: number, withStates: boolean, withSummary: boolean): number {

    if (ticks > this.playCap) throw new Error(`WasmWorld.playRaw: ${ticks} ticks, ${this.playCap} reserved`);
    const r = this.ex.world_play(this.handle, this.inPtr, ticks, withStates ? this.stPtr : 0, withSummary ? this.smPtr : 0);
    this.lastPlay = r;
    return r;
  }

  reserve(ticks: number): void {
    this.ensure(ticks);
  }

  inputsView(): Float64Array {
    const m = this.map.f64();
    return m.subarray(this.inPtr / 8, this.inPtr / 8 + this.playCap * 2 * WASM_INPUT_FIELDS);
  }

  statesView(): Float64Array {
    const m = this.map.f64();
    return m.subarray(this.stPtr / 8, this.stPtr / 8 + this.playCap * 2 * this.stride);
  }

  summaryView(): Float64Array {
    const m = this.map.f64();
    return m.subarray(this.smPtr / 8, this.smPtr / 8 + this.playCap * 2 * WASM_SUMMARY_FIELDS);
  }

  jointFlags(): number {
    return this.ex.world_hidden_flags(this.handle);
  }

  tuneZoneOf(tee: number): number {
    return this.ex.world_tune_zone(this.handle, tee);
  }

  setTuneZone(tee: number, zone: number): void {
    this.ex.world_set_tune_zone(this.handle, tee, zone);
  }

  clearInputEdges(tee: number, fire = 0, wish = 0): void {
    this.ex.world_clear_input_edges(this.handle, tee, fire, wish);
  }

  anomaly(): number {
    return this.ex.world_anomaly(this.handle);
  }

  dispose(): void {
    const ex = this.ex;
    if (this.playCap > 0) {
      ex.ddsim_free(this.inPtr, this.playCap * 2 * WASM_INPUT_FIELDS * 8);
      ex.ddsim_free(this.stPtr, this.playCap * 2 * this.stride * 8);
      ex.ddsim_free(this.smPtr, this.playCap * 2 * WASM_SUMMARY_FIELDS * 8);
      this.playCap = 0;
    }
    ex.ddsim_free(this.jointPtr, 2 * this.stride * 8);
    ex.ddsim_free(this.inputPtr, WASM_INPUT_FIELDS * 8);
    ex.world_free(this.handle);
  }
}

export function wasmBytes(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n >= 2 ** 31) throw new Error(`wasmSim: a buffer of ${n} bytes`);
  return n;
}

export function writeInput(m: Float64Array, at: number, inp: PlayerInput): void {
  m[at] = inp.direction;
  m[at + 1] = inp.targetX;
  m[at + 2] = inp.targetY;
  m[at + 3] = inp.jump;
  m[at + 4] = inp.fire;
  m[at + 5] = inp.hook;
  m[at + 6] = inp.playerFlags;
  m[at + 7] = inp.wantedWeapon;
  m[at + 8] = inp.nextWeapon;
  m[at + 9] = inp.prevWeapon;
}

export type DuoCoreView = {
  readonly pos: Vec2;
  readonly vel: Vec2;
  readonly hookState: number;
  readonly hookedPlayer: number;
  readonly jumped: number;
  readonly solo: boolean;
  readonly liveFrozen: boolean;
  readonly hammerHitDisabled: boolean;
  readonly hookHitDisabled: boolean;
};

export interface DuoSim {
  readonly flatStride: number;
  loadFlat(id: number, buf: Float64Array, off: number, stride?: number): void;
  saveFlat(id: number, buf: Float64Array, off: number, stride?: number): void;
  clearInputEdges(id: number, fire?: number, wish?: number): void;
  setHiddenFlags(id: number, bits: number): void;
  hiddenFlagsOf(id: number): number;
  coreOf(id: number): DuoCoreView | undefined;
  freezeTicksOf(id: number): number;
  isAlive(id: number): boolean;
  isDeepFrozen(id: number): boolean;
  reloadOf(id: number): number;
  tuneZoneOf(id: number): number;
  setTuneZone(id: number, zone: number): void;
  setInput(id: number, input: PlayerInput): void;
  step(): unknown;
}

const VIEW_FIELDS = 16;
export class WasmDuoSim implements DuoSim {
  readonly world: WasmWorld;
  readonly flatStride: number;
  private readonly ex: Exports;
  private readonly map: WasmMap;
  private readonly h: number;

  private readonly inPtr: number;
  private readonly stPtr: number;
  private readonly viewPtr: number;
  private fresh = false;
  private readonly view = new Float64Array(2 * VIEW_FIELDS);
  private readonly cores: { pos: Vec2; vel: Vec2; hookState: number; hookedPlayer: number; jumped: number; solo: boolean; liveFrozen: boolean; hammerHitDisabled: boolean; hookHitDisabled: boolean }[];

  constructor(map: WasmMap) {
    this.map = map;
    this.world = map.world();
    this.ex = map.exports;
    this.h = this.world.handle;
    this.flatStride = map.stride;
    this.inPtr = this.ex.ddsim_alloc(2 * WASM_INPUT_FIELDS * 8);
    this.stPtr = this.ex.ddsim_alloc(this.flatStride * 8);
    this.viewPtr = this.ex.ddsim_alloc(2 * VIEW_FIELDS * 8);

    const core = () => ({ pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, hookState: 0, hookedPlayer: -1, jumped: 0, solo: false, liveFrozen: false, hammerHitDisabled: false, hookHitDisabled: false });
    this.cores = [core(), core()];
  }

  private sync(): void {
    if (this.fresh) return;
    this.ex.world_view(this.h, this.viewPtr);
    const m = this.map.f64();
    const at = this.viewPtr / 8;
    const v = this.view;
    for (let j = 0; j < 2 * VIEW_FIELDS; j++) v[j] = m[at + j];
    for (let i = 0; i < 2; i++) {
      const c = this.cores[i];
      const o = i * VIEW_FIELDS;
      c.pos.x = v[o];
      c.pos.y = v[o + 1];
      c.vel.x = v[o + 2];
      c.vel.y = v[o + 3];
      c.hookState = v[o + 4];
      c.hookedPlayer = v[o + 5];
      c.jumped = v[o + 6];
      c.liveFrozen = v[o + 11] === 1;
      c.hammerHitDisabled = v[o + 12] === 1;
      c.solo = v[o + 13] === 1;
      c.hookHitDisabled = v[o + 14] === 1;
    }
    this.fresh = true;
  }

  loadFlat(id: number, buf: Float64Array, off: number, stride = this.flatStride): void {
    this.map.syncClock();
    if (stride !== this.flatStride) throw new Error(`WasmDuoSim: a flat state of ${stride} numbers, this map's take ${this.flatStride}`);
    this.map.f64().set(buf.subarray(off, off + stride), this.stPtr / 8);
    this.ex.world_load_flat(this.h, id, this.stPtr);
    this.fresh = false;
  }

  saveFlat(id: number, buf: Float64Array, off: number, stride = this.flatStride): void {
    if (stride !== this.flatStride) throw new Error(`WasmDuoSim: a flat state of ${stride} numbers, this map's take ${this.flatStride}`);
    this.ex.world_save_flat(this.h, id, this.stPtr);
    const m = this.map.f64();
    const at = this.stPtr / 8;
    for (let j = 0; j < stride; j++) buf[off + j] = m[at + j];
  }

  clearInputEdges(id: number, fire = 0, wish = 0): void {
    this.ex.world_clear_input_edges(this.h, id, fire, wish);
  }

  setHiddenFlags(id: number, bits: number): void {
    this.ex.world_set_hidden_flags(this.h, id, bits);
    this.fresh = false;
  }

  hiddenFlagsOf(id: number): number {
    return (this.ex.world_hidden_flags(this.h) >> (3 * id)) & 7;
  }

  coreOf(id: number): DuoCoreView | undefined {
    if (id !== 0 && id !== 1) return undefined;
    this.sync();
    return this.cores[id];
  }

  freezeTicksOf(id: number): number {
    this.sync();
    return this.view[id * VIEW_FIELDS + 7];
  }

  isAlive(id: number): boolean {
    this.sync();
    return this.view[id * VIEW_FIELDS + 8] === 1;
  }

  isDeepFrozen(id: number): boolean {
    this.sync();
    return this.view[id * VIEW_FIELDS + 9] === 1;
  }

  reloadOf(id: number): number {
    this.sync();
    return this.view[id * VIEW_FIELDS + 10];
  }

  tuneZoneOf(id: number): number {
    return this.ex.world_tune_zone(this.h, id);
  }

  setTuneZone(id: number, zone: number): void {
    this.ex.world_set_tune_zone(this.h, id, zone);
  }

  setInput(id: number, input: PlayerInput): void {
    writeInput(this.map.f64(), this.inPtr / 8 + id * WASM_INPUT_FIELDS, input);
  }

  step(): void {
    this.ex.world_step_inputs(this.h, this.inPtr);
    this.fresh = false;
  }

  anomaly(): number {
    return this.ex.world_anomaly(this.h);
  }

  dispose(): void {
    this.ex.ddsim_free(this.inPtr, 2 * WASM_INPUT_FIELDS * 8);
    this.ex.ddsim_free(this.stPtr, this.flatStride * 8);
    this.ex.ddsim_free(this.viewPtr, 2 * VIEW_FIELDS * 8);
    this.world.dispose();
  }
}

export function wasmDuoSimOf(col: Collision): WasmDuoSim | null {
  const m = wasmMapOf(col);
  return m === null ? null : new WasmDuoSim(m);
}

export const SOLO_PLAY_CAP = 32;

export const SOLO_EXPAND_CAP = 128;
export const SOLO_MACRO_TICKS = 4;
export const SOLO_SUMMARY = 6;

export const SOLO_RAYS = 64;
export const SOLO_RAY_FIELDS = 3;

export const SOLO_RAY_START_PX = 42;
const SOLO_RAY_X = new Float64Array(SOLO_RAYS);
const SOLO_RAY_Y = new Float64Array(SOLO_RAYS);
for (let i = 0; i < SOLO_RAYS; i++) {
  SOLO_RAY_X[i] = Math.cos((i / SOLO_RAYS) * 2 * Math.PI);
  SOLO_RAY_Y[i] = Math.sin((i / SOLO_RAYS) * 2 * Math.PI);
}
export class WasmSoloWorld {
  readonly map: WasmMap;
  readonly stride: number;
  private readonly ex: Exports;
  private readonly h: number;
  private readonly loadPtr: number;
  private readonly inPtr: number;
  private readonly stPtr: number;
  private readonly smPtr: number;
  private readonly endPtr: number;
  private readonly raysPtr: number;
  private readonly xCodesPtr: number;
  private readonly xLensPtr: number;
  private readonly xSumPtr: number;
  private readonly xStPtr: number;
  private readonly xPlayedPtr: number;

  private view: Float64Array;

  constructor(map: WasmMap, pickups: boolean) {
    this.map = map;
    this.ex = map.exports;
    this.stride = map.stride;
    const ex = this.ex;

    this.h = ex.world_new(1_000_000, (pickups ? 1 : 0) | 4 | (map.col.noWeakHook ? 8 : 0));
    this.loadPtr = ex.ddsim_alloc(wasmBytes(this.stride * 8));
    this.inPtr = ex.ddsim_alloc(wasmBytes(SOLO_PLAY_CAP * 2 * WASM_INPUT_FIELDS * 8));
    this.stPtr = ex.ddsim_alloc(wasmBytes(SOLO_PLAY_CAP * 2 * this.stride * 8));
    this.smPtr = ex.ddsim_alloc(wasmBytes(SOLO_PLAY_CAP * 2 * WASM_SUMMARY_FIELDS * 8));
    this.endPtr = ex.ddsim_alloc(wasmBytes(this.stride * 8));
    this.raysPtr = ex.ddsim_alloc(wasmBytes(SOLO_RAYS * SOLO_RAY_FIELDS * 8));
    this.xCodesPtr = ex.ddsim_alloc(wasmBytes(SOLO_EXPAND_CAP * 8));
    this.xLensPtr = ex.ddsim_alloc(wasmBytes(SOLO_EXPAND_CAP * 8));
    this.xSumPtr = ex.ddsim_alloc(wasmBytes(SOLO_EXPAND_CAP * SOLO_MACRO_TICKS * SOLO_SUMMARY * 8));
    this.xStPtr = ex.ddsim_alloc(wasmBytes(SOLO_EXPAND_CAP * this.stride * 8));
    this.xPlayedPtr = ex.ddsim_alloc(wasmBytes(SOLO_EXPAND_CAP * 8));
    this.view = map.f64();

    const m = map.f64();
    const at = this.loadPtr / 8;
    for (let k = 0; k < this.stride; k++) m[at + k] = 0;
    m[at + FLAT_ALIVE] = 0;
    m[at + FLAT_RESPAWN_AT] = -1;
    m[at + FLAT_POS_Y] = -4000;
    ex.world_load_flat(this.h, 1, this.loadPtr);

    const ang = ex.rays_ang_ptr() / 8;
    const aim = ex.rays_aim_ptr() / 8;
    for (let i = 0; i < SOLO_RAYS; i++) {
      m[ang + 2 * i] = SOLO_RAY_X[i];
      m[ang + 2 * i + 1] = SOLO_RAY_Y[i];
      m[aim + 2 * i] = Math.round(SOLO_RAY_X[i] * 256);
      m[aim + 2 * i + 1] = Math.round(SOLO_RAY_Y[i] * 256);
    }
  }

  mem(): Float64Array {
    let v = this.view;
    if (v.length === 0) v = this.view = this.map.f64();
    return v;
  }

  load(src: Float64Array, off: number): void {
    this.map.syncClock();
    const m = this.mem();
    const at = this.loadPtr / 8;
    for (let k = 0; k < this.stride; k++) m[at + k] = src[off + k];
    this.ex.world_load_flat(this.h, 0, this.loadPtr);
  }

  reload(): void {
    this.ex.world_load_flat(this.h, 0, this.loadPtr);
  }

  setInput(t: number, inp: PlayerInput): void {
    writeInput(this.mem(), this.inPtr / 8 + t * 2 * WASM_INPUT_FIELDS, inp);
  }

  play(ticks: number, states: boolean): number {
    if (!(ticks >= 1 && ticks <= SOLO_PLAY_CAP)) throw new Error(`WasmSoloWorld.play: ${ticks} ticks, 1 .. ${SOLO_PLAY_CAP}`);
    return this.ex.world_play(this.h, this.inPtr, ticks, states ? this.stPtr : 0, this.smPtr);
  }

  save(): void {
    this.ex.world_save_flat(this.h, 0, this.endPtr);
  }

  endAt(): number {
    return this.endPtr / 8;
  }

  stage(src: Float64Array, off: number): void {
    const m = this.mem();
    const at = this.loadPtr / 8;
    for (let k = 0; k < this.stride; k++) m[at + k] = src[off + k];
  }

  setMacro(k: number, code: number, ticks: number): void {
    const m = this.mem();
    m[this.xCodesPtr / 8 + k] = code;
    m[this.xLensPtr / 8 + k] = ticks;
  }

  expand(n: number): void {
    if (!(n >= 1 && n <= SOLO_EXPAND_CAP)) throw new Error(`WasmSoloWorld.expand: ${n} macros, 1 .. ${SOLO_EXPAND_CAP}`);
    const ex = this.ex;
    ex.world_solo_expand(this.h, this.loadPtr, n, this.xCodesPtr, this.xLensPtr, this.xSumPtr, this.xStPtr, this.xPlayedPtr);
  }

  playedAt(k: number): number {
    return this.xPlayedPtr / 8 + k;
  }

  expandSummaryAt(k: number, t: number): number {
    return this.xSumPtr / 8 + (k * SOLO_MACRO_TICKS + t) * SOLO_SUMMARY;
  }

  expandStateAt(k: number): number {
    return this.xStPtr / 8 + k * this.stride;
  }

  hookRays(x: number, y: number, reach: number): number {
    this.ex.rays_hook(x, y, reach, this.raysPtr);
    return this.raysPtr / 8;
  }

  stateAt(t: number): number {
    return this.stPtr / 8 + t * 2 * this.stride;
  }

  summaryAt(t: number): number {
    return this.smPtr / 8 + t * 2 * WASM_SUMMARY_FIELDS;
  }
}

const soloWorlds = new WeakMap<WasmMap, (WasmSoloWorld | undefined)[]>();

const soloRefused = new WeakSet<Collision>();
export function wasmSoloWorldOf(col: Collision, pickups: boolean): WasmSoloWorld | null {
  if (!float32 || soloRefused.has(col)) return null;
  let m: WasmMap | null;
  try {
    m = wasmMapOf(col);
  } catch (e) {
    soloRefused.add(col);
    throw e;
  }
  if (m === null) return null;
  let pair = soloWorlds.get(m);
  if (pair === undefined) soloWorlds.set(m, (pair = [undefined, undefined]));
  const k = pickups ? 1 : 0;
  return (pair[k] ??= new WasmSoloWorld(m, pickups));
}

export const REC = { T: 0, MET_AT0: 1, MET_AT1: 2, FLAGS: 3, ZONE0: 4, ZONE1: 5, TAPE_SLOTS: 6, TAPE_PTR: 7, END_TICKS: 8, STATE: 16 } as const;

export const STAT = { SIM_TICKS: 0, CHUNKS: 1, MACRO_CHUNKS: 2, CELLS: 3, CREATED: 4, REPLACED: 5, DROPPED: 6, BEST_SCORE: 7, MAX_CELLS: 8, KEY_CLASH: 9, CLASSES: 10, MAX_SLOTS: 11, DEC_HH: 12, DEC_FLY: 13, DEC_HOLD: 14, DEC_HELD: 15, END_HH: 16, ANOMALY: 17, CLASS_VISITS: 20, LEN: 38 } as const;

export const EX_CLASSES = 18;

export const EX_RUN_BUDGET = 0;
export const EX_RUN_MORE = 1;
export const EX_RUN_FOUND = 2;

export const EX_END_UNSOUND = 0;
export const EX_END_MISMATCH = 1;
export const EX_END_FOUND = 2;

export const EX_CFG_LEN = 56;

export const EX_SLOT_LEN = 6;

export const CL = { SLOT_INTS: 5, END: 0, DEAD: 1, T: 2, TICKS: 3, TEES: 4, TEE: 11 } as const;

export function wasmFieldGrid(col: Collision, field: (x: number, y: number) => number): Float64Array | null {
  const W = col.width;
  const H = col.height;
  const grid = new Float64Array(W * H);
  for (let ty = 0; ty < H; ty++) for (let tx = 0; tx < W; tx++) grid[ty * W + tx] = field(tx * 32 + 16, ty * 32 + 16);
  let g = 0x2545f491;
  const draw = (n: number): number => {
    g = (Math.imul(g, 1664525) + 1013904223) >>> 0;
    return (g / 4294967296) * n;
  };
  for (let k = 0; k < 4096; k++) {
    const px = draw(W * 32);
    const py = draw(H * 32);
    if (!Object.is(field(px, py), grid[Math.floor(py / 32) * W + Math.floor(px / 32)])) return null;
  }
  for (const [px, py] of [[-1, 16], [16, -1], [W * 32, 16], [16, H * 32], [-1000, -1000], [W * 32 + 500, H * 32 + 500]]) if (field(px, py) !== Infinity) return null;
  return grid;
}

export class WasmExplorer {
  readonly sim: WasmDuoSim;
  private readonly map: WasmMap;
  private readonly ex: Exports;
  private readonly e: number;
  private readonly recAt: number;
  private readonly statAt: number;
  private readonly ancAt: number;
  private readonly stride: number;

  end: () => number = () => EX_END_UNSOUND;
  anchors: ((x: number, y: number) => readonly number[]) | null = null;
  anchorMax = 0;

  constructor(sim: WasmDuoSim, cfg: readonly number[], longHold: readonly number[], fieldGrid: Float64Array, slotAims: readonly number[], throwAims: readonly number[], rays: readonly number[]) {
    this.sim = sim;
    this.map = sim.world.map;
    this.ex = this.map.exports;
    this.stride = sim.flatStride;
    const ex = this.ex;
    const cp = ex.ddsim_alloc(EX_CFG_LEN * 8);
    const lp = ex.ddsim_alloc(Math.max(1, longHold.length) * 8);
    let m = this.map.f64();
    for (let k = 0; k < EX_CFG_LEN; k++) m[cp / 8 + k] = cfg[k] ?? 0;
    for (let k = 0; k < longHold.length; k++) m[lp / 8 + k] = longHold[k];
    this.e = ex.ex_new(sim.world.handle, cp, lp, longHold.length);
    ex.ddsim_free(cp, EX_CFG_LEN * 8);
    ex.ddsim_free(lp, Math.max(1, longHold.length) * 8);
    m = this.map.f64();
    m.set(fieldGrid, ex.ex_ptr(this.e, 0) / 8);
    m.set(slotAims, ex.ex_ptr(this.e, 1) / 8);
    m.set(throwAims, ex.ex_ptr(this.e, 2) / 8);
    m.set(rays, ex.ex_ptr(this.e, 10) / 8);
    this.recAt = ex.ex_ptr(this.e, 3) / 8;
    this.ancAt = ex.ex_ptr(this.e, 5) / 8;
    this.statAt = ex.ex_ptr(this.e, 11) / 8;
  }

  setGoal(g: { zone: readonly { x0: number; y0: number; x1: number; y1: number }[]; spots: readonly { tx: number; ty: number }[]; stop: boolean; enter?: boolean; pass?: boolean; minSpeed?: { dx: number; dy: number; v: number }; beyond?: { cost: Float64Array; width: number; max: number; tx: number; ty: number; radius: number } }): void {
    const ms = g.minSpeed;
    const b = g.beyond;
    const bits = (g.enter === true ? 1 : 0) | (g.pass === true ? 2 : 0) | (g.stop ? 4 : 0) | (ms !== undefined ? 8 : 0) | (b !== undefined ? 16 : 0);
    this.ex.ex_goal(this.e, bits, ms?.dx ?? 0, ms?.dy ?? 0, ms?.v ?? 0, b?.tx ?? 0, b?.ty ?? 0, b?.radius ?? 0, b?.width ?? 0, b?.max ?? 0, g.zone.length, g.spots.length, b?.cost.length ?? 0);
    const m = this.map.f64();
    const zp = this.ex.ex_ptr(this.e, 7) / 8;
    g.zone.forEach((z, k) => {
      m[zp + 4 * k] = z.x0;
      m[zp + 4 * k + 1] = z.y0;
      m[zp + 4 * k + 2] = z.x1;
      m[zp + 4 * k + 3] = z.y1;
    });
    const sp = this.ex.ex_ptr(this.e, 8) / 8;
    g.spots.forEach((p, k) => {
      m[sp + 2 * k] = p.tx;
      m[sp + 2 * k + 1] = p.ty;
    });
    if (b !== undefined) m.set(b.cost, this.ex.ex_ptr(this.e, 9) / 8);
  }

  rec(): Float64Array {
    const m = this.map.f64();
    return m.subarray(this.recAt, this.recAt + REC.STATE + 2 * this.stride);
  }

  root(start: Float64Array, flags: number): void {
    this.map.syncClock();
    this.map.f64().set(start.subarray(0, 2 * this.stride), this.recAt + REC.STATE);
    this.ex.ex_root(this.e, flags);
  }

  run(rng: number, quota: number): number {
    this.map.onEnd = (): number => this.end();
    this.map.onAnchors = (x: number, y: number): number => {
      const a = this.anchors === null ? [] : this.anchors(x, y);
      const n = Math.min(a.length, this.anchorMax);
      const m = this.map.f64();
      for (let k = 0; k < n; k++) m[this.ancAt + k] = a[k];
      return n;
    };
    return this.ex.ex_run(this.e, rng, quota);
  }

  stats(): Float64Array {
    return this.map.f64().slice(this.statAt, this.statAt + STAT.LEN);
  }

  tapeSlots(): Int32Array {
    const r = this.rec();
    const at = r[REC.TAPE_PTR] / 4;
    return new Int32Array(this.ex.memory.buffer).slice(at, at + r[REC.TAPE_SLOTS] * EX_SLOT_LEN);
  }

  climbInit(start: Float64Array, flags: number, maxSlots: number): void {
    this.map.f64().set(start.subarray(0, 2 * this.stride), this.recAt + REC.STATE);
    this.ex.cl_init(this.e, flags, maxSlots);
    this.planAt = this.ex.ex_ptr(this.e, 12) / 4;
    this.planLen = maxSlots * 2 * CL.SLOT_INTS;
    this.outAt = this.ex.ex_ptr(this.e, 13) / 8;
  }
  private planAt = 0;
  private planLen = 0;
  private outAt = 0;

  climbPlan(): Int32Array {
    return new Int32Array(this.ex.memory.buffer, this.planAt * 4, this.planLen);
  }
  climbOut(): Float64Array {
    return this.map.f64().subarray(this.outAt, this.outAt + CL.TEES + 2 * CL.TEE);
  }

  climbPlay(nSlots: number, first: number, rec: number, from: number): number {
    this.map.onEnd = (): number => this.end();
    return this.ex.cl_play(this.e, nSlots, first, rec, from);
  }

  climbAdopt(): void {
    this.ex.cl_adopt(this.e);
  }

  dispose(): void {
    this.ex.ex_free(this.e);
    this.map.onEnd = () => {
      throw new Error("wasmSim: js_end with no explorer");
    };
    this.map.onAnchors = () => 0;
  }
}
