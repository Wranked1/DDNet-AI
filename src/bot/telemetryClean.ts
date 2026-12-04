import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { HELD, heldRow } from "./heldHosts.ts";
import { canonIp, ip6Bytes, mappedV4 } from "./ipv6.ts";
import type { ServerRow } from "./serverPick.ts";
import { PING_BUCKETS } from "./telemetrySchema.ts";

export type Redactor = (text: string, mark?: string) => string;

export type CleanCtx = {

  root: string;

  secrets: readonly string[];

  dirs?: readonly string[];

  redact?: Redactor;
};

const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/g;
export const printable = (s: string): string => s.replace(INVISIBLE, "").replace(UNPRINTABLE, " ");

export const cut = (s: string, n: number): string => (s.length <= n ? s : Array.from(s).slice(0, n).join("").slice(0, n).replace(/[\ud800-\udbff]$/, ""));

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const SECRET_MIN = 3;

export const SECRET_ANYWHERE = 6;

export const COMMON_SKINS: ReadonlySet<string> = new Set(
  ["default", "bluekitty", "bluestripe", "brownbear", "cammo", "cammostripes", "coala", "limekitty", "pinky", "redbopp", "redstripe", "saddo", "toptri", "twinbop", "twintri", "warpaint", "x_ninja", "x_spec", "greensward", "greyfox", "nanami", "beast", "giraffe", "jeet", "kintaro", "mermydon", "mermydon-coala", "Robin Hood", "santa_bluekitty", "santa_cammo", "santa_coala", "santa_default", "santa_limekitty", "santa_pinky", "santa_redstripe", "santa_saddo", "santa_toptri", "santa_twinbop", "santa_twintri", "santa_warpaint", "dino", "dragon", "fox", "hammie-chew", "hammie-redstripe", "hammie-twintri", "kitty_bluestripe", "kitty_brownbear", "kitty_cammo", "kitty_cammostripes", "kitty_coala", "kitty_default", "kitty_pinky", "kitty_redbopp", "kitty_redstripe", "kitty_saddo", "kitty_toptri", "kitty_twinbop", "kitty_twintri", "kitty_warpaint"].map((s) => s.toLowerCase()),
);

export function foldCase(text: string): string {
  let lower = text.toLowerCase();
  if (lower.length !== text.length) {
    lower = "";
    for (const ch of text) {
      const l = ch.toLowerCase();
      lower += l.length === ch.length ? l : ch;
    }
  }
  return lower.replace(/ς/g, "σ");
}

const WORD_END = /[\p{L}\p{N}]$/u;
const WORD_START = /^[\p{L}\p{N}]/u;

export function makeRedactor(secrets: readonly string[]): Redactor {
  const cores: string[] = [];
  for (const raw of secrets) {
    if (typeof raw !== "string") continue;
    const s = printable(raw).trim();
    cores.push(s, s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""));
  }
  const list = [...new Set(cores.filter((s) => s.length >= SECRET_MIN).map(foldCase))].sort((a, b) => b.length - a.length);
  if (list.length === 0) return (text) => text;
  const parts = list.map((f) => {
    const whole = f.length < SECRET_ANYWHERE;
    return { f, head: whole && WORD_START.test(f), tail: whole && WORD_END.test(f) };
  });
  return (text, mark = "<x>") => {
    let out = text;
    let lower = foldCase(out);
    const markLower = foldCase(mark);
    for (const { f, head, tail } of parts) {
      let at = lower.indexOf(f);
      while (at >= 0) {
        const end = at + f.length;

        if ((head && WORD_END.test(out.slice(Math.max(0, at - 2), at))) || (tail && WORD_START.test(out.slice(end, end + 2)))) {
          at = lower.indexOf(f, at + 1);
          continue;
        }
        out = out.slice(0, at) + mark + out.slice(end);
        lower = lower.slice(0, at) + markLower + lower.slice(end);
        at = lower.indexOf(f, at + mark.length);
      }
    }
    return out;
  };
}

let lastRedactor: { key: string; fn: Redactor } | null = null;
function redactorFor(secrets: readonly string[]): Redactor {
  const key = secrets.join("\u0000");
  if (lastRedactor === null || lastRedactor.key !== key) lastRedactor = { key, fn: makeRedactor(secrets) };
  return lastRedactor.fn;
}

export function redactKnown(text: string, secrets: readonly string[], mark = "<x>"): string {
  return redactorFor(secrets)(text, mark);
}

const HELD_MARK = "\u0001";

const ROOT_MARK = "\u0002";
const DIR_MARK = "\u0003";

const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");

