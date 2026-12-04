export const SCHEMA_VERSION = 2;

export const TELEMETRY_ORIGIN = "https://telemetry.aiddnet.workers.dev";
export const TELEMETRY_PATH = "/v1/batch";
export const HELLO_PATH = "/v1/hello";
export const WRITE_KEY = "ddnet-ai-tel-v1-4f9c2a7e";

export const MAX_EVENTS = 200;

export const MAX_ERR_EVENTS = 32;

export const MAX_ROWS = 400;
export const rowCount = (e: { k?: unknown; on?: unknown }): number => 1 + (e.k === "start" && Array.isArray(e.on) ? e.on.length : 0);

export const MAX_BATCH_BYTES = 256 * 1024;

export const MAX_EVENT_AGE_MIN = 7 * 24 * 60;

export const STYLES = ["block", "wb", "duel", "race", "gores", "ddrace", "passive", "hold", "goto", "spec"] as const;

export const TOGGLES = ["dummy", "lowCpu", "strong", "timing", "preinput", "humanlike", "pathfind", "edgeSkip", "keepSide", "hallRopeGate", "lagParity", "inputClock", "gores", "lan", "announce", "mapBest", "duoCoop", "wbSideRetry", "weakWarmShift", "adaptiveSearch", "solveChat"] as const;
export const BRAINS = ["planner", "bold", "scripted", "net"] as const;
export const SOURCES = ["bot", "app"] as const;
export const ERR_SOURCES = ["bot", "app", "render"] as const;
export const STOP_WHY = ["quit", "restart", "update", "switch", "signal", "error", "other"] as const;
export const AD_ACTS = ["shown", "click", "promo"] as const;
export const OSES = ["win32", "linux", "darwin", "other"] as const;
export const ARCHES = ["x64", "arm64", "ia32", "arm", "other"] as const;
export const LANGS = ["ru", "en"] as const;

export const PING_BUCKETS = [30, 60, 100, 150, 250, 999] as const;

export const AD_LAYOUTS = ["compact", "banner", "list", "promo", "own"] as const;
export const AD_NTH = [1, 2, 3, 5, 10, 20, 50, 100, 999] as const;

export const READY_BUCKETS = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600, 1200, 3600] as const;
export const UPD_RES = ["applied", "failed"] as const;

export const CHALLENGE_RE = /^p1\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.\d{13}\.\d{1,2}\.[0-9a-f]{16}\.[A-Za-z0-9_-]{43}$/;
export const NONCE_RE = /^\d{1,16}$/;
export const TOKEN_RE = /^t1\.\d{1,6}\.[A-Za-z0-9_-]{43}$/;

export const POW_BITS_MAX = 26;
export function leadingZeroBits(bytes: Uint8Array): number {
  let n = 0;
  for (const b of bytes) {
    if (b === 0) {
      n += 8;
      continue;
    }
    return n + Math.clz32(b) - 24;
  }
  return n;
}

type Rule =
  | { t: "int"; min: number; max: number }
  | { t: "bool" }
  | { t: "enum"; of: readonly (string | number)[] }
  | { t: "str"; max: number; re: RegExp; min?: number }
  | { t: "list"; of: Rule; max: number }
  | { t: "obj"; req: Record<string, Rule>; opt: Record<string, Rule> };

const int = (min: number, max: number): Rule => ({ t: "int", min, max });
const bool: Rule = { t: "bool" };
const oneOf = (of: readonly (string | number)[]): Rule => ({ t: "enum", of });
const str = (max: number, re: RegExp, min = 0): Rule => ({ t: "str", max, re, min });
const list = (of: Rule, max: number): Rule => ({ t: "list", of, max });
const obj = (req: Record<string, Rule>, opt: Record<string, Rule> = {}): Rule => ({ t: "obj", req, opt });

const PLAIN = /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\ud800-\udfff]*$/u;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION_RE = /^(\d{1,3}\.\d{1,3}\.\d{1,4})?$/;

export const ADDR_RE = /^(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:.]{2,45}\]):\d{1,5}$/;
const MAP_RULE = str(64, PLAIN, 1);

const WORD_RE = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

const count = int(1, 1000);

