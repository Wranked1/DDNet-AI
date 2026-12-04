// The map: src/core/collision.ts (class Collision) for the questions the duo world's tick asks, in the float physics.
//
// Every table is handed over by the JS wrapper (src/core/wasmSim.ts) from a built Collision: the game layer, its flags byte per
// tile (Collision.flags), the front, tele, speedup, tune and switch layers, the door table, the derived tables of 1c6bb1b
// (Collision.derived(): the summed-area tables and the per-cell bits) and the pickups. Nothing of the map is derived again
// here, so the tables are the TS core's own; what is ported is the code that reads them.

use crate::clock::Clock;
use crate::js::*;
use std::cell::UnsafeCell;

// src/core/tuning.ts tile numbers.
pub const TILE_SOLID: u8 = 1;
pub const TILE_DEATH: u8 = 2;
pub const TILE_FREEZE: u8 = 9;
pub const TILE_UNFREEZE: u8 = 11;
pub const TILE_DFREEZE: u8 = 12;
pub const TILE_DUNFREEZE: u8 = 13;
pub const TILE_WALLJUMP: u8 = 16;
pub const TILE_EHOOK_ENABLE: u8 = 17;
pub const TILE_EHOOK_DISABLE: u8 = 18;
pub const TILE_HIT_ENABLE: u8 = 19;
pub const TILE_HIT_DISABLE: u8 = 20;
pub const TILE_SOLO_ENABLE: u8 = 21;
// mapitems.h TILE_START (sv_reset_pickups: world.ts onStartTile)
pub const TILE_START: u8 = 33;
pub const TILE_SOLO_DISABLE: u8 = 22;
pub const TILE_JUMP: u8 = 7;
pub const TILE_SWITCHTIMEDOPEN: u8 = 22;
pub const TILE_SWITCHTIMEDCLOSE: u8 = 23;
pub const TILE_SWITCHOPEN: u8 = 24;
pub const TILE_SWITCHCLOSE: u8 = 25;
pub const TILE_TELEINEVIL: u8 = 10;
pub const TILE_TELEIN: u8 = 26;
pub const TILE_TELECHECK: u8 = 29;
pub const TILE_TELECHECKIN: u8 = 31;
pub const TILE_TELECHECKINEVIL: u8 = 63;
pub const TILE_REFILL_JUMPS: u8 = 32;
pub const TILE_SPEED_BOOST_OLD: u8 = 28;
pub const TILE_SPEED_BOOST: u8 = 29;
pub const TILE_STOP: u8 = 60;
pub const TILE_STOPS: u8 = 61;
pub const TILE_STOPA: u8 = 62;
pub const TILE_THROUGH_CUT: u8 = 5;
pub const TILE_THROUGH: u8 = 6;
pub const TILE_THROUGH_ALL: u8 = 66;
pub const TILE_THROUGH_DIR: u8 = 67;
pub const TILE_NPC_DISABLE: u8 = 88;
pub const TILE_UNLIMITED_JUMPS_DISABLE: u8 = 89;
pub const TILE_JETPACK_DISABLE: u8 = 90;
pub const TILE_NPH_DISABLE: u8 = 91;
pub const TILE_NPC_ENABLE: u8 = 104;
pub const TILE_UNLIMITED_JUMPS_ENABLE: u8 = 105;
pub const TILE_JETPACK_ENABLE: u8 = 106;
pub const TILE_NPH_ENABLE: u8 = 107;
pub const TILE_LFREEZE: u8 = 144;
pub const TILE_LUNFREEZE: u8 = 145;
const ENTITY_OFFSET: u8 = 255 - 16 * 4;
pub const TILE_ENTITY_ARMOR_1: u8 = ENTITY_OFFSET + 6;
pub const TILE_ENTITY_HEALTH_1: u8 = ENTITY_OFFSET + 7;
pub const TILE_ENTITY_WEAPON_SHOTGUN: u8 = ENTITY_OFFSET + 8;
pub const TILE_ENTITY_WEAPON_GRENADE: u8 = ENTITY_OFFSET + 9;
pub const TILE_ENTITY_POWERUP_NINJA: u8 = ENTITY_OFFSET + 10;
pub const TILE_ENTITY_WEAPON_LASER: u8 = ENTITY_OFFSET + 11;
pub const TILE_ENTITY_ARMOR_SHOTGUN: u8 = ENTITY_OFFSET + 35;
pub const TILE_ENTITY_ARMOR_GRENADE: u8 = ENTITY_OFFSET + 36;
pub const TILE_ENTITY_ARMOR_NINJA: u8 = ENTITY_OFFSET + 37;
pub const TILE_ENTITY_ARMOR_LASER: u8 = ENTITY_OFFSET + 38;

// CTile::m_Flags rotations (tuning.ts).
const TILEFLAG_XFLIP: u8 = 1;
const TILEFLAG_YFLIP: u8 = 2;
const TILEFLAG_ROTATE: u8 = 8;
const ROTATION_0: u8 = 0;
const ROTATION_90: u8 = TILEFLAG_ROTATE;
const ROTATION_180: u8 = TILEFLAG_XFLIP | TILEFLAG_YFLIP;
const ROTATION_270: u8 = TILEFLAG_XFLIP | TILEFLAG_YFLIP | TILEFLAG_ROTATE;

pub const CANTMOVE_LEFT: i32 = 1;
pub const CANTMOVE_RIGHT: i32 = 2;
pub const CANTMOVE_UP: i32 = 4;
pub const CANTMOVE_DOWN: i32 = 8;

// The CFLAG_* encoding of getCollisionAt (tuning.ts).
pub const CFLAG_SOLID: i32 = 1;
pub const CFLAG_DEATH: i32 = 2;
pub const CFLAG_NOHOOK: i32 = 4;
// IntersectLineTeleHook's TILE_TELEINHOOK (tuning.ts CFLAG_TELEINHOOK), and the tele layer's hook teleporter.
pub const CFLAG_TELEINHOOK: i32 = 16;
pub const TILE_TELEINHOOK: u8 = 15;

// GetMoveRestrictions' directions: here, then right, down, left, up.
const MR_DX: [f64; 5] = [0.0, 1.0, 0.0, -1.0, 0.0];
const MR_DY: [f64; 5] = [0.0, 0.0, 1.0, 0.0, -1.0];
const MR_MASK: [i32; 5] = [0, CANTMOVE_RIGHT, CANTMOVE_DOWN, CANTMOVE_LEFT, CANTMOVE_UP];

// Samples per skipped run of a ray (collision.ts RAY_RUN).
const RAY_RUN: i64 = 16;
// The longest stretch of a move's steps looked at at once for a free stretch (move_box32), and the samples per skipped run of the
// anti-skip scan (get_map_indices32).
const MOVE_RUN: usize = 64;
const SCAN_RUN: i64 = 16;

// The number of tuning parameters, in the order of Object.keys(TUNING) (tuning.ts); src/core/wasmSim.ts writes them in this
// order and checks it against TUNING.
pub const NP: usize = 47;
pub const T_GROUND_CONTROL_SPEED: usize = 0;
pub const T_GROUND_CONTROL_ACCEL: usize = 1;
pub const T_GROUND_FRICTION: usize = 2;
pub const T_GROUND_JUMP_IMPULSE: usize = 3;
pub const T_AIR_JUMP_IMPULSE: usize = 4;
pub const T_AIR_CONTROL_SPEED: usize = 5;
pub const T_AIR_CONTROL_ACCEL: usize = 6;
pub const T_AIR_FRICTION: usize = 7;
pub const T_HOOK_LENGTH: usize = 8;
pub const T_HOOK_FIRE_SPEED: usize = 9;
pub const T_HOOK_DRAG_ACCEL: usize = 10;
pub const T_HOOK_DRAG_SPEED: usize = 11;
pub const T_GRAVITY: usize = 12;
pub const T_VELRAMP_START: usize = 13;
pub const T_VELRAMP_RANGE: usize = 14;
pub const T_VELRAMP_CURVATURE: usize = 15;
pub const T_PLAYER_COLLISION: usize = 31;
pub const T_PLAYER_HOOKING: usize = 32;
pub const T_JETPACK_STRENGTH: usize = 33;
pub const T_EXPLOSION_STRENGTH: usize = 35;
pub const T_HAMMER_STRENGTH: usize = 36;
pub const T_HOOK_DURATION: usize = 37;
pub const T_HAMMER_FIRE_DELAY: usize = 38;
pub const T_GUN_FIRE_DELAY: usize = 39;
pub const T_SHOTGUN_FIRE_DELAY: usize = 40;
pub const T_GRENADE_FIRE_DELAY: usize = 41;
pub const T_LASER_FIRE_DELAY: usize = 42;
pub const T_NINJA_FIRE_DELAY: usize = 43;
pub const T_HAMMER_HIT_FIRE_DELAY: usize = 44;
pub const T_GROUND_ELASTICITY_X: usize = 45;
pub const T_GROUND_ELASTICITY_Y: usize = 46;

