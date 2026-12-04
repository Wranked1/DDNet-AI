// ddsim: the duo solver's physics hot path (src/core, the float physics) in Rust for WebAssembly, byte-exact with the
// TypeScript core. See src/core/wasmSim.ts for the JS side (how the map is handed over, how a chunk is played) and
// world.rs / map.rs for what is ported.
//
// The interface is plain `extern "C"` functions over the module's linear memory, no bindings crate: the JS wrapper asks for
// buffers (ddsim_alloc), writes the map's layers and the states into them through typed-array views, and calls the exports.
// One instance holds one map and any number of worlds on it (handles). WebAssembly runs one thread per instance, so the
// globals below are only ever touched by one caller at a time.

pub mod clock;
pub mod explore;
pub mod js;
pub mod map;
pub mod world;

use explore::*;
use map::*;
use std::cell::UnsafeCell;
use world::*;

struct Global<T>(UnsafeCell<T>);
// one thread per WebAssembly instance (see the header)
unsafe impl<T> Sync for Global<T> {}

static MAP: Global<Option<Map>> = Global(UnsafeCell::new(None));
// (a freed world or explorer leaves None, and its handle is given again by the next new one)
static WORLDS: Global<Vec<Option<World>>> = Global(UnsafeCell::new(Vec::new()));
static EXPLORERS: Global<Vec<Option<Explorer>>> = Global(UnsafeCell::new(Vec::new()));

#[allow(clippy::mut_from_ref)]
fn map_mut() -> &'static mut Map {
    unsafe { (*MAP.0.get()).as_mut().expect("map_new first") }
}
fn map_ref() -> &'static Map {
    unsafe { (*MAP.0.get()).as_ref().expect("map_new first") }
}
#[allow(clippy::mut_from_ref)]
fn world(h: u32) -> &'static mut World {
    unsafe { (&mut *WORLDS.0.get())[h as usize].as_mut().expect("a freed world") }
}

// ---- memory ---------------------------------------------------------------------------------------------------------------

// A buffer of `bytes` bytes, 8-aligned (an f64 view can be laid on it), zeroed; freed with ddsim_free(ptr, bytes).
#[no_mangle]
pub extern "C" fn ddsim_alloc(bytes: u32) -> *mut u8 {
    let words = (bytes as usize).div_ceil(8).max(1);
    let mut v: Vec<u64> = vec![0; words];
    let p = v.as_mut_ptr() as *mut u8;
    std::mem::forget(v);
    p
}

#[no_mangle]
pub extern "C" fn ddsim_free(ptr: *mut u8, bytes: u32) {
    let words = (bytes as usize).div_ceil(8).max(1);
    unsafe {
        drop(Vec::from_raw_parts(ptr as *mut u64, words, words));
    }
}

// ---- the map ----------------------------------------------------------------------------------------------------------------

// A new map of w x h tiles (replacing any; the worlds made on the old one must not be used again).
#[no_mangle]
pub extern "C" fn map_new(w: i32, h: i32) {
    unsafe {
        *MAP.0.get() = Some(Map::new(w, h));
        (*WORLDS.0.get()).clear();
        (*EXPLORERS.0.get()).clear();
    }
}

// The bytes of u8 layer `kind` (map.rs L_*), w * h of them, zeroed on first ask; the wrapper writes the Collision's into it.
#[no_mangle]
pub extern "C" fn map_layer_ptr(kind: u32) -> *mut u8 {
    let m = map_mut();
    let n = m.n;
    let v = &mut m.u8s[kind as usize];
    if v.len() != n {
        *v = vec![0; n];
    }
    v.as_mut_ptr()
}

// The summed-area table `kind` (0 exists, 1 solid, 2 hook), (w + 1) * (h + 1) u32.
#[no_mangle]
pub extern "C" fn map_sat_ptr(kind: u32) -> *mut u32 {
    let m = map_mut();
    let len = (m.w as usize + 1) * (m.h as usize + 1);
    let v = match kind {
        0 => &mut m.exists_sat,
        1 => &mut m.solid_sat,
        _ => &mut m.hook_sat,
    };
    if v.len() != len {
        *v = vec![0; len];
    }
    v.as_mut_ptr()
}

// The speedup directions per tile (axis 0: x, 1: y), w * h f64.
#[no_mangle]
pub extern "C" fn map_speedup_dir_ptr(axis: u32) -> *mut f64 {
    let m = map_mut();
    let n = m.n;
    let v = if axis == 0 { &mut m.speedup_dir_x } else { &mut m.speedup_dir_y };
    if v.len() != n {
        *v = vec![0.0; n];
    }
    v.as_mut_ptr()
}

// The tuning: 257 sets of NP f64, zones 0 .. 255 (tuningOfZone) then TUNING.
static TUNING_BUF: Global<Vec<f64>> = Global(UnsafeCell::new(Vec::new()));
#[no_mangle]
pub extern "C" fn map_tuning_ptr() -> *mut f64 {
    unsafe {
        let v = &mut *TUNING_BUF.0.get();
        if v.len() != 257 * NP {
            *v = vec![0.0; 257 * NP];
        }
        v.as_mut_ptr()
    }
}