const APP_RULE = obj(
  {
    v: str(24, /^[0-9A-Za-z._-]*$/),
    sha: str(7, /^([0-9a-f]{7})?$/),
    os: oneOf(OSES),
    osv: str(27, /^(\d{1,6}(\.\d{1,6}){0,3})?$/),
    arch: oneOf(ARCHES),
    cpu: str(64, /^[A-Za-z0-9 ()@.,+_/-]*$/),
    cores: int(1, 1024),
    ram: int(0, 65_536),
    node: str(14, VERSION_RE),
    el: str(14, VERSION_RE),
    lang: oneOf(LANGS),
    win: bool,
  },
  {},
);

export const EVENTS: Record<string, { req: Record<string, Rule>; opt: Record<string, Rule> }> = {

  start: { req: { src: oneOf(SOURCES) }, opt: { via: oneOf(["window", "console", "relaunch"]), brain: oneOf(BRAINS), on: list(oneOf(TOGGLES), TOGGLES.length), el: str(14, VERSION_RE) } },

  stop: { req: { src: oneOf(SOURCES), mins: int(0, 1_000_000), why: oneOf(STOP_WHY) }, opt: {} },

  style: { req: { to: oneOf(STYLES) }, opt: {} },

  cmd: { req: { name: str(24, WORD_RE, 1), n: count }, opt: {} },

  set: { req: { src: oneOf(SOURCES), key: str(32, WORD_RE, 1), n: count }, opt: {} },

  ad: { req: { act: oneOf(AD_ACTS), ad: str(40, /^[A-Za-z0-9._-]{1,40}$/, 1), n: int(1, 50) }, opt: { lay: oneOf(AD_LAYOUTS), nth: oneOf(AD_NTH) } },

  play: { req: { mins: int(1, 60), style: oneOf(STYLES) }, opt: { map: MAP_RULE, srv: str(56, ADDR_RE, 9), dummy: bool } },

  solve: { req: { style: oneOf(["gores", "ddrace"]), ok: bool, s: int(0, 10_000_000), done: int(0, 100_000), of: int(0, 100_000) }, opt: { map: MAP_RULE, ticks: int(1, 100_000_000) } },

  fin: { req: { style: oneOf(["gores", "ddrace", "race"]), n: count, ticks: int(1, 100_000_000) }, opt: { map: MAP_RULE } },

  abort: { req: { style: oneOf(["gores", "ddrace"]), sec: int(-1, 100_000), n: count }, opt: { map: MAP_RULE } },

  perf: { req: {}, opt: { sim: int(0, 1_000_000_000), work: int(0, 1_000_000), skip: int(0, 100_000_000), behind: int(0, 10_000_000), ping: oneOf(PING_BUCKETS) } },

  err: { req: { src: oneOf(ERR_SOURCES), fatal: bool, name: str(40, /^[A-Za-z_$][A-Za-z0-9_$]{0,39}$/, 1), msg: str(200, PLAIN), stack: list(str(160, PLAIN), 10), sig: str(8, /^[0-9a-f]{8}$/, 8) }, opt: { n: count } },

  upd: { req: { res: oneOf(UPD_RES), n: int(1, 50) }, opt: {} },

  ready: { req: { s: oneOf(READY_BUCKETS) }, opt: {} },
};

export type TelEvent = { t: number; k: string; [field: string]: unknown };
export type TelApp = { v: string; sha: string; os: string; osv: string; arch: string; cpu: string; cores: number; ram: number; node: string; el: string; lang: string; win: boolean };

export type TelBatch = { k: string; s: number; id: string; b: string; tok: string; app: TelApp; ev: TelEvent[] };
export const BATCH_ID_RE = /^[0-9a-f]{16}$/;

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function check(v: unknown, r: Rule, where: string): string {
  switch (r.t) {
    case "int":
      return typeof v === "number" && Number.isInteger(v) && v >= r.min && v <= r.max ? "" : `${where}: an integer ${r.min}..${r.max}`;
    case "bool":
      return typeof v === "boolean" ? "" : `${where}: true or false`;
    case "enum":
      return (typeof v === "string" || typeof v === "number") && r.of.includes(v) ? "" : `${where}: one of the fixed words`;
    case "str":
      return typeof v === "string" && v.length >= (r.min ?? 0) && v.length <= r.max && r.re.test(v) ? "" : `${where}: text of at most ${r.max} of the allowed characters`;
    case "list": {
      if (!Array.isArray(v) || v.length > r.max) return `${where}: a list of at most ${r.max}`;
      for (let i = 0; i < v.length; i++) {
        const e = check(v[i], r.of, `${where}[${i}]`);
        if (e !== "") return e;
      }
      return "";
    }
    case "obj":
      return checkFields(v, r.req, r.opt, where);
  }
}

