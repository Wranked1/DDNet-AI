// THE EXPLORER in WebAssembly: src/plan/duoExplore.ts exploreJoint's whole loop for the WASM duo world: the archive (the cells, their
// elites, the nodes and their parent chains, the pool of flat states), the selection, the chunk from the chosen node (raw slots or the
// joint macro decisions, the slots' inputs, the ticks, the per-tick field, goal and death checks, the cell key, the elite metrics, the
// test of the state against its cell), the store and the evictions. JS crosses into the module once per run (Explorer::run), and is
// called back only where both tees have met the goal (js_end), for the rest of the end: the sound-end roll and the replay of the tapes,
// which stay the TS core's.
//
// THE SAME RESULTS, NUMBER FOR NUMBER, as the TS explorer: the random draws are the TS Rng's (duoClimb.ts: the same recurrence on the same
// 32-bit state), drawn in the TS's order (the selection's samples, the chunk's, the evictions'); every input, key, metric, weight and
// score is the TS's expression in the TS's order of operations (the trig of the fixed aims and of the anchor throws is the JS engine's
// own, as tables, Math.atan2 is imported and Math.hypot is the engine's algorithm, checked against it on load: `hypot` below; the
// weights use only + - * / and sqrt, which IEEE 754 fixes); the lists of
// cells are the TS's arrays (the same swap-removes, so a random index draws the same cell), the pool's free slots the same stack; the
// field is the PathSearcher's per-tile table (fieldAt depends on the tile only), the goal test goalReached's. A node is kept while it is
// an elite of a cell or an ancestor of one (a count of its children: what the TS leaves to the garbage collector), with the slots of the
// chunk that made it. The rope anchors are computed here from the same rays when the caller's searcher is fresh (own_anchors), else asked
// of JS (js_anchors: PathSearcher.anchorsFrom, cached there).
//
// THE CLIMB's play (duoClimb.ts climbJoint's `play`) is here too, on the same tables (climb_init, climb_play, climb_adopt): a plan's
// slots played from the start or from a snapshot, what each tee reaches, the snapshots; the moves and the scores stay in JS.

use crate::js::*;
use crate::map::*;
use crate::world::*;
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(target_arch = "wasm32")]
mod imports {
    #[link(wasm_import_module = "env")]
    extern "C" {
        pub fn js_hypot(x: f64, y: f64) -> f64;
        pub fn js_end() -> i32;
        pub fn js_anchors(x: f64, y: f64) -> i32;
    }
}
#[cfg(target_arch = "wasm32")]
fn call_end() -> i32 {
    unsafe { imports::js_end() }
}
#[cfg(target_arch = "wasm32")]
fn call_anchors(x: f64, y: f64) -> i32 {
    unsafe { imports::js_anchors(x, y) }
}
#[cfg(not(target_arch = "wasm32"))]
fn call_end() -> i32 {
    0
}
#[cfg(not(target_arch = "wasm32"))]
fn call_anchors(_x: f64, _y: f64) -> i32 {
    0
}

// Math.hypot of two numbers. The standard leaves its last bit to the engine, so the engine's own is what counts: hypot_own is V8's
// algorithm (builtins/math.tq MathHypot), the JS wrapper compares it with the engine's Math.hypot when a module is loaded (wasmSim.ts
// hypotIsEngines) and, were they ever to differ, has every hypot here ask the engine (HYPOT_BY_JS: js_hypot, a call out of the module,
// about ten times dearer).
pub static HYPOT_BY_JS: AtomicBool = AtomicBool::new(false);
#[inline]
pub fn hypot(x: f64, y: f64) -> f64 {
    #[cfg(target_arch = "wasm32")]
    if HYPOT_BY_JS.load(Ordering::Relaxed) {
        return unsafe { imports::js_hypot(x, y) };
    }
    hypot_own(x, y)
}
// V8's MathHypot for two arguments: the larger magnitude, each magnitude over it, their squares summed with Kahan's compensation, the
// root times the larger (an infinity wins over a NaN; no fused multiply-add: WebAssembly has none).
#[inline]
pub fn hypot_own(x: f64, y: f64) -> f64 {
    let (ax, ay) = (x.abs(), y.abs());
    let (xn, yn) = (x.is_nan(), y.is_nan());
    let mut max = 0.0;
    if !xn && ax > max {
        max = ax;
    }
    if !yn && ay > max {
        max = ay;
    }
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if xn || yn {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let n = ax / max;
    let summand = n * n - 0.0;
    let sum = 0.0 + summand;
    let compensation = (sum - 0.0) - summand;
    let n = ay / max;
    let summand = n * n - compensation;
    let sum2 = sum + summand;
    sum2.sqrt() * max
}

const TILE: f64 = 32.0;
const HOOK_IDLE: f64 = 0.0;
const HOOK_FLYING: f64 = 4.0;
const HOOK_GRABBED: f64 = 5.0;
// duoReplay.ts acts and codes
const ACT_NONE: i32 = 0;
const ACT_HOLD: i32 = 1;
const ACT_THROW_PARTNER: i32 = 2;
const ACT_HAMMER_PARTNER: i32 = 3;
const ACT_THROW_ANCHOR: i32 = 4;
const ACT_HAMMER_HELD: i32 = 5;
const ACT_FLY: i32 = 6;
const ACT_WAIT: i32 = 7;
const FLY_CYCLE_TICKS: i32 = 24;
const FLY_TOP: i32 = 0;
const FLY_BOTTOM: i32 = 1;
const HH_BASE: i32 = 32;
const HH_RESCUER: i32 = 0;
const HH_FROZEN: i32 = 1;
const HH_TICKS: [i32; 8] = [8, 12, 16, 20, 24, 28, 32, 40];
const DUO_MACRO_TICKS: i32 = 4;
// duoSearch.ts
const HAMMER_REACH_PX: f64 = 63.0;
const ROPE_REACH_PX: f64 = 380.0 - 4.0;
const FLY_CYCLES: [i32; 2] = [1, 2];
const FLY_MIN_DY: f64 = 20.0;
const FLY_UP_PX: f64 = 2.0 * TILE;
const HH_OFFER: [i32; 3] = [1, 3, 5];
const HH_BELOW_PX: f64 = 64.0;
// duoExplore.ts
const SPEED_SLOW: f64 = 4.0;
const SPEED_MID: f64 = 10.0;
const CLASSES: f64 = 18.0;
const CRIT_EARLIEST: usize = 0;
const CRIT_FAST: usize = 1;
const CRIT_SAFE: usize = 2;
const DUO_WAIT: i32 = 1 | (ACT_WAIT << 3);

#[inline]
fn encode_duo(dir: i32, jump: i32, act: i32, ang: i32) -> i32 {
    (dir + 1) | (jump << 2) | (act << 3) | (ang << 6)
}
#[inline]
fn encode_fly(dir: i32, role: i32, cycles: i32) -> i32 {
    encode_duo(dir, 0, ACT_FLY, role | ((cycles - 1) << 1))
}
#[inline]
fn encode_hammer_hit(dir: i32, jump: i32, role: i32, len_idx: i32) -> i32 {
    encode_duo(dir, jump, ACT_WAIT, HH_BASE | role | (len_idx << 1))
}
#[inline]
fn act_of(c: i32) -> i32 {
    (c >> 3) & 7
}
#[inline]
fn is_hammer_hit(c: i32) -> bool {
    act_of(c) == ACT_WAIT && ((c >> 6) & HH_BASE) != 0
}

// Math.round: floor(v + 0.5) as the spec has it (the half up, -0 for a value in [-0.5, 0)).
#[inline]
fn js_round(v: f64) -> f64 {
    if !v.is_finite() || v.trunc() == v {
        return v;
    }
    let r = v.floor();
    let out = if v - r >= 0.5 { r + 1.0 } else { r };
    if out == 0.0 && v < 0.0 {
        -0.0
    } else {
        out
    }
}

// The goal (pathfind.ts PathGoal) as goalReached reads it.
#[derive(Default)]
pub struct Goal {
    pub enter: bool,
    pub pass: bool,
    pub stop: bool,
    pub min_speed: Option<(f64, f64, f64)>,
    // x0, y0, x1, y1 per box; tx, ty per spot
    pub zones: Vec<f64>,
    pub spots: Vec<f64>,
    // beyond: tx, ty, radius, width, max, and the cost table
    pub beyond: Option<(f64, f64, f64, f64, f64)>,
    pub beyond_cost: Vec<f64>,
}

// duoExplore.ts EVICT_SAMPLE, duoClimb.ts LAGGARD_WEIGHT.
const EVICT_SAMPLE: usize = 32;
const LAGGARD_WEIGHT: f64 = 0.25;
// The classes (mode of tee 0, mode of tee 1, link): 3 * 3 * 2.
pub const CLASS_COUNT: usize = 18;
// No node, cell or chunk.
const NONE: u32 = u32::MAX;
// The ints a slot takes in a chunk's array: per tee the keys (dir + 1, jump << 2, hook << 3, fire << 4), the aim's x and y.
const TEE_INTS: usize = 3;
const SLOT_LEN: usize = 2 * TEE_INTS;
// The pool's states per segment (the pool grows by segments, as the archive does).
const POOL_SEG: usize = 256;

// A node of the archive (duoExplore.ts Node): `slot` its joint state's place in the pool (-1: none), `parent` and `chunk` the node it was
// explored from and the chunk that made it (its first `slots` slots lead from the parent to it), `cell` and `crit` the cell it is an
// elite of and the criteria it holds there, `refs` the nodes whose parent it is (and 1 while a chunk is explored from it).
struct Node {
    slot: i32,
    flags: i32,
    ticks: f64,
    parent: u32,
    chunk: u32,
    slots: u32,
    met: i32,
    met_at: [f64; 2],
    min_f: [f64; 2],
    zone: [f64; 2],
    score: f64,
    hh: bool,
    fast: f64,
    safe: f64,
    cell: u32,
    crit: u8,
    refs: u32,
}

// A cell of the archive (duoExplore.ts Cell): its key and the three exact fields, its class, its elites (NONE: none yet),
// the times it was chosen, its score and its places in the list of all cells and of its class's. What the test of a state against the
// cell reads comes first and together (a state is tested every slot, and the cells are many): the exact fields, the elites, and the
// elites' own numbers kept here too (the earliest's ticks, the fastest's speed, the safest's freeze ticks and ticks).
#[repr(C)]
struct Cell {
    ka: f64,
    kb: f64,
    kc: f64,
    e_ticks: f64,
    e_fast: f64,
    e_safe: f64,
    e_safe_ticks: f64,
    el: [u32; 3],
    score: f64,
    chosen: f64,
    key: u64,
    cls: usize,
    idx: usize,
    cidx: usize,
}

// The hash of a number that is already one (a cell's 53-bit key) or nearly (an anchor cell's): one multiply, the high half folded down.
#[derive(Default, Clone, Copy)]
pub struct KeyHasher(u64);
impl Hasher for KeyHasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.write_u64(self.0 ^ b as u64);
        }
    }
    #[inline]
    fn write_u64(&mut self, v: u64) {
        let h = (self.0 ^ v).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        self.0 = h ^ (h >> 32);
    }
    #[inline]
    fn write_i64(&mut self, v: i64) {
        self.write_u64(v as u64);
    }
}
type KeyMap<K, V> = HashMap<K, V, BuildHasherDefault<KeyHasher>>;

#[derive(Clone, Copy, Default)]
struct Slot {
    dir: f64,
    jump: f64,
    hook: f64,
    aim: f64,
    fire: f64,
}

