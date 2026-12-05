"use strict";

const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const LOGIC = require("../ui/logic.js");
const PROXY = require("./proxy.js");

const SETTINGS_FILE = "settings.json";
const BRAINS = ["planner", "bold", "scripted"];

const LIMITS = { name: LOGIC.LIMITS.name, clan: LOGIC.LIMITS.clan, skin: LOGIC.LIMITS.skin, password: 64, server: 255, proxy: 300 };

const SWITCH_KEYS = ["dummy", "lowCpu", "strong", "timing", "preinput", "humanlike", "edgeSkip", "keepSide", "hallRopeGate", "lagParity", "inputClock", "soloTour", "soloStart", "liveClock", "gores", "ddrace", "soloRace", "lan", "announce", "telemetry"];

const DEFAULTS = {

  server: "auto",
  name: "AI-Tee",
  clan: "",
  skin: "cammostripes",
  password: "",
  brain: "planner",
};

function settingsPath(root) {
  return path.join(root, SETTINGS_FILE);
}

function readSettings(root) {
  try {

    const raw = JSON.parse(fs.readFileSync(settingsPath(root), "utf8").replace(/^\uFEFF/, ""));
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    return raw;
  } catch {
    return null;
  }
}

function isConfigured(settings) {
  return settings !== null && typeof settings === "object" && Object.keys(settings).length > 0;
}

function parseServerAddress(text) {
  if (typeof text !== "string") return null;
  const t = text.trim();
  if (t === "" || t.length > LIMITS.server || /\s/.test(t)) return null;
  const v6 = /^\[([0-9A-Fa-f:.]+)\](?::(\d{1,5}))?$/.exec(t);
  if (v6 !== null) {
    if (!net.isIPv6(v6[1])) return null;
    const port = v6[2] === undefined ? 8303 : Number(v6[2]);
    if (port < 1 || port > 65535) return null;
    try {
      return { host: `[${new URL(`http://[${v6[1]}]/`).hostname.slice(1, -1)}]`, port };
    } catch {
      return null;
    }
  }
  const at = t.lastIndexOf(":");
  if (at <= 0) return /^[A-Za-z0-9.\-]+$/.test(t) ? { host: t, port: 8303 } : null;
  const host = t.slice(0, at);
  const portText = t.slice(at + 1);
  if (!/^\d{1,5}$/.test(portText)) return null;
  const port = Number(portText);
  if (port < 1 || port > 65535) return null;
  if (!/^[A-Za-z0-9.\-]+$/.test(host)) return null;
  return { host, port };
}

function validateSetup(input) {
  const errors = {};
  const src = input !== null && typeof input === "object" ? input : {};
  const str = (k) => (typeof src[k] === "string" ? src[k] : "");
  const typed = str("server").trim();
  const server = /^(auto|авто)?$/i.test(typed) ? "auto" : typed;
  if (server !== "auto" && parseServerAddress(server) === null) errors.server = net.isIPv6(server) ? "IPv6-адрес пишется в квадратных скобках: [2001:db8::1]:8303" : "Нужен адрес вида 1.2.3.4:8303";
  const name = str("name").trim();
  if (name === "") errors.name = "Ник не может быть пустым";
  else if (!LOGIC.checkNick(name).ok) errors.name = `Не длиннее ${LIMITS.name} байт`;
  const clan = str("clan").trim();
  if (!LOGIC.checkClan(clan).ok) errors.clan = `Не длиннее ${LIMITS.clan} байт`;
  const skin = str("skin").trim() || DEFAULTS.skin;
  if (!LOGIC.checkSkin(skin).ok) errors.skin = LOGIC.byteLength(skin) > LIMITS.skin ? `Не длиннее ${LIMITS.skin} байт` : "Такое имя скина DDNet не принимает";

  const password = typeof src.password === "string" ? src.password : undefined;
  if (password !== undefined && password.length > LIMITS.password) errors.password = "Слишком длинный пароль";
  const brain = str("brain") || DEFAULTS.brain;
  if (!BRAINS.includes(brain)) errors.brain = "Неизвестный мозг";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const value = { server, name, clan, skin, brain };
  if (password !== undefined) value.password = password;

  if (src.dummy !== undefined) value.dummy = src.dummy === true || src.dummy === "on" ? "on" : "off";
  if (typeof src.dummyName === "string") {
    const dn = src.dummyName.trim();
    if (LOGIC.byteLength(dn) > LIMITS.name) errors.dummyName = `Не длиннее ${LIMITS.name} байт`;
    else if (dn !== "" && dn === name) errors.dummyName = "Ник второго бота должен отличаться";
    else value.dummyName = dn;
  }

  if (typeof src.dummyClan === "string") {
    const dc = src.dummyClan.trim();
    if (LOGIC.byteLength(dc) > LIMITS.clan) errors.dummyClan = `Не длиннее ${LIMITS.clan} байт`;
    else value.dummyClan = dc;
  }
  if (typeof src.dummySkin === "string") {
    const ds = src.dummySkin.trim();
    if (!LOGIC.checkSkin(ds).ok) errors.dummySkin = LOGIC.byteLength(ds) > LIMITS.skin ? `Не длиннее ${LIMITS.skin} байт` : "Такое имя скина DDNet не принимает";
    else value.dummySkin = ds;
  }

  for (const [k, dash] of [["proxy", false], ["dummyProxy", true]]) {
    if (typeof src[k] !== "string") continue;
    const text = src[k].trim();
    if (text.length > LIMITS.proxy) errors[k] = "Слишком длинный адрес прокси";
    else if (text !== "") {
      const r = PROXY.parseProxyText(text, dash);
      if (r.ok) value[k] = text;
      else errors[k] = r.error;
    } else value[k] = "";
  }

  if (src.lowCpu !== undefined) value.lowCpu = src.lowCpu === true || src.lowCpu === "on" ? "on" : "off";

  if (src.strong !== undefined) value.strong = (src.strong === true || src.strong === "on") && value.lowCpu !== "on" ? "on" : "off";

  for (const k of ["timing", "preinput", "humanlike", "edgeSkip", "keepSide", "hallRopeGate", "lagParity", "inputClock", "soloTour", "soloStart", "liveClock", "ddrace", "soloRace", "lan", "announce", "telemetry"]) if (src[k] !== undefined) value[k] = src[k] === true || src[k] === "on" ? "on" : "off";

  if (src.gores !== undefined) value.goresMode = src.gores === true || src.gores === "on" ? "on" : "off";
  if (src.pathfind !== undefined) value.pathfind = ["on", "table", "off", "all"].includes(src.pathfind) ? src.pathfind : src.pathfind === true ? "on" : "off";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value };
}

