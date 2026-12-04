// THE MAP'S CLOCKWORK: src/core/clockwork.ts (the lasers, CLight, the crazy shotguns' bullets and the draggers' places) for the module's
// worlds.
//
// The JS wrapper (src/core/wasmSim.ts) hands over each light and bullet as clockwork.ts parsed it from the map (map_clock_light,
// map_clock_bullet: the numbers the TS objects are built with) and the clock's base; what is ported is the clockwork's own
// motion (Light.fill / cast, intersectNoLaser, CrazyBullet.fill, its loop) and the world's hit tests (world.ts tickBullets,
// tickLights). Both are a function of the server tick alone, filled in lazily as the TS fills them: the tables live in the map,
// behind an UnsafeCell (the module runs one call at a time), and a world reads them on every step.
//
// Every operation is the TS's, in its order, rounded with `f` where it calls Math.fround; the sine and the cosine are the JS
// engine's (js::sin / js::cos), as the TS's Math.sin / Math.cos.

use crate::js::*;
use crate::map::*;
use std::collections::HashMap;

const SERVER_TICK_SPEED: f64 = 50.0;
// clockwork.ts LIGHT_EVAL_TICKS
pub const LIGHT_EVAL_TICKS: f64 = 7.0;
// mapitems.h tiles the clockwork reads
const TILE_NOHOOK: u8 = 3;
const TILE_NOLASER: u8 = 4;
const TILE_CP: u8 = 64;
const TILE_CP_F: u8 = 65;
const TILE_TELEINWEAPON: u8 = 14;
// clockwork.ts LAYER_SWITCH
pub const LAYER_SWITCH: f64 = 4.0;
// clockwork.ts DRAGGER_STILL (the range is the map's: Map.dragger_reach, .dragger_release)
pub const DRAGGER_STILL: f64 = 28.0;
// clockwork.ts PLASMA_LIFE ((int)(50 * 1.5f)) and PLASMA_MAX_RATE; PLASMA_ACCEL (1.1f) is made a float at its use, `f(1.1)`; the reach and
// the rate are the map's (Map.plasma_reach, .plasma_rate)
pub const PLASMA_LIFE: f64 = 75.0;
pub const PLASMA_MAX_RATE: f64 = 50.0;
// clockwork.ts BULLET_LOOP_CAP, BULLET_SLACK, LIGHT_SLACK, LIGHT_CHECKPOINT: the bounded tables (see there)
const BULLET_LOOP_CAP: usize = 200_000;
const BULLET_SLACK: usize = 4096;
const LIGHT_SLACK: usize = 1024;
const LIGHT_CHECKPOINT: usize = 65536;
const BULLET_CHECKPOINT: usize = 65536;

#[inline(always)]
fn pi_f() -> f64 {
    f(std::f64::consts::PI)
}

// clockwork.ts LightState
#[derive(Clone, Copy)]
struct LightState {
    x: f64,
    y: f64,
    r: f64,
    cl: f64,
    speed: f64,
    length_l: f64,
    core_x: f64,
    core_y: f64,
}

pub struct Light {
    pub tile_x: f64,
    pub tile_y: f64,
    pub layer: f64,
    pub number: f64,
    pub length: f64,
    pub angular: f64,
    pub steady: bool,
    x0: f64,
    y0: f64,
    // the kept evals off .. off + pos_x.len() - 1 (clockwork.ts Light: bounded, moved to the evals asked for)
    off: usize,
    pos_x: Vec<f64>,
    pos_y: Vec<f64>,
    rot: Vec<f64>,
    curve: Vec<f64>,
    to_x: Vec<f64>,
    to_y: Vec<f64>,
    // the state after eval st_e, and the states after evals k * LIGHT_CHECKPOINT
    st: LightState,
    st_e: usize,
    checkpoints: Vec<LightState>,
}

impl Light {
    #[allow(clippy::too_many_arguments)]
    pub fn new(tile_x: f64, tile_y: f64, layer: f64, number: f64, x0: f64, y0: f64, rot0: f64, length: f64, angular: f64, speed: f64, curve: f64, steady: bool) -> Light {
        let st = LightState { x: x0, y: y0, r: rot0, cl: curve, speed, length_l: 0.0, core_x: 0.0, core_y: 0.0 };
        let mut l = Light {
            tile_x,
            tile_y,
            layer,
            number,
            length,
            angular,
            steady,
            x0,
            y0,
            off: 0,
            pos_x: Vec::new(),
            pos_y: Vec::new(),
            rot: Vec::new(),
            curve: Vec::new(),
            to_x: Vec::new(),
            to_y: Vec::new(),
            st,
            st_e: 0,
            checkpoints: vec![st],
        };
        l.keep();
        l
    }