pub type Tuning = [f64; NP];

// A pickup of the map (collision.ts Pickup): creation order id, the entity tile, its tile centre.
#[derive(Clone, Copy)]
pub struct Pickup {
    pub id: i32,
    pub tile: u8,
    // the switch number of a switch layer's pickup (collision.ts Pickup.number; 0: always there)
    pub number: f64,
    pub x: f64,
    pub y: f64,
    // collision.ts Pickup.moving: over a TILE_CP / TILE_CP_F (it slides with the full clockwork: Clock.pickup_sliders)
    pub moving: bool,
}

// A layer the wrapper fills (map_layer_ptr's kinds). The front, tele, speedup, tune, switch and door ones exist only on a map that has
// them, and are read only behind the matching has_*.
pub const L_TILES: u32 = 0;
pub const L_FLAGS: u32 = 1;
pub const L_TILE_FLAGS: u32 = 2;
pub const L_FRONT_INDEX: u32 = 3;
pub const L_FRONT_FLAGS: u32 = 4;
pub const L_TELE_TYPE: u32 = 5;
pub const L_TELE_NUMBER: u32 = 6;
pub const L_SPEEDUP_FORCE: u32 = 7;
pub const L_SPEEDUP_MAX: u32 = 8;
pub const L_SPEEDUP_TYPE: u32 = 9;
pub const L_TUNE_NUMBER: u32 = 10;
pub const L_TUNE_TYPE: u32 = 11;
pub const L_SW_NUMBER: u32 = 12;
pub const L_SW_TYPE: u32 = 13;
pub const L_SW_DELAY: u32 = 14;
pub const L_DOOR_INDEX: u32 = 15;
pub const L_DOOR_NUMBER: u32 = 16;
pub const L_RESTRICT_CELL: u32 = 17;
pub const L_RESTRICT_NEAR: u32 = 18;
pub const L_DEATH_NEAR: u32 = 19;
pub const L_EXISTS: u32 = 20;
// (made here, not handed over: a door cell within one cell, see door_near)
pub const L_DOOR_NEAR: u32 = 21;
pub const L_COUNT_U8: u32 = 22;

pub struct Map {
    pub w: i32,
    pub h: i32,
    pub n: usize,
    // the u8 layers by kind (L_*); an empty Vec where the map has none
    pub u8s: Vec<Vec<u8>>,
    // each layer's first byte, set by map_finish once every layer has its w * h bytes (they are never written again): the hot reads
    // go through these, with no bounds check, as every index they are given is a cell of the map (clamped, or checked by the caller)
    pub ptrs: [*const u8; L_COUNT_U8 as usize],
    // summed-area tables (w + 1) x (h + 1): exists, solid, hook
    pub exists_sat: Vec<u32>,
    pub solid_sat: Vec<u32>,
    pub hook_sat: Vec<u32>,
    // the speedup's direction per tile (Collision.speedupAt's dirX, dirY, in float)
    pub speedup_dir_x: Vec<f64>,
    pub speedup_dir_y: Vec<f64>,
    pub has_front: bool,
    pub has_tele: bool,
    pub has_speedup: bool,
    pub has_speedup_type: bool,
    pub has_tune: bool,
    pub has_switch: bool,
    pub has_doors: bool,
    pub has_stoppers: bool,
    pub has_hook_through: bool,
    // a hook teleporter (TILE_TELEINHOOK with a number) somewhere (Collision.hasHookTele), and their cells summed (built here)
    pub has_hook_tele: bool,
    pub hook_tele_sat: Vec<u32>,
    // the tele type the hook goes through (Collision.hookTeleType): TILE_TELEINHOOK, or TILE_TELEIN under sv_old_teleport_hook
    pub hook_tele_type: u8,
    pub no_weak_hook: bool,
    // THE MAP'S RULES (collision.ts MapRules, map_finish's cfg): sv_freeze_delay's seconds, sv_hit, sv_endless_drag, sv_old_teleport_hook
    // or sv_old_teleport_weapons (old_tele), sv_teleport_hold_hook, sv_teleport_lose_weapons, sv_deepfly, sv_solo_server
    pub freeze_delay: f64,
    pub rule_hit: bool,
    pub endless_drag: bool,
    pub old_tele: bool,
    // sv_old_teleport_weapons alone: the clockwork's bullets take the plain teleporters (clock.rs, clockwork.ts CrazyBullet)
    pub old_tele_weapons: bool,
    pub tele_hold_hook: bool,
    pub tele_lose_weapons: bool,
    pub deepfly: bool,
    pub solo_server: bool,
    // sv_reset_pickups (MapRules.resetPickups): ResetPickups on the start tile (world.ts handleTile)
    pub reset_pickups: bool,
    // collision.tuned, the tuning of each zone (tuningOfZone) and TUNING
    pub tuned: bool,
    pub zone_sets: Vec<Tuning>,
    pub default_tuning: Tuning,
    // the switch numbers: the highest, the button numbers (Collision.switchButtonNumbers), each number's default status
    pub highest_switch: i32,
    pub switch_buttons: Vec<usize>,
    pub switch_default: Vec<u8>,
    // the first exit of each tele number (TELEOUT, TELECHECKOUT): Collision.teleOutsFor(n)[0], teleCheckOutsFor(n)[0]
    pub tele_out: Vec<Option<(f64, f64)>>,
    pub tele_check_out: Vec<Option<(f64, f64)>>,
    pub pickups: Vec<Pickup>,
    pub pickup_head: Vec<i32>,
    pub pickup_chain: Vec<i32>,
    // per tile: a pickup lies within two tiles (5 x 5 tiles around it), the whole of what pickups_within looks at from a tee in it
    pub pickup_near: Vec<u8>,
    // the duo world's flat stride and where the ninja numbers start (-1: no ninja pickup)
    pub stride: usize,
    pub ninja_off: i32,
    // where the dragger numbers start (world.ts draggerFlatOffsetOf; -1: no draggers): the stride's last stride - drag_off numbers
    pub drag_off: i32,
    // world.ts telegunFlatOffsetOf: the flat state's telegun number, -1 on a map without the telegun in play
    pub telegun_off: i32,
    // where THE PLASMA BLOCK starts (world.ts plasmaFlatOffsetOf; -1: no plasma turrets) and its slots (plasmaSlotsOf); its turrets are
    // the clock's
    pub plasma_off: i32,
    pub plasma_slots: usize,
    // clockwork.ts Clockwork.plasmaReach and .plasmaRate (sv_plasma_range + 28, 50 / sv_plasma_per_sec)
    pub plasma_reach: f64,
    pub plasma_rate: f64,
    // clockwork.ts Clockwork.draggerReach and .draggerRelease (sv_dragger_range)
    pub dragger_reach: f64,
    pub dragger_release: f64,
    // the map's clockwork (clock.rs: clockwork.ts's lights and crazy shotgun bullets, filled in as the worlds ask), and whether it
    // has any
    pub has_clock: bool,
    pub clock: UnsafeCell<Clock>,
}

