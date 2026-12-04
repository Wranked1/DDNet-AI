// The duo world: src/core/world.ts (SimWorld.step and the CCharacter pipeline it fuses) and src/core/characterCore.ts
// (CharacterCore: tick32, tickDeferred32, move32, quantize32) for the two tees of duoReplay.ts duoWorld, with the float
// physics on (src/core/float.ts), as the duo solver runs them.
//
// Every number is kept as the f64 the TS keeps (js.rs), so a state saved here (saveFlat's layout) is the TS's to the bit,
// -0 included. What the duo world never does is not ported and is reported instead (World::anomaly, a code): a gun,
// shotgun, grenade or laser shot (projectiles and lasers; the duo's tapes fire only the hammer, and the ninja on a map with
// one), a DDRace team other than 0 (never set in a duo world: the guard is for a caller that would), FNG. A caller seeing an
// anomaly stops there (the explorer ends its chunk; one that needs the rest plays it with the TS core).

use crate::js::*;
use crate::map::*;

const PHYSICAL_SIZE: f64 = 28.0;
const SERVER_TICK_SPEED: f64 = 50.0;

const HOOK_RETRACTED: f64 = -1.0;
const HOOK_IDLE: f64 = 0.0;
const HOOK_RETRACT_START: f64 = 1.0;
const HOOK_RETRACT_END: f64 = 3.0;
const HOOK_FLYING: f64 = 4.0;
const HOOK_GRABBED: f64 = 5.0;

const WEAPON_HAMMER: f64 = 0.0;
const WEAPON_GUN: f64 = 1.0;
const WEAPON_SHOTGUN: f64 = 2.0;
const WEAPON_GRENADE: f64 = 3.0;
const WEAPON_LASER: f64 = 4.0;
const WEAPON_NINJA: f64 = 5.0;
const NUM_WEAPONS: usize = 6;

// (a freeze's seconds are the map's sv_freeze_delay: map.freeze_delay)
const PICKUP_REACH: f64 = 14.0 + 6.0 + PHYSICAL_SIZE;
const NINJA_DURATION_TICKS: f64 = 750.0;
const NINJA_MOVE_TICKS: f64 = 10.0;
const NINJA_VELOCITY: f64 = 50.0;
const NINJA_HIT_RADIUS: f64 = PHYSICAL_SIZE * 2.0;
const NINJA_HIT_FORCE_Y: f64 = -10.0;
const NINJA_OLD_VEL_MAX: f64 = 6000.0;
const NINJA_SHIELD_TICK: f64 = -500.0;
const INPUT_STATE_MASK: i32 = 0x3f;
// teamscore.h TEAM_SUPER
const TEAM_SUPER: f64 = 128.0;

// The flat layout (world.ts FLAT_*).
pub const FLAT_TICK: usize = 0;
pub const FLAT_POS_X: usize = 1;
pub const FLAT_POS_Y: usize = 2;
pub const FLAT_VEL_X: usize = 3;
pub const FLAT_VEL_Y: usize = 4;
pub const FLAT_HOOK_X: usize = 5;
pub const FLAT_HOOK_Y: usize = 6;
pub const FLAT_HOOK_DIR_X: usize = 7;
pub const FLAT_HOOK_DIR_Y: usize = 8;
pub const FLAT_HOOK_TICK: usize = 9;
pub const FLAT_HOOK_STATE: usize = 10;
pub const FLAT_JUMPED: usize = 11;
pub const FLAT_JUMPED_TOTAL: usize = 12;
pub const FLAT_DIRECTION: usize = 13;
pub const FLAT_ANGLE: usize = 14;
pub const FLAT_COLLIDING: usize = 15;
pub const FLAT_LEFT_WALL: usize = 16;
pub const FLAT_FREEZE_START: usize = 17;
pub const FLAT_IN_FREEZE: usize = 18;
pub const FLAT_CORE_MOVE_RESTRICTIONS: usize = 19;
pub const FLAT_ALIVE: usize = 20;
pub const FLAT_FREEZE_LEFT: usize = 21;
pub const FLAT_TELE_CHECKPOINT: usize = 22;
pub const FLAT_MOVE_RESTRICTIONS: usize = 23;
pub const FLAT_PREV_X: usize = 24;
pub const FLAT_PREV_Y: usize = 25;
pub const FLAT_HOOK_TELE_BASE_X: usize = 26;
pub const FLAT_HOOK_TELE_BASE_Y: usize = 27;
pub const FLAT_HOOKED_PLAYER: usize = 28;
pub const FLAT_NEW_HOOK: usize = 29;
pub const FLAT_JUMPS: usize = 30;
pub const FLAT_FREEZE_END: usize = 31;
pub const FLAT_DEEP_FROZEN: usize = 32;
pub const FLAT_FROZEN_LAST_TICK: usize = 33;
pub const FLAT_RELOAD: usize = 34;
pub const FLAT_WEAPON: usize = 35;
pub const FLAT_SPAWN_X: usize = 36;
pub const FLAT_SPAWN_Y: usize = 37;
pub const FLAT_RESPAWN_AT: usize = 38;
pub const FLAT_ENDLESS_HOOK: usize = 39;
pub const FLAT_HAMMER_HIT_DISABLED: usize = 40;
pub const FLAT_LIVE_FROZEN: usize = 41;
pub const FLAT_WEAPON_GOT: usize = 42;
pub const FLAT_AMMO_0: usize = 43;
pub const FLAT_QUEUED_WEAPON: usize = FLAT_AMMO_0 + NUM_WEAPONS;
pub const FLAT_ENDLESS_JUMP: usize = FLAT_QUEUED_WEAPON + 1;
pub const FLAT_JETPACK: usize = FLAT_ENDLESS_JUMP + 1;
pub const FLAT_LAST_REFILL_JUMPS: usize = FLAT_JETPACK + 1;
pub const FLAT_STRIDE: usize = FLAT_LAST_REFILL_JUMPS + 1;
const DD_FLAT_SOLO: usize = FLAT_STRIDE;
const DD_FLAT_COLLISION_DISABLED: usize = FLAT_STRIDE + 1;
const DD_FLAT_HOOK_HIT_DISABLED: usize = FLAT_STRIDE + 2;
const DD_FLAT_SWITCHES: usize = FLAT_STRIDE + 3;
const NINJA_FLAT_ACTIVATION_TICK: usize = 0;
const NINJA_FLAT_DIR_X: usize = 1;
const NINJA_FLAT_DIR_Y: usize = 2;
const NINJA_FLAT_MOVE_TIME: usize = 3;
const NINJA_FLAT_OLD_VEL: usize = 4;
const NINJA_FLAT_LAST_WEAPON: usize = 5;
const NINJA_FLAT_HIT_0: usize = 6;

// Anomaly codes: what the port does not simulate happened, the state is not the TS's from there on.
pub const ANOMALY_SHOT: i32 = 1;
pub const ANOMALY_BAD_WEAPON: i32 = 2;
pub const ANOMALY_TEAM: i32 = 3;

// PlayerInput (types.ts), every field the number the TS holds.
#[derive(Clone, Copy)]
pub struct Input {
    pub direction: f64,
    pub target_x: f64,
    pub target_y: f64,
    pub jump: f64,
    pub fire: f64,
    pub hook: f64,
    pub player_flags: f64,
    pub wanted_weapon: f64,
    pub next_weapon: f64,
    pub prev_weapon: f64,
}

impl Input {
    pub const fn empty() -> Input {
        Input { direction: 0.0, target_x: 0.0, target_y: -1.0, jump: 0.0, fire: 0.0, hook: 0.0, player_flags: 0.0, wanted_weapon: 0.0, next_weapon: 0.0, prev_weapon: 0.0 }
    }
    pub fn from_slice(s: &[f64]) -> Input {
        Input { direction: s[0], target_x: s[1], target_y: s[2], jump: s[3], fire: s[4], hook: s[5], player_flags: s[6], wanted_weapon: s[7], next_weapon: s[8], prev_weapon: s[9] }
    }
}

// One tee: CharacterCore and TeeRecord's fields together.
#[derive(Clone)]
pub struct Tee {
    pub id: f64,
    // CharacterCore
    pub pos_x: f64,
    pub pos_y: f64,
    pub vel_x: f64,
    pub vel_y: f64,
    pub hook_x: f64,
    pub hook_y: f64,
    pub hook_dir_x: f64,
    pub hook_dir_y: f64,
    pub hook_tele_base_x: f64,
    pub hook_tele_base_y: f64,
    pub hook_tick: f64,
    pub hook_state: f64,
    pub hooked_player: f64,
    pub active_weapon: f64,
    pub new_hook: bool,
    pub core_mr: f64,
    pub jumped: f64,
    pub jumped_total: f64,
    pub jumps: f64,
    pub direction: f64,
    pub angle: f64,
    pub colliding: f64,
    pub left_wall: bool,
    pub freeze_start: f64,
    pub freeze_end: f64,
    pub is_in_freeze: bool,
    pub collision_disabled: bool,
    pub hook_hit_disabled: bool,
    pub endless_hook: bool,
    pub hammer_hit_disabled: bool,
    pub shotgun_hit_disabled: bool,
    pub grenade_hit_disabled: bool,
    pub laser_hit_disabled: bool,
    pub live_frozen: bool,
    pub jetpack: bool,
    pub endless_jump: bool,
    pub solo: bool,
    // the input the core ticks with (core.input: the tee's input, or the frozen copy)
    pub core_input: Input,
    // TeeRecord
    pub alive: bool,
    pub tune_zone: f64,
    pub spawn_x: f64,
    pub spawn_y: f64,
    pub got: [bool; NUM_WEAPONS],
    pub ammo: [f64; NUM_WEAPONS],
    pub queued_weapon: f64,
    pub reload_timer: f64,
    // (attack_tick and team mirror TeeRecord's: attackTick is in no flat state and nothing here reads it; team is 0 in every duo world)
    pub attack_tick: f64,
    pub freeze_ticks_left: f64,
    pub frozen_last_tick: bool,
    // TeeRecord.numInputs (CCharacter::m_NumInputs, held at 2): 2 for a tee put in (addTee) or loaded, -1 after a respawn
    pub num_inputs: i32,
    pub deep_frozen: bool,
    pub tele_checkpoint: f64,
    pub last_refill_jumps: bool,
    pub mr: f64,
    pub team: f64,
    pub input: Input,
    pub prev_edge: Input,
    pub prev_x: f64,
    pub prev_y: f64,
    pub respawn_at: Option<f64>,
    pub last_weapon: f64,
    pub ninja_activation_tick: f64,
    pub ninja_dir_x: f64,
    pub ninja_dir_y: f64,
    pub ninja_move_time: f64,
    pub ninja_old_vel: f64,
    pub ninja_hit: [u32; 4],
    pub ent_x: f64,
    pub ent_y: f64,
    // TeeRecord.dragBeam / .dragTarget / .dragBeams (world.ts tickDraggers): per dragger of the map, the world tick its beam on this tee
    // was made on (-1: none) and whether this tee is its team's pick; empty in a world on a map without draggers handed over
    pub drag_beam: Vec<f64>,
    pub drag_target: Vec<u8>,
    pub drag_beams: u32,
    // TeeRecord.telegun: the telegun bits (1 gun, 2 grenade, 4 laser), the flat state's telegun number
    pub telegun: f64,
    // THE PLASMA TURRETS (world.ts SimWorld.plasmas, .gunSoloFire): this tee's plasma bullets in flight, kept newest first and of one tick
    // the turret made first first (the flat state's order), and every turret's clock of this tee as a solo tee (PLASMA_NEVER: never)
    pub plasmas: Vec<Plasma>,
    pub solo_fire: Vec<f64>,
}

// world.ts PlasmaState of a tee's bullet (the tee is its m_ForClientId): the turret (Gun.index), the world tick it was fired on, where it
// is, its speed, its life left and its direction when fired.
#[derive(Clone, Copy)]
pub struct Plasma {
    pub gun: usize,
    pub made: f64,
    pub x: f64,
    pub y: f64,
    pub vx: f64,
    pub vy: f64,
    pub life: f64,
    pub dir_x: f64,
    pub dir_y: f64,
}

// world.ts PLASMA_NEVER and PLASMA_CLOCKS (THE PLASMA BLOCK)
const PLASMA_NEVER: f64 = -1e15;
const PLASMA_CLOCKS: f64 = crate::clock::PLASMA_MAX_RATE + 1.0;

impl Tee {
    // SimWorld.addTee: a reset core at the spawn with the gun in hand, the hammer and the gun (infinite ammo).
    fn new(id: f64, spawn_x: f64, spawn_y: f64) -> Tee {
        let mut got = [false; NUM_WEAPONS];
        let mut ammo = [0.0; NUM_WEAPONS];
        got[0] = true;
        ammo[0] = -1.0;
        got[1] = true;
        ammo[1] = -1.0;
        Tee {
            id,
            pos_x: spawn_x,
            pos_y: spawn_y,
            vel_x: 0.0,
            vel_y: 0.0,
            hook_x: 0.0,
            hook_y: 0.0,
            hook_dir_x: 0.0,
            hook_dir_y: 0.0,
            hook_tele_base_x: 0.0,
            hook_tele_base_y: 0.0,
            hook_tick: 0.0,
            hook_state: HOOK_IDLE,
            hooked_player: -1.0,
            active_weapon: WEAPON_GUN,
            new_hook: false,
            core_mr: 0.0,
            jumped: 0.0,
            jumped_total: 0.0,
            jumps: 2.0,
            direction: 0.0,
            angle: 0.0,
            colliding: 0.0,
            left_wall: false,
            freeze_start: 0.0,
            freeze_end: 0.0,
            is_in_freeze: false,
            collision_disabled: false,
            hook_hit_disabled: false,
            endless_hook: false,
            hammer_hit_disabled: false,
            shotgun_hit_disabled: false,
            grenade_hit_disabled: false,
            laser_hit_disabled: false,
            live_frozen: false,
            jetpack: false,
            endless_jump: false,
            solo: false,
            core_input: Input::empty(),
            alive: true,
            tune_zone: 0.0,
            spawn_x,
            spawn_y,
            got,
            ammo,
            queued_weapon: -1.0,
            reload_timer: 0.0,
            attack_tick: -1000.0,
            freeze_ticks_left: 0.0,
            frozen_last_tick: false,
            num_inputs: 2,
            deep_frozen: false,
            tele_checkpoint: 0.0,
            last_refill_jumps: false,
            mr: 0.0,
            team: 0.0,
            input: Input::empty(),
            prev_edge: Input::empty(),
            prev_x: spawn_x,
            prev_y: spawn_y,
            respawn_at: None,
            last_weapon: WEAPON_HAMMER,
            ninja_activation_tick: 0.0,
            ninja_dir_x: 0.0,
            ninja_dir_y: 0.0,
            ninja_move_time: 0.0,
            ninja_old_vel: 0.0,
            ninja_hit: [0; 4],
            ent_x: spawn_x,
            ent_y: spawn_y,
            drag_beam: Vec::new(),
            drag_target: Vec::new(),
            drag_beams: 0,
            telegun: 0.0,
            plasmas: Vec::new(),
            solo_fire: Vec::new(),
        }
    }

    // CharacterCore.reset.
    fn reset_core(&mut self) {
        self.pos_x = 0.0;
        self.pos_y = 0.0;
        self.vel_x = 0.0;
        self.vel_y = 0.0;
        self.new_hook = false;
        self.core_mr = 0.0;
        self.hook_x = 0.0;
        self.hook_y = 0.0;
        self.hook_dir_x = 0.0;
        self.hook_dir_y = 0.0;
        self.hook_tele_base_x = 0.0;
        self.hook_tele_base_y = 0.0;
        self.hook_tick = 0.0;
        self.hook_state = HOOK_IDLE;
        self.hooked_player = -1.0;
        self.jumped = 0.0;
        self.jumped_total = 0.0;
        self.jumps = 2.0;
        self.solo = false;
        self.collision_disabled = false;
        self.endless_hook = false;
        self.hammer_hit_disabled = false;
        self.shotgun_hit_disabled = false;
        self.grenade_hit_disabled = false;
        self.laser_hit_disabled = false;
        self.live_frozen = false;
        self.jetpack = false;
        self.endless_jump = false;
        self.hook_hit_disabled = false;
        self.freeze_start = 0.0;
        self.freeze_end = 0.0;
        self.is_in_freeze = false;
        self.core_input = Input::empty();
    }

    // SimWorld.ddraceInit (CCharacter::DDRaceInit's core part): the endless hook of sv_endless_drag, the four hit-disabled flags all set
    // when sv_hit is off.
    fn ddrace_init(&mut self, endless_drag: bool, sv_hit: bool) {
        self.endless_hook = endless_drag;
        let off = !sv_hit;
        self.hammer_hit_disabled = off;
        self.shotgun_hit_disabled = off;
        self.grenade_hit_disabled = off;
        self.laser_hit_disabled = off;
    }

    // `weapons[w]` for a number w: the slot, None when the TS would read undefined.
    #[inline]
    fn slot(&self, w: f64) -> Option<usize> {
        index_of(w, NUM_WEAPONS)
    }
}

// CountInput (world.ts countPresses), presses only.
#[inline]
fn count_presses(prev: f64, cur: f64) -> i32 {
    // (the same number: the same int, no step of the loop)
    if prev == cur {
        return 0;
    }
    let prev = to_int32(prev) & INPUT_STATE_MASK;
    let cur = to_int32(cur) & INPUT_STATE_MASK;
    let mut i = prev;
    let mut presses = 0;
    while i != cur {
        i = (i + 1) & INPUT_STATE_MASK;
        if i & 1 != 0 {
            presses += 1;
        }
    }
    presses
}