    // Light.evalAt
    #[inline]
    pub fn eval_at(server_tick: f64) -> usize {
        if server_tick < LIGHT_EVAL_TICKS {
            0
        } else {
            (server_tick / LIGHT_EVAL_TICKS).floor() as usize
        }
    }

    // How many evals the light keeps now.
    pub fn kept(&self) -> usize {
        self.pos_x.len()
    }

    // Light.centreX / centreY
    pub fn centre(&mut self, map: &Map, e: usize) -> (f64, f64) {
        let k = self.at(map, if self.steady && e > 1 { 1 } else { e });
        (self.pos_x[k], self.pos_y[k])
    }

    // Light.beam: [fromX, fromY, toX, toY] after eval e (none before eval 1).
    pub fn beam(&mut self, map: &Map, e: usize) -> (f64, f64, f64, f64) {
        if e == 0 {
            return (self.x0, self.y0, self.x0, self.y0);
        }
        let k = self.at(map, if self.steady && e > 1 { 1 } else { e });
        if self.to_x[k].is_nan() {
            self.cast(map, k);
        }
        (self.pos_x[k], self.pos_y[k], self.to_x[k], self.to_y[k])
    }

    // Light.at
    fn at(&mut self, map: &Map, e: usize) -> usize {
        let n = self.pos_x.len();
        if e < self.off || e > self.off + n - 1 + 2 * LIGHT_SLACK {
            self.seek(map, e.saturating_sub(LIGHT_SLACK));
        }
        while self.off + self.pos_x.len() <= e {
            self.advance(map);
            self.keep();
        }
        // (clockwork.ts Light.at: asked at the stretch's end, the oldest rows go)
        let n = self.pos_x.len();
        if n > 4 * LIGHT_SLACK && e == self.off + n - 1 {
            let drop = n - LIGHT_SLACK;
            self.pos_x.drain(..drop);
            self.pos_y.drain(..drop);
            self.rot.drain(..drop);
            self.curve.drain(..drop);
            self.to_x.drain(..drop);
            self.to_y.drain(..drop);
            self.off += drop;
        }
        e - self.off
    }

    // Light.seek
    fn seek(&mut self, map: &Map, e0: usize) {
        let k = (e0 / LIGHT_CHECKPOINT).min(self.checkpoints.len() - 1);
        if self.st_e > e0 || self.st_e < k * LIGHT_CHECKPOINT {
            self.st = self.checkpoints[k];
            self.st_e = k * LIGHT_CHECKPOINT;
        }
        while self.st_e < e0 {
            self.advance(map);
        }
        self.off = e0;
        self.pos_x.clear();
        self.pos_y.clear();
        self.rot.clear();
        self.curve.clear();
        self.to_x.clear();
        self.to_y.clear();
        self.keep();
    }

    // Light.keep: the state after st_e as the next kept row.
    fn keep(&mut self) {
        self.pos_x.push(self.st.x);
        self.pos_y.push(self.st.y);
        self.rot.push(self.st.r);
        self.curve.push(self.st.cl);
        self.to_x.push(f64::NAN);
        self.to_y.push(f64::NAN);
    }

    // Light.advance
    fn advance(&mut self, map: &Map) {
        let s = &mut self.st;
        if let Some((mx, my)) = mover_at(map, s.x, s.y) {
            s.core_x = mx;
            s.core_y = my;
        }
        s.x = f(s.x + s.core_x);
        s.y = f(s.y + s.core_y);
        if s.speed != 0.0 {
            if (s.cl >= self.length && s.speed > 0.0) || (s.cl <= 0.0 && s.speed < 0.0) {
                s.speed = -s.speed;
            }
            s.cl += s.speed * LIGHT_EVAL_TICKS + s.length_l;
            s.length_l = 0.0;
            if s.cl > self.length {
                s.length_l = s.cl - self.length;
                s.cl = self.length;
            } else if s.cl < 0.0 {
                s.length_l = 0.0 + s.cl;
                s.cl = 0.0;
            }
        }
        let two_pi = f(pi_f() * 2.0);
        s.r = f(s.r + f(self.angular * LIGHT_EVAL_TICKS));
        if s.r > two_pi {
            s.r = f(s.r - two_pi);
        } else if s.r < 0.0 {
            s.r = f(s.r + two_pi);
        }
        self.st_e += 1;
        if self.st_e % LIGHT_CHECKPOINT == 0 && self.st_e / LIGHT_CHECKPOINT == self.checkpoints.len() {
            self.checkpoints.push(self.st);
        }
    }

