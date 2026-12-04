import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as http from "node:http";

export const PAGE_KEY_ENV = "DDNET_AI_PAGE_KEY";
export const PAGE_KEY_PREFIX = "/s/";
export const PAGE_PROOF_PATH = "/proof/";
const KEY = /^[0-9a-f]{64}$/;
const NONCE = /^[0-9a-f]{64}$/;

export function pageKeyFor(phone: boolean, env: NodeJS.ProcessEnv, make: () => string = () => randomBytes(32).toString("hex")): { key: string; given: boolean } | null {
  if (!phone && env.DDNET_AI_LAUNCHER !== "android") return null;
  const v = env[PAGE_KEY_ENV];
  if (typeof v === "string" && KEY.test(v)) return { key: v, given: true };
  return { key: make(), given: false };
}

export function sameKey(sent: string | undefined, key: string): boolean {
  if (typeof sent !== "string" || sent.length > 512) return false;
  return timingSafeEqual(createHash("sha256").update(sent).digest(), createHash("sha256").update(key).digest());
}

export function pageLink(base: string, key: string): string {
  return `${base}${PAGE_KEY_PREFIX}${key}/`;
}

export function underKey(path: string, key: string): string | null {
  if (!path.startsWith(PAGE_KEY_PREFIX)) return null;
  const end = path.indexOf("/", PAGE_KEY_PREFIX.length);
  if (end < 0) return null;
  return sameKey(path.slice(PAGE_KEY_PREFIX.length, end), key) ? path.slice(end) : null;
}

export function proofNonce(path: string): string | null {
  if (!path.startsWith(PAGE_PROOF_PATH)) return null;
  const n = path.slice(PAGE_PROOF_PATH.length);
  return NONCE.test(n) ? n : null;
}

export const PROOF_LABEL = "ddnet-ai page proof";
export function pageProof(key: string, nonce: string, port: number): string {
  return createHmac("sha256", key).update(`${PROOF_LABEL}\n${port}\n${nonce}`).digest("hex");
}

const ROUTES = "api|cmd|clips|assets|skins|page-fonts|icon|manifest";
const ABSOLUTE = new RegExp(`(["'\`]|url\\(|href=")\\/(?=(?:${ROUTES})(?:[/.?'"\`-]|$))`, "g");
export const PAGE_FETCH = "if(typeof window.fetch==='function'){const fetch0=window.fetch.bind(window);window.fetch=async(...a)=>{const r=await fetch0(...a);if(r.status===401)location.reload();return r}}";

const GONE_RU = "Бот перезапустился, и ссылка этой страницы больше не действует: у каждого запуска своя. Новая открывается сама; если нет, набери в Termux: ddnet-ai --link";
const GONE_EN = "The bot restarted, and the link of this page no longer works: each start has its own. The new one opens by itself; if not, type in Termux: ddnet-ai --link";
export const PAGE_FETCH_PHONE = `if(typeof window.fetch==='function'){const fetch0=window.fetch.bind(window);const KEYED=location.pathname.startsWith('/s/');let gone=false;window.fetch=async(...a)=>{if(gone)throw new TypeError('the page key is gone');const r=await fetch0(...a);if(!KEYED){if(r.status===401)location.reload()}else if(r.status===403&&!gone&&(await r.clone().text())===''){gone=true;try{const p=document.createElement('p');p.textContent=LANG==='ru'?'${GONE_RU}':'${GONE_EN}';p.style.cssText='margin:24px;font:18px/1.5 sans-serif;color:#e4e4e7';document.body.replaceChildren(p);document.body.style.background='#18181b'}catch{}}return r}}`;
export function phonePage(page: string): string {
  return page.replace(ABSOLUTE, "$1").replace(PAGE_FETCH, () => PAGE_FETCH_PHONE);
}

export function checkPage(port: number, key: string, timeoutMs = 2000): Promise<"ours" | "other" | "none"> {
  const nonce = randomBytes(32).toString("hex");
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: `${PAGE_PROOF_PATH}${nonce}`, agent: false, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size <= 256) chunks.push(c);
      });
      res.on("end", () => {
        const got = Buffer.concat(chunks).toString("utf8");
        resolve(res.statusCode === 200 && sameKey(got, pageProof(key, nonce, port)) ? "ours" : "other");
      });
      res.on("error", () => resolve("other"));
    });
    req.on("timeout", () => {
      req.destroy();
      resolve("none");
    });
    req.on("error", () => resolve("none"));
  });
}

export async function waitForPage(port: number, key: string, ms: number): Promise<"ours" | "other" | "none"> {
  const until = Date.now() + ms;
  for (;;) {
    const r = await checkPage(port, key);
    if (r !== "none" || Date.now() >= until) return r;
    await new Promise((ok) => setTimeout(ok, 1000));
  }
}

export function keyLine(lang: string, which: "link" | "hint" | "tty"): string {
  const ru = lang === "ru";
  if (which === "link") return ru ? "ссылка на окно бота: без неё телефон его не открывает" : "the bot window's link: the phone does not open it without it";
  if (which === "hint") return ru ? "окно бота открывается только по своей ссылке: ddnet-ai --link" : "the bot window opens only through its link: ddnet-ai --link";
  return ru ? "ссылку на окно бота видно только в терминале: запусти бота в нём или через ddnet-ai" : "the bot window's link is shown only in a terminal: start the bot in one, or with ddnet-ai";
}