// Each switch number's default status (n = highest + 1 bytes).
#[no_mangle]
pub extern "C" fn map_switch_default_ptr(n: u32) -> *mut u8 {
    let m = map_mut();
    m.switch_default = vec![0; n as usize];
    m.switch_default.as_mut_ptr()
}

// The button numbers (Collision.switchButtonNumbers), `count` u32.
static BUTTONS_BUF: Global<Vec<u32>> = Global(UnsafeCell::new(Vec::new()));
#[no_mangle]
pub extern "C" fn map_buttons_ptr(count: u32) -> *mut u32 {
    unsafe {
        let v = &mut *BUTTONS_BUF.0.get();
        *v = vec![0; count.max(1) as usize];
        v.as_mut_ptr()
    }
}

// The first exit of tele number `number` (kind 0: TELEOUT, 1: TELECHECKOUT).
#[no_mangle]
pub extern "C" fn map_tele_out(kind: u32, number: u32, x: f64, y: f64) {
    let m = map_mut();
    let n = number as usize;
    if n < 256 {
        if kind == 0 {
            m.tele_out[n] = Some((x, y));
        } else {
            m.tele_check_out[n] = Some((x, y));
        }
    }
}

// One light of the map's clockwork (clockwork.ts Light, as it was parsed: the numbers its constructor took and made), in the list's order.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn map_clock_light(tile_x: f64, tile_y: f64, layer: f64, number: f64, x0: f64, y0: f64, rot0: f64, length: f64, angular: f64, speed: f64, curve: f64, steady: i32) {
    let m = map_mut();
    m.clock().lights.push(clock::Light::new(tile_x, tile_y, layer, number, x0, y0, rot0, length, angular, speed, curve, steady != 0));
    m.has_clock = true;
}

// One crazy shotgun's bullet (clockwork.ts CrazyBullet as it was made), in the list's order.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn map_clock_bullet(layer: f64, number: f64, x0: f64, y0: f64, dir_x0: f64, dir_y0: f64, bouncing: f64, curvature: f64, speed: f64, explosive: i32) {
    let m = map_mut();
    m.clock().bullets.push(clock::Bullet::new(layer, number, x0, y0, dir_x0, dir_y0, bouncing, curvature, speed, explosive != 0));
    m.has_clock = true;
}

// One dragger (clockwork.ts Dragger as it was made), in the list's order (Dragger.index), with its rank (Dragger.rank).
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn map_clock_dragger(layer: f64, number: f64, x0: f64, y0: f64, strength: f64, ignore_walls: i32, steady: i32, rank: f64) {
    let m = map_mut();
    m.clock().draggers.push(clock::Dragger::new(layer, number, x0, y0, strength, ignore_walls != 0, steady != 0, rank));
    m.has_clock = true;
}

// One plasma turret (clockwork.ts Gun as it was made), in the list's order (Gun.index), with its rank (Gun.rank).
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn map_clock_gun(layer: f64, number: f64, x0: f64, y0: f64, freeze: i32, explosive: i32, rank: f64, steady: i32) {
    let m = map_mut();
    m.clock().guns.push(clock::Gun::new(layer, number, x0, y0, freeze != 0, explosive != 0, rank, steady != 0));
    m.has_clock = true;
}

// The clock's base (clockwork.ts Clockwork.base: the server tick at world tick 0).
#[no_mangle]
pub extern "C" fn map_clock_base(base: f64) {
    map_mut().clock().base = base;
}

// One pickup of the map, in the list's order.
#[no_mangle]
pub extern "C" fn map_pickup(id: i32, tile: u32, x: f64, y: f64, number: f64, moving: i32) {
    map_mut().pickups.push(Pickup { id, tile: tile as u8, number, x, y, moving: moving != 0 });
}

// A moving pickup's slider (clockwork.ts Clockwork.pickupSliders: with the full clockwork), by the pickup's id, in id order.
#[no_mangle]
pub extern "C" fn map_pickup_slider(id: u32, x0: f64, y0: f64) {
    let m = map_mut();
    m.clock().pickup_sliders.push((id as usize, clock::Slider::new(x0, y0, false)));
    m.has_clock = true;
}