// THE CLIMB's play (duoClimb.ts climbJoint's `play`, on this explorer's tables: the field, the goal, the fixed aims): what one tee has
// reached in a play (ClimbTee's numbers a play keeps as it goes), a snapshot of a play as a slot begins (duoClimb.ts Snap), and the
// climb's state: the window's start, the two caches of snapshots (0: the current plan's, 1: a candidate's) with the snapshots each
// holds and the ones the candidate's shares with the current plan's, the plan to play (5 ints a slot a tee: dir, jump, hook, aim, fire;
// slot by slot, tee 0's then tee 1's) and the play's outcome (CL_*).
#[derive(Clone, Copy)]
struct ClTee {
    min_field: f64,
    min_at: f64,
    met_at: f64,
    thaw_at: f64,
    entry_at: f64,
    entry_speed: f64,
}
struct ClSnap {
    st: Vec<f64>,
    flags: i32,
    zone: [f64; 2],
    fired: [f64; 2],
    was_frozen: [bool; 2],
    tees: [ClTee; 2],
}
#[derive(Default)]
pub struct Climb {
    start: Vec<f64>,
    flags: i32,
    snaps: [Vec<ClSnap>; 2],
    valid: [usize; 2],
    base: usize,
    pub plan: Vec<i32>,
    pub out: Vec<f64>,
}
// duoClimb.ts SNAP_EVERY.
const CL_SNAP_EVERY: usize = 8;
// A slot's ints per tee in the plan.
pub const CL_SLOT_INTS: usize = 5;
// The play's outcome (ex_ptr 13), f64 each: the end tick (-1: none), whether a tee died, the play's tick when it stopped, the ticks to
// count (the play's own and the sound-end rolls'), then per tee CL_TEE numbers from CL_TEES: the lowest field and its tick, the tick it
// met the goal, its last thaw and freeze entry before that and the entry's speed, then the tee as the play left it: position, speed,
// whether frozen.
pub const CL_END: usize = 0;
pub const CL_DEAD: usize = 1;
pub const CL_T: usize = 2;
pub const CL_TICKS: usize = 3;
pub const CL_TEES: usize = 4;
pub const CL_TEE: usize = 11;
pub const CL_OUT_LEN: usize = CL_TEES + 2 * CL_TEE;

// The record handed to js_end (ex_ptr 3), f64 each: the state where both tees have met the goal (its ticks, the tick each tee met it,
// its flags and tune zones), the slots of its tapes (in the tape buffer REC_TAPE_PTR points at: SLOT_LEN ints a slot, from the window's
// start), and what JS writes back, the ticks its sound-end roll and its replay played (they are counted). The joint state follows from
// REC_STATE.
pub const REC_T: usize = 0;
pub const REC_MET_AT0: usize = 1;
pub const REC_MET_AT1: usize = 2;
pub const REC_FLAGS: usize = 3;
pub const REC_ZONE0: usize = 4;
pub const REC_ZONE1: usize = 5;
pub const REC_TAPE_SLOTS: usize = 6;
pub const REC_TAPE_PTR: usize = 7;
pub const REC_END_TICKS: usize = 8;
pub const REC_STATE: usize = 16;

// The counters of a run (ex_ptr 11, written by Explorer::fill_stats): duoExplore.ts ExploreCounters' numbers, then the classes' visits.
pub const STAT_SIM_TICKS: usize = 0;
pub const STAT_CHUNKS: usize = 1;
pub const STAT_MACRO_CHUNKS: usize = 2;
pub const STAT_CELLS: usize = 3;
pub const STAT_CREATED: usize = 4;
pub const STAT_REPLACED: usize = 5;
pub const STAT_DROPPED: usize = 6;
pub const STAT_BEST_SCORE: usize = 7;
pub const STAT_MAX_CELLS: usize = 8;
pub const STAT_KEY_CLASH: usize = 9;
pub const STAT_CLASSES: usize = 10;
pub const STAT_MAX_SLOTS: usize = 11;
pub const STAT_DEC_HH: usize = 12;
pub const STAT_DEC_FLY: usize = 13;
pub const STAT_DEC_HOLD: usize = 14;
pub const STAT_DEC_HELD: usize = 15;
pub const STAT_END_HH: usize = 16;
pub const STAT_ANOMALY: usize = 17;
pub const STAT_CLASS_VISITS: usize = 20;
pub const STAT_LEN: usize = STAT_CLASS_VISITS + CLASS_COUNT;

// The options' count (ex_new's cfg, f64 each: Explorer::new reads them; duoExplore.ts wasmExplorerOf writes them).
pub const CFG_LEN: usize = 56;

// What a run ended with (ex_run's return): the counted ticks are spent, the chunks asked for are made (more are left), an end was found.
pub const RUN_BUDGET: i32 = 0;
pub const RUN_MORE: i32 = 1;
pub const RUN_FOUND: i32 = 2;
// What a slot ended with (play_slot): the chunk goes on, it ends (a death, an anomaly), an end was found.
const GO_ON: i32 = 0;
const CHUNK_ENDS: i32 = 1;
const END_FOUND: i32 = 2;

pub struct Explorer {
    pub h: usize,
    // the options (ExploreOpts) and what exploreJoint makes of them
    angles: f64,
    repeat: f64,
    long_share: f64,
    min_slots: f64,
    max_slots: f64,
    long_slots: f64,
    macro_p: f64,
    macro_min: f64,
    macro_max: f64,
    repeat_decision: f64,
    p_special: f64,
    anchors_on: bool,
    anchor_max: usize,
    hammer_hit: bool,
    fly: bool,
    hammer_held: bool,
    long_hold: Vec<i32>,
    carry: bool,
    elites: f64,
    elite_margin: f64,
    prog_mul: f64,
    lag_mul: f64,
    lag_clamp: f64,
    octants: f64,
    bands: [f64; 3],
    key_ground: bool,
    lead_tiles: f64,
    lead_mul: f64,
    sample: usize,
    floor: f64,
    class_select: f64,
    elite_weights: [f64; 3],
    own_score: bool,
    window_ticks: f64,
    max_ticks: f64,
    cap: usize,
    pub field: Vec<f64>,
    pub goal: Goal,
    // per tile of the map, goalReached's answers that depend on the tile alone: bit 0 the tile is in a box of the zone, bit 1 it is in
    // none and the `beyond` test passes (goal_table makes it, once the goal is written)
    goal_tile: Vec<u8>,
    f0: [f64; 2],
    prefer: [f64; 2],
    // the fixed aims of a raw slot (angles of them) and the anchor throws' (64), as JS computes them
    pub slot_aims: Vec<f64>,
    pub throw_aims: Vec<f64>,
    // the slots of the chunk being made (SLOT_LEN ints each), the record and the tapes of an end for js_end, the anchors js_anchors
    // writes, the counters of the run
    chunk: Vec<i32>,
    pub record: Vec<f64>,
    pub tape: Vec<i32>,
    pub anchors: Vec<f64>,
    pub stats: Vec<f64>,
    macro_slots: usize,
    // THE ANCHORS: own_anchors > 0, the module's own PathSearcher.anchorsFrom ("spread" order, at most own_anchors of them, from an empty
    // cache: a caller whose searcher is fresh, the solver's explore batch); 0, JS's (js_anchors). Either way the answers are kept per
    // anchorsFrom's own cache key (its cache never changes an entry once made, so the same key gives the same anchors).
    own_anchors: usize,
    pub ang: Vec<f64>,
    anchor_cache: KeyMap<i64, Vec<i32>>,
    anchor_out: Vec<i32>,
    // THE ARCHIVE: the nodes and the cells (slabs with their free places), the cells by key, as a list (a random draw is an index) and by
    // class, the pool of the nodes' joint states (segments of POOL_SEG states, a state at its slot) with its free slots, and the chunks'
    // slots (each kept while a node made in it is)
    nodes: Vec<Node>,
    node_free: Vec<u32>,
    cells: Vec<Cell>,
    cell_free: Vec<u32>,
    cell_of: KeyMap<u64, u32>,
    // a cell's weight (weight_of) once computed, NaN where it is to be computed again (its score or count changed, or the best score)
    wcache: Vec<f64>,
    list: Vec<u32>,
    class_list: [Vec<u32>; CLASS_COUNT],
    class_best: [f64; CLASS_COUNT],
    class_visits: [f64; CLASS_COUNT],
    pool: Vec<Box<[f64]>>,
    free: Vec<u32>,
    fresh: u32,
    slots_used: usize,
    best_score: f64,
    root: u32,
    root_cell: u32,
    chunk_data: Vec<Box<[i32]>>,
    chunk_refs: Vec<u32>,
    chunk_free: Vec<u32>,
    // the selection's scratch
    picks: Vec<u32>,
    weights: Vec<f64>,
    // the chunk being made: the node it is explored from, its id once a node is made in it, the most slots a node made in it owns
    from: u32,
    cur_chunk: u32,
    made_slots: usize,
    rng: u32,
    t: f64,
    met: i32,
    met_at: [f64; 2],
    min_f: [f64; 2],
    own_f: [f64; 2],
    fired: [f64; 2],
    run_hh: bool,
    cur: [Slot; 2],
    inp: [Input; 2],
    m_fast: f64,
    m_safe: f64,
    key: f64,
    ka: f64,
    kb: f64,
    kc: f64,
    cls: f64,
    // the joint decisions
    dec_c0: i32,
    dec_c1: i32,
    dec_ticks: i32,
    dec_special: bool,
    have_dec: bool,
    l0: Vec<i32>,
    l1: Vec<i32>,
    sp: [Vec<i32>; 3],
    acts: Vec<i32>,
    // the counters (ExploreCounters)
    sim_ticks: f64,
    c_chunks: f64,
    c_macro: f64,
    c_created: f64,
    c_replaced: f64,
    c_dropped: f64,
    c_max_cells: usize,
    c_max_slots: usize,
    c_hh: f64,
    c_fly: f64,
    c_hold: f64,
    c_held: f64,
    c_clash: f64,
    c_anomaly: f64,
    // the end found: whether its chain holds a hammerhit step, and its score
    end_found: bool,
    end_hh: bool,
    end_score: f64,
    // THE CLIMB's play (climb_init, climb_play)
    pub climb: Climb,
}

