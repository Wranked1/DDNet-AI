(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ADCARD = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const LAYOUTS = ["compact", "banner", "list", "promo"];
  const DEFAULT_LAYOUT = "promo";

  const ICONS = ["server", "users", "map", "clock", "star", "shield", "gamepad-2", "sparkles", "globe", "wifi", "shirt", "heart", "check", "palette"];
  const ACCENTS = ["green", "blue", "orange", "violet"];
  const STYLES = ["primary", "secondary"];
  const LIMITS = { lines: 4, line: 64, buttons: 3, button: 24, price: 24, badge: 8, promo: 24, css: 4096, cssRules: 40, cssDecls: 120, cssSelectors: 8 };

  const PARTS = ["card", "pic", "head", "title", "sub", "lines", "line", "icon", "btns", "btn", "badge", "deal", "price", "promo"];
  const STATES = ["hover", "focus-visible", "active"];

  const LEAF_ONLY = { opacity: ["btn", "promo"], transform: ["btn", "promo"] };

  const COLOR_NAMES = new Set(("transparent currentcolor black white gray grey silver red maroon orange gold yellow olive lime green teal cyan aqua blue navy purple " +
    "fuchsia magenta pink brown coral crimson indigo violet tomato salmon khaki beige ivory lavender turquoise orchid plum tan chocolate darkgreen darkblue " +
    "darkred darkorange lightgray lightgrey darkgray darkgrey whitesmoke skyblue steelblue royalblue seagreen mintcream limegreen springgreen deeppink hotpink " +
    "gainsboro slategray slategrey").split(" "));
  const COLOR_FNS = new Set(["rgb", "rgba", "hsl", "hsla"]);
  const GRADIENT_FNS = new Set(["linear-gradient", "radial-gradient", "repeating-linear-gradient", "repeating-radial-gradient"]);
  const TRANSFORM_FNS = new Set(["scale", "rotate", "translatex", "translatey"]);
  const GRADIENT_WORDS = new Set(["to", "left", "right", "top", "bottom", "center", "circle", "ellipse", "at", "closest-side", "closest-corner", "farthest-side", "farthest-corner"]);
  const FONTS = { unbounded: "Unbounded", "golos text": "Golos Text", "jetbrains mono": "JetBrains Mono", "sans-serif": "sans-serif", monospace: "monospace", "system-ui": "system-ui" };
  const BORDER_STYLES = new Set(["none", "solid", "dashed", "dotted", "double"]);
  const TRANSITION_WORDS = new Set(["all", "color", "background", "background-color", "border-color", "box-shadow", "transform", "opacity", "ease", "linear", "ease-in", "ease-out", "ease-in-out"]);

  class CssError extends Error {}
  const fail = (msg) => {
    throw new CssError(msg);
  };

  const NUM_RE = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|%|deg|ms|s)?/y;
  const ID_RE = /[a-z][a-z0-9-]*/y;
  function lexValue(s) {
    let i = 0;
    const read = (depth) => {
      const out = [];
      for (;;) {
        while (i < s.length && /\s/.test(s[i])) i++;
        if (i >= s.length) {
          if (depth > 0) fail("a function is not closed with )");
          return out;
        }
        const c = s[i];
        if (c === ")") {
          if (depth === 0) fail("a ) with no function");
          i++;
          return out;
        }
        if (c === "," || c === "/") {
          out.push({ k: c });
          i++;
          continue;
        }
        if (c === "#") {
          const m = /#[0-9a-f]+/y;
          m.lastIndex = i;
          const r = m.exec(s);
          if (r === null || ![4, 5, 7, 9].includes(r[0].length) || /[a-z0-9-]/.test(s[i + r[0].length] || "")) fail(`"${s.slice(i, i + 12)}" is not a colour`);
          out.push({ k: "hash", raw: r[0] });
          i += r[0].length;
          continue;
        }
        if (/[0-9.+-]/.test(c)) {
          NUM_RE.lastIndex = i;
          const r = NUM_RE.exec(s);
          if (r === null || /[a-z0-9.%-]/.test(s[i + r[0].length] || "")) fail(`"${s.slice(i, i + 12)}" is not a number with a unit (px, em, rem, %, deg, ms, s)`);
          const unit = /(px|em|rem|%|deg|ms|s)$/.exec(r[0]);

          if (unit && unit[1] === "em") fail(`"${r[0]}": em is not allowed (it multiplies through nested parts); use px or rem`);
          out.push({ k: "num", n: parseFloat(r[0]), u: unit ? unit[1] : "", raw: r[0] });
          i += r[0].length;
          continue;
        }
        if (/[a-z]/.test(c)) {
          ID_RE.lastIndex = i;
          const r = ID_RE.exec(s);
          i += r[0].length;
          if (s[i] === "(") {
            const name = r[0];
            if (!COLOR_FNS.has(name) && !GRADIENT_FNS.has(name) && !TRANSFORM_FNS.has(name)) fail(`the function ${name}() is not allowed`);
            if (depth >= 2) fail("functions nest two deep at most");
            i++;
            out.push({ k: "fn", name, args: read(depth + 1) });
          } else {
            out.push({ k: "id", raw: r[0] });
          }
          continue;
        }
        fail(`"${c}" is not allowed in a value`);
      }
    };
    return read(0);
  }

  const ser = (toks) => {
    let out = "";
    for (const t of toks) {
      if (t.k === ",") out += ",";
      else if (t.k === "/") out += " /";
      else {
        const s = t.k === "fn" ? `${t.name}(${ser(t.args)})` : t.raw;
        out += out === "" || out.endsWith("(") ? s : ` ${s}`;
      }
    }
    return out;
  };
  const groups = (toks) => {
    const out = [[]];
    for (const t of toks) {
      if (t.k === ",") out.push([]);
      else out[out.length - 1].push(t);
    }
    return out;
  };
  const isColor = (t) => {
    if (t.k === "hash") return true;
    if (t.k === "id") return COLOR_NAMES.has(t.raw);
    if (t.k !== "fn" || !COLOR_FNS.has(t.name)) return false;
    const nums = t.args.filter((a) => a.k === "num");
    if (nums.length < 3 || nums.length > 4) return false;
    return t.args.every((a) => a.k === "," || a.k === "/" || (a.k === "num" && (a.u === "" || a.u === "%" || a.u === "deg") && Math.abs(a.n) <= 360));
  };

  const isLen = (t, lo, hi, pct) => {
    if (t.k !== "num") return false;
    if (t.u === "" && t.n === 0) return lo <= 0 && hi >= 0;
    if (t.u === "px") return t.n >= lo && t.n <= hi;
    if (t.u === "rem") return t.n * 16 >= lo && t.n * 16 <= hi;
    if (t.u === "%" && pct) return t.n >= pct[0] && t.n <= pct[1];
    return false;
  };
  const isTime = (t) => t.k === "num" && ((t.u === "ms" && t.n >= 0 && t.n <= 500) || (t.u === "s" && t.n >= 0 && t.n <= 0.5));
  const isWord = (set) => (t) => t.k === "id" && set.has(t.raw);
  const one = (pred) => (toks) => toks.length === 1 && pred(toks[0]);
  const upTo = (n, pred) => (toks) => toks.length >= 1 && toks.length <= n && toks.every(pred);

  const color = one(isColor);
  const gradient = (t) => t.k === "fn" && GRADIENT_FNS.has(t.name) && t.args.length <= 40 &&
    t.args.every((a) => a.k === "," || isColor(a) || isWord(GRADIENT_WORDS)(a) || (a.k === "num" && ["", "%", "deg", "px"].includes(a.u) && Math.abs(a.n) <= 2000));
  const background = (toks) => {
    if (toks.length === 1 && toks[0].k === "id" && toks[0].raw === "none") return true;
    const g = groups(toks);
    return g.length <= 4 && g.every((x) => x.length === 1 && (isColor(x[0]) || gradient(x[0])));
  };
  const border = (toks) => {
    if (toks.length < 1 || toks.length > 3) return false;
    let w = 0;
    let st = 0;
    let c = 0;
    for (const t of toks) {
      if (isLen(t, 0, 8)) w++;
      else if (isWord(BORDER_STYLES)(t)) st++;
      else if (isColor(t)) c++;
      else return false;
    }
    return w <= 1 && st <= 1 && c <= 1;
  };
  const shadow = (maxGroups, lens, offset, blur, spread, inset) => (toks) => {
    if (toks.length === 1 && toks[0].k === "id" && toks[0].raw === "none") return true;
    const g = groups(toks);
    if (g.length > maxGroups) return false;
    return g.every((x) => {
      const ls = x.filter((t) => t.k === "num");
      const cs = x.filter((t) => t.k !== "num");
      if (ls.length < 2 || ls.length > lens) return false;
      const [ox, oy, b, sp] = ls;
      if (!isLen(ox, -offset, offset) || !isLen(oy, -offset, offset)) return false;
      if (b !== undefined && !isLen(b, 0, blur)) return false;
      if (sp !== undefined && !isLen(sp, -spread, spread)) return false;
      const ins = cs.filter((t) => t.k === "id" && t.raw === "inset");
      if (ins.length > (inset ? 1 : 0)) return false;
      const rest = cs.filter((t) => !(t.k === "id" && t.raw === "inset"));
      return rest.length <= 1 && rest.every(isColor);
    });
  };
  const transform = (toks) => {
    if (toks.length === 1 && toks[0].k === "id" && toks[0].raw === "none") return true;
    return toks.length <= 3 && toks.every((t) => {
      if (t.k !== "fn" || !TRANSFORM_FNS.has(t.name)) return false;
      const a = t.args.filter((x) => x.k !== ",");
      if (t.name === "scale") return a.length >= 1 && a.length <= 2 && a.every((x) => x.k === "num" && x.u === "" && x.n >= 0.9 && x.n <= 1.1);
      if (t.name === "rotate") return a.length === 1 && a[0].k === "num" && (a[0].u === "deg" || (a[0].u === "" && a[0].n === 0)) && Math.abs(a[0].n) <= 6;
      return a.length === 1 && isLen(a[0], -6, 6);
    });
  };
  const transition = (toks) => {
    const g = groups(toks);
    return g.length <= 3 && g.every((x) => x.length >= 1 && x.length <= 4 && x.every((t) => isWord(TRANSITION_WORDS)(t) || isTime(t)));
  };
  const words = (...w) => one(isWord(new Set(w)));
  const lens = (n, lo, hi, pct) => upTo(n, (t) => isLen(t, lo, hi, pct));

  const PROPS = {
    color,
    "background-color": color,
    "border-color": upTo(4, isColor),
    "border-top-color": color, "border-right-color": color, "border-bottom-color": color, "border-left-color": color,
    "text-decoration-color": color,
    background,
    "background-image": background,
    "background-size": (t) => (t.length === 1 && isWord(new Set(["auto", "cover", "contain"]))(t[0])) || lens(2, 0, 2000, [0, 400])(t),
    "background-position": upTo(2, (t) => isWord(new Set(["left", "right", "top", "bottom", "center"]))(t) || isLen(t, -2000, 2000, [-100, 200])),
    "background-repeat": words("repeat", "no-repeat", "repeat-x", "repeat-y"),
    border, "border-top": border, "border-right": border, "border-bottom": border, "border-left": border,
    "border-width": lens(4, 0, 8),
    "border-style": upTo(4, isWord(BORDER_STYLES)),
    "border-radius": lens(4, 0, 99, [0, 50]),
    "box-shadow": shadow(3, 4, 20, 40, 10, true),
    "text-shadow": shadow(3, 3, 10, 20, 0, false),
    padding: lens(4, 0, 40), "padding-top": lens(1, 0, 40), "padding-right": lens(1, 0, 40), "padding-bottom": lens(1, 0, 40), "padding-left": lens(1, 0, 40),
    margin: lens(4, -16, 32), "margin-top": lens(1, -16, 32), "margin-right": lens(1, -16, 32), "margin-bottom": lens(1, -16, 32), "margin-left": lens(1, -16, 32),
    gap: lens(2, 0, 32), "row-gap": lens(1, 0, 32), "column-gap": lens(1, 0, 32),
    "font-family": null,
    "font-size": lens(1, 10, 28),
    "font-weight": words("normal", "bold", "400", "500", "600", "700", "800"),
    "font-style": words("normal", "italic"),
    "line-height": one((t) => (t.k === "id" && t.raw === "normal") || (t.k === "num" && t.u === "" && t.n >= 1 && t.n <= 2) || isLen(t, 12, 36)),
    "letter-spacing": one((t) => (t.k === "id" && t.raw === "normal") || isLen(t, -1, 3)),
    "text-transform": words("none", "uppercase", "lowercase", "capitalize"),
    "text-decoration": words("none", "underline"),
    "text-decoration-line": words("none", "underline"),
    "text-align": words("left", "center", "right", "start", "end"),
    opacity: one((t) => t.k === "num" && t.u === "" && t.n >= 0.6 && t.n <= 1),
    transform,
    transition,
  };

  const asWord = (toks) => toks.map((t) => (t.k === "num" && t.u === "" && Number.isInteger(t.n) ? { k: "id", raw: t.raw } : t));

  function fontFamily(value) {
    const names = value.split(",").map((x) => x.trim().replace(/\s+/g, " "));
    if (names.length < 1 || names.length > 4) fail("font-family: one to four names");
    return names.map((n) => {
      if (!Object.prototype.hasOwnProperty.call(FONTS, n)) fail(`font-family: "${n}" is not one of the app's fonts (Unbounded, Golos Text, JetBrains Mono, sans-serif, monospace, system-ui)`);
      return FONTS[n];
    }).join(",");
  }

  const SEL_RE = new RegExp(`^(?:\\.(light|dark) +)?\\.(${PARTS.join("|")})(?:\\.(primary|secondary))?(?::(${STATES.join("|")}))?$`);
  function selector(raw) {
    const s = raw.trim().replace(/\s+/g, " ");
    const m = SEL_RE.exec(s);
    if (m === null) fail(`selector "${s.slice(0, 60)}": only the card's parts (.${PARTS.join(", .")}), maybe .light or .dark before, .primary or .secondary on .btn, :hover, :focus-visible or :active after`);
    if (m[3] !== undefined && m[2] !== "btn") fail(`selector "${s}": .primary and .secondary go on .btn only`);

    return { part: m[2], text: `${m[1] ? `.${m[1]} ` : ""}.${m[2]}${m[3] ? `.${m[3]}` : ""}${m[4] ? `:${m[4]}` : ""}` };
  }

  function sanitizeCss(input) {
    try {
      return { css: sanitize(input) };
    } catch (err) {
      if (err instanceof CssError) return { error: `css: ${err.message}` };
      throw err;
    }
  }
  function sanitize(input) {
    if (typeof input !== "string") fail("not a string");
    if (input.length > LIMITS.css) fail(`longer than ${LIMITS.css} characters`);
    for (let i = 0; i < input.length; i++) {
      const c = input.charCodeAt(i);
      if (c > 126 || (c < 32 && c !== 9 && c !== 10 && c !== 13)) fail(`character U+${c.toString(16).toUpperCase().padStart(4, "0")} at ${i}: plain ASCII only`);
    }
    const why = {
      "\\": "escapes (\\) are not allowed",
      '"': "strings are not allowed",
      "'": "strings are not allowed",
      "@": "at-rules (@import, @font-face, @media, @keyframes...) are not allowed",
      "!": "!important is not allowed",
    };
    const odd = /[\\"'@!<>[\]~|^$=&`?]/.exec(input);
    if (odd !== null) fail(why[odd[0]] || `"${odd[0]}" is not allowed (selectors name the card's parts only)`);

    let s = "";
    for (let i = 0; i < input.length; ) {
      if (input.startsWith("/*", i)) {
        const end = input.indexOf("*/", i + 2);
        if (end < 0) fail("a comment is not closed");
        s += " ";
        i = end + 2;
      } else {
        s += input[i];
        i++;
      }
    }
    s = s.toLowerCase();
    if (s.includes("*")) fail("* is not allowed");
    const out = [];
    let decls = 0;
    let i = 0;
    for (;;) {
      while (i < s.length && /\s/.test(s[i])) i++;
      if (i >= s.length) break;
      const open = s.indexOf("{", i);
      if (open < 0) fail(`text after the last rule: "${s.slice(i, i + 40).trim()}"`);
      const close = s.indexOf("}", open);
      if (close < 0) fail("a rule is not closed with }");
      const selText = s.slice(i, open);
      const body = s.slice(open + 1, close);
      if (selText.includes("}") || body.includes("{")) fail("braces do not match");
      if (out.length >= LIMITS.cssRules) fail(`more than ${LIMITS.cssRules} rules`);
      const n = out.length + 1;
      const sels = selText.split(",");
      if (sels.length > LIMITS.cssSelectors) fail(`rule ${n}: more than ${LIMITS.cssSelectors} selectors`);
      let selOut;
      let parts;
      try {
        const read = sels.map(selector);
        parts = read.map((x) => x.part);
        selOut = read.map((x) => x.text).join(",");
      } catch (err) {
        if (err instanceof CssError) fail(`rule ${n}: ${err.message}`);
        throw err;
      }
      const lines = [];
      for (const d of body.split(";")) {
        if (d.trim() === "") continue;
        if (++decls > LIMITS.cssDecls) fail(`more than ${LIMITS.cssDecls} declarations`);
        const colon = d.indexOf(":");
        if (colon < 0) fail(`rule ${n} (${selOut}): "${d.trim().slice(0, 40)}" has no ":"`);
        const prop = d.slice(0, colon).trim();
        const value = d.slice(colon + 1).trim();
        if (!/^[a-z-]+$/.test(prop) || !Object.prototype.hasOwnProperty.call(PROPS, prop)) fail(`rule ${n} (${selOut}): the property "${prop.slice(0, 40)}" is not allowed`);
        if (value === "") fail(`rule ${n} (${selOut}): ${prop} has no value`);
        if (Object.prototype.hasOwnProperty.call(LEAF_ONLY, prop) && !parts.every((p) => LEAF_ONLY[prop].includes(p))) {
          fail(`rule ${n} (${selOut}): ${prop} is allowed on .${LEAF_ONLY[prop].join(" and .")} only (on a part with parts inside it would multiply)`);
        }
        try {
          if (prop === "font-family") {
            if (!/^[a-z, -]+$/.test(value)) fail(`font-family: names only`);
            lines.push(`${prop}:${fontFamily(value)}`);
            continue;
          }
          let toks = lexValue(value);
          if (prop === "font-weight") toks = asWord(toks);
          if (toks.length === 0 || !PROPS[prop](toks)) fail(`${prop}: "${value.slice(0, 60)}" is not allowed (see the ranges in docs/ads.md)`);
          lines.push(`${prop}:${ser(toks)}`);
        } catch (err) {
          if (err instanceof CssError) fail(`rule ${n} (${selOut}): ${err.message.startsWith(prop) ? "" : `${prop}: `}${err.message}`);
          throw err;
        }
      }
      if (lines.length > 0) out.push(`${selOut}{${lines.join(";")}}`);
      i = close + 1;
    }
    return out.join("\n");
  }

  return { LAYOUTS, DEFAULT_LAYOUT, ICONS, ACCENTS, STYLES, LIMITS, PARTS, sanitizeCss };
});