// CCharacter::Freeze (world.ts freezeTee).
#[inline]
fn freeze_tee(current_tick: f64, t: &mut Tee, seconds: f64) -> bool {
    if seconds <= 0.0 {
        return false;
    }
    if t.freeze_ticks_left > seconds * SERVER_TICK_SPEED {
        return false;
    }
    if t.freeze_ticks_left == 0.0 || t.freeze_start < current_tick - SERVER_TICK_SPEED {
        t.freeze_ticks_left = seconds * SERVER_TICK_SPEED;
        t.freeze_start = current_tick;
        return true;
    }
    false
}

// CCharacter::Unfreeze (world.ts unfreezeTee).
#[inline]
fn unfreeze_tee(t: &mut Tee) -> bool {
    if t.freeze_ticks_left > 0.0 {
        t.freeze_ticks_left = 0.0;
        t.freeze_start = 0.0;
        t.frozen_last_tick = true;
        return true;
    }
    false
}

// DDRacePostCoreTick's jump rules (world.ts applyJumpRules).
#[inline]
fn apply_jump_rules(t: &mut Tee) {
    if t.jumps == -1.0 {
        t.jumped = (to_int32(t.jumped) | 2) as f64;
    } else if t.jumps == 0.0 {
        t.jumped = (to_int32(t.jumped) | 2) as f64;
    } else if t.jumps == 1.0 && t.jumped > 0.0 {
        t.jumped = (to_int32(t.jumped) | 2) as f64;
    } else if t.jumped_total < t.jumps - 1.0 && t.jumped > 1.0 {
        t.jumped = 1.0;
    }
}

// SaturatedAdd in float (characterCore.ts saturatedAdd32).
#[inline(always)]
fn saturated_add32(min: f64, max: f64, current: f64, modifier: f64) -> f64 {
    let mut current = current;
    if modifier < 0.0 {
        if current < min {
            return current;
        }
        current = f(current + modifier);
        if current < min {
            current = min;
        }
        return current;
    }
    if current > max {
        return current;
    }
    current = f(current + modifier);
    if current > max {
        current = max;
    }
    current
}

// VelocityRamp in float (characterCore.ts velocityRamp32).
#[inline]
fn velocity_ramp32(value: f64, start: f64, range: f64, curvature: f64) -> f64 {
    if value < start {
        return 1.0;
    }
    f(1.0 / f(pow(f(curvature), f(f(value - f(start)) / f(range)))))
}

// The flying hook's grab of a tee in float (characterCore.ts hookLineDistance32): the distance from (px, py) to the closest
// point of the segment, or -1 for a segment of no length.
#[inline]
fn hook_line_distance32(ax: f64, ay: f64, bx: f64, by: f64, px: f64, py: f64) -> f64 {
    let abx = f(f(bx) - f(ax));
    let aby = f(f(by) - f(ay));
    let squared_magnitude = f(f(abx * abx) + f(aby * aby));
    if !(squared_magnitude > 0.0) {
        return -1.0;
    }
    let apx = f(f(px) - f(ax));
    let apy = f(f(py) - f(ay));
    let t = f(f(f(apx * abx) + f(apy * aby)) / squared_magnitude);
    let ct = if t < 0.0 {
        0.0
    } else if t > 1.0 {
        1.0
    } else {
        t
    };
    let cx = f(f(ax) + f(abx * ct));
    let cy = f(f(ay) + f(aby * ct));
    len32(f(f(px) - cx), f(f(py) - cy))
}

// The quantize's int: `(int)(f + 0.5f)`, INT_MIN for NaN or out of int32 (characterCore.ts toInt32).
#[inline(always)]
fn cap_int32(r: f64) -> f64 {
    if r >= -2147483648.0 && r < 2147483648.0 {
        r
    } else {
        -2147483648.0
    }
}

// world.ts hammerStart32: ProjStartPos of a hammer aimed at (tx, ty), in float.
#[inline]
pub fn hammer_start32(px: f64, py: f64, tx: f64, ty: f64) -> (f64, f64) {
    let l = len32(tx, ty);
    let mut dx = 0.0;
    let mut dy = 0.0;
    if l != 0.0 {
        let inv = f(1.0 / l);
        dx = f(f(tx) * inv);
        dy = f(f(ty) * inv);
    }
    (f(f(px) + f(f(dx * PHYSICAL_SIZE) * 0.75)), f(f(py) + f(f(dy * PHYSICAL_SIZE) * 0.75)))
}

// world.ts hammerHit32: None out of reach, else the target's speed after the hit, in float.
#[allow(clippy::too_many_arguments)]
#[inline]
pub fn hammer_hit32(sx: f64, sy: f64, fx: f64, fy: f64, tx: f64, ty: f64, vx: f64, vy: f64, mr: f64, strength: f64) -> Option<(f64, f64)> {
    let reach = f(f(PHYSICAL_SIZE * 0.5) + PHYSICAL_SIZE);
    if !(len32(f(f(tx) - sx), f(f(ty) - sy)) < reach) {
        return None;
    }
    let ex = f(f(tx) - f(fx));
    let ey = f(f(ty) - f(fy));
    let el = len32(ex, ey);
    let mut dir_x = 0.0;
    let mut dir_y = -1.0;
    if el > 0.0 {
        let inv = f(1.0 / el);
        dir_x = f(ex * inv);
        dir_y = f(ey * inv);
    }
    let bx = f(dir_x + 0.0);
    let by = f(dir_y + f(-1.1));
    let binv = f(1.0 / len32(bx, by));
    let vx = f(vx);
    let vy = f(vy);
    let (tmp_x, tmp_y) = clamp_vel(mr, f(vx + f(f(bx * binv) * 10.0)), f(vy + f(f(by * binv) * 10.0)));
    let s = f(strength);
    let force_x = f(f(0.0 + f(tmp_x - vx)) * s);
    let force_y = f(f(-1.0 + f(tmp_y - vy)) * s);
    Some(clamp_vel(mr, f(vx + force_x), f(vy + force_y)))
}

// A small exact memo of atan2 (characterCore.ts aimAtan2: the aim rarely changes between ticks), keyed on the bits.
struct AtanMemo {
    y: [u64; 16],
    x: [u64; 16],
    v: [f64; 16],
    valid: [bool; 16],
}

impl AtanMemo {
    fn atan2(&mut self, y: f64, x: f64) -> f64 {
        let yb = y.to_bits();
        let xb = x.to_bits();
        let slot = ((yb.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ xb.wrapping_mul(0xc2b2_ae3d_27d4_eb4f)) >> 60) as usize;
        if self.valid[slot] && self.y[slot] == yb && self.x[slot] == xb {
            return self.v[slot];
        }
        let v = atan2(y, x);
        self.y[slot] = yb;
        self.x[slot] = xb;
        self.v[slot] = v;
        self.valid[slot] = true;
        v
    }
}

// The switches of team 0 (CWorldCore::m_vSwitchers for one team): status, end tick, type per number 0 .. highest.
#[derive(Clone)]
struct Switchers {
    status: Vec<u8>,
    end_tick: Vec<f64>,
    ty: Vec<u8>,
}

pub struct World {
    pub tick: f64,
    pub tees: [Tee; 2],
    // CGameWorld's entity list, head first (duoWorld: tee 1 heads it)
    pub order: [usize; 2],
    respawn_delay: f64,
    pickups: bool,
    immediate_wish: bool,
    sv_hit: bool,
    no_weak_hook: bool,
    dd_tiles: bool,
    flat_extra: usize,
    ninja_off: i32,
    switchers: Switchers,
    memo: AtanMemo,
    scratch_indices: Vec<usize>,
    scratch_pickups: Vec<usize>,
    // tickDraggers' scratch: a tee's beams in their tick order
    drag_list: Vec<usize>,
    // world.ts gunTeamFire of team 0 (every tee of a duo world is of team 0): every turret's clock of the team
    team_fire: Vec<f64>,
    // tickRuntime's scratch: the bullets' and the beams' keys and what each is
    run: Vec<(f64, i64)>,
    pub anomaly: i32,
}

impl World {
    // duoReplay.ts duoWorld: tee 0 added first at (0, 0), tee 1 at (0, -4000), so tee 1 heads the tick order.
    pub fn new(map: &Map, respawn_delay: f64, pickups: bool, immediate_wish: bool, sv_hit: bool, no_weak_hook: bool) -> World {
        let n = (map.highest_switch + 1) as usize;
        // (sv_hit: the world's and the map's, SimWorld.svHit)
        let sv_hit = sv_hit && map.rule_hit;
        let mut w = World {
            tick: 0.0,
            tees: [Tee::new(0.0, 0.0, 0.0), Tee::new(1.0, 0.0, -4000.0)],
            order: [1, 0],
            respawn_delay,
            pickups,
            immediate_wish,
            sv_hit,
            no_weak_hook,
            dd_tiles: map.has_switch,
            flat_extra: map.stride - FLAT_STRIDE,
            ninja_off: map.ninja_off,
            switchers: Switchers { status: map.switch_default.clone(), end_tick: vec![0.0; n], ty: vec![TILE_SWITCHOPEN; n] },
            memo: AtanMemo { y: [0; 16], x: [0; 16], v: [0.0; 16], valid: [false; 16] },
            scratch_indices: Vec::with_capacity(64),
            scratch_pickups: Vec::with_capacity(8),
            drag_list: Vec::new(),
            team_fire: vec![PLASMA_NEVER; map.clock().guns.len()],
            run: Vec::new(),
            anomaly: 0,
        };
        // (SimWorld: no turret ever fired at anybody, no bullet in flight)
        let ng = map.clock().guns.len();
        if ng > 0 {
            for t in w.tees.iter_mut() {
                t.solo_fire = vec![PLASMA_NEVER; ng];
            }
        }
        // (SimWorld.addTee: every dragger without a beam or a pick on a new tee)
        let nd = map.clock().draggers.len();
        if nd > 0 {
            for t in w.tees.iter_mut() {
                t.drag_beam = vec![-1.0; nd];
                t.drag_target = vec![0; nd];
            }
        }
        // (SimWorld.addTee's ddraceInit for both)
        let endless = map.endless_drag;
        for t in w.tees.iter_mut() {
            t.ddrace_init(endless, sv_hit);
        }
        w.enter_zone(map, 0, 0.0, 0.0);
        w.enter_zone(map, 1, 0.0, -4000.0);
        w
    }

    // ---- the tee's state in and out --------------------------------------------------------------------------------------

    // SimWorld.saveFlat for tee i into `buf` (map.stride numbers).
    pub fn save_flat(&self, map: &Map, i: usize, buf: &mut [f64]) {
        let r = &self.tees[i];
        buf[FLAT_TICK] = self.tick;
        buf[FLAT_POS_X] = r.pos_x;
        buf[FLAT_POS_Y] = r.pos_y;
        buf[FLAT_VEL_X] = r.vel_x;
        buf[FLAT_VEL_Y] = r.vel_y;
        buf[FLAT_HOOK_X] = r.hook_x;
        buf[FLAT_HOOK_Y] = r.hook_y;
        buf[FLAT_HOOK_DIR_X] = r.hook_dir_x;
        buf[FLAT_HOOK_DIR_Y] = r.hook_dir_y;
        buf[FLAT_HOOK_TICK] = r.hook_tick;
        buf[FLAT_HOOK_STATE] = r.hook_state;
        buf[FLAT_JUMPED] = r.jumped;
        buf[FLAT_JUMPED_TOTAL] = r.jumped_total;
        buf[FLAT_DIRECTION] = r.direction;
        buf[FLAT_ANGLE] = r.angle;
        buf[FLAT_COLLIDING] = r.colliding;
        buf[FLAT_LEFT_WALL] = b(r.left_wall);
        buf[FLAT_FREEZE_START] = r.freeze_start;
        buf[FLAT_IN_FREEZE] = b(r.is_in_freeze);
        buf[FLAT_CORE_MOVE_RESTRICTIONS] = r.core_mr;
        buf[FLAT_ALIVE] = b(r.alive);
        buf[FLAT_FREEZE_LEFT] = r.freeze_ticks_left;
        buf[FLAT_TELE_CHECKPOINT] = r.tele_checkpoint;
        buf[FLAT_MOVE_RESTRICTIONS] = r.mr;
        buf[FLAT_PREV_X] = r.prev_x;
        buf[FLAT_PREV_Y] = r.prev_y;
        buf[FLAT_HOOK_TELE_BASE_X] = r.hook_tele_base_x;
        buf[FLAT_HOOK_TELE_BASE_Y] = r.hook_tele_base_y;
        buf[FLAT_HOOKED_PLAYER] = r.hooked_player;
        buf[FLAT_NEW_HOOK] = b(r.new_hook);
        buf[FLAT_JUMPS] = r.jumps;
        buf[FLAT_FREEZE_END] = r.freeze_end;
        buf[FLAT_DEEP_FROZEN] = b(r.deep_frozen);
        buf[FLAT_FROZEN_LAST_TICK] = b(r.frozen_last_tick);
        buf[FLAT_RELOAD] = r.reload_timer;
        buf[FLAT_WEAPON] = r.active_weapon;
        buf[FLAT_SPAWN_X] = r.spawn_x;
        buf[FLAT_SPAWN_Y] = r.spawn_y;
        buf[FLAT_RESPAWN_AT] = r.respawn_at.unwrap_or(-1.0);
        buf[FLAT_ENDLESS_HOOK] = b(r.endless_hook);
        buf[FLAT_HAMMER_HIT_DISABLED] = b(r.hammer_hit_disabled);
        buf[FLAT_LIVE_FROZEN] = b(r.live_frozen);
        let mut got = 0i32;
        for w in 0..NUM_WEAPONS {
            if r.got[w] {
                got |= 1 << w;
            }
            buf[FLAT_AMMO_0 + w] = r.ammo[w];
        }
        buf[FLAT_WEAPON_GOT] = got as f64;
        buf[FLAT_QUEUED_WEAPON] = r.queued_weapon;
        buf[FLAT_ENDLESS_JUMP] = b(r.endless_jump);
        buf[FLAT_JETPACK] = b(r.jetpack);
        buf[FLAT_LAST_REFILL_JUMPS] = b(r.last_refill_jumps);
        if self.flat_extra != 0 {
            buf[DD_FLAT_SOLO] = b(r.solo);
            buf[DD_FLAT_COLLISION_DISABLED] = b(r.collision_disabled);
            buf[DD_FLAT_HOOK_HIT_DISABLED] = b(r.hook_hit_disabled);
            let sw = &self.switchers;
            for (k, &n) in map.switch_buttons.iter().enumerate() {
                buf[DD_FLAT_SWITCHES + 2 * k] = sw.status[n] as f64 + 2.0 * sw.ty[n] as f64;
                buf[DD_FLAT_SWITCHES + 2 * k + 1] = sw.end_tick[n];
            }
            if self.ninja_off >= 0 {
                let nj = self.ninja_off as usize;
                buf[nj + NINJA_FLAT_ACTIVATION_TICK] = r.ninja_activation_tick;
                buf[nj + NINJA_FLAT_DIR_X] = r.ninja_dir_x;
                buf[nj + NINJA_FLAT_DIR_Y] = r.ninja_dir_y;
                buf[nj + NINJA_FLAT_MOVE_TIME] = r.ninja_move_time;
                buf[nj + NINJA_FLAT_OLD_VEL] = r.ninja_old_vel;
                buf[nj + NINJA_FLAT_LAST_WEAPON] = r.last_weapon;
                for w in 0..4 {
                    buf[nj + NINJA_FLAT_HIT_0 + w] = r.ninja_hit[w] as f64;
                }
            }
            // THE DRAGGER BLOCK (world.ts saveFlat): 0 for each in a world that simulates none
            if map.drag_off >= 0 {
                let dg = map.drag_off as usize;
                let nd = r.drag_beam.len();
                let end = if map.plasma_off >= 0 {
                    map.plasma_off as usize
                } else if map.telegun_off >= 0 {
                    map.telegun_off as usize
                } else {
                    map.stride
                };
                for j in 0..end - dg {
                    buf[dg + j] = if j < nd { r.drag_target[j] as f64 + if r.drag_beam[j] >= 0.0 { 2.0 * (r.drag_beam[j] + 1.0) } else { 0.0 } } else { 0.0 };
                }
            }
            if map.plasma_off >= 0 {
                self.save_plasma_flat(map, i, buf);
            }
            if map.telegun_off >= 0 {
                buf[map.telegun_off as usize] = r.telegun;
            }
        }
    }

    // world.ts savePlasmaFlat: THE PLASMA BLOCK of tee i (the turrets' clocks of it and of its team, then its bullets, newest first; the
    // slots past them 0; 0 everywhere in a world that simulates no turret).
    fn save_plasma_flat(&self, map: &Map, i: usize, buf: &mut [f64]) {
        let po = map.plasma_off as usize;
        let k_slots = map.plasma_slots;
        let end = if map.telegun_off >= 0 { map.telegun_off as usize } else { map.stride };
        let g_n = end - po - 3 * k_slots;
        let r = &self.tees[i];
        if map.clock().guns.is_empty() {
            for v in buf[po..end].iter_mut() {
                *v = 0.0;
            }
            return;
        }
        for g in 0..g_n {
            buf[po + g] = self.fire_left(map, self.team_fire[g]) + PLASMA_CLOCKS * self.fire_left(map, r.solo_fire[g]);
        }
        let s0 = po + g_n;
        for k in 0..k_slots {
            let at = s0 + 3 * k;
            if k < r.plasmas.len() {
                let q = &r.plasmas[k];
                buf[at] = 1.0 + (self.tick - q.made) + (crate::clock::PLASMA_LIFE + 1.0) * q.gun as f64;
                buf[at + 1] = q.dir_x;
                buf[at + 2] = q.dir_y;
            } else {
                buf[at] = 0.0;
                buf[at + 1] = 0.0;
                buf[at + 2] = 0.0;
            }
        }
    }

