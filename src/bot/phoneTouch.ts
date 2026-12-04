export type PhoneTouchTexts = { tourView: string; tourClips: string; foot: string };

const RU: PhoneTouchTexts = {
  tourView: "Так бот видит сервер. Два пальца меняют масштаб, один двигает экран. Касание ти ставит камеру за ним.",
  tourClips: "Клипы моментов игры и все дуэли со счётом.",
  foot: "касание ти: следить за ним · два пальца: масштаб",
};

const EN_TEXTS: PhoneTouchTexts = {
  tourView: "The server as the bot sees it. Two fingers zoom, one finger moves the screen. A tap on a tee puts the camera on it.",
  tourClips: "Clips of moments of the game and every duel with its score.",
  foot: "tap a tee: follow it · two fingers: zoom",
};

export function phoneTouchTexts(lang: string): PhoneTouchTexts {
  return lang === "ru" ? RU : EN_TEXTS;
}

export const PC_TOUR_VIEW = "t('Так бот видит сервер. Колесо мыши меняет масштаб, клик по ти ставит камеру за ним. Enter открывает чат, Tab дописывает ник или команду.')";
export const PC_TOUR_CLIPS = "t('Клипы моментов игры и все дуэли со счётом. Там же адреса для стрима в OBS: /overlay (только счёт) и /stream (игра целиком).')";
export const PC_FOOT = "<span>Enter в экране: чат · Tab: подсказки · удержание Tab: табло · клик по ти: следить за ним</span>";

export const PHONE_STYLE =
  '.hint:has(#overlayurl),.hint:has(#streamurl),.hint[data-t="@streamopts"],label:has(#s_ddnetData){display:none}' +
  "#ph_limit{flex:1;min-width:0;background:var(--field);color:var(--ink);border:1.5px solid var(--rule);border-radius:var(--r-ctl);padding:0 11px;font:inherit}";

declare const view: { zoomBy(k: number): void; zoom(): number } | null;
declare let drag: { x: number; y: number; id: number } | null;
declare let moved: number;
declare const zoomToSlider: (z: number) => number;

export function phoneTouchScript(): void {
  const cv = document.getElementById("cv");
  const slider = document.getElementById("zoom") as HTMLInputElement | null;
  if (cv === null) return;

  const host = cv.parentElement ?? cv;
  const at = new Map<number, { x: number; y: number }>();
  let span = 0;
  const gap = (): number => {
    const [a, b] = [...at.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  host.addEventListener(
    "pointerdown",
    (e) => {
      if (e.target !== cv || e.pointerType !== "touch") return;
      at.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (at.size !== 2) return;
      span = gap();
      try {
        moved = 99;
      } catch {

      }
    },
    true,
  );
  host.addEventListener(
    "pointermove",
    (e) => {
      const p = at.get(e.pointerId);
      if (e.target !== cv || p === undefined) return;
      p.x = e.clientX;
      p.y = e.clientY;
      if (at.size !== 2) return;
      e.stopImmediatePropagation();
      const now = gap();
      try {

        if (span >= 16 && now >= 16 && view !== null) {
          view.zoomBy(Math.min(2, Math.max(0.5, span / now)));
          if (slider !== null) slider.value = String(zoomToSlider(view.zoom()));
        }
      } catch {

      }
      span = now;
    },
    true,
  );
  const lift = (e: PointerEvent): void => {
    if (e.target !== cv || !at.delete(e.pointerId) || at.size !== 1) return;
    const [id, p] = [...at.entries()][0];
    try {
      drag = { x: p.x, y: p.y, id };
      moved = 99;
    } catch {

    }
  };
  host.addEventListener("pointerup", lift, true);
  host.addEventListener("pointercancel", lift, true);
}

export function withPhoneTouch(page: string, lang: string): string {
  const head = page.indexOf("</head>");
  const end = page.lastIndexOf("</body>");
  if (head < 0 || end < head) return page;
  const x = phoneTouchTexts(lang);

  const said = page
    .replace(PC_TOUR_VIEW, () => JSON.stringify(x.tourView))
    .replace(PC_TOUR_CLIPS, () => JSON.stringify(x.tourClips))
    .replace(PC_FOOT, () => `<span>${x.foot}</span>`);
  const h = said.indexOf("</head>");
  const e = said.lastIndexOf("</body>");
  const code = `(${phoneTouchScript.toString()})()`.replace(/<\/script/gi, "<\\/script");
  return said.slice(0, h) + `<style>${PHONE_STYLE}</style>` + said.slice(h, e) + `<script>${code}</script>` + said.slice(e);
}
