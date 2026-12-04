export type PhoneCardTexts = {
  title: string;
  solo: string;
  soloHint: string;
  limit: string;
  limitHint: string;
  none: string;
  min: string;
  off: string;
  low: string;
  lowHint: string;
  failed: string;

  heldLimit: string;
  heldBattery: string;
  more: string;

  battery: string;
  charging: string;
  limited: string;
};

const RU: PhoneCardTexts = {
  title: "Телефон",
  solo: "Соло-рейс: бот один проходит рейс-карту",
  soloHint: "Включён сразу: зайди на рейс-карту (Solo) и нажми «Рейс» на вкладке «Игра». Готовый маршрут бот бежит сразу; если его нет, ищет сам и пока бегает найденную часть.",
  limit: "Искать маршрут не дольше",
  limitHint: "Поиск маршрута нагружает процессор и греет телефон. Найденное сохраняется: в следующий заход на карту поиск продолжится с того же места.",
  none: "не искать",
  min: "мин",
  off: "без лимита",
  low: "Слабый телефон: бот думает реже",
  lowHint: "Включи, если на вкладке «Игра» горит «не успевает» или бот играет рывками.",
  failed: "бот не ответил",
  heldLimit: "Поиск маршрута этой карты остановлен: лимит вышел. Сам он начнётся только в следующий заход на карту.",
  heldBattery: "Поиск маршрута этой карты остановлен: батарея ниже 20%. Поставь телефон на зарядку, и здесь появится кнопка «Искать ещё».",
  more: "Искать ещё",
  battery: "Батарея: {n}%",
  charging: "заряжается",
  limited: "Android может остановить бота в фоне: в настройках приложения открой «Батарея» и выбери «Без ограничений».",
};

const EN_TEXTS: PhoneCardTexts = {
  title: "Phone",
  solo: "Solo race: the bot runs a race map alone",
  soloHint: "On from the start: join a race map (Solo) and press \"Race\" on the Game tab. A ready route is run at once; with none, the bot searches for one and runs the part it has found meanwhile.",
  limit: "Search for a route no longer than",
  limitHint: "The search loads the processor and warms the phone. What it found is kept: the next visit to the map goes on from there.",
  none: "no search",
  min: "min",
  off: "no limit",
  low: "Weak phone: the bot thinks less often",
  lowHint: "Turn it on if the Game tab shows \"can't keep up\" or the bot plays in jerks.",
  failed: "the bot did not answer",
  heldLimit: "The search for this map's route has stopped: the limit is spent. By itself it starts again only on the next visit to the map.",
  heldBattery: "The search for this map's route has stopped: the battery is below 20%. Put the phone on charge and the \"Search on\" button shows here.",
  more: "Search on",
  battery: "Battery: {n}%",
  charging: "charging",
  limited: "Android may stop the bot in the background: in the app's settings open Battery and choose Unrestricted.",
};

export function phoneCardTexts(lang: string): PhoneCardTexts {
  return lang === "ru" ? RU : EN_TEXTS;
}

export const PHONE_LIMIT_CHOICES = [0, 5, 10, 30, 60];

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function phoneCardHtml(x: PhoneCardTexts): string {
  const options = [...PHONE_LIMIT_CHOICES.map((m) => `<option value="${m}">${m === 0 ? esc(x.none) : `${m} ${esc(x.min)}`}</option>`), `<option value="off">${esc(x.off)}</option>`].join("");
  return (
    `<div class="card" id="phonecard">\n` +
    ` <div class="k">${esc(x.title)}</div>\n` +
    ` <div class="ac-row"><label class="check"><input type="checkbox" id="ph_solo"> ${esc(x.solo)}</label></div>\n` +
    ` <div class="hint">${esc(x.soloHint)}</div>\n` +
    ` <div class="ac-row" style="margin-top:10px"><span class="ac-title" style="flex:none">${esc(x.limit)}</span><select id="ph_limit">${options}</select></div>\n` +
    ` <div class="hint">${esc(x.limitHint)}</div>\n` +
    ` <div class="ac-row" id="ph_held" style="margin-top:10px" hidden><span class="ac-title" id="ph_heldtext"></span><button type="button" id="ph_more">${esc(x.more)}</button></div>\n` +
    ` <div class="ac-row" style="margin-top:10px"><label class="check"><input type="checkbox" id="ph_low"> ${esc(x.low)}</label></div>\n` +
    ` <div class="hint">${esc(x.lowHint)}</div>\n` +
    ` <div class="hint" id="ph_batt" style="margin-top:10px" hidden></div>\n` +
    ` <span class="k" id="ph_note" style="margin:0"></span>\n` +
    `</div>\n`
  );
}