const CODE_FILE = /^[A-Za-z0-9._-]{1,48}\.(?:m?js|cjs|ts|mts|cts|node|json)$/;

const CODE_PLACE = /^(?!.*(?:^|\/)\.{1,2}(?:\/|[:.,;!?)]*$))(?:(?:src|app|tools|test|node_modules)\/[A-Za-z0-9._@/-]*|start\.mjs)(?::\d+){0,2}[.,;:!?)]*$|^\(?node:[a-z_/-][a-z_/.-]*(?::\d+){0,2}\)?[.,;:!?]*$/;

const existsCache = new Map<string, boolean>();
function existsUnder(root: string, rel: string): boolean {
  const key = `${root}\u0000${rel}`;
  let v = existsCache.get(key);
  if (v === undefined) {
    try {
      v = root !== "" && existsSync(path.join(root, rel));
    } catch {
      v = false;
    }
    if (existsCache.size > 500) existsCache.clear();
    existsCache.set(key, v);
  }
  return v;
}

export function cleanPath(raw: string, root: string): string {
  let p = raw;
  if (/^file:\/\//i.test(p)) {
    try {
      p = decodeURIComponent(p.replace(/^file:\/\/(localhost)?/i, ""));
    } catch {
      return "<path>";
    }
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
  }
  p = norm(p);
  const r = norm(root);
  const win = /^[A-Za-z]:\//.test(p) || /^[A-Za-z]:\//.test(r);
  const lower = (s: string): string => (win ? s.toLowerCase() : s);
  let rel: string | null = null;
  if (r !== "" && lower(p).startsWith(`${lower(r)}/`)) rel = p.slice(r.length + 1);
  else {

    const lp = p.toLowerCase();
    const nm = lp.lastIndexOf("/node_modules/");
    if (nm >= 0) rel = p.slice(nm + 1);
    else {
      const at = Math.max(lp.lastIndexOf("/src/"), lp.lastIndexOf("/app/"), lp.lastIndexOf("/tools/"));
      if (at >= 0 && existsUnder(root, p.slice(at + 1))) rel = p.slice(at + 1);
    }
  }
  if (rel === null || !/^(?:src|app|tools|test|node_modules)\/|^start\.mjs$/.test(rel)) return "<path>";

  const parts = rel.split("/");
  if (!parts.every((x, i) => x !== "." && x !== ".." && (i === parts.length - 1 ? CODE_FILE.test(x) : /^[A-Za-z0-9._@-]{1,40}$/.test(x)))) return "<path>";
  return parts.join("/");
}