    // Light.cast
    fn cast(&mut self, map: &Map, k: usize) {
        let r = self.rot[k];
        let sx = f(sin(r));
        let sy = f(cos(r));
        let len = len32(sx, sy);
        let mut nx = 0.0;
        let mut ny = 0.0;
        if len != 0.0 {
            let l = f(1.0 / len);
            nx = f(sx * l);
            ny = f(sy * l);
        }
        let cl = self.curve[k];
        let px = self.pos_x[k];
        let py = self.pos_y[k];
        let ex = f(px + f(nx * cl));
        let ey = f(py + f(ny * cl));
        let (tx, ty) = intersect_no_laser(map, px, py, ex, ey);
        self.to_x[k] = tx;
        self.to_y[k] = ty;
    }
}

// clockwork.ts moverAt (CCollision::MoverSpeed)
fn mover_at(map: &Map, x: f64, y: f64) -> Option<(f64, f64)> {
    let nx = clamp((x.trunc() / 32.0).trunc(), 0.0, (map.w - 1) as f64) as usize;
    let ny = clamp((y.trunc() / 32.0).trunc(), 0.0, (map.h - 1) as f64) as usize;
    let i = ny * map.w as usize + nx;
    let t = map.tile(i);
    if t != TILE_CP && t != TILE_CP_F {
        return None;
    }
    let (mut sx, mut sy) = match map.at(L_TILE_FLAGS, i) {
        0 => (0.0, -4.0),
        8 => (4.0, 0.0),
        3 => (0.0, 4.0),
        11 => (-4.0, 0.0),
        _ => (0.0, 0.0),
    };
    if t == TILE_CP_F {
        sx = f(sx * 4.0);
        sy = f(sy * 4.0);
    }
    Some((sx, sy))
}

// clockwork.ts intersectNoLaser (CCollision::IntersectNoLaser)
pub fn intersect_no_laser(map: &Map, x0: f64, y0: f64, x1: f64, y1: f64) -> (f64, f64) {
    let ddx = f(x0 - x1);
    let ddy = f(y0 - y1);
    let distance = len32(ddx, ddy);
    let steps = distance.ceil();
    let rx = f(x1 - x0);
    let ry = f(y1 - y0);
    let w = map.w as usize;
    let mut i = 0.0;
    while i < steps {
        let a = f(i / distance);
        let px = f(x0 + f(rx * a));
        let py = f(y0 + f(ry * a));
        let nx = clamp((round_to_int32(px) / 32.0).trunc(), 0.0, (map.w - 1) as f64) as usize;
        let ny = clamp((round_to_int32(py) / 32.0).trunc(), 0.0, (map.h - 1) as f64) as usize;
        let idx = ny * w + nx;
        let t = map.tile(idx);
        if t == TILE_SOLID || t == TILE_NOHOOK || t == TILE_NOLASER || (map.has_front && map.at(L_FRONT_INDEX, idx) == TILE_NOLASER) {
            return (px, py);
        }
        i += 1.0;
    }
    (x1, y1)
}

// clockwork.ts calcPos32
#[inline]
fn calc_pos32(px: f64, py: f64, dx: f64, dy: f64, curvature: f64, speed: f64, time: f64) -> (f64, f64) {
    let t = f(time * speed);
    (f(px + f(dx * t)), f(f(py + f(dy * t)) + f(f(curvature / 10000.0) * f(t * t))))
}

// clockwork.ts gameLayerClipped32
#[inline]
fn game_layer_clipped32(map: &Map, x: f64, y: f64) -> bool {
    let tx = (round_to_int32(x) / 32.0).trunc();
    let ty = (round_to_int32(y) / 32.0).trunc();
    tx < -200.0 || tx > (map.w + 200) as f64 || ty < -200.0 || ty > (map.h + 200) as f64
}

