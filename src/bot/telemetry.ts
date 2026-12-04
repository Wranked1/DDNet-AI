import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { gzip } from "node:zlib";
import { t } from "../i18n.ts";
import { writeJsonAtomic } from "./atomicWrite.ts";
import { crashLines } from "./crashReport.ts";
import type { ServerRow } from "./serverPick.ts";
import { bundledMaps, COMMON_SKINS, type CleanCtx, cpuModel, errorFields, makeRedactor, mapAllowed, osVersion, pingBucket, privateAddress, publicServer, ramBucket, rawErrorKey, warmCleaner, redactKnown, serverAddress } from "./telemetryClean.ts";
import { ARCHES, BATCH_ID_RE, CHALLENGE_RE, checkBatch, checkEvent, HELLO_PATH, MAX_ERR_EVENTS, MAX_EVENT_AGE_MIN, MAX_EVENTS, MAX_ROWS, OSES, POW_BITS_MAX, READY_BUCKETS, rowCount, SCHEMA_VERSION, STYLES, TELEMETRY_ORIGIN, TELEMETRY_PATH, type TelApp, type TelBatch, type TelEvent, TOGGLES, TOKEN_RE, UPD_RES, UUID_RE, WRITE_KEY } from "./telemetrySchema.ts";

const gzipAsync = promisify(gzip);

export const TELEMETRY_URL = `${TELEMETRY_ORIGIN}${TELEMETRY_PATH}`;

export function urlFromEnv(env: Record<string, string | undefined>): string | null {
  const v = typeof env.DDNET_AI_TELEMETRY_URL === "string" ? env.DDNET_AI_TELEMETRY_URL.trim() : "";
  return /^https:\/\/[^\s/]+\/\S*$/.test(v) || /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?\/\S*$/.test(v) ? v : null;
}
export const POLL_MS = 10_000;
export const FIRST_FLUSH_MS = 90_000;
export const FLUSH_EVERY_MS = 15 * 60_000;

export const POW_TIME_MS = 120_000;
export const REGISTER_RETRY_MS = 10 * 60_000;
export const QUEUE_MAX = 600;
export const REQUEST_TIMEOUT_MS = 10_000;
export const EXIT_TIMEOUT_MS = 2_500;
export const BACKOFF_FIRST_MS = 60_000;
export const BACKOFF_MAX_MS = 60 * 60_000;

export const ERR_MAX = 8;

export const ERR_SEEN_MAX = 64;

export const ERR_CLEAN_PER_TICK = 2;

export const MASTER_EVERY_MS = 30 * 60_000;

export const MASTER_CACHE_MS = 6 * 3600_000;

export const SPOOL_MAX_FILES = 50;
export const SPOOL_MAX_EVENTS = 200;

export const SPOOL_KINDS = new Set(["start", "stop", "set", "ad"]);

const BATCHES_PER_FLUSH = 3;

const PLAY_MINS_MAX = 60;

export const hourOf = (ms: number): number => Math.floor(ms / 3_600_000) * 60;

export const telemetryDir = (root: string): string => path.join(root, "runs", "telemetry");
export const idFile = (root: string): string => path.join(telemetryDir(root), "id");

const legacyNoticeFile = (root: string): string => path.join(telemetryDir(root), "notice.json");
export const tokenFile = (root: string): string => path.join(telemetryDir(root), "token.json");
export const queueFile = (root: string): string => path.join(telemetryDir(root), "queue.json");
export const spoolDir = (root: string): string => path.join(telemetryDir(root), "spool");

export function readInstallId(root: string, create: boolean): string | null {
  const file = idFile(root);
  try {
    const id = readFileSync(file, "utf8").trim().toLowerCase();
    if (UUID_RE.test(id)) return id;
  } catch {

  }
  if (!create) return null;
  try {
    mkdirSync(telemetryDir(root), { recursive: true });
    const id = randomUUID();

    try {
      const old = readFileSync(file, "utf8").trim();
      if (!UUID_RE.test(old.toLowerCase())) rmSync(file, { force: true });
    } catch {

    }
    const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      writeFileSync(fd, `${id}\n`);
    } finally {
      closeSync(fd);
    }
    return id;
  } catch {
    try {
      const id = readFileSync(file, "utf8").trim().toLowerCase();
      return UUID_RE.test(id) ? id : null;
    } catch {
      return null;
    }
  }
}

export function resetInstallId(root: string): string {
  mkdirSync(telemetryDir(root), { recursive: true });
  const id = randomUUID();
  writeJsonAtomic(idFile(root), `${id}\n`);
  return id;
}

export function dropWaiting(root: string): void {
  rmSync(queueFile(root), { force: true });
  rmSync(spoolDir(root), { recursive: true, force: true });
  rmSync(tokenFile(root), { force: true });
  for (const f of ["ad-seen.json", "ad-views.json", "notice.json"]) rmSync(path.join(telemetryDir(root), f), { force: true });
}

export function gatherSecrets(fixed: readonly unknown[], live: readonly (() => readonly unknown[])[]): string[] {
  const out: unknown[] = [...fixed];
  for (const f of live) {
    try {
      out.push(...f());
    } catch {

    }
  }
  return out.filter((s): s is string => typeof s === "string" && s !== "");
}

export const REVOKED_RETRY_MS = 7 * 24 * 3_600_000;

export function readToken(root: string, id: string, now = Date.now()): string | "revoked" | null {
  try {
    const raw = JSON.parse(readFileSync(tokenFile(root), "utf8")) as { id?: unknown; tok?: unknown; revoked?: unknown; at?: unknown } | null;
    if (raw === null || typeof raw !== "object" || raw.id !== id) return null;
    if (raw.revoked === true) return typeof raw.at === "number" && now - raw.at >= 0 && now - raw.at < REVOKED_RETRY_MS ? "revoked" : null;
    return typeof raw.tok === "string" && TOKEN_RE.test(raw.tok) ? raw.tok : null;
  } catch {
    return null;
  }
}

export function writeToken(root: string, id: string, v: { tok: string } | { revoked: true; at: number }): void {
  mkdirSync(telemetryDir(root), { recursive: true });
  writeJsonAtomic(tokenFile(root), JSON.stringify({ id, ...v }));
}