impl Explorer {
    // `c`: the options (CFG_LEN numbers, duoExplore.ts wasmExplorerOf); `stride`: the numbers of a tee's flat state on this map.
    pub fn new(h: usize, c: &[f64], long_hold: &[f64], map: &Map, stride: usize) -> Explorer {
        // c[30]: the macro chunk's slots (duoExplore.ts macroScratch: max(1, macroMax) x decisionSlots), c[29]: the most slots of a raw one
        let macro_slots = c[30] as usize;
        let macro_max = c[8];
        let chunk_slots = macro_slots.max(c[29] as usize) + 2;
        Explorer {
            h,
            angles: c[0],
            repeat: c[1],
            long_share: c[2],
            min_slots: c[3],
            max_slots: c[4],
            long_slots: c[5],
            macro_p: c[6],
            macro_min: c[7],
            macro_max,
            repeat_decision: c[10],
            p_special: c[11],
            anchors_on: c[12] != 0.0,
            anchor_max: c[36] as usize,
            hammer_hit: c[13] != 0.0,
            fly: c[14] != 0.0,
            hammer_held: c[15] != 0.0,
            long_hold: long_hold.iter().map(|&v| v as i32).collect(),
            carry: c[16] != 0.0,
            elites: c[17],
            elite_margin: c[18],
            prog_mul: c[19],
            lag_mul: c[20],
            lag_clamp: c[21],
            octants: c[22],
            bands: [c[23], c[24], c[25]],
            key_ground: c[26] != 0.0,
            lead_tiles: c[27],
            lead_mul: c[28],
            sample: c[37] as usize,
            floor: c[38],
            class_select: c[39],
            elite_weights: [c[40], c[41], c[42]],
            own_score: c[43] != 0.0,
            window_ticks: c[44],
            max_ticks: c[45],
            cap: c[46] as usize,
            field: vec![f64::INFINITY; map.n],
            goal: Goal::default(),
            goal_tile: Vec::new(),
            f0: [c[31], c[32]],
            prefer: [c[33], c[34]],
            slot_aims: vec![0.0; 2 * (c[0] as usize)],
            throw_aims: vec![0.0; 128],
            chunk: vec![0; chunk_slots * SLOT_LEN],
            record: vec![0.0; REC_STATE + 2 * stride],
            tape: Vec::new(),
            anchors: vec![0.0; 64],
            stats: vec![0.0; STAT_LEN],
            macro_slots,
            own_anchors: c[35] as usize,
            ang: vec![0.0; 128],
            anchor_cache: KeyMap::default(),
            anchor_out: Vec::with_capacity(64),
            nodes: Vec::new(),
            node_free: Vec::new(),
            cells: Vec::new(),
            cell_free: Vec::new(),
            cell_of: KeyMap::default(),
            wcache: Vec::new(),
            list: Vec::new(),
            class_list: Default::default(),
            class_best: [0.0; CLASS_COUNT],
            class_visits: [0.0; CLASS_COUNT],
            pool: Vec::new(),
            free: Vec::new(),
            fresh: 0,
            slots_used: 0,
            best_score: 0.0,
            root: NONE,
            root_cell: NONE,
            chunk_data: Vec::new(),
            chunk_refs: Vec::new(),
            chunk_free: Vec::new(),
            picks: Vec::new(),
            weights: Vec::new(),
            from: NONE,
            cur_chunk: NONE,
            made_slots: 0,
            rng: 0,
            t: 0.0,
            met: 0,
            met_at: [-1.0, -1.0],
            min_f: [0.0, 0.0],
            own_f: [c[31], c[32]],
            fired: [0.0, 0.0],
            run_hh: false,
            cur: [Slot::default(); 2],
            inp: [Input::empty(), Input::empty()],
            m_fast: 0.0,
            m_safe: 0.0,
            key: 0.0,
            ka: 0.0,
            kb: 0.0,
            kc: 0.0,
            cls: 0.0,
            dec_c0: 0,
            dec_c1: 0,
            dec_ticks: 4,
            dec_special: false,
            have_dec: false,
            l0: Vec::with_capacity(512),
            l1: Vec::with_capacity(512),
            sp: [Vec::with_capacity(64), Vec::with_capacity(64), Vec::with_capacity(512)],
            acts: Vec::with_capacity(8),
            sim_ticks: 0.0,
            c_chunks: 0.0,
            c_macro: 0.0,
            c_created: 0.0,
            c_replaced: 0.0,
            c_dropped: 0.0,
            c_max_cells: 0,
            c_max_slots: 0,
            c_hh: 0.0,
            c_fly: 0.0,
            c_hold: 0.0,
            c_held: 0.0,
            c_clash: 0.0,
            c_anomaly: 0.0,
            end_found: false,
            end_hh: false,
            end_score: 0.0,
            climb: Climb::default(),
        }
    }

    // ---- the random draws (duoClimb.ts Rng) -----------------------------------------------------------------------------

    #[inline]
    fn next(&mut self) -> f64 {
        self.rng = self.rng.wrapping_mul(1664525).wrapping_add(1013904223);
        self.rng as f64 / 4294967296.0
    }
    #[inline]
    fn int(&mut self, n: f64) -> f64 {
        (self.next() * n).floor()
    }

    // ---- the world as the explorer reads it -------------------------------------------------------------------------------

    // PathSearcher.fieldAt, by the per-tile table.
    #[inline]
    fn field_at(&self, map: &Map, x: f64, y: f64) -> f64 {
        let tx = (x / TILE).floor();
        let ty = (y / TILE).floor();
        if tx < 0.0 || ty < 0.0 || tx >= map.w as f64 || ty >= map.h as f64 || tx.is_nan() || ty.is_nan() {
            return f64::INFINITY;
        }
        self.field[(ty * map.w as f64 + tx) as usize]
    }

    // goalReached's part that depends on the tile alone, for tile (tx, ty) as it computes it (any numbers: off the map too): bit 0 the
    // tile is in a box of the zone, bit 1 it is in none and the `beyond` test passes.
    fn goal_bits(&self, tx: f64, ty: f64) -> u8 {
        let g = &self.goal;
        let mut in_zone = false;
        for b in g.zones.chunks_exact(4) {
            if tx >= b[0] && tx <= b[2] && ty >= b[1] && ty <= b[3] {
                in_zone = true;
            }
        }
        if in_zone {
            return 1;
        }
        let (btx, bty, radius, width, max) = match g.beyond {
            Some(b) => b,
            None => return 0,
        };
        if (tx - btx).abs() > radius || (ty - bty).abs() > radius || tx < 0.0 || ty < 0.0 || tx >= width {
            return 0;
        }
        let i = ty * width + tx;
        match index_of(i, g.beyond_cost.len()) {
            Some(i) if g.beyond_cost[i] <= max => 2,
            _ => 0,
        }
    }

    // goal_bits of every tile of the map, once the goal is written (Explorer::root).
    fn goal_table(&mut self, map: &Map) {
        let (w, h) = (map.w as usize, map.h as usize);
        let mut t = vec![0u8; w * h];
        for ty in 0..h {
            for tx in 0..w {
                t[ty * w + tx] = self.goal_bits(tx as f64, ty as f64);
            }
        }
        self.goal_tile = t;
    }

    // pathfind.ts goalReached (the tile's part by the table on the map, by goal_bits off it: the same test).
    fn goal_reached(&self, map: &Map, x: f64, y: f64, vx: f64, frozen: bool, vy: f64) -> bool {
        let g = &self.goal;
        if frozen && !g.enter {
            return false;
        }
        if let Some((dx, dy, v)) = g.min_speed {
            let along = vx * dx + (if vy > 0.0 && dy > 0.0 { 0.0 } else { vy * dy });
            if along < v {
                return false;
            }
        }
        let tx = (x / TILE).trunc();
        let ty = (y / TILE).trunc();
        // (a tile of the map: -0 is tile 0 in every comparison and as an index)
        let bits = if tx >= 0.0 && ty >= 0.0 && tx < map.w as f64 && ty < map.h as f64 { self.goal_tile[ty as usize * map.w as usize + tx as usize] } else { self.goal_bits(tx, ty) };
        if bits & 1 == 0 {
            return bits & 2 != 0;
        }
        if g.enter || g.pass {
            return true;
        }
        let mut near = false;
        for sp in g.spots.chunks_exact(2) {
            if js_max((x / TILE - (sp[0] + 0.5)).abs(), (y / TILE - (sp[1] + 0.5)).abs()) <= 1.0 {
                near = true;
            }
        }
        if !near {
            return false;
        }
        if g.stop && (!(map.is_solid(x + 14.0, y + 14.0 + 5.0) || map.is_solid(x - 14.0, y + 14.0 + 5.0)) || vx.abs() > 3.0) {
            return false;
        }
        true
    }

    // duoSearch.ts goalMet.
    fn goal_met(&self, map: &Map, w: &World, i: usize) -> bool {
        let c = &w.tees[i];
        let frozen = c.freeze_ticks_left > 0.0;
        if self.goal_reached(map, c.pos_x, c.pos_y, c.vel_x, frozen, c.vel_y) {
            return true;
        }
        if !self.carry || !frozen || !self.goal_reached(map, c.pos_x, c.pos_y, c.vel_x, false, c.vel_y) {
            return false;
        }
        let p = &w.tees[1 - i];
        if !p.alive || p.freeze_ticks_left > 0.0 {
            return false;
        }
        hypot(p.pos_x - c.pos_x, p.pos_y - c.pos_y) <= ROPE_REACH_PX
    }

    // duoExplore.ts's grounded (5 px under the box's corners) and canJump.
    #[inline]
    fn grounded(map: &Map, w: &World, i: usize) -> f64 {
        let c = &w.tees[i];
        if map.is_solid(c.pos_x + 14.0, c.pos_y + 19.0) || map.is_solid(c.pos_x - 14.0, c.pos_y + 19.0) {
            1.0
        } else {
            0.0
        }
    }
    #[inline]
    fn can_jump(map: &Map, w: &World, i: usize) -> bool {
        let c = &w.tees[i];
        let h = 14.0;
        let ground = map.is_solid(c.pos_x + h, c.pos_y + h + 5.0) || map.is_solid(c.pos_x - h, c.pos_y + h + 5.0);
        ground || (to_int32(c.jumped) & 2) == 0
    }

    // ---- the cell key (v3) and the elite metrics --------------------------------------------------------------------------

    fn cell_key(&mut self, map: &Map, w: &World, met: i32) {
        let c0 = &w.tees[0];
        let c1 = &w.tees[1];
        let v0 = hypot(c0.vel_x, c0.vel_y);
        let v1 = hypot(c1.vel_x, c1.vel_y);
        let fast = if v0 > v1 { v0 } else { v1 };
        let speed = if fast < SPEED_SLOW {
            0.0
        } else if fast < SPEED_MID {
            1.0
        } else {
            2.0
        };
        let mode_of = |c: &Tee| -> f64 {
            if c.freeze_ticks_left <= 0.0 {
                0.0
            } else if map.is_any_freeze(c.pos_x, c.pos_y) {
                2.0
            } else {
                1.0
            }
        };
        let m0 = mode_of(c0);
        let m1 = mode_of(c1);
        let dx = c1.pos_x - c0.pos_x;
        let dy = c1.pos_y - c0.pos_y;
        let link = if (c0.hook_state == HOOK_GRABBED && c0.hooked_player == 1.0) || (c1.hook_state == HOOK_GRABBED && c1.hooked_player == 0.0) { 1.0 } else { 0.0 };
        let cls = m0 + 3.0 * m1 + 9.0 * link;
        let prog = js_max(0.0, js_min(65535.0, (js_min(self.own_f[0], self.own_f[1]) * self.prog_mul).floor()));
        let lag = js_max(-self.lag_clamp, js_min(self.lag_clamp, ((self.own_f[1] - self.own_f[0]) * self.lag_mul).floor()));
        let ka = (to_int32(prog) | (to_int32(lag + self.lag_clamp) << 16)) as f64;
        let octant = js_min(self.octants - 1.0, ((atan2(dy, dx) + std::f64::consts::PI) * (self.octants / (2.0 * std::f64::consts::PI))).floor());
        let d = hypot(dx, dy);
        let band = if d < self.bands[0] {
            0.0
        } else if d < self.bands[1] {
            1.0
        } else if d < self.bands[2] {
            2.0
        } else {
            3.0
        };
        let kb = cls + CLASSES * speed + CLASSES * 3.0 * met as f64 + CLASSES * 12.0 * octant + CLASSES * 12.0 * self.octants * band;
        let mut kc = if self.key_ground { Self::grounded(map, w, 0) + 2.0 * Self::grounded(map, w, 1) } else { 0.0 };
        if self.lead_tiles > 0.0 {
            let lc = &w.tees[if self.own_f[0] <= self.own_f[1] { 0 } else { 1 }];
            let bucket = |v: f64| -> f64 {
                if v < -16384.0 {
                    0.0
                } else if v > 16383.0 {
                    32767.0
                } else {
                    v + 16384.0
                }
            };
            kc = (to_int32(kc) | (to_int32(bucket((lc.pos_x * self.lead_mul).floor())) << 2) | (to_int32(bucket((lc.pos_y * self.lead_mul).floor())) << 17)) as f64;
        }
        let a = to_int32(ka);
        let b = to_int32(kb);
        let cc = to_int32(kc);
        let imul = |x: i32, y: u32| -> i32 { x.wrapping_mul(y as i32) };
        let mut h = imul(a, 0x9e3779b1) ^ (0x85ebca6bu32 as i32);
        h ^= ((h as u32) >> 15) as i32;
        h = imul(h ^ b, 0xc2b2ae35);
        h ^= ((h as u32) >> 13) as i32;
        h = imul(h ^ cc, 0x27d4eb2f);
        h ^= ((h as u32) >> 16) as i32;
        let mut g = imul(b, 0x165667b1) ^ (0x27d4eb2fu32 as i32);
        g ^= ((g as u32) >> 15) as i32;
        g = imul(g ^ cc, 0x9e3779b1);
        g ^= ((g as u32) >> 13) as i32;
        g = imul(g ^ a, 0x85ebca6b);
        g ^= ((g as u32) >> 16) as i32;
        self.key = (h as u32) as f64 * 2097152.0 + ((g as u32) >> 11) as f64;
        self.ka = ka;
        self.kb = kb;
        self.kc = kc;
        self.cls = cls;
    }