// The settings, after the layers: `cfg` (map_finish's CFG_* ints), then the tuning and the buttons from their buffers.
#[no_mangle]
pub extern "C" fn map_finish(cfg: *const i32, button_count: u32) -> i32 {
    let c = unsafe { std::slice::from_raw_parts(cfg, 25) };
    let m = map_mut();
    m.has_front = c[0] != 0;
    m.has_tele = c[1] != 0;
    m.has_speedup = c[2] != 0;
    m.has_speedup_type = c[3] != 0;
    m.has_tune = c[4] != 0;
    m.tuned = c[5] != 0;
    m.has_switch = c[6] != 0;
    m.has_doors = c[7] != 0;
    m.has_stoppers = c[8] != 0;
    m.has_hook_through = c[9] != 0;
    m.no_weak_hook = c[10] != 0;
    m.highest_switch = c[11];
    m.stride = c[12] as usize;
    m.ninja_off = c[13];
    m.has_hook_tele = c[14] != 0;
    // THE MAP'S RULES (wasmSim.ts: bit 0 sv_hit, 1 sv_endless_drag, 2 sv_old_teleport_hook, 3 sv_old_teleport_weapons, 4
    // sv_teleport_hold_hook, 5 sv_teleport_lose_weapons, 6 sv_deepfly, 7 sv_solo_server, 8 sv_reset_pickups; then sv_freeze_delay and the
    // hook's tele type)
    let bits = c[15];
    m.rule_hit = bits & 1 != 0;
    m.endless_drag = bits & 2 != 0;
    m.old_tele = bits & (4 | 8) != 0;
    m.old_tele_weapons = bits & 8 != 0;
    m.tele_hold_hook = bits & 16 != 0;
    m.tele_lose_weapons = bits & 32 != 0;
    m.deepfly = bits & 64 != 0;
    m.solo_server = bits & 128 != 0;
    m.reset_pickups = bits & 256 != 0;
    m.freeze_delay = c[16] as f64;
    m.hook_tele_type = c[17] as u8;
    // where a tee's dragger numbers start in its flat state (world.ts draggerFlatOffsetOf), -1 on a map without draggers
    m.drag_off = c[18];
    // and its telegun number (world.ts telegunFlatOffsetOf), -1 on a map without the telegun in play
    m.telegun_off = c[19];
    // and its plasma block (world.ts plasmaFlatOffsetOf, -1 on a map without plasma turrets) and the bullets of a tee it keeps
    // (plasmaSlotsOf)
    m.plasma_off = c[20];
    m.plasma_slots = c[21].max(0) as usize;
    // sv_plasma_range + 28 in float (clockwork.ts Clockwork.plasmaReach) and the turrets' rate (Clockwork.plasmaRate)
    m.plasma_reach = js::f(js::f(c[22] as f64) + 28.0);
    m.plasma_rate = c[23] as f64;
    // sv_dragger_range (clockwork.ts Clockwork.draggerReach: (range - 28.0f) + 28, the pick; .draggerRelease: the range, the beam's hold)
    m.dragger_reach = js::f(js::f(js::f(c[24] as f64) - 28.0) + 28.0);
    m.dragger_release = js::f(c[24] as f64);
    let t = unsafe { &*TUNING_BUF.0.get() };
    if t.len() != 257 * NP {
        return -2;
    }
    for z in 0..256 {
        m.zone_sets[z].copy_from_slice(&t[z * NP..(z + 1) * NP]);
    }
    m.default_tuning.copy_from_slice(&t[256 * NP..257 * NP]);
    let b = unsafe { &*BUTTONS_BUF.0.get() };
    if b.len() < button_count as usize {
        return -3;
    }
    m.switch_buttons = b[..button_count as usize].iter().map(|&x| x as usize).collect();
    if m.switch_default.len() != (m.highest_switch + 1) as usize {
        m.switch_default = vec![1; (m.highest_switch + 1) as usize];
    }
    // The layers every map has (the game layer, its flags, the derived tables) must be there; a layer the map has not (front, tele,
    // speedup, tune, switch, doors) is left unmade: every read of one is behind its has_* (map.rs), so it costs nothing.
    for k in [L_TILES, L_FLAGS, L_TILE_FLAGS, L_RESTRICT_CELL, L_RESTRICT_NEAR, L_DEATH_NEAR, L_EXISTS] {
        if m.u8s[k as usize].len() != m.n {
            return -5;
        }
    }
    let needs: [(bool, &[u32]); 6] = [
        (m.has_front, &[L_FRONT_INDEX, L_FRONT_FLAGS]),
        (m.has_tele, &[L_TELE_TYPE, L_TELE_NUMBER]),
        (m.has_speedup, &[L_SPEEDUP_FORCE, L_SPEEDUP_MAX]),
        (m.has_speedup_type, &[L_SPEEDUP_TYPE]),
        (m.has_tune, &[L_TUNE_NUMBER, L_TUNE_TYPE]),
        (m.has_switch, &[L_SW_NUMBER, L_SW_TYPE, L_SW_DELAY, L_DOOR_INDEX, L_DOOR_NUMBER]),
    ];
    for (has, kinds) in needs {
        for &k in kinds {
            if has && m.u8s[k as usize].len() != m.n {
                return -6;
            }
        }
    }
    let len = (m.w as usize + 1) * (m.h as usize + 1);
    for v in [&mut m.exists_sat, &mut m.solid_sat, &mut m.hook_sat] {
        if v.len() != len {
            return -1;
        }
    }
    if m.has_speedup && (m.speedup_dir_x.len() != m.n || m.speedup_dir_y.len() != m.n) {
        return -7;
    }
    if m.w <= 0 || m.h <= 0 {
        return -4;
    }
    if m.has_doors {
        m.build_door_near();
    }
    if m.has_hook_tele {
        if !m.has_tele {
            return -8;
        }
        m.build_hook_tele_sat();
    }
    m.seal();
    m.build_pickup_index();
    0
}

// ---- the worlds ------------------------------------------------------------------------------------------------------------