export function batchSize(queue: readonly TelEvent[]): number {
  let n = 0;
  let errs = 0;
  let rows = 0;
  for (const e of queue) {
    if (n >= MAX_EVENTS) break;
    const r = rowCount(e);
    const isErr = e.k === "err";
    if (rows + r > MAX_ROWS || (isErr && errs >= MAX_ERR_EVENTS)) break;
    rows += r;
    if (isErr) errs++;
    n++;
  }

  return Math.max(1, Math.min(n, queue.length));
}

const OFF_WORDS = new Set(["0", "off", "false", "no"]);
const isOffWord = (v: unknown): boolean => v === false || v === 0 || (typeof v === "string" && OFF_WORDS.has(v.trim().toLowerCase()));

export function settingsSayOff(settings: unknown): boolean {
  return settings !== null && typeof settings === "object" && !Array.isArray(settings) && isOffWord((settings as Record<string, unknown>).telemetry);
}

function readJsonObject(file: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFileSync(file, "utf8").replace(/^\ufeff/, "")) as unknown;
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function processOff(flags: Record<string, string | undefined>, env: Record<string, string | undefined>): "flag" | "env" | "test" | null {
  if (flags["no-telemetry"] !== undefined) return "flag";
  if (typeof env.DDNET_AI_TELEMETRY === "string" && OFF_WORDS.has(env.DDNET_AI_TELEMETRY.trim().toLowerCase())) return "env";
  if (typeof env.NODE_TEST_CONTEXT === "string" && env.NODE_TEST_CONTEXT !== "") return "test";
  return null;
}

export function saveTelemetrySetting(file: string, value: "on" | "off"): void {
  const cur = readJsonObject(file);
  if (cur === null || typeof cur.server !== "string") return;
  try {
    writeJsonAtomic(file, JSON.stringify({ ...cur, telemetry: value }, null, 2));
  } catch {

  }
}

export function releaseId(root: string): string {
  try {
    const list = JSON.parse(readFileSync(path.join(root, "src", "bot", "page", "whatsnew.json"), "utf8")) as unknown;
    if (!Array.isArray(list)) return "";
    const ids = list.map((e) => (e !== null && typeof e === "object" ? (e as { id?: unknown }).id : undefined)).filter((id): id is string => typeof id === "string" && /^[0-9A-Za-z._-]{1,24}$/.test(id));
    ids.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    return ids[0] ?? "";
  } catch {
    return "";
  }
}

const versionOf = (v: unknown): string => (typeof v === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,4}$/.test(v) ? v : "");

function userNames(): string[] {
  try {
    return [os.userInfo().username, os.hostname()];
  } catch {
    return [];
  }
}

export function appInfo(opts: { root: string; stamp: string; lang: string; underWindow: boolean }): TelApp {
  let cpu = "";
  let cores = 1;
  try {
    const list = os.cpus();
    cpu = cpuModel(list[0]?.model, userNames());
    cores = Math.max(1, Math.min(1024, typeof os.availableParallelism === "function" ? os.availableParallelism() : list.length));
  } catch {

  }
  const plat = (OSES as readonly string[]).includes(process.platform) ? process.platform : "other";
  const arch = (ARCHES as readonly string[]).includes(process.arch) ? process.arch : "other";
  return {
    v: releaseId(opts.root),
    sha: /^[0-9a-f]{40}$/.test(opts.stamp) ? opts.stamp.slice(0, 7) : "",
    os: plat,
    osv: osVersion(os.release()),
    arch,
    cpu,
    cores,
    ram: ramBucket(os.totalmem()),
    node: versionOf(process.versions.node),
    el: versionOf(process.versions.electron),
    lang: opts.lang === "en" ? "en" : "ru",
    win: opts.underWindow,
  };
}

export type BotStatusLike = {
  phase: string;
  mode: string;
  acting: boolean;
  wb?: string | null;
  ping?: number;
  lag?: { workMs: number; skipped: number; behindMs: number };
  goresSolve?: { state: string; done: number; total: number; bestTicks: number; complete: boolean; progress?: { elapsedMs: number } };
  panel?: { inDuel?: boolean; spectating?: boolean; race?: boolean; gores?: boolean; ddrace?: boolean };
  dummy?: unknown;
};
export type DriverStats = { finishes: number; bestTicks: number; lastTicks: number; kills?: number; startFails?: number; failedSections?: readonly number[]; aborts?: number };
export type TelemetryViewLike = {
  host: string;
  port: number;
  map: string | null;
  gores: DriverStats | null;
  duo: DriverStats | null;
  race: { phase: string; ticks: number } | null;
  names: readonly string[];
};
export type BotLike = {
  status(): BotStatusLike;
  telemetryView(): TelemetryViewLike;
};

export function styleOf(st: BotStatusLike): (typeof STYLES)[number] {
  const p = st.panel ?? {};
  if (p.spectating === true) return "spec";
  if (st.mode === "hold" && st.acting === false) return "hold";
  if (p.race === true) return "race";
  if (p.ddrace === true) return "ddrace";
  if (p.gores === true) return "gores";
  if (st.mode === "goto") return "goto";
  if (p.inDuel === true) return "duel";
  if (typeof st.wb === "string" && st.wb !== "") return "wb";
  if (st.mode === "passive") return "passive";
  return "block";
}

export type TelemetryDeps = {
  root: string;
  settingsFile: string;
  flags: Record<string, string | undefined>;
  env: Record<string, string | undefined>;

  stamp: string;
  lang: () => string;

  secrets: () => string[];
  fetchImpl?: typeof fetch;
  now?: () => number;
  url?: string;

  masterRows?: () => Promise<ServerRow[] | null>;

  bench?: boolean;

  pow?: (c: string, bits: number) => Promise<string | null>;

  timers?: boolean;
};

type Raw = { map: string | null; addr: string | null };
type PlayAcc = Raw & { style: string; dummy: boolean; ms: number; hourMs: number };
type RunAcc = Raw & { kind: "fin" | "abort"; style: string; n: number; ticks: number; sec: number };
type SolveFact = Raw & { style: string; ok: boolean; s: number; done: number; of: number; ticks: number };
type Base = { finishes: number; failures: number; startFails: number; aborts: number };
type PendingErr = { err: unknown; at: number };

