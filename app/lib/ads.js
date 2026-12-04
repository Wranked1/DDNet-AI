"use strict";

const ADCARD = require("../ui/adcard.js");

const ADS_URL = "https://raw.githubusercontent.com/Wranked1/DDNet-AI/ads/ad.json";

const MAX_BODY = 16 * 1024;
const MAX_IMAGE = 300 * 1024;
const MAX_W = 1600;
const MAX_H = 800;
const TIMEOUT_MS = 8000;
const EVERY_MS = 6 * 60 * 60 * 1000;
const WAIT_MS = 1500;
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ADS = 20;
const MAX_URL = 300;

const BAD_CHARS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

function text(v, max) {
  return typeof v === "string" && v.trim() !== "" && v.length <= max && !BAD_CHARS.test(v) ? v : null;
}

function localized(v, max) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const ru = text(v.ru, max);
  if (ru === null) return null;
  const out = { ru };
  if (v.en !== undefined) {
    const en = text(v.en, max);
    if (en === null) return null;
    out.en = en;
  }
  return out;
}

function httpsUrl(v) {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_URL || BAD_CHARS.test(v) || /\s/.test(v)) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.hostname === "" || u.username !== "" || u.password !== "") return null;
    return u.toString();
  } catch {
    return null;
  }
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

function dateMs(v, isUntil) {
  if (typeof v !== "string") return null;
  const dateOnly = DATE_ONLY.test(v);
  if (!dateOnly && !DATE_TIME.test(v)) return null;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return null;

  if (new Date(Date.UTC(+v.slice(0, 4), +v.slice(5, 7) - 1, +v.slice(8, 10))).toISOString().slice(0, 10) !== v.slice(0, 10)) return null;
  return dateOnly && isUntil ? ms + 86_400_000 : ms;
}

class Refused extends Error {}
const refuse = (where, what) => {
  throw new Refused(`${where}: ${what}`);
};
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const has = (o, k) => o[k] !== undefined;

function needLocalized(v, max, where) {
  const out = localized(v, max);
  if (out === null) refuse(where, `{"ru": text of 1-${max} characters, "en"?: the same} with no control or invisible characters`);
  return out;
}