    fn elite_metrics(&mut self, map: &Map, w: &World) {
        let lead = if self.own_f[0] <= self.own_f[1] { 0 } else { 1 };
        let c = &w.tees[lead];
        let gx = self.field_at(map, c.pos_x + 16.0, c.pos_y) - self.field_at(map, c.pos_x - 16.0, c.pos_y);
        let gy = self.field_at(map, c.pos_x, c.pos_y + 16.0) - self.field_at(map, c.pos_x, c.pos_y - 16.0);
        let g = hypot(gx, gy);
        // (the plain speed where the gradient is not defined: Math.hypot asked only there)
        self.m_fast = if g.is_finite() && g > 1e-9 { -(c.vel_x * gx + c.vel_y * gy) / g } else { hypot(c.vel_x, c.vel_y) };
        self.m_safe = w.tees[0].freeze_ticks_left + w.tees[1].freeze_ticks_left;
    }

    // duoExplore.ts eliteWins of the state the world is in (its ticks `t`, its metrics in m_fast, m_safe) against cell `cell` (NONE: a
    // new cell, every criterion in use).
    #[inline]
    fn wins_of(&self, cell: u32, t: f64) -> u8 {
        let e = js_max(1.0, js_min(3.0, self.elites));
        if cell == NONE {
            return ((1 << (e as i32)) - 1) as u8;
        }
        let c = &self.cells[cell as usize];
        let mut wins = 0u8;
        if c.el[CRIT_EARLIEST] == NONE || t < c.e_ticks {
            wins |= 1 << CRIT_EARLIEST;
        }
        if e > 1.0 && (c.el[CRIT_FAST] == NONE || self.m_fast > c.e_fast + self.elite_margin) {
            wins |= 1 << CRIT_FAST;
        }
        if e > 2.0 && (c.el[CRIT_SAFE] == NONE || self.m_safe < c.e_safe || (self.m_safe == c.e_safe && t < c.e_safe_ticks)) {
            wins |= 1 << CRIT_SAFE;
        }
        wins
    }

    // ---- the archive (duoExplore.ts: weightOf, pickCell, select, release, unlist, makeRoom, store) -------------------------------------

    #[inline]
    fn score_of(&self, m0: f64, m1: f64) -> f64 {
        let p0 = self.f0[0] - m0;
        let p1 = self.f0[1] - m1;
        if p0 >= p1 {
            p0 + LAGGARD_WEIGHT * p1
        } else {
            p1 + LAGGARD_WEIGHT * p0
        }
    }

    // The weight of a cell for the selection, and the worth of keeping it (kept in wcache until what it is made of changes: the cell's
    // score or count, the best score it is read against).
    #[inline]
    fn weight_of(&mut self, cell: u32) -> f64 {
        let kept = self.wcache[cell as usize];
        if !kept.is_nan() {
            return kept;
        }
        let n = &self.cells[cell as usize];
        let best = if self.class_select > 0.0 { self.class_best[n.cls] } else { self.best_score };
        let rel = if best > 0.0 && n.score > 0.0 { n.score / best } else { 0.0 };
        let wt = (self.floor + rel * rel * rel) / (1.0 + n.chosen).sqrt();
        self.wcache[cell as usize] = wt;
        wt
    }

    // One cell of the list of all cells (class usize::MAX) or of a class's: `sample` draws, one picked by weight. (The draws first, then
    // the cells they index, then the weights: the reads of one pass do not wait for one another, and the archive is far larger than
    // the processor's near caches.)
    fn pick_cell(&mut self, class: usize) -> u32 {
        let n = self.sample;
        let len = if class == usize::MAX { self.list.len() } else { self.class_list[class].len() } as f64;
        self.picks.clear();
        self.weights.clear();
        for _ in 0..n {
            let j = self.int(len) as u32;
            self.picks.push(j);
        }
        {
            let from: &[u32] = if class == usize::MAX { &self.list } else { &self.class_list[class] };
            for p in self.picks.iter_mut() {
                *p = from[*p as usize];
            }
        }
        for j in 0..n {
            self.weights.push(self.wcache[self.picks[j] as usize]);
        }
        let mut total = 0.0;
        for j in 0..n {
            if self.weights[j].is_nan() {
                self.weights[j] = self.weight_of(self.picks[j]);
            }
            total += self.weights[j];
        }
        let mut r = self.next() * total;
        for j in 0..n {
            r -= self.weights[j];
            if r <= 0.0 {
                return self.picks[j];
            }
        }
        self.picks[n - 1]
    }

    // The selection: a cell (of a class drawn first with the class selection), then one of its elites by the criteria's weights.
    fn select(&mut self) -> u32 {
        let cell = if self.class_select > 0.0 {
            let two = self.class_select == 2.0;
            let wt = |v: f64| if two { 1.0 / (1.0 + v).sqrt() } else { 1.0 };
            let mut total = 0.0;
            let mut last = 0;
            for c in 0..CLASS_COUNT {
                if self.class_list[c].is_empty() {
                    continue;
                }
                last = c;
                total += wt(self.class_visits[c]);
            }
            let mut r = self.next() * total;
            let mut pick = last;
            for c in 0..CLASS_COUNT {
                if self.class_list[c].is_empty() {
                    continue;
                }
                r -= wt(self.class_visits[c]);
                if r <= 0.0 {
                    pick = c;
                    break;
                }
            }
            self.class_visits[pick] += 1.0;
            self.pick_cell(pick)
        } else {
            self.pick_cell(usize::MAX)
        };
        self.cells[cell as usize].chosen += 1.0;
        self.wcache[cell as usize] = f64::NAN;
        let e = js_max(1.0, js_min(3.0, self.elites)) as usize;
        let el = self.cells[cell as usize].el;
        if e == 1 {
            return el[CRIT_EARLIEST];
        }
        let mut total = 0.0;
        for c in 0..e {
            if el[c] != NONE {
                total += self.elite_weights[c];
            }
        }
        let mut r = self.next() * total;
        let mut last = el[CRIT_EARLIEST];
        for c in 0..e {
            if el[c] == NONE {
                continue;
            }
            last = el[c];
            r -= self.elite_weights[c];
            if r <= 0.0 {
                break;
            }
        }
        last
    }

    // The pool's place of state slot `slot` (2 x stride numbers).
    #[inline]
    fn pool_at(&self, slot: usize, s2: usize) -> &[f64] {
        let o = (slot % POOL_SEG) * s2;
        &self.pool[slot / POOL_SEG][o..o + s2]
    }

    // A node no cell and no node points at any more is given back, and its parent then, up the chain (the TS's garbage collector).
    fn drop_unused(&mut self, mut n: u32) {
        loop {
            let nd = &self.nodes[n as usize];
            if nd.crit != 0 || nd.refs != 0 {
                return;
            }
            let (parent, chunk) = (nd.parent, nd.chunk);
            self.node_free.push(n);
            if chunk != NONE {
                self.chunk_unref(chunk);
            }
            if parent == NONE {
                return;
            }
            self.nodes[parent as usize].refs -= 1;
            n = parent;
        }
    }

    fn chunk_unref(&mut self, c: u32) {
        let r = &mut self.chunk_refs[c as usize];
        *r -= 1;
        if *r == 0 {
            self.chunk_data[c as usize] = Box::default();
            self.chunk_free.push(c);
        }
    }

    // A node leaves the archive: its slot is free (a node that is only a parent keeps its chunk and its parent).
    fn release(&mut self, n: u32) {
        let nd = &mut self.nodes[n as usize];
        if nd.slot >= 0 {
            self.free.push(nd.slot as u32);
            self.slots_used -= 1;
        }
        nd.slot = -1;
        nd.cell = NONE;
        nd.crit = 0;
        self.drop_unused(n);
    }

    // A new state past the cap drops the least promising (the lowest weight) cell of a random sample (never the root's, never `keep`);
    // false when there is no cell to drop.
    fn make_room(&mut self, keep: u32) -> bool {
        // (the draws, then the cells, then the weights, as pick_cell)
        let len = self.list.len() as f64;
        let mut at = [0usize; EVICT_SAMPLE];
        let mut cs = [0u32; EVICT_SAMPLE];
        let mut ws = [0f64; EVICT_SAMPLE];
        for a in at.iter_mut() {
            *a = self.int(len) as usize;
        }
        for j in 0..EVICT_SAMPLE {
            cs[j] = self.list[at[j]];
        }
        for j in 0..EVICT_SAMPLE {
            ws[j] = self.wcache[cs[j] as usize];
        }
        let mut worst = usize::MAX;
        let mut ww = f64::INFINITY;
        for j in 0..EVICT_SAMPLE {
            let c = cs[j];
            if c == self.root_cell || c == keep {
                continue;
            }
            let wt = if ws[j].is_nan() { self.weight_of(c) } else { ws[j] };
            if wt < ww {
                ww = wt;
                worst = at[j];
            }
        }
        // (every draw on the root: take the first other cell, so the archive never grows past the cap)
        if worst == usize::MAX {
            match self.list.iter().position(|&c| c != self.root_cell && c != keep) {
                Some(i) => worst = i,
                None => return false,
            }
        }
        let n = self.list[worst];
        let (key, cls, cidx, el) = {
            let c = &self.cells[n as usize];
            (c.key, c.cls, c.cidx, c.el)
        };
        self.cell_of.remove(&key);
        // (unlist: the last cell takes the place)
        let last = self.list.pop().unwrap();
        if worst < self.list.len() {
            self.list[worst] = last;
            self.cells[last as usize].idx = worst;
        }
        let last = self.class_list[cls].pop().unwrap();
        if cidx < self.class_list[cls].len() {
            self.class_list[cls][cidx] = last;
            self.cells[last as usize].cidx = cidx;
        }
        for c in 0..3 {
            // (a node holding several criteria is released once)
            if el[c] != NONE && !el[..c].contains(&el[c]) {
                self.release(el[c]);
            }
        }
        self.cell_free.push(n);
        self.c_dropped += 1.0;
        true
    }