const newBatchId = (): string => randomBytes(8).toString("hex");
const delay = (ms: number): Promise<void> =>
  new Promise((r) => {
    const tm = setTimeout(r, ms);
    tm.unref?.();
  });

export class Telemetry {
  private readonly d: TelemetryDeps;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private readonly url: string;
  readonly underWindow: boolean;
  private readonly startedAt: number;

  private off: string | null;
  private queue: TelEvent[] = [];
  dropped = 0;

  private inflight: { id: string; n: number } | null = null;
  private sending: Promise<boolean> | null = null;

  private abort = new AbortController();
  private backoffMs = 0;
  private nextTryAt = 0;
  private lastId: string | null = null;

  private registerAt = 0;
  private registerBackoff = 0;
  private registering: Promise<string | null> | null = null;

  private upds = new Map<string, number>();
  private readySaid = false;
  private timers: ReturnType<typeof setInterval>[] = [];
  private settingsAt = -Infinity;
  private settingsOff = false;
  private app: TelApp | null = null;

  private readonly cmds = new Map<string, number>();
  private readonly plays = new Map<string, PlayAcc>();
  private readonly runs = new Map<string, RunAcc>();
  private solves: SolveFact[] = [];
  private perf = { workSum: 0, workN: 0, skip: 0, behind: 0, pings: [] as number[] };
  private sim: number | null = null;
  private simSent = false;

  private errs = 0;
  private readonly errSigs = new Set<string>();
  private readonly rawSeen = new Set<string>();
  private pendingErrs: PendingErr[] = [];

  private lastTick = -1;
  private lastStyle: string | null = null;
  private solveWas: { state: string; map: string | null; addr: string | null; style: string; s: number; done: number; of: number; ticks: number } | null = null;
  private readonly bases = new WeakMap<object, Base>();
  private raceWas = "";
  private bot: BotLike | null = null;

  private readonly pubOf = new Map<string, boolean>();
  private readonly wantPub = new Set<string>();
  private masterAt = -Infinity;
  private masterFlight: Promise<void> | null = null;
  private bundled: Set<string> | null = null;

  private readonly heard: string[] = [];

  private ctxCache: { key: string; ctx: CleanCtx } | null = null;
  private stopped = false;

  constructor(deps: TelemetryDeps) {
    this.d = deps;
    this.now = deps.now ?? Date.now;
    this.fetchImpl = deps.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.url = deps.url ?? urlFromEnv(deps.env) ?? TELEMETRY_URL;
    this.underWindow = deps.flags["ready-line"] !== undefined;
    this.startedAt = this.now();
    this.off = processOff(deps.flags, deps.env);
    if (this.off === null && this.readSettingsOff(true)) this.off = "settings";
    if (this.off !== null) {
      try {
        dropWaiting(deps.root);
      } catch {

      }
    }
  }

  get enabled(): boolean {
    if (this.off !== null) return false;
    if (this.readSettingsOff(false)) {
      this.turnOff("settings");
      return false;
    }
    return true;
  }

  get reason(): string | null {
    return this.off;
  }

  get queued(): number {
    return this.queue.length;
  }

  private readSettingsOff(force: boolean): boolean {
    const now = this.now();
    if (force || now - this.settingsAt >= POLL_MS) {
      this.settingsAt = now;
      this.settingsOff = settingsSayOff(readJsonObject(this.d.settingsFile));
    }
    return this.settingsOff;
  }

  private clearCounts(): void {
    this.cmds.clear();
    this.plays.clear();
    this.runs.clear();
    this.solves = [];
    this.perf = { workSum: 0, workN: 0, skip: 0, behind: 0, pings: [] };
    this.pendingErrs = [];
  }

  private turnOff(why: string): void {
    this.off = why;
    this.queue = [];
    this.inflight = null;
    this.clearCounts();
    try {
      dropWaiting(this.d.root);
    } catch {

    }
  }

  sendAllowed(): boolean {
    return this.enabled;
  }

  private ctx(): CleanCtx {
    let secrets: string[] = [];
    try {
      secrets = this.d.secrets().filter((s) => typeof s === "string");
    } catch {
      secrets = [];
    }
    const all = [...secrets, ...userNames(), ...this.heard, ...this.chatHeard()];
    const key = all.join("\u0000");
    if (this.ctxCache === null || this.ctxCache.key !== key) {
      const dirs: string[] = [];
      for (const d of [os.homedir(), os.tmpdir(), this.d.env.USERPROFILE, this.d.env.APPDATA, this.d.env.LOCALAPPDATA, this.d.env.TEMP, this.d.env.TMP, this.d.env.HOME]) {
        if (typeof d === "string" && d.trim().length >= 4) dirs.push(d.trim());
      }
      this.ctxCache = { key, ctx: { root: this.d.root, secrets: all, dirs, redact: makeRedactor(all) } };
    }
    return this.ctxCache.ctx;
  }

  private chatHeard(): string[] {
    const out: string[] = [];
    for (const l of crashLines()) {
      const m = /^\S+ <(.*?)> (.*)$/.exec(l);
      if (m !== null) {
        out.push(m[1]);
        if (m[2].length >= 8) out.push(m[2]);
        continue;
      }
      const w = /^\S+ \[whisper\] (.*)$/.exec(l);
      if (w !== null && w[1].length >= 8) out.push(w[1]);
    }
    return out;
  }

  private appNow(): TelApp {
    if (this.app === null) this.app = appInfo({ root: this.d.root, stamp: this.d.stamp, lang: this.d.lang(), underWindow: this.underWindow });
    return { ...this.app, lang: this.d.lang() === "en" ? "en" : "ru" };
  }

  record(k: string, fields: Record<string, unknown>, at = this.now()): void {
    if (!this.enabled) return;

    if (k === "err" && typeof fields.sig === "string") {
      const from = this.inflight?.n ?? 0;
      const same = this.queue.findIndex((e, i) => i >= from && e.k === "err" && e.sig === fields.sig);
      if (same >= 0) {
        const e = this.queue[same];
        e.n = Math.min(1000, (typeof e.n === "number" ? e.n : 1) + 1);
        return;
      }
    }
    const ev: TelEvent = { t: hourOf(at), k, ...fields };
    if (checkEvent(ev) !== "") {
      this.dropped++;
      return;
    }
    this.queue.push(ev);
    while (this.queue.length > QUEUE_MAX) {
      this.queue.shift();
      this.dropped++;

      this.inflight = null;
    }
  }