// GetMoveRestrictionsRaw (collision.ts moveRestrictionsRaw).
fn move_restrictions_raw(tile: u8, flags: u8) -> i32 {
    let flags = flags & (TILEFLAG_XFLIP | TILEFLAG_YFLIP | TILEFLAG_ROTATE);
    if tile == TILE_STOP {
        return match flags {
            ROTATION_0 => CANTMOVE_DOWN,
            ROTATION_90 => CANTMOVE_LEFT,
            ROTATION_180 => CANTMOVE_UP,
            ROTATION_270 => CANTMOVE_RIGHT,
            x if x == TILEFLAG_YFLIP ^ ROTATION_0 => CANTMOVE_UP,
            x if x == TILEFLAG_YFLIP ^ ROTATION_90 => CANTMOVE_RIGHT,
            x if x == TILEFLAG_YFLIP ^ ROTATION_180 => CANTMOVE_DOWN,
            x if x == TILEFLAG_YFLIP ^ ROTATION_270 => CANTMOVE_LEFT,
            _ => 0,
        };
    }
    if tile == TILE_STOPS {
        return match flags {
            ROTATION_0 | ROTATION_180 => CANTMOVE_DOWN | CANTMOVE_UP,
            x if x == TILEFLAG_YFLIP ^ ROTATION_0 || x == TILEFLAG_YFLIP ^ ROTATION_180 => CANTMOVE_DOWN | CANTMOVE_UP,
            ROTATION_90 | ROTATION_270 => CANTMOVE_LEFT | CANTMOVE_RIGHT,
            x if x == TILEFLAG_YFLIP ^ ROTATION_90 || x == TILEFLAG_YFLIP ^ ROTATION_270 => CANTMOVE_LEFT | CANTMOVE_RIGHT,
            _ => 0,
        };
    }
    if tile == TILE_STOPA {
        return CANTMOVE_LEFT | CANTMOVE_RIGHT | CANTMOVE_UP | CANTMOVE_DOWN;
    }
    0
}

// The static GetMoveRestrictions (collision.ts moveRestrictionsFor).
#[inline]
fn move_restrictions_for(direction: usize, tile: u8, flags: u8) -> i32 {
    let result = move_restrictions_raw(tile, flags);
    if direction == 0 && tile == TILE_STOP {
        return result;
    }
    result & MR_MASK[direction]
}

// ClampVel (collision.ts clampVel): the components a stopper forbids zeroed. `mr` is the bit mask as the TS holds it (a number).
#[inline(always)]
pub fn clamp_vel(mr: f64, x: f64, y: f64) -> (f64, f64) {
    let m = to_int32(mr);
    let mut x = x;
    let mut y = y;
    if x > 0.0 && (m & CANTMOVE_RIGHT) != 0 {
        x = 0.0;
    }
    if x < 0.0 && (m & CANTMOVE_LEFT) != 0 {
        x = 0.0;
    }
    if y > 0.0 && (m & CANTMOVE_DOWN) != 0 {
        y = 0.0;
    }
    if y < 0.0 && (m & CANTMOVE_UP) != 0 {
        y = 0.0;
    }
    (x, y)
}

// A ray's hit (collision.ts intersectLine*: { collision, outPos }).
pub struct Hit {
    pub collision: i32,
    pub x: f64,
    pub y: f64,
}

impl Map {
    pub fn new(w: i32, h: i32) -> Map {
        let n = (w.max(0) as usize) * (h.max(0) as usize);
        let mut u8s = Vec::with_capacity(L_COUNT_U8 as usize);
        for _ in 0..L_COUNT_U8 {
            u8s.push(Vec::new());
        }
        Map {
            w,
            h,
            n,
            u8s,
            ptrs: [std::ptr::null(); L_COUNT_U8 as usize],
            exists_sat: Vec::new(),
            solid_sat: Vec::new(),
            hook_sat: Vec::new(),
            speedup_dir_x: Vec::new(),
            speedup_dir_y: Vec::new(),
            has_front: false,
            has_tele: false,
            has_speedup: false,
            has_speedup_type: false,
            has_tune: false,
            has_switch: false,
            has_doors: false,
            has_stoppers: false,
            has_hook_through: false,
            has_hook_tele: false,
            hook_tele_sat: Vec::new(),
            hook_tele_type: TILE_TELEINHOOK,
            no_weak_hook: false,
            freeze_delay: 3.0,
            rule_hit: true,
            endless_drag: false,
            old_tele: false,
            old_tele_weapons: false,
            tele_hold_hook: false,
            tele_lose_weapons: false,
            deepfly: true,
            solo_server: false,
            reset_pickups: false,
            tuned: false,
            zone_sets: vec![[0.0; NP]; 256],
            default_tuning: [0.0; NP],
            highest_switch: 0,
            switch_buttons: Vec::new(),
            switch_default: Vec::new(),
            tele_out: vec![None; 256],
            tele_check_out: vec![None; 256],
            pickups: Vec::new(),
            pickup_head: Vec::new(),
            pickup_chain: Vec::new(),
            pickup_near: Vec::new(),
            stride: 53,
            ninja_off: -1,
            drag_off: -1,
            telegun_off: -1,
            plasma_off: -1,
            plasma_slots: 0,
            plasma_reach: 728.0,
            plasma_rate: 16.0,
            dragger_reach: 700.0,
            dragger_release: 700.0,
            has_clock: false,
            clock: UnsafeCell::new(Clock::new()),
        }
    }

    // The clockwork's tables, to fill in: the module runs one call at a time, and nothing else holds them during a step.
    #[allow(clippy::mut_from_ref)]
    #[inline(always)]
    pub fn clock(&self) -> &mut Clock {
        unsafe { &mut *self.clock.get() }
    }