    // Stores the state the world is in (saved in the record's state) as a node of `old` (NONE: of a new cell with the key in key, ka, kb,
    // kc, cls), `slots` slots of the chunk being made from its parent `from`: it takes each criterion of `wins` from the elite that held
    // it, and a slot of the pool. false: no room could be made, nothing is stored.
    fn store(&mut self, w: &World, wins: u8, old: u32, slots: usize, s2: usize) -> bool {
        let cell;
        if old == NONE {
            if self.slots_used >= self.cap && !self.make_room(NONE) {
                return false;
            }
            let cls = self.cls as usize;
            let c = Cell { ka: self.ka, kb: self.kb, kc: self.kc, e_ticks: 0.0, e_fast: 0.0, e_safe: 0.0, e_safe_ticks: 0.0, el: [NONE; 3], score: 0.0, chosen: 0.0, key: self.key as u64, cls, idx: self.list.len(), cidx: self.class_list[cls].len() };
            cell = match self.cell_free.pop() {
                Some(i) => {
                    self.cells[i as usize] = c;
                    self.wcache[i as usize] = f64::NAN;
                    i
                }
                None => {
                    self.cells.push(c);
                    self.wcache.push(f64::NAN);
                    (self.cells.len() - 1) as u32
                }
            };
            self.list.push(cell);
            self.class_list[cls].push(cell);
            self.cell_of.insert(self.key as u64, cell);
            self.c_created += 1.0;
        } else {
            cell = old;
            // (the elites that would hold nothing: their slots are the room)
            let el = self.cells[cell as usize].el;
            let mut freed = 0;
            for c in 0..3 {
                let e = el[c];
                if e != NONE && (wins >> c) & 1 == 1 && (self.nodes[e as usize].crit & !wins) == 0 && !el[..c].contains(&e) {
                    freed += 1;
                }
            }
            while self.slots_used - freed + 1 > self.cap {
                if !self.make_room(cell) {
                    return false;
                }
            }
            self.c_replaced += 1.0;
        }
        // (the node: mkNode)
        let score = if self.own_score { self.score_of(self.own_f[0], self.own_f[1]) } else { self.score_of(self.min_f[0], self.min_f[1]) };
        let many = self.elites > 1.0;
        let parent = self.from;
        let mut chunk = NONE;
        if parent != NONE {
            self.nodes[parent as usize].refs += 1;
            if self.cur_chunk == NONE {
                // (the chunk's id, held by the chunk itself until it ends: Explorer::run)
                self.cur_chunk = match self.chunk_free.pop() {
                    Some(i) => i,
                    None => {
                        self.chunk_data.push(Box::default());
                        self.chunk_refs.push(0);
                        (self.chunk_data.len() - 1) as u32
                    }
                };
                self.chunk_refs[self.cur_chunk as usize] = 1;
            }
            chunk = self.cur_chunk;
            self.chunk_refs[chunk as usize] += 1;
            if slots > self.made_slots {
                self.made_slots = slots;
            }
        }
        let node = Node {
            slot: -1,
            flags: w.hidden_flags_of(0) | (w.hidden_flags_of(1) << 3),
            ticks: self.t,
            parent,
            chunk,
            slots: slots as u32,
            met: self.met,
            met_at: self.met_at,
            min_f: self.min_f,
            zone: [w.tees[0].tune_zone, w.tees[1].tune_zone],
            score,
            hh: self.run_hh,
            fast: if many { self.m_fast } else { 0.0 },
            safe: if many { self.m_safe } else { 0.0 },
            cell,
            crit: 0,
            refs: 0,
        };
        let n = match self.node_free.pop() {
            Some(i) => {
                self.nodes[i as usize] = node;
                i
            }
            None => {
                self.nodes.push(node);
                (self.nodes.len() - 1) as u32
            }
        };
        for c in 0..3 {
            if (wins >> c) & 1 == 0 {
                continue;
            }
            let e = self.cells[cell as usize].el[c];
            {
                let (cl, nd) = (&mut self.cells[cell as usize], &mut self.nodes[n as usize]);
                cl.el[c] = n;
                nd.crit |= 1 << c;
                match c {
                    CRIT_EARLIEST => cl.e_ticks = nd.ticks,
                    CRIT_FAST => cl.e_fast = nd.fast,
                    _ => {
                        cl.e_safe = nd.safe;
                        cl.e_safe_ticks = nd.ticks;
                    }
                }
            }
            if e != NONE {
                let ec = &mut self.nodes[e as usize].crit;
                *ec &= !(1 << c);
                if *ec == 0 {
                    self.release(e);
                }
            }
        }
        let slot = match self.free.pop() {
            Some(i) => i,
            None => {
                self.fresh += 1;
                self.fresh - 1
            }
        } as usize;
        self.nodes[n as usize].slot = slot as i32;
        self.slots_used += 1;
        if slot / POOL_SEG >= self.pool.len() {
            self.pool.push(vec![0.0; POOL_SEG * s2].into_boxed_slice());
        }
        let o = (slot % POOL_SEG) * s2;
        self.pool[slot / POOL_SEG][o..o + s2].copy_from_slice(&self.record[REC_STATE..REC_STATE + s2]);
        let mut top = 0.0;
        for c in 0..3 {
            let e = self.cells[cell as usize].el[c];
            if e != NONE && self.nodes[e as usize].score > top {
                top = self.nodes[e as usize].score;
            }
        }
        let c = &mut self.cells[cell as usize];
        if c.score != top {
            c.score = top;
            self.wcache[cell as usize] = f64::NAN;
        }
        // (a new best score: every weight read against it is to be computed again)
        let mut again = false;
        if top > self.best_score {
            self.best_score = top;
            again = self.class_select <= 0.0;
        }
        if top > self.class_best[c.cls] {
            self.class_best[c.cls] = top;
            again = again || self.class_select > 0.0;
        }
        if again {
            self.wcache.fill(f64::NAN);
        }
        if self.list.len() > self.c_max_cells {
            self.c_max_cells = self.list.len();
        }
        if self.slots_used > self.c_max_slots {
            self.c_max_slots = self.slots_used;
        }
        true
    }

    // ---- the slots and the decisions ---------------------------------------------------------------------------------------

    // fillSlot: a raw slot of tee i (the draws in the TS's order).
    fn fill_slot(&mut self, i: usize) {
        let dir = if self.next() < 0.5 { self.prefer[i] } else { self.int(3.0) - 1.0 };
        let jump = if self.next() < 0.15 { 1.0 } else { 0.0 };
        let hook = if self.next() < 0.5 { 1.0 } else { 0.0 };
        let aim = self.int(self.angles + 1.0);
        let fire = if self.next() < 0.05 { 1.0 } else { 0.0 };
        self.cur[i] = Slot { dir, jump, hook, aim, fire };
    }

    // slotInput: the input of tee i for its slot, and the fire rule.
    fn slot_input(&mut self, w: &World, i: usize) {
        let s = self.cur[i];
        let x = &mut self.inp[i];
        x.direction = s.dir;
        x.jump = s.jump;
        x.hook = s.hook;
        x.wanted_weapon = 1.0;
        if s.aim >= self.angles {
            let c = &w.tees[i];
            let p = &w.tees[1 - i];
            x.target_x = js_round(p.pos_x - c.pos_x) + 0.0;
            x.target_y = js_round(p.pos_y - c.pos_y) + 0.0;
        } else {
            let a = s.aim as usize;
            x.target_x = self.slot_aims[2 * a];
            x.target_y = self.slot_aims[2 * a + 1];
        }
        if x.target_x == 0.0 && x.target_y == 0.0 {
            x.target_y = -1.0;
        }
        let r = &w.tees[i];
        let fire = if s.fire == 1.0 && self.fired[i] == 0.0 && r.reload_timer == 0.0 && r.freeze_ticks_left == 0.0 { 1.0 } else { 0.0 };
        self.inp[i].fire = fire;
        self.fired[i] = fire;
    }

    // writeSlot: slot s of the chunk from the inputs.
    fn write_slot(&mut self, s: usize) {
        for i in 0..2 {
            let x = &self.inp[i];
            let b = s * SLOT_LEN + i * TEE_INTS;
            self.chunk[b] = (x.direction + 1.0 + (to_int32(x.jump) << 2) as f64 + (to_int32(x.hook) << 3) as f64 + (to_int32(x.fire) << 4) as f64) as i32;
            self.chunk[b + 1] = to_int32(x.target_x);
            self.chunk[b + 2] = to_int32(x.target_y);
        }
    }

    // macrosOf: the joint search's macros of tee i.
    fn macros_of(&mut self, map: &Map, w: &World, i: usize, out_is_l0: bool) {
        let mut out = std::mem::take(if out_is_l0 { &mut self.l0 } else { &mut self.l1 });
        out.clear();
        let c = &w.tees[i];
        if c.freeze_ticks_left > 0.0 || !c.alive {
            out.push(DUO_WAIT);
            if out_is_l0 {
                self.l0 = out;
            } else {
                self.l1 = out;
            }
            return;
        }
        let p = &w.tees[1 - i];
        let d = hypot(p.pos_x - c.pos_x, p.pos_y - c.pos_y);
        let attached = c.hook_state == HOOK_GRABBED || c.hook_state == HOOK_FLYING;
        self.acts.clear();
        self.acts.push(ACT_NONE);
        if attached {
            self.acts.push(ACT_HOLD);
        }
        if p.alive && d < ROPE_REACH_PX && d > 42.0 {
            self.acts.push(ACT_THROW_PARTNER);
        }
        if p.alive && d < HAMMER_REACH_PX && c.reload_timer == 0.0 && self.fired[i] == 0.0 {
            self.acts.push(ACT_HAMMER_PARTNER);
            if self.hammer_held && c.hook_state == HOOK_GRABBED && c.hooked_player == (1 - i) as f64 {
                self.acts.push(ACT_HAMMER_HELD);
            }
        }
        let na = if self.anchors_on { self.anchors_at(map, c.pos_x, c.pos_y) } else { 0 };
        let jumps = if Self::can_jump(map, w, i) { 1 } else { 0 };
        for dir in -1..=1 {
            for jump in 0..=jumps {
                for &a in self.acts.iter() {
                    out.push(encode_duo(dir, jump, a, 0));
                }
                for k in 0..na {
                    out.push(encode_duo(dir, jump, ACT_THROW_ANCHOR, self.anchor_out[k]));
                }
            }
        }
        if out_is_l0 {
            self.l0 = out;
        } else {
            self.l1 = out;
        }
    }

    // The anchors of a tee at (x, y) into anchor_out (`anchorsFrom(x, y).slice(0, anchors)`: JS slices to anchorMax), their count.
    fn anchors_at(&mut self, map: &Map, x: f64, y: f64) -> usize {
        // anchorsFrom's cache key: `(x >> 3) * 8192 + (y >> 3)`
        let key = ((to_int32(x) >> 3) as i64) * 8192 + ((to_int32(y) >> 3) as i64);
        if let Some(v) = self.anchor_cache.get(&key) {
            self.anchor_out.clear();
            self.anchor_out.extend_from_slice(v);
            return self.anchor_out.len();
        }
        let mut v: Vec<i32> = Vec::new();
        if self.own_anchors > 0 {
            self.anchors_from(map, x, y, &mut v);
        } else {
            let n = call_anchors(x, y).max(0) as usize;
            for k in 0..n {
                v.push(self.anchors[k] as i32);
            }
        }
        self.anchor_out.clear();
        self.anchor_out.extend_from_slice(&v);
        self.anchor_cache.insert(key, v);
        self.anchor_out.len()
    }

    // PathSearcher.anchorsFrom, the "spread" order (pathfind.ts): of 64 rays from 42 px out to hookLength - 4, one per distinct hookable tile
    // hit (the middle ray of those that hit it), at most own_anchors spread round the circle; then cut to the explorer's `anchors` (JS's
    // anchorMax, as the callback's are).
    fn anchors_from(&self, map: &Map, x: f64, y: f64, out: &mut Vec<i32>) {
        let reach = 380.0 - 4.0;
        let mut groups: Vec<(f64, Vec<i32>)> = Vec::new();
        for i in 0..64usize {
            let (ax, ay) = (self.ang[2 * i], self.ang[2 * i + 1]);
            let r = map.intersect_line_hook32(x + ax * 42.0, y + ay * 42.0, x + ax * reach, y + ay * reach);
            if r.collision == 0 || (r.collision & CFLAG_NOHOOK) != 0 {
                continue;
            }
            let tile = (r.y / TILE).trunc() * map.w as f64 + (r.x / TILE).trunc();
            match groups.iter_mut().find(|g| g.0 == tile) {
                Some(g) => g.1.push(i as i32),
                None => groups.push((tile, vec![i as i32])),
            }
        }
        let mut all: Vec<i32> = groups.iter().map(|g| g.1[g.1.len() / 2]).collect();
        let max = self.own_anchors;
        if all.len() > max {
            all.sort_unstable();
            let len = all.len();
            let pick: Vec<i32> = (0..max).map(|i| all[(i * len) / max]).collect();
            all = pick;
        }
        let keep = self.anchors.len().min(all.len()).min(self.anchor_max);
        out.extend_from_slice(&all[..keep]);
    }

