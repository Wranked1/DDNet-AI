// The JavaScript number semantics the TypeScript core (src/core) relies on, so that this port computes the very same doubles.
//
// Every number of the TS core is an IEEE double, and the float physics (src/core/float.ts, on in the duo solver) rounds an
// operation to 32 bits with Math.fround where the C++ has a float. This port keeps every number as an f64 too and rounds with
// `f` exactly where the TS calls Math.fround, so each expression is the same sequence of IEEE operations: same result, same
// -0, a NaN where the TS has one (its payload bits may differ; a NaN used as a map index is clamped here, where the TS reads
// undefined: a NaN position, which no quantized state has, is not followed exactly). Rust does not contract a * b + c into a fused
// multiply-add and has no fast-math, so the order and the roundings written here are the ones executed.
//
// The transcendental functions (atan2, pow, atan, cos, sin, asin, log) are NOT computed here: their last bit depends on the
// library (V8 has its own implementations), so the WebAssembly module imports them from the JS engine that runs the TS core
// (module "env"). A native build (the unit tests) uses Rust's own, which is fine for tests that do not compare with V8.

#[cfg(target_arch = "wasm32")]
mod imports {
    #[link(wasm_import_module = "env")]
    extern "C" {
        pub fn js_atan2(y: f64, x: f64) -> f64;
        pub fn js_pow(x: f64, y: f64) -> f64;
        pub fn js_atan(x: f64) -> f64;
        pub fn js_cos(x: f64) -> f64;
        pub fn js_sin(x: f64) -> f64;
        pub fn js_asin(x: f64) -> f64;
        pub fn js_log(x: f64) -> f64;
    }
}

#[cfg(target_arch = "wasm32")]
#[inline]
pub fn atan2(y: f64, x: f64) -> f64 {
    unsafe { imports::js_atan2(y, x) }
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn pow(x: f64, y: f64) -> f64 {
    unsafe { imports::js_pow(x, y) }
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn atan(x: f64) -> f64 {
    unsafe { imports::js_atan(x) }
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn cos(x: f64) -> f64 {
    unsafe { imports::js_cos(x) }
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn sin(x: f64) -> f64 {
    unsafe { imports::js_sin(x) }
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn asin(x: f64) -> f64 {
    unsafe { imports::js_asin(x) }
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn log(x: f64) -> f64 {
    unsafe { imports::js_log(x) }
}

#[cfg(not(target_arch = "wasm32"))]
pub fn atan2(y: f64, x: f64) -> f64 {
    y.atan2(x)
}
#[cfg(not(target_arch = "wasm32"))]
pub fn pow(x: f64, y: f64) -> f64 {
    x.powf(y)
}
#[cfg(not(target_arch = "wasm32"))]
pub fn atan(x: f64) -> f64 {
    x.atan()
}
#[cfg(not(target_arch = "wasm32"))]
pub fn cos(x: f64) -> f64 {
    x.cos()
}
#[cfg(not(target_arch = "wasm32"))]
pub fn sin(x: f64) -> f64 {
    x.sin()
}
#[cfg(not(target_arch = "wasm32"))]
pub fn asin(x: f64) -> f64 {
    x.asin()
}
#[cfg(not(target_arch = "wasm32"))]
pub fn log(x: f64) -> f64 {
    x.ln()
}

// Math.fround: the nearest float (round to nearest, ties to even), back as a double.
#[inline(always)]
pub fn f(x: f64) -> f64 {
    x as f32 as f64
}

// Math.trunc.
#[inline(always)]
pub fn trunc(x: f64) -> f64 {
    x.trunc()
}

// ToInt32 (what `x | 0`, `x >> 5`, `x & 1` apply to a number): modulo 2^32 into the signed range, 0 for NaN and the infinities.
#[inline(always)]
pub fn to_int32(v: f64) -> i32 {
    if v >= -2147483648.0 && v < 2147483648.0 {
        return v as i32;
    }
    to_int32_slow(v)
}

#[inline(never)]
fn to_int32_slow(v: f64) -> i32 {
    if !v.is_finite() {
        return 0;
    }
    let t = v.trunc();
    let mut m = t % 4294967296.0;
    if m < 0.0 {
        m += 4294967296.0;
    }
    (m as u64 as u32) as i32
}

// ToUint32 (a store into a Uint32Array).
#[inline(always)]
pub fn to_uint32(v: f64) -> u32 {
    to_int32(v) as u32
}

// Math.min / Math.max of two numbers: NaN if either is NaN, and -0 below +0.
#[inline(always)]
pub fn js_min(a: f64, b: f64) -> f64 {
    if a < b {
        a
    } else if b < a {
        b
    } else if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == 0.0 && (a.is_sign_negative() || b.is_sign_negative()) {
        -0.0
    } else {
        a
    }
}

#[inline(always)]
pub fn js_max(a: f64, b: f64) -> f64 {
    if a > b {
        a
    } else if b > a {
        b
    } else if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == 0.0 && (a.is_sign_positive() || b.is_sign_positive()) {
        0.0
    } else {
        a
    }
}

// vmath.ts clamp: `if (val < min) return min; if (val > max) return max; return val;` (a NaN comes back as NaN).
#[inline(always)]
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

// vmath.ts roundToInt: `f > 0 ? Math.trunc(f + 0.5) : Math.trunc(f - 0.5)` (in doubles).
#[inline(always)]
pub fn round_to_int(x: f64) -> f64 {
    if x > 0.0 {
        (x + 0.5).trunc()
    } else {
        (x - 0.5).trunc()
    }
}

// vmath.ts roundToInt32: the sum in float.
#[inline(always)]
pub fn round_to_int32(x: f64) -> f64 {
    if x > 0.0 {
        f(f(x) + 0.5).trunc()
    } else {
        f(f(x) - 0.5).trunc()
    }
}

// characterCore.ts len32 / vmath.ts vlength32: `F(Math.sqrt(F(F(x * x) + F(y * y))))`.
#[inline(always)]
pub fn len32(x: f64, y: f64) -> f64 {
    f(f(f(x * x) + f(y * y)).sqrt())
}

// vmath.ts normalize32: the input made a float, `divisor = length(v)`, (0, 0) when it is 0, `l = 1.0f / divisor`, (v.x * l, v.y * l).
#[inline]
pub fn normalize32(x: f64, y: f64) -> (f64, f64) {
    let fx = f(x);
    let fy = f(y);
    let divisor = len32(fx, fy);
    if divisor == 0.0 {
        return (0.0, 0.0);
    }
    let l = f(1.0 / divisor);
    (f(fx * l), f(fy * l))
}

// collision.ts inRange (COORD_LIMIT 2^22 px).
pub const COORD_LIMIT: f64 = 4_194_304.0;
#[inline(always)]
pub fn in_range(v: f64) -> bool {
    v >= -COORD_LIMIT && v <= COORD_LIMIT
}

// A number used as an array index in the TS (`weapons[w]`, `zoneSets[zone]`): Some(i) when it is the integer i in 0 .. len.
#[inline(always)]
pub fn index_of(v: f64, len: usize) -> Option<usize> {
    if v >= 0.0 && v < len as f64 && v.trunc() == v {
        Some(v as usize)
    } else {
        None
    }
}

// `x ? a : b` / `if (x)` on a number: true unless 0, -0 or NaN.
#[inline(always)]
pub fn truthy(v: f64) -> bool {
    v != 0.0 && !v.is_nan()
}