// clockwork.ts BulletState
#[derive(Clone, Copy)]
struct BulletState {
    x: f64,
    y: f64,
    dx: f64,
    dy: f64,
    start_tick: f64,
}

// A flight start as clockwork.ts keys it (`${x},${y},${dx},${dy}`: the numbers, -0 read as 0).
#[inline]
fn key(s: &BulletState) -> [u64; 4] {
    [(s.x + 0.0).to_bits(), (s.y + 0.0).to_bits(), (s.dx + 0.0).to_bits(), (s.dy + 0.0).to_bits()]
}

pub struct Bullet {
    pub layer: f64,
    pub number: f64,
    // clockwork.ts CrazyBullet.explosive (ENTITY_CRAZY_SHOTGUN_EX)
    pub explosive: bool,
    bouncing: f64,
    curvature: f64,
    speed: f64,
    // the kept ticks: tick off + k in row k (clockwork.ts CrazyBullet: bounded)
    pub prev_x: Vec<f64>,
    pub prev_y: Vec<f64>,
    pub cur_x: Vec<f64>,
    pub cur_y: Vec<f64>,
    // the tick's bits (1: a wall, IntersectLine's Collide; 2: GameLayerClipped) and ColPos (IntersectLine's: the wall's sample, CurPos when
    // none), clockwork.ts CrazyBullet.hit / colX / colY
    pub hit: Vec<u8>,
    pub col_x: Vec<f64>,
    pub col_y: Vec<f64>,
    off: usize,
    // the flight after tick st_t
    st: BulletState,
    st_t: usize,
    loop_from: usize,
    loop_length: usize,
    starts: Option<HashMap<[u64; 4], usize>>,
    free: bool,
    // the flight after ticks k * BULLET_CHECKPOINT (clockwork.ts CrazyBullet.checkpoints)
    checkpoints: Vec<BulletState>,
}

impl Bullet {
    #[allow(clippy::too_many_arguments)]
    pub fn new(layer: f64, number: f64, x0: f64, y0: f64, dir_x0: f64, dir_y0: f64, bouncing: f64, curvature: f64, speed: f64, explosive: bool) -> Bullet {
        let st = BulletState { x: x0, y: y0, dx: dir_x0, dy: dir_y0, start_tick: 0.0 };
        let mut starts = HashMap::new();
        starts.insert(key(&st), 0);
        Bullet {
            layer,
            number,
            explosive,
            bouncing,
            curvature,
            speed,
            prev_x: Vec::new(),
            prev_y: Vec::new(),
            cur_x: Vec::new(),
            cur_y: Vec::new(),
            hit: Vec::new(),
            col_x: Vec::new(),
            col_y: Vec::new(),
            off: 1,
            st,
            st_t: 0,
            loop_from: 0,
            loop_length: 0,
            starts: Some(starts),
            free: false,
            checkpoints: vec![st],
        }
    }

    // How many ticks the bullet keeps now.
    pub fn kept(&self) -> usize {
        self.prev_x.len()
    }

    #[inline]
    fn fold(&self, t: usize) -> usize {
        if self.loop_length > 0 && t > self.loop_from + self.loop_length {
            self.loop_from + 1 + ((t - self.loop_from - 1) % self.loop_length)
        } else {
            t
        }
    }

    // CrazyBullet.rowOf
    pub fn row_of(&mut self, map: &Map, server_tick: f64) -> usize {
        let mut t = self.fold(server_tick as usize);
        if !self.free && t >= self.off + self.prev_x.len() {
            self.fill(map, t.min(BULLET_LOOP_CAP));
            t = self.fold(t);
            if self.loop_length == 0 && t > BULLET_LOOP_CAP {
                self.free = true;
            }
        }
        if self.free {
            if t < self.off || t > self.off + self.prev_x.len() + 2 * BULLET_SLACK - 1 {
                self.seek(map, t.saturating_sub(BULLET_SLACK).max(1));
            }
            if t >= self.off + self.prev_x.len() {
                self.fill(map, t);
            }
            let n = self.prev_x.len();
            if n > 4 * BULLET_SLACK && t == self.off + n - 1 {
                let drop = n - BULLET_SLACK;
                self.prev_x.drain(..drop);
                self.prev_y.drain(..drop);
                self.cur_x.drain(..drop);
                self.cur_y.drain(..drop);
                self.hit.drain(..drop);
                self.col_x.drain(..drop);
                self.col_y.drain(..drop);
                self.off += drop;
            }
        }
        t - self.off
    }