// A duo world on the map (duoReplay.ts duoWorld): `opts` bit 0 pickups, 1 immediate wish, 2 sv_hit, 3 sv_no_weak_hook.
#[no_mangle]
pub extern "C" fn world_new(respawn_delay: f64, opts: u32) -> u32 {
    let m = map_ref();
    let w = World::new(m, respawn_delay, opts & 1 != 0, opts & 2 != 0, opts & 4 != 0, opts & 8 != 0);
    unsafe { put_slot(&mut *WORLDS.0.get(), w) }
}

// The first free slot of `v`, or a new one.
fn put_slot<T>(v: &mut Vec<Option<T>>, x: T) -> u32 {
    if let Some(i) = v.iter().position(|s| s.is_none()) {
        v[i] = Some(x);
        return i as u32;
    }
    v.push(Some(x));
    (v.len() - 1) as u32
}

// A world given back (WasmDuoSim.dispose): its handle is free for the next world_new.
#[no_mangle]
pub extern "C" fn world_free(h: u32) {
    unsafe {
        if let Some(s) = (&mut *WORLDS.0.get()).get_mut(h as usize) {
            *s = None;
        }
    }
}

// duoReplay.ts loadJoint: both tees' flat states (2 x stride f64 at `st`), their input edges cleared and the hidden flags put.
#[no_mangle]
pub extern "C" fn world_load_joint(h: u32, st: *const f64, flags: i32) {
    let m = map_ref();
    let s = m.stride;
    let buf = unsafe { std::slice::from_raw_parts(st, 2 * s) };
    let w = world(h);
    w.anomaly = 0;
    w.load_flat(m, 0, &buf[0..s]);
    w.load_flat(m, 1, &buf[s..2 * s]);
    w.clear_input_edges(0, 0.0, 0.0);
    w.clear_input_edges(1, 0.0, 0.0);
    w.set_hidden_flags(0, flags & 7);
    w.set_hidden_flags(1, (flags >> 3) & 7);
}

// SimWorld.loadFlat / saveFlat of one tee (stride f64 at `p`).
#[no_mangle]
pub extern "C" fn world_load_flat(h: u32, tee: u32, p: *const f64) {
    let m = map_ref();
    let buf = unsafe { std::slice::from_raw_parts(p, m.stride) };
    let w = world(h);
    // (a load starts a play: an anomaly of the last one is forgotten, as world_load_joint does)
    w.anomaly = 0;
    w.load_flat(m, tee as usize, buf);
}
#[no_mangle]
pub extern "C" fn world_save_flat(h: u32, tee: u32, p: *mut f64) {
    let m = map_ref();
    let buf = unsafe { std::slice::from_raw_parts_mut(p, m.stride) };
    world(h).save_flat(m, tee as usize, buf);
}

// Both tees into 2 x stride f64 at `p`.
#[no_mangle]
pub extern "C" fn world_save_joint(h: u32, p: *mut f64) {
    let m = map_ref();
    let s = m.stride;
    let buf = unsafe { std::slice::from_raw_parts_mut(p, 2 * s) };
    let w = world(h);
    w.save_flat(m, 0, &mut buf[0..s]);
    w.save_flat(m, 1, &mut buf[s..2 * s]);
}

// SimWorld.setInput: 10 f64 at `p` (direction, targetX, targetY, jump, fire, hook, playerFlags, wantedWeapon, nextWeapon, prevWeapon).
#[no_mangle]
pub extern "C" fn world_set_input(h: u32, tee: u32, p: *const f64) {
    let s = unsafe { std::slice::from_raw_parts(p, 10) };
    world(h).set_input(tee as usize, &Input::from_slice(s));
}

#[no_mangle]
pub extern "C" fn world_step(h: u32) {
    world(h).step(map_ref());
}

// Both tees' inputs (20 f64 at `p`: tee 0's 10, then tee 1's) and one step: one call per tick for a caller that steps tick by tick.
#[no_mangle]
pub extern "C" fn world_step_inputs(h: u32, p: *const f64) {
    let s = unsafe { std::slice::from_raw_parts(p, 20) };
    let w = world(h);
    w.set_input(0, &Input::from_slice(&s[0..10]));
    w.set_input(1, &Input::from_slice(&s[10..20]));
    w.step(map_ref());
}

// What a tick-by-tick search reads of both tees (WasmDuoSim): per tee VIEW_FIELDS f64 at `p`: posX, posY, velX, velY, hookState,
// hookedPlayer, jumped, freezeTicksLeft, alive, deepFrozen, reload, liveFrozen, hammerHitDisabled, solo, hookHitDisabled, tune zone.
pub const VIEW_FIELDS: usize = 16;
#[no_mangle]
pub extern "C" fn world_view(h: u32, p: *mut f64) {
    let w = world(h);
    let v = unsafe { std::slice::from_raw_parts_mut(p, 2 * VIEW_FIELDS) };
    for i in 0..2 {
        let r = &w.tees[i];
        let o = i * VIEW_FIELDS;
        let b = |x: bool| if x { 1.0 } else { 0.0 };
        v[o] = r.pos_x;
        v[o + 1] = r.pos_y;
        v[o + 2] = r.vel_x;
        v[o + 3] = r.vel_y;
        v[o + 4] = r.hook_state;
        v[o + 5] = r.hooked_player;
        v[o + 6] = r.jumped;
        v[o + 7] = r.freeze_ticks_left;
        v[o + 8] = b(r.alive);
        v[o + 9] = b(r.deep_frozen);
        v[o + 10] = r.reload_timer;
        v[o + 11] = b(r.live_frozen);
        v[o + 12] = b(r.hammer_hit_disabled);
        v[o + 13] = b(r.solo);
        v[o + 14] = b(r.hook_hit_disabled);
        v[o + 15] = r.tune_zone;
    }
}