    // flyTop: the hammer fly's top tee, or -1.
    fn fly_top(&self, map: &Map, w: &World) -> i32 {
        if !w.tees[0].alive || !w.tees[1].alive {
            return -1;
        }
        for i in 0..2 {
            let c = &w.tees[i];
            if c.freeze_ticks_left > 0.0 || c.solo || c.live_frozen {
                return -1;
            }
        }
        let top = if w.tees[0].pos_y < w.tees[1].pos_y { 0 } else { 1 };
        let ct = &w.tees[top];
        let cb = &w.tees[1 - top];
        let dy = cb.pos_y - ct.pos_y;
        if dy < FLY_MIN_DY || hypot(cb.pos_x - ct.pos_x, dy) >= HAMMER_REACH_PX {
            return -1;
        }
        if cb.reload_timer != 0.0 || cb.hammer_hit_disabled || ct.hook_hit_disabled {
            return -1;
        }
        if !(ct.hook_state == HOOK_IDLE || (ct.hook_state == HOOK_GRABBED && ct.hooked_player == (1 - top) as f64)) {
            return -1;
        }
        if !(self.field_at(map, ct.pos_x, ct.pos_y - FLY_UP_PX) < self.field_at(map, ct.pos_x, ct.pos_y)) {
            return -1;
        }
        top as i32
    }

    // duoSearch.ts hammerHitRescuerOf.
    fn hammer_hit_rescuer(map: &Map, w: &World) -> i32 {
        if !w.tees[0].alive || !w.tees[1].alive {
            return -1;
        }
        let f0 = w.tees[0].freeze_ticks_left > 0.0;
        if f0 == (w.tees[1].freeze_ticks_left > 0.0) {
            return -1;
        }
        let r = if f0 { 1 } else { 0 };
        let cr = &w.tees[r];
        let cf = &w.tees[1 - r];
        if cr.solo || cf.solo || cr.live_frozen || cf.live_frozen || cf.deep_frozen || cr.deep_frozen {
            return -1;
        }
        if !(map.is_any_freeze(cf.pos_x, cf.pos_y) || map.is_any_freeze(cf.pos_x, cf.pos_y + 28.0 / 2.0 + 2.0)) {
            return -1;
        }
        if cr.reload_timer != 0.0 || cr.hammer_hit_disabled || cr.hook_hit_disabled {
            return -1;
        }
        if !(cr.hook_state == HOOK_IDLE || (cr.hook_state == HOOK_GRABBED && cr.hooked_player == (1 - r) as f64)) {
            return -1;
        }
        if cr.pos_y - cf.pos_y > HH_BELOW_PX || hypot(cf.pos_x - cr.pos_x, cf.pos_y - cr.pos_y) >= ROPE_REACH_PX {
            return -1;
        }
        r as i32
    }

    // specialsOf: the special steps on offer, by kind.
    fn specials_of(&mut self, map: &Map, w: &World) {
        for k in self.sp.iter_mut() {
            k.clear();
        }
        let rescuer = if self.hammer_hit { Self::hammer_hit_rescuer(map, w) } else { -1 };
        if rescuer >= 0 {
            let jumps = if Self::can_jump(map, w, rescuer as usize) { 1 } else { 0 };
            for &k in HH_OFFER.iter() {
                let cf = encode_hammer_hit(0, 0, HH_FROZEN, k);
                for dir in -1..=1 {
                    for jump in 0..=jumps {
                        let cr = encode_hammer_hit(dir, jump, HH_RESCUER, k);
                        let (a, b) = if rescuer == 0 { (cr, cf) } else { (cf, cr) };
                        self.sp[0].extend_from_slice(&[a, b, HH_TICKS[k as usize]]);
                    }
                }
            }
        }
        let top = if self.fly { self.fly_top(map, w) } else { -1 };
        if top >= 0 {
            for &cycles in FLY_CYCLES.iter() {
                for dir in -1..=1 {
                    let ct = encode_fly(dir, FLY_TOP, cycles);
                    let cb = encode_fly(dir, FLY_BOTTOM, cycles);
                    let (a, b) = if top == 0 { (ct, cb) } else { (cb, ct) };
                    self.sp[1].extend_from_slice(&[a, b, cycles * FLY_CYCLE_TICKS]);
                }
            }
        }
        if !self.long_hold.is_empty() && w.tees[0].alive && w.tees[1].alive {
            let z0 = w.tees[0].freeze_ticks_left > 0.0;
            if z0 != (w.tees[1].freeze_ticks_left > 0.0) {
                let fr = if z0 { 1 } else { 0 };
                let list = if fr == 0 { std::mem::take(&mut self.l0) } else { std::mem::take(&mut self.l1) };
                for &c in list.iter() {
                    let act = act_of(c);
                    if act != ACT_THROW_ANCHOR && act != ACT_THROW_PARTNER && act != ACT_HOLD {
                        continue;
                    }
                    for &len in self.long_hold.iter() {
                        let (a, b) = if fr == 0 { (c, DUO_WAIT) } else { (DUO_WAIT, c) };
                        self.sp[2].extend_from_slice(&[a, b, len]);
                    }
                }
                if fr == 0 {
                    self.l0 = list;
                } else {
                    self.l1 = list;
                }
            }
        }
    }

    // decide: the next joint decision.
    fn decide(&mut self, map: &Map, w: &World) {
        self.macros_of(map, w, 0, true);
        self.macros_of(map, w, 1, false);
        if self.p_special > 0.0 {
            self.specials_of(map, w);
        } else {
            for k in self.sp.iter_mut() {
                k.clear();
            }
        }
        let mut keep0 = false;
        let mut keep1 = false;
        if self.have_dec && self.next() < self.repeat_decision {
            if self.dec_special {
                for sp in self.sp.iter() {
                    let mut j = 0;
                    while j < sp.len() {
                        if sp[j] == self.dec_c0 && sp[j + 1] == self.dec_c1 && sp[j + 2] == self.dec_ticks {
                            return;
                        }
                        j += 3;
                    }
                }
            } else {
                keep0 = self.l0.contains(&self.dec_c0);
                keep1 = self.l1.contains(&self.dec_c1);
            }
        }
        let mut offered = [0usize; 3];
        let mut n_offered = 0;
        for k in 0..3 {
            if !self.sp[k].is_empty() {
                offered[n_offered] = k;
                n_offered += 1;
            }
        }
        if !keep0 && !keep1 && n_offered > 0 && self.next() < self.p_special {
            let kind = self.int(n_offered as f64) as usize;
            let which = offered[kind];
            match which {
                0 => self.c_hh += 1.0,
                1 => self.c_fly += 1.0,
                _ => self.c_hold += 1.0,
            }
            let n3 = (self.sp[which].len() / 3) as f64;
            let j = self.int(n3) as usize * 3;
            self.dec_c0 = self.sp[which][j];
            self.dec_c1 = self.sp[which][j + 1];
            self.dec_ticks = self.sp[which][j + 2];
            self.dec_special = true;
        } else {
            if !keep0 {
                let k = self.int(self.l0.len() as f64) as usize;
                self.dec_c0 = self.l0[k];
            }
            if !keep1 {
                let k = self.int(self.l1.len() as f64) as usize;
                self.dec_c1 = self.l1[k];
            }
            self.dec_ticks = DUO_MACRO_TICKS;
            self.dec_special = false;
        }
        self.have_dec = true;
    }

    // duoReplay.ts duoInput (with flyInput and hammerHitInput) into `out`.
    fn duo_input(&self, code: i32, t: i32, start_idle: bool, aim_x: f64, aim_y: f64, out: &mut Input) {
        out.direction = 0.0;
        out.jump = 0.0;
        out.hook = 0.0;
        out.fire = 0.0;
        out.wanted_weapon = 0.0;
        out.target_x = 0.0;
        out.target_y = -1.0;
        let dir = ((code & 3) - 1) as f64;
        let jump = (code >> 2) & 1;
        let act = (code >> 3) & 7;
        let ang = code >> 6;
        if act == ACT_WAIT {
            if (ang & HH_BASE) == 0 {
                return;
            }
            // hammerHitInput
            if (ang & 1) == HH_FROZEN {
                return;
            }
            let l = HH_TICKS[((ang >> 1) & 7) as usize];
            let e = t - (t % 2);
            out.direction = dir;
            out.jump = if jump == 1 && e == 0 { 1.0 } else { 0.0 };
            out.hook = if e < l - 2 { 1.0 } else { 0.0 };
            out.wanted_weapon = 1.0;
            out.fire = if e == l - 4 { 1.0 } else { 0.0 };
            out.target_x = js_round(aim_x);
            out.target_y = js_round(aim_y);
            if out.target_x == 0.0 && out.target_y == 0.0 {
                out.target_y = -1.0;
            }
            return;
        }
        if act == ACT_FLY {
            let ticks = (((ang >> 1) & 3) + 1) * FLY_CYCLE_TICKS;
            let e = t - (t % 2);
            out.direction = dir;
            out.target_x = js_round(aim_x);
            out.target_y = js_round(aim_y);
            if (ang & 1) == FLY_TOP {
                out.hook = if e < ticks - 2 { 1.0 } else { 0.0 };
            } else {
                out.wanted_weapon = 1.0;
                out.fire = if e % FLY_CYCLE_TICKS == 0 { 1.0 } else { 0.0 };
            }
            return;
        }
        let t = t.min(DUO_MACRO_TICKS - 1);
        out.direction = dir;
        out.jump = if jump == 1 && t < 2 { 1.0 } else { 0.0 };
        if act == ACT_HOLD {
            out.hook = 1.0;
        } else if act == ACT_THROW_PARTNER || act == ACT_THROW_ANCHOR {
            out.hook = if start_idle || t >= 2 { 1.0 } else { 0.0 };
            if act == ACT_THROW_PARTNER {
                out.target_x = js_round(aim_x);
                out.target_y = js_round(aim_y);
            } else {
                out.target_x = self.throw_aims[2 * ang as usize];
                out.target_y = self.throw_aims[2 * ang as usize + 1];
            }
        } else if act == ACT_HAMMER_PARTNER || act == ACT_HAMMER_HELD {
            if act == ACT_HAMMER_HELD {
                out.hook = 1.0;
            }
            out.wanted_weapon = 1.0;
            out.fire = if t < 2 { 1.0 } else { 0.0 };
            out.target_x = js_round(aim_x);
            out.target_y = js_round(aim_y);
        }
        if out.target_x == 0.0 && out.target_y == 0.0 {
            out.target_y = -1.0;
        }
    }

    // ---- playing --------------------------------------------------------------------------------------------------------------