    // CrazyBullet.seek
    fn seek(&mut self, map: &Map, t0: usize) {
        let k = ((t0 - 1) / BULLET_CHECKPOINT).min(self.checkpoints.len() - 1);
        if self.st_t >= t0 || self.st_t < k * BULLET_CHECKPOINT {
            self.st = self.checkpoints[k];
            self.st_t = k * BULLET_CHECKPOINT;
        }
        while self.st_t + 1 < t0 {
            self.tick(map, false);
        }
        self.off = t0;
        self.prev_x.clear();
        self.prev_y.clear();
        self.cur_x.clear();
        self.cur_y.clear();
        self.hit.clear();
        self.col_x.clear();
        self.col_y.clear();
    }

    // CrazyBullet.fill
    fn fill(&mut self, map: &Map, up_to: usize) {
        while self.off + self.prev_x.len() <= up_to {
            if self.tick(map, true) {
                return;
            }
        }
    }

    // CrazyBullet.tick: tick st_t + 1, kept when `keep_it`; true when it closed a loop.
    fn tick(&mut self, map: &Map, keep_it: bool) -> bool {
        let t = self.st_t + 1;
        let tf = t as f64;
        let s = self.st;
        let pt = f(f(tf - s.start_tick - 1.0) / SERVER_TICK_SPEED);
        let ct = f(f(tf - s.start_tick) / SERVER_TICK_SPEED);
        let (prx, pry) = calc_pos32(s.x, s.y, s.dx, s.dy, self.curvature, self.speed, pt);
        let (cux, cuy) = calc_pos32(s.x, s.y, s.dx, s.dy, self.curvature, self.speed, ct);
        let (collision, bx, by) = map.intersect_line32_before(prx, pry, cux, cuy);
        let collide = collision != 0;
        if keep_it {
            self.prev_x.push(prx);
            self.prev_y.push(pry);
            self.cur_x.push(cux);
            self.cur_y.push(cuy);
            self.hit.push((if collide { 1 } else { 0 }) | (if game_layer_clipped32(map, cux, cuy) { 2 } else { 0 }));
            // (ColPos, only an exploding bullet's is read: IntersectLine's collision sample, the same ray as above)
            if self.explosive {
                let h = map.intersect_line32(prx, pry, cux, cuy);
                self.col_x.push(h.x);
                self.col_y.push(h.y);
            } else {
                self.col_x.push(cux);
                self.col_y.push(cuy);
            }
        }
        let mut started = false;
        let st = &mut self.st;
        if collide && self.bouncing != 0.0 {
            st.start_tick = tf;
            st.x = f(bx + -f(st.dx * 4.0));
            st.y = f(by + -f(st.dy * 4.0));
            if self.bouncing == 1.0 {
                st.dx = -st.dx;
            } else if self.bouncing == 2.0 {
                st.dy = -st.dy;
            }
            if st.dx.abs() < f(1e-6) {
                st.dx = 0.0;
            }
            if st.dy.abs() < f(1e-6) {
                st.dy = 0.0;
            }
            st.x = f(st.x + st.dx);
            st.y = f(st.y + st.dy);
            started = true;
        }
        if map.has_tele {
            let ddx = f(prx - cux);
            let ddy = f(pry - cuy);
            let (ax, ay) = if len32(ddx, ddy) == 0.0 { (cux, cuy) } else { (prx, pry) };
            let nx = clamp((ax.trunc() / 32.0).trunc(), 0.0, (map.w - 1) as f64) as usize;
            let ny = clamp((ay.trunc() / 32.0).trunc(), 0.0, (map.h - 1) as f64) as usize;
            let idx = ny * map.w as usize + nx;
            // (sv_old_teleport_weapons: IsTeleport, the plain teleporter, instead of IsTeleportWeapon)
            let wtype = if map.old_tele_weapons { TILE_TELEIN } else { TILE_TELEINWEAPON };
            let z = if map.at(L_TELE_TYPE, idx) == wtype { map.at(L_TELE_NUMBER, idx) as usize } else { 0 };
            if z != 0 {
                if let Some((ox, oy)) = map.tele_out[z] {
                    st.x = f(ox);
                    st.y = f(oy);
                    st.start_tick = tf;
                    started = true;
                }
            }
        }
        self.st_t = t;
        if t % BULLET_CHECKPOINT == 0 && t / BULLET_CHECKPOINT == self.checkpoints.len() {
            self.checkpoints.push(self.st);
        }
        if started {
            if let Some(starts) = self.starts.as_mut() {
                let k = key(&self.st);
                if let Some(&before) = starts.get(&k) {
                    self.loop_from = before;
                    self.loop_length = t - before;
                    self.starts = None;
                    return true;
                }
                starts.insert(k, t);
            }
        }
        if t >= BULLET_LOOP_CAP {
            self.starts = None;
        }
        false
    }
}

