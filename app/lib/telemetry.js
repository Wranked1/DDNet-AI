"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const TELEMETRY_ORIGIN = "https://telemetry.aiddnet.workers.dev";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const PREF_KEYS = ["hotkey", "closeToTray", "notifications", "startScreen", "gpu", "autostart", "autostartSeconds", "showTestBrains", "openAtLogin", "lang", "theme"];

const SET_NEVER = new Set(["password", "proxy", "dummyProxy"]);
const AD_ID_RE = /^[A-Za-z0-9._-]{1,40}$/;

const SPOOL_MAX_FILES = 50;
const SPOOL_MAX_EVENTS = 200;

const AD_VIEW_EVERY_MS = 30 * 60_000;

const AD_LAYOUTS = ["compact", "banner", "list", "promo", "own"];
const AD_NTH = [1, 2, 3, 5, 10, 20, 50, 100, 999];
const nthOf = (views) => AD_NTH.find((b) => views <= b) ?? 999;

const AD_VIEWS_MAX = 200;
const OFF_WORDS = new Set(["0", "off", "false", "no"]);

const dirOf = (root) => path.join(root, "runs", "telemetry");
const spoolDirOf = (root) => path.join(dirOf(root), "spool");
const adSeenFile = (root) => path.join(dirOf(root), "ad-seen.json");
const adViewsFile = (root) => path.join(dirOf(root), "ad-views.json");

const hourOf = (ms) => Math.floor(ms / 3_600_000) * 60;

function isOffWord(v) {
  return v === false || v === 0 || (typeof v === "string" && OFF_WORDS.has(v.trim().toLowerCase()));
}

function settingsSayOff(settings) {
  return settings !== null && typeof settings === "object" && !Array.isArray(settings) && isOffWord(settings.telemetry);
}