  begin(info: { brain: string; toggles: Record<string, boolean>; dummy: boolean; relaunched: boolean }): void {
    if (!this.enabled) return;
    try {
      rmSync(legacyNoticeFile(this.d.root), { force: true });
    } catch {

    }
    this.loadQueue();
    const on = TOGGLES.filter((k) => info.toggles[k] === true);
    this.record("start", { src: "bot", via: info.relaunched ? "relaunch" : this.underWindow ? "window" : "console", brain: info.brain, on: [...on] });
    if (this.d.bench !== false && info.toggles.lowCpu !== true) this.runBench();

    try {
      warmCleaner();
    } catch {

    }
    if (this.d.timers !== false) {

      void this.registerEarly();
      const poll = setInterval(() => this.tick(), POLL_MS);
      const first = setTimeout(() => void this.flush(), FIRST_FLUSH_MS);
      const every = setInterval(() => void this.flush(), FLUSH_EVERY_MS);
      for (const x of [poll, every]) x.unref?.();
      first.unref?.();
      this.timers.push(poll, every, first as unknown as ReturnType<typeof setInterval>);
    }
  }

  attachBot(bot: BotLike | null): void {
    this.bot = bot;
  }

  private hear(s: string): void {
    const v = s.trim();
    if (v.length < 3 || COMMON_SKINS.has(v.toLowerCase()) || this.heard.includes(v)) return;
    this.heard.push(v);
    if (this.heard.length > 400) this.heard.shift();
  }

  noteCommand(line: string, known: ReadonlySet<string>): void {
    const m = /^\s*[!?]([a-z0-9]{1,24})\b/i.exec(line);
    if (m === null) return;
    const name = m[1].toLowerCase();
    if (!known.has(name)) return;
    this.cmds.set(name, (this.cmds.get(name) ?? 0) + 1);
  }

  noteUpdate(kind: string): void {
    if (!this.enabled || !(UPD_RES as readonly string[]).includes(kind)) return;
    this.upds.set(kind, (this.upds.get(kind) ?? 0) + 1);
  }

  noteError(err: unknown, fatal: boolean): void {
    if (!this.enabled) return;
    let key: string | null = null;
    try {
      key = rawErrorKey(err);
    } catch {
      key = null;
    }
    const fresh = key !== null && !this.rawSeen.has(key) && this.rawSeen.size < ERR_SEEN_MAX;
    if (fresh) this.rawSeen.add(key as string);
    const room = this.errs + this.pendingErrs.length < ERR_MAX;
    if (!fatal) {
      if (fresh && room) this.pendingErrs.push({ err, at: this.now() });
      return;
    }

    if (fresh && room) this.cleanError(err, true, "bot", this.now());
    else if (key !== null) {

      const i = this.pendingErrs.findIndex((p) => {
        try {
          return rawErrorKey(p.err) === key;
        } catch {
          return false;
        }
      });
      if (i >= 0) {
        const [p] = this.pendingErrs.splice(i, 1);
        this.cleanError(p.err, true, "bot", p.at);
      }
    }
    this.materialize(true);
    this.saveQueue();
  }

  private cleanError(err: unknown, fatal: boolean, src: "bot" | "app" | "render", at: number): boolean {
    if (this.errs >= ERR_MAX) return false;
    let f: ReturnType<typeof errorFields>;
    try {
      f = errorFields(err, this.ctx());
    } catch {
      return false;
    }
    if (this.errSigs.has(f.sig)) return false;
    this.errSigs.add(f.sig);
    this.errs++;
    const before = this.queue.length;
    this.record("err", { src, fatal, ...f }, at);
    return this.queue.length > before;
  }

  private cleanPending(max: number): void {
    while (this.pendingErrs.length > 0 && max-- > 0) {
      const p = this.pendingErrs.shift() as PendingErr;
      this.cleanError(p.err, false, "bot", p.at);
    }
  }

  tick(): void {
    const bot = this.bot;
    if (!this.enabled) return;
    if (bot === null) {
      this.cleanPending(ERR_CLEAN_PER_TICK);
      return;
    }
    const now = this.now();
    const dt = this.lastTick < 0 ? 0 : Math.max(0, Math.min(now - this.lastTick, 3 * POLL_MS));
    this.lastTick = now;
    let st: BotStatusLike;
    let view: TelemetryViewLike;
    try {
      st = bot.status();
      view = bot.telemetryView();
    } catch {
      return;
    }
    for (const n of view.names) this.hear(n);
    const online = st.phase === "online";
    if (online && !this.readySaid) {
      this.readySaid = true;
      const secs = Math.max(0, (now - this.startedAt) / 1000);
      this.record("ready", { s: READY_BUCKETS.find((b) => secs <= b) ?? 3600 });
    }
    const addr = serverAddress(view.host, view.port);
    const map = online ? view.map : null;
    const style = styleOf(st);
    if (online && style !== this.lastStyle) {
      this.record("style", { to: style });
      this.lastStyle = style;
    }
    if (online && addr !== null) this.lookUp(addr);
    if (online && dt > 0) {
      const dummy = st.dummy !== undefined && st.dummy !== null;

      const hourMs = hourOf(now) * 60_000;
      const key = `${hourMs}|${style}|${map ?? ""}|${addr ?? ""}|${dummy}`;
      const acc = this.plays.get(key) ?? { style, map, addr, dummy, ms: 0, hourMs };
      acc.ms += dt;
      this.plays.set(key, acc);
      if (typeof st.ping === "number" && st.ping > 0) this.perf.pings.push(st.ping);
      if (this.perf.pings.length > 400) this.perf.pings.shift();
    }
    if (st.lag !== undefined) {
      if (Number.isFinite(st.lag.workMs) && st.lag.workMs > 0) {
        this.perf.workSum += st.lag.workMs;
        this.perf.workN++;
      }
      if (Number.isFinite(st.lag.skipped) && st.lag.skipped > 0) this.perf.skip += Math.round(st.lag.skipped * (dt / 1000));
      if (Number.isFinite(st.lag.behindMs)) this.perf.behind = Math.max(this.perf.behind, Math.round(st.lag.behindMs / 1000));
    }
    this.noteSolve(st, typeof view.map === "string" && view.map !== "" && view.map !== "?" ? view.map : null, addr);
    this.noteRuns(view, map, addr);
    this.cleanPending(ERR_CLEAN_PER_TICK);
  }