// clockwork.ts Clockwork: the map's lights, bullets and draggers and the base.
pub struct Clock {
    pub lights: Vec<Light>,
    pub bullets: Vec<Bullet>,
    pub draggers: Vec<Dragger>,
    // clockwork.ts Clockwork.guns, in their order (Gun.index)
    pub guns: Vec<Gun>,
    // clockwork.ts Clockwork.pickupSliders: (the pickup's index in Map.pickups, its slider), in id order
    pub pickup_sliders: Vec<(usize, Slider)>,
    pub base: f64,
}

impl Clock {
    pub fn new() -> Clock {
        Clock { lights: Vec::new(), bullets: Vec::new(), draggers: Vec::new(), guns: Vec::new(), pickup_sliders: Vec::new(), base: 0.0 }
    }
}

impl Default for Clock {
    fn default() -> Self {
        Self::new()
    }
}

// clockwork.ts MoverState: a dragger's place after an eval and its m_Core.
#[derive(Clone, Copy)]
struct MoverState {
    x: f64,
    y: f64,
    core_x: f64,
    core_y: f64,
}

// clockwork.ts Slider: one thing that slides on a mover every 7th server tick (a dragger, a pickup), its place eval by eval in the same
// bounded tables as a light's.
pub struct Slider {
    pub steady: bool,
    x0: f64,
    y0: f64,
    off: usize,
    pos_x: Vec<f64>,
    pos_y: Vec<f64>,
    st: MoverState,
    st_e: usize,
    checkpoints: Vec<MoverState>,
}

impl Slider {
    pub fn new(x0: f64, y0: f64, steady: bool) -> Slider {
        let st = MoverState { x: x0, y: y0, core_x: 0.0, core_y: 0.0 };
        let mut d = Slider { steady, x0, y0, off: 0, pos_x: Vec::new(), pos_y: Vec::new(), st, st_e: 0, checkpoints: vec![st] };
        d.keep();
        d
    }
    // Slider.x / .y: its place after eval e.
    pub fn place(&mut self, map: &Map, e: usize) -> (f64, f64) {
        if self.steady {
            return (self.x0, self.y0);
        }
        let k = self.at(map, e);
        (self.pos_x[k], self.pos_y[k])
    }

    // How many evals it keeps now.
    pub fn kept(&self) -> usize {
        self.pos_x.len()
    }

    // Slider.at (Light.at's tables of the place alone)
    fn at(&mut self, map: &Map, e: usize) -> usize {
        let n = self.pos_x.len();
        if e < self.off || e > self.off + n - 1 + 2 * LIGHT_SLACK {
            self.seek(map, e.saturating_sub(LIGHT_SLACK));
        }
        while self.off + self.pos_x.len() <= e {
            self.advance(map);
            self.keep();
        }
        let n = self.pos_x.len();
        if n > 4 * LIGHT_SLACK && e == self.off + n - 1 {
            let drop = n - LIGHT_SLACK;
            self.pos_x.drain(..drop);
            self.pos_y.drain(..drop);
            self.off += drop;
        }
        e - self.off
    }

