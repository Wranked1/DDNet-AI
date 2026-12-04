export type Flags = Record<string, string | undefined>;

export function isPhone(platform: string, flags: Flags): boolean {
  return platform === "android" || flags.phone !== undefined;
}

const on = (v: unknown): boolean => v === true || v === 1 || (typeof v === "string" && ["on", "true", "yes", "1"].includes(v.trim().toLowerCase()));

export function phoneSearchWanted(flags: Flags, saved: Record<string, unknown>): boolean {
  if (flags["phone-search"] !== undefined) return on(flags["phone-search"]);
  return on(saved.phoneSearch);
}

export const PHONE_SEARCH_MIN = 10;

export const SEARCH_MAX_MIN = 1440;
export function searchBudgetMs(quietPhone: boolean, saved: Record<string, unknown>): number | undefined {
  const v = saved.soloSearchMin;
  const n = typeof v === "number" ? v : typeof v === "string" && /^[0-9]{1,4}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  if (Number.isFinite(n) && n >= 0) return Math.min(Math.round(n), SEARCH_MAX_MIN) * 60_000;
  if (typeof v === "string" && v.trim().toLowerCase() === "off") return undefined;
  return quietPhone ? PHONE_SEARCH_MIN * 60_000 : undefined;
}

export const PHONE_DUMMY = "phoneDummy";
export function phoneDummy(dummyFlag: string | undefined, off: (v: string) => boolean, saved: Record<string, unknown> = {}): boolean {
  if (dummyFlag !== undefined) return !off(dummyFlag);
  return on(saved.dummy) && on(saved[PHONE_DUMMY]);
}

export function phoneLaunch<T extends Record<string, unknown>>(s: T): T {
  return { ...s, dummy: phoneDummy(undefined, () => false, s) ? "on" : "off" };
}

export function phoneLine(lang: string, which: "banner" | "pcDummy" | "dummyCost", o: { bots?: number; search?: boolean } = {}): string {
  const ru = lang === "ru";
  if (which === "banner") {
    const two = o.bots === 2;
    const bots = ru ? (two ? "два бота (больше расход батареи)" : "один бот") : two ? "two bots (more battery use)" : "one bot";
    const search = o.search === true ? (ru ? "поиск в фоне включён" : "the search in the background is on") : ru ? "без поиска в фоне (ddnet-ai --search включает)" : "no search in the background (ddnet-ai --search turns it on)";
    return ru ? `телефон: ${bots}, ${search}` : `phone: ${bots}, ${search}`;
  }
  if (which === "pcDummy") return ru ? "на телефоне второй бот включается отдельно: переключатель «Второй бот» на странице бота (или флаг --dummy)" : "on a phone the second bot is turned on separately: the \"Second bot\" switch on the bot's page (or the --dummy flag)";
  return ru
    ? "второй бот на телефоне включится после перезапуска. Два бота тратят примерно вдвое больше процессора и батареи и сильнее греют телефон (замер на тестовой машине: 7,5% ядра и 309 МБ памяти на двоих, у одного 3,3% и около 200 МБ)"
    : "the second bot on the phone starts after a restart. Two bots use about twice the CPU and battery and warm the phone more (measured on a test machine: 7.5% of a core and 309 MB of memory for two, 3.3% and about 200 MB for one)";
}