// SimWorld.setHiddenFlags of one tee.
#[no_mangle]
pub extern "C" fn world_set_hidden_flags(h: u32, tee: u32, bits: i32) {
    world(h).set_hidden_flags(tee as usize, bits);
}

// The per-tick summary's numbers per tee (world_play).
pub const SUMMARY_FIELDS: usize = 8;

// Plays `ticks` ticks of both tees' inputs (`inputs`: ticks x 2 x 10 f64, tee 0's then tee 1's per tick): for each, setInput
// for both tees and one step. `states` (when not null): the joint flat state after every tick (ticks x 2 x stride f64).
// `summary` (when not null): after every tick, per tee, posX, posY, velX, velY, freezeTicksLeft, alive, hookState,
// hookedPlayer. Returns the ticks played. When the world did something this port does not simulate (world_anomaly(h) is then
// not 0) it stops on that tick: the return is the ticks played before it (their states and summaries written), and the
// world's state is not the TS core's any more: the caller stops there (the explorer ends its chunk, as at a death; a caller
// that needs the rest plays it with the TS core).
#[no_mangle]
pub extern "C" fn world_play(h: u32, inputs: *const f64, ticks: u32, states: *mut f64, summary: *mut f64) -> i32 {
    let m = map_ref();
    let s = m.stride;
    let w = world(h);
    let n = ticks as usize;
    let inp = unsafe { std::slice::from_raw_parts(inputs, n * 20) };
    let mut st = if states.is_null() { None } else { Some(unsafe { std::slice::from_raw_parts_mut(states, n * 2 * s) }) };
    let mut sm = if summary.is_null() { None } else { Some(unsafe { std::slice::from_raw_parts_mut(summary, n * 2 * SUMMARY_FIELDS) }) };
    for t in 0..n {
        w.set_input(0, &Input::from_slice(&inp[t * 20..t * 20 + 10]));
        w.set_input(1, &Input::from_slice(&inp[t * 20 + 10..t * 20 + 20]));
        w.step(m);
        if w.anomaly != 0 {
            return t as i32;
        }
        if let Some(st) = st.as_deref_mut() {
            let o = t * 2 * s;
            w.save_flat(m, 0, &mut st[o..o + s]);
            w.save_flat(m, 1, &mut st[o + s..o + 2 * s]);
        }
        if let Some(sm) = sm.as_deref_mut() {
            for i in 0..2 {
                let o = (t * 2 + i) * SUMMARY_FIELDS;
                let r = &w.tees[i];
                sm[o] = r.pos_x;
                sm[o + 1] = r.pos_y;
                sm[o + 2] = r.vel_x;
                sm[o + 3] = r.vel_y;
                sm[o + 4] = r.freeze_ticks_left;
                sm[o + 5] = if r.alive { 1.0 } else { 0.0 };
                sm[o + 6] = r.hook_state;
                sm[o + 7] = r.hooked_player;
            }
        }
    }
    n as i32
}

// duoReplay.ts jointFlagsOf: tee 0's three hidden flags, then tee 1's << 3.
#[no_mangle]
pub extern "C" fn world_hidden_flags(h: u32) -> i32 {
    let w = world(h);
    w.hidden_flags_of(0) | (w.hidden_flags_of(1) << 3)
}

#[no_mangle]
pub extern "C" fn world_tune_zone(h: u32, tee: u32) -> f64 {
    world(h).tees[tee as usize].tune_zone
}
#[no_mangle]
pub extern "C" fn world_set_tune_zone(h: u32, tee: u32, zone: f64) {
    world(h).set_tune_zone(tee as usize, zone);
}
#[no_mangle]
pub extern "C" fn world_clear_input_edges(h: u32, tee: u32, fire: f64, wish: f64) {
    world(h).clear_input_edges(tee as usize, fire, wish);
}
#[no_mangle]
pub extern "C" fn world_anomaly(h: u32) -> i32 {
    world(h).anomaly
}

// ---- the solo search's rope rays (pathfind.ts PathSearcher.anchorsFrom with PathSearchOpts.wasm) ----------------------------------

// The rope's rays (pathfind.ts THROW_DIRS), the numbers rays_hook writes per ray (the collision flags, outPos x and y), and where a ray
// starts (pathfind.ts anchorsFrom: 42 px from the tee's centre).
pub const RAY_COUNT: usize = 64;
pub const RAY_FIELDS: usize = 3;
const RAY_START_PX: f64 = 42.0;

// The rays' directions (cos, sin pairs: pathfind.ts ANG_X / ANG_Y, the engine's own Math.cos and Math.sin), written by the wrapper.
static RAY_ANG: Global<[f64; 2 * RAY_COUNT]> = Global(UnsafeCell::new([0.0; 2 * RAY_COUNT]));
#[no_mangle]
pub extern "C" fn rays_ang_ptr() -> *mut f64 {
    unsafe { (*RAY_ANG.0.get()).as_mut_ptr() }
}