    fn seek(&mut self, map: &Map, e0: usize) {
        let k = (e0 / LIGHT_CHECKPOINT).min(self.checkpoints.len() - 1);
        if self.st_e > e0 || self.st_e < k * LIGHT_CHECKPOINT {
            self.st = self.checkpoints[k];
            self.st_e = k * LIGHT_CHECKPOINT;
        }
        while self.st_e < e0 {
            self.advance(map);
        }
        self.off = e0;
        self.pos_x.clear();
        self.pos_y.clear();
        self.keep();
    }

    fn keep(&mut self) {
        self.pos_x.push(self.st.x);
        self.pos_y.push(self.st.y);
    }

    // Slider.advance: `MoverSpeed(m_Pos.x, m_Pos.y, &m_Core); m_Pos += m_Core;`
    fn advance(&mut self, map: &Map) {
        let s = &mut self.st;
        if let Some((mx, my)) = mover_at(map, s.x, s.y) {
            s.core_x = mx;
            s.core_y = my;
        }
        s.x = f(s.x + s.core_x);
        s.y = f(s.y + s.core_y);
        self.st_e += 1;
        if self.st_e % LIGHT_CHECKPOINT == 0 && self.st_e / LIGHT_CHECKPOINT == self.checkpoints.len() {
            self.checkpoints.push(self.st);
        }
    }
}


// clockwork.ts Dragger: one dragger as the TS parsed it, in the map's order: its slider, layer, number, strength and wall rule, and its
// rank (Dragger.rank: its place among the draggers and the plasma turrets in the order the server made them).
pub struct Dragger {
    pub layer: f64,
    pub number: f64,
    pub strength: f64,
    pub ignore_walls: bool,
    pub rank: f64,
    pub slider: Slider,
}

impl Dragger {
    #[allow(clippy::too_many_arguments)]
    pub fn new(layer: f64, number: f64, x0: f64, y0: f64, strength: f64, ignore_walls: bool, steady: bool, rank: f64) -> Dragger {
        Dragger { layer, number, strength, ignore_walls, rank, slider: Slider::new(x0, y0, steady) }
    }

    #[inline]
    pub fn place(&mut self, map: &Map, e: usize) -> (f64, f64) {
        self.slider.place(map, e)
    }
}

// clockwork.ts Gun: one plasma turret as the TS parsed it, in the map's order (Gun.index): its slider, layer, number, kind and rank.
pub struct Gun {
    pub layer: f64,
    pub number: f64,
    pub freeze: bool,
    pub explosive: bool,
    pub rank: f64,
    pub slider: Slider,
}

impl Gun {
    #[allow(clippy::too_many_arguments)]
    pub fn new(layer: f64, number: f64, x0: f64, y0: f64, freeze: bool, explosive: bool, rank: f64, steady: bool) -> Gun {
        Gun { layer, number, freeze, explosive, rank, slider: Slider::new(x0, y0, steady) }
    }

    #[inline]
    pub fn place(&mut self, map: &Map, e: usize) -> (f64, f64) {
        self.slider.place(map, e)
    }
}

// clockwork.ts draggerBlocked (CCollision::IntersectNoLaser, or IntersectNoLaserNoWalls for an NW dragger): a sample on the way in a
// no-laser tile of either layer, or (not NW) a game-layer solid or no-hook tile.
pub fn dragger_blocked(map: &Map, x0: f64, y0: f64, x1: f64, y1: f64, no_walls: bool) -> bool {
    let ddx = f(x0 - x1);
    let ddy = f(y0 - y1);
    let distance = len32(ddx, ddy);
    let steps = distance.ceil();
    let rx = f(x1 - x0);
    let ry = f(y1 - y0);
    let w = map.w as usize;
    let mut i = 0.0;
    while i < steps {
        let a = f(i / distance);
        let px = f(x0 + f(rx * a));
        let py = f(y0 + f(ry * a));
        let nx = clamp((round_to_int32(px) / 32.0).trunc(), 0.0, (map.w - 1) as f64) as usize;
        let ny = clamp((round_to_int32(py) / 32.0).trunc(), 0.0, (map.h - 1) as f64) as usize;
        let idx = ny * w + nx;
        if map.has_front && map.at(L_FRONT_INDEX, idx) == TILE_NOLASER {
            return true;
        }
        let t = map.tile(idx);
        if t == TILE_NOLASER || (!no_walls && (t == TILE_SOLID || t == TILE_NOHOOK)) {
            return true;
        }
        i += 1.0;
    }
    false
}