  private noteSolve(st: BotStatusLike, map: string | null, addr: string | null): void {
    const g = st.goresSolve;
    const style = st.panel?.ddrace === true ? "ddrace" : "gores";
    const was = this.solveWas;
    if (was !== null && was.state === "solving") {

      const cut = (map !== null && was.map !== null && map !== was.map) || g === undefined;
      const ended = g !== undefined && g.state !== "solving";
      if (cut || ended) {
        const ok = !cut && g !== undefined && g.state === "done" && g.complete;
        this.solves.push({ map: was.map, addr: was.addr, style: was.style, ok, s: Math.round((g !== undefined && !cut && g.progress !== undefined ? g.progress.elapsedMs : was.s * 1000) / 1000), done: !cut && g !== undefined ? g.done : was.done, of: !cut && g !== undefined ? g.total : was.of, ticks: ok && g !== undefined ? g.bestTicks : 0 });
      }
    }
    this.solveWas = g === undefined ? null : { state: g.state, map: map ?? was?.map ?? null, addr: addr ?? was?.addr ?? null, style, s: g.progress !== undefined ? Math.round(g.progress.elapsedMs / 1000) : (was?.s ?? 0), done: g.done, of: g.total, ticks: g.bestTicks };
  }

  private noteRuns(view: TelemetryViewLike, map: string | null, addr: string | null): void {
    const add = (kind: "fin" | "abort", style: string, n: number, ticks: number, sec: number): void => {
      if (n <= 0) return;
      const key = `${kind}|${style}|${map ?? ""}|${addr ?? ""}|${kind === "abort" ? sec : ""}`;
      const acc = this.runs.get(key) ?? { kind, style, map, addr, n: 0, ticks: 0, sec };
      acc.n += n;
      if (kind === "fin" && ticks > 0) acc.ticks = acc.ticks > 0 ? Math.min(acc.ticks, ticks) : ticks;
      this.runs.set(key, acc);
    };
    const drive = (stats: DriverStats | null, style: string): void => {
      if (stats === null) return;
      const failures = (stats.kills ?? 0) - (stats.startFails ?? 0);
      const base = this.bases.get(stats);
      const now: Base = { finishes: stats.finishes, failures, startFails: stats.startFails ?? 0, aborts: stats.aborts ?? 0 };
      this.bases.set(stats, now);

      const b = base ?? { finishes: 0, failures: 0, startFails: 0, aborts: 0 };
      const fins = now.finishes - b.finishes;
      if (fins > 0) add("fin", style, fins, fins === 1 ? stats.lastTicks : stats.bestTicks, 0);
      if (stats.failedSections !== undefined) {
        const fails = Math.min(now.failures - b.failures, stats.failedSections.length);
        for (const k of stats.failedSections.slice(stats.failedSections.length - Math.max(0, fails))) add("abort", style, 1, 0, Number.isInteger(k) && k >= 0 ? k : -1);
        add("abort", style, now.startFails - b.startFails, 0, -1);
      } else add("abort", style, now.aborts - b.aborts, 0, -1);
    };

    drive(view.gores, this.lastStyle === "ddrace" ? "ddrace" : "gores");
    drive(view.duo, "ddrace");
    if (view.race !== null) {
      if (this.raceWas !== "done" && view.race.phase === "done" && view.race.ticks > 0) add("fin", "race", 1, view.race.ticks, 0);
      this.raceWas = view.race.phase;
    } else this.raceWas = "";
  }

  private lookUp(addr: string): void {
    if (this.pubOf.has(addr)) return;
    const host = addr.startsWith("[") ? addr.slice(1, addr.indexOf("]")) : addr.slice(0, addr.lastIndexOf(":"));
    if (privateAddress(host)) {
      this.pubOf.set(addr, false);
      return;
    }
    this.wantPub.add(addr);
    if (this.masterFlight !== null || this.now() - this.masterAt < MASTER_EVERY_MS) return;
    this.masterAt = this.now();
    const rowsOf = this.d.masterRows ?? (() => defaultMasterRows(this.d.root, this.fetchImpl));
    this.masterFlight = rowsOf()
      .then((rows) => {
        if (rows === null) return;

        for (const a of this.wantPub) this.pubOf.set(a, publicServer(a, rows) !== null);
        this.wantPub.clear();
      })
      .catch(() => {

      })
      .finally(() => {
        this.masterFlight = null;
      });
  }

  async settled(): Promise<void> {
    await this.masterFlight;
  }