// anchorsFrom's rays from (x, y): ray i from (x + cos * 42, y + sin * 42) to (x + cos * reach, y + sin * reach), the hook's ray
// (Map::intersect_line_hook32: intersectLineHook's float path, the numbers computed in the TS order); per ray, 3 f64 at `out`: its
// collision flags (0: none) and where it stopped (outPos).
#[no_mangle]
pub extern "C" fn rays_hook(x: f64, y: f64, reach: f64, out: *mut f64) {
    let m = map_ref();
    let ang = unsafe { &*RAY_ANG.0.get() };
    let o = unsafe { std::slice::from_raw_parts_mut(out, RAY_COUNT * RAY_FIELDS) };
    for i in 0..RAY_COUNT {
        let (ax, ay) = (ang[2 * i], ang[2 * i + 1]);
        let r = m.intersect_line_hook32(x + ax * RAY_START_PX, y + ay * RAY_START_PX, x + ax * reach, y + ay * reach);
        o[RAY_FIELDS * i] = r.collision as f64;
        o[RAY_FIELDS * i + 1] = r.x;
        o[RAY_FIELDS * i + 2] = r.y;
    }
}

// The rope's aims (pathfind.ts macroInput's `Math.round(ANG_X[a] * 256)`, `Math.round(ANG_Y[a] * 256)` pairs), written by the wrapper.
static RAY_AIM: Global<[f64; 2 * RAY_COUNT]> = Global(UnsafeCell::new([0.0; 2 * RAY_COUNT]));
#[no_mangle]
pub extern "C" fn rays_aim_ptr() -> *mut f64 {
    unsafe { (*RAY_AIM.0.get()).as_mut_ptr() }
}

// The per-tick summary of world_solo_expand: posX, posY, velX, velY, freezeTicksLeft, alive.
pub const SOLO_SUMMARY: usize = 6;
// The ticks a solo macro takes at most (pathfind.ts MACRO_TICKS).
pub const SOLO_MACRO_TICKS: usize = 4;
// A plain macro's codes (pathfind.ts encodeMacro: direction, jump, rope, aim in 12 bits; FIRE_FLAG 1 << 12 and ARM_FLAG 1 << 22 are the
// TS core's).
const SOLO_PLAIN_CODES: f64 = 4096.0;

// THE SOLO SEARCH'S EXPANSION (pathfind.ts PathSearcher with PathSearchOpts.wasm): the `n` macros of one node, each played for tee 0 from
// the node's state (stride f64 at `load`, loaded again before each, as playEdge loads it), its inputs those of pathfind.ts macroInput
// (a plain macro: the direction, the jump on ticks 0-1, the rope held, held on ticks 0-1, or thrown at aim `ang` at once when it was
// idle at the macro's start and from tick 2 on; the aim straight up otherwise; no fire, no wish), `lens[k]` ticks (1 .. 4). Per macro:
// `played[k]` the ticks played (fewer when the tee died: the summary of its last tick says so), or -1 when not played (a code with fire or
// an arm, a length out of range, or an anomaly of the world: the caller plays that macro with the TS core); the summary of each tick at
// `summary` + (k * SOLO_MACRO_TICKS + t) * SOLO_SUMMARY; and, when the macro played all its ticks, tee 0's flat state after them at
// `states` + k * stride.
#[allow(clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn world_solo_expand(h: u32, load: *const f64, n: u32, codes: *const f64, lens: *const f64, summary: *mut f64, states: *mut f64, played: *mut f64) {
    let m = map_ref();
    let s = m.stride;
    let w = world(h);
    let n = n as usize;
    let buf = unsafe { std::slice::from_raw_parts(load, s) };
    let codes = unsafe { std::slice::from_raw_parts(codes, n) };
    let lens = unsafe { std::slice::from_raw_parts(lens, n) };
    let sm = unsafe { std::slice::from_raw_parts_mut(summary, n * SOLO_MACRO_TICKS * SOLO_SUMMARY) };
    let st = unsafe { std::slice::from_raw_parts_mut(states, n * s) };
    let pl = unsafe { std::slice::from_raw_parts_mut(played, n) };
    let aim = unsafe { &*RAY_AIM.0.get() };
    for k in 0..n {
        let code = codes[k];
        let len = lens[k];
        if !(code >= 0.0 && code < SOLO_PLAIN_CODES && code == code.trunc()) || !(len >= 1.0 && len <= SOLO_MACRO_TICKS as f64 && len == len.trunc()) {
            pl[k] = -1.0;
            continue;
        }
        let c = code as i32;
        let len = len as usize;
        w.anomaly = 0;
        w.load_flat(m, 0, buf);
        // (macroInput's startIdle: the rope idle in the state the macro starts from)
        let start_idle = w.tees[0].hook_state == 0.0;
        let dir = ((c & 3) - 1) as f64;
        let jump = (c >> 2) & 1;
        let hook = (c >> 3) & 7;
        let ang = ((c >> 6) & 63) as usize;
        let mut p = len as f64;
        for t in 0..len {
            let mut inp = [dir, 0.0, -1.0, if jump == 1 && t < 2 { 1.0 } else { 0.0 }, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
            if hook == 1 {
                inp[5] = 1.0;
            } else if hook == 3 {
                inp[5] = if t < 2 { 1.0 } else { 0.0 };
            } else if hook == 2 {
                inp[5] = if start_idle || t >= 2 { 1.0 } else { 0.0 };
                inp[1] = aim[2 * ang];
                inp[2] = aim[2 * ang + 1];
            }
            w.set_input(0, &Input::from_slice(&inp));
            w.step(m);
            if w.anomaly != 0 {
                p = -1.0;
                break;
            }
            let r = &w.tees[0];
            let o = (k * SOLO_MACRO_TICKS + t) * SOLO_SUMMARY;
            sm[o] = r.pos_x;
            sm[o + 1] = r.pos_y;
            sm[o + 2] = r.vel_x;
            sm[o + 3] = r.vel_y;
            sm[o + 4] = r.freeze_ticks_left;
            sm[o + 5] = if r.alive { 1.0 } else { 0.0 };
            if !r.alive {
                p = (t + 1) as f64;
                break;
            }
        }
        pl[k] = p;
        if p == len as f64 {
            w.save_flat(m, 0, &mut st[k * s..(k + 1) * s]);
        }
    }
}