function dirForms(dir: string): string[] {
  const d = dir.replace(/[\\/]+$/, "");
  if (d.length < 2) return [];
  const slash = d.replace(/\\/g, "/");
  const forms = new Set([d, slash, d.replace(/\//g, "\\")]);
  for (const f of [slash]) {
    const lead = /^[A-Za-z]:/.test(f) ? "/" : "";
    try {
      forms.add(`file://${lead}${encodeURI(f)}`);
    } catch {

    }
    forms.add(`file://${lead}${f}`);
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

const dirsReCache = new Map<string, RegExp | null>();
function dirsRe(dirs: readonly string[]): RegExp | null {
  const key = dirs.join("\u0000");
  let re = dirsReCache.get(key);
  if (re === undefined) {
    const forms = [...new Set(dirs.flatMap(dirForms))].sort((a, b) => b.length - a.length);
    re = forms.length === 0 ? null : new RegExp(forms.map(escapeRe).join("|"), "gi");
    if (dirsReCache.size > 20) dirsReCache.clear();
    dirsReCache.set(key, re);
  }
  return re;
}

const FILE_URL_RE = /file:\/\/[^\s'"`()<>]+/gi;
const Q = "'\"\\x60()<>";
const EXT = "\\.(?=[A-Za-z0-9]{0,7}[A-Za-z])[A-Za-z0-9]{1,8}(?![A-Za-z0-9])";
const LAST_WIN = `(?:[^\\\\/\\n${Q}|*?:]*?${EXT}|[^\\\\/\\s${Q}|*?:]*)`;
const LAST_POSIX = `(?:[^/\\n${Q}:]*?${EXT}|[^/\\s${Q}:]*)`;
const WIN_PATH_RE = new RegExp(`\\b[A-Za-z]:[\\\\/](?:[^\\\\/\\n${Q}|*?:]*[\\\\/])*${LAST_WIN}`, "g");
const UNC_RE = new RegExp(`\\\\\\\\[^\\\\\\n${Q}|*?:]+(?:\\\\[^\\\\\\n${Q}|*?:]*(?=\\\\))*(?:\\\\${LAST_WIN})?`, "g");
const POSIX_PATH_RE = new RegExp(`(?<![\\p{L}\\p{N}_.<>:/-])(?:~|\\.{1,2})?\\/(?:[^/\\n${Q}:]*\\/)+${LAST_POSIX}`, "gu");

const ROOT_PATH_RE = new RegExp(`\\u0002((?:[\\\\/][^\\\\/\\n${Q}|*?:]*(?=[\\\\/]))*[\\\\/]${LAST_WIN})`, "g");

const DIR_PATH_RE = /\u0003[^\n'"`()<>|*?]*/g;
const URL_RE = /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s'"`<>]+/gi;
const EMAIL_RE = /[^\s'"`<>@()]+@[^\s'"`<>@()]+\.[^\s'"`<>@()]+/g;

const NET_HOST_RE = /\b(ENOTFOUND|EAI_AGAIN|EAI_FAIL|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|getaddrinfo|lookup)(\s+)(?=[A-Za-z0-9\u0001-]*[A-Za-z\u0001])[A-Za-z0-9\u0001-]+(?:\.[A-Za-z0-9\u0001-]+)+\.?/g;
const IPV4_RE = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?(?![\d.])/g;
const IPV6_RE = /\[?(?<![0-9a-f:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,7}:|(?:[0-9a-f]{1,4}:){1,6}:[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,5}(?::[0-9a-f]{1,4}){1,2}|(?:[0-9a-f]{1,4}:){1,4}(?::[0-9a-f]{1,4}){1,3}|(?:[0-9a-f]{1,4}:){1,3}(?::[0-9a-f]{1,4}){1,4}|(?:[0-9a-f]{1,4}:){1,2}(?::[0-9a-f]{1,4}){1,5}|[0-9a-f]{1,4}:(?::[0-9a-f]{1,4}){1,6}|::(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4})(?:%\w+)?(?![0-9a-f:])\]?(?::\d{1,5})?/gi;

const QUOTED_RE = /'[^'\n]*'|"[^"\n]*"|`[^`\n]*`|«[^»\n]*»|“[^”\n]*”|„[^“”\n]*[“”]/g;

const TOKEN_RE = /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g;
const HEX_RE = /\b[0-9a-f]{16,}\b/gi;
const LONG_NUM_RE = /\d{9,}/g;

const LEFT_PATH_RE = /[^\s]*[\\/][^\s]*/g;

const keepTail = (fn: (m: string) => string) => (m: string): string => {
  const tail = /[.,;!?]+$/.exec(m)?.[0] ?? "";
  return fn(m.slice(0, m.length - tail.length)) + tail;
};

export function scrubText(raw: unknown, ctx: CleanCtx, max = 200): string {
  const redact = ctx.redact ?? redactorFor(ctx.secrets);
  let s = printable(typeof raw === "string" ? raw : String(raw));

  const rootRe = dirsRe(ctx.root === "" ? [] : [ctx.root]);
  if (rootRe !== null) s = s.replace(rootRe, ROOT_MARK);
  const otherRe = dirsRe(ctx.dirs ?? []);
  if (otherRe !== null) s = s.replace(otherRe, DIR_MARK);
  s = redact(s, HELD_MARK);
  s = s.replace(QUOTED_RE, "'…'");
  s = s.replace(ROOT_PATH_RE, (_m, rel: string) => cleanPath(`${ctx.root}/${rel.replace(/\\/g, "/").replace(/^\/+/, "")}`, ctx.root));
  s = s.replace(DIR_PATH_RE, "<path>");
  s = s.replace(FILE_URL_RE, keepTail((m) => cleanPath(m, ctx.root)));
  s = s.replace(URL_RE, keepTail(() => "<url>"));
  s = s.replace(EMAIL_RE, keepTail(() => "<email>"));
  s = s.replace(UNC_RE, keepTail(() => "<path>"));
  s = s.replace(WIN_PATH_RE, keepTail((m) => cleanPath(m, ctx.root)));
  s = s.replace(POSIX_PATH_RE, keepTail((m) => cleanPath(m, ctx.root)));
  s = s.replace(NET_HOST_RE, "$1$2<host>");
  s = s.replace(IPV4_RE, "<ip>");
  s = s.replace(IPV6_RE, (m) => (/[0-9a-f]:|:[0-9a-f]|::/i.test(m) && (m.match(/:/g)?.length ?? 0) >= 2 ? "<ip>" : m));
  s = s.replace(TOKEN_RE, "<tok>");
  s = s.replace(HEX_RE, "<hex>");
  s = s.replace(LONG_NUM_RE, "<n>");
  s = s.replace(LEFT_PATH_RE, (tok) => (CODE_PLACE.test(tok) ? tok : "<path>"));
  s = s.replaceAll(ROOT_MARK, "<path>").replaceAll(DIR_MARK, "<path>").replaceAll(HELD_MARK, "<x>");

  s = redact(s);
  return cut(s.replace(/\s+/g, " ").trim(), max);
}

const cleanFn = (fn: string): string => {
  const f = fn.trim();
  return /^(?:async |new )?[A-Za-z0-9_$.<>[\] -]{1,60}$/.test(f) && !/[/\\]/.test(f) ? f : "<fn>";
};

function cleanLoc(loc: string, root: string): string {
  const l = loc.trim();
  if (l === "<anonymous>" || l === "native" || l === "unknown location") return l;
  if (/^eval at /.test(l) || l.startsWith("index ")) return "<eval>";
  const m = /^(.*?)(?::(\d{1,7}))?(?::(\d{1,7}))?$/.exec(l);
  if (m === null) return "<path>";
  const file = m[1];
  const at = `${m[2] !== undefined ? `:${m[2]}` : ""}${m[3] !== undefined ? `:${m[3]}` : ""}`;
  if (/^node:[a-z_/.-]{1,80}$/.test(file) || /^electron\/js2c\/[a-z_/.-]{1,60}$/.test(file)) return `${file}${at}`;
  return `${cleanPath(file, root)}${at}`;
}

export function cleanStack(stack: unknown, ctx: CleanCtx, max = 10): string[] {
  if (typeof stack !== "string") return [];
  const redact = ctx.redact ?? redactorFor(ctx.secrets);
  const out: string[] = [];
  for (const raw of stack.split("\n")) {
    const m = /^\s*at\s+(.+)$/.exec(raw);
    if (m === null) continue;
    const rest = printable(m[1]).trim();
    const paren = /^(.*?) \((.*)\)$/.exec(rest);
    const frame = paren === null ? `at ${cleanLoc(rest, ctx.root)}` : `at ${cleanFn(redact(paren[1]))} (${cleanLoc(paren[2], ctx.root)})`;

    out.push(cut(redact(frame), 160));
    if (out.length >= max) break;
  }
  return out;
}

export function rawErrorKey(err: unknown): string {
  const e = err instanceof Error ? err : null;
  const msg = (e !== null ? String(e.message) : String(err)).slice(0, 200).replace(/\d+/g, "#");
  const frames = e !== null && typeof e.stack === "string" ? e.stack.split("\n").filter((l) => /^\s*at\s/.test(l)).slice(0, 2).join("|") : "";
  return `${e?.name ?? typeof err}|${msg}|${frames}`;
}

export function errorFields(err: unknown, ctx: CleanCtx): { name: string; msg: string; stack: string[]; sig: string } {
  const e = err instanceof Error ? err : null;
  const rawName = e !== null ? (e.constructor?.name && e.constructor.name !== "Object" ? e.name || e.constructor.name : e.name) : typeof err;
  const name = typeof rawName === "string" && /^[A-Za-z_$][A-Za-z0-9_$]{0,39}$/.test(rawName) ? rawName : "Error";
  const msg = scrubText(e !== null ? e.message : err, ctx);
  const stack = cleanStack(e !== null ? e.stack : undefined, ctx);
  const sig = createHash("sha256")
    .update(`${name}|${msg.replace(/\d+/g, "#")}|${stack.slice(0, 3).map((f) => f.replace(/:\d+/g, "")).join("|")}`)
    .digest("hex")
    .slice(0, 8);
  return { name, msg, stack, sig };
}

export function warmCleaner(): void {
  const e = new Error("open 'C:\\w\\a b\\c.txt' at D:\\w\\x y.exe /w/a b/c.json \\\\h\\s\\f file:///w/x http://h.example/x a@b.example 10.0.0.1 ::1 ECONNREFUSED h.example tok0123456789abcdefghij 0123456789abcdef 12345678901");
  e.stack = `${e.message}\n    at f (/w/src/bot/a.ts:1:2)\n    at g (node:internal/x:3:4)`;
  errorFields(e, { root: "/w", secrets: ["warm-name"], dirs: ["/w/home"] });
}

export function cpuModel(raw: unknown, secrets: readonly string[] = []): string {
  if (typeof raw !== "string") return "";
  return redactKnown(raw, secrets, " ")
    .replace(/[^A-Za-z0-9 ()@.,+_/-]/g, " ")
    .split(/\s+/)
    .filter((w) => w !== "" && !/^[0-9A-Fa-f]{10,}$/.test(w) && !/\d{8,}/.test(w))
    .join(" ")
    .slice(0, 64)
    .trim();
}

export function ramBucket(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  const gb = bytes / 1024 ** 3;
  let b = 1;
  while (b < gb * 0.97 && b < 65_536) b *= 2;
  return b;
}

export function osVersion(release: unknown): string {
  const m = typeof release === "string" ? /^\d{1,6}(?:\.\d{1,6}){0,3}/.exec(release.trim()) : null;
  return m === null ? "" : m[0];
}

export const pingBucket = (ms: number): (typeof PING_BUCKETS)[number] | null => (Number.isFinite(ms) && ms > 0 ? (PING_BUCKETS.find((b) => ms <= b) ?? 999) : null);

export function privateAddress(host: string): boolean {
  const h = host.trim().replace(/^\[|\]$/g, "");
  const kind = isIP(h);
  if (kind === 4) {
    const o = h.split(".").map(Number);
    if (o.some((x) => !(x >= 0 && x <= 255))) return true;
    const [a, b] = o;
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && o[2] === 2) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && o[2] === 100) || (a === 203 && b === 0 && o[2] === 113) || a >= 224;
  }
  if (kind === 6) {
    const v4 = mappedV4(h);
    if (v4 !== null) return privateAddress(v4);
    const b = ip6Bytes(h);
    if (b === null) return true;
    const v4at = (i: number): string => `${b[i]}.${b[i + 1]}.${b[i + 2]}.${b[i + 3]}`;
    if (b.every((x) => x === 0)) return true;
    if (b.subarray(0, 15).every((x) => x === 0) && b[15] === 1) return true;
    if ((b[0] & 0xfe) === 0xfc) return true;
    if (b[0] === 0xfe && (b[1] & 0xc0) >= 0x80) return true;
    if (b[0] === 0xff) return true;
    if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true;

    if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true;

    if (b.subarray(0, 12).every((x) => x === 0)) return privateAddress(v4at(12));
    if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
      if (b[4] === 0x00 && b[5] === 0x01) return true;
      return privateAddress(v4at(12));
    }

    if (b[0] === 0x20 && b[1] === 0x02) return privateAddress(v4at(2));
    return false;
  }
  return true;
}

export function serverAddress(host: string, port: number): string | null {
  const h = host.trim().replace(/^\[|\]$/g, "");
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const kind = isIP(h);
  if (kind === 4) return `${h}:${port}`;
  if (kind === 6) {
    const v4 = mappedV4(h);
    return v4 !== null ? `${v4}:${port}` : `[${canonIp(h)}]:${port}`;
  }
  return null;
}

export type PublicServer = { a: string; n: string; gt: string; loc: string; c?: string };

export function publicServer(address: string | null, rows: readonly ServerRow[] | null, held: ReadonlySet<string> = HELD): PublicServer | null {
  if (address === null || rows === null) return null;
  const host = address.startsWith("[") ? address.slice(1, address.indexOf("]")) : address.slice(0, address.lastIndexOf(":"));
  if (privateAddress(host)) return null;
  const row = rows.find((r) => r.address === address);
  if (row === undefined || heldRow(row, held)) return null;
  const n = cut(printable(row.name).trim(), 64);
  if (n === "") return null;
  const out: PublicServer = { a: address, n, gt: cut(printable(row.gameType).trim(), 32), loc: /^[a-z:-]{0,16}$/.test(row.location) ? row.location : "" };
  const c = (row as ServerRow & { community?: unknown }).community;
  if (typeof c === "string" && /^[a-z0-9._-]{1,32}$/.test(c)) out.c = c;
  return out;
}

export function bundledMaps(dir: string): Set<string> {
  const out = new Set<string>();
  const walk = (d: string, depth: number): void => {
    if (depth > 4 || out.size > 2000) return;
    let list: import("node:fs").Dirent[];
    try {
      list = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      if (e.isDirectory()) walk(path.join(d, e.name), depth + 1);
      else if (e.isFile() && e.name.toLowerCase().endsWith(".map")) out.add(e.name.slice(0, -4));
    }
  };
  walk(dir, 0);
  return out;
}

export function mapAllowed(name: unknown, onPublicServer: boolean, bundled: ReadonlySet<string>): string | null {
  if (typeof name !== "string") return null;
  const n = cut(printable(name).trim(), 64);
  if (n === "" || n === "?") return null;
  return onPublicServer || bundled.has(n) ? n : null;
}