  materialize(final = false): void {
    if (!this.enabled) return;
    this.cleanPending(ERR_MAX);
    for (const [res, n] of this.upds) this.record("upd", { res, n: Math.min(50, n) });
    this.upds.clear();
    if (this.bundled === null) this.bundled = bundledMaps(path.join(this.d.root, "maps"));
    const bundled = this.bundled;

    let own: string[] = [];
    try {
      own = [...this.d.secrets(), ...userNames()];
    } catch {
      own = [];
    }
    const pub = (addr: string | null): boolean => addr !== null && this.pubOf.get(addr) === true;
    const waiting = (addr: string | null): boolean => !final && addr !== null && !this.pubOf.has(addr);
    const mapOf = (r: Raw): string | null => {
      const m = mapAllowed(r.map, pub(r.addr), bundled);
      if (m === null) return null;
      const clean = redactKnown(m, own).trim();
      return clean === "" ? null : Array.from(clean).slice(0, 64).join("").slice(0, 64);
    };
    const withMap = (r: Raw, f: Record<string, unknown>): Record<string, unknown> => {
      const m = mapOf(r);
      return m === null ? f : { ...f, map: m };
    };
    for (const [key, p] of [...this.plays]) {
      if (waiting(p.addr)) continue;
      let mins = Math.floor(p.ms / 60_000);
      if (mins < 1) {
        if (p.hourMs < hourOf(this.now()) * 60_000) this.plays.delete(key);
        continue;
      }
      p.ms -= mins * 60_000;
      while (mins > 0) {
        const chunk = Math.min(PLAY_MINS_MAX, mins);
        mins -= chunk;
        const f: Record<string, unknown> = withMap(p, { mins: chunk, style: p.style });
        if (pub(p.addr)) f.srv = p.addr;
        if (p.dummy) f.dummy = true;
        this.record("play", f, p.hourMs);
      }

      if (p.ms <= 0 || p.hourMs < hourOf(this.now()) * 60_000) this.plays.delete(key);
    }
    const left: SolveFact[] = [];
    for (const s of this.solves) {
      if (waiting(s.addr)) left.push(s);
      else this.record("solve", withMap(s, { style: s.style, ok: s.ok, s: Math.max(0, Math.min(10_000_000, s.s)), done: Math.max(0, s.done), of: Math.max(0, s.of), ...(s.ok && s.ticks > 0 ? { ticks: s.ticks } : {}) }));
    }
    this.solves = left;
    for (const [key, r] of [...this.runs]) {
      if (waiting(r.addr)) continue;
      const n = Math.min(1000, r.n);
      if (r.kind === "fin") this.record("fin", withMap(r, { style: r.style, n, ticks: Math.max(1, r.ticks) }));
      else this.record("abort", withMap(r, { style: r.style, sec: r.sec, n }));
      this.runs.delete(key);
    }
    for (const [name, n] of this.cmds) this.record("cmd", { name, n: Math.min(1000, n) });
    this.cmds.clear();
    const perf: Record<string, unknown> = {};
    if (this.sim !== null && !this.simSent) {
      perf.sim = this.sim;
      this.simSent = true;
    }
    if (this.perf.workN > 0) perf.work = Math.round((this.perf.workSum / this.perf.workN) * 10);
    if (this.perf.skip > 0) perf.skip = this.perf.skip;
    if (this.perf.behind > 0) perf.behind = this.perf.behind;
    if (this.perf.pings.length > 0) {
      const sorted = [...this.perf.pings].sort((a, b) => a - b);
      const b = pingBucket(sorted[Math.floor(sorted.length / 2)]);
      if (b !== null) perf.ping = b;
    }
    if (Object.keys(perf).length > 0) this.record("perf", perf);
    this.perf = { workSum: 0, workN: 0, skip: 0, behind: 0, pings: [] };
  }

  intakeSpool(): number {
    const dir = spoolDir(this.d.root);
    let names: string[];
    try {
      names = readdirSync(dir).filter((n) => /^app-[0-9a-z-]{1,64}\.json$/.test(n)).sort();
    } catch {
      return 0;
    }
    let taken = 0;
    for (const name of names.slice(0, SPOOL_MAX_FILES)) {
      const file = path.join(dir, name);
      try {
        if (statSync(file).size <= 256 * 1024) {
          const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
          const list = raw !== null && typeof raw === "object" && Array.isArray((raw as { ev?: unknown }).ev) ? (raw as { ev: unknown[] }).ev.slice(0, SPOOL_MAX_EVENTS) : [];
          for (const e of list) {
            if (e === null || typeof e !== "object") continue;

            if ((e as { k?: unknown }).k === "rawerr") {
              if (this.windowError(e as Record<string, unknown>)) taken++;
              continue;
            }
            if (!SPOOL_KINDS.has(String((e as { k?: unknown }).k))) continue;
            const ev = { ...(e as TelEvent) };

            if ("src" in ev && ev.src === "bot") continue;
            if (typeof ev.t === "number" && Number.isInteger(ev.t)) ev.t = Math.floor(ev.t / 60) * 60;
            if (checkEvent(ev) !== "" || !this.fresh(ev)) continue;
            this.queue.push(ev);
            taken++;
          }
        }
      } catch {

      }
      rmSync(file, { force: true });
    }
    while (this.queue.length > QUEUE_MAX) {
      this.queue.shift();
      this.dropped++;
      this.inflight = null;
    }
    return taken;
  }

  private windowError(raw: Record<string, unknown>): boolean {
    const src = raw.src === "render" ? "render" : "app";
    const err = new Error(typeof raw.message === "string" ? raw.message.slice(0, 2000) : "");
    err.name = typeof raw.name === "string" && /^[A-Za-z_$][A-Za-z0-9_$]{0,39}$/.test(raw.name) ? raw.name : "Error";
    err.stack = typeof raw.stack === "string" ? raw.stack.slice(0, 8000) : "";
    const key = `${src}|${rawErrorKey(err)}`;
    if (this.rawSeen.has(key) || this.rawSeen.size >= ERR_SEEN_MAX) return false;
    this.rawSeen.add(key);
    const at = typeof raw.t === "number" && Number.isInteger(raw.t) ? raw.t * 60_000 : this.now();
    return this.cleanError(err, raw.fatal === true, src, at);
  }

  private fresh(ev: TelEvent): boolean {
    const nowMin = Math.floor(this.now() / 60_000);
    return ev.t <= nowMin + 10 && ev.t >= nowMin - MAX_EVENT_AGE_MIN;
  }

  batchOf(id: string, events: TelEvent[], batchId = newBatchId(), tok = ""): TelBatch {
    const ev = events.filter((e) => checkEvent(e) === "");
    return { k: WRITE_KEY, s: SCHEMA_VERSION, id, b: batchId, tok, app: this.appNow(), ev };
  }