// ---- the float oracle's pieces (test/fixtures/floatOracle.json) -------------------------------------------------------------

// CharacterCore.tickDeferred32 of one tee of a world, alone.
#[no_mangle]
pub extern "C" fn test_tick_deferred(h: u32, tee: u32) {
    world(h).test_tick_deferred(map_ref(), tee as usize);
}

// CharacterCore.move32 of one tee of a world, alone (no quantize).
#[no_mangle]
pub extern "C" fn test_move(h: u32, tee: u32) {
    world(h).test_move(map_ref(), tee as usize);
}

// world.ts hammerStart32 + hammerHit32: 1 and the speed after the hit in out[0..2], or 0 for a miss.
#[allow(clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn test_hammer(mx: f64, my: f64, tx: f64, ty: f64, px: f64, py: f64, vx: f64, vy: f64, mr: f64, strength: f64, out: *mut f64) -> i32 {
    let (sx, sy) = hammer_start32(mx, my, tx, ty);
    match hammer_hit32(sx, sy, mx, my, px, py, vx, vy, mr, strength) {
        Some((x, y)) => {
            unsafe {
                *out = x;
                *out.add(1) = y;
            }
            1
        }
        None => 0,
    }
}

// Math.hypot as the module computes it itself (explore.rs hypot_own: V8's algorithm) and as its explorer asks it (hypot: its own, or
// the engine's once ddsim_hypot_by_js(1) said so): the wrapper's check on load and the tests'.
#[no_mangle]
pub extern "C" fn test_hypot_own(x: f64, y: f64) -> f64 {
    hypot_own(x, y)
}
#[no_mangle]
pub extern "C" fn test_hypot(x: f64, y: f64) -> f64 {
    hypot(x, y)
}
#[no_mangle]
pub extern "C" fn ddsim_hypot_by_js(on: i32) {
    HYPOT_BY_JS.store(on != 0, std::sync::atomic::Ordering::Relaxed);
}

// ---- the explorer (explore.rs) ------------------------------------------------------------------------------------------------

#[allow(clippy::mut_from_ref)]
fn explorer(e: u32) -> &'static mut Explorer {
    unsafe { (&mut *EXPLORERS.0.get())[e as usize].as_mut().expect("a freed explorer") }
}

// An explorer on world `h`: `cfg` its options (explore.rs CFG_LEN numbers: duoExplore.ts wasmExplorerOf), `long_hold` the long holds'
// lengths.
#[no_mangle]
pub extern "C" fn ex_new(h: u32, cfg: *const f64, long_hold: *const f64, n_long: u32) -> u32 {
    let m = map_ref();
    let c = unsafe { std::slice::from_raw_parts(cfg, CFG_LEN) };
    let lh = unsafe { std::slice::from_raw_parts(long_hold, n_long as usize) };
    let x = Explorer::new(h as usize, c, lh, m, m.stride);
    unsafe { put_slot(&mut *EXPLORERS.0.get(), x) }
}

// An explorer given back (WasmExplorer.dispose).
#[no_mangle]
pub extern "C" fn ex_free(e: u32) {
    unsafe {
        if let Some(s) = (&mut *EXPLORERS.0.get()).get_mut(e as usize) {
            *s = None;
        }
    }
}