function oneAd(a, where, dropped) {
  if (!isObj(a)) refuse(where, "not an object");
  if (typeof a.id !== "string" || !/^[0-9A-Za-z._-]{1,40}$/.test(a.id)) refuse(`${where}.id`, "1-40 characters of A-Z a-z 0-9 . _ -");
  const out = { id: a.id, title: needLocalized(a.title, 80, `${where}.title`) };
  if (has(a, "sub")) out.sub = needLocalized(a.sub, 120, `${where}.sub`);
  const link = httpsUrl(a.link);
  if (link === null) refuse(`${where}.link`, "not an https address of at most 300 characters without a user name or password");
  out.link = link;
  let from = null;
  let until = null;
  if (has(a, "from")) {
    from = dateMs(a.from, false);
    if (from === null) refuse(`${where}.from`, "not an ISO date (2027-03-01 or 2027-03-01T12:00:00Z)");
    out.from = a.from;
  }
  if (has(a, "until")) {
    until = dateMs(a.until, true);
    if (until === null) refuse(`${where}.until`, "not an ISO date (2027-03-01 or 2027-03-01T12:00:00Z)");
    out.until = a.until;
  }
  if (from !== null && until !== null && until <= from) refuse(`${where}.until`, "not after from");
  if (has(a, "image")) {
    const image = httpsUrl(a.image);
    if (image === null) refuse(`${where}.image`, "not an https address of at most 300 characters");
    out.image = image;
  }
  if (has(a, "advertiser")) {
    const advertiser = text(a.advertiser, 60);
    if (advertiser === null) refuse(`${where}.advertiser`, "text of 1-60 characters with no control or invisible characters");
    out.advertiser = advertiser;
  }
  if (has(a, "erid")) {
    if (typeof a.erid !== "string" || !/^[A-Za-z0-9]{1,40}$/.test(a.erid)) refuse(`${where}.erid`, "1-40 letters and digits");
    out.erid = a.erid;
  }

  const L = ADCARD.LIMITS;
  if (has(a, "layout")) {
    if (!ADCARD.LAYOUTS.includes(a.layout)) refuse(`${where}.layout`, `one of ${ADCARD.LAYOUTS.join(", ")}`);
    out.layout = a.layout;
  }
  if (has(a, "lines")) {
    if (!Array.isArray(a.lines) || a.lines.length > L.lines) refuse(`${where}.lines`, `a list of at most ${L.lines}`);
    out.lines = a.lines.map((l, i) => {
      const t = needLocalized(l, L.line, `${where}.lines[${i}]`);
      if (has(l, "icon") && !ADCARD.ICONS.includes(l.icon)) refuse(`${where}.lines[${i}].icon`, `one of ${ADCARD.ICONS.join(", ")}`);
      return has(l, "icon") ? { ...t, icon: l.icon } : t;
    });
  }
  if (has(a, "buttons")) {
    if (!Array.isArray(a.buttons) || a.buttons.length > L.buttons) refuse(`${where}.buttons`, `a list of at most ${L.buttons}`);
    out.buttons = a.buttons.map((b, i) => {
      const t = needLocalized(b, L.button, `${where}.buttons[${i}]`);
      const blink = httpsUrl(b.link);
      if (blink === null) refuse(`${where}.buttons[${i}].link`, "not an https address of at most 300 characters without a user name or password");
      if (has(b, "style") && !ADCARD.STYLES.includes(b.style)) refuse(`${where}.buttons[${i}].style`, "primary or secondary");
      return has(b, "style") ? { ...t, link: blink, style: b.style } : { ...t, link: blink };
    });
    if (out.buttons.filter((b) => b.style === "primary").length > 1) refuse(`${where}.buttons`, "at most one primary button");
  }
  if (has(a, "price")) out.price = needLocalized(a.price, L.price, `${where}.price`);
  if (has(a, "badge")) out.badge = needLocalized(a.badge, L.badge, `${where}.badge`);
  if (has(a, "promo")) {
    if (typeof a.promo !== "string" || !new RegExp(`^[A-Za-z0-9_-]{1,${L.promo}}$`).test(a.promo)) refuse(`${where}.promo`, `1-${L.promo} characters of A-Z a-z 0-9 _ -`);
    out.promo = a.promo;
  }
  if (has(a, "accent")) {
    if (!ADCARD.ACCENTS.includes(a.accent)) refuse(`${where}.accent`, `one of ${ADCARD.ACCENTS.join(", ")}`);
    out.accent = a.accent;
  }
  if (has(a, "css")) {
    const r = ADCARD.sanitizeCss(a.css);
    if (r.error !== undefined) dropped.push(`${where}.${r.error}`);
    else if (r.css !== "") out.css = r.css;
  }
  return out;
}

function explainAds(doc) {
  const dropped = [];
  try {
    if (!isObj(doc)) refuse("the file", "not a JSON object");
    if (doc.version !== 1) refuse("version", "must be 1");
    if (has(doc, "hidden") && typeof doc.hidden !== "boolean") refuse("hidden", "true or false");
    if (doc.hidden === true) return { doc: { version: 1, hidden: true, ads: [] }, error: "", dropped };
    if (!Array.isArray(doc.ads) || doc.ads.length > MAX_ADS) refuse("ads", `a list of at most ${MAX_ADS}`);
    const ads = doc.ads.map((a, i) => oneAd(a, `ads[${i}]`, dropped));
    return { doc: { version: 1, hidden: false, ads }, error: "", dropped };
  } catch (err) {
    if (err instanceof Refused) return { doc: null, error: err.message, dropped };
    throw err;
  }
}

function validateAds(doc) {
  return explainAds(doc).doc;
}

function parseAds(body) {
  return explainBody(body).doc;
}

function explainBody(body) {
  let s = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  if (s.length === 0) return { doc: null, error: "the file is empty", dropped: [] };
  if (s.length > MAX_BODY) return { doc: null, error: `the file is ${s.length} bytes, over ${MAX_BODY}`, dropped: [] };
  if (s.length >= 3 && s[0] === 0xef && s[1] === 0xbb && s[2] === 0xbf) s = s.subarray(3);
  let doc;
  try {
    doc = JSON.parse(s.toString("utf8"));
  } catch (err) {
    return { doc: null, error: `not JSON: ${err.message}`, dropped: [] };
  }
  return explainAds(doc);
}

