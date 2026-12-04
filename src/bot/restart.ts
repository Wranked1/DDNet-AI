import { mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { writeJsonAtomic } from "./atomicWrite.ts";
import { isAuto } from "./serverPick.ts";

export const RESTART_EXIT = 75;

export const RESTART_GAP_MS = 10_000;
export const RESTART_WINDOW_MS = 10 * 60_000;
export const RESTART_MAX = 6;

export type RestartVerdict = { ok: true } | { ok: false; why: "soon" | "many"; waitMs: number };

export function restartVerdict(history: readonly number[], now: number, startedAt: number): RestartVerdict {
  const recent = history.filter((at) => Number.isFinite(at) && at <= now && now - at < RESTART_WINDOW_MS);
  const last = Math.max(startedAt, ...recent);

  const since = now - last;
  if (since >= 0 && since < RESTART_GAP_MS) return { ok: false, why: "soon", waitMs: RESTART_GAP_MS - since };
  if (recent.length >= RESTART_MAX) {
    const oldest = Math.min(...recent.slice().sort((a, b) => b - a).slice(0, RESTART_MAX));
    return { ok: false, why: "many", waitMs: Math.max(1000, oldest + RESTART_WINDOW_MS - now) };
  }
  return { ok: true };
}

export function readRestartHistory(file: string): number[] {
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).slice(-50) : [];
  } catch {
    return [];
  }
}

export function noteRestart(file: string, now: number): void {
  try {
    const kept = readRestartHistory(file).filter((at) => at <= now && now - at < RESTART_WINDOW_MS);

    mkdirSync(dirname(file), { recursive: true });
    writeJsonAtomic(file, JSON.stringify([...kept, now]));
  } catch {

  }
}

export function restartHeld(readyLine: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  return readyLine || (typeof env.DDNET_AI_LAUNCHER === "string" && env.DDNET_AI_LAUNCHER.trim() !== "");
}

export function relaunchArgs(argv: readonly string[]): string[] {
  return [...argv.filter((a) => a !== "--no-open" && a !== "--setup"), "--no-open"];
}

export const RESTART_KEYS = ["server", "password", "brain", "proxy", "dummyProxy", "lan", "dummy", "dummyName", "dummyClan", "dummySkin", "name", "clan", "skin"] as const;
export type RestartKey = (typeof RESTART_KEYS)[number];
export type LaunchView = Record<RestartKey, string>;

const SECOND_BOTS: ReadonlySet<RestartKey> = new Set(["dummyName", "dummyClan", "dummySkin", "dummyProxy"]);

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
const onWord = (v: unknown): boolean => v === true || v === 1 || (typeof v === "string" && ["on", "true", "yes", "1"].includes(v.trim().toLowerCase()));

export function launchView(s: Record<string, unknown>): LaunchView {
  return {
    server: typeof s.server === "string" && !isAuto(s.server) ? s.server.trim() : "auto",
    password: text(s.password),
    brain: text(s.brain),
    proxy: text(s.proxy),
    dummyProxy: text(s.dummyProxy),
    lan: onWord(s.lan) ? "on" : "off",
    dummy: onWord(s.dummy) ? "on" : "off",
    dummyName: text(s.dummyName),

    dummyClan: text(s.dummyClan) === "-" ? "" : text(s.dummyClan),
    dummySkin: text(s.dummySkin) === "-" ? "" : text(s.dummySkin),
    name: text(s.name),
    clan: text(s.clan),
    skin: text(s.skin),
  };
}

export function restartPending(launched: LaunchView, now: LaunchView, running: Partial<LaunchView>, flagged: ReadonlySet<string> = new Set()): RestartKey[] {
  const out: RestartKey[] = [];
  const secondBot = (running.dummy ?? launched.dummy) === "on";
  for (const k of RESTART_KEYS) {
    if (flagged.has(k)) continue;
    const want = now[k];
    if (want === launched[k]) continue;
    if (running[k] !== undefined && running[k] === want) continue;
    if (SECOND_BOTS.has(k) && !secondBot) continue;
    out.push(k);
  }
  return out;
}

export function settingsReader(file: string, now: () => number = Date.now): () => Record<string, unknown> | null {
  let key = "";
  let readAt = 0;
  let last: Record<string, unknown> | null = null;
  return () => {
    let st;
    try {
      st = statSync(file);
    } catch {
      key = "";
      last = null;
      return null;
    }
    const k = `${st.mtimeMs}:${st.size}`;
    const at = now();
    if (k === key && at - readAt >= 0 && at - readAt < 5000) return last;
    readAt = at;
    try {
      const v: unknown = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      last = v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      last = null;
    }
    key = k;
    return last;
  };
}

export const RESTART_LABELS: Record<RestartKey, string> = {
  server: "сервер",
  password: "пароль сервера",
  brain: "мозг",
  proxy: "прокси",
  dummyProxy: "прокси второго бота",
  lan: "доступ с телефона",
  dummy: "второй бот",
  dummyName: "ник второго бота",
  dummyClan: "клан второго бота",
  dummySkin: "скин второго бота",
  name: "ник",
  clan: "клан",
  skin: "скин",
};

export function launchLiveLines(before: Record<string, unknown>, after: Record<string, unknown>, ctx: { dummyRunning: boolean }): { key: string; line: string }[] {
  const out: { key: string; line: string }[] = [];
  const changed = (k: string): string | null => {
    if (!Object.prototype.hasOwnProperty.call(after, k)) return null;
    const v = text(after[k]);
    if (v === text(before[k]) || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(v)) return null;
    return v;
  };
  const name = changed("name");
  if (name !== null && name !== "" && !ctx.dummyRunning) out.push({ key: "name", line: `!nick ${name}` });
  const clan = changed("clan");
  if (clan !== null && !ctx.dummyRunning) out.push({ key: "clan", line: `!clan ${clan === "" ? "-" : clan}` });
  const skin = changed("skin");
  if (skin !== null) out.push({ key: "skin", line: `!skin ${skin === "" ? "default" : skin}` });
  if (ctx.dummyRunning) {
    const dClan = changed("dummyClan");
    if (dClan !== null) out.push({ key: "dummyClan", line: `!d clan ${dClan === "" ? "-" : dClan}` });
    const dSkin = changed("dummySkin");
    if (dSkin !== null) out.push({ key: "dummySkin", line: `!d skin ${dSkin === "" ? "-" : dSkin}` });
  }
  return out;
}

export function identityRefused(reply: string): boolean {
  return /(?:^|: )(?:the nick is 1 to \d+ bytes|the clan is at most \d+ bytes|not a skin name DDNet accepts)$/.test(String(reply).trim());
}