    // playSlot: two ticks of the inputs, the checks after each, and at a slot boundary with no press pending the cell's test; a state
    // that beats its cell is stored as a node, one with both tees at the goal goes to JS first (js_end: the sound-end roll and the
    // replay). GO_ON, CHUNK_ENDS (a death, an anomaly) or END_FOUND.
    fn play_slot(&mut self, map: &Map, w: &mut World, s: usize) -> i32 {
        for _ in 0..2 {
            w.set_input(0, &self.inp[0]);
            w.set_input(1, &self.inp[1]);
            w.step(map);
            self.t += 1.0;
            self.sim_ticks += 1.0;
            // (the world did something the port does not simulate, a shot no tape of this explorer fires: the chunk ends, as at a death)
            if w.anomaly != 0 {
                self.c_anomaly += 1.0;
                return CHUNK_ENDS;
            }
            for i in 0..2 {
                if !w.tees[i].alive {
                    return CHUNK_ENDS;
                }
                let (x, y) = (w.tees[i].pos_x, w.tees[i].pos_y);
                let f = self.field_at(map, x, y);
                if f.is_finite() {
                    if f < self.min_f[i] {
                        self.min_f[i] = f;
                    }
                    self.own_f[i] = f;
                } else {
                    self.own_f[i] = self.f0[i];
                }
                if (self.met & (1 << i)) == 0 && self.goal_met(map, w, i) {
                    self.met |= 1 << i;
                    self.met_at[i] = self.t;
                }
            }
        }
        // (a state with a press pending is no cell)
        if self.fired[0] != 0.0 || self.fired[1] != 0.0 {
            return GO_ON;
        }
        self.cell_key(map, w, self.met);
        let old = match self.cell_of.get(&(self.key as u64)) {
            Some(&c) => c,
            None => NONE,
        };
        if old != NONE {
            let o = &self.cells[old as usize];
            if o.ka != self.ka || o.kb != self.kb || o.kc != self.kc {
                self.c_clash += 1.0;
            }
        }
        let both = self.met == 3;
        if self.elites > 1.0 {
            self.elite_metrics(map, w);
        }
        let wins = self.wins_of(old, self.t);
        if !both && wins == 0 {
            return GO_ON;
        }
        // (saveBuf: the state, in the record)
        let stride = map.stride;
        {
            let (a, b) = self.record[REC_STATE..REC_STATE + 2 * stride].split_at_mut(stride);
            w.save_flat(map, 0, a);
            w.save_flat(map, 1, b);
        }
        if both {
            // (the end: JS rolls it for soundness and, when it is sound, replays the tapes from the window's start in the TS core; the
            // ticks of both are counted)
            self.end_tapes(s + 1);
            let rec = &mut self.record;
            rec[REC_T] = self.t;
            rec[REC_MET_AT0] = self.met_at[0];
            rec[REC_MET_AT1] = self.met_at[1];
            rec[REC_FLAGS] = (w.hidden_flags_of(0) | (w.hidden_flags_of(1) << 3)) as f64;
            rec[REC_ZONE0] = w.tees[0].tune_zone;
            rec[REC_ZONE1] = w.tees[1].tune_zone;
            rec[REC_TAPE_SLOTS] = (self.tape.len() / SLOT_LEN) as f64;
            rec[REC_TAPE_PTR] = self.tape.as_ptr() as usize as f64;
            rec[REC_END_TICKS] = 0.0;
            let r = call_end();
            self.sim_ticks += self.record[REC_END_TICKS];
            if r == 2 {
                self.end_found = true;
                self.end_hh = self.run_hh;
                self.end_score = if self.own_score { self.score_of(self.own_f[0], self.own_f[1]) } else { self.score_of(self.min_f[0], self.min_f[1]) };
                return END_FOUND;
            }
            // (sound, and the replay did not end in this state: no node, the chunk goes on)
            if r == 1 {
                return GO_ON;
            }
        }
        if wins == 0 || self.t >= self.window_ticks {
            return GO_ON;
        }
        self.store(w, wins, old, s + 1, 2 * stride);
        GO_ON
    }

    // The tapes of the state the chunk has reached after `slots` of its slots, into `tape`: the slots of the parent chain from the
    // window's start (each node's own slots of the chunk that made it), then the chunk's.
    fn end_tapes(&mut self, slots: usize) {
        let mut chain: Vec<u32> = Vec::new();
        let mut c = self.from;
        while c != NONE {
            chain.push(c);
            c = self.nodes[c as usize].parent;
        }
        self.tape.clear();
        for &n in chain.iter().rev() {
            let nd = &self.nodes[n as usize];
            if nd.chunk != NONE {
                self.tape.extend_from_slice(&self.chunk_data[nd.chunk as usize][..nd.slots as usize * SLOT_LEN]);
            }
        }
        self.tape.extend_from_slice(&self.chunk[..slots * SLOT_LEN]);
    }

    // playDecision: decision `dec` from slot s0, at most to slot `limit`: the slot it ended at, or -1 - that slot (a death), or
    // -1000000 - that slot (an end found).
    fn play_decision(&mut self, map: &Map, w: &mut World, s0: usize, limit: usize) -> i64 {
        let start_idle = [w.tees[0].hook_state == HOOK_IDLE, w.tees[1].hook_state == HOOK_IDLE];
        let mut aim = Self::aim_at_partner(w);
        let hh = is_hammer_hit(self.dec_c0) || is_hammer_hit(self.dec_c1);
        if hh {
            self.run_hh = true;
        }
        if act_of(self.dec_c0) == ACT_HAMMER_HELD || act_of(self.dec_c1) == ACT_HAMMER_HELD {
            self.c_held += 1.0;
        }
        let mut s = s0;
        let mut tk = 0;
        let mut tmp = Input::empty();
        while tk < self.dec_ticks && s < limit {
            if hh && tk > 0 {
                aim = Self::aim_at_partner(w);
            }
            for i in 0..2 {
                let code = if i == 0 { self.dec_c0 } else { self.dec_c1 };
                self.duo_input(code, tk, start_idle[i], aim[i].0, aim[i].1, &mut tmp);
                let r = &w.tees[i];
                let fire = if tmp.fire == 1.0 && self.fired[i] == 0.0 && r.reload_timer == 0.0 && r.freeze_ticks_left == 0.0 { 1.0 } else { 0.0 };
                let x = &mut self.inp[i];
                x.direction = tmp.direction;
                x.jump = tmp.jump;
                x.hook = tmp.hook;
                x.wanted_weapon = 1.0;
                x.target_x = tmp.target_x;
                x.target_y = tmp.target_y;
                x.fire = fire;
                self.fired[i] = fire;
            }
            self.write_slot(s);
            let r = self.play_slot(map, w, s);
            if r == CHUNK_ENDS {
                return -1 - s as i64;
            }
            if r == END_FOUND {
                return -1000000 - s as i64;
            }
            tk += 2;
            s += 1;
        }
        s as i64
    }

    #[inline]
    fn aim_at_partner(w: &World) -> [(f64, f64); 2] {
        let a = &w.tees[0];
        let b = &w.tees[1];
        [(b.pos_x - a.pos_x, b.pos_y - a.pos_y), (a.pos_x - b.pos_x, a.pos_y - b.pos_y)]
    }

    // ---- THE CLIMB's play (duoClimb.ts) -----------------------------------------------------------------------------------------------

    // The climb's window: its start (the joint state in the record's state, `flags` its tees' flags), a plan of up to `max_slots`
    // slots; the goal's table is made here, the goal being written by now.
    pub fn climb_init(&mut self, map: &Map, flags: i32, max_slots: usize) {
        self.goal_table(map);
        let s2 = 2 * map.stride;
        self.climb = Climb { start: self.record[REC_STATE..REC_STATE + s2].to_vec(), flags, snaps: [Vec::new(), Vec::new()], valid: [0, 0], base: 0, plan: vec![0; max_slots * 2 * CL_SLOT_INTS], out: vec![0.0; CL_OUT_LEN] };
    }

    // The candidate just played replaces the current plan (duoClimb.ts adopt): its snapshots past the shared ones become the current
    // plan's.
    pub fn climb_adopt(&mut self) {
        let c = &mut self.climb;
        let (cur, cand) = c.snaps.split_at_mut(1);
        for j in c.base..c.valid[1] {
            if cur[0].len() <= j {
                // (the current plan's cache grows by the candidate's snapshot itself: there is none of its own to keep)
                let sn = std::mem::replace(&mut cand[0][j], ClSnap { st: Vec::new(), flags: 0, zone: [0.0; 2], fired: [0.0; 2], was_frozen: [false; 2], tees: [ClTee { min_field: 0.0, min_at: 0.0, met_at: -1.0, thaw_at: 0.0, entry_at: 0.0, entry_speed: 0.0 }; 2] });
                cur[0].push(sn);
            } else {
                std::mem::swap(&mut cur[0][j], &mut cand[0][j]);
            }
        }
        c.valid[0] = c.valid[1];
    }