function pickAd(doc, now, lang) {
  if (doc === null || typeof doc !== "object") return null;
  if (doc.hidden === true) return { hidden: true };
  for (const a of doc.ads) {
    if (a.from !== undefined && now < dateMs(a.from, false)) continue;
    if (a.until !== undefined && now >= dateMs(a.until, true)) continue;
    const en = lang === "en";
    const out = { id: a.id, title: (en && a.title.en) || a.title.ru, sub: a.sub ? (en && a.sub.en) || a.sub.ru : "", link: a.link };
    if (a.image !== undefined) out.image = a.image;
    if (a.advertiser !== undefined) out.advertiser = a.advertiser;
    if (a.erid !== undefined) out.erid = a.erid;

    const loc = (v) => (en && v.en) || v.ru;
    if (a.layout !== undefined) out.layout = a.layout;
    if (a.lines !== undefined) out.lines = a.lines.map((l) => ({ text: loc(l), icon: l.icon || "" }));
    if (a.buttons !== undefined) out.buttons = a.buttons.map((b) => ({ text: loc(b), link: b.link, style: b.style || "" }));
    for (const k of ["price", "badge"]) if (a[k] !== undefined) out[k] = loc(a[k]);
    for (const k of ["promo", "accent", "css"]) if (a[k] !== undefined) out[k] = a[k];
    return out;
  }
  return null;
}

function sanitizeCache(c) {
  if (c === null || typeof c !== "object" || !Number.isFinite(c.at)) return null;
  const doc = validateAds(c.doc);
  return doc === null ? null : { at: c.at, doc };
}

function cacheFresh(cache, now) {
  return cache !== null && typeof cache === "object" && cache.at <= now + DAY_MS && now - cache.at <= KEEP_MS;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const SIZE_OF = {
  "image/png": (b) => {
    if (b.length < 33 || !b.subarray(0, 8).equals(PNG_SIG) || b.subarray(12, 16).toString("latin1") !== "IHDR") return null;
    for (let pos = 8; pos + 8 <= b.length; ) {
      const kind = b.subarray(pos + 4, pos + 8).toString("latin1");
      if (kind === "acTL") return null;
      if (kind === "IDAT") break;
      pos += 12 + b.readUInt32BE(pos);
    }
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  },

  "image/gif": (b) => {
    if (b.length < 13 || !/^GIF8[79]a$/.test(b.subarray(0, 6).toString("latin1"))) return null;
    let w = b.readUInt16LE(6);
    let h = b.readUInt16LE(8);
    let pos = 13;
    if (b[10] & 0x80) pos += 3 * (2 << (b[10] & 7));
    let frames = 0;
    while (pos < b.length) {
      const kind = b[pos];
      if (kind === 0x3b) break;
      if (kind === 0x21) {

        pos += 2;
        while (pos < b.length && b[pos] !== 0) pos += 1 + b[pos];
        pos++;
      } else if (kind === 0x2c) {
        if (pos + 10 > b.length) return null;
        w = Math.max(w, b.readUInt16LE(pos + 1) + b.readUInt16LE(pos + 5));
        h = Math.max(h, b.readUInt16LE(pos + 3) + b.readUInt16LE(pos + 7));
        frames++;
        let next = pos + 10;
        if (b[pos + 9] & 0x80) next += 3 * (2 << (b[pos + 9] & 7));
        next++;
        while (next < b.length && b[next] !== 0) next += 1 + b[next];
        pos = next + 1;
      } else {
        return null;
      }
    }
    return frames === 0 ? null : { w, h };
  },
  "image/webp": (b) => {
    if (b.length < 30 || b.subarray(0, 4).toString("latin1") !== "RIFF" || b.subarray(8, 12).toString("latin1") !== "WEBP") return null;
    const kind = b.subarray(12, 16).toString("latin1");
    if (kind === "VP8 ") {
      if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
      return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    }
    if (kind === "VP8L") {
      if (b[20] !== 0x2f) return null;
      return { w: 1 + (b[21] | ((b[22] & 0x3f) << 8)), h: 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0f) << 10)) };
    }
    if (kind === "VP8X") {
      if ((b[20] & 0x02) !== 0) return null;
      return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    }
    return null;
  },
  "image/jpeg": (b) => {
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return null;
    let pos = 2;
    while (pos + 4 <= b.length) {
      if (b[pos] !== 0xff) return null;
      const m = b[pos + 1];
      if (m === 0xff) {
        pos++;
        continue;
      }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) {
        pos += 2;
        continue;
      }

      if (m === 0x00 || m === 0xd9 || m === 0xda) return null;

      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        if (pos + 9 > b.length) return null;
        return { h: b.readUInt16BE(pos + 5), w: b.readUInt16BE(pos + 7) };
      }
      pos += 2 + b.readUInt16BE(pos + 2);
    }
    return null;
  },
};