    // world.ts loadPlasmaFlat: the clocks of tee i and of its team, and its bullets (a slot of no turret of the map skipped).
    fn load_plasma_flat(&mut self, map: &Map, i: usize, buf: &[f64]) {
        let ng = map.clock().guns.len();
        if ng == 0 {
            return;
        }
        let po = map.plasma_off as usize;
        let k_slots = map.plasma_slots;
        let tick = self.tick;
        for g in 0..ng {
            let v = buf[po + g];
            let tl = v % PLASMA_CLOCKS;
            let sl = (v / PLASMA_CLOCKS).floor();
            self.team_fire[g] = if tl > 0.0 { tick + tl - map.plasma_rate } else { PLASMA_NEVER };
            self.tees[i].solo_fire[g] = if sl > 0.0 { tick + sl - map.plasma_rate } else { PLASMA_NEVER };
        }
        let mut list = std::mem::take(&mut self.tees[i].plasmas);
        list.clear();
        let s0 = po + ng;
        let life1 = crate::clock::PLASMA_LIFE + 1.0;
        for k in 0..k_slots {
            let at = s0 + 3 * k;
            let code = buf[at];
            if !(code >= 1.0) {
                continue;
            }
            let age = (code - 1.0) % life1;
            let gun = ((code - 1.0) / life1).floor();
            if gun >= ng as f64 {
                continue;
            }
            list.push(self.plasma_flown(map, gun as usize, tick - age, age, buf[at + 1], buf[at + 2]));
        }
        // (the order a save writes: world.ts savePlasmaFlat's stable sort, newest first, then the turret made first)
        list.sort_by(|a, b| b.made.partial_cmp(&a.made).unwrap_or(std::cmp::Ordering::Equal).then(a.gun.cmp(&b.gun)));
        self.tees[i].plasmas = list;
    }

    // world.ts fireLeft: the ticks left before a turret whose clock reads `last` may fire again (0 .. PLASMA_RATE).
    #[inline]
    fn fire_left(&self, map: &Map, last: f64) -> f64 {
        let base = map.clock().base;
        let l = if last == PLASMA_NEVER { -base } else { last };
        let left = l + map.plasma_rate - self.tick;
        if left > 0.0 {
            left
        } else {
            0.0
        }
    }

    // world.ts plasmaFlown: turret `gun`'s bullet fired on world tick `made` towards (dir_x, dir_y), after `age` ticks of flight.
    fn plasma_flown(&self, map: &Map, gun: usize, made: f64, age: f64, dir_x: f64, dir_y: f64) -> Plasma {
        let e = crate::clock::Light::eval_at(made + map.clock().base);
        let (mut x, mut y) = map.clock().guns[gun].place(map, e);
        let mut vx = f(dir_x);
        let mut vy = f(dir_y);
        let accel = f(1.1);
        let mut k = 0.0;
        while k < age {
            x = f(x + vx);
            y = f(y + vy);
            vx = f(vx * accel);
            vy = f(vy * accel);
            k += 1.0;
        }
        Plasma { gun, made, x, y, vx, vy, life: crate::clock::PLASMA_LIFE - age, dir_x: f(dir_x), dir_y: f(dir_y) }
    }

    // SimWorld.loadFlat for tee i (the world's tick too), then its zone (enterZone at the loaded position).
    pub fn load_flat(&mut self, map: &Map, i: usize, buf: &[f64]) {
        self.tick = buf[FLAT_TICK];
        // (a state of a tee in the middle of its life: TeeRecord.numInputs)
        self.tees[i].num_inputs = 2;
        let flat_extra = self.flat_extra;
        let ninja_off = self.ninja_off;
        {
            let r = &mut self.tees[i];
            r.pos_x = buf[FLAT_POS_X];
            r.pos_y = buf[FLAT_POS_Y];
            r.vel_x = buf[FLAT_VEL_X];
            r.vel_y = buf[FLAT_VEL_Y];
            r.hook_x = buf[FLAT_HOOK_X];
            r.hook_y = buf[FLAT_HOOK_Y];
            r.hook_dir_x = buf[FLAT_HOOK_DIR_X];
            r.hook_dir_y = buf[FLAT_HOOK_DIR_Y];
            r.hook_tick = buf[FLAT_HOOK_TICK];
            r.hook_state = buf[FLAT_HOOK_STATE];
            r.jumped = buf[FLAT_JUMPED];
            r.jumped_total = buf[FLAT_JUMPED_TOTAL];
            r.direction = buf[FLAT_DIRECTION];
            r.angle = buf[FLAT_ANGLE];
            r.colliding = buf[FLAT_COLLIDING];
            r.left_wall = buf[FLAT_LEFT_WALL] == 1.0;
            r.freeze_start = buf[FLAT_FREEZE_START];
            r.is_in_freeze = buf[FLAT_IN_FREEZE] == 1.0;
            r.core_mr = buf[FLAT_CORE_MOVE_RESTRICTIONS];
            r.alive = buf[FLAT_ALIVE] == 1.0;
            r.freeze_ticks_left = buf[FLAT_FREEZE_LEFT];
            r.tele_checkpoint = buf[FLAT_TELE_CHECKPOINT];
            r.mr = buf[FLAT_MOVE_RESTRICTIONS];
            r.prev_x = buf[FLAT_PREV_X];
            r.prev_y = buf[FLAT_PREV_Y];
            r.hook_tele_base_x = buf[FLAT_HOOK_TELE_BASE_X];
            r.hook_tele_base_y = buf[FLAT_HOOK_TELE_BASE_Y];
            r.hooked_player = buf[FLAT_HOOKED_PLAYER];
            r.new_hook = buf[FLAT_NEW_HOOK] == 1.0;
            r.jumps = buf[FLAT_JUMPS];
            r.freeze_end = buf[FLAT_FREEZE_END];
            r.deep_frozen = buf[FLAT_DEEP_FROZEN] == 1.0;
            r.frozen_last_tick = buf[FLAT_FROZEN_LAST_TICK] == 1.0;
            r.reload_timer = buf[FLAT_RELOAD];
            r.active_weapon = buf[FLAT_WEAPON];
            r.spawn_x = buf[FLAT_SPAWN_X];
            r.spawn_y = buf[FLAT_SPAWN_Y];
            let respawn = buf[FLAT_RESPAWN_AT];
            r.respawn_at = if respawn < 0.0 { None } else { Some(respawn) };
            r.endless_hook = buf[FLAT_ENDLESS_HOOK] == 1.0;
            r.hammer_hit_disabled = buf[FLAT_HAMMER_HIT_DISABLED] == 1.0;
            r.live_frozen = buf[FLAT_LIVE_FROZEN] == 1.0;
            let got = to_int32(buf[FLAT_WEAPON_GOT]);
            for w in 0..NUM_WEAPONS {
                r.got[w] = (got & (1 << w)) != 0;
                r.ammo[w] = buf[FLAT_AMMO_0 + w];
            }
            r.queued_weapon = buf[FLAT_QUEUED_WEAPON];
            r.endless_jump = buf[FLAT_ENDLESS_JUMP] == 1.0;
            r.jetpack = buf[FLAT_JETPACK] == 1.0;
            r.last_refill_jumps = buf[FLAT_LAST_REFILL_JUMPS] == 1.0;
            if flat_extra != 0 {
                r.solo = buf[DD_FLAT_SOLO] == 1.0;
                r.collision_disabled = buf[DD_FLAT_COLLISION_DISABLED] == 1.0;
                r.hook_hit_disabled = buf[DD_FLAT_HOOK_HIT_DISABLED] == 1.0;
                if ninja_off >= 0 {
                    let nj = ninja_off as usize;
                    r.ninja_activation_tick = buf[nj + NINJA_FLAT_ACTIVATION_TICK];
                    r.ninja_dir_x = buf[nj + NINJA_FLAT_DIR_X];
                    r.ninja_dir_y = buf[nj + NINJA_FLAT_DIR_Y];
                    r.ninja_move_time = buf[nj + NINJA_FLAT_MOVE_TIME];
                    r.ninja_old_vel = buf[nj + NINJA_FLAT_OLD_VEL];
                    r.last_weapon = buf[nj + NINJA_FLAT_LAST_WEAPON];
                    for w in 0..4 {
                        r.ninja_hit[w] = to_uint32(buf[nj + NINJA_FLAT_HIT_0 + w]);
                    }
                }
            }
        }
        if flat_extra != 0 {
            let sw = &mut self.switchers;
            for (k, &n) in map.switch_buttons.iter().enumerate() {
                let packed = to_int32(buf[DD_FLAT_SWITCHES + 2 * k]);
                sw.status[n] = (packed & 1) as u8;
                sw.ty[n] = (packed >> 1) as u8;
                sw.end_tick[n] = buf[DD_FLAT_SWITCHES + 2 * k + 1];
            }
            // THE DRAGGER BLOCK (world.ts loadFlat): the beams and the picks; a pick here is no other tee's of the team any more
            let nd = self.tees[i].drag_beam.len();
            if map.drag_off >= 0 && nd > 0 {
                let dg = map.drag_off as usize;
                let o = 1 - i;
                let mut beams = 0;
                for j in 0..nd {
                    let v = buf[dg + j];
                    let beam = if v >= 2.0 { (v / 2.0).floor() - 1.0 } else { -1.0 };
                    self.tees[i].drag_beam[j] = beam;
                    if beam >= 0.0 {
                        beams += 1;
                    }
                    let target = if v % 2.0 == 1.0 { 1 } else { 0 };
                    self.tees[i].drag_target[j] = target;
                    if target == 1 && self.tees[o].team == self.tees[i].team {
                        self.tees[o].drag_target[j] = 0;
                    }
                }
                self.tees[i].drag_beams = beams;
            }
            if map.plasma_off >= 0 {
                self.load_plasma_flat(map, i, buf);
            }
            if map.telegun_off >= 0 {
                self.tees[i].telegun = buf[map.telegun_off as usize];
            }
        }
        let (x, y) = (self.tees[i].pos_x, self.tees[i].pos_y);
        self.enter_zone(map, i, x, y);
    }

    // SimWorld.clearInputEdges.
    pub fn clear_input_edges(&mut self, i: usize, fire: f64, wish: f64) {
        let e = &mut self.tees[i].prev_edge;
        e.fire = fire;
        e.next_weapon = 0.0;
        e.prev_weapon = 0.0;
        e.wanted_weapon = wish;
    }

    // SimWorld.hiddenFlagsOf / setHiddenFlags (only on a world whose flat state does not hold the three flags).
    pub fn hidden_flags_of(&self, i: usize) -> i32 {
        if self.flat_extra != 0 {
            return 0;
        }
        let c = &self.tees[i];
        (if c.solo { 1 } else { 0 }) | (if c.collision_disabled { 2 } else { 0 }) | (if c.hook_hit_disabled { 4 } else { 0 })
    }
    pub fn set_hidden_flags(&mut self, i: usize, bits: i32) {
        if self.flat_extra != 0 {
            return;
        }
        let c = &mut self.tees[i];
        c.solo = (bits & 1) != 0;
        c.collision_disabled = (bits & 2) != 0;
        c.hook_hit_disabled = (bits & 4) != 0;
    }

    // SimWorld.setInput (a (0, 0) aim is straight up).
    pub fn set_input(&mut self, i: usize, inp: &Input) {
        let mut d = *inp;
        if d.target_x == 0.0 && d.target_y == 0.0 {
            d.target_y = -1.0;
        }
        self.tees[i].input = d;
    }

    // SimWorld.setTuneZone / enterZone.
    pub fn set_tune_zone(&mut self, i: usize, zone: f64) {
        self.tees[i].tune_zone = zone;
    }
    fn enter_zone(&mut self, map: &Map, i: usize, x: f64, y: f64) {
        if !map.tuned {
            return;
        }
        self.tees[i].tune_zone = map.tune_zone_at(x, y);
    }

    // coreById: the tee of that id when it is alive.
    #[inline(always)]
    fn live_core(&self, id: f64) -> Option<usize> {
        if id == 0.0 {
            if self.tees[0].alive {
                return Some(0);
            }
        } else if id == 1.0 && self.tees[1].alive {
            return Some(1);
        }
        None
    }