export function phoneCardScript(x: { min: string; failed: string; heldLimit: string; heldBattery: string; battery: string; charging: string; limited: string }): void {
  const solo = document.getElementById("ph_solo") as HTMLInputElement | null;
  const limit = document.getElementById("ph_limit") as HTMLSelectElement | null;
  const low = document.getElementById("ph_low") as HTMLInputElement | null;
  const note = document.getElementById("ph_note");
  const held = document.getElementById("ph_held");
  const heldText = document.getElementById("ph_heldtext");
  const more = document.getElementById("ph_more") as HTMLButtonElement | null;
  const batt = document.getElementById("ph_batt");
  if (solo === null || limit === null || low === null || note === null || typeof window.fetch !== "function") return;
  let busy = 0;
  type Panel = { soloSwitch?: boolean; soloSearchMin?: number; soloSearchHold?: string; phone?: { battery?: number; charging?: boolean; unrestricted?: boolean | null } };

  const told = (p: Panel): void => {
    if (held !== null && heldText !== null && more !== null) {
      const why = p.soloSearchHold;
      held.hidden = why !== "limit" && why !== "battery";
      heldText.textContent = why === "battery" ? x.heldBattery : why === "limit" ? x.heldLimit : "";
      more.hidden = why !== "limit";
    }
    if (batt !== null) {
      const ph = p.phone;
      const n = ph !== undefined && ph !== null && typeof ph.battery === "number" ? ph.battery : null;

      const lim = ph !== undefined && ph !== null && ph.unrestricted === false;
      batt.hidden = n === null && !lim;
      if (n !== null && ph !== undefined) batt.textContent = x.battery.replace("{n}", String(n)) + (ph.charging === true ? `, ${x.charging}` : "") + (lim ? `. ${x.limited}` : "");
      else if (lim) batt.textContent = x.limited;
    }
  };
  const show = (d: { status?: { lowCpu?: boolean; panel?: Panel } } | null): void => {
    if (d !== null && typeof d === "object" && d.status !== undefined && d.status !== null && typeof d.status === "object") told(d.status.panel ?? {});
    if (busy > 0 || d === null || typeof d !== "object" || d.status === undefined || d.status === null || typeof d.status !== "object") return;
    const p = d.status.panel ?? {};
    solo.checked = p.soloSwitch === true;
    low.checked = d.status.lowCpu === true;
    const want = typeof p.soloSearchMin === "number" ? String(p.soloSearchMin) : "off";
    if (![...limit.options].some((o) => o.value === want)) {
      const o = document.createElement("option");
      o.value = want;
      o.textContent = `${want} ${x.min}`;
      limit.insertBefore(o, limit.options[limit.options.length - 1]);
    }
    if (document.activeElement !== limit) limit.value = want;
  };
  const fetch0 = window.fetch.bind(window);
  window.fetch = async (...a: Parameters<typeof fetch>): Promise<Response> => {
    const r = await fetch0(...a);
    try {
      if (a[0] === "api" && r.ok) void r.clone().json().then(show, () => {});
    } catch {

    }
    return r;
  };
  const send = async (line: string): Promise<void> => {
    busy++;
    note.textContent = "";
    try {
      const r = await fetch0("cmd", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ line }) });
      if (!r.ok) note.textContent = x.failed;
    } catch {
      note.textContent = x.failed;
    }
    busy--;

    const tick = (window as unknown as { tick?: () => unknown }).tick;
    if (typeof tick === "function") void tick();
  };
  solo.addEventListener("change", () => void send(`!solorace ${solo.checked ? "on" : "off"}`));
  low.addEventListener("change", () => void send(`!low ${low.checked ? "on" : "off"}`));
  limit.addEventListener("change", () => {
    limit.blur();
    void send(`!searchlimit ${limit.value}`);
  });

  if (more !== null) more.addEventListener("click", () => void send("!searchlimit more"));
}

const ANCHOR = '<div class="card" id="lanbox" hidden>';
export function withPhoneCard(page: string, lang: string): string {
  const at = page.indexOf(ANCHOR);
  const end = page.lastIndexOf("</body>");
  if (at < 0 || end < at) return page;
  const x = phoneCardTexts(lang);

  const code = `(${phoneCardScript.toString()})(${JSON.stringify({ min: x.min, failed: x.failed, heldLimit: x.heldLimit, heldBattery: x.heldBattery, battery: x.battery, charging: x.charging, limited: x.limited })})`.replace(/<\/script/gi, "<\\/script");
  return page.slice(0, at) + phoneCardHtml(x) + page.slice(at, end) + `<script>${code}</script>` + page.slice(end);
}