function imageDataUrl(contentType, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_IMAGE) return null;
  const type = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(SIZE_OF, type)) return null;
  let size = null;
  try {
    size = SIZE_OF[type](bytes);
  } catch {
    size = null;
  }
  if (size === null || size.w < 1 || size.h < 1 || size.w > MAX_W || size.h > MAX_H) return null;
  return `data:${type};base64,${bytes.toString("base64")}`;
}

async function readCapped(res, cap) {
  const declared = Number(res.headers && res.headers.get ? res.headers.get("content-length") : NaN);
  if (Number.isFinite(declared) && declared > cap) throw new Error("too big");
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > cap) {
        try {
          await reader.cancel();
        } catch {

        }
        throw new Error("too big");
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > cap) throw new Error("too big");
  return buf;
}

function within(promise, ms) {
  if (!Number.isFinite(ms)) return promise.then((value) => ({ value }));
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ late: true }), Math.max(0, ms));
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise.then((value) => ({ value })), late]).finally(() => clearTimeout(timer));
}

function createAdService({ fetch, url = ADS_URL, userAgent, offline = () => false, now = () => Date.now(), load, save, timeoutMs = TIMEOUT_MS }) {
  let lastTry = 0;
  let inFlight = null;

  const pictures = new Map();
  const flights = new Map();
  let base = "";
  try {
    base = new URL(".", url).href;
  } catch {
    base = "";
  }

  const opts = (accept) => ({ signal: AbortSignal.timeout(timeoutMs), redirect: "error", headers: { "user-agent": userAgent, accept } });

  async function fetchFile() {
    const res = await fetch(url, opts("application/json"));
    if (res.status === 404) {

      save(null);
      throw new Error("HTTP 404");
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const doc = parseAds(await readCapped(res, MAX_BODY));
    if (doc === null) throw new Error("bad file");
    save({ at: now(), doc });
  }

  function refresh(force) {
    if (offline() || !url) return Promise.resolve(false);
    if (inFlight !== null) return inFlight;
    if (!force && lastTry !== 0 && now() - lastTry < EVERY_MS) return Promise.resolve(false);
    lastTry = now();
    inFlight = fetchFile().then(
      () => true,
      () => false,
    ).finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function fetchPicture(address) {
    let data = null;
    try {
      const res = await fetch(address, opts("image/png,image/jpeg,image/webp,image/gif"));
      if (res.ok) data = imageDataUrl(res.headers.get("content-type"), await readCapped(res, MAX_IMAGE));
    } catch {

    }
    if (pictures.size >= 8) pictures.clear();
    pictures.set(address, { at: now(), data });
    return data;
  }

  async function current(lang, waitMs = Infinity) {
    const cache = load();
    const ad = pickAd(cacheFresh(cache, now()) ? cache.doc : null, now(), lang);
    if (ad === null || ad.hidden === true || ad.image === undefined) return ad;

    if (ad.layout === "compact" || ad.layout === "list") {
      delete ad.image;
      return ad;
    }
    const address = ad.image;
    delete ad.image;
    if (offline() || base === "" || !address.startsWith(base)) return ad;
    const known = pictures.get(address);
    if (known !== undefined && (known.data !== null || now() - known.at < EVERY_MS)) {
      if (known.data !== null) ad.image = known.data;
      return ad;
    }

    if (!flights.has(address)) flights.set(address, fetchPicture(address).finally(() => flights.delete(address)));
    const got = await within(flights.get(address), waitMs);
    if (got.late === true) ad.imagePending = true;
    else if (got.value !== null) ad.image = got.value;
    return ad;
  }

  async function get(lang, waitMs = WAIT_MS) {
    const t0 = Date.now();
    await within(refresh(false), waitMs);
    return current(lang, waitMs - (Date.now() - t0));
  }

  return { refresh, current, get };
}

module.exports = { ADS_URL, MAX_BODY, MAX_IMAGE, MAX_W, MAX_H, EVERY_MS, KEEP_MS, validateAds, explainAds, parseAds, explainBody, pickAd, sanitizeCache, cacheFresh, imageDataUrl, readCapped, createAdService };