function checkFields(v: unknown, req: Record<string, Rule>, opt: Record<string, Rule>, where: string, skip: readonly string[] = []): string {
  if (!isPlainObject(v)) return `${where}: an object`;
  for (const k of Object.keys(v)) {
    if (skip.includes(k)) continue;
    if (!own(req, k) && !own(opt, k)) return `${where}.${k}: not a field of this`;
  }
  for (const [k, rule] of Object.entries(req)) {
    if (!own(v, k)) return `${where}.${k}: missing`;
    const e = check(v[k], rule, `${where}.${k}`);
    if (e !== "") return e;
  }
  for (const [k, rule] of Object.entries(opt)) {
    if (!own(v, k)) continue;
    const e = check(v[k], rule, `${where}.${k}`);
    if (e !== "") return e;
  }
  return "";
}

export function checkEvent(e: unknown, where = "ev"): string {
  if (!isPlainObject(e)) return `${where}: an object`;
  const t = e.t;
  if (typeof t !== "number" || !Number.isInteger(t) || t <= 0 || t > 2 ** 31 || t % 60 !== 0) return `${where}.t: the hour, as minutes since 1970`;
  if (typeof e.k !== "string" || !own(EVENTS, e.k)) return `${where}.k: not a kind of event`;
  const spec = EVENTS[e.k];
  return checkFields(e, spec.req, spec.opt, `${where}(${e.k})`, ["t", "k"]);
}

export function checkBatch(b: unknown): string {
  if (!isPlainObject(b)) return "batch: an object";
  for (const k of Object.keys(b)) if (!["k", "s", "id", "b", "tok", "app", "ev"].includes(k)) return `batch.${k}: not a field of a batch`;
  if (typeof b.k !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(b.k)) return "batch.k: the write key";
  if (b.s !== SCHEMA_VERSION) return "batch.s: the schema version";
  if (typeof b.id !== "string" || !UUID_RE.test(b.id)) return "batch.id: a random UUID";
  if (typeof b.b !== "string" || !BATCH_ID_RE.test(b.b)) return "batch.b: the batch's id, 16 hex digits";
  if (typeof b.tok !== "string" || !TOKEN_RE.test(b.tok)) return "batch.tok: the install's token";
  const a = check(b.app, APP_RULE, "batch.app");
  if (a !== "") return a;
  if (!Array.isArray(b.ev) || b.ev.length === 0 || b.ev.length > MAX_EVENTS) return `batch.ev: 1 to ${MAX_EVENTS} events`;
  for (let i = 0; i < b.ev.length; i++) {
    const e = checkEvent(b.ev[i], `batch.ev[${i}]`);
    if (e !== "") return e;
  }
  if (b.ev.filter((e) => (e as { k?: unknown }).k === "err").length > MAX_ERR_EVENTS) return `batch.ev: at most ${MAX_ERR_EVENTS} err events`;
  return "";
}

export type TelHello = { k: string; s: number; id: string; c?: string; n?: string };
export function checkHello(h: unknown): string {
  if (!isPlainObject(h)) return "hello: an object";
  for (const k of Object.keys(h)) if (!["k", "s", "id", "c", "n"].includes(k)) return `hello.${k}: not a field of a hello`;
  if (typeof h.k !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(h.k)) return "hello.k: the write key";
  if (h.s !== SCHEMA_VERSION) return "hello.s: the schema version";
  if (typeof h.id !== "string" || !UUID_RE.test(h.id)) return "hello.id: a random UUID";
  if (own(h, "c") !== own(h, "n")) return "hello: c and n together";
  if (own(h, "c") && (typeof h.c !== "string" || !CHALLENGE_RE.test(h.c))) return "hello.c: a challenge";
  if (own(h, "n") && (typeof h.n !== "string" || !NONCE_RE.test(h.n))) return "hello.n: the nonce, digits";
  return "";
}
