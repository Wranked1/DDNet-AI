// A stand-in for the Rust side, for preview pictures of the page in a plain
// browser (tools/preview.mjs): window.__TAURI__ with canned answers. Never
// part of the loader itself. ?state=install|download|launch|offline, ?lang=ru|en.
(function () {
  "use strict";
  const q = new URLSearchParams(location.search);
  const view = q.get("state") || "install";
  const lang = q.get("lang") === "en" ? "en" : "ru";
  const sha = "3db4d4b39f1ab6663d1ecf9482f19a135a00e952";
  const installed = view === "launch";
  const notes = {
    ru: "Правила баг-баунти в SECURITY.md: суммы наград убраны, награда на усмотрение мейнтейнера. Отчёты об уязвимостях теперь принимаются только через приватный GitHub advisory, не на почту.",
    en: "Bug bounty rules in SECURITY.md: the reward amounts are removed; rewards are at the maintainer's discretion. Vulnerability reports are now accepted only through a private GitHub advisory, not by email.",
  };
  const info = {
    lang,
    dir: "C:\\Users\\Player\\AppData\\Local\\DDNet AI",
    default_dir: "C:\\Users\\Player\\AppData\\Local\\DDNet AI",
    exe: installed,
    version: installed ? sha : "",
    desktop: true,
    loader: "1.0.0",
  };
  const check = {
    tag: "v2026.11.21.2",
    published_at: "2026-11-21T22:12:51Z",
    size: 155055975,
    notes: notes[lang],
    relation: installed ? "same" : "none",
    exe: installed,
    version: info.version,
  };
  class Channel {
    constructor() {
      this.onmessage = null;
    }
  }
  const handlers = {
    info: () => info,
    status: () => ({ info, check }),
    ready: () => null,
    check: () => (view === "offline" ? Promise.reject({ code: "offline", detail: "error sending request" }) : check),
    install: (args) => {
      const total = check.size;
      const done = Math.round(total * 0.43);
      args.onProgress.onmessage({ phase: "sums" });
      args.onProgress.onmessage({ phase: "download", done, total, speed: 9.4 * 1048576, resumed: false });
      return new Promise(() => {});
    },
  };
  window.__TAURI__ = {
    core: {
      Channel,
      invoke: (cmd, args) => Promise.resolve().then(() => (handlers[cmd] ? handlers[cmd](args) : null)),
    },
  };
  if (view === "download") {
    // press the button once the page has checked the release
    const press = () => {
      const go = document.getElementById("go");
      if (go && !go.disabled) go.click();
      else setTimeout(press, 30);
    };
    addEventListener("DOMContentLoaded", () => setTimeout(press, 30));
  }
})();