// The explorer's buffers: 0 the field per tile (f64), 1 the raw slots' fixed aims (2 x angles f64), 2 the anchor throws' aims (128 f64),
// 3 the record (f64: explore.rs REC_*), 5 the anchors js_anchors writes (f64), 7 the goal's boxes (4 f64 each), 8 its spots (2 f64 each),
// 9 its beyond cost table (f64), 10 the 64 rope rays' directions (cos, sin: pathfind.ts ANG_X / ANG_Y), 11 the run's counters (f64:
// STAT_*), 12 the climb's plan (i32: CL_SLOT_INTS a slot a tee) and 13 its play's outcome (f64: CL_*), both made by cl_init. The goal's
// are made by ex_goal. (The tapes of an end are where the record says: REC_TAPE_PTR.)
#[no_mangle]
pub extern "C" fn ex_ptr(e: u32, kind: u32) -> *mut u8 {
    let x = explorer(e);
    match kind {
        0 => x.field.as_mut_ptr() as *mut u8,
        1 => x.slot_aims.as_mut_ptr() as *mut u8,
        2 => x.throw_aims.as_mut_ptr() as *mut u8,
        3 => x.record.as_mut_ptr() as *mut u8,
        5 => x.anchors.as_mut_ptr() as *mut u8,
        7 => x.goal.zones.as_mut_ptr() as *mut u8,
        8 => x.goal.spots.as_mut_ptr() as *mut u8,
        10 => x.ang.as_mut_ptr() as *mut u8,
        11 => x.stats.as_mut_ptr() as *mut u8,
        12 => x.climb.plan.as_mut_ptr() as *mut u8,
        13 => x.climb.out.as_mut_ptr() as *mut u8,
        9 => x.goal.beyond_cost.as_mut_ptr() as *mut u8,
        _ => panic!("ex_ptr: no such buffer"),
    }
}

// The goal (pathfind.ts PathGoal): `bits` 1 enter, 2 pass, 4 stop, 8 minSpeed (dx, dy, v), 16 beyond (tx, ty, radius, width, max); the
// boxes, spots and cost table are written after, through ex_ptr 7, 8, 9.
#[allow(clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn ex_goal(e: u32, bits: u32, msx: f64, msy: f64, msv: f64, btx: f64, bty: f64, brad: f64, bwidth: f64, bmax: f64, n_zones: u32, n_spots: u32, n_cost: u32) {
    let g = &mut explorer(e).goal;
    g.enter = bits & 1 != 0;
    g.pass = bits & 2 != 0;
    g.stop = bits & 4 != 0;
    g.min_speed = if bits & 8 != 0 { Some((msx, msy, msv)) } else { None };
    g.beyond = if bits & 16 != 0 { Some((btx, bty, brad, bwidth, bmax)) } else { None };
    g.zones = vec![0.0; 4 * n_zones as usize];
    g.spots = vec![0.0; 2 * n_spots as usize];
    g.beyond_cost = vec![0.0; n_cost as usize];
}

// The window's start (the joint state written in the record's state, `flags` its tees' flags) made the archive's root; after the goal
// and the tables are written, before the first ex_run.
#[no_mangle]
pub extern "C" fn ex_root(e: u32, flags: i32) {
    let x = explorer(e);
    let w = world(x.h as u32);
    x.root(map_ref(), w, flags);
}

// The explorer's loop (Explorer::run): chunks until the counted ticks are spent, an end is found or `quota` counted ticks have been
// spent since the call; `rng` (not negative) the random state to start from. The counters are in the stats buffer when it returns (RUN_*).
#[no_mangle]
pub extern "C" fn ex_run(e: u32, rng: f64, quota: f64) -> i32 {
    let x = explorer(e);
    let w = world(x.h as u32);
    let r = x.run(map_ref(), w, rng, quota);
    x.fill_stats();
    r
}

// THE CLIMB's play on an explorer's tables (explore.rs climb_init, climb_play, climb_adopt: duoClimb.ts): the window's start (the joint
// state written in the record's state, `flags` its tees' flags) and the room for a plan of `max_slots` slots; a play of the plan
// written in the plan buffer (0, or the anomaly's code); a candidate's snapshots made the current plan's.
#[no_mangle]
pub extern "C" fn cl_init(e: u32, flags: i32, max_slots: u32) {
    explorer(e).climb_init(map_ref(), flags, max_slots as usize);
}
#[no_mangle]
pub extern "C" fn cl_play(e: u32, n_slots: u32, first: u32, rec: i32, from: i32) -> i32 {
    let x = explorer(e);
    let w = world(x.h as u32);
    x.climb_play(map_ref(), w, n_slots as usize, first as usize, rec, from)
}
#[no_mangle]
pub extern "C" fn cl_adopt(e: u32) {
    explorer(e).climb_adopt();
}

// The sizes the JS wrapper lays its buffers out by (wasmSim.ts checks them on load): the flat stride without extras, the tuning
// parameters, the tune zones, a PlayerInput's numbers, the summary's and the view's numbers per tee, the record's state offset,
// the explorer's options, its counters and its classes, the solo expansion's ticks a macro and summary numbers a tick, the rope's rays.
static LAYOUT: [u32; 13] = [
    world::FLAT_STRIDE as u32,
    NP as u32,
    256,
    10,
    SUMMARY_FIELDS as u32,
    VIEW_FIELDS as u32,
    REC_STATE as u32,
    CFG_LEN as u32,
    STAT_LEN as u32,
    CLASS_COUNT as u32,
    SOLO_MACRO_TICKS as u32,
    SOLO_SUMMARY as u32,
    RAY_COUNT as u32,
];
#[no_mangle]
pub extern "C" fn ddsim_layout() -> *const u32 {
    LAYOUT.as_ptr()
}