function forcedOff({ env, argv, offline }) {
  if (offline) return "offline";
  if (Array.isArray(argv) && argv.includes("--no-telemetry")) return "flag";
  if (env && typeof env.DDNET_AI_TELEMETRY === "string" && OFF_WORDS.has(env.DDNET_AI_TELEMETRY.trim().toLowerCase())) return "env";
  return null;
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function readId(root) {
  try {
    const id = fs.readFileSync(path.join(dirOf(root), "id"), "utf8").trim().toLowerCase();
    return UUID_RE.test(id) ? id : null;
  } catch {
    return null;
  }
}

function resetId(root) {
  const id = crypto.randomUUID();
  writeAtomic(path.join(dirOf(root), "id"), `${id}\n`);
  dropSpool(root);
  return id;
}

function dropSpool(root) {
  fs.rmSync(spoolDirOf(root), { recursive: true, force: true });
  fs.rmSync(adSeenFile(root), { force: true });
  fs.rmSync(adViewsFile(root), { force: true });
  fs.rmSync(path.join(dirOf(root), "notice.json"), { force: true });
}

function stateFor({ root, settings, forced }) {
  const on = forced === null && !settingsSayOff(settings);
  return { on, forced, id: root === null ? null : readId(root) };
}

function createSpool({ root, enabled, now = () => Date.now() }) {
  let pending = [];
  const counts = new Map();
  const minute = () => hourOf(now());

  let adSeen = null;
  function seenMap() {
    if (adSeen !== null) return adSeen;
    adSeen = new Map();
    const r = root();
    if (r === null) return adSeen;
    try {
      const raw = JSON.parse(fs.readFileSync(adSeenFile(r), "utf8"));
      if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw)) if (AD_ID_RE.test(k) && Number.isFinite(v)) adSeen.set(k, v);
    } catch {

    }
    return adSeen;
  }

  function push(ev) {
    if (!enabled()) return;
    pending.push({ t: minute(), ...ev });
    if (pending.length > SPOOL_MAX_EVENTS) pending.shift();
  }

  function count(kind, a, b) {
    if (!enabled()) return;
    const key = `${kind}|${a}|${b ?? ""}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  function setting(key) {
    if (typeof key !== "string" || !/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(key) || SET_NEVER.has(key)) return;
    count("set", key);
  }

  let adViews = null;
  function viewsMap() {
    if (adViews !== null) return adViews;
    adViews = new Map();
    const r = root();
    if (r === null) return adViews;
    try {
      const raw = JSON.parse(fs.readFileSync(adViewsFile(r), "utf8"));
      if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw)) if (AD_ID_RE.test(k) && Number.isInteger(v) && v > 0) adViews.set(k, Math.min(v, 1_000_000));
    } catch {

    }
    return adViews;
  }

  function ad(act, adId, layout) {
    if (!["shown", "click", "promo"].includes(act) || !enabled()) return;
    const id = typeof adId === "string" && AD_ID_RE.test(adId) ? adId : "own";
    const lay = id === "own" ? "own" : AD_LAYOUTS.includes(layout) && layout !== "own" ? layout : "promo";
    const views = viewsMap();
    if (act === "shown") {
      const seen = seenMap();
      const t = now();
      const last = seen.get(id);
      if (last !== undefined && t - last < AD_VIEW_EVERY_MS && t >= last) return;
      seen.set(id, t);
      for (const [k, v] of seen) if (t - v >= AD_VIEW_EVERY_MS) seen.delete(k);

      const before = views.get(id) ?? 0;
      views.delete(id);
      views.set(id, before + 1);
      while (views.size > AD_VIEWS_MAX) views.delete(views.keys().next().value);
      const r = root();
      if (r !== null) {
        try {
          writeAtomic(adSeenFile(r), JSON.stringify(Object.fromEntries(seen)));
          writeAtomic(adViewsFile(r), JSON.stringify(Object.fromEntries(views)));
        } catch {

        }
      }
    }
    count("ad", act, `${id}|${lay}|${nthOf(Math.max(1, views.get(id) ?? 1))}`);
  }

  function error(err, fatal, src = "app") {
    if (!enabled()) return;
    const e = err instanceof Error ? err : null;
    push({
      k: "rawerr",
      src: src === "render" ? "render" : "app",
      fatal: fatal === true,
      name: e !== null && typeof e.name === "string" ? e.name.slice(0, 40) : "Error",
      message: (e !== null ? String(e.message) : String(err)).slice(0, 2000),
      stack: e !== null && typeof e.stack === "string" ? e.stack.slice(0, 8000) : "",
    });
  }

  function take() {
    const out = pending;
    pending = [];
    for (const [key, n] of counts) {
      const [kind, a, b] = key.split("|");
      if (kind === "set") out.push({ t: minute(), k: "set", src: "app", key: a, n });
      else if (kind === "ad") {
        const [, , , lay, nth] = key.split("|");
        out.push({ t: minute(), k: "ad", act: a, ad: b, lay, nth: Number(nth), n });
      }
    }
    counts.clear();
    return out;
  }

  function flush() {
    const r = root();
    if (r === null || !enabled()) {
      pending = [];
      counts.clear();
      return false;
    }
    const ev = take().slice(-SPOOL_MAX_EVENTS);
    if (ev.length === 0) return true;
    try {
      const dir = spoolDirOf(r);
      fs.mkdirSync(dir, { recursive: true });
      writeAtomic(path.join(dir, `app-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}.json`), JSON.stringify({ v: 1, ev }));
      const files = fs.readdirSync(dir).filter((n) => /^app-[0-9a-z-]+\.json$/.test(n)).sort();
      for (const old of files.slice(0, Math.max(0, files.length - SPOOL_MAX_FILES))) fs.rmSync(path.join(dir, old), { force: true });
      return true;
    } catch {
      return false;
    }
  }

  function drop() {
    pending = [];
    counts.clear();
    adSeen = null;
    adViews = null;
    const r = root();
    if (r !== null) {
      try {
        dropSpool(r);
      } catch {

      }
    }
  }

  return { push, setting, ad, error, flush, drop, take };
}

module.exports = { TELEMETRY_ORIGIN, PREF_KEYS, SET_NEVER, SPOOL_MAX_FILES, AD_VIEW_EVERY_MS, AD_LAYOUTS, AD_NTH, hourOf, settingsSayOff, forcedOff, readId, resetId, dropSpool, stateFor, createSpool };