  registerEarly(): Promise<string | null> {
    try {
      const id = readInstallId(this.d.root, true);
      return id === null ? Promise.resolve(null) : this.tokenFor(id, false).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  private async tokenFor(id: string, final: boolean): Promise<string | null> {
    const kept = readToken(this.d.root, id, this.now());
    if (kept === "revoked") {

      this.queue = [];
      this.inflight = null;
      return null;
    }
    if (kept !== null) return kept;
    if (final || this.now() < this.registerAt) return null;
    this.registering ??= this.register(id).finally(() => {
      this.registering = null;
    });
    return this.registering;
  }

  private async helloPost(body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await this.fetchImpl(new URL(HELLO_PATH, this.url).toString(), {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "ddnet-ai" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), this.abort.signal]),
      redirect: "error",
    });
    let json: Record<string, unknown> = {};
    try {
      const v = (await res.json()) as unknown;
      if (v !== null && typeof v === "object" && !Array.isArray(v)) json = v as Record<string, unknown>;
    } catch {
      json = {};
    }
    return { status: res.status, json };
  }

  private async register(id: string): Promise<string | null> {
    const fail = (): null => {
      this.registerBackoff = this.registerBackoff === 0 ? REGISTER_RETRY_MS : Math.min(BACKOFF_MAX_MS, this.registerBackoff * 2);
      this.registerAt = this.now() + this.registerBackoff;
      return null;
    };
    try {
      const ask = await this.helloPost({ k: WRITE_KEY, s: SCHEMA_VERSION, id });
      if (ask.status === 403 && ask.json.error === "revoked") {
        this.revoked(id);
        return null;
      }
      const c = ask.json.c;
      const bits = ask.json.bits;
      if (ask.status !== 200 || typeof c !== "string" || !CHALLENGE_RE.test(c) || typeof bits !== "number" || !Number.isInteger(bits) || bits < 1 || bits > POW_BITS_MAX) return fail();
      const n = await (this.d.pow ?? solveOnThread)(c, bits);
      if (n === null || this.off !== null) return fail();
      const ans = await this.helloPost({ k: WRITE_KEY, s: SCHEMA_VERSION, id, c, n });
      if (ans.status === 403 && ans.json.error === "revoked") {
        this.revoked(id);
        return null;
      }
      const tok = ans.json.tok;
      if (ans.status !== 200 || typeof tok !== "string" || !TOKEN_RE.test(tok)) return fail();

      if (readInstallId(this.d.root, false) !== id) return null;
      writeToken(this.d.root, id, { tok });
      this.registerBackoff = 0;
      return tok;
    } catch {
      return fail();
    }
  }

  private revoked(id: string): void {
    try {
      writeToken(this.d.root, id, { revoked: true, at: this.now() });
    } catch {

    }
    this.queue = [];
    this.inflight = null;
    try {
      rmSync(queueFile(this.d.root), { force: true });
    } catch {

    }
  }

  flush(opts: { timeoutMs?: number; final?: boolean } = {}): Promise<boolean> {
    if (this.sending !== null) return this.sending;
    this.sending = this.flushNow(opts)
      .catch(() => false)
      .finally(() => {
        this.sending = null;
      });
    return this.sending;
  }

  private async flushNow(opts: { timeoutMs?: number; final?: boolean }): Promise<boolean> {
    if (!this.enabled) return true;
    this.materialize(opts.final === true);
    if (!this.sendAllowed()) return this.queue.length === 0;
    this.intakeSpool();

    const id = readInstallId(this.d.root, true);
    if (id === null) return false;
    if (this.lastId !== null && id !== this.lastId) {
      this.queue = [];
      this.inflight = null;
    }
    this.lastId = id;
    const before = this.queue.length;
    this.queue = this.queue.filter((e) => this.fresh(e));
    if (this.queue.length !== before) this.inflight = null;
    if (this.queue.length === 0) return true;
    if (!opts.final && this.now() < this.nextTryAt) return false;
    const tok = await this.tokenFor(id, opts.final === true);
    if (tok === null) return false;
    for (let i = 0; i < BATCHES_PER_FLUSH && this.queue.length > 0; i++) {

      if (this.stopped && opts.final !== true) break;
      if (this.readSettingsOff(true)) {
        this.turnOff("settings");
        return true;
      }

      const size = batchSize(this.queue);
      const reuse = this.inflight !== null && this.inflight.n <= size ? this.inflight : null;
      const take = this.queue.slice(0, reuse !== null ? reuse.n : size);
      const batch = this.batchOf(id, take, reuse !== null ? reuse.id : newBatchId(), tok);
      if (batch.ev.length === 0 || checkBatch(batch) !== "") {

        this.queue.splice(0, take.length);
        this.dropped += take.length;
        this.inflight = null;
        continue;
      }
      this.inflight = { id: batch.b, n: take.length };
      const { status, error } = await this.post(batch, opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
      if (this.off !== null) return true;
      if (status >= 200 && status < 300) {
        this.queue.splice(0, take.length);
        this.inflight = null;
        this.backoffMs = 0;
        this.nextTryAt = 0;
        continue;
      }

      if (status === 401 && error === "token") {
        rmSync(tokenFile(this.d.root), { force: true });
        this.backoffMs = this.backoffMs === 0 ? BACKOFF_FIRST_MS : Math.min(BACKOFF_MAX_MS, this.backoffMs * 2);
        this.nextTryAt = this.now() + this.backoffMs;
        return false;
      }
      if (status === 403 && error === "revoked") {
        this.revoked(id);
        return true;
      }
      if (status === 400 || status === 413 || status === 422) {

        this.queue.splice(0, take.length);
        this.dropped += take.length;
        this.inflight = null;
        continue;
      }
      this.backoffMs = this.backoffMs === 0 ? BACKOFF_FIRST_MS : Math.min(BACKOFF_MAX_MS, this.backoffMs * 2);
      this.nextTryAt = this.now() + this.backoffMs;
      return false;
    }
    return this.queue.length === 0;
  }

  private async post(batch: TelBatch, timeoutMs: number): Promise<{ status: number; error: string }> {
    try {
      const body = await gzipAsync(Buffer.from(JSON.stringify(batch), "utf8"));
      const res = await this.fetchImpl(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telemetry-encoding": "gzip", "user-agent": "ddnet-ai" },
        body,
        signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), this.abort.signal]),
        redirect: "error",
      });
      let error = "";
      try {
        const text = await res.text();
        if ((res.status === 401 || res.status === 403) && text.length < 2000) {
          const v = JSON.parse(text) as { error?: unknown } | null;
          if (v !== null && typeof v === "object" && typeof v.error === "string") error = v.error;
        }
      } catch {

      }
      return { status: res.status, error };
    } catch {
      return { status: 0, error: "" };
    }
  }

  async stop(why: string): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    for (const x of this.timers) clearInterval(x);
    this.timers = [];
    if (!this.enabled) {
      this.bot = null;
      return;
    }
    this.tick();
    this.record("stop", { src: "bot", mins: Math.max(0, Math.round((this.now() - this.startedAt) / 60_000)), why: ["quit", "restart", "update", "switch", "signal", "error"].includes(why) ? why : "other" });
    this.bot = null;

    const t0 = Date.now();
    const left = (): number => EXIT_TIMEOUT_MS - (Date.now() - t0);
    let cut = false;
    if (this.sending !== null) {
      const ended = await Promise.race([this.sending.then(() => true, () => true), delay(EXIT_TIMEOUT_MS - 250).then(() => false)]);
      if (!ended) {
        cut = true;
        this.abort.abort();
        this.abort = new AbortController();
        await Promise.race([this.sending ?? Promise.resolve(false), delay(Math.max(0, left()))]);
      }
    }
    this.materialize(true);

    if (this.sendAllowed()) this.intakeSpool();
    this.saveQueue();
    const rest = left();
    if (cut || rest < 250) return;
    const sent = await Promise.race([this.flush({ timeoutMs: rest, final: true }), delay(rest).then(() => false)]);
    this.abort.abort();
    if (sent) rmSync(queueFile(this.d.root), { force: true });
    else this.saveQueue();
  }

  saveQueue(): void {
    if (!this.sendAllowed() || this.queue.length === 0) return;
    try {
      mkdirSync(telemetryDir(this.d.root), { recursive: true });
      const ev = this.queue.slice(-QUEUE_MAX);
      const inflight = this.inflight !== null && ev.length === this.queue.length ? this.inflight : null;
      writeJsonAtomic(queueFile(this.d.root), JSON.stringify({ v: SCHEMA_VERSION, ev, ...(inflight !== null ? { inflight } : {}) }));
    } catch {

    }
  }

  private loadQueue(): void {
    const file = queueFile(this.d.root);
    if (!existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as { ev?: unknown; inflight?: unknown } | null;
      const list = raw !== null && typeof raw === "object" && Array.isArray(raw.ev) ? raw.ev : [];
      let kept = 0;
      for (const e of list.slice(-QUEUE_MAX)) {
        if (checkEvent(e) === "" && this.fresh(e as TelEvent)) {
          this.queue.push(e as TelEvent);
          kept++;
        }
      }
      const f = raw !== null && typeof raw === "object" ? (raw.inflight as { id?: unknown; n?: unknown } | undefined) : undefined;
      if (kept === list.length && f !== undefined && typeof f.id === "string" && BATCH_ID_RE.test(f.id) && typeof f.n === "number" && Number.isInteger(f.n) && f.n >= 1 && f.n <= kept) this.inflight = { id: f.id, n: f.n };
    } catch {

    }
    rmSync(file, { force: true });
  }

  runBench(): void {
    if (!this.enabled || this.sim !== null) return;
    try {
      const w = new Worker(new URL("./telemetryBench.ts", import.meta.url), { workerData: { telemetryBench: true }, resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 } });
      w.unref();
      const cut = setTimeout(() => void w.terminate(), 15_000);
      cut.unref?.();
      w.once("message", (m: unknown) => {
        const tps = m !== null && typeof m === "object" ? (m as { tps?: unknown }).tps : undefined;
        if (typeof tps === "number" && Number.isInteger(tps) && tps > 0 && tps < 1_000_000_000) this.sim = tps;
        clearTimeout(cut);
        void w.terminate();
      });
      w.once("error", () => clearTimeout(cut));
    } catch {

    }
  }

  command(arg: string): string {
    const want = arg.trim().toLowerCase();
    if (want === "off") {
      saveTelemetrySetting(this.d.settingsFile, "off");
      this.settingsOff = true;
      this.settingsAt = this.now();
      this.turnOff("settings");
      return t("телеметрия выключена: ничего не собирается и не отправляется, то, что ждало отправки, удалено");
    }
    if (want === "on") {
      const forced = processOff(this.d.flags, this.d.env);
      if (forced === "flag") return t("телеметрия выключена флагом --no-telemetry: включится при запуске без него");
      if (forced === "env") return t("телеметрия выключена переменной DDNET_AI_TELEMETRY: включится при запуске без неё");
      if (forced === "test") return t("телеметрия выключена: бот запущен из тестов");
      saveTelemetrySetting(this.d.settingsFile, "on");
      this.settingsOff = false;
      this.settingsAt = this.now();
      this.off = null;
      return t("телеметрия включена");
    }
    if (want === "newid") {
      if (!this.enabled) return t("телеметрия выключена: id не нужен");
      try {

        this.lastId = resetInstallId(this.d.root);
        this.queue = [];
        this.inflight = null;
        this.clearCounts();
        dropWaiting(this.d.root);
      } catch (err) {
        return t("новый id не записался: {err}", { err: err instanceof Error ? err.message : String(err) });
      }
      return t("телеметрия: новый случайный id, старый больше нигде не хранится");
    }
    if (want !== "") return "!telemetry on | off | newid";
    if (!this.enabled) {
      const why = this.off === "flag" ? "--no-telemetry" : this.off === "env" ? "DDNET_AI_TELEMETRY" : this.off === "test" ? "tests" : "settings.json";
      return t("телеметрия выключена ({why}); !telemetry on включает", { why });
    }
    const id = readInstallId(this.d.root, false);
    return t("телеметрия включена: id {id}, в очереди {n}; !telemetry off выключает, !telemetry newid даёт новый id", { id: id === null ? "-" : `${id.slice(0, 8)}…`, n: this.queue.length });
  }
}

function solveOnThread(c: string, bits: number): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const end = (n: string | null): void => {
      if (done) return;
      done = true;
      clearTimeout(cut);
      void w.terminate();
      resolve(n);
    };
    const w = new Worker(new URL("./telemetryPow.ts", import.meta.url), { workerData: { telemetryPow: true, c, bits, maxMs: POW_TIME_MS }, resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 } });
    w.unref();
    const cut = setTimeout(() => end(null), POW_TIME_MS + 5000);
    cut.unref?.();
    w.once("message", (m: unknown) => end(m !== null && typeof m === "object" && typeof (m as { n?: unknown }).n === "string" ? (m as { n: string }).n : null));
    w.once("error", () => end(null));
    w.once("exit", () => end(null));
  });
}

async function defaultMasterRows(root: string, fetchImpl: typeof fetch): Promise<ServerRow[] | null> {
  const { fetchMaster, loadMasterCache } = await import("./serverPick.ts");
  const file = path.join(root, "runs", "master-cache.json");
  const cached = loadMasterCache(file, Date.now(), MASTER_CACHE_MS);
  if (cached !== null) return cached.rows;
  try {
    return await fetchMaster(fetchImpl, file);
  } catch {
    return null;
  }
}