    // duoClimb.ts play of the plan in `climb.plan` (`n_slots` slots), without tapes: from the start, or from the latest snapshot of
    // cache `from` (0; -1: none) at or before slot `first`; the snapshots it makes go into cache `rec` (0, 1; -1: none). The outcome is
    // in `climb.out`. 0, or the world's anomaly code when it did something the port does not simulate (the play is then void).
    pub fn climb_play(&mut self, map: &Map, w: &mut World, n_slots: usize, first: usize, rec: i32, from: i32) -> i32 {
        let s = map.stride;
        let mut tees = [ClTee { min_field: self.f0[0], min_at: 0.0, met_at: -1.0, thaw_at: 0.0, entry_at: 0.0, entry_speed: 0.0 }, ClTee { min_field: self.f0[1], min_at: 0.0, met_at: -1.0, thaw_at: 0.0, entry_at: 0.0, entry_speed: 0.0 }];
        let mut was_frozen = [false, false];
        let jr = if from >= 0 { self.climb.valid[from as usize].min(first / CL_SNAP_EVERY) } else { 0 };
        let mut s0 = 0;
        w.anomaly = 0;
        if jr > 0 {
            // (the world as the play left it as slot s0 began: the flat state and flags, the press each tee's last tick held, the weapon
            // wish every slot makes and the tune zone its last tick began in)
            let sn = &self.climb.snaps[from as usize][jr - 1];
            s0 = jr * CL_SNAP_EVERY;
            w.load_flat(map, 0, &sn.st[..s]);
            w.load_flat(map, 1, &sn.st[s..]);
            for i in 0..2 {
                w.set_hidden_flags(i, (sn.flags >> (3 * i)) & 7);
                self.fired[i] = sn.fired[i];
                w.clear_input_edges(i, sn.fired[i], 1.0);
                w.set_tune_zone(i, sn.zone[i]);
                was_frozen[i] = sn.was_frozen[i];
                tees[i] = sn.tees[i];
            }
        } else {
            let c = &self.climb;
            w.load_flat(map, 0, &c.start[..s]);
            w.load_flat(map, 1, &c.start[s..]);
            for i in 0..2 {
                w.clear_input_edges(i, 0.0, 0.0);
                w.set_hidden_flags(i, (c.flags >> (3 * i)) & 7);
                self.fired[i] = 0.0;
                was_frozen[i] = w.tees[i].freeze_ticks_left > 0.0;
            }
        }
        if rec >= 0 {
            self.climb.valid[rec as usize] = jr;
            if rec == 1 {
                self.climb.base = jr;
            }
        }
        let mut end = -1.0;
        let mut t = (2 * s0) as f64;
        let mut ticks = 0.0;
        let mut dead = false;
        'outer: for sl in s0..n_slots {
            if rec >= 0 && sl > s0 && sl % CL_SNAP_EVERY == 0 {
                let j = sl / CL_SNAP_EVERY;
                let snaps = &mut self.climb.snaps[rec as usize];
                while snaps.len() < j {
                    snaps.push(ClSnap { st: vec![0.0; 2 * s], flags: 0, zone: [0.0; 2], fired: [0.0; 2], was_frozen: [false; 2], tees });
                }
                let sn = &mut snaps[j - 1];
                if sn.st.len() != 2 * s {
                    sn.st = vec![0.0; 2 * s];
                }
                {
                    let (a, b) = sn.st.split_at_mut(s);
                    w.save_flat(map, 0, a);
                    w.save_flat(map, 1, b);
                }
                sn.flags = w.hidden_flags_of(0) | (w.hidden_flags_of(1) << 3);
                sn.zone = [w.tees[0].tune_zone, w.tees[1].tune_zone];
                sn.fired = self.fired;
                sn.was_frozen = was_frozen;
                sn.tees = tees;
                self.climb.valid[rec as usize] = j;
            }
            for i in 0..2 {
                let b = (sl * 2 + i) * CL_SLOT_INTS;
                let p = &self.climb.plan[b..b + CL_SLOT_INTS];
                self.cur[i] = Slot { dir: p[0] as f64, jump: p[1] as f64, hook: p[2] as f64, aim: p[3] as f64, fire: p[4] as f64 };
                self.slot_input(w, i);
            }
            for _ in 0..2 {
                w.set_input(0, &self.inp[0]);
                w.set_input(1, &self.inp[1]);
                w.step(map);
                t += 1.0;
                ticks += 1.0;
                if w.anomaly != 0 {
                    return w.anomaly;
                }
                for i in 0..2 {
                    if !w.tees[i].alive {
                        dead = true;
                        break 'outer;
                    }
                    let (x, y, vx, vy) = (w.tees[i].pos_x, w.tees[i].pos_y, w.tees[i].vel_x, w.tees[i].vel_y);
                    let f = self.field_at(map, x, y);
                    if f.is_finite() && f < tees[i].min_field {
                        tees[i].min_field = f;
                        tees[i].min_at = t;
                    }
                    let fz = w.tees[i].freeze_ticks_left > 0.0;
                    if was_frozen[i] && !fz && tees[i].met_at < 0.0 {
                        tees[i].thaw_at = t;
                    }
                    if !was_frozen[i] && fz && tees[i].met_at < 0.0 {
                        // (the speed down the field as it freezes: along the field's descent there, or its length where the field is flat)
                        let gx = self.field_at(map, x + 16.0, y) - self.field_at(map, x - 16.0, y);
                        let gy = self.field_at(map, x, y + 16.0) - self.field_at(map, x, y - 16.0);
                        let g = hypot(gx, gy);
                        tees[i].entry_at = t;
                        tees[i].entry_speed = if g.is_finite() && g > 0.0 { js_max(0.0, -(vx * gx + vy * gy) / g) } else { hypot(vx, vy) };
                    }
                    was_frozen[i] = fz;
                    if tees[i].met_at < 0.0 && self.goal_met(map, w, i) {
                        tees[i].met_at = t;
                    }
                }
                // (an end on a tick whose slot holds a press is none; a state with both tees at the goal is rolled for soundness by JS,
                // in the TS core, and the roll's ticks are counted)
                if tees[0].met_at >= 0.0 && tees[1].met_at >= 0.0 && t % 2.0 == 0.0 && self.fired[0] == 0.0 && self.fired[1] == 0.0 {
                    {
                        let (a, b) = self.record[REC_STATE..REC_STATE + 2 * s].split_at_mut(s);
                        w.save_flat(map, 0, a);
                        w.save_flat(map, 1, b);
                    }
                    let rec = &mut self.record;
                    rec[REC_T] = t;
                    rec[REC_MET_AT0] = tees[0].met_at;
                    rec[REC_MET_AT1] = tees[1].met_at;
                    rec[REC_FLAGS] = (w.hidden_flags_of(0) | (w.hidden_flags_of(1) << 3)) as f64;
                    rec[REC_ZONE0] = w.tees[0].tune_zone;
                    rec[REC_ZONE1] = w.tees[1].tune_zone;
                    rec[REC_TAPE_SLOTS] = 0.0;
                    rec[REC_TAPE_PTR] = 0.0;
                    rec[REC_END_TICKS] = 0.0;
                    let r = call_end();
                    ticks += self.record[REC_END_TICKS];
                    if r == 2 {
                        end = t;
                        break 'outer;
                    }
                }
            }
        }
        let out = &mut self.climb.out;
        out[CL_END] = end;
        out[CL_DEAD] = if dead { 1.0 } else { 0.0 };
        out[CL_T] = t;
        out[CL_TICKS] = ticks;
        for i in 0..2 {
            let o = CL_TEES + i * CL_TEE;
            let (c, r) = (&tees[i], &w.tees[i]);
            out[o] = c.min_field;
            out[o + 1] = c.min_at;
            out[o + 2] = c.met_at;
            out[o + 3] = c.thaw_at;
            out[o + 4] = c.entry_at;
            out[o + 5] = c.entry_speed;
            out[o + 6] = r.pos_x;
            out[o + 7] = r.pos_y;
            out[o + 8] = r.vel_x;
            out[o + 9] = r.vel_y;
            out[o + 10] = if r.freeze_ticks_left > 0.0 { 1.0 } else { 0.0 };
        }
        0
    }

    // THE ROOT: the window's start (the joint state in the record's state, `flags` its tees' flags) loaded into the world and stored
    // as the first node of the archive (exploreJoint's rootCell); the goal's table is made here, the goal being written by now.
    pub fn root(&mut self, map: &Map, w: &mut World, flags: i32) {
        self.goal_table(map);
        let s = map.stride;
        w.anomaly = 0;
        w.load_flat(map, 0, &self.record[REC_STATE..REC_STATE + s]);
        w.load_flat(map, 1, &self.record[REC_STATE + s..REC_STATE + 2 * s]);
        w.clear_input_edges(0, 0.0, 0.0);
        w.clear_input_edges(1, 0.0, 0.0);
        w.set_hidden_flags(0, flags & 7);
        w.set_hidden_flags(1, (flags >> 3) & 7);
        {
            let (a, b) = self.record[REC_STATE..REC_STATE + 2 * s].split_at_mut(s);
            w.save_flat(map, 0, a);
            w.save_flat(map, 1, b);
        }
        self.own_f = self.f0;
        self.cell_key(map, w, 0);
        if self.elites > 1.0 {
            self.elite_metrics(map, w);
        }
        self.t = 0.0;
        self.met = 0;
        self.met_at = [-1.0, -1.0];
        self.min_f = self.f0;
        self.run_hh = false;
        self.from = NONE;
        let wins = self.wins_of(NONE, 0.0);
        self.store(w, wins, NONE, 0, 2 * s);
        self.root_cell = self.list[0];
        self.root = self.cells[self.root_cell as usize].el[CRIT_EARLIEST];
    }

    // THE RUN (exploreJoint's loop): chunks, each from a selected node, until the counted ticks are spent (RUN_BUDGET), an end is found
    // (RUN_FOUND) or `quota` counted ticks (an end's roll and replay included) have been spent since the call, at a chunk's end (RUN_MORE:
    // the caller's time limit is its own to check, then it runs on). `rng` (not negative): the random state to start from (the first
    // run); the state is kept here across the runs.
    pub fn run(&mut self, map: &Map, w: &mut World, rng: f64, quota: f64) -> i32 {
        if rng >= 0.0 {
            self.rng = rng as u32;
        }
        let s = map.stride;
        let began = self.sim_ticks;
        while self.sim_ticks < self.max_ticks {
            if self.sim_ticks - began >= quota {
                return RUN_MORE;
            }
            let from = self.select();
            self.c_chunks += 1.0;
            let (slot, flags, ticks, zone) = {
                let n = &self.nodes[from as usize];
                self.met = n.met;
                self.met_at = n.met_at;
                self.min_f = n.min_f;
                self.run_hh = n.hh;
                (n.slot as usize, n.flags, n.ticks, n.zone)
            };
            // (loadJoint, then what the flat state lacks: the weapon wish every slot has made, but the first slot of the window, and
            // the zone the last tick began in)
            w.anomaly = 0;
            {
                let st = self.pool_at(slot, 2 * s);
                w.load_flat(map, 0, &st[..s]);
                w.load_flat(map, 1, &st[s..]);
            }
            for i in 0..2 {
                w.clear_input_edges(i, 0.0, if from != self.root { 1.0 } else { 0.0 });
                w.set_hidden_flags(i, (flags >> (3 * i)) & 7);
                w.set_tune_zone(i, zone[i]);
            }
            self.fired = [0.0, 0.0];
            self.t = ticks;
            // (a node is never stored at the window's end, so at least a slot is left)
            let room = js_max(1.0, ((self.window_ticks - ticks) / 2.0).floor());
            // (the node is kept while its chunk is made, whatever becomes of its cell)
            self.from = from;
            self.nodes[from as usize].refs += 1;
            self.cur_chunk = NONE;
            self.made_slots = 0;
            let found = self.play_chunk(map, w, room);
            // (the nodes made are given the chunk's slots, as many as the last of them owns)
            if self.cur_chunk != NONE {
                let c = self.cur_chunk;
                self.chunk_data[c as usize] = self.chunk[..self.made_slots * SLOT_LEN].to_vec().into_boxed_slice();
                self.chunk_unref(c);
                self.cur_chunk = NONE;
            }
            self.nodes[from as usize].refs -= 1;
            self.drop_unused(from);
            self.from = NONE;
            if found {
                return RUN_FOUND;
            }
        }
        RUN_BUDGET
    }

    // The counters as they are now, into `stats` (STAT_*).
    pub fn fill_stats(&mut self) {
        let classes = self.class_list.iter().filter(|l| !l.is_empty()).count();
        let st = &mut self.stats;
        st[STAT_SIM_TICKS] = self.sim_ticks;
        st[STAT_CHUNKS] = self.c_chunks;
        st[STAT_MACRO_CHUNKS] = self.c_macro;
        st[STAT_CELLS] = self.list.len() as f64;
        st[STAT_CREATED] = self.c_created;
        st[STAT_REPLACED] = self.c_replaced;
        st[STAT_DROPPED] = self.c_dropped;
        // (an end's own score counts: exploreJoint's `Math.max(bestScore, node.score)`)
        st[STAT_BEST_SCORE] = if self.end_found { js_max(self.best_score, self.end_score) } else { self.best_score };
        st[STAT_MAX_CELLS] = self.c_max_cells as f64;
        st[STAT_KEY_CLASH] = self.c_clash;
        // (exploreJoint counts the classes only where it ends with no end)
        st[STAT_CLASSES] = if self.end_found { 0.0 } else { classes as f64 };
        st[STAT_MAX_SLOTS] = self.c_max_slots as f64;
        st[STAT_DEC_HH] = self.c_hh;
        st[STAT_DEC_FLY] = self.c_fly;
        st[STAT_DEC_HOLD] = self.c_hold;
        st[STAT_DEC_HELD] = self.c_held;
        st[STAT_END_HH] = if self.end_found && self.end_hh { 1.0 } else { 0.0 };
        st[STAT_ANOMALY] = self.c_anomaly;
        st[STAT_CLASS_VISITS..STAT_CLASS_VISITS + CLASS_COUNT].copy_from_slice(&self.class_visits);
    }

    // One chunk from the state the world holds (a macro chunk's joint decisions or a raw chunk's slots, `room` slots at most): whether
    // an end was found.
    fn play_chunk(&mut self, map: &Map, w: &mut World, room: f64) -> bool {
        if self.macro_p > 0.0 && self.next() < self.macro_p {
            self.c_macro += 1.0;
            let decisions = self.macro_min + self.int(self.macro_max - self.macro_min + 1.0);
            let limit = js_min(room, self.macro_slots as f64) as usize;
            self.have_dec = false;
            let mut s: i64 = 0;
            let mut d = 0.0;
            while d < decisions && (s as usize) < limit {
                self.decide(map, w);
                s = self.play_decision(map, w, s as usize, limit);
                if s < 0 {
                    break;
                }
                d += 1.0;
            }
            return s <= -1000000;
        }
        let n_slots = js_min(
            room,
            if self.next() < self.long_share { self.max_slots + self.int(self.long_slots - self.max_slots + 1.0) } else { self.min_slots + self.int(self.max_slots - self.min_slots + 1.0) },
        );
        let n = n_slots as usize;
        for s in 0..n {
            for i in 0..2 {
                if s == 0 || self.next() >= self.repeat {
                    self.fill_slot(i);
                }
                self.slot_input(w, i);
            }
            self.write_slot(s);
            let r = self.play_slot(map, w, s);
            if r == CHUNK_ENDS {
                break;
            }
            if r == END_FOUND {
                return true;
            }
        }
        false
    }
}