    // The door table dilated by one cell (as the TS's restrictNear for the stoppers): 1 where a door cell is within the 3 x 3 block.
    pub fn build_door_near(&mut self) {
        let (w, h) = (self.w as usize, self.h as usize);
        let mut near = vec![0u8; self.n];
        {
            let di = &self.u8s[L_DOOR_INDEX as usize];
            for y in 0..h {
                for x in 0..w {
                    if di[y * w + x] == 0 {
                        continue;
                    }
                    for ny in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                        for nx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                            near[ny * w + nx] = 1;
                        }
                    }
                }
            }
        }
        self.u8s[L_DOOR_NEAR as usize] = near;
    }

    // The hook teleporters' summed-area table (collision.ts intersectLineTeleHook's hookTeleSat, buildSat of the cells with a
    // hook_tele_type of a number), made from the tele layer.
    pub fn build_hook_tele_sat(&mut self) {
        let (w, h) = (self.w as usize, self.h as usize);
        let stride = w + 1;
        let mut sat = vec![0u32; stride * (h + 1)];
        {
            let tt = &self.u8s[L_TELE_TYPE as usize];
            let tn = &self.u8s[L_TELE_NUMBER as usize];
            for y in 0..h {
                let mut row = 0u32;
                for x in 0..w {
                    let i = y * w + x;
                    if tt[i] == self.hook_tele_type && tn[i] != 0 {
                        row += 1;
                    }
                    sat[(y + 1) * stride + x + 1] = sat[y * stride + x + 1] + row;
                }
            }
        }
        self.hook_tele_sat = sat;
    }

    // The pointers of the layers (map_finish, after every layer has its w * h bytes).
    pub fn seal(&mut self) {
        for k in 0..L_COUNT_U8 as usize {
            // (an unmade layer, length 0, is never read: see map_finish)
            assert!(self.u8s[k].len() == self.n || self.u8s[k].is_empty());
            self.ptrs[k] = self.u8s[k].as_ptr();
        }
    }

    // Layer `kind` at cell `i`: `i` is always a cell of the map (index_at and the scans clamp it, a caller checks the rest).
    #[inline(always)]
    pub fn at(&self, kind: u32, i: usize) -> u8 {
        debug_assert!(i < self.n);
        unsafe { *self.ptrs[kind as usize].add(i) }
    }
    #[inline(always)]
    pub fn tile(&self, i: usize) -> u8 {
        self.at(L_TILES, i)
    }
    #[inline(always)]
    fn flag(&self, i: usize) -> u8 {
        self.at(L_FLAGS, i)
    }

    // The pickup lookup (PickupMap's head and chain), built from the list as its constructor builds them.
    pub fn build_pickup_index(&mut self) {
        self.pickup_head = vec![-1; self.n];
        self.pickup_chain = vec![-1; self.pickups.len()];
        for k in (0..self.pickups.len()).rev() {
            let p = self.pickups[k];
            let cell = (((p.y - 16.0) / 32.0) * self.w as f64 + (p.x - 16.0) / 32.0) as usize;
            self.pickup_chain[k] = self.pickup_head[cell];
            self.pickup_head[cell] = k as i32;
        }
        let (w, h) = (self.w as i64, self.h as i64);
        self.pickup_near = vec![0; self.n];
        for p in self.pickups.iter() {
            let (px, py) = (((p.x - 16.0) / 32.0) as i64, ((p.y - 16.0) / 32.0) as i64);
            for y in (py - 2).max(0)..=(py + 2).min(h - 1) {
                for x in (px - 2).max(0)..=(px + 2).min(w - 1) {
                    self.pickup_near[(y * w + x) as usize] = 1;
                }
            }
        }
    }

    // The tuning a tee plays by: its zone's set (tuningOfZone: `zoneSets[zone] ?? TUNING`) on a tuned map, TUNING on any other
    // (SimWorld: a core keeps TUNING unless the map is tuned).
    #[inline(always)]
    pub fn tuning_of(&self, zone: f64) -> &Tuning {
        if !self.tuned {
            return &self.default_tuning;
        }
        match index_of(zone, 256) {
            Some(z) => &self.zone_sets[z],
            None => &self.default_tuning,
        }
    }

    // indexAt's column and row (collision.ts colAt / rowAt).
    #[inline(always)]
    fn col_at(&self, x: f64) -> i32 {
        let ix = if x > 0.0 { (x + 0.5).trunc() } else { (x - 0.5).trunc() };
        let mut nx = to_int32(ix) >> 5;
        if nx < 0 {
            nx = 0;
        } else if nx > self.w - 1 {
            nx = self.w - 1;
        }
        nx
    }

    #[inline(always)]
    fn row_at(&self, y: f64) -> i32 {
        let iy = if y > 0.0 { (y + 0.5).trunc() } else { (y - 0.5).trunc() };
        let mut ny = to_int32(iy) >> 5;
        if ny < 0 {
            ny = 0;
        } else if ny > self.h - 1 {
            ny = self.h - 1;
        }
        ny
    }

    // collision.ts indexAt.
    #[inline(always)]
    pub fn index_at(&self, x: f64, y: f64) -> usize {
        (self.row_at(y) * self.w + self.col_at(x)) as usize
    }

    // cellX / cellY (and the float ones): roundToInt then `>> 5`, clamped.
    #[inline(always)]
    fn cell_x(&self, v: f64) -> i32 {
        let c = to_int32(round_to_int(v)) >> 5;
        if c < 0 {
            0
        } else if c > self.w - 1 {
            self.w - 1
        } else {
            c
        }
    }
    #[inline(always)]
    fn cell_y(&self, v: f64) -> i32 {
        let c = to_int32(round_to_int(v)) >> 5;
        if c < 0 {
            0
        } else if c > self.h - 1 {
            self.h - 1
        } else {
            c
        }
    }
    #[inline(always)]
    fn cell_x32(&self, v: f64) -> i32 {
        let c = to_int32(round_to_int32(v)) >> 5;
        if c < 0 {
            0
        } else if c > self.w - 1 {
            self.w - 1
        } else {
            c
        }
    }
    #[inline(always)]
    fn cell_y32(&self, v: f64) -> i32 {
        let c = to_int32(round_to_int32(v)) >> 5;
        if c < 0 {
            0
        } else if c > self.h - 1 {
            self.h - 1
        } else {
            c
        }
    }

    // satCount: the set cells of `sat` in [cx0, cx1] x [cy0, cy1].
    #[inline(always)]
    fn sat_count(&self, sat: &[u32], cx0: i32, cy0: i32, cx1: i32, cy1: i32) -> u32 {
        let stride = (self.w + 1) as usize;
        let a = sat[(cy1 as usize + 1) * stride + cx1 as usize + 1];
        let b = sat[cy0 as usize * stride + cx0 as usize];
        let c = sat[cy0 as usize * stride + cx1 as usize + 1];
        let d = sat[(cy1 as usize + 1) * stride + cx0 as usize];
        a.wrapping_add(b).wrapping_sub(c).wrapping_sub(d)
    }

    // boxFree.
    #[inline(always)]
    fn box_free(&self, sat: &[u32], min_x: f64, max_x: f64, min_y: f64, max_y: f64) -> bool {
        if !(in_range(min_x) && in_range(max_x) && in_range(min_y) && in_range(max_y)) {
            return false;
        }
        self.sat_count(sat, self.cell_x(min_x), self.cell_y(min_y), self.cell_x(max_x), self.cell_y(max_y)) == 0
    }

    // runFree32: samples i..j of the float march all land in tiles `sat` does not count.
    #[inline(always)]
    #[allow(clippy::too_many_arguments)]
    fn run_free32(&self, sat: &[u32], x0: f64, y0: f64, rx: f64, ry: f64, end: f64, i: i64, j: i64) -> bool {
        let ai = f(i as f64 / end);
        let aj = f(j as f64 / end);
        let ax = f(x0 + f(rx * ai));
        let ay = f(y0 + f(ry * ai));
        let bx = f(x0 + f(rx * aj));
        let by = f(y0 + f(ry * aj));
        if !(in_range(ax) && in_range(ay) && in_range(bx) && in_range(by)) {
            return false;
        }
        let cax = self.cell_x32(ax);
        let cbx = self.cell_x32(bx);
        let cay = self.cell_y32(ay);
        let cby = self.cell_y32(by);
        self.sat_count(
            sat,
            if cax < cbx { cax } else { cbx },
            if cay < cby { cay } else { cby },
            if cax < cbx { cbx } else { cax },
            if cay < cby { cby } else { cay },
        ) == 0
    }

    // getCollisionAt: the CFLAG_* bits of the game layer at a pixel.
    #[inline(always)]
    fn get_collision_at(&self, x: f64, y: f64) -> i32 {
        let fl = self.flag(self.index_at(x, y));
        (if fl & 1 == 0 { 0 } else { CFLAG_SOLID }) | (if fl & 2 == 0 { 0 } else { CFLAG_NOHOOK }) | (if fl & 4 == 0 { 0 } else { CFLAG_DEATH })
    }

    #[inline(always)]
    fn check_point(&self, x: f64, y: f64) -> bool {
        (self.flag(self.index_at(x, y)) & 1) != 0
    }

    // isSolid / isAnyFreeze (freeze or deep freeze, either layer) at a pixel.
    #[inline(always)]
    pub fn is_solid(&self, x: f64, y: f64) -> bool {
        (self.flag(self.index_at(x, y)) & 1) != 0
    }
    #[inline(always)]
    pub fn is_any_freeze(&self, x: f64, y: f64) -> bool {
        (self.flag(self.index_at(x, y)) & 40) != 0
    }

    // isSolidEither: either foot on a wall, the row worked out once.
    #[inline(always)]
    pub fn is_solid_either(&self, xa: f64, xb: f64, y: f64) -> bool {
        let row = (self.row_at(y) * self.w) as usize;
        (self.flag(row + self.col_at(xa) as usize) & 1) != 0 || (self.flag(row + self.col_at(xb) as usize) & 1) != 0
    }

    // isDeath (game or front death).
    #[inline(always)]
    pub fn is_death(&self, x: f64, y: f64) -> bool {
        (self.flag(self.index_at(x, y)) & 68) != 0
    }

    // deathPossiblyNear.
    #[inline(always)]
    pub fn death_possibly_near(&self, x: f64, y: f64) -> bool {
        if !in_range(x) || !in_range(y) {
            return true;
        }
        self.at(L_DEATH_NEAR, self.index_at(x, y)) != 0
    }

    // deathPossiblyNear with indexAt(x, y) already worked out (`here`).
    #[inline(always)]
    pub fn death_possibly_near_at(&self, x: f64, y: f64, here: usize) -> bool {
        if !in_range(x) || !in_range(y) {
            return true;
        }
        self.at(L_DEATH_NEAR, here) != 0
    }

    // getTileIndex / getFrontTileIndex.
    #[inline(always)]
    pub fn get_tile_index(&self, x: f64, y: f64) -> u8 {
        self.tile(self.index_at(x, y))
    }
    #[inline(always)]
    pub fn get_front_tile_index(&self, x: f64, y: f64) -> u8 {
        if !self.has_front {
            return 0;
        }
        self.at(L_FRONT_INDEX, self.index_at(x, y))
    }

    // testBoxAt: the four corners' checkPoints by two columns and two rows.
    #[inline(always)]
    fn test_box_at(&self, x: f64, y: f64, half_x: f64, half_y: f64) -> bool {
        let w = self.w;
        let left = self.col_at(x - half_x);
        let right = self.col_at(x + half_x);
        let top = self.row_at(y - half_y) * w;
        let bottom = self.row_at(y + half_y) * w;
        ((self.flag((top + left) as usize) | self.flag((top + right) as usize) | self.flag((bottom + left) as usize) | self.flag((bottom + right) as usize)) & 1) != 0
    }

    // moveBox32 (the float MoveBox) for a box of `size` x `size`: (pos, vel) in, (pos, vel) out.
    //
    // In f32: every number the TS rounds here is a float already (pos, vel, fraction, the elasticity) and every operation is ONE
    // multiply, add, negation or square root of floats rounded with Math.fround, which is the f32 operation itself (a double holds
    // the exact result of one such operation on floats to well past the float's rounding point: 53 >= 2 x 24 + 2 bits), so the
    // f32 arithmetic below is the TS's to the bit. Only the box tests and the free-box check take the doubles of those floats, as
    // the TS does.
    // (the fifth: MoveBox's pGrounded, collision.ts moveBox: a hit from above with the ground's elasticity above 0 while falling)
    pub fn move_box32(&self, pos_x: f64, pos_y: f64, vel_x: f64, vel_y: f64, size: f64, el_x: f64, el_y: f64) -> (f64, f64, f64, f64, bool) {
        let mut grounded = false;
        let mut px = pos_x as f32;
        let mut py = pos_y as f32;
        let mut vx = vel_x as f32;
        let mut vy = vel_y as f32;
        let half_x = size * 0.5;
        let half_y = size * 0.5;

        let distance = (vx * vx + vy * vy).sqrt();
        // `int Max = (int)Distance;` (INT_MIN at or past 2^31)
        let max: f64 = if distance as f64 >= 2147483648.0 { -2147483648.0 } else { (distance as f64).trunc() };

        if distance as f64 > 0.00001 {
            let fraction = f(1.0 / (max + 1.0)) as f32;
            let elasticity_x = clamp(f(el_x), -1.0, 1.0) as f32;
            let elasticity_y = clamp(f(el_y), -1.0, 1.0) as f32;
            let max_i = max as i64;

            let pad_x = half_x.abs();
            let pad_y = half_y.abs();
            let (pxd, pyd, vxd, vyd) = (px as f64, py as f64, vx as f64, vy as f64);
            if self.box_free(
                &self.solid_sat,
                js_min(pxd, pxd + vxd) - pad_x - 2.0,
                js_max(pxd, pxd + vxd) + pad_x + 2.0,
                js_min(pyd, pyd + vyd) - pad_y - 2.0,
                js_max(pyd, pyd + vyd) + pad_y + 2.0,
            ) {
                let mut i = 0i64;
                while i <= max_i {
                    if vx == 0.0 && vy == 0.0 {
                        break;
                    }
                    let new_x = px + vx * fraction;
                    let new_y = py + vy * fraction;
                    if new_x == px && new_y == py {
                        break;
                    }
                    px = new_x;
                    py = new_y;
                    i += 1;
                }
                return (px as f64, py as f64, vx as f64, vy as f64, false);
            }

            // THE FREE STRETCHES (not in the TS; exact, as the free move above, for a part of the move): with no hit every step adds the
            // same (vx * fraction, vy * fraction) in float, and a float sum is monotone in its first term, so the positions of a
            // stretch are monotone per axis and every corner the stretch's tests take lies between the corners of its first and last
            // positions; colAt and rowAt are monotone, so when the tiles of that box hold no solid, no test of the stretch can hit
            // and the stretch is only its additions. The longest such stretch from where the move is (its freeness only shrinks as it
            // grows) is found by halving, played as additions, and the step after it is played as the TS plays every step.
            let mut xs = [0f32; MOVE_RUN];
            let mut ys = [0f32; MOVE_RUN];
            let mut i = 0i64;
            while i <= max_i {
                if vx == 0.0 && vy == 0.0 {
                    break;
                }
                let dx = vx * fraction;
                let dy = vy * fraction;
                // the next steps with no hit, to the move's end or MOVE_RUN of them; `stop`: the step after them changes nothing
                let mut n = 0usize;
                let mut qx = px;
                let mut qy = py;
                let mut stop = false;
                while n < MOVE_RUN && i + (n as i64) <= max_i {
                    let nx = qx + dx;
                    let ny = qy + dy;
                    if nx == qx && ny == qy {
                        stop = true;
                        break;
                    }
                    qx = nx;
                    qy = ny;
                    xs[n] = nx;
                    ys[n] = ny;
                    n += 1;
                }
                let free = |len: usize| -> bool {
                    let (a, b) = (xs[0], xs[len - 1]);
                    let (c, d) = (ys[0], ys[len - 1]);
                    let (lx, hx) = if a < b { (a, b) } else { (b, a) };
                    let (ly, hy) = if c < d { (c, d) } else { (d, c) };
                    self.box_free(&self.solid_sat, lx as f64 - half_x, hx as f64 + half_x, ly as f64 - half_y, hy as f64 + half_y)
                };
                let mut good = 0usize;
                if n > 0 {
                    // (from the move's start the whole stretch is the whole move, which the free check above has refused)
                    if i > 0 && free(n) {
                        good = n;
                    } else {
                        // the longest free prefix in 0 .. n - 1
                        let mut lo = 0usize;
                        let mut hi = n - 1;
                        while lo < hi {
                            let mid = (lo + hi).div_ceil(2);
                            if free(mid) {
                                lo = mid;
                            } else {
                                hi = mid - 1;
                            }
                        }
                        good = lo;
                    }
                }
                if good > 0 {
                    px = xs[good - 1];
                    py = ys[good - 1];
                    i += good as i64;
                }
                if good == n {
                    if stop {
                        break;
                    }
                    continue;
                }
                // the step that may hit, as the TS plays it (it changes the position: it is one of the n)
                let mut new_x = px + dx;
                let mut new_y = py + dy;
                if self.test_box_at(new_x as f64, new_y as f64, half_x, half_y) {
                    let mut hits = 0;
                    if self.test_box_at(px as f64, new_y as f64, half_x, half_y) {
                        if elasticity_y > 0.0 && vy > 0.0 {
                            grounded = true;
                        }
                        new_y = py;
                        vy *= -elasticity_y;
                        hits += 1;
                    }
                    if self.test_box_at(new_x as f64, py as f64, half_x, half_y) {
                        new_x = px;
                        vx *= -elasticity_x;
                        hits += 1;
                    }
                    if hits == 0 {
                        if elasticity_y > 0.0 && vy > 0.0 {
                            grounded = true;
                        }
                        new_y = py;
                        vy *= -elasticity_y;
                        new_x = px;
                        vx *= -elasticity_x;
                    }
                }
                px = new_x;
                py = new_y;
                i += 1;
            }
        }
        (px as f64, py as f64, vx as f64, vy as f64, grounded)
    }

    // getMapIndex: `(int)Pos / 32` (truncated), the index when a tile exists there, else -1.
    #[inline]
    pub fn get_map_index(&self, x: f64, y: f64) -> i64 {
        let nx = clamp((x.trunc() / 32.0).trunc(), 0.0, (self.w - 1) as f64);
        let ny = clamp((y.trunc() / 32.0).trunc(), 0.0, (self.h - 1) as f64);
        let index = ny * self.w as f64 + nx;
        match index_of(index, self.n) {
            Some(i) => {
                if self.at(L_EXISTS, i) != 0 {
                    i as i64
                } else {
                    -1
                }
            }
            None => -1,
        }
    }

    // tuneZoneAt: the tune zone at a position, 0 for none.
    #[inline]
    pub fn tune_zone_at(&self, x: f64, y: f64) -> f64 {
        if !self.has_tune {
            return 0.0;
        }
        let nx = clamp((x.trunc() / 32.0).trunc(), 0.0, (self.w - 1) as f64);
        let ny = clamp((y.trunc() / 32.0).trunc(), 0.0, (self.h - 1) as f64);
        let index = (ny * self.w as f64 + nx) as usize;
        if self.at(L_TUNE_TYPE, index) != 0 {
            self.at(L_TUNE_NUMBER, index) as f64
        } else {
            0.0
        }
    }

    // getMapIndices32 (the anti-skip scan, in float) into `out` (cleared first).
    pub fn get_map_indices32(&self, prev_x: f64, prev_y: f64, pos_x: f64, pos_y: f64, out: &mut Vec<usize>) {
        out.clear();
        let px = f(prev_x);
        let py = f(prev_y);
        let ddx = f(f(pos_x) - px);
        let ddy = f(f(pos_y) - py);
        let d = f(f(f(ddx * ddx) + f(ddy * ddy)).sqrt());
        let end = f(d + 1.0).trunc();
        let wm = (self.w - 1) as f64;
        let hm = (self.h - 1) as f64;
        if d == 0.0 {
            let nx = clamp((pos_x.trunc() / 32.0).trunc(), 0.0, wm);
            let ny = clamp((pos_y.trunc() / 32.0).trunc(), 0.0, hm);
            let index = (ny * self.w as f64 + nx) as usize;
            if self.at(L_EXISTS, index) != 0 {
                out.push(index);
            }
            return;
        }
        let lo_x = js_min(prev_x, pos_x) - 1.0;
        let hi_x = js_max(prev_x, pos_x) + 1.0;
        let lo_y = js_min(prev_y, pos_y) - 1.0;
        let hi_y = js_max(prev_y, pos_y) + 1.0;
        if in_range(lo_x) && in_range(hi_x) && in_range(lo_y) && in_range(hi_y) {
            let cx0 = clamp((lo_x.trunc() / 32.0).trunc(), 0.0, wm) as i32;
            let cx1 = clamp((hi_x.trunc() / 32.0).trunc(), 0.0, wm) as i32;
            let cy0 = clamp((lo_y.trunc() / 32.0).trunc(), 0.0, hm) as i32;
            let cy1 = clamp((hi_y.trunc() / 32.0).trunc(), 0.0, hm) as i32;
            if self.sat_count(&self.exists_sat, cx0, cy0, cx1, cy1) == 0 {
                return;
            }
        }
        // THE FREE RUNS (not in the TS; exact): sample k is px + ddx * (k / d) in float, monotone in k per axis (each operation is
        // monotone), and the tile of a sample is monotone in it, so the tiles of samples i .. j lie in the rectangle of the tiles of
        // samples i and j; a run whose rectangle holds no existing tile pushes nothing (and leaves lastIndex), and is skipped.
        let mut last_index: usize = 0;
        if !(end >= 0.0) || !(end < 4294967296.0) {
            return;
        }
        let end_i = end as i64;
        let tile_of = |k: i64| -> (f64, f64) {
            let a = f(k as f64 / d);
            let tx = f(px + f(ddx * a));
            let ty = f(py + f(ddy * a));
            (clamp((tx.trunc() / 32.0).trunc(), 0.0, wm), clamp((ty.trunc() / 32.0).trunc(), 0.0, hm))
        };
        let mut i = 0i64;
        while i < end_i {
            let j = if i + SCAN_RUN - 1 < end_i - 1 { i + SCAN_RUN - 1 } else { end_i - 1 };
            if j > i {
                let (ax, ay) = tile_of(i);
                let (bx, by) = tile_of(j);
                if !(ax.is_nan() || ay.is_nan() || bx.is_nan() || by.is_nan()) {
                    let (x0, x1) = if ax < bx { (ax, bx) } else { (bx, ax) };
                    let (y0, y1) = if ay < by { (ay, by) } else { (by, ay) };
                    if self.sat_count(&self.exists_sat, x0 as i32, y0 as i32, x1 as i32, y1 as i32) == 0 {
                        i = j + 1;
                        continue;
                    }
                }
            }
            while i <= j {
                let (nx, ny) = tile_of(i);
                let index = (ny * self.w as f64 + nx) as usize;
                i += 1;
                if last_index == index {
                    continue;
                }
                if self.at(L_EXISTS, index) != 0 {
                    out.push(index);
                    last_index = index;
                }
            }
        }
    }

    // getMoveRestrictions(pos, distance, overrideCenterIndex, doors): the stoppers, and the doors of the active switches in
    // `doors` (the team's status table) when given.
    pub fn get_move_restrictions(&self, x: f64, y: f64, distance: f64, override_center: i64, doors: Option<&[u8]>) -> i32 {
        let mut restrictions = self.get_stopper_restrictions(x, y, distance, override_center);
        let doors = match doors {
            Some(d) if self.has_doors => d,
            _ => return restrictions,
        };
        // (not in the TS; exact, as getStopperRestrictions' skip: with distance <= 30 the five probes lie within one cell of the
        // position's own, so with no door cell in that 3 x 3 block, and none under the overriding index, no probe sees a door)
        if distance >= 0.0 && distance <= 30.0 && in_range(x) && in_range(y) && self.at(L_DOOR_NEAR, self.index_at(x, y)) == 0 && (override_center < 0 || self.at(L_DOOR_INDEX, override_center as usize) == 0) {
            return restrictions;
        }
        for d in 0..5 {
            let mut index = self.index_at(x + MR_DX[d] * distance, y + MR_DY[d] * distance);
            if d == 0 && override_center >= 0 {
                index = override_center as usize;
            }
            if self.at(L_DOOR_INDEX, index) == 0 {
                continue;
            }
            let n = self.at(L_DOOR_NUMBER, index) as i32;
            if n <= self.highest_switch && doors[n as usize] == 1 {
                restrictions |= move_restrictions_for(d, TILE_STOPA, 0);
            }
        }
        restrictions
    }

    fn get_stopper_restrictions(&self, x: f64, y: f64, distance: f64, override_center: i64) -> i32 {
        if !self.has_stoppers {
            return 0;
        }
        if distance >= 0.0 && distance <= 30.0 && in_range(x) && in_range(y) {
            if override_center < 0 || ((override_center as usize) < self.n && self.at(L_RESTRICT_CELL, override_center as usize) == 0) {
                if self.at(L_RESTRICT_NEAR, self.index_at(x, y)) == 0 {
                    return 0;
                }
            }
        }
        let mut restrictions = 0;
        for d in 0..5 {
            let mut index = self.index_at(x + MR_DX[d] * distance, y + MR_DY[d] * distance);
            if d == 0 && override_center >= 0 {
                index = override_center as usize;
            }
            restrictions |= move_restrictions_for(d, self.tile(index), self.at(L_TILE_FLAGS, index));
            if self.has_front {
                restrictions |= move_restrictions_for(d, self.at(L_FRONT_INDEX, index), self.at(L_FRONT_FLAGS, index));
            }
        }
        restrictions
    }

    // intersectLine32 (the float IntersectLine).
    pub fn intersect_line32(&self, p0x: f64, p0y: f64, p1x: f64, p1y: f64) -> Hit {
        let x0 = f(p0x);
        let y0 = f(p0y);
        let dx = f(f(p1x) - x0);
        let dy = f(f(p1y) - y0);
        let distance = f(f(f(dx * dx) + f(dy * dy)).sqrt());
        let end_f = f(distance + 1.0).trunc();
        let sat = &self.solid_sat;
        if self.box_free(sat, js_min(x0, p1x) - 1.0, js_max(x0, p1x) + 1.0, js_min(y0, p1y) - 1.0, js_max(y0, p1y) + 1.0) {
            return Hit { collision: 0, x: p1x, y: p1y };
        }
        // `end` is a whole number (or NaN, where no sample is taken)
        if !(end_f >= 0.0) {
            return Hit { collision: 0, x: p1x, y: p1y };
        }
        let end = end_f as i64;
        let mut i: i64 = 0;
        while i <= end {
            let mut run_end = i;
            if end > RAY_RUN {
                run_end = if i + RAY_RUN - 1 < end { i + RAY_RUN - 1 } else { end };
                if self.run_free32(sat, x0, y0, dx, dy, end_f, i, run_end) {
                    i = run_end + 1;
                    continue;
                }
            }
            let mut k = i;
            while k <= run_end {
                let a = f(k as f64 / end_f);
                let px = f(x0 + f(dx * a));
                let py = f(y0 + f(dy * a));
                let ix = round_to_int32(px);
                let iy = round_to_int32(py);
                if self.check_point(ix, iy) {
                    return Hit { collision: self.get_collision_at(ix, iy), x: px, y: py };
                }
                k += 1;
            }
            i = run_end + 1;
        }
        Hit { collision: 0, x: p1x, y: p1y }
    }

    // intersectLine32 with its outBeforePos (the sample before the one in the wall, or the end; the last sample of a skipped run
    // as the TS keeps it): (collision, before x, before y), for the clockwork's bullets (collision.ts intersectLineFloat).
    pub fn intersect_line32_before(&self, p0x: f64, p0y: f64, p1x: f64, p1y: f64) -> (i32, f64, f64) {
        let x0 = f(p0x);
        let y0 = f(p0y);
        let dx = f(f(p1x) - x0);
        let dy = f(f(p1y) - y0);
        let distance = f(f(f(dx * dx) + f(dy * dy)).sqrt());
        let end_f = f(distance + 1.0).trunc();
        let mut last_x = x0;
        let mut last_y = y0;
        let sat = &self.solid_sat;
        if self.box_free(sat, js_min(x0, p1x) - 1.0, js_max(x0, p1x) + 1.0, js_min(y0, p1y) - 1.0, js_max(y0, p1y) + 1.0) {
            return (0, p1x, p1y);
        }
        if !(end_f >= 0.0) {
            return (0, p1x, p1y);
        }
        let end = end_f as i64;
        let mut i: i64 = 0;
        while i <= end {
            let mut run_end = i;
            if end > RAY_RUN {
                run_end = if i + RAY_RUN - 1 < end { i + RAY_RUN - 1 } else { end };
                if self.run_free32(sat, x0, y0, dx, dy, end_f, i, run_end) {
                    let a = f(run_end as f64 / end_f);
                    last_x = f(x0 + f(dx * a));
                    last_y = f(y0 + f(dy * a));
                    i = run_end + 1;
                    continue;
                }
            }
            let mut k = i;
            while k <= run_end {
                let a = f(k as f64 / end_f);
                let px = f(x0 + f(dx * a));
                let py = f(y0 + f(dy * a));
                let ix = round_to_int32(px);
                let iy = round_to_int32(py);
                if self.check_point(ix, iy) {
                    return (self.get_collision_at(ix, iy), last_x, last_y);
                }
                last_x = px;
                last_y = py;
                k += 1;
            }
            i = run_end + 1;
        }
        (0, p1x, p1y)
    }

    // intersectLineHook32: the ray the flying hook traces, through the front layer's hook-through tiles.
    pub fn intersect_line_hook32(&self, p0x: f64, p0y: f64, p1x: f64, p1y: f64) -> Hit {
        if !self.has_hook_through {
            return self.intersect_line32(p0x, p0y, p1x, p1y);
        }
        let tx = p0x - p1x;
        let ty = p0y - p1y;
        let mut odx = 0.0;
        let mut ody = 0.0;
        if tx.abs() > ty.abs() {
            odx = if tx < 0.0 { -32.0 } else { 32.0 };
        } else {
            ody = if ty < 0.0 { -32.0 } else { 32.0 };
        }
        let x0 = f(p0x);
        let y0 = f(p0y);
        let rx = f(f(p1x) - x0);
        let ry = f(f(p1y) - y0);
        let distance = f(f(f(rx * rx) + f(ry * ry)).sqrt());
        let end_f = f(distance + 1.0).trunc();
        let sat = &self.hook_sat;
        if self.box_free(sat, js_min(x0, p1x) - 1.0, js_max(x0, p1x) + 1.0, js_min(y0, p1y) - 1.0, js_max(y0, p1y) + 1.0) {
            return Hit { collision: 0, x: p1x, y: p1y };
        }
        if !(end_f >= 0.0) {
            return Hit { collision: 0, x: p1x, y: p1y };
        }
        let end = end_f as i64;
        let mut i: i64 = 0;
        while i <= end {
            let mut run_end = i;
            if end > RAY_RUN {
                run_end = if i + RAY_RUN - 1 < end { i + RAY_RUN - 1 } else { end };
                if self.run_free32(sat, x0, y0, rx, ry, end_f, i, run_end) {
                    i = run_end + 1;
                    continue;
                }
            }
            let mut k = i;
            while k <= run_end {
                let a = f(k as f64 / end_f);
                let px = f(x0 + f(rx * a));
                let py = f(y0 + f(ry * a));
                let ix = round_to_int32(px);
                let iy = round_to_int32(py);
                let mut hit = 0;
                if self.check_point(ix, iy) {
                    if !self.is_through(ix, iy, odx, ody, p0x, p0y, p1x, p1y) {
                        hit = self.get_collision_at(ix, iy);
                    }
                } else if self.is_hook_blocker(ix, iy, p0x, p0y, p1x, p1y) {
                    hit = CFLAG_NOHOOK;
                }
                if hit != 0 {
                    return Hit { collision: hit, x: px, y: py };
                }
                k += 1;
            }
            i = run_end + 1;
        }
        Hit { collision: 0, x: p1x, y: p1y }
    }

    // intersectLineTeleHook (float): IntersectLineTeleHook with the hook teleporters, on a map with some (has_hook_tele). At every
    // sample, before the walls, the tele tile of GetPureMapIndex: a TILE_TELEINHOOK of a number ends the ray there
    // (CFLAG_TELEINHOOK, and the number). A segment whose padded box holds none is intersect_line_hook32's.
    pub fn intersect_line_tele_hook32(&self, p0x: f64, p0y: f64, p1x: f64, p1y: f64) -> (Hit, u8) {
        if self.box_free(&self.hook_tele_sat, js_min(p0x, p1x) - 1.0, js_max(p0x, p1x) + 1.0, js_min(p0y, p1y) - 1.0, js_max(p0y, p1y) + 1.0) {
            return (self.intersect_line_hook32(p0x, p0y, p1x, p1y), 0);
        }
        let tx = p0x - p1x;
        let ty = p0y - p1y;
        let mut odx = 0.0;
        let mut ody = 0.0;
        if tx.abs() > ty.abs() {
            odx = if tx < 0.0 { -32.0 } else { 32.0 };
        } else {
            ody = if ty < 0.0 { -32.0 } else { 32.0 };
        }
        let x0 = f(p0x);
        let y0 = f(p0y);
        let rx = f(f(p1x) - x0);
        let ry = f(f(p1y) - y0);
        let distance = f(f(f(rx * rx) + f(ry * ry)).sqrt());
        let end_f = f(distance + 1.0).trunc();
        if !(end_f >= 0.0) {
            return (Hit { collision: 0, x: p1x, y: p1y }, 0);
        }
        let end = end_f as i64;
        let mut k: i64 = 0;
        while k <= end {
            let a = f(k as f64 / end_f);
            let px = f(x0 + f(rx * a));
            let py = f(y0 + f(ry * a));
            let ix = round_to_int32(px);
            let iy = round_to_int32(py);
            // GetPureMapIndex: `std::clamp(round_to_int(x) / 32, 0, m_Width - 1)`
            let nx = clamp((ix / 32.0).trunc(), 0.0, (self.w - 1) as f64) as usize;
            let ny = clamp((iy / 32.0).trunc(), 0.0, (self.h - 1) as f64) as usize;
            let index = ny * self.w as usize + nx;
            let tn = self.at(L_TELE_NUMBER, index);
            if self.at(L_TELE_TYPE, index) == self.hook_tele_type && tn != 0 {
                return (Hit { collision: CFLAG_TELEINHOOK, x: px, y: py }, tn);
            }
            let mut hit = 0;
            if self.check_point(ix, iy) {
                if !self.is_through(ix, iy, odx, ody, p0x, p0y, p1x, p1y) {
                    hit = self.get_collision_at(ix, iy);
                }
            } else if self.is_hook_blocker(ix, iy, p0x, p0y, p1x, p1y) {
                hit = CFLAG_NOHOOK;
            }
            if hit != 0 {
                return (Hit { collision: hit, x: px, y: py }, 0);
            }
            k += 1;
        }
        (Hit { collision: 0, x: p1x, y: p1y }, 0)
    }

    // CCollision::IsThrough (flags compared unmasked).
    #[allow(clippy::too_many_arguments)]
    fn is_through(&self, x: f64, y: f64, ox: f64, oy: f64, p0x: f64, p0y: f64, p1x: f64, p1y: f64) -> bool {
        let index = self.index_at(x, y);
        if self.has_front {
            let t = self.at(L_FRONT_INDEX, index);
            if t == TILE_THROUGH_ALL || t == TILE_THROUGH_CUT {
                return true;
            }
            if t == TILE_THROUGH_DIR {
                let fl = self.at(L_FRONT_FLAGS, index);
                if (fl == ROTATION_0 && p0y > p1y) || (fl == ROTATION_90 && p0x < p1x) || (fl == ROTATION_180 && p0y < p1y) || (fl == ROTATION_270 && p0x > p1x) {
                    return true;
                }
            }
        }
        let offset_index = self.index_at(x + ox, y + oy);
        self.tile(offset_index) == TILE_THROUGH || (self.has_front && self.at(L_FRONT_INDEX, offset_index) == TILE_THROUGH)
    }

    // CCollision::IsHookBlocker.
    fn is_hook_blocker(&self, x: f64, y: f64, p0x: f64, p0y: f64, p1x: f64, p1y: f64) -> bool {
        let index = self.index_at(x, y);
        let blocks = |t: u8, fl: u8| -> bool {
            if t == TILE_THROUGH_ALL {
                return true;
            }
            t == TILE_THROUGH_DIR && ((fl == ROTATION_0 && p0y < p1y) || (fl == ROTATION_90 && p0x > p1x) || (fl == ROTATION_180 && p0y > p1y) || (fl == ROTATION_270 && p0x < p1x))
        };
        if blocks(self.tile(index), self.at(L_TILE_FLAGS, index)) {
            return true;
        }
        self.has_front && blocks(self.at(L_FRONT_INDEX, index), self.at(L_FRONT_FLAGS, index))
    }

    // The switch layer at a map index (getSwitchType / getSwitchNumber / getSwitchDelay).
    #[inline]
    pub fn switch_type(&self, index: usize) -> u8 {
        if !self.has_switch {
            return 0;
        }
        self.at(L_SW_TYPE, index)
    }
    #[inline]
    pub fn switch_number(&self, index: usize) -> i32 {
        if !self.has_switch {
            return 0;
        }
        let n = self.at(L_SW_NUMBER, index) as i32;
        if self.at(L_SW_TYPE, index) > 0 && n > 0 && n <= self.highest_switch {
            n
        } else {
            0
        }
    }
    #[inline]
    pub fn switch_delay(&self, index: usize) -> i32 {
        if !self.has_switch {
            return 0;
        }
        if self.at(L_SW_TYPE, index) > 0 {
            self.at(L_SW_DELAY, index) as i32
        } else {
            0
        }
    }

    #[inline]
    pub fn tele_type_at_index(&self, index: usize) -> u8 {
        if !self.has_tele {
            return 0;
        }
        self.at(L_TELE_TYPE, index)
    }
    #[inline]
    pub fn tele_number_at_index(&self, index: usize) -> u8 {
        if !self.has_tele {
            return 0;
        }
        self.at(L_TELE_NUMBER, index)
    }
    #[inline]
    pub fn front_at_index(&self, index: usize) -> u8 {
        if !self.has_front {
            return 0;
        }
        self.at(L_FRONT_INDEX, index)
    }

    // isGameLayerClipped (projectile.ts): in doubles.
    #[inline]
    pub fn is_game_layer_clipped(&self, x: f64, y: f64) -> bool {
        let tx = (round_to_int(x) / 32.0).trunc();
        let ty = (round_to_int(y) / 32.0).trunc();
        tx < -200.0 || tx > (self.w + 200) as f64 || ty < -200.0 || ty > (self.h + 200) as f64
    }

    // PickupMap.within: the pickups within `reach` px of (x, y) into `out`, in descending id.
    pub fn pickups_within(&self, x: f64, y: f64, reach: f64, out: &mut Vec<usize>, skip_moving: bool) {
        out.clear();
        if self.pickups.is_empty() {
            return;
        }
        // (not in the TS; exact: for a tee at a whole-pixel position in tile (tx, ty), x0 .. x1 below is tx - 2 .. tx + 2 (reach 48:
        // (x - 64) / 32 is x / 32 - 2 exactly, and (x + 32) / 32 is x / 32 + 1), clamped, and so for y: no pickup within two tiles of its
        // tile, none in the window; a position that is not whole takes the window itself)
        let tx = (x / 32.0).floor();
        let ty = (y / 32.0).floor();
        if reach == 48.0 && x.trunc() == x && y.trunc() == y && tx >= 0.0 && ty >= 0.0 && tx < self.w as f64 && ty < self.h as f64 && self.pickup_near[(ty * self.w as f64 + tx) as usize] == 0 {
            return;
        }
        let x0 = js_max(0.0, ((x - reach - 16.0) / 32.0).floor());
        let x1 = js_min((self.w - 1) as f64, ((x + reach - 16.0) / 32.0).floor() + 1.0);
        let y0 = js_max(0.0, ((y - reach - 16.0) / 32.0).floor());
        let y1 = js_min((self.h - 1) as f64, ((y + reach - 16.0) / 32.0).floor() + 1.0);
        let mut ty = y0;
        while ty <= y1 {
            let mut tx = x0;
            while tx <= x1 {
                let mut k = self.pickup_head[(ty * self.w as f64 + tx) as usize];
                while k >= 0 {
                    let p = self.pickups[k as usize];
                    if skip_moving && p.moving {
                        k = self.pickup_chain[k as usize];
                        continue;
                    }
                    let dx = p.x - x;
                    let dy = p.y - y;
                    if (dx * dx + dy * dy).sqrt() >= reach {
                        k = self.pickup_chain[k as usize];
                        continue;
                    }
                    let mut at = out.len();
                    out.push(k as usize);
                    while at > 0 && self.pickups[out[at - 1]].id < p.id {
                        out[at] = out[at - 1];
                        at -= 1;
                    }
                    out[at] = k as usize;
                    k = self.pickup_chain[k as usize];
                }
                tx += 1.0;
            }
            ty += 1.0;
        }
    }

    // The speedup at a tile (speedupAt): force, max speed, direction (in float), type; None where there is none.
    #[inline]
    pub fn speedup_at(&self, index: usize) -> Option<(f64, f64, f64, f64, u8)> {
        if !self.has_speedup {
            return None;
        }
        let force = self.at(L_SPEEDUP_FORCE, index);
        if force == 0 {
            return None;
        }
        let ty = if self.has_speedup_type { self.at(L_SPEEDUP_TYPE, index) } else { TILE_SPEED_BOOST_OLD };
        Some((force as f64, self.at(L_SPEEDUP_MAX, index) as f64, self.speedup_dir_x[index], self.speedup_dir_y[index], ty))
    }
}
