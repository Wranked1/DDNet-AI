import { phoneTouchTexts } from "./phoneTouch.ts";

export type TourStep = { sel: string; h: string; p: string };

export function phoneTour(lang: string): TourStep[] {
  const ru = lang === "ru";
  return [
    { sel: ".game-grid>.card .view", h: ru ? "Экран игры" : "The game screen", p: phoneTouchTexts(lang).tourView },
    {
      sel: "#sbtns",
      h: ru ? "Что делает бот" : "What the bot does",
      p: ru
        ? "Кнопки выбирают, чем занят бот: драться там, где игра, держать вейблок, дуэль 1 на 1 или пройти карту (Горес, Рейс). «Стоп» останавливает бота, «Играть» запускает снова."
        : "The buttons choose what the bot does: fight where the game is, hold the wayblock, a 1 on 1 duel, or pass the map (Gores, Race). \"Stop\" stops the bot, \"Play\" starts it again.",
    },
    {
      sel: "#styleseg",
      h: ru ? "Что делает бот" : "What the bot does",
      p: ru
        ? "дефолт: дерётся там, где игра. ВБ: держит вейблок. дуэль: 1 на 1, включается и сама, когда бот принял дуэль."
        : "default: fights where the game is. WB: holds the wayblock. duel: 1 on 1, it also starts by itself when the bot accepts a duel.",
    },
    {
      sel: "#phonebar",
      h: ru ? "Кнопки под пальцем" : "Buttons under the thumb",
      p: ru
        ? "Пауза картинки (бот играет дальше), «Стоп» и «Играть», убиться (два касания), клип (последние 30 секунд уходят во вкладку «Записи») и смена игры."
        : "Pause the picture (the bot plays on), \"Stop\" and \"Play\", kill (two taps), clip (the last 30 seconds go to the \"Clips\" tab) and switch the game mode.",
    },
    {
      sel: '.tab[data-tab="cfg"]',
      h: ru ? "Настройки" : "Settings",
      p: ru
        ? "Ник, сервер и скин бота. В карточке «Телефон»: соло-рейс, сколько минут искать маршрут и режим для слабого телефона."
        : "The bot's nick, server and skin. The \"Phone\" card: the solo race, how many minutes to search for a route, and the mode for a weak phone.",
    },
    {
      sel: "#helpbtn",
      h: ru ? "Всё" : "That's all",
      p: ru
        ? "Этот тур открывается снова кнопкой «?». Бот играет и с выключенным экраном; остановить его можно в уведомлении. Оригинал бота бесплатный и только на github.com/Wranked1/DDNet-AI и в t.me/aiddnet: если скачал или купил в другом месте, скачай оттуда."
        : "This tour opens again with the \"?\" button. The bot plays with the screen off too; the notification stops it. The original bot is free and only at github.com/Wranked1/DDNet-AI and t.me/aiddnet: if you downloaded or bought it elsewhere, get it from there.",
    },
  ];
}

export const PC_TOUR = /\n const steps=\[\n[\s\S]*?\n \];\n const veil=\$\('#spot'\)/;

export const PHONE_FIT_STYLE =
  "#lanbox{display:none!important}" +
  "input[type=checkbox]{width:64px;height:44px;margin:0 -7px;border:7px solid transparent;background-clip:padding-box}" +
  "input[type=checkbox]::before{top:4px;left:4px;width:22px;height:22px}" +
  "input[type=checkbox]:checked,input[type=checkbox]:disabled{background-clip:padding-box}" +
  "input[type=checkbox]:checked::before{left:24px}" +
  "label.check,.ctl-low label.check{min-height:44px;font-size:14px}" +
  "button.mini{min-width:40px;min-height:40px;font-size:13px}" +
  ".olink{width:40px;height:40px}.olink .ol-ic{width:20px;height:20px}" +
  ".help-btn{width:40px;min-height:40px}#cmdsbtn{min-width:40px}#cplay{min-width:44px;min-height:44px}" +
  "html:not(.mini) .viewbar .grp button.ghost,html:not(.mini) .viewbar .grp .dd-btn{height:40px;min-height:40px}" +
  "input[type=range]{height:40px}" +
  "input[type=range]::-webkit-slider-thumb{width:24px;height:24px;margin-top:-9px}" +
  "html:not(.mini) table.ab input{height:40px}" +
  ".footline .origin a,#cdl{min-height:40px}#cdl{display:inline-flex;align-items:center;padding:0 8px}" +
  ".hint a,#credits a,.origin-hint a,.origin-line a{padding-block:13px}" +
  ".k,.hint,#credits,#credits b,#s_gfx,#knobs th,#knobs td.help{font-size:13px}" +
  ".footline{font-size:12.5px}" +
  "#ver,#sstoggle{font-size:12px}" +
  "html:not(.mini) .chat-lines{font-size:12px}";

export function withPhoneFit(page: string, lang: string): string {
  const head = page.indexOf("</head>");
  if (head < 0) return page;

  const toured = page.replace(PC_TOUR, () => `\n const steps=${JSON.stringify(phoneTour(lang)).replace(/<\/script/gi, "<\\/script")};\n const veil=$('#spot')`);
  const h = toured.indexOf("</head>");
  return toured.slice(0, h) + `<style>${PHONE_FIT_STYLE}</style>` + toured.slice(h);
}
