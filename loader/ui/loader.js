// The loader's page: the release card, one big button and the progress the
// Rust side reports. Everything that touches the disk or the network is a
// command in src-tauri/src/main.rs; the page passes no paths and no
// addresses, only "install", "launch", "choose a folder".
(function () {
  "use strict";

  const STR = {
    ru: {
      installer: "установщик",
      tip_tg: "Официальный канал: t.me/aiddnet",
      tip_gh: "Оригинал и релизы: github.com/Wranked1/DDNet-AI",
      minimize: "Свернуть",
      close: "Закрыть",
      title: "Установка DDNet AI",
      sub: "Скачает последний релиз с GitHub, проверит его и запустит бота. Дальше бот обновляется сам.",
      k_version: "Версия",
      k_news: "Что нового",
      k_folder: "Папка",
      k_shortcut: "Ярлык",
      change: "Изменить",
      desktop: "На рабочем столе",
      startmenu: "в меню «Пуск» он будет всегда",
      by: "DDNet AI by Wranked1. Официально только здесь:",
      confirm_t: "Остановить установку и закрыть?",
      confirm_s: "Скачанное останется: в следующий раз установка продолжится с того же места.",
      confirm_no: "Продолжить",
      confirm_yes: "Закрыть",
      b_checking: "ПРОВЕРЯЮ…",
      b_install: "УСТАНОВИТЬ",
      b_update: "ОБНОВИТЬ",
      b_launch: "ЗАПУСТИТЬ",
      b_retry: "ПОВТОРИТЬ",
      b_working: "УСТАНАВЛИВАЮ…",
      b_starting: "ЗАПУСКАЮ…",
      mb: "МБ",
      mbs: "МБ/с",
      sec: "с",
      min: "мин",
      no_notes: "в описании релиза нет списка изменений",
      no_release: "нет связи с GitHub",
      s_checking: "Проверяю последний релиз на GitHub…",
      s_install: "Готово к установке.",
      s_same: "Установлена последняя версия.",
      s_newer: "Установлена версия новее релиза: бот обновился сам.",
      s_older: "Есть новая версия: {tag}.",
      s_unknown: "Установку не проверить: релиз можно поставить поверх.",
      s_offline_launch: "Нет связи с GitHub: запущу установленную версию.",
      s_rate_launch: "GitHub временно ограничил запросы: запущу установленную версию.",
      s_failed_launch: "Последний релиз не проверился: запущу установленную версию.",
      s_starting: "Запускаю бота…",
      p_sums: "Беру контрольные суммы SHA256SUMS.txt…",
      p_download: "Скачиваю ddnet-ai.zip",
      p_resume: "Докачиваю ddnet-ai.zip",
      p_verify: "Сверяю SHA-256 с SHA256SUMS.txt…",
      p_extract: "Распаковываю файлы",
      p_apply: "Раскладываю файлы по местам…",
      p_shortcuts: "Создаю ярлыки…",
      p_done: "Готово, запускаю бота…",
      p_cancelled: "Остановлено. Нажми ещё раз: докачаю с того же места.",
      n_installed: "установлена {v}",
      n_launch_anyway: "запустить установленную",
      n_retry: "проверить снова",
      n_cancel: "отменить",
      n_shortcut_failed: "Ярлык не создался: {d}",
      n_almost: "Почти готово: файлы встают на места, не закрывай окно.",
      n_closing: "Закроюсь сам, как только файлы встанут на места. Если зависло, закрой ещё раз через минуту, чтобы выйти принудительно.",
      e_offline: "Нет связи с GitHub. Проверь интернет и нажми «Повторить».",
      e_rate_limited: "GitHub временно ограничил запросы с этого адреса (60 в час без входа). Попробуй после {time}.",
      e_rate_limited_nt: "GitHub временно ограничил запросы с этого адреса (60 в час без входа). Попробуй через час.",
      e_http: "GitHub ответил ошибкой {d}. Попробуй чуть позже.",
      e_bad: "Ответ GitHub не похож на релиз DDNet AI: {d}",
      e_sums: "Файл контрольных сумм релиза (SHA256SUMS.txt) не подходит, поэтому ничего не скачано и не установлено: {d}",
      e_checksum: "Файл не совпал с контрольной суммой из SHA256SUMS.txt. Ничего не установлено, файл удалён: нажми ещё раз, чтобы скачать заново.",
      e_running: "DDNet AI сейчас открыт. Закрой его (и бота) и нажми ещё раз.",
      e_in_use: "Файл в папке DDNet AI занят другой программой (бот, редактор или антивирус). Закрой её и нажми ещё раз.",
      e_blocked: "В папке DDNet AI мешает ссылка или файл на месте папки: {d}",
      e_disk: "Не хватает места на диске: нужно около 500 МБ.",
      e_denied: "Нет прав на запись в эту папку. Выбери другую.",
      e_unsafe: "В архиве опасный путь, установка отменена: {d}",
      e_layout: "Архив не похож на релиз DDNet AI: {d}",
      e_launch: "Не смог запустить DDNet AI.exe: {d}",
      e_busy: "Подожди, установка ещё идёт (в этом или в другом окне установщика).",
      e_io: "Ошибка: {d}",
    },
    en: {
      installer: "installer",
      tip_tg: "Official channel: t.me/aiddnet",
      tip_gh: "The original and its releases: github.com/Wranked1/DDNet-AI",
      minimize: "Minimize",
      close: "Close",
      title: "Install DDNet AI",
      sub: "Downloads the latest release from GitHub, checks it and starts the bot. The bot updates itself after that.",
      k_version: "Version",
      k_news: "What's new",
      k_folder: "Folder",
      k_shortcut: "Shortcut",
      change: "Change",
      desktop: "On the desktop",
      startmenu: "the Start menu always gets one",
      by: "DDNet AI by Wranked1. Official only here:",
      confirm_t: "Stop the install and close?",
      confirm_s: "What is downloaded stays: next time the install goes on from there.",
      confirm_no: "Keep going",
      confirm_yes: "Close",
      b_checking: "CHECKING…",
      b_install: "INSTALL",
      b_update: "UPDATE",
      b_launch: "LAUNCH",
      b_retry: "RETRY",
      b_working: "INSTALLING…",
      b_starting: "STARTING…",
      mb: "MB",
      mbs: "MB/s",
      sec: "s",
      min: "min",
      no_notes: "the release notes have no list of changes",
      no_release: "no connection to GitHub",
      s_checking: "Checking GitHub for the latest release…",
      s_install: "Ready to install.",
      s_same: "The latest version is installed.",
      s_newer: "The installed version is newer than the release: the bot updated itself.",
      s_older: "A new version is out: {tag}.",
      s_unknown: "The install cannot be checked: the release can go over it.",
      s_offline_launch: "No connection to GitHub: the installed version will start.",
      s_rate_launch: "GitHub is limiting requests for now: the installed version will start.",
      s_failed_launch: "The latest release could not be checked: the installed version will start.",
      s_starting: "Starting the bot…",
      p_sums: "Getting the checksums, SHA256SUMS.txt…",
      p_download: "Downloading ddnet-ai.zip",
      p_resume: "Resuming ddnet-ai.zip",
      p_verify: "Checking SHA-256 against SHA256SUMS.txt…",
      p_extract: "Unpacking files",
      p_apply: "Putting the files in place…",
      p_shortcuts: "Making the shortcuts…",
      p_done: "Done, starting the bot…",
      p_cancelled: "Stopped. Press again to resume from where it stopped.",
      n_installed: "installed: {v}",
      n_launch_anyway: "launch the installed one",
      n_retry: "check again",
      n_cancel: "cancel",
      n_shortcut_failed: "The shortcut was not made: {d}",
      n_almost: "Almost done: the files are going in place, keep the window open.",
      n_closing: "Closing by itself as soon as the files are in place. If it hangs, close again in a minute to force it.",
      e_offline: "No connection to GitHub. Check the internet and press Retry.",
      e_rate_limited: "GitHub is limiting requests from this address for now (60 an hour without signing in). Try after {time}.",
      e_rate_limited_nt: "GitHub is limiting requests from this address for now (60 an hour without signing in). Try in an hour.",
      e_http: "GitHub answered with error {d}. Try again a bit later.",
      e_bad: "GitHub's answer does not look like a DDNet AI release: {d}",
      e_sums: "The release's checksum file (SHA256SUMS.txt) is not right, so nothing was downloaded or installed: {d}",
      e_checksum: "The file did not match its checksum in SHA256SUMS.txt. Nothing was installed and the file was deleted: press again to download it anew.",
      e_running: "DDNet AI is open right now. Close it (and the bot) and press again.",
      e_in_use: "A file in the DDNet AI folder is held by another program (the bot, an editor or an antivirus). Close it and press again.",
      e_blocked: "Something in the DDNet AI folder is in the way, a link or a file where a folder belongs: {d}",
      e_disk: "Not enough disk space: about 500 MB is needed.",
      e_denied: "No permission to write to this folder. Pick another one.",
      e_unsafe: "The archive has an unsafe path, the install is cancelled: {d}",
      e_layout: "The archive does not look like a DDNet AI release: {d}",
      e_launch: "Could not start DDNet AI.exe: {d}",
      e_busy: "Wait, an install is still running (in this or another installer window).",
      e_io: "Error: {d}",
    },
  };

  const $ = (id) => document.getElementById(id);
  const T = window.__TAURI__;
  if (!T || !T.core) return;
  const invoke = (cmd, args) => T.core.invoke(cmd, args);

  let lang = "ru";
  let L = STR.ru;
  const t = (key, vars) => {
    let s = L[key] ?? STR.en[key] ?? key;
    for (const [k, v] of Object.entries(vars || {})) s = s.split(`{${k}}`).join(String(v));
    return s;
  };

  // info: the folder and what is in it; check: the release (undefined while
  // the first check runs, null when it failed); mode: what the button does.
  // closing: a close was asked while the files were being moved; the Rust
  // side closes the window once they are in place.
  const state = { info: null, check: undefined, mode: "checking", desktop: true, closing: false };

  function translate() {
    document.documentElement.lang = lang;
    for (const el of document.querySelectorAll("[data-t]")) el.textContent = t(el.dataset.t);
    for (const el of document.querySelectorAll("[data-tt]")) el.title = t(el.dataset.tt);
  }

  const MB = 1048576;
  const mb = (b) => (b / MB).toFixed(1);
  const short = (v) => String(v || "").slice(0, 7);
  const locale = () => (lang === "ru" ? "ru-RU" : "en-GB");
  function day(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    try {
      return new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long", year: "numeric" }).format(d);
    } catch {
      return String(iso).slice(0, 10);
    }
  }
  const clock = (unix) => new Date(unix * 1000).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  function eta(left, speed) {
    if (!(speed > 0) || !(left > 0)) return "";
    const s = Math.ceil(left / speed);
    return s >= 90 ? `~${Math.ceil(s / 60)} ${t("min")}` : `~${s} ${t("sec")}`;
  }

  // ---- drawing -------------------------------------------------------------

  function renderInfo() {
    const i = state.info;
    $("v-dir").textContent = i.dir;
    $("v-dir").title = i.dir;
    setSwitch(state.desktop);
    $("app-name").title = i.loader ? `DDNet AI Installer v${i.loader}` : "";
  }

  function renderRelease() {
    const c = state.check;
    if (c === undefined) {
      $("v-tag").textContent = "…";
      $("v-meta").textContent = "";
      $("v-notes").textContent = "…";
      return;
    }
    if (c === null) {
      $("v-tag").textContent = "-";
      $("v-meta").textContent = t("no_release");
      $("v-notes").textContent = "-";
      $("v-notes").title = "";
      return;
    }
    $("v-tag").textContent = c.tag;
    const when = day(c.published_at);
    $("v-meta").textContent = `${mb(c.size)} ${t("mb")}${when ? " · " + when : ""}`;
    $("v-notes").textContent = c.notes || t("no_notes");
    $("v-notes").title = c.notes || "";
  }

  // label, icon, disabled, the smaller "busy" label
  const BUTTON = {
    checking: ["b_checking", "ic-loader-circle spin", true, true],
    install: ["b_install", "ic-download", false, false],
    update: ["b_update", "ic-refresh-cw", false, false],
    launch: ["b_launch", "ic-play", false, false],
    retry: ["b_retry", "ic-rotate-cw", false, false],
    working: ["b_working", "ic-loader-circle spin", true, true],
    starting: ["b_starting", "ic-check", true, true],
  };

  function setMode(m) {
    state.mode = m;
    const [label, icon, disabled, wait] = BUTTON[m];
    $("go-lbl").textContent = t(label);
    $("go-ic").className = `ic ${icon}`;
    $("go").disabled = disabled;
    $("go").classList.toggle("wait", wait);
    const busy = m === "working" || m === "starting";
    $("b-dir").disabled = busy || m === "checking";
    $("sw-desktop").disabled = busy;
    $("tee").classList.toggle("bob", m === "working" || m === "checking");
  }

  function status(text, num) {
    $("st-text").textContent = text || "";
    $("st-num").textContent = num || "";
  }

  // null hides the bar, "ind" runs it without a known end, 0..1 fills it.
  function bar(frac) {
    const wrap = $("bar-wrap");
    wrap.classList.toggle("idle", frac === null);
    wrap.classList.toggle("ind", frac === "ind");
    $("bar").style.width = typeof frac === "number" ? `${(Math.max(0, Math.min(1, frac)) * 100).toFixed(1)}%` : "";
  }

  function linkBtn(text, fn) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "linkbtn";
    b.textContent = text;
    b.addEventListener("click", fn);
    return b;
  }

  // The line under the button: text and link buttons.
  function note(parts) {
    const n = $("note");
    n.textContent = "";
    for (const p of parts) if (p) n.append(p);
  }

  function errText(e) {
    const code = e && typeof e === "object" && e.code ? e.code : "io";
    const d = e && typeof e === "object" ? e.detail || "" : String(e);
    if (code === "rate_limited") return e.reset ? t("e_rate_limited", { time: clock(e.reset) }) : t("e_rate_limited_nt");
    const key = `e_${code}`;
    return t(STR.en[key] ? key : "e_io", { d });
  }

  function showErr(e) {
    const box = $("err");
    if (!e) {
      box.hidden = true;
      box.textContent = "";
      box.title = "";
      return;
    }
    box.textContent = errText(e);
    box.title = (e && e.detail) || "";
    box.hidden = false;
  }

  function setSwitch(on) {
    const s = $("sw-desktop");
    s.classList.toggle("on", on);
    s.setAttribute("aria-checked", on ? "true" : "false");
  }

  // ---- what the button does ------------------------------------------------

  // The button for a known release and install.
  function decide() {
    const c = state.check;
    bar(null);
    const inst = c.version ? t("n_installed", { v: short(c.version) }) : "";
    switch (c.relation) {
      case "none":
        setMode("install");
        status(t("s_install"));
        note([]);
        break;
      case "same":
      case "newer":
        setMode("launch");
        status(t(c.relation === "same" ? "s_same" : "s_newer"));
        note([inst]);
        break;
      default:
        setMode("update");
        status(c.relation === "older" ? t("s_older", { tag: c.tag }) : t("s_unknown"));
        note([inst ? `${inst} · ` : "", linkBtn(t("n_launch_anyway"), () => launch())]);
    }
  }

  // No release known: launch what is installed, or ask to retry.
  function offline(e) {
    bar(null);
    if (state.info && state.info.exe) {
      setMode("launch");
      const code = e && e.code;
      status(t(code === "rate_limited" ? "s_rate_launch" : !code || code === "offline" ? "s_offline_launch" : "s_failed_launch"));
      // not a plain network failure: say what GitHub answered
      if (e && code !== "offline" && code !== "rate_limited") showErr(e);
      const inst = state.info.version ? `${t("n_installed", { v: short(state.info.version) })} · ` : "";
      note([inst, linkBtn(t("n_retry"), () => check())]);
    } else {
      setMode("retry");
      status("");
      note([]);
      if (e) showErr(e);
    }
  }

  async function check() {
    setMode("checking");
    showErr(null);
    note([]);
    bar("ind");
    status(t("s_checking"));
    try {
      state.check = await invoke("check");
      renderRelease();
      decide();
    } catch (e) {
      state.check = null;
      renderRelease();
      offline(e);
    }
  }

  // After a failure or a folder change: the Rust side's view, no network.
  async function refresh() {
    try {
      const s = await invoke("status");
      state.info = s.info;
      if (s.check) state.check = s.check;
      renderInfo();
    } catch {
      // keep what is shown
    }
    if (state.check) decide();
    else offline(null);
  }

  // From the unzip on, the files go into the folder: a close waits for the end.
  const MOVING = new Set(["extract", "apply", "shortcuts", "done"]);
  let lastPhase = "";
  function onProgress(p) {
    if (MOVING.has(p.phase) && !MOVING.has(lastPhase)) {
      $("confirm").hidden = true;
      note([t(state.closing ? "n_closing" : "n_almost")]);
    }
    switch (p.phase) {
      case "sums":
        bar("ind");
        status(t("p_sums"));
        break;
      case "download": {
        bar(p.total ? p.done / p.total : "ind");
        const nums = [`${mb(p.done)} / ${mb(p.total)} ${t("mb")}`];
        if (p.speed > 0) nums.push(`${mb(p.speed)} ${t("mbs")}`, eta(p.total - p.done, p.speed));
        status(t(p.resumed ? "p_resume" : "p_download"), nums.filter(Boolean).join(" · "));
        if (lastPhase !== "download") note([linkBtn(t("n_cancel"), () => invoke("cancel"))]);
        break;
      }
      case "verify":
        if (lastPhase !== "verify") note([]);
        bar(p.total ? p.done / p.total : "ind");
        status(t("p_verify"), p.total ? `${Math.floor((p.done * 100) / p.total)}%` : "");
        break;
      case "extract":
        bar(p.total ? p.done / p.total : "ind");
        status(t("p_extract"), `${p.done} / ${p.total}`);
        break;
      case "apply":
        bar("ind");
        status(t("p_apply"));
        break;
      case "shortcuts":
        bar("ind");
        status(t("p_shortcuts"));
        break;
      case "done":
        bar(1);
        status(t("p_done"));
        break;
    }
    lastPhase = p.phase;
  }

  async function install() {
    setMode("working");
    showErr(null);
    note([]);
    lastPhase = "";
    const ch = new T.core.Channel();
    ch.onmessage = onProgress;
    let r;
    try {
      r = await invoke("install", { desktop: state.desktop, onProgress: ch });
    } catch (e) {
      await refresh();
      if (e && e.code === "cancelled") status(t("p_cancelled"));
      else showErr(e);
      return;
    }
    // closed during the layout: the window goes away now, nothing is launched
    if (state.closing) return;
    if (r && r.shortcut_error) note([t("n_shortcut_failed", { d: r.shortcut_error })]);
    await launch(true);
  }

  async function launch(afterInstall) {
    setMode("starting");
    if (!afterInstall) {
      showErr(null);
      status(t("s_starting"));
    }
    try {
      await invoke("launch");
    } catch (e) {
      await refresh();
      showErr(e);
    }
  }

  // ---- wiring --------------------------------------------------------------

  $("go").addEventListener("click", () => {
    if (state.mode === "install" || state.mode === "update") install();
    else if (state.mode === "launch") launch(false);
    else if (state.mode === "retry") check();
  });

  $("b-dir").addEventListener("click", async () => {
    try {
      const r = await invoke("choose_dir");
      if (!r) return;
      state.info = r.info;
      if (r.check) state.check = r.check;
      renderInfo();
      showErr(null);
      if (state.check) decide();
      else offline(null);
    } catch (e) {
      showErr(e);
    }
  });

  $("sw-desktop").addEventListener("click", () => {
    state.desktop = !state.desktop;
    setSwitch(state.desktop);
  });

  for (const el of document.querySelectorAll("[data-link]")) {
    el.addEventListener("click", () => invoke("open_link", { which: el.dataset.link }));
  }

  // The Rust side says whether it closes now; while the files are being
  // moved it closes by itself once they are in place.
  async function quit() {
    $("confirm").hidden = true;
    let now = true;
    try {
      now = await invoke("quit");
    } catch {
      // closing anyway
    }
    if (now === false) {
      state.closing = true;
      note([t("n_closing")]);
    }
  }

  // The close button, and Alt+F4 or the taskbar (the Rust side holds those
  // back during an install and sends "close-asked").
  function askClose() {
    if (state.mode !== "working") quit();
    else if (MOVING.has(lastPhase)) quit();
    else $("confirm").hidden = false;
  }

  $("w-min").addEventListener("click", () => invoke("minimize"));
  $("w-close").addEventListener("click", askClose);
  $("confirm-no").addEventListener("click", () => {
    $("confirm").hidden = true;
  });
  $("confirm-yes").addEventListener("click", quit);
  if (T.event && T.event.listen) T.event.listen("close-asked", askClose).catch(() => {});

  // A page reload in the middle of an install would lose the progress: no
  // reload keys, no browser menu.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("confirm").hidden) $("confirm").hidden = true;
    if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && (e.key === "r" || e.key === "R"))) e.preventDefault();
  });
  document.addEventListener("contextmenu", (e) => e.preventDefault());

  async function start() {
    try {
      state.info = await invoke("info");
    } catch {
      state.info = { lang: "ru", dir: "", default_dir: "", exe: false, version: "", desktop: true, loader: "" };
    }
    lang = state.info.lang === "en" ? "en" : "ru";
    L = STR[lang];
    state.desktop = state.info.desktop !== false;
    translate();
    renderInfo();
    renderRelease();
    setMode("checking");
    // Drawn: let the window show itself. A timer, not requestAnimationFrame:
    // a hidden window gets no animation frames.
    setTimeout(() => invoke("ready").catch(() => {}), 40);
    await check();
  }

  start();
})();