    // doorStatus: the team's switch status table, None while no door asks it.
    #[inline]
    fn door_status<'a>(&'a self, map: &Map, i: usize) -> Option<&'a [u8]> {
        if !self.dd_tiles || map.highest_switch == 0 || self.tees[i].team == TEAM_SUPER {
            return None;
        }
        Some(&self.switchers.status)
    }

    // ---- CharacterCore (float) -------------------------------------------------------------------------------------------

    // CharacterCore.tick32(useInput = true, doDeferred).
    fn core_tick(&mut self, map: &Map, i: usize, do_deferred: bool) {
        let tuning = map.tuning_of(self.tees[i].tune_zone);
        let mr = {
            let doors = if map.has_doors { self.door_status(map, i) } else { None };
            let me = &self.tees[i];
            map.get_move_restrictions(me.pos_x, me.pos_y, 18.0, -1, doors)
        };
        self.tees[i].core_mr = mr as f64;
        let input = self.tees[i].core_input;
        let me = &mut self.tees[i];
        let grounded = map.is_solid_either(me.pos_x + PHYSICAL_SIZE / 2.0, me.pos_x - PHYSICAL_SIZE / 2.0, me.pos_y + PHYSICAL_SIZE / 2.0 + 5.0);

        me.vel_x = f(me.vel_x);
        me.vel_y = f(f(me.vel_y) + f(tuning[T_GRAVITY]));

        let max_speed = f(if grounded { tuning[T_GROUND_CONTROL_SPEED] } else { tuning[T_AIR_CONTROL_SPEED] });
        let accel = f(if grounded { tuning[T_GROUND_CONTROL_ACCEL] } else { tuning[T_AIR_CONTROL_ACCEL] });
        let friction = f(if grounded { tuning[T_GROUND_FRICTION] } else { tuning[T_AIR_FRICTION] });

        // useInput
        me.direction = input.direction;
        let pi = std::f64::consts::PI;
        let tmp_angle = self.memo.atan2(input.target_y, input.target_x);
        let me = &mut self.tees[i];
        if tmp_angle < -(pi / 2.0) {
            me.angle = ((tmp_angle + 2.0 * pi) * 256.0).trunc();
        } else {
            me.angle = (tmp_angle * 256.0).trunc();
        }

        if truthy(input.jump) {
            let jumped = to_int32(me.jumped);
            if jumped & 1 == 0 {
                if grounded && ((jumped & 2) == 0 || me.jumps != 0.0) {
                    me.vel_y = -f(tuning[T_GROUND_JUMP_IMPULSE]);
                    if me.jumps > 1.0 {
                        me.jumped = (to_int32(me.jumped) | 1) as f64;
                    } else {
                        me.jumped = (to_int32(me.jumped) | 3) as f64;
                    }
                    me.jumped_total = 0.0;
                } else if (jumped & 2) == 0 {
                    me.vel_y = -f(tuning[T_AIR_JUMP_IMPULSE]);
                    me.jumped = (to_int32(me.jumped) | 3) as f64;
                    me.jumped_total += 1.0;
                }
            }
        } else {
            me.jumped = (to_int32(me.jumped) & !1) as f64;
        }

        if truthy(input.hook) {
            if me.hook_state == HOOK_IDLE {
                let tl = len32(input.target_x, input.target_y);
                let tinv = if tl == 0.0 { 0.0 } else { f(1.0 / tl) };
                let tdx = f(input.target_x * tinv);
                let tdy = f(input.target_y * tinv);
                me.hook_state = HOOK_FLYING;
                me.hook_x = f(f(me.pos_x) + f(f(tdx * PHYSICAL_SIZE) * 1.5));
                me.hook_y = f(f(me.pos_y) + f(f(tdy * PHYSICAL_SIZE) * 1.5));
                me.hook_dir_x = tdx;
                me.hook_dir_y = tdy;
                me.hooked_player = -1.0;
                me.hook_tick = f(SERVER_TICK_SPEED * f(1.25 - f(tuning[T_HOOK_DURATION]))).trunc();
            }
        } else {
            me.hooked_player = -1.0;
            me.hook_state = HOOK_IDLE;
            me.hook_x = me.pos_x;
            me.hook_y = me.pos_y;
        }

        if grounded {
            me.jumped = (to_int32(me.jumped) & !2) as f64;
            me.jumped_total = 0.0;
        }

        if me.direction < 0.0 {
            me.vel_x = saturated_add32(-max_speed, max_speed, me.vel_x, -accel);
        }
        if me.direction > 0.0 {
            me.vel_x = saturated_add32(-max_speed, max_speed, me.vel_x, accel);
        }
        if me.direction == 0.0 {
            me.vel_x = f(me.vel_x * friction);
        }

        // do hook
        if me.hook_state == HOOK_IDLE {
            me.hooked_player = -1.0;
            me.hook_x = me.pos_x;
            me.hook_y = me.pos_y;
        } else if me.hook_state >= HOOK_RETRACT_START && me.hook_state < HOOK_RETRACT_END {
            me.hook_state += 1.0;
        } else if me.hook_state == HOOK_RETRACT_END {
            me.hook_state = HOOK_RETRACTED;
        } else if me.hook_state == HOOK_FLYING {
            // `vec2 HookBase = m_Pos; if(m_NewHook) HookBase = m_HookTeleBase;`
            let (base_x, base_y) = if me.new_hook { (me.hook_tele_base_x, me.hook_tele_base_y) } else { (me.pos_x, me.pos_y) };
            let fire_speed = f(tuning[T_HOOK_FIRE_SPEED]);
            let hook_length = f(tuning[T_HOOK_LENGTH]);
            let mut new_x = f(f(me.hook_x) + f(f(me.hook_dir_x) * fire_speed));
            let mut new_y = f(f(me.hook_y) + f(f(me.hook_dir_y) * fire_speed));
            let bx = f(f(new_x) - f(base_x));
            let by = f(f(new_y) - f(base_y));
            let bl = len32(bx, by);
            if bl > hook_length {
                me.hook_state = HOOK_RETRACT_START;
                let binv = if bl == 0.0 { 0.0 } else { f(1.0 / bl) };
                new_x = f(f(base_x) + f(f(bx * binv) * hook_length));
                new_y = f(f(base_y) + f(f(by * binv) * hook_length));
            }
            let mut going_to_hit_ground = false;
            let mut going_to_retract = false;
            let (hit, tele) = if map.has_hook_tele { map.intersect_line_tele_hook32(me.hook_x, me.hook_y, new_x, new_y) } else { (map.intersect_line_hook32(me.hook_x, me.hook_y, new_x, new_y), 0) };
            let mut tele_nr = 0usize;
            if hit.collision != 0 {
                if (hit.collision & CFLAG_TELEINHOOK) != 0 {
                    tele_nr = tele as usize;
                } else if (hit.collision & CFLAG_NOHOOK) != 0 {
                    going_to_retract = true;
                } else {
                    going_to_hit_ground = true;
                }
                new_x = hit.x;
                new_y = hit.y;
            }

            if !me.hook_hit_disabled && truthy(tuning[T_PLAYER_HOOKING]) && (me.hook_state == HOOK_FLYING || !me.new_hook) {
                let mut best_distance = 0.0;
                // allCores(): the live cores in id order
                for o in 0..2 {
                    if o == i || !self.tees[o].alive {
                        continue;
                    }
                    let (other_solo, opx, opy, oid) = (self.tees[o].solo, self.tees[o].pos_x, self.tees[o].pos_y, self.tees[o].id);
                    let me = &mut self.tees[i];
                    if other_solo || me.solo {
                        continue;
                    }
                    let line_distance = hook_line_distance32(me.hook_x, me.hook_y, new_x, new_y, opx, opy);
                    if line_distance >= 0.0 && line_distance < PHYSICAL_SIZE + 2.0 {
                        let d = len32(f(f(me.hook_x) - f(opx)), f(f(me.hook_y) - f(opy)));
                        if me.hooked_player == -1.0 || d < best_distance {
                            me.hook_state = HOOK_GRABBED;
                            me.hooked_player = oid;
                            best_distance = d;
                        }
                    }
                }
            }
            let me = &mut self.tees[i];
            if me.hook_state == HOOK_FLYING {
                if going_to_hit_ground {
                    me.hook_state = HOOK_GRABBED;
                } else if going_to_retract {
                    me.hook_state = HOOK_RETRACT_START;
                }
                let out = if tele_nr != 0 { map.tele_out[tele_nr] } else { None };
                if let Some((ox, oy)) = out {
                    // gamecore.cpp:393-403 (characterCore.ts): the hook comes out of the number's (first) exit, a launch away from it
                    // the way the tee aims now, m_NewHook set and measured from there; the tee stays.
                    me.hooked_player = -1.0;
                    me.new_hook = true;
                    let tl = len32(input.target_x, input.target_y);
                    let tinv = if tl == 0.0 { 0.0 } else { f(1.0 / tl) };
                    let tdx = f(input.target_x * tinv);
                    let tdy = f(input.target_y * tinv);
                    me.hook_x = f(f(ox) + f(f(tdx * PHYSICAL_SIZE) * 1.5));
                    me.hook_y = f(f(oy) + f(f(tdy * PHYSICAL_SIZE) * 1.5));
                    me.hook_dir_x = tdx;
                    me.hook_dir_y = tdy;
                    me.hook_tele_base_x = me.hook_x;
                    me.hook_tele_base_y = me.hook_y;
                } else {
                    me.hook_x = new_x;
                    me.hook_y = new_y;
                }
            }
        }

        if self.tees[i].hook_state == HOOK_GRABBED {
            if self.tees[i].hooked_player != -1.0 {
                match self.live_core(self.tees[i].hooked_player) {
                    Some(o) => {
                        let (ox, oy) = (self.tees[o].pos_x, self.tees[o].pos_y);
                        let me = &mut self.tees[i];
                        me.hook_x = ox;
                        me.hook_y = oy;
                    }
                    None => {
                        let me = &mut self.tees[i];
                        me.hooked_player = -1.0;
                        me.hook_state = HOOK_RETRACTED;
                        me.hook_x = me.pos_x;
                        me.hook_y = me.pos_y;
                    }
                }
            }
            let me = &mut self.tees[i];
            let hx = f(f(me.hook_x) - f(me.pos_x));
            let hy = f(f(me.hook_y) - f(me.pos_y));
            let hl = len32(hx, hy);
            if me.hooked_player == -1.0 && hl > 46.0 {
                let hinv = f(1.0 / hl);
                let drag_accel = f(tuning[T_HOOK_DRAG_ACCEL]);
                let mut hook_vel_x = f(f(hx * hinv) * drag_accel);
                let mut hook_vel_y = f(f(hy * hinv) * drag_accel);
                if hook_vel_y > 0.0 {
                    hook_vel_y = f(hook_vel_y * f(0.3));
                }
                if (hook_vel_x < 0.0 && me.direction < 0.0) || (hook_vel_x > 0.0 && me.direction > 0.0) {
                    hook_vel_x = f(hook_vel_x * f(0.95));
                } else {
                    hook_vel_x = f(hook_vel_x * f(0.75));
                }
                let nvx = f(f(me.vel_x) + hook_vel_x);
                let nvy = f(f(me.vel_y) + hook_vel_y);
                let nvl = len32(nvx, nvy);
                if nvl < f(tuning[T_HOOK_DRAG_SPEED]) || nvl < len32(f(me.vel_x), f(me.vel_y)) {
                    me.vel_x = nvx;
                    me.vel_y = nvy;
                }
            }

            me.hook_tick += 1.0;
            let hooked = me.hooked_player;
            let hooked_gone = hooked != -1.0 && self.live_core(hooked).is_none();
            let me = &mut self.tees[i];
            if me.hooked_player != -1.0 && (me.hook_tick > SERVER_TICK_SPEED + SERVER_TICK_SPEED / 5.0 || hooked_gone) {
                me.hooked_player = -1.0;
                me.hook_state = HOOK_RETRACTED;
                me.hook_x = me.pos_x;
                me.hook_y = me.pos_y;
            }
        }

        if do_deferred {
            self.core_tick_deferred(map, i);
        }
    }

    // CharacterCore.tickDeferred32.
    fn core_tick_deferred(&mut self, map: &Map, i: usize) {
        let tuning = map.tuning_of(self.tees[i].tune_zone);
        let nudge_reach32 = f(PHYSICAL_SIZE * f(1.45));
        let nudge_min_speed32 = f(0.0001);
        let nudge_damp32 = f(0.85);
        for o in 0..2 {
            if o == i || !self.tees[o].alive {
                continue;
            }
            if self.tees[i].solo || self.tees[o].solo {
                continue;
            }
            let (opx, opy, oid, o_cd) = (self.tees[o].pos_x, self.tees[o].pos_y, self.tees[o].id, self.tees[o].collision_disabled);
            let dx;
            let dy;
            let distance;
            {
                let me = &mut self.tees[i];
                dx = f(f(me.pos_x) - f(opx));
                dy = f(f(me.pos_y) - f(opy));
                distance = len32(dx, dy);
                if !(distance > 0.0) {
                    continue;
                }
                let can_collide = !me.collision_disabled && !o_cd && truthy(tuning[T_PLAYER_COLLISION]);
                if can_collide && distance < PHYSICAL_SIZE * 1.25 {
                    let inv = f(1.0 / distance);
                    let dir_x = f(dx * inv);
                    let dir_y = f(dy * inv);
                    let a = f(nudge_reach32 - distance);
                    let mut vx = f(me.vel_x);
                    let mut vy = f(me.vel_y);
                    let mut velocity075 = f(0.5 * 0.75);
                    let vl = len32(vx, vy);
                    if vl > nudge_min_speed32 {
                        let vinv = f(1.0 / vl);
                        let dot = f(f(f(vx * vinv) * dir_x) + f(f(vy * vinv) * dir_y));
                        let velocity = f(1.0 - f(f(dot + 1.0) / 2.0));
                        velocity075 = f(velocity * 0.75);
                    }
                    vx = f(vx + f(f(dir_x * a) * velocity075));
                    vy = f(vy + f(f(dir_y * a) * velocity075));
                    me.vel_x = f(vx * nudge_damp32);
                    me.vel_y = f(vy * nudge_damp32);
                }
            }

            // handle hook influence
            let me = &self.tees[i];
            if !me.hook_hit_disabled && me.hooked_player == oid && truthy(tuning[T_PLAYER_HOOKING]) && distance > PHYSICAL_SIZE * 1.5 {
                let inv = f(1.0 / distance);
                let dir_x = f(dx * inv);
                let dir_y = f(dy * inv);
                let hook_accel = f(f(tuning[T_HOOK_DRAG_ACCEL]) * f(distance / f(tuning[T_HOOK_LENGTH])));
                let drag_speed = f(tuning[T_HOOK_DRAG_SPEED]);
                {
                    let other = &mut self.tees[o];
                    let nx = saturated_add32(-drag_speed, drag_speed, f(other.vel_x), f(f(hook_accel * dir_x) * 1.5));
                    let ny = saturated_add32(-drag_speed, drag_speed, f(other.vel_y), f(f(hook_accel * dir_y) * 1.5));
                    let (cx, cy) = clamp_vel(other.core_mr, nx, ny);
                    other.vel_x = cx;
                    other.vel_y = cy;
                }
                let me = &mut self.tees[i];
                let nx = saturated_add32(-drag_speed, drag_speed, f(me.vel_x), f(f(-hook_accel * dir_x) * 0.25));
                let ny = saturated_add32(-drag_speed, drag_speed, f(me.vel_y), f(f(-hook_accel * dir_y) * 0.25));
                let (cx, cy) = clamp_vel(me.core_mr, nx, ny);
                me.vel_x = cx;
                me.vel_y = cy;
            }
        }

        let me = &mut self.tees[i];
        if me.hook_state != HOOK_FLYING {
            me.new_hook = false;
        }
        let vx = f(me.vel_x);
        let vy = f(me.vel_y);
        let vl = len32(vx, vy);
        if vl > 6000.0 {
            let vinv = f(1.0 / vl);
            me.vel_x = f(f(vx * vinv) * 6000.0);
            me.vel_y = f(f(vy * vinv) * 6000.0);
        }
    }

    // CharacterCore.move32.
    fn core_move(&mut self, map: &Map, i: usize) {
        let tuning = map.tuning_of(self.tees[i].tune_zone);
        let me = &mut self.tees[i];
        let vx = f(me.vel_x);
        let vy = f(me.vel_y);
        let ramp_value = velocity_ramp32(f(f(f(f(vx * vx) + f(vy * vy)).sqrt()) * 50.0), tuning[T_VELRAMP_START], tuning[T_VELRAMP_RANGE], tuning[T_VELRAMP_CURVATURE]);
        me.vel_x = f(vx * ramp_value);

        let old_vel_x = me.vel_x;
        let (npx, npy, nvx, nvy, grounded) = map.move_box32(me.pos_x, me.pos_y, me.vel_x, me.vel_y, PHYSICAL_SIZE, tuning[T_GROUND_ELASTICITY_X], tuning[T_GROUND_ELASTICITY_Y]);
        // MoveBox's pGrounded (characterCore.ts move32): the air jump back on a bounce off the ground
        if grounded {
            me.jumped = (to_int32(me.jumped) & !2) as f64;
            me.jumped_total = 0.0;
        }
        me.vel_x = nvx;
        me.vel_y = nvy;

        me.colliding = 0.0;
        if me.vel_x < 0.001 && me.vel_x > -0.001 {
            if old_vel_x > 0.0 {
                me.colliding = 1.0;
            } else if old_vel_x < 0.0 {
                me.colliding = 2.0;
            }
        } else {
            me.left_wall = true;
        }

        me.vel_x = f(me.vel_x * f(1.0 / ramp_value));

        if truthy(tuning[T_PLAYER_COLLISION]) && !me.collision_disabled && !me.solo {
            let from_x = f(me.pos_x);
            let from_y = f(me.pos_y);
            let span_x = f(f(npx) - from_x);
            let span_y = f(f(npy) - from_y);
            let distance = len32(span_x, span_y);
            if distance > 0.0 {
                let end = f(distance + 1.0).trunc();
                let mut last_x = from_x;
                let mut last_y = from_y;
                let o = 1 - i;
                let other_live = self.tees[o].alive;
                let (opx, opy, o_solo, o_cd) = (self.tees[o].pos_x, self.tees[o].pos_y, self.tees[o].solo, self.tees[o].collision_disabled);
                let me = &mut self.tees[i];
                let mut someone_near = !(in_range(me.pos_x) && in_range(me.pos_y) && in_range(npx) && in_range(npy));
                if !someone_near {
                    let reach = PHYSICAL_SIZE + 8.0;
                    let lo_x = js_min(me.pos_x, npx) - reach;
                    let hi_x = js_max(me.pos_x, npx) + reach;
                    let lo_y = js_min(me.pos_y, npy) - reach;
                    let hi_y = js_max(me.pos_y, npy) + reach;
                    if other_live && opx >= lo_x && opx <= hi_x && opy >= lo_y && opy <= hi_y {
                        someone_near = true;
                    }
                }
                let mut k = 0.0;
                while someone_near && k < end {
                    let a = f(k / distance);
                    let px = f(from_x + f(span_x * a));
                    let py = f(from_y + f(span_y * a));
                    if other_live && !(me.solo || o_solo || o_cd) {
                        let d = len32(f(px - f(opx)), f(py - f(opy)));
                        if d < PHYSICAL_SIZE {
                            if a > 0.0 {
                                me.pos_x = last_x;
                                me.pos_y = last_y;
                            } else if len32(f(f(npx) - f(opx)), f(f(npy) - f(opy))) > d {
                                me.pos_x = npx;
                                me.pos_y = npy;
                            }
                            return;
                        }
                    }
                    last_x = px;
                    last_y = py;
                    k += 1.0;
                }
            }
        }
        let me = &mut self.tees[i];
        me.pos_x = npx;
        me.pos_y = npy;
    }

    // CharacterCore.quantize32.
    fn core_quantize(&mut self, i: usize) {
        let me = &mut self.tees[i];
        let x = round_to_int32(me.pos_x);
        let y = round_to_int32(me.pos_y);
        let vel_x = cap_int32(round_to_int32(me.vel_x * 256.0));
        let vel_y = cap_int32(round_to_int32(me.vel_y * 256.0));
        let hook_x = round_to_int32(me.hook_x);
        let hook_y = round_to_int32(me.hook_y);
        let hook_dx = round_to_int32(me.hook_dir_x * 256.0);
        let hook_dy = round_to_int32(me.hook_dir_y * 256.0);
        me.pos_x = x;
        me.pos_y = y;
        me.vel_x = vel_x / 256.0;
        me.vel_y = vel_y / 256.0;
        me.hook_x = hook_x;
        me.hook_y = hook_y;
        me.hook_dir_x = hook_dx / 256.0;
        me.hook_dir_y = hook_dy / 256.0;
    }

    // ---- the world (SimWorld) --------------------------------------------------------------------------------------------

    // CCharacter::DoWeaponSwitch.
    fn do_weapon_switch(&mut self, i: usize) {
        let r = &self.tees[i];
        if r.reload_timer != 0.0 || r.queued_weapon == -1.0 {
            return;
        }
        // `weapons[WEAPON_NINJA].got || !weapons[queued].got`, in that order
        if r.got[5] {
            return;
        }
        let q = match r.slot(r.queued_weapon) {
            Some(q) => q,
            None => {
                self.anomaly = ANOMALY_BAD_WEAPON;
                return;
            }
        };
        if !r.got[q] {
            return;
        }
        let w = r.queued_weapon;
        self.set_weapon(i, w);
    }

    // CCharacter::SetWeapon.
    fn set_weapon(&mut self, i: usize, weapon: f64) {
        let r = &mut self.tees[i];
        if weapon == r.active_weapon {
            return;
        }
        r.last_weapon = r.active_weapon;
        r.queued_weapon = -1.0;
        r.active_weapon = weapon;
        if r.active_weapon < 0.0 || r.active_weapon >= NUM_WEAPONS as f64 {
            r.active_weapon = 0.0;
        }
    }

    // CCharacter::HandleWeaponSwitch.
    fn handle_weapon_switch(&mut self, i: usize) {
        let immediate = self.immediate_wish;
        let r = &mut self.tees[i];
        let input = r.input;
        let mut wanted = r.active_weapon;
        if r.queued_weapon != -1.0 {
            wanted = r.queued_weapon;
        }
        let mut anything = false;
        for w in 0..NUM_WEAPONS - 1 {
            if r.got[w] {
                anything = true;
            }
        }
        if !anything {
            return;
        }
        let mut next = count_presses(r.prev_edge.next_weapon, input.next_weapon);
        let mut prev = count_presses(r.prev_edge.prev_weapon, input.prev_weapon);
        if next < 128 {
            while next != 0 {
                wanted = (wanted + 1.0) % NUM_WEAPONS as f64;
                match index_of(wanted, NUM_WEAPONS) {
                    Some(w) => {
                        if r.got[w] {
                            next -= 1;
                        }
                    }
                    None => {
                        self.anomaly = ANOMALY_BAD_WEAPON;
                        return;
                    }
                }
            }
        }
        if prev < 128 {
            while prev != 0 {
                wanted = if wanted - 1.0 < 0.0 { (NUM_WEAPONS - 1) as f64 } else { wanted - 1.0 };
                match index_of(wanted, NUM_WEAPONS) {
                    Some(w) => {
                        if r.got[w] {
                            prev -= 1;
                        }
                    }
                    None => {
                        self.anomaly = ANOMALY_BAD_WEAPON;
                        return;
                    }
                }
            }
        }
        if truthy(input.wanted_weapon) {
            wanted = (if immediate { input.wanted_weapon } else { r.prev_edge.wanted_weapon }) - 1.0;
        }
        if wanted >= 0.0 && wanted < NUM_WEAPONS as f64 && wanted != r.active_weapon {
            match index_of(wanted, NUM_WEAPONS) {
                Some(w) => {
                    if r.got[w] {
                        r.queued_weapon = wanted;
                    }
                }
                None => {
                    self.anomaly = ANOMALY_BAD_WEAPON;
                    return;
                }
            }
        }
        self.do_weapon_switch(i);
    }

    // CCharacter::FireWeapon (the hammer and the ninja; any other weapon's shot is an anomaly).
    fn fire_weapon(&mut self, map: &Map, i: usize, stamp: f64) {
        if self.tees[i].reload_timer != 0.0 {
            return;
        }
        self.do_weapon_switch(i);
        let r = &self.tees[i];
        let aw = r.active_weapon;
        let full_auto = aw == WEAPON_GRENADE || aw == WEAPON_SHOTGUN || aw == WEAPON_LASER || (r.jetpack && aw == WEAPON_GUN) || r.frozen_last_tick;
        // sv_deepfly 0 (world.ts fireWeapon): a deep-frozen tee swings no hammer
        if !map.deepfly && aw == WEAPON_HAMMER && r.deep_frozen {
            return;
        }
        let input = r.input;
        let mut will_fire = count_presses(r.prev_edge.fire, input.fire) > 0;
        let slot = r.slot(aw);
        if full_auto && (to_int32(input.fire) & 1) != 0 && aw >= 0.0 {
            match slot {
                Some(s) => {
                    if r.ammo[s] != 0.0 {
                        will_fire = true;
                    }
                }
                None => {
                    self.anomaly = ANOMALY_BAD_WEAPON;
                    return;
                }
            }
        }
        if !will_fire {
            return;
        }
        if r.freeze_ticks_left > 0.0 {
            return;
        }
        if aw < 0.0 {
            return;
        }
        let s = match slot {
            Some(s) => s,
            None => {
                self.anomaly = ANOMALY_BAD_WEAPON;
                return;
            }
        };
        if r.ammo[s] == 0.0 {
            return;
        }
        let tuning = map.tuning_of(r.tune_zone);

        if aw == WEAPON_HAMMER {
            let mut hits = 0;
            // (sv_hit is in the flag: ddrace_init)
            if !self.tees[i].hammer_hit_disabled {
                let (ex, ey) = (self.tees[i].ent_x, self.tees[i].ent_y);
                let (sx, sy) = hammer_start32(ex, ey, input.target_x, input.target_y);
                let order = self.order;
                for &o in order.iter() {
                    if o == i || !self.tees[o].alive {
                        continue;
                    }
                    // (sv_solo_server: every player in a team of his own)
                    if self.tees[i].solo || self.tees[o].solo || map.solo_server {
                        continue;
                    }
                    let other = &self.tees[o];
                    let pushed = hammer_hit32(sx, sy, ex, ey, other.ent_x, other.ent_y, other.vel_x, other.vel_y, other.mr, tuning[T_HAMMER_STRENGTH]);
                    if let Some((nvx, nvy)) = pushed {
                        let other = &mut self.tees[o];
                        other.vel_x = nvx;
                        other.vel_y = nvy;
                        unfreeze_tee(other);
                        hits += 1;
                    }
                }
                if hits > 0 {
                    self.tees[i].reload_timer = ((tuning[T_HAMMER_HIT_FIRE_DELAY] * SERVER_TICK_SPEED) / 1000.0).trunc();
                }
            }
        } else if aw == WEAPON_NINJA {
            let r = &mut self.tees[i];
            let tx = f(input.target_x);
            let ty = f(input.target_y);
            let divisor = f(f(f(tx * tx) + f(ty * ty)).sqrt());
            if divisor == 0.0 {
                r.ninja_dir_x = 0.0;
                r.ninja_dir_y = 0.0;
            } else {
                let l = f(1.0 / divisor);
                r.ninja_dir_x = f(tx * l);
                r.ninja_dir_y = f(ty * l);
            }
            r.ninja_hit = [0; 4];
            r.ninja_move_time = NINJA_MOVE_TICKS;
            let vx = f(r.vel_x);
            let vy = f(r.vel_y);
            let speed = f(f(f(vx * vx) + f(vy * vy)).sqrt());
            r.ninja_old_vel = js_min(js_max(speed, 0.0), NINJA_OLD_VEL_MAX).trunc();
        } else {
            // a gun, shotgun, grenade or laser shot: projectiles and lasers are not ported
            self.anomaly = ANOMALY_SHOT;
            return;
        }

        let r = &mut self.tees[i];
        if r.ammo[s] > 0.0 {
            r.ammo[s] -= 1.0;
        }
        r.attack_tick = stamp;
        if r.reload_timer == 0.0 && r.active_weapon != -1.0 {
            r.reload_timer = (fire_delay_ms(r.active_weapon, tuning) * SERVER_TICK_SPEED / 1000.0).trunc();
        }
    }

    // CCharacter::HandleNinja.
    fn handle_ninja(&mut self, map: &Map, i: usize) {
        if self.ninja_off < 0 {
            return;
        }
        if self.tees[i].active_weapon != WEAPON_NINJA {
            return;
        }
        let tick = self.tick;
        if self.tees[i].ninja_activation_tick == NINJA_SHIELD_TICK || tick - self.tees[i].ninja_activation_tick > NINJA_DURATION_TICKS {
            self.remove_ninja(i);
            return;
        }
        let tuning = map.tuning_of(self.tees[i].tune_zone);
        let r = &mut self.tees[i];
        r.ninja_move_time -= 1.0;
        if r.ninja_move_time == 0.0 {
            r.vel_x = f(r.ninja_dir_x * r.ninja_old_vel);
            r.vel_y = f(r.ninja_dir_y * r.ninja_old_vel);
        }
        if r.ninja_move_time <= 0.0 {
            return;
        }
        let vx = f(r.ninja_dir_x * NINJA_VELOCITY);
        let vy = f(r.ninja_dir_y * NINJA_VELOCITY);
        let (px, py, _, _, _) = map.move_box32(r.pos_x, r.pos_y, vx, vy, PHYSICAL_SIZE, tuning[T_GROUND_ELASTICITY_X], tuning[T_GROUND_ELASTICITY_Y]);
        r.pos_x = px;
        r.pos_y = py;
        r.vel_x = 0.0;
        r.vel_y = 0.0;

        if r.solo {
            return;
        }
        let (old_x, old_y, team) = (r.ent_x, r.ent_y, r.team);
        let order = self.order;
        for &o in order.iter() {
            if o == i || !self.tees[o].alive {
                continue;
            }
            let other = &self.tees[o];
            let dx = f(other.ent_x - old_x);
            let dy = f(other.ent_y - old_y);
            let dist = f(f(f(dx * dx) + f(dy * dy)).sqrt());
            if !(dist < NINJA_HIT_RADIUS + PHYSICAL_SIZE) {
                continue;
            }
            if other.team != team || map.solo_server {
                continue;
            }
            if other.solo {
                continue;
            }
            let id = other.id as u32;
            let word = (id >> 5) as usize;
            let bit = 1u32 << (id & 31);
            if word < 4 && (self.tees[i].ninja_hit[word] & bit) != 0 {
                continue;
            }
            if dist > NINJA_HIT_RADIUS {
                continue;
            }
            if word < 4 {
                self.tees[i].ninja_hit[word] |= bit;
            }
            let other = &mut self.tees[o];
            let (cx, cy) = clamp_vel(other.mr, f(other.vel_x + 0.0), f(other.vel_y + NINJA_HIT_FORCE_Y));
            other.vel_x = cx;
            other.vel_y = cy;
        }
    }

    // CCharacter::RemoveNinja.
    fn remove_ninja(&mut self, i: usize) {
        let r = &mut self.tees[i];
        r.ninja_dir_x = 0.0;
        r.ninja_dir_y = 0.0;
        r.ninja_activation_tick = 0.0;
        r.ninja_move_time = 0.0;
        r.ninja_old_vel = 0.0;
        r.got[5] = false;
        r.ammo[5] = 0.0;
        r.active_weapon = r.last_weapon;
        let w = r.active_weapon;
        self.set_weapon(i, w);
    }

    // CCharacter::HandleJetpack.
    fn handle_jetpack(&mut self, map: &Map, i: usize) {
        let r = &self.tees[i];
        if !r.jetpack || r.active_weapon < 0.0 {
            return;
        }
        let aw = r.active_weapon;
        let s = match r.slot(aw) {
            Some(s) => s,
            None => {
                self.anomaly = ANOMALY_BAD_WEAPON;
                return;
            }
        };
        let full_auto = aw == WEAPON_GRENADE || aw == WEAPON_SHOTGUN || aw == WEAPON_LASER || aw == WEAPON_GUN;
        let input = r.input;
        let mut will_fire = count_presses(r.prev_edge.fire, input.fire) > 0;
        if full_auto && (to_int32(input.fire) & 1) != 0 && r.ammo[s] != 0.0 {
            will_fire = true;
        }
        if !will_fire {
            return;
        }
        if r.ammo[s] == 0.0 || r.freeze_ticks_left > 0.0 {
            return;
        }
        if aw != WEAPON_GUN {
            return;
        }
        // in float, as the server's (world.ts handleJetpack): normalize, the push, the sum
        let tx = f(input.target_x);
        let ty = f(input.target_y);
        let divisor = f(f(f(tx * tx) + f(ty * ty)).sqrt());
        let (dx, dy) = if divisor == 0.0 {
            (0.0, 0.0)
        } else {
            let l = f(1.0 / divisor);
            (f(tx * l), f(ty * l))
        };
        let push = f(f(f(map.tuning_of(r.tune_zone)[T_JETPACK_STRENGTH]) / 100.0) / f(6.11));
        let r = &mut self.tees[i];
        let (cx, cy) = clamp_vel(r.mr, f(f(r.vel_x) + f(-dx * push)), f(f(r.vel_y) + f(-dy * push)));
        r.vel_x = cx;
        r.vel_y = cy;
    }

    // CCharacter::Die (the respawn bookkeeping only).
    fn die(&mut self, i: usize) {
        let r = &mut self.tees[i];
        if !r.alive {
            return;
        }
        r.alive = false;
        if self.respawn_delay > 0.0 {
            r.respawn_at = Some(self.tick + self.respawn_delay);
        }
    }

    // A respawn: a new character at the head of the entity list (world.ts respawnTee).
    fn respawn_tee(&mut self, map: &Map, i: usize) {
        if self.order[0] != i {
            self.order = [i, 1 - i];
        }
        let sv_hit = self.sv_hit;
        let r = &mut self.tees[i];
        r.reset_core();
        r.pos_x = r.spawn_x;
        r.pos_y = r.spawn_y;
        r.prev_x = r.spawn_x;
        r.prev_y = r.spawn_y;
        r.active_weapon = WEAPON_GUN;
        r.ddrace_init(map.endless_drag, sv_hit);
        r.alive = true;
        r.got = [true, true, false, false, false, false];
        r.ammo = [-1.0, -1.0, 0.0, 0.0, 0.0, 0.0];
        r.last_weapon = WEAPON_HAMMER;
        r.ninja_activation_tick = 0.0;
        r.ninja_dir_x = 0.0;
        r.ninja_dir_y = 0.0;
        r.ninja_move_time = 0.0;
        r.ninja_old_vel = 0.0;
        r.ninja_hit = [0; 4];
        r.queued_weapon = -1.0;
        r.reload_timer = 0.0;
        r.freeze_ticks_left = 0.0;
        r.frozen_last_tick = false;
        r.deep_frozen = false;
        r.last_refill_jumps = false;
        r.tele_checkpoint = 0.0;
        r.mr = 0.0;
        r.respawn_at = None;
        r.num_inputs = -1;
        r.telegun = 0.0;
        let (x, y) = (r.spawn_x, r.spawn_y);
        self.enter_zone(map, i, x, y);
    }

    // CCharacter::ResetHook.
    fn reset_hook(&mut self, i: usize) {
        let c = &mut self.tees[i];
        c.hooked_player = -1.0;
        c.hook_state = HOOK_RETRACTED;
        c.hook_x = c.pos_x;
        c.hook_y = c.pos_y;
    }

    // CGameWorld::ReleaseHooked: every rope on this tee lets go.
    fn release_hooked(&mut self, id: f64) {
        let order = self.order;
        for &o in order.iter() {
            let c = &mut self.tees[o];
            if c.hooked_player != id {
                continue;
            }
            c.hooked_player = -1.0;
            c.hook_state = HOOK_RETRACTED;
        }
    }

    // CCharacter::HandleTiles for one map index (world.ts handleTile).
    fn handle_tile(&mut self, map: &Map, i: usize, index: i64) {
        {
            let doors = if map.has_doors { self.door_status(map, i) } else { None };
            let r = &self.tees[i];
            let mr = map.get_move_restrictions(r.ent_x, r.ent_y, 18.0, index, doors);
            self.tees[i].mr = mr as f64;
        }
        if index < 0 {
            self.tees[i].last_refill_jumps = false;
            return;
        }
        let index = index as usize;
        let tick = self.tick;
        let tele_type = map.tele_type_at_index(index);
        let tele_number = map.tele_number_at_index(index);
        if tele_type == TILE_TELECHECK && tele_number != 0 {
            self.tees[i].tele_checkpoint = tele_number as f64;
        }
        let tile = map.tile(index);
        let ft = map.front_at_index(index);
        // sv_reset_pickups: the start tile's ResetPickups (world.ts handleTile, onStartTile)
        if map.reset_pickups && self.on_start_tile(map, i, tile, ft) {
            self.reset_pickups(i);
        }
        let r = &mut self.tees[i];
        if (tile == TILE_SOLO_ENABLE || ft == TILE_SOLO_ENABLE) && !r.solo {
            r.solo = true;
        } else if (tile == TILE_SOLO_DISABLE || ft == TILE_SOLO_DISABLE) && r.solo {
            r.solo = false;
        }
        if (tile == TILE_FREEZE || ft == TILE_FREEZE) && !r.deep_frozen {
            freeze_tee(tick, r, map.freeze_delay);
        } else if (tile == TILE_UNFREEZE || ft == TILE_UNFREEZE) && !r.deep_frozen {
            unfreeze_tee(r);
        }
        if (tile == TILE_DFREEZE || ft == TILE_DFREEZE) && !r.deep_frozen {
            r.deep_frozen = true;
        } else if (tile == TILE_DUNFREEZE || ft == TILE_DUNFREEZE) && r.deep_frozen {
            r.deep_frozen = false;
        }
        if tile == TILE_LFREEZE || ft == TILE_LFREEZE {
            r.live_frozen = true;
        } else if tile == TILE_LUNFREEZE || ft == TILE_LUNFREEZE {
            r.live_frozen = false;
        }
        if tile == TILE_EHOOK_ENABLE || ft == TILE_EHOOK_ENABLE {
            r.endless_hook = true;
        } else if tile == TILE_EHOOK_DISABLE || ft == TILE_EHOOK_DISABLE {
            r.endless_hook = false;
        }
        if tile == TILE_HIT_DISABLE || ft == TILE_HIT_DISABLE {
            r.hammer_hit_disabled = true;
            r.shotgun_hit_disabled = true;
            r.grenade_hit_disabled = true;
            r.laser_hit_disabled = true;
        } else if tile == TILE_HIT_ENABLE || ft == TILE_HIT_ENABLE {
            r.hammer_hit_disabled = false;
            r.shotgun_hit_disabled = false;
            r.grenade_hit_disabled = false;
            r.laser_hit_disabled = false;
        }
        if (tile == TILE_NPC_DISABLE || ft == TILE_NPC_DISABLE) && !r.collision_disabled {
            r.collision_disabled = true;
        } else if (tile == TILE_NPC_ENABLE || ft == TILE_NPC_ENABLE) && r.collision_disabled {
            r.collision_disabled = false;
        }
        if (tile == TILE_NPH_DISABLE || ft == TILE_NPH_DISABLE) && !r.hook_hit_disabled {
            r.hook_hit_disabled = true;
        } else if (tile == TILE_NPH_ENABLE || ft == TILE_NPH_ENABLE) && r.hook_hit_disabled {
            r.hook_hit_disabled = false;
        }
        if (tile == TILE_UNLIMITED_JUMPS_ENABLE || ft == TILE_UNLIMITED_JUMPS_ENABLE) && !r.endless_jump {
            r.endless_jump = true;
        } else if (tile == TILE_UNLIMITED_JUMPS_DISABLE || ft == TILE_UNLIMITED_JUMPS_DISABLE) && r.endless_jump {
            r.endless_jump = false;
        }
        if (tile == TILE_WALLJUMP || ft == TILE_WALLJUMP) && r.vel_y > 0.0 && r.colliding != 0.0 && r.left_wall {
            r.left_wall = false;
            r.jumped_total = if r.jumps >= 2.0 { r.jumps - 2.0 } else { 0.0 };
            r.jumped = 1.0;
        }
        if (tile == TILE_JETPACK_ENABLE || ft == TILE_JETPACK_ENABLE) && !r.jetpack {
            r.jetpack = true;
        } else if (tile == TILE_JETPACK_DISABLE || ft == TILE_JETPACK_DISABLE) && r.jetpack {
            r.jetpack = false;
        }
        // world.ts handleTile's telegun (on a map where it is in play: the flat state's telegun number)
        if map.telegun_off >= 0 {
            for &(bit, on, off) in [(1i32, 96u8, 97u8), (2, 112, 113), (4, 128, 129)].iter() {
                let tg = r.telegun as i32;
                if (tile == on || ft == on) && tg & bit == 0 {
                    r.telegun = (tg | bit) as f64;
                } else if (tile == off || ft == off) && tg & bit != 0 {
                    r.telegun = (tg & !bit) as f64;
                }
            }
        }
        if tile == TILE_REFILL_JUMPS || ft == TILE_REFILL_JUMPS {
            if !r.last_refill_jumps {
                r.jumped_total = 0.0;
                r.jumped = 0.0;
                r.last_refill_jumps = true;
            }
        } else {
            r.last_refill_jumps = false;
        }

        let mr = to_int32(r.mr);
        if r.vel_y > 0.0 && (mr & CANTMOVE_DOWN) != 0 {
            r.jumped = 0.0;
            r.jumped_total = 0.0;
        }
        if r.mr != 0.0 {
            let (cx, cy) = clamp_vel(r.mr, r.vel_x, r.vel_y);
            r.vel_x = cx;
            r.vel_y = cy;
        }

        if self.dd_tiles {
            self.handle_switch_tile(map, i, index);
        }

        // (the map's rules: world.ts handleTile; a check-in teleporter asks no number)
        if tele_type == TILE_TELEIN || tele_type == TILE_TELEINEVIL {
            if tele_number == 0 {
                return;
            }
            if tele_type == TILE_TELEIN && map.old_tele {
                return;
            }
            let out = match map.tele_out[tele_number as usize] {
                Some(p) => p,
                None => return,
            };
            let r = &mut self.tees[i];
            r.pos_x = out.0;
            r.pos_y = out.1;
            if tele_type == TILE_TELEINEVIL {
                if map.old_tele {
                    return;
                }
                r.vel_x = 0.0;
                r.vel_y = 0.0;
                if !map.tele_hold_hook {
                    self.reset_hook(i);
                    let id = self.tees[i].id;
                    self.release_hooked(id);
                }
            } else if !map.tele_hold_hook {
                self.reset_hook(i);
            }
            if map.tele_lose_weapons {
                self.reset_pickups(i);
            }
            return;
        }
        if tele_type == TILE_TELECHECKINEVIL || tele_type == TILE_TELECHECKIN {
            let evil = tele_type == TILE_TELECHECKINEVIL;
            let mut dest: Option<(f64, f64)> = None;
            let mut k = self.tees[i].tele_checkpoint;
            while k >= 1.0 && dest.is_none() {
                if let Some(n) = index_of(k, 256) {
                    if let Some(p) = map.tele_check_out[n] {
                        dest = Some(p);
                    }
                }
                k -= 1.0;
            }
            let r = &mut self.tees[i];
            match dest {
                Some(p) => {
                    r.pos_x = p.0;
                    r.pos_y = p.1;
                }
                None => {
                    r.pos_x = r.spawn_x;
                    r.pos_y = r.spawn_y;
                }
            }
            if evil {
                r.vel_x = 0.0;
                r.vel_y = 0.0;
            }
            if !map.tele_hold_hook {
                self.reset_hook(i);
                if evil {
                    let id = self.tees[i].id;
                    self.release_hooked(id);
                }
            }
        }
    }

    // ddnet.cpp HandleCharacterTiles' IsOnStartTile (world.ts onStartTile): the scanned tile of either layer, or the tile of either layer
    // under one of the four probes at m_Pos +- the proximity radius / 3.
    fn on_start_tile(&self, map: &Map, i: usize, tile: u8, ft: u8) -> bool {
        if tile == TILE_START || ft == TILE_START {
            return true;
        }
        let r = &self.tees[i];
        let off = f(PHYSICAL_SIZE / 3.0);
        for (dx, dy) in [(1.0, -1.0), (1.0, 1.0), (-1.0, -1.0), (-1.0, 1.0)] {
            let x = f(r.ent_x + dx * off);
            let y = f(r.ent_y + dy * off);
            if map.get_tile_index(x, y) == TILE_START || map.get_front_tile_index(x, y) == TILE_START {
                return true;
            }
        }
        false
    }

    // CCharacter::ResetPickups (world.ts resetPickups): the shotgun, grenade and laser no longer got, the one in hand becomes the gun.
    fn reset_pickups(&mut self, i: usize) {
        let r = &mut self.tees[i];
        for w in 2..NUM_WEAPONS - 1 {
            r.got[w] = false;
            if r.active_weapon == w as f64 {
                r.active_weapon = WEAPON_GUN;
            }
        }
    }

    // HandleTiles' switch tiles (world.ts handleSwitchTile).
    fn handle_switch_tile(&mut self, map: &Map, i: usize, index: usize) {
        let ty = map.switch_type(index);
        if ty == 0 {
            return;
        }
        let number = map.switch_number(index);
        let delay = map.switch_delay(index) as f64;
        let tick = self.tick;
        if self.tees[i].team != 0.0 {
            // only team 0 is ported (the duo world never moves a tee to another team)
            self.anomaly = ANOMALY_TEAM;
            return;
        }
        let not_super = true;
        let n = number as usize;
        let on = number == 0 || self.switchers.status[n] != 0;
        let sw = &mut self.switchers;
        let r = &mut self.tees[i];
        if ty == TILE_SWITCHOPEN && not_super && number > 0 {
            sw.status[n] = 1;
            sw.end_tick[n] = 0.0;
            sw.ty[n] = TILE_SWITCHOPEN;
        } else if ty == TILE_SWITCHTIMEDOPEN && not_super && number > 0 {
            sw.status[n] = 1;
            sw.end_tick[n] = tick + 1.0 + delay * SERVER_TICK_SPEED;
            sw.ty[n] = TILE_SWITCHTIMEDOPEN;
        } else if ty == TILE_SWITCHTIMEDCLOSE && not_super && number > 0 {
            sw.status[n] = 0;
            sw.end_tick[n] = tick + 1.0 + delay * SERVER_TICK_SPEED;
            sw.ty[n] = TILE_SWITCHTIMEDCLOSE;
        } else if ty == TILE_SWITCHCLOSE && not_super && number > 0 {
            sw.status[n] = 0;
            sw.end_tick[n] = 0.0;
            sw.ty[n] = TILE_SWITCHCLOSE;
        } else if ty == TILE_FREEZE && not_super {
            if on {
                freeze_tee(tick, r, delay);
            }
        } else if ty == TILE_DFREEZE && not_super {
            if on {
                r.deep_frozen = true;
            }
        } else if ty == TILE_DUNFREEZE && not_super {
            if on {
                r.deep_frozen = false;
            }
        } else if ty == TILE_LFREEZE && not_super {
            if on {
                r.live_frozen = true;
            }
        } else if ty == TILE_LUNFREEZE && not_super {
            if on {
                r.live_frozen = false;
            }
        } else if ty == TILE_HIT_ENABLE && delay == WEAPON_HAMMER && r.hammer_hit_disabled {
            r.hammer_hit_disabled = false;
        } else if ty == TILE_HIT_DISABLE && delay == WEAPON_HAMMER && !r.hammer_hit_disabled {
            r.hammer_hit_disabled = true;
        } else if ty == TILE_HIT_ENABLE && delay == WEAPON_SHOTGUN && r.shotgun_hit_disabled {
            r.shotgun_hit_disabled = false;
        } else if ty == TILE_HIT_DISABLE && delay == WEAPON_SHOTGUN && !r.shotgun_hit_disabled {
            r.shotgun_hit_disabled = true;
        } else if ty == TILE_HIT_ENABLE && delay == WEAPON_GRENADE && r.grenade_hit_disabled {
            r.grenade_hit_disabled = false;
        } else if ty == TILE_HIT_DISABLE && delay == WEAPON_GRENADE && !r.grenade_hit_disabled {
            r.grenade_hit_disabled = true;
        } else if ty == TILE_HIT_ENABLE && delay == WEAPON_LASER && r.laser_hit_disabled {
            r.laser_hit_disabled = false;
        } else if ty == TILE_HIT_DISABLE && delay == WEAPON_LASER && !r.laser_hit_disabled {
            r.laser_hit_disabled = true;
        } else if ty == TILE_JUMP {
            r.jumps = if delay == 255.0 { -1.0 } else { delay };
        }
    }

    // CGameContext::OnTick's timed switches (world.ts expireSwitches).
    fn expire_switches(&mut self) {
        let tick = self.tick;
        let t = &mut self.switchers;
        for n in 0..t.ty.len() {
            if t.end_tick[n] > tick {
                continue;
            }
            if t.ty[n] == TILE_SWITCHTIMEDOPEN {
                t.status[n] = 0;
                t.end_tick[n] = 0.0;
                t.ty[n] = TILE_SWITCHCLOSE;
            } else if t.ty[n] == TILE_SWITCHTIMEDCLOSE {
                t.status[n] = 1;
                t.end_tick[n] = 0.0;
                t.ty[n] = TILE_SWITCHOPEN;
            }
        }
    }

    // The speedup at the tee's tile (world.ts applySpeedup and applySpeedBoost).
    fn apply_speedup(&mut self, map: &Map, i: usize, index: usize) {
        let (force, max_speed0, dir_x, dir_y, ty) = match map.speedup_at(index) {
            Some(s) => s,
            None => return,
        };
        if ty == TILE_SPEED_BOOST {
            let t = map.tuning_of(self.tees[i].tune_zone);
            let max_speed_scale = 5.0;
            let mut max_speed = max_speed0;
            if max_speed == 0.0 {
                let ramp_speed = t[T_VELRAMP_RANGE] / (50.0 * log(js_max(t[T_VELRAMP_CURVATURE], 1.01)));
                max_speed = (js_max(ramp_speed, t[T_VELRAMP_START] / 50.0) * max_speed_scale).trunc();
            }
            let r = &mut self.tees[i];
            let vx = f(r.vel_x);
            let vy = f(r.vel_y);
            let directional = f(f(dir_x * vx) + f(dir_y * vy));
            let temp_max_speed = f(max_speed / max_speed_scale);
            let add = if f(directional + force) > temp_max_speed { f(temp_max_speed - directional) } else { force };
            let nx = f(vx + f(dir_x * add));
            let ny = f(vy + f(dir_y * add));
            let (cx, cy) = clamp_vel(r.mr, nx, ny);
            r.vel_x = cx;
            r.vel_y = cy;
            return;
        }
        if ty != TILE_SPEED_BOOST_OLD {
            return;
        }
        let r = &mut self.tees[i];
        let mut max_speed = max_speed0;
        if force == 255.0 && max_speed != 0.0 {
            let k = (max_speed / 5.0).trunc();
            r.vel_x = f(dir_x * k);
            r.vel_y = f(dir_y * k);
            return;
        }
        let mr = r.mr;
        if max_speed > 0.0 && max_speed < 5.0 {
            max_speed = 5.0;
        }
        if max_speed > 0.0 {
            let half = f(asin(1.0));
            let old_angle = |x: f64, y: f64| -> f64 {
                let mut a;
                if x > 0.0000001 {
                    a = -f(atan(f(y / x)));
                } else if x < 0.0000001 {
                    a = f(f(atan(f(y / x))) + f(2.0 * half));
                } else if y > 0.0000001 {
                    a = half;
                } else {
                    a = -half;
                }
                if a < 0.0 {
                    a = f(f(4.0 * half) + a);
                }
                a
            };
            let vx = f(r.vel_x);
            let vy = f(r.vel_y);
            let speeder_angle = old_angle(dir_x, dir_y);
            let tee_angle = old_angle(vx, vy);
            let tee_speed = f((vx * vx + vy * vy).sqrt());
            let speed_left = f(f(max_speed / 5.0) - f(f(cos(f(speeder_angle - tee_angle))) * tee_speed));
            // (a tee at rest: NaN, and the tee is flung as on the server: world.ts applySpeedup, physics audit F12)
            let add = if speed_left.trunc().abs() > force && speed_left > 0.0000001 {
                force
            } else if speed_left.trunc().abs() > force {
                -force
            } else {
                speed_left
            };
            r.vel_x = f(vx + f(dir_x * add));
            r.vel_y = f(vy + f(dir_y * add));
        } else {
            r.vel_x = f(f(r.vel_x) + f(dir_x * force));
            r.vel_y = f(f(r.vel_y) + f(dir_y * force));
        }
        if mr != 0.0 {
            let (cx, cy) = clamp_vel(mr, r.vel_x, r.vel_y);
            r.vel_x = cx;
            r.vel_y = cy;
        }
    }

    // DDRacePostCoreTick's tile part (world.ts handleTiles).
    fn handle_tiles(&mut self, map: &Map, i: usize) {
        let (px, py) = (self.tees[i].ent_x, self.tees[i].ent_y);
        let off = PHYSICAL_SIZE / 3.0;
        // (deathPossiblyNear, getTileIndex and getFrontTileIndex all read the cell indexAt gives for the position: worked out once)
        let here = map.index_at(px, py);
        let death_hit = map.death_possibly_near_at(px, py, here)
            && (map.is_death(px + off, py - off) || map.is_death(px + off, py + off) || map.is_death(px - off, py - off) || map.is_death(px - off, py + off));
        let centre = map.tile(here);
        let front_centre = map.front_at_index(here);
        self.tees[i].is_in_freeze = death_hit
            || centre == TILE_FREEZE
            || centre == TILE_DFREEZE
            || centre == TILE_LFREEZE
            || centre == TILE_DEATH
            || front_centre == TILE_FREEZE
            || front_centre == TILE_DFREEZE
            || front_centre == TILE_LFREEZE
            || front_centre == TILE_DEATH;
        if death_hit || map.is_game_layer_clipped(px, py) {
            self.die(i);
            return;
        }
        let current_index = map.get_map_index(px, py);
        if current_index >= 0 {
            self.apply_speedup(map, i, current_index as usize);
        }
        let mut indices = std::mem::take(&mut self.scratch_indices);
        let (prev_x, prev_y) = (self.tees[i].prev_x, self.tees[i].prev_y);
        map.get_map_indices32(prev_x, prev_y, px, py, &mut indices);
        if !indices.is_empty() {
            for &idx in indices.iter() {
                self.handle_tile(map, i, idx as i64);
                if !self.tees[i].alive {
                    break;
                }
            }
        } else {
            self.handle_tile(map, i, current_index);
        }
        self.scratch_indices = indices;
    }

    // CPickup::Tick for every pickup and every live tee (world.ts tickPickups / takePickup).
    fn tick_pickups(&mut self, map: &Map) {
        if map.pickups.is_empty() {
            return;
        }
        let mut near = std::mem::take(&mut self.scratch_pickups);
        let order = self.order;
        // (world.ts tickPickups' moving pickups: at their place after this tick's eval, in descending id among the others)
        let n_sliders = map.clock().pickup_sliders.len();
        let e = if n_sliders > 0 { crate::clock::Light::eval_at(self.tick + map.clock().base) } else { 0 };
        for &i in order.iter() {
            if !self.tees[i].alive {
                continue;
            }
            map.pickups_within(self.tees[i].pos_x, self.tees[i].pos_y, PICKUP_REACH, &mut near, n_sliders > 0);
            if n_sliders > 0 {
                let ex = f(self.tees[i].ent_x);
                let ey = f(self.tees[i].ent_y);
                for s in 0..n_sliders {
                    let (k, (sx, sy)) = {
                        let ps = &mut map.clock().pickup_sliders[s];
                        (ps.0, ps.1.place(map, e))
                    };
                    if !(len32(f(ex - sx), f(ey - sy)) < PICKUP_REACH) {
                        continue;
                    }
                    let id = map.pickups[k].id;
                    let mut at = near.len();
                    near.push(k);
                    while at > 0 && map.pickups[near[at - 1]].id < id {
                        near[at] = near[at - 1];
                        at -= 1;
                    }
                    near[at] = k;
                }
            }
            for &k in near.iter() {
                // a switch layer's pickup is not there while its switch is off (world.ts tickPickups; the duo world's tees are team 0)
                let number = map.pickups[k].number;
                if number > 0.0 && !self.switch_active(map, number) {
                    continue;
                }
                self.take_pickup(map, i, map.pickups[k].tile);
            }
        }
        self.scratch_pickups = near;
    }

    fn take_pickup(&mut self, map: &Map, i: usize, tile: u8) {
        let tick = self.tick;
        match tile {
            TILE_ENTITY_HEALTH_1 => {
                freeze_tee(tick, &mut self.tees[i], map.freeze_delay);
            }
            TILE_ENTITY_ARMOR_1 => {
                let r = &mut self.tees[i];
                let mut took = false;
                for w in 2..NUM_WEAPONS {
                    if r.got[w] {
                        r.got[w] = false;
                        r.ammo[w] = 0.0;
                        took = true;
                    }
                }
                Self::shield_ninja(r);
                if took {
                    r.last_weapon = WEAPON_GUN;
                }
                if r.active_weapon >= WEAPON_SHOTGUN {
                    r.active_weapon = WEAPON_HAMMER;
                }
            }
            TILE_ENTITY_ARMOR_SHOTGUN => Self::take_shield(&mut self.tees[i], 2),
            TILE_ENTITY_ARMOR_GRENADE => Self::take_shield(&mut self.tees[i], 3),
            TILE_ENTITY_ARMOR_NINJA => Self::shield_ninja(&mut self.tees[i]),
            TILE_ENTITY_ARMOR_LASER => Self::take_shield(&mut self.tees[i], 4),
            TILE_ENTITY_WEAPON_SHOTGUN => Self::take_weapon(&mut self.tees[i], 2),
            TILE_ENTITY_WEAPON_GRENADE => Self::take_weapon(&mut self.tees[i], 3),
            TILE_ENTITY_WEAPON_LASER => Self::take_weapon(&mut self.tees[i], 4),
            TILE_ENTITY_POWERUP_NINJA => {
                let r = &mut self.tees[i];
                r.ninja_activation_tick = tick;
                r.got[5] = true;
                r.ammo[5] = -1.0;
                if r.active_weapon != WEAPON_NINJA {
                    r.last_weapon = r.active_weapon;
                }
                r.active_weapon = WEAPON_NINJA;
            }
            _ => {}
        }
    }

    fn take_shield(r: &mut Tee, weapon: usize) {
        if r.got[weapon] {
            r.got[weapon] = false;
            r.ammo[weapon] = 0.0;
            r.last_weapon = WEAPON_GUN;
        }
        if r.active_weapon == weapon as f64 {
            r.active_weapon = WEAPON_HAMMER;
        }
    }

    fn take_weapon(r: &mut Tee, weapon: usize) {
        if !r.got[weapon] || r.ammo[weapon] != -1.0 {
            r.ammo[weapon] = -1.0;
            r.got[weapon] = true;
        }
    }

    fn shield_ninja(r: &mut Tee) {
        r.ninja_dir_x = 0.0;
        r.ninja_dir_y = 0.0;
        r.ninja_activation_tick = NINJA_SHIELD_TICK;
        r.ninja_move_time = 0.0;
    }

    // CCharacter::PreTick: DDRaceTick (the freeze count and the input it lets through), the zone, the core tick.
    fn pre_tick(&mut self, map: &Map, i: usize, do_deferred: bool) {
        let r = &mut self.tees[i];
        let input = r.input;
        let mut core_input = input;
        if r.live_frozen {
            core_input = input;
            core_input.direction = 0.0;
            core_input.jump = 0.0;
        }
        if r.freeze_ticks_left > 0.0 {
            r.freeze_ticks_left -= 1.0;
            if r.freeze_ticks_left == 1.0 {
                unfreeze_tee(r);
            }
            core_input = input;
            core_input.direction = 0.0;
            core_input.jump = 0.0;
            core_input.hook = 0.0;
        }
        r.core_input = core_input;
        let (x, y) = (r.pos_x, r.pos_y);
        self.enter_zone(map, i, x, y);
        self.core_tick(map, i, do_deferred);
    }

    // The float oracle's pieces (lib.rs test_*): one core's TickDeferred or Move, alone.
    pub fn test_tick_deferred(&mut self, map: &Map, i: usize) {
        self.core_tick_deferred(map, i);
    }
    pub fn test_move(&mut self, map: &Map, i: usize) {
        self.core_move(map, i);
    }

    // world.ts switchActive for team 0 (a tee of another team stops the play: ANOMALY_TEAM).
    #[inline]
    fn switch_active(&self, map: &Map, number: f64) -> bool {
        if !self.dd_tiles || number < 0.0 || number > map.highest_switch as f64 {
            return false;
        }
        self.switchers.status[number as usize] != 0
    }

    // world.ts tickBullets: the crazy shotguns' bullets of this tick (clock.rs Bullet), the tees within 29 of CurPos frozen on a
    // tick with a target, a wall or the border.
    fn tick_bullets(&mut self, map: &Map) {
        let clock = map.clock();
        let server_tick = self.tick + clock.base;
        if server_tick < 1.0 {
            return;
        }
        let reach = f(PHYSICAL_SIZE + f(1.0));
        let order = self.order;
        // (the last made first, as the list has them: world.ts tickBullets)
        for b in clock.bullets.iter_mut().rev() {
            let row = b.row_of(map, server_tick);
            if b.explosive {
                let at = (b.prev_x[row], b.prev_y[row], b.cur_x[row], b.cur_y[row], b.col_x[row], b.col_y[row], b.hit[row], b.layer, b.number);
                self.exploding_bullet(map, at);
                continue;
            }
            let (cx, cy) = (b.cur_x[row], b.cur_y[row]);
            let mut victims = 0;
            for &i in order.iter() {
                let r = &self.tees[i];
                if !r.alive {
                    continue;
                }
                let dx = f(f(r.ent_x) - cx);
                let dy = f(f(r.ent_y) - cy);
                if dx.abs() < reach && dy.abs() < reach && len32(dx, dy) < reach {
                    victims += 1;
                }
            }
            if victims == 0 {
                continue;
            }
            let mut enter = b.hit[row] != 0;
            if !enter && self.sv_hit {
                // IntersectCharacter(PrevPos, CurPos, 1.0f, ...): any tee within 29 of the tick's way
                let (px, py) = (b.prev_x[row], b.prev_y[row]);
                for &i in order.iter() {
                    let r = &self.tees[i];
                    if !r.alive {
                        continue;
                    }
                    let d = hook_line_distance32(px, py, cx, cy, r.ent_x, r.ent_y);
                    if d >= 0.0 && d < reach {
                        enter = true;
                        break;
                    }
                }
            }
            if !enter {
                continue;
            }
            for &i in order.iter() {
                if !self.tees[i].alive {
                    continue;
                }
                let dx = f(f(self.tees[i].ent_x) - cx);
                let dy = f(f(self.tees[i].ent_y) - cy);
                if !(len32(dx, dy) < reach) {
                    continue;
                }
                if b.layer == crate::clock::LAYER_SWITCH && !(b.number > 0.0 && self.switch_active(map, b.number)) {
                    continue;
                }
                let tick = self.tick;
                freeze_tee(tick, &mut self.tees[i], map.freeze_delay);
            }
        }
    }

    // world.ts explodingBullet: an exploding crazy shotgun's tick (PrevPos, CurPos, ColPos, the bits, its layer and number).
    #[allow(clippy::type_complexity)]
    fn exploding_bullet(&mut self, map: &Map, at: (f64, f64, f64, f64, f64, f64, u8, f64, f64)) {
        let (px, py, cx, cy, colx, coly, bits, layer, number) = at;
        let order = self.order;
        let far = 164.0 + len32(f(cx - px), f(cy - py)) + 2.0;
        let mut near = false;
        for &i in order.iter() {
            let r = &self.tees[i];
            if r.alive && (r.ent_x - cx).abs() < far && (r.ent_y - cy).abs() < far {
                near = true;
                break;
            }
        }
        if !near {
            return;
        }
        let collide = bits & 1 != 0;
        let (mut ex, mut ey) = (colx, coly);
        let mut target: i32 = -1;
        if self.sv_hit {
            if let Some((id, ix, iy)) = self.intersect_character32(px, py, ex, ey, 1.0) {
                target = id as i32;
                ex = ix;
                ey = iy;
            }
        }
        if target < 0 && bits == 0 {
            return;
        }
        if target < 0 || collide {
            let team = if target < 0 { None } else { Some(self.blast_team_of(map, target as usize)) };
            self.explosion32(map, ex, ey, team);
            return;
        }
        let reach = f(PHYSICAL_SIZE + f(1.0));
        for &i in order.iter() {
            if !self.tees[i].alive {
                continue;
            }
            let dx = f(f(self.tees[i].ent_x) - cx);
            let dy = f(f(self.tees[i].ent_y) - cy);
            if !(len32(dx, dy) < reach) {
                continue;
            }
            if layer == crate::clock::LAYER_SWITCH && !(number > 0.0 && self.switch_active(map, number)) {
                continue;
            }
            let tick = self.tick;
            freeze_tee(tick, &mut self.tees[i], map.freeze_delay);
        }
    }

    // world.ts intersectCharacter32 with no tee left out and none asked for: the tee closest to (x0, y0) of those closer than 28 + radius
    // to the way, in the list's order, and the point of the way closest to it.
    fn intersect_character32(&self, x0: f64, y0: f64, x1: f64, y1: f64, radius: f64) -> Option<(usize, f64, f64)> {
        let fx0 = f(x0);
        let fy0 = f(y0);
        let mut closest = f(len32(f(fx0 - f(x1)), f(fy0 - f(y1))) * 100.0);
        let reach = f(PHYSICAL_SIZE + f(radius));
        let mut found = None;
        for &i in self.order.iter() {
            let r = &self.tees[i];
            if !r.alive {
                continue;
            }
            // closestPointOnLineOrNull32(pos0, pos1, entPos)
            let abx = f(f(x1) - fx0);
            let aby = f(f(y1) - fy0);
            let sq = f(f(abx * abx) + f(aby * aby));
            if !(sq > 0.0) {
                continue;
            }
            let apx = f(f(r.ent_x) - fx0);
            let apy = f(f(r.ent_y) - fy0);
            let t = f(f(f(apx * abx) + f(apy * aby)) / sq);
            let ct = if t < 0.0 {
                0.0
            } else if t > 1.0 {
                1.0
            } else {
                t
            };
            let ipx = f(fx0 + f(abx * ct));
            let ipy = f(fy0 + f(aby * ct));
            let len = len32(f(f(r.ent_x) - ipx), f(f(r.ent_y) - ipy));
            if len < reach {
                let len2 = len32(f(fx0 - ipx), f(fy0 - ipy));
                if len2 < closest {
                    closest = len2;
                    found = Some((i, ipx, ipy));
                }
            }
        }
        found
    }

    // world.ts blastTeamOf: the team CreateExplosion's "once per team" reads (a team of his own for every tee under sv_solo_server).
    #[inline]
    fn blast_team_of(&self, map: &Map, i: usize) -> f64 {
        if map.solo_server {
            -2.0 - self.tees[i].id
        } else {
            self.tees[i].team
        }
    }

    // world.ts explosion32 with no owner and NoDamage (the exploding crazy shotgun's): every tee within 163 of (x, y) with a damage of 1
    // or more, of `team` when there is one, the first of each team, none of the super team, pushed `ForceDir * Dmg * 2` (TakeDamage,
    // applyForce in float); the global tuning's strength (zone 0).
    fn explosion32(&mut self, map: &Map, x: f64, y: f64, team: Option<f64>) {
        let ox = f(x);
        let oy = f(y);
        let reach = f(135.0 + PHYSICAL_SIZE);
        let strength = f(map.tuning_of(0.0)[T_EXPLOSION_STRENGTH]);
        let mut used: [f64; 2] = [f64::NAN; 2];
        let mut n_used = 0;
        let order = self.order;
        for &i in order.iter() {
            if !self.tees[i].alive {
                continue;
            }
            let dx = f(f(self.tees[i].ent_x) - ox);
            let dy = f(f(self.tees[i].ent_y) - oy);
            let l0 = len32(dx, dy);
            if !(l0 < reach) {
                continue;
            }
            let (mut fx, mut fy) = (0.0, 1.0);
            if l0 != 0.0 {
                let (nx, ny) = normalize32(dx, dy);
                fx = nx;
                fy = ny;
            }
            let mut c = f(f(l0 - 48.0) / f(135.0 - 48.0));
            c = if c < 0.0 {
                0.0
            } else if c > 1.0 {
                1.0
            } else {
                c
            };
            let dmg = f(strength * f(1.0 - c));
            if dmg.trunc() == 0.0 {
                continue;
            }
            let tm = self.blast_team_of(map, i);
            if let Some(t) = team {
                if tm != t {
                    continue;
                }
            }
            if tm == TEAM_SUPER || used[..n_used].contains(&tm) {
                continue;
            }
            used[n_used] = tm;
            n_used += 1;
            // applyForce: `m_Core.m_Vel = ClampVel(m_MoveRestrictions, m_Core.m_Vel + Force)` in float
            let r = &mut self.tees[i];
            let (vx, vy) = clamp_vel(r.mr, f(f(r.vel_x) + f(f(fx * dmg) * 2.0)), f(f(r.vel_y) + f(f(fy * dmg) * 2.0)));
            r.vel_x = vx;
            r.vel_y = vy;
        }
    }

    // world.ts tickLights: every tee closer than 28 to a beam (clock.rs Light) frozen.
    fn tick_lights(&mut self, map: &Map) {
        let clock = map.clock();
        let e = crate::clock::Light::eval_at(self.tick + clock.base);
        let reach = f(PHYSICAL_SIZE + 0.0);
        let order = self.order;
        for light in clock.lights.iter_mut() {
            let (cx, cy) = light.centre(map, e);
            let far = light.length + reach + 2.0;
            let mut near = false;
            for &i in order.iter() {
                let r = &self.tees[i];
                if r.alive && (r.ent_x - cx).abs() < far && (r.ent_y - cy).abs() < far {
                    near = true;
                    break;
                }
            }
            if !near {
                continue;
            }
            let (fx, fy, tx, ty) = light.beam(map, e);
            for &i in order.iter() {
                if !self.tees[i].alive {
                    continue;
                }
                let d = hook_line_distance32(fx, fy, tx, ty, self.tees[i].ent_x, self.tees[i].ent_y);
                if d < 0.0 {
                    break;
                }
                if !(d < reach) {
                    continue;
                }
                if light.layer == crate::clock::LAYER_SWITCH && light.number > 0.0 && !self.switch_active(map, light.number) {
                    continue;
                }
                let tick = self.tick;
                freeze_tee(tick, &mut self.tees[i], map.freeze_delay);
            }
        }
    }

    // world.ts tickDraggers: the beams made before this tick, each tee's newest first (by the tick made, then the dragger made first),
    // standing where their dragger stood after the eval before; then on a multiple of 7 server ticks every dragger, the last made first.
    // (The clock's tables are taken afresh for each dragger, never held across a call that takes them too.)
    fn tick_draggers(&mut self, map: &Map, beams: bool) {
        let server_tick = self.tick + map.clock().base;
        let eval_tick = server_tick % crate::clock::LIGHT_EVAL_TICKS == 0.0;
        let before = crate::clock::Light::eval_at(server_tick - 1.0);
        let nd = map.clock().draggers.len();
        let mut list = std::mem::take(&mut self.drag_list);
        for i in 0..(if beams { 2 } else { 0 }) {
            if self.tees[i].drag_beams == 0 {
                continue;
            }
            list.clear();
            for j in 0..nd {
                if self.tees[i].drag_beam[j] >= 0.0 {
                    list.push(j);
                }
            }
            {
                let made = &self.tees[i].drag_beam;
                // (the TS's sort: `made[b] - made[a] || a - b`, both stable, the ticks whole numbers)
                list.sort_by(|&a, &b| made[b].partial_cmp(&made[a]).unwrap_or(std::cmp::Ordering::Equal).then(a.cmp(&b)));
            }
            for &j in list.iter() {
                let d = &mut map.clock().draggers[j];
                let (px, py) = d.place(map, before);
                let props = (d.layer, d.number, d.strength, d.ignore_walls);
                self.beam_tick(map, i, j, props, eval_tick, px, py);
            }
        }
        self.drag_list = list;
        if !eval_tick {
            return;
        }
        let e = (server_tick / crate::clock::LIGHT_EVAL_TICKS) as usize;
        for j in (0..nd).rev() {
            self.dragger_eval(map, j, e);
        }
    }

    // world.ts beamTick: dragger j's beam (`props`: its layer, number, strength and NW rule) on tee i at (px, py).
    #[allow(clippy::too_many_arguments)]
    fn beam_tick(&mut self, map: &Map, i: usize, j: usize, props: (f64, f64, f64, bool), eval_tick: bool, px: f64, py: f64) {
        let (layer, number, strength, nw) = props;
        if !self.tees[i].alive || (eval_tick && layer == crate::clock::LAYER_SWITCH && number > 0.0 && !self.switch_active(map, number)) {
            self.drop_beam(i, j);
            return;
        }
        let ex = f(self.tees[i].ent_x);
        let ey = f(self.tees[i].ent_y);
        let dist = len32(f(ex - px), f(ey - py));
        if !(dist < map.dragger_release) || crate::clock::dragger_blocked(map, px, py, ex, ey, nw) {
            self.drop_beam(i, j);
            return;
        }
        if dist > crate::clock::DRAGGER_STILL {
            let (nx, ny) = normalize32(f(px - ex), f(py - ey));
            let r = &mut self.tees[i];
            let (vx, vy) = clamp_vel(r.mr, f(r.vel_x + f(nx * strength)), f(r.vel_y + f(ny * strength)));
            r.vel_x = vx;
            r.vel_y = vy;
        }
    }

    fn drop_beam(&mut self, i: usize, j: usize) {
        let r = &mut self.tees[i];
        if r.drag_beam[j] < 0.0 {
            return;
        }
        r.drag_beam[j] = -1.0;
        r.drag_beams -= 1;
    }

    // world.ts draggerEval: dragger j's picks at eval e.
    fn dragger_eval(&mut self, map: &Map, j: usize, e: usize) {
        let d = &mut map.clock().draggers[j];
        let (px, py) = d.place(map, e);
        let props = (d.layer, d.number, d.strength, d.ignore_walls);
        let (layer, number, _, nw) = props;
        let mut is_target = [false; 2];
        let mut can_still = [false; 2];
        // the teams of the tees in id order, as the TS lists them (TEAM_SUPER left out)
        let mut teams: [f64; 2] = [0.0; 2];
        let mut n_teams = 0;
        for i in 0..2 {
            let t = self.tees[i].team;
            if t != TEAM_SUPER && !teams[..n_teams].contains(&t) {
                teams[n_teams] = t;
                n_teams += 1;
            }
        }
        let mut min_dist = [0.0f64; 2];
        let mut closest = [-1i32; 2];
        let order = self.order;
        for &i in order.iter() {
            let r = &self.tees[i];
            if !r.alive {
                continue;
            }
            let ex = f(r.ent_x);
            let ey = f(r.ent_y);
            let dist = len32(f(ex - px), f(ey - py));
            if !(dist < map.dragger_reach) {
                continue;
            }
            let team = r.team;
            if team == TEAM_SUPER {
                continue;
            }
            if layer == crate::clock::LAYER_SWITCH && number > 0.0 && !self.switch_active(map, number) {
                continue;
            }
            if crate::clock::dragger_blocked(map, px, py, ex, ey, nw) {
                continue;
            }
            if map.solo_server || r.solo {
                is_target[i] = true;
                continue;
            }
            let distance = dist.trunc();
            let t = teams[..n_teams].iter().position(|&x| x == team).unwrap_or(0);
            if min_dist[t] == 0.0 || min_dist[t] > distance {
                min_dist[t] = distance;
                closest[t] = i as i32;
            }
            can_still[i] = true;
        }
        for t in 0..n_teams {
            let mut pick = -1i32;
            for i in 0..2 {
                if pick < 0 && self.tees[i].team == teams[t] && self.tees[i].drag_target[j] == 1 {
                    pick = i as i32;
                }
            }
            if pick < 0 || !can_still[pick as usize] {
                pick = closest[t];
            }
            for i in 0..2 {
                if self.tees[i].team == teams[t] {
                    self.tees[i].drag_target[j] = if i as i32 == pick { 1 } else { 0 };
                }
            }
            if pick >= 0 {
                is_target[pick as usize] = true;
            }
        }
        let tick = self.tick;
        for i in 0..2 {
            if self.tees[i].team == TEAM_SUPER {
                self.tees[i].drag_target[j] = 0;
            }
            if is_target[i] && self.tees[i].drag_beam[j] < 0.0 {
                self.tees[i].drag_beam[j] = tick;
                self.tees[i].drag_beams += 1;
                self.beam_tick(map, i, j, props, true, px, py);
            } else if !is_target[i] && self.tees[i].drag_beam[j] >= 0.0 {
                self.drop_beam(i, j);
            }
        }
    }

    // world.ts tickRuntime: every plasma bullet and dragger beam made before this tick, in the ENTTYPE_LASER list's order (the tick made,
    // newest first; the rank made first; the higher client id first).
    fn tick_runtime(&mut self, map: &Map) {
        let server_tick = self.tick + map.clock().base;
        let eval_tick = server_tick % crate::clock::LIGHT_EVAL_TICKS == 0.0;
        let before = crate::clock::Light::eval_at(server_tick - 1.0);
        let nd = map.clock().draggers.len();
        let mut run = std::mem::take(&mut self.run);
        run.clear();
        for i in 0..2 {
            let id = self.tees[i].id;
            for (k, q) in self.tees[i].plasmas.iter().enumerate() {
                let rank = map.clock().guns[q.gun].rank;
                run.push(((q.made * 4096.0 + (4095.0 - rank)) * 128.0 + id, (i * 65536 + k) as i64));
            }
            if self.tees[i].drag_beams > 0 {
                for j in 0..nd {
                    let m = self.tees[i].drag_beam[j];
                    if m < 0.0 {
                        continue;
                    }
                    let rank = map.clock().draggers[j].rank;
                    run.push(((m * 4096.0 + (4095.0 - rank)) * 128.0 + id, -1 - (i * nd + j) as i64));
                }
            }
        }
        // (the TS's `keys[b] - keys[a]`, both sorts stable)
        run.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
        let mut gone = false;
        for &(_, r) in run.iter() {
            if r >= 0 {
                let i = (r / 65536) as usize;
                let k = (r % 65536) as usize;
                if !self.plasma_tick(map, i, k) {
                    self.tees[i].plasmas[k].life = -1.0;
                    gone = true;
                }
                continue;
            }
            let v = (-1 - r) as usize;
            let i = v / nd;
            let j = v % nd;
            if self.tees[i].drag_beam[j] < 0.0 {
                continue;
            }
            let d = &mut map.clock().draggers[j];
            let (px, py) = d.place(map, before);
            let props = (d.layer, d.number, d.strength, d.ignore_walls);
            self.beam_tick(map, i, j, props, eval_tick, px, py);
        }
        if gone {
            for t in self.tees.iter_mut() {
                t.plasmas.retain(|q| q.life >= 0.0);
            }
        }
        self.run = run;
    }

    // world.ts plasmaTick: bullet k of tee i (its target), false when it is gone.
    fn plasma_tick(&mut self, map: &Map, i: usize, k: usize) -> bool {
        let mut q = self.tees[i].plasmas[k];
        if q.life == 0.0 || !self.tees[i].alive {
            return false;
        }
        q.life -= 1.0;
        q.x = f(q.x + q.vx);
        q.y = f(q.y + q.vy);
        let accel = f(1.1);
        q.vx = f(q.vx * accel);
        q.vy = f(q.vy * accel);
        self.tees[i].plasmas[k] = q;
        let nx = f(q.x + q.vx);
        let ny = f(q.y + q.vy);
        let (freeze, explosive) = {
            let g = &map.clock().guns[q.gun];
            (g.freeze, g.explosive)
        };
        let mut alive = true;
        if let Some((h, _, _)) = self.intersect_character32_with(map, q.x, q.y, nx, ny, 0.0, i) {
            if self.tees[h].team != TEAM_SUPER {
                let tick = self.tick;
                if freeze {
                    freeze_tee(tick, &mut self.tees[h], map.freeze_delay);
                } else {
                    unfreeze_tee(&mut self.tees[h]);
                }
                if explosive {
                    self.explosion32_owned(map, q.x, q.y, i);
                }
                alive = false;
            }
        }
        if crate::clock::dragger_blocked(map, q.x, q.y, nx, ny, false) {
            if explosive {
                self.explosion32_owned(map, q.x, q.y, i);
            }
            alive = false;
        }
        alive
    }

    // world.ts intersectCharacter32 with collideWith = tee `with`: a tee that cannot collide with it (world.ts cannotCollide: either solo,
    // or sv_solo_server) left out.
    #[allow(clippy::too_many_arguments)]
    fn intersect_character32_with(&self, map: &Map, x0: f64, y0: f64, x1: f64, y1: f64, radius: f64, with: usize) -> Option<(usize, f64, f64)> {
        let fx0 = f(x0);
        let fy0 = f(y0);
        let mut closest = f(len32(f(fx0 - f(x1)), f(fy0 - f(y1))) * 100.0);
        let reach = f(PHYSICAL_SIZE + f(radius));
        let mut found = None;
        for &i in self.order.iter() {
            let r = &self.tees[i];
            if !r.alive {
                continue;
            }
            if i != with && (map.solo_server || r.solo || self.tees[with].solo) {
                continue;
            }
            let abx = f(f(x1) - fx0);
            let aby = f(f(y1) - fy0);
            let sq = f(f(abx * abx) + f(aby * aby));
            if !(sq > 0.0) {
                continue;
            }
            let apx = f(f(r.ent_x) - fx0);
            let apy = f(f(r.ent_y) - fy0);
            let t = f(f(f(apx * abx) + f(apy * aby)) / sq);
            let ct = if t < 0.0 {
                0.0
            } else if t > 1.0 {
                1.0
            } else {
                t
            };
            let ipx = f(fx0 + f(abx * ct));
            let ipy = f(fy0 + f(aby * ct));
            let len = len32(f(f(r.ent_x) - ipx), f(f(r.ent_y) - ipy));
            if len < reach {
                let len2 = len32(f(fx0 - ipx), f(fy0 - ipy));
                if len2 < closest {
                    closest = len2;
                    found = Some((i, ipx, ipy));
                }
            }
        }
        found
    }

    // world.ts explosion32 with tee `owner` as the owner and NoDamage (a plasma bullet's): every tee within 163 of (x, y) with a damage of 1
    // or more that can collide with the owner, the first of each team, none of the super team, pushed `ForceDir * Dmg * 2`; the strength
    // of the owner's zone (world.ts explosionStrength: where the owner is).
    fn explosion32_owned(&mut self, map: &Map, x: f64, y: f64, owner: usize) {
        let ox = f(x);
        let oy = f(y);
        let reach = f(135.0 + PHYSICAL_SIZE);
        let zone = if map.tuned { map.tune_zone_at(self.tees[owner].pos_x, self.tees[owner].pos_y) } else { 0.0 };
        let strength = f(map.tuning_of(zone)[T_EXPLOSION_STRENGTH]);
        let mut used: [f64; 2] = [f64::NAN; 2];
        let mut n_used = 0;
        let order = self.order;
        for &i in order.iter() {
            if !self.tees[i].alive {
                continue;
            }
            let dx = f(f(self.tees[i].ent_x) - ox);
            let dy = f(f(self.tees[i].ent_y) - oy);
            let l0 = len32(dx, dy);
            if !(l0 < reach) {
                continue;
            }
            let (mut fx, mut fy) = (0.0, 1.0);
            if l0 != 0.0 {
                let (nx, ny) = normalize32(dx, dy);
                fx = nx;
                fy = ny;
            }
            let mut c = f(f(l0 - 48.0) / f(135.0 - 48.0));
            c = if c < 0.0 {
                0.0
            } else if c > 1.0 {
                1.0
            } else {
                c
            };
            let dmg = f(strength * f(1.0 - c));
            if dmg.trunc() == 0.0 {
                continue;
            }
            // (world.ts cannotCollide(rec, owner))
            if i != owner && (map.solo_server || self.tees[i].solo || self.tees[owner].solo) {
                continue;
            }
            let tm = self.blast_team_of(map, i);
            if tm == TEAM_SUPER || used[..n_used].contains(&tm) {
                continue;
            }
            used[n_used] = tm;
            n_used += 1;
            let r = &mut self.tees[i];
            let (vx, vy) = clamp_vel(r.mr, f(f(r.vel_x) + f(f(fx * dmg) * 2.0)), f(f(r.vel_y) + f(f(fy * dmg) * 2.0)));
            r.vel_x = vx;
            r.vel_y = vy;
        }
    }

    // world.ts tickGuns: every turret, the last made first, at the eval in force.
    fn tick_guns(&mut self, map: &Map) {
        let e = crate::clock::Light::eval_at(self.tick + map.clock().base);
        let ng = map.clock().guns.len();
        for k in (0..ng).rev() {
            self.gun_fire(map, k, e);
        }
    }

    // world.ts gunFire: turret k's targets at eval e and its bullets at them (each put first in its tee's list: the newest, and of this
    // tick the turret made first, as the turrets fire from the last made).
    fn gun_fire(&mut self, map: &Map, k: usize, e: usize) {
        let (gx, gy, layer, number) = {
            let g = &mut map.clock().guns[k];
            let (x, y) = g.place(map, e);
            (x, y, g.layer, g.number)
        };
        let mut targets = [false; 2];
        let mut teams: [f64; 2] = [0.0; 2];
        let mut n_teams = 0;
        let mut min_dist = [0.0f64; 2];
        let mut closest = [-1i32; 2];
        let tick = self.tick;
        let order = self.order;
        let mut any = false;
        for &i in order.iter() {
            let r = &self.tees[i];
            if !r.alive {
                continue;
            }
            let ex = f(r.ent_x);
            let ey = f(r.ent_y);
            let dist = len32(f(ex - gx), f(ey - gy));
            if !(dist < map.plasma_reach) {
                continue;
            }
            let team = r.team;
            if team == TEAM_SUPER {
                continue;
            }
            if layer == crate::clock::LAYER_SWITCH && number > 0.0 && !self.switch_active(map, number) {
                continue;
            }
            let is_solo = map.solo_server || r.solo;
            let last = if is_solo { r.solo_fire[k] } else { self.team_fire[k] };
            if self.fire_left(map, last) > 0.0 {
                continue;
            }
            if map.intersect_line32(gx, gy, ex, ey).collision != 0 {
                continue;
            }
            if is_solo {
                targets[i] = true;
                self.tees[i].solo_fire[k] = tick;
                any = true;
                continue;
            }
            let distance = dist.trunc();
            let t = match teams[..n_teams].iter().position(|&x| x == team) {
                Some(t) => t,
                None => {
                    teams[n_teams] = team;
                    n_teams += 1;
                    n_teams - 1
                }
            };
            if min_dist[t] == 0.0 || min_dist[t] > distance {
                min_dist[t] = distance;
                closest[t] = i as i32;
            }
        }
        for t in 0..n_teams {
            if closest[t] < 0 {
                continue;
            }
            targets[closest[t] as usize] = true;
            // (the duo world's tees are of team 0: its clock)
            self.team_fire[k] = tick;
            any = true;
        }
        if !any {
            return;
        }
        for i in 0..2 {
            if !targets[i] {
                continue;
            }
            let (dx, dy) = normalize32(f(f(self.tees[i].ent_x) - gx), f(f(self.tees[i].ent_y) - gy));
            let q = Plasma { gun: k, made: tick, x: gx, y: gy, vx: dx, vy: dy, life: crate::clock::PLASMA_LIFE, dir_x: dx, dir_y: dy };
            self.tees[i].plasmas.insert(0, q);
        }
    }

    // SimWorld.step.
    pub fn step(&mut self, map: &Map) {
        self.tick += 1.0;
        for i in 0..2 {
            let r = &self.tees[i];
            if !r.alive {
                if let Some(at) = r.respawn_at {
                    if self.tick >= at {
                        self.respawn_tee(map, i);
                    }
                }
            }
        }
        for t in self.tees.iter_mut() {
            t.ent_x = t.pos_x;
            t.ent_y = t.pos_y;
        }
        let order = self.order;
        // phase 1a: OnDirectInput's weapon switch and fire for every tee, in client-id order (world.ts step: server.cpp:3581-3597)
        for i in 0..2 {
            if !self.tees[i].alive {
                continue;
            }
            // (the first direct input of a new character fires nothing: world.ts step, TeeRecord.numInputs)
            if self.tees[i].num_inputs < 2 {
                self.tees[i].num_inputs += 1;
            }
            if self.tees[i].num_inputs > 1 {
                self.handle_weapon_switch(i);
                let stamp = self.tick - 1.0;
                self.fire_weapon(map, i, stamp);
            }
            let r = &mut self.tees[i];
            r.prev_edge = r.input;
        }
        // the map's clockwork: its bullets (ENTTYPE_PROJECTILE) then its lights (ENTTYPE_LASER), before the pickups (world.ts
        // tickEntities)
        if map.has_clock {
            self.tick_bullets(map);
            // (world.ts tickEntities: on a map with plasma turrets their bullets and the draggers' beams first, in the list's order, then
            // the lights, the draggers' evals and the turrets)
            let guns = !map.clock().guns.is_empty();
            if guns {
                self.tick_runtime(map);
            }
            self.tick_lights(map);
            if !map.clock().draggers.is_empty() {
                self.tick_draggers(map, !guns);
            }
            if guns {
                self.tick_guns(map);
            }
        }
        if self.pickups {
            self.tick_pickups(map);
        }
        let no_weak_hook = self.no_weak_hook;
        if no_weak_hook {
            for &i in order.iter() {
                if self.tees[i].alive {
                    self.pre_tick(map, i, false);
                }
            }
        }
        for &i in order.iter() {
            if !self.tees[i].alive {
                continue;
            }
            if no_weak_hook {
                self.core_tick_deferred(map, i);
            } else {
                self.pre_tick(map, i, true);
            }
            self.handle_ninja(map, i);
            self.handle_jetpack(map, i);
            if self.tees[i].reload_timer > 0.0 {
                self.tees[i].reload_timer -= 1.0;
            } else {
                let stamp = self.tick;
                self.fire_weapon(map, i, stamp);
            }
            let tick = self.tick;
            let r = &mut self.tees[i];
            if r.endless_hook {
                r.hook_tick = 0.0;
            }
            r.frozen_last_tick = false;
            if r.deep_frozen {
                freeze_tee(tick, r, map.freeze_delay);
            }
            apply_jump_rules(r);
            if r.endless_jump && r.jumped > 1.0 {
                r.jumped = 1.0;
            }
            self.handle_tiles(map, i);
            let r = &mut self.tees[i];
            r.prev_x = r.pos_x;
            r.prev_y = r.pos_y;
        }
        for &i in order.iter() {
            if !self.tees[i].alive {
                continue;
            }
            self.core_move(map, i);
            self.core_quantize(i);
        }
        if self.dd_tiles {
            self.expire_switches();
        }
    }
}

#[inline(always)]
fn b(v: bool) -> f64 {
    if v {
        1.0
    } else {
        0.0
    }
}

// weaponFireDelayMs.
fn fire_delay_ms(weapon: f64, t: &Tuning) -> f64 {
    if weapon == WEAPON_HAMMER {
        t[T_HAMMER_FIRE_DELAY]
    } else if weapon == WEAPON_GUN {
        t[T_GUN_FIRE_DELAY]
    } else if weapon == WEAPON_SHOTGUN {
        t[T_SHOTGUN_FIRE_DELAY]
    } else if weapon == WEAPON_GRENADE {
        t[T_GRENADE_FIRE_DELAY]
    } else if weapon == WEAPON_LASER {
        t[T_LASER_FIRE_DELAY]
    } else if weapon == WEAPON_NINJA {
        t[T_NINJA_FIRE_DELAY]
    } else {
        0.0
    }
}