function writeSettings(root, value) {
  const cur = readSettings(root) ?? {};
  const out = {};
  for (const k of ["server", "name", "clan", "skin", "password", "brain"]) {
    if (value[k] !== undefined) out[k] = value[k];
    else if (cur[k] !== undefined) out[k] = cur[k];

    else out[k] = DEFAULTS[k];
  }
  for (const [k, v] of Object.entries(cur)) if (!(k in out)) out[k] = v;
  for (const k of [...SWITCH_KEYS, "dummyName", "dummyClan", "dummySkin", "pathfind", "proxy", "dummyProxy", "goresMode"]) if (value[k] !== undefined) out[k] = value[k];
  const file = settingsPath(root);
  const tmp = file + ".tmp";

  const fd = fs.openSync(tmp, "w", 0o600);
  try {
    if (process.platform !== "win32") {
      try {
        fs.fchmodSync(fd, 0o600);
      } catch {

      }
    }

    fs.writeFileSync(fd, JSON.stringify(out, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  return out;
}

function sameServer(a, b) {
  if (typeof a === "string" && typeof b === "string" && a.trim() !== "" && a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  const x = parseServerAddress(a);
  const y = parseServerAddress(b);
  return x !== null && y !== null && x.host.toLowerCase() === y.host.toLowerCase() && x.port === y.port;
}

function saveSetup(root, value) {
  const cur = readSettings(root) ?? {};
  const v = { ...value };
  let clearedPassword = false;
  if (v.password === undefined && typeof cur.password === "string" && cur.password !== "" && !sameServer(cur.server, v.server)) {
    v.password = "";
    clearedPassword = true;
  }
  return { settings: writeSettings(root, v), clearedPassword };
}

function setServer(root, address, password) {
  const parsed = parseServerAddress(address);
  if (parsed === null) throw new Error("плохой адрес сервера");
  if (password !== undefined && (typeof password !== "string" || password.length > LIMITS.password)) {
    throw new Error("плохой пароль");
  }
  const cur = readSettings(root) ?? {};
  const merged = { ...DEFAULTS, ...cur, server: `${parsed.host}:${parsed.port}` };
  delete merged.password;
  if (password !== undefined) merged.password = password;
  return saveSetup(root, merged);
}

function fitIdentity(text, limit) {
  return LOGIC.byteLength(text) <= limit ? text : LOGIC.clampBytes(text.trim(), limit).trim();
}

function publicSettings(settings) {
  const s = settings ?? {};
  const pick = (k) => (typeof s[k] === "string" ? s[k] : DEFAULTS[k]);
  return {
    server: pick("server"),
    name: fitIdentity(pick("name"), LIMITS.name),
    clan: typeof s.clan === "string" ? fitIdentity(s.clan, LIMITS.clan) : "",
    skin: pick("skin"),
    brain: BRAINS.includes(s.brain) ? s.brain : DEFAULTS.brain,
    hasPassword: typeof s.password === "string" && s.password !== "",

    dummy: s.dummy === true || s.dummy === 1 || (typeof s.dummy === "string" && ["on", "true", "yes", "1"].includes(s.dummy.trim().toLowerCase())),
    dummyName: typeof s.dummyName === "string" ? fitIdentity(s.dummyName, LIMITS.name) : "",

    dummyClan: typeof s.dummyClan === "string" ? fitIdentity(s.dummyClan, LIMITS.clan) : "",
    dummySkin: typeof s.dummySkin === "string" ? s.dummySkin : "",

    proxy: PROXY.maskProxy(typeof s.proxy === "string" ? s.proxy : ""),
    dummyProxy: PROXY.maskProxy(typeof s.dummyProxy === "string" ? s.dummyProxy : ""),

    lowCpu: s.lowCpu === true || s.lowCpu === 1 || (typeof s.lowCpu === "string" && ["on", "true", "yes", "1"].includes(s.lowCpu.trim().toLowerCase())),
    strong: s.strong === true || s.strong === 1 || (typeof s.strong === "string" && ["on", "true", "yes", "1"].includes(s.strong.trim().toLowerCase())),

    timing: typeof s.timing === "string" ? ["on", "true", "yes", "1"].includes(s.timing.trim().toLowerCase()) : s.timing === true,
    preinput: !(s.preinput === "off" || s.preinput === false),
    humanlike: !(s.humanlike === false || (typeof s.humanlike === "string" && ["off", "false", "no", "0"].includes(s.humanlike.trim().toLowerCase()))),
    pathfind: ["off", "table", "all"].includes(String(s.pathfind).toLowerCase()) ? String(s.pathfind).toLowerCase() : "on",

    edgeSkip: s.edgeSkip === true || (typeof s.edgeSkip === "string" && ["on", "true", "yes", "1"].includes(s.edgeSkip.trim().toLowerCase())),
    keepSide: s.keepSide === true || (typeof s.keepSide === "string" && ["on", "true", "yes", "1"].includes(s.keepSide.trim().toLowerCase())),
    hallRopeGate: s.hallRopeGate === true || (typeof s.hallRopeGate === "string" && ["on", "true", "yes", "1"].includes(s.hallRopeGate.trim().toLowerCase())),
    lagParity: s.lagParity === true || (typeof s.lagParity === "string" && ["on", "true", "yes", "1"].includes(s.lagParity.trim().toLowerCase())),
    inputClock: s.inputClock === true || (typeof s.inputClock === "string" && ["on", "true", "yes", "1"].includes(s.inputClock.trim().toLowerCase())),

    soloTour: s.soloTour === true || (typeof s.soloTour === "string" && ["on", "true", "yes", "1"].includes(s.soloTour.trim().toLowerCase())),
    soloStart: s.soloStart === true || (typeof s.soloStart === "string" && ["on", "true", "yes", "1"].includes(s.soloStart.trim().toLowerCase())),
    liveClock: s.liveClock === true || (typeof s.liveClock === "string" && ["on", "true", "yes", "1"].includes(s.liveClock.trim().toLowerCase())),

    gores: !(s.goresMode === false || (typeof s.goresMode === "string" && ["off", "false", "no", "0"].includes(s.goresMode.trim().toLowerCase()))),

    ddrace: !(s.ddrace === false || s.ddrace === 0 || (typeof s.ddrace === "string" && ["off", "false", "no", "0"].includes(s.ddrace.trim().toLowerCase()))),

    soloRace: !(s.soloRace === false || s.soloRace === 0 || (typeof s.soloRace === "string" && ["off", "false", "no", "0"].includes(s.soloRace.trim().toLowerCase()))),

    lan: s.lan === true || s.lan === 1 || (typeof s.lan === "string" && ["on", "true", "yes", "1"].includes(s.lan.trim().toLowerCase())),

    announce: !(s.announce === false || (typeof s.announce === "string" && ["off", "false", "no", "0"].includes(s.announce.trim().toLowerCase()))),

    telemetry: !(s.telemetry === false || s.telemetry === 0 || (typeof s.telemetry === "string" && ["off", "false", "no", "0"].includes(s.telemetry.trim().toLowerCase()))),
  };
}

function unmaskProxies(input, stored) {
  if (input === null || typeof input !== "object") return input;
  const out = { ...input };
  const cur = stored !== null && typeof stored === "object" ? stored : {};
  for (const k of ["proxy", "dummyProxy"]) if (typeof out[k] === "string") out[k] = PROXY.unmaskProxy(out[k], cur[k]);
  return out;
}

module.exports = {
  SETTINGS_FILE,
  BRAINS,
  LIMITS,
  SWITCH_KEYS,
  DEFAULTS,
  settingsPath,
  readSettings,
  isConfigured,
  parseServerAddress,
  validateSetup,
  writeSettings,
  sameServer,
  saveSetup,
  setServer,
  publicSettings,
  unmaskProxies,
  fitIdentity,
};
