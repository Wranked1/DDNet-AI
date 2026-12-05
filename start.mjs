import nodeModule from "node:module";
import os from "node:os";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const nodeMajor = Number.parseInt(process.versions.node.split(".")[0], 10);
if (nodeMajor < 24) {
  const env = process.env;
  const ru = /^ru/i.test(env.DDNET_AI_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale);
  console.error(
    ru
      ? `Нужен Node.js 24 или новее, у тебя v${process.versions.node}. Скачать: https://nodejs.org/`
      : `Node.js 24 or newer is needed, this is v${process.versions.node}. Download: https://nodejs.org/`,
  );
  process.exit(1);
}

try {
  const xdg = process.env.XDG_CACHE_HOME;
  const cacheRoot =
    process.platform === "win32" && process.env.LOCALAPPDATA ? process.env.LOCALAPPDATA : typeof xdg === "string" && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), ".cache");
  nodeModule.enableCompileCache?.(path.join(cacheRoot, "ddnet-ai-node"));
} catch {

}

const { detectLang, getLang, isLang, setLang, t } = await import("./src/i18n.ts");

const argv = process.argv.slice(2);
const flags = {};
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith("--")) continue;
  const key = argv[i].slice(2);
  const value = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
  flags[key] = value;
}

const CONTROL_NONCE = /^\S+$/.test(process.env.DDNET_AI_CONTROL_NONCE ?? "") ? process.env.DDNET_AI_CONTROL_NONCE : "";
const controlLine = (kind, rest = "") => console.log([kind, CONTROL_NONCE, rest].filter((p) => p !== "").join(" "));

async function findPolicies() {
  const { OBS_SIZE } = await import("./src/env/obs.ts");
  const { ACTION_SIZE } = await import("./src/env/action.ts");
  const fits = (parsed) =>
    parsed && parsed.shape && parsed.params !== undefined &&
    parsed.shape.inputs === OBS_SIZE && parsed.shape.outputs === ACTION_SIZE;
  const found = [];
  for (const dir of [HERE, path.join(HERE, "runs")]) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        for (const f of ["best.json", "latest.json"]) {
          if (existsSync(path.join(full, f))) found.push(path.join(full, f));
        }
      } else if (entry.endsWith(".json") && entry !== "package.json" && entry !== "package-lock.json") {
        try {
          if (fits(JSON.parse(readFileSync(full, "utf8")))) found.push(full);
        } catch {

        }
      }
    }
  }
  return found;
}

const { parseServer, rememberedValue } = await import("./src/bot/launchSettings.ts");

async function relaunch() {
  const { spawn } = await import("node:child_process");
  const { RESTART_EXIT, relaunchArgs } = await import("./src/bot/restart.ts");
  try {
    if (stdin.isTTY === true) stdin.setRawMode?.(false);
    stdin.pause();
  } catch {

  }

  process.on("uncaughtException", (err) => console.error(err));

  let child = null;
  let signalled = false;
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => {
      signalled = true;
      if (process.platform === "win32") return;
      try {
        child?.kill(sig);
      } catch {

      }
    });
  }

  try {
    (await import("node:v8")).setFlagsFromString("--expose-gc");
    const gc = (await import("node:vm")).runInNewContext("gc");
    if (typeof gc === "function") setTimeout(() => gc(), 1000).unref();
  } catch {

  }
  const args = [...process.execArgv, fileURLToPath(import.meta.url), ...relaunchArgs(argv)];
  for (;;) {
    const code = await new Promise((resolve) => {
      const failed = (err) => {
        console.error(t("не удалось запустить бота снова: {err}", { err: err instanceof Error ? err.message : String(err) }));
        resolve(1);
      };
      try {

        child = spawn(process.execPath, args, { stdio: ["inherit", "inherit", "inherit", "ipc"], env: { ...process.env, DDNET_AI_LAUNCHER: "restart" } });
        child.once("error", failed);
        child.once("exit", (c) => resolve(typeof c === "number" ? c : 1));
      } catch (err) {
        failed(err);
      }
    });
    child = null;
    if (code !== RESTART_EXIT || signalled) process.exit(code === RESTART_EXIT ? 0 : code);
  }
}

async function main() {
  const rl = createInterface({ input: stdin, output: stdout });

  const pending = [];
  let waiting = null;
  let closed = false;
  rl.on("line", (line) => {
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve(line);
    } else {
      pending.push(line);
    }
  });
  rl.on("close", () => {
    closed = true;
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve("");
    }
  });
  const readLine = () =>
    new Promise((resolve) => {
      if (pending.length > 0) resolve(pending.shift());
      else if (closed) resolve("");
      else waiting = resolve;
    });

  const askRaw = async (text) => {

    if (closed && pending.length === 0) return "";
    rl.setPrompt(text);
    rl.prompt();
    const answer = (await readLine()).trim();

    if (!stdin.isTTY) stdout.write("\n");
    return answer;
  };

  const settingsFile = path.join(HERE, "settings.json");

  const DAMAGED = Symbol("damaged");
  const readSettingsFile = () => {
    let text;
    try {
      text = readFileSync(settingsFile, "utf8");
    } catch {
      return null;
    }
    try {
      const v = JSON.parse(text.replace(/^\uFEFF/, ""));
      return v !== null && typeof v === "object" && !Array.isArray(v) ? v : DAMAGED;
    } catch {
      return DAMAGED;
    }
  };
  let saved = {};
  let settingsDamaged = false;
  if (flags.setup === undefined) {
    const got = readSettingsFile();
    settingsDamaged = got === DAMAGED;
    saved = got === null || got === DAMAGED ? {} : got;
  }
  const remembered = Object.keys(saved).length > 0;
  setLang(isLang(flags.lang) ? flags.lang : detectLang(process.env, saved.lang));

  const ask = async (question, fallback) => {
    if (flags[question.key] !== undefined) return flags[question.key];
    const kept = remembered ? rememberedValue(saved, question.key) : undefined;
    if (kept !== undefined) return kept;
    const suffix = fallback ? ` ${C.f}[${fallback}]${C.r}` : "";
    const answer = await askRaw(`  ${C.d}${question.text}${C.r}${suffix}${C.d}:${C.r} `);
    return answer.length > 0 ? answer : fallback;
  };

  const C = { d: "\x1b[2m", b: "\x1b[1m", g: "\x1b[38;5;108m", y: "\x1b[38;5;180m", bl: "\x1b[38;5;109m", f: "\x1b[38;5;242m", r: "\x1b[0m" };
  const line = (n) => `${C.f}${"\u2500".repeat(n)}${C.r}`;
  console.log(`
   ${C.g}\u256d\u2500\u2500\u2500\u256e${C.r}
   ${C.g}\u2502${C.r} ${C.b}\u25cf \u25cf${C.r} ${C.g}\u2502${C.r}   ${C.b}ddnet-ai${C.r}  ${C.f}${t("бот для DDNet, блок 1 на 1")}${C.r}
   ${C.g}\u2570\u2500\u2500\u2500\u256f${C.r}   ${C.f}${t("Enter: взять значение в скобках")}${C.r}
${line(56)}
`);

  const serverText = await ask({ key: "server", text: t("Сервер (ip:порт или auto)") }, "auto");

  const { isAuto, fetchMasterOrCache, pickBlockServer, readAvoid } = await import("./src/bot/serverPick.ts");
  const { terminalSafe } = await import("./src/bot/terminalSafe.ts");
  const avoidFile = path.join(HERE, "runs", "server-avoid.json");

  const masterCache = path.join(HERE, "runs", "master-cache.json");
  const autoServer = isAuto(serverText);
  let address = serverText;
  if (autoServer) {
    for (;;) {
      let pick = null;
      try {
        const rows = await fetchMasterOrCache(masterCache, { onCache: (ageMs) => console.log(t("мастера DDNet не отвечают, беру список из кэша ({h} ч назад)", { h: Math.max(1, Math.round(ageMs / 3600_000)) })) });
        pick = pickBlockServer(rows, { lang: getLang(), avoid: readAvoid(avoidFile) });
      } catch (err) {
        console.log(t("список серверов DDNet не загрузился: {err}", { err: err instanceof Error ? err.message : String(err) }));
      }
      if (pick !== null) {
        console.log(t("сервер выбран сам: {name} · {map} · {n} игроков", { name: terminalSafe(pick.name), map: terminalSafe(pick.map), n: pick.players }));
        address = pick.address;
        break;
      }
      console.log(t("живых блок-серверов не нашлось, ищу снова через 30 секунд"));
      await new Promise((r) => setTimeout(r, 30_000));
    }
  }
  const { host, port } = parseServer(address);
  const name = await ask({ key: "name", text: t("Ник бота") }, "AI-Tee");
  const clan = await ask({ key: "clan", text: t("Клан (пусто: без клана)") }, "");
  const skin = await ask({ key: "skin", text: t("Скин") }, "cammostripes");
  const password = await ask({ key: "password", text: t("Пароль сервера (пусто: без пароля)") }, "");

  let brainLabel = `${C.b}${t("скриптовый бот")}${C.r}`;
  const policies = await findPolicies();
  let policyFile;
  let usePlanner = flags.planner !== undefined;
  let bold = flags.bold !== undefined;
  if (flags.policy !== undefined) {
    policyFile = flags.policy;
  } else if (flags.scripted !== undefined || flags.planner !== undefined) {
    policyFile = null;
  } else if (remembered && saved.brain !== undefined) {
    usePlanner = saved.brain !== "scripted";
    bold = saved.brain === "bold";
    policyFile = null;
  } else if (policies.length === 0) {

    console.log(`\n${t("Обученных весов рядом не нашлось, играю планировщиком (он и так сильнее сети).")}`);
    console.log(`  p) ${t("планировщик")} ${C.f}${t("просчёт на полсекунды вперёд в настоящей физике")}${C.r} ${C.d}[${t("по умолчанию")}]${C.r}`);
    console.log(`  b) ${t("планировщик экспериментальный")} ${C.f}(${t("измерен слабее обычного на пять сигм, не бери")})${C.r}`);
    console.log(`  0) ${t("скриптовый бот без нейросети")} ${C.f}(${t("база для сравнения, играет слабо")})${C.r}`);
    const choice = (await askRaw(`  ${C.d}${t("Чем играть")}${C.r} ${C.f}[p]${C.r}${C.d}:${C.r} `)).trim().toLowerCase();
    policyFile = null;
    if (choice === "0") usePlanner = false;
    else {
      usePlanner = true;
      if (choice === "b") bold = true;
    }
  } else if (remembered && saved.brain !== undefined) {
    usePlanner = saved.brain !== "scripted";
    bold = saved.brain === "bold";
    policyFile = null;
  } else {
    console.log(`\n${t("Найденные веса:")}`);
    policies.forEach((p, i) => console.log(`  ${i + 1}) ${path.relative(HERE, p)}`));
    console.log(`  0) ${t("скриптовый бот без нейросети")}`);
    console.log(`  p) ${t("планировщик: просчитывает ходы вперёд в настоящей физике")} ${C.d}[${t("по умолчанию")}]${C.r}`);
    console.log(`  b) ${t("планировщик экспериментальный")} ${C.f}(${t("измерен слабее обычного на пять сигм, не бери")})${C.r}`);

    const choice = await askRaw(`  ${C.d}${t("Чем играть")}${C.r} ${C.f}[p]${C.r}${C.d}:${C.r} `);
    const trimmed = choice.trim().toLowerCase();
    if (trimmed === "b") {
      usePlanner = true;
      bold = true;
      policyFile = null;
    } else if (trimmed === "" || trimmed === "p") {
      usePlanner = true;
      policyFile = null;
    } else {
      const idx = Number.parseInt(trimmed, 10);
      policyFile = idx === 0 ? null : policies[idx - 1] ?? policies[0];
    }
  }

  try {

    let onDisk = saved;
    if (flags.setup !== undefined) {
      const got = readSettingsFile();
      settingsDamaged = got === DAMAGED;
      onDisk = got === null || got === DAMAGED ? {} : got;
    }
    const keep = typeof onDisk === "object" && onDisk !== null && !Array.isArray(onDisk) ? onDisk : {};

    if (settingsDamaged) {
      const aside = `${settingsFile}.bad-${Date.now()}`;
      renameSync(settingsFile, aside);
      console.log(t("settings.json не читается; сохранён как {file}, записаны новые настройки", { file: path.basename(aside) }));
    }

    const answers = JSON.stringify({ server: autoServer ? "auto" : serverText, name, clan, skin, password, brain: bold ? "bold" : usePlanner ? "planner" : "scripted" });

    writeFileSync(settingsFile, JSON.stringify({ ...keep, ...JSON.parse(answers) }, null, 2), { mode: 0o600 });
    if (process.platform !== "win32") {
      try {
        chmodSync(settingsFile, 0o600);
      } catch {

      }
    }
  } catch {

  }

  rl.close();

  const { RESTART_EXIT, RESTART_GAP_MS, RESTART_LABELS, RESTART_WINDOW_MS, launchView, noteRestart, readRestartHistory, restartHeld, restartPending, restartVerdict, settingsReader } = await import("./src/bot/restart.ts");
  const writtenNow = readSettingsFile();
  const launchedFrom = writtenNow !== null && writtenNow !== DAMAGED ? writtenNow : { ...saved, server: autoServer ? "auto" : serverText, name, clan, skin, password };
  const launched = launchView(launchedFrom);

  const { DdnetBot } = await import("./src/bot/bot.ts");

  const { installCrashReport, noteCrashLine } = await import("./src/bot/crashReport.ts");
  installCrashReport(path.join(HERE, "runs", "last-crash.txt"));
  const { PLANNER_BOLD } = await import("./src/bot/bot.ts");
  const { RecurrentPolicy } = await import("./src/nn/gru.ts");
  const { lowCpuWanted, strongWanted } = await import("./src/bot/cpuLoad.ts");
  const { raceSwitchOn } = await import("./src/bot/raceSwitch.ts");

  const flagOff = (v) => typeof v === "string" && ["off", "false", "no", "0"].includes(v.trim().toLowerCase());
  const flagOnWord = (v) => typeof v !== "string" || ["", "on", "true", "yes", "1"].includes(v.trim().toLowerCase());
  const lowCpu = flags["low-cpu"] !== undefined ? !flagOff(flags["low-cpu"]) : lowCpuWanted(saved.lowCpu);

  const strong = !lowCpu && (flags.strong !== undefined ? !flagOff(flags.strong) : strongWanted(saved.strong));

  const humanlike = !(flags["no-humanlike"] !== undefined || saved.humanlike === false || (typeof saved.humanlike === "string" && flagOff(saved.humanlike)));

  const inputTiming = flags["no-timing"] === undefined && (flags.timing !== undefined ? !flagOff(flags.timing) : lowCpuWanted(saved.timing));

  const preInput = flags.preinput !== undefined ? !flagOff(flags.preinput) : saved.preinput === "on" || saved.preinput === true ? true : saved.preinput === "off" || saved.preinput === false ? false : undefined;

  const pathfind = ["off", "table", "on", "all"].includes(String(saved.pathfind).toLowerCase()) ? String(saved.pathfind).toLowerCase() : undefined;

  const edgeSkip = lowCpuWanted(saved.edgeSkip);
  const keepSide = lowCpuWanted(saved.keepSide);
  const hallRopeGate = lowCpuWanted(saved.hallRopeGate);

  const weakWarmShift = lowCpuWanted(saved.weakWarmShift);
  const adaptiveSearch = lowCpuWanted(saved.adaptiveSearch);

  const wbSideRetry = lowCpuWanted(saved.wbSideRetry);

  const lagParity = lowCpuWanted(saved.lagParity);

  const inputClock = lowCpuWanted(saved.inputClock);

  const soloTour = lowCpuWanted(saved.soloTour);
  const soloStart = lowCpuWanted(saved.soloStart);
  const liveClock = lowCpuWanted(saved.liveClock);

  const mapBest = lowCpuWanted(saved.mapBest);

  const duoCoop = lowCpuWanted(saved.duoCoop);

  const ddraceTeamLock = saved.ddraceTeamLock === "off" || saved.ddraceTeamLock === false ? false : undefined;

  const duoLead =
    saved.duoLead === undefined || saved.duoLead === null
      ? undefined
      : typeof saved.duoLead === "number" || typeof saved.duoLead === "string"
        ? saved.duoLead
        : Number.NaN;

  const duoMainRole = saved.duoMainRole === undefined || saved.duoMainRole === null ? undefined : String(saved.duoMainRole);

  const gores = saved.goresMode === false || (typeof saved.goresMode === "string" && flagOff(saved.goresMode)) ? false : undefined;

  const ddrace = raceSwitchOn(saved.ddrace);

  const soloRace = raceSwitchOn(saved.soloRace);

  const announce = !(saved.announce === false || (typeof saved.announce === "string" && flagOff(saved.announce)));
  const announceSeen = saved.announceSeen === "1" || saved.announceSeen === 1 || saved.announceSeen === true;

  const solveChat = lowCpuWanted(saved.solveChat);

  const { isPhone, phoneDummy, phoneLaunch, phoneLine, phoneSearchWanted, searchBudgetMs } = await import("./src/bot/phone.ts");
  const phone = isPhone(process.platform, flags);
  const phoneQuiet = phone && !phoneSearchWanted(flags, saved);

  const soloSearchBudgetMs = searchBudgetMs(phoneQuiet, saved);

  const { keyLine, pageKeyFor, pageLink } = await import("./src/bot/pageKey.ts");
  const pageKey = pageKeyFor(phone, process.env);

  const loadFrom = policyFile ?? policies[0];
  let policy;
  if (loadFrom) {
    try {
      policy = RecurrentPolicy.fromJSON(JSON.parse(readFileSync(loadFrom, "utf8")));
    } catch (err) {
      console.log(`\n${t("Веса {file} не читаются: {err}", { file: path.relative(HERE, loadFrom), err: err instanceof Error ? err.message : String(err) })}`);
    }
  }
  if (policyFile && policy) {
    brainLabel = `${C.b}${t("сеть")}${C.r} ${C.f}${t("{file}, {n} параметров", { file: path.relative(HERE, policyFile), n: policy.params.length.toLocaleString(getLang() === "en" ? "en-US" : "ru-RU") })}${C.r}`;
  } else {
    brainLabel = usePlanner
      ? bold
        ? `${C.b}${t("планировщик, экспериментальный")}${C.r} ${C.f}${t("64 варианта x3 итерации в те же 18 мс")}${C.r}`
        : `${C.b}${t("планировщик")}${C.r} ${C.f}${t("просчёт на полсекунды вперёд в настоящей физике")}${C.r}`
      : `${C.b}${t("скриптовый бот")}${C.r}`;
    if (policy) brainLabel += ` ${C.f}(${t("сеть рядом есть: !brain net")})${C.r}`;
  }

  let opponentDirNet;
  const oppFile = path.join(HERE, "opponent.json");
  if (existsSync(oppFile)) {
    try {
      const { Mlp } = await import("./src/nn/mlp.ts");
      opponentDirNet = Mlp.fromJSON(JSON.parse(readFileSync(oppFile, "utf8")));
    } catch (err) {
      console.log(`\n${t("opponent.json не читается: {err}", { err: err instanceof Error ? err.message : String(err) })}`);
    }
  }

  const proxyOf = (v) => (typeof v === "string" && v !== "true" ? v.trim() : "");
  for (const f of ["proxy", "dummy-proxy"]) if (flags[f] !== undefined && proxyOf(flags[f]) === "") console.log(t("--{flag} без адреса: флаг не учтён", { flag: f }));
  const proxy = proxyOf(flags.proxy) || proxyOf(saved.proxy);
  const dummyProxyAsked = proxyOf(flags["dummy-proxy"]) || proxyOf(saved.dummyProxy);
  const dummyProxy = dummyProxyAsked === "" ? proxy : dummyProxyAsked === "-" ? "" : dummyProxyAsked;

  const { parseProxy, proxyLabel } = await import("./src/bot/socksUdp.ts");
  const proxyShown = (text) => {
    if (text === "") return t("без прокси");
    const parsed = parseProxy(text);
    return parsed.ok ? proxyLabel(parsed.proxy) : parsed.error;
  };
  const showProxies = proxy !== "" || dummyProxy !== "";
  if (showProxies) console.log(t("прокси бота: {proxy}", { proxy: proxyShown(proxy) }));

  const bot = new DdnetBot({
    host,
    port,
    name,
    clan: clan || undefined,
    skin,
    password: password || undefined,
    proxy: proxy || undefined,
    policy,
    scripted: !policyFile && !usePlanner,
    planner: usePlanner,
    plannerCfg: bold ? PLANNER_BOLD : undefined,
    opponentDirNet,
    mapDir: path.join(HERE, "maps"),
    settingsFile,
    routesDir: path.join(HERE, "runs", "routes"),

    raceHintAsk: true,

    ...(phoneQuiet ? { autoLibrary: false, goresFaster: false } : {}),

    ...(phone && flags["no-netwatch"] === undefined ? { netWatch: true } : {}),
    ...(soloSearchBudgetMs === undefined ? {} : { soloSearchBudgetMs }),
    lowCpu,
    strong,
    humanlike,
    inputTiming,
    preInput,
    pathfind,
    edgeSkip,
    keepSide,
    hallRopeGate,
    weakWarmShift,
    adaptiveSearch,
    wbSideRetry,
    lagParity,
    inputClock,
    ...(soloTour ? { soloTour: true } : {}),
    ...(soloStart ? { soloStart: true } : {}),
    ...(liveClock ? { liveClock: true } : {}),
    mapBest,
    duoCoop,
    ddraceTeamLock,
    duoLead,
    duoMainRole,
    gores,
    ddrace,
    soloRace,
    announce,
    announceSeen,
    solveChat,
    autoServer,
    autoAvoidFile: avoidFile,
    protocolVersion: flags["protocol-version"] === undefined ? undefined : Number(flags["protocol-version"]),

    goto: flags.goto === undefined || flags.goto === "true" ? undefined : flags.goto,

    chat: false,
    reconnect: true,

    verbose: false,
  });

  const dummyFlag = flags.dummy;

  const dummyWanted = phone ? phoneDummy(dummyFlag, flagOff, saved) : dummyFlag !== undefined ? !flagOff(dummyFlag) : lowCpuWanted(saved.dummy);
  if (phone && !dummyWanted && dummyFlag === undefined && lowCpuWanted(saved.dummy)) console.log(phoneLine(getLang(), "pcDummy"));

  const cleanups = [];
  let dummy = null;
  let dummyName = "";

  let dummyClanSet = "";
  let dummySkinSet = "";
  if (dummyWanted) {
    const given = dummyFlag !== undefined && !flagOnWord(dummyFlag) ? dummyFlag.trim() : typeof saved.dummyName === "string" ? saved.dummyName.trim() : "";

    const { dummyNick } = await import("./src/bot/server.ts");
    dummyName = dummyNick(name, given);

    const flagText = (v) => (typeof v === "string" && v !== "true" ? v.trim() : "");

    const savedText = (v) => (typeof v === "string" && v.trim() !== "-" ? v.trim() : "");
    dummyClanSet = flagText(flags["dummy-clan"]) || savedText(saved.dummyClan);
    dummySkinSet = flagText(flags["dummy-skin"]) || savedText(saved.dummySkin);
    const dummyClan = dummyClanSet || clan;
    const dummySkin = dummySkinSet || skin;

    let firstClan = clan;
    let firstSkin = skin;
    const dir = path.join(HERE, "runs", "dummy");
    const scriptedOnly = !policyFile && !usePlanner;

    const { DummyThread, listUpdates, shareableLists, routeTarget, dummyStatusView, DdraceReask } = await import("./src/bot/dummyThread.ts");
    const { nameOnServer } = await import("./src/bot/server.ts");

    const dummyNames = [dummyName, nameOnServer(dummyName, true)];
    let sentLists = shareableLists(bot.relationsInfo(), dummyNames);
    const relations = [...sentLists.values()];
    dummy = new DummyThread({
      cfg: {
        host,
        port,
        name: dummyName,
        clan: dummyClan || undefined,
        second: true,
        skin: dummySkin,

        ...(phone && flags["no-netwatch"] === undefined ? { netWatch: true } : {}),
        password: password || undefined,
        proxy: dummyProxy || undefined,
        scripted: scriptedOnly,
        planner: !scriptedOnly,
        plannerCfg: bold ? PLANNER_BOLD : undefined,
        mapDir: path.join(HERE, "maps"),
        relationsFile: path.join(dir, "relations.json"),
        memoryDir: path.join(dir, "memory"),
        clipDir: path.join(dir, "clips"),

        lowCpu,
        strong,
        humanlike,
        inputTiming,
        preInput,
        pathfind,
        edgeSkip,
        keepSide,
        hallRopeGate,
        weakWarmShift,
        adaptiveSearch,
        wbSideRetry,
        lagParity,
        inputClock,
        ...(liveClock ? { liveClock: true } : {}),
        mapBest,
        duoCoop,
        ddraceTeamLock,
        duoLead,
        duoMainRole,
        gores,
        ddrace,

        goresDir: path.join(HERE, "runs", "routes", "gores"),

        goresPolish: false,
        announce,

        protocolVersion: flags["protocol-version"] === undefined ? undefined : Number(flags["protocol-version"]),
        chat: false,
        reconnect: true,
        verbose: false,
      },
      opponentFile: opponentDirNet ? oppFile : undefined,
      relations,
      teammate: bot.serverName(),
      teammateLocal: name,
      teammateLocalClan: clan,
      lang: getLang(),
    });
    if (showProxies) console.log(t("прокси второго бота: {proxy}", { proxy: proxyShown(dummyProxy) }));
    bot.setTeammate(nameOnServer(dummyName, true));
    bot.setPartnerName(dummyName, dummyClan);

    const partnerOf = (d) => (d.phase === "online" && d.selfId >= 0 ? d.selfId : -1);
    dummy.onStatus((d) => bot.setPartnerId(partnerOf(d)));

    const partnerTimer = setInterval(() => {
      const ds = dummy.status();
      bot.setPartnerId(partnerOf(ds));
      bot.setPartnerWbSide(ds.phase === "online" ? (ds.wbSide?.side ?? null) : null, ds.wbSide?.fixed === true);
      const mine = bot.ownClientId();
      dummy.setPartnerId(mine >= 0 ? mine : -1);
      const side = bot.wbSideHeld();
      dummy.setPartnerWbSide(side?.side ?? null, side?.fixed === true);
    }, 100);
    partnerTimer.unref?.();
    cleanups.push(() => clearInterval(partnerTimer));

    const ddraceReask = new DdraceReask();
    bot.onDdrace = (on) => {

      ddraceReask.firstChanged();
      void dummy.handleConsole(on ? "!style ddrace" : "!style default");
    };

    bot.onDuo = (m) => dummy.sendDuo(m);
    dummy.onDuo((m) => bot.duoFromMate(m));

    let ddraceLastReply = "";
    const ddraceTimer = setInterval(() => {
      const ds = dummy.status();
      if (!ddraceReask.due(ds, bot.ddraceActive, bot.ownClientId(), Date.now())) return;
      void dummy.handleConsole("!style ddrace").then((reply) => {

        if (reply === ddraceLastReply) return;
        ddraceLastReply = reply;
        console.log(`[${dummyName}] ${terminalSafe(reply)}`);
      });
    }, 1000);
    ddraceTimer.unref?.();
    cleanups.push(() => clearInterval(ddraceTimer));

    bot.onRelationsSaved = () => {
      const now = shareableLists(bot.relationsInfo(), dummyNames);
      for (const [list, n, on] of listUpdates(sentLists, now)) dummy.setRelation(list, n, on);
      sentLists = now;
    };

    const ownStatus = bot.status.bind(bot);
    bot.status = () => ({ ...ownStatus(), dummy: dummyStatusView(dummyName, dummy.status()) });

    const { bothBotsDuels, readDuelFile } = await import("./src/bot/bot.ts");
    const ownDuels = bot.duelList.bind(bot);
    bot.duelList = () => bothBotsDuels(ownDuels(), name, readDuelFile(path.join(dir, "duels.json")), dummyName);
    const own = bot.handleConsole.bind(bot);
    bot.handleConsole = (lineIn) => {

      if (/^\s*[!?]lang\b/i.test(lineIn)) {
        const reply = own(lineIn);
        void dummy.handleConsole(`!lang ${getLang()}`);
        return reply;
      }

      if (/^\s*[!?](?:low|strong)\b/i.test(lineIn)) {
        const reply = own(lineIn);

        dummy.setModes(bot.lowCpuOn, bot.strongOn);
        return reply;
      }

      const identity = /^\s*[!?](clan|skin)(?:\s+(.*))?$/i.exec(lineIn);
      if (identity !== null && (identity[2] ?? "").trim() !== "") {
        const reply = own(lineIn);

        if (typeof reply !== "string" || !reply.startsWith("identity:")) return reply;
        const key = identity[1].toLowerCase();
        const v = identity[2].trim() === "-" ? "" : identity[2].trim();
        if (key === "clan") firstClan = v;
        else firstSkin = v === "" ? "default" : v;
        if (key === "clan" ? dummyClanSet === "" : dummySkinSet === "") {
          dummy.setIdentity({ [key]: v });
          if (key === "clan") bot.setPartnerName(dummyName, v);
        }
        return reply;
      }

      if (/^\s*[!?]humanlike\b/i.test(lineIn)) {
        const reply = own(lineIn);

        if (/^\s*[!?]humanlike\s+(?:on|off)\s*$/i.test(lineIn)) dummy.setHumanlike(bot.humanlikeOn);
        return reply;
      }

      if (/^\s*[!?]timing\b/i.test(lineIn)) {
        const reply = own(lineIn);

        if (/^\s*[!?]timing\s+(?:on|off)\s*$/i.test(lineIn)) dummy.setInputTiming(bot.inputTimingOn);
        return reply;
      }

      if (/^\s*[!?]preinput\b/i.test(lineIn)) {
        const reply = own(lineIn);
        if (/^\s*[!?]preinput\s+(?:on|off)\s*$/i.test(lineIn)) dummy.setPreInput(bot.preInputOn);
        return reply;
      }

      if (/^\s*[!?]pathfind\b/i.test(lineIn)) {
        const reply = own(lineIn);
        if (/^\s*[!?]pathfind\s+(?:on|table|all|off)\s*$/i.test(lineIn)) dummy.setPathfind(bot.pathfindMode);
        return reply;
      }

      const testFx = /^\s*[!?](edgeskip|keepside|hallgate|wbretry|weakwarm|adaptive|lagparity|inputclock|mapbest|duocoop|gores|ddrace|announce)\b(?:\s+(on|off))?\s*$/i.exec(lineIn);
      if (testFx !== null) {
        const reply = own(lineIn);
        if (testFx[2] !== undefined) dummy.setTestFeature(testFx[1].toLowerCase(), testFx[2].toLowerCase() === "on");
        return reply;
      }

      const routed = routeTarget(lineIn, own, dummy, dummyName, () => bot.heldTargetName);
      if (routed !== null) return routed;
      const m = /^\s*[!?]d(?:\s+(.*))?$/.exec(lineIn);
      if (m === null) return own(lineIn);
      const rest = (m[1] ?? "").trim();
      if (rest === "") return `${dummyName}: !d <command>, e.g. !d wb left, !d stop, !d where`;

      const own2 = /^[!?]?(clan|skin)\s+(\S.*)$/i.exec(rest);
      if (own2 !== null) {
        const key = own2[1].toLowerCase();
        const v = own2[2].trim();
        const to = v === "-" ? (key === "clan" ? firstClan : firstSkin) : v;
        return dummy.setIdentity({ [key]: to }).then((r) => {

          if (r.startsWith("identity:")) {
            if (key === "clan") dummyClanSet = v === "-" ? "" : v;
            else dummySkinSet = v === "-" ? "" : v;

            if (key === "clan") bot.setPartnerName(dummyName, to);
          }
          return `${dummyName}: ${r}`;
        });
      }

      const ddraceWas = bot.ddraceActive || dummy.status().panel?.ddrace === true;
      return dummy.handleConsole(rest.startsWith("!") || rest.startsWith("?") ? rest : `!${rest}`).then((r) => {
        const ddraceNote = ddraceReask.ownerLine(rest, r, ddraceWas);
        return `${dummyName}: ${r}${ddraceNote === null ? "" : `; ${ddraceNote}`}`;
      });
    };
  }

  const { Telemetry, gatherSecrets } = await import("./src/bot/telemetry.ts");
  const { commandSpecs } = await import("./src/bot/bot.ts");
  const { isNetworkDecodeError } = await import("./src/bot/netPatch.ts");
  const proxyParts = (text) => {
    const p = text === "" ? null : parseProxy(text);
    return p !== null && p.ok ? [p.proxy.host, p.proxy.user ?? "", p.proxy.pass ?? ""] : [];
  };
  const notDefault = (s) => (typeof s === "string" && s.trim().toLowerCase() !== "default" ? s : "");

  const llmParts = () => {
    const l = saved.llm;
    if (l === null || typeof l !== "object") return [];
    const out = [l.url, l.key].filter((v) => typeof v === "string");
    try {
      const u = new URL(String(l.url));
      out.push(u.host, u.hostname, u.username, u.password);
    } catch {

    }
    return out;
  };
  let updateKey = "";
  try {
    updateKey = readFileSync(path.join(HERE, "update-token.txt"), "utf8").trim();
  } catch {

  }

  let web = null;

  let stopWhy = null;
  const telemetry = new Telemetry({
    root: HERE,
    settingsFile,
    flags,
    env: process.env,
    stamp: (await import("./src/bot/autoUpdate.ts")).currentVersion(HERE),
    lang: getLang,

    secrets: () =>
      gatherSecrets(
        [name, clan, notDefault(skin), password, dummyName, dummyClanSet, notDefault(dummySkinSet), typeof saved.dummyName === "string" ? saved.dummyName : "", proxy, dummyProxy, autoServer ? "" : serverText, autoServer ? "" : host, updateKey],
        [
          () => proxyParts(proxy),
          () => proxyParts(dummyProxy),
          llmParts,
          () => {
            const me = bot.identityNow();
            return [me.name, me.clan, notDefault(me.skin)];
          },
          () => {
            const st = bot.status();
            return [typeof st.owner === "string" ? st.owner : "", typeof st.targetName === "string" ? st.targetName : "", typeof st.panel?.pinnedTarget === "string" ? st.panel.pinnedTarget : ""];
          },
        ],
      ),
  });
  telemetry.attachBot(bot);
  bot.telemetryCommand = (arg) => telemetry.command(arg);
  bot.onCaughtError = (err) => telemetry.noteError(err, false);

  const onCrashTelemetry = (err) => {
    if (process.listenerCount("uncaughtException") > 0 && isNetworkDecodeError(err)) return;
    telemetry.noteError(err, true);
  };
  if (flags["no-telemetry"] === undefined) process.on("uncaughtExceptionMonitor", onCrashTelemetry);

  const knownCommands = new Set([...commandSpecs((s) => s, true, true, true).map((c) => c.name), "d"]);
  const routedConsole = bot.handleConsole;
  bot.handleConsole = (lineIn) => {
    telemetry.noteCommand(lineIn, knownCommands);
    return routedConsole.call(bot, lineIn);
  };

  // Attribution notice required by NOTICE (GPLv3 section 7(b) additional terms): keep it in modified versions.
  console.log(`
${line(56)}
  ${C.bl}\u25b8${C.r} ${C.b}${host}:${port}${C.r}  ${C.f}${t("как")}${C.r} ${C.g}${name}${C.r}${clan ? ` ${C.f}[${clan}]${C.r}` : ""}
  ${C.bl}\u25b8${C.r} ${brainLabel}${phone ? `\n  ${C.bl}\u25b8${C.r} ${C.f}${phoneLine(getLang(), "banner", { bots: dummyWanted ? 2 : 1, search: !phoneQuiet })}${C.r}` : ""}
  ${C.f}${t("!help: команды   ·   !goto tele: если сервер пускает только через телепорт")}${C.r}
  ${C.f}${t("!clip: сохранить последние 30 секунд   ·   !lang en: English   ·   ctrl+c: выход")}${C.r}
  ${C.f}${t("оригинал, бесплатно: github.com/Wranked1/DDNet-AI   ·   t.me/aiddnet")}${C.r}
${line(56)}
`);

  const flagged = new Set();
  for (const [flag, key] of [["server", "server"], ["name", "name"], ["clan", "clan"], ["skin", "skin"], ["password", "password"], ["dummy", "dummy"], ["dummy-clan", "dummyClan"], ["dummy-skin", "dummySkin"], ["lan", "lan"], ["policy", "brain"], ["scripted", "brain"], ["planner", "brain"]]) {
    if (flags[flag] !== undefined) flagged.add(key);
  }
  if (dummyFlag !== undefined && !flagOnWord(dummyFlag)) flagged.add("dummyName");
  if (proxyOf(flags.proxy) !== "") flagged.add("proxy");
  if (proxyOf(flags["dummy-proxy"]) !== "") flagged.add("dummyProxy");
  const settingsNow = settingsReader(settingsFile);
  const restartList = () => {
    const now = settingsNow();
    if (now === null) return [];
    const me = bot.identityNow();
    const running = { name: me.name, clan: me.clan, skin: me.skin, dummy: dummy !== null ? "on" : "off" };
    if (dummy !== null) Object.assign(running, { dummyClan: dummyClanSet, dummySkin: dummySkinSet });
    if (web !== null) running.lan = web.lanInfo().on ? "on" : "off";

    return phone ? restartPending(launchView(phoneLaunch(launchedFrom)), launchView(phoneLaunch(now)), running, flagged) : restartPending(launched, launchView(now), running, flagged);
  };
  bot.restartNeeded = restartList;
  if (flags["no-web"] === undefined) {
    try {
      const { startWebUi } = await import("./src/bot/web.ts");
      const { currentVersion } = await import("./src/bot/autoUpdate.ts");

      const { lanWanted } = await import("./src/bot/lan.ts");
      const lan = flags.lan !== undefined ? !flagOff(flags.lan) : lanWanted(saved.lan);
      web = await startWebUi(bot, Number(flags["web-port"] ?? 7777), currentVersion(HERE), pageKey === null ? { lan } : { lan, pageKey: pageKey.key, phone });

      const url = pageKey === null ? `http://localhost:${web.port}` : `http://127.0.0.1:${web.port}`;

      const mirror = flags["ready-line"] !== undefined;

      bot.onOutput((l) => {
        web.push(l);
        if (!mirror || l.kind === "log") return;
        const who = terminalSafe(l.from ?? "?");
        const text = terminalSafe(l.text);
        console.log(l.kind === "chat" ? `<${who}> ${text}` : l.kind === "whisper" ? `[w] <${who}> ${text}` : text);
      });

      dummy?.onOutput((l) => {
        if (l.kind === "chat") return;
        const tagged = { ...l, text: `[${dummyName}] ${l.text}` };
        noteCrashLine(`${new Date().toISOString()} [${l.kind}] ${tagged.text}`);
        web.push(tagged);
        if (mirror && l.kind !== "log") console.log(terminalSafe(tagged.text));
      });
      console.log(`  ${C.bl}\u25b8${C.r} ${C.b}${url}${C.r} ${C.f}${t("окно бота")}${C.r}`);

      if (pageKey !== null && process.env.DDNET_AI_LAUNCHER !== "android") {
        if (pageKey.given) console.log(`  ${C.f}${keyLine(getLang(), "hint")}${C.r}`);
        else if (process.stdout.isTTY === true) console.log(`  ${C.bl}\u25b8${C.r} ${C.b}${pageLink(url, pageKey.key)}${C.r} ${C.f}${keyLine(getLang(), "link")}${C.r}`);
        else console.log(`  ${C.f}${keyLine(getLang(), "tty")}${C.r}`);
      }
      const lanNow = web.lanInfo();
      if (lan) {
        if (lanNow.urls.length === 0) console.log(`  ${C.f}${t("С телефона: частных адресов сети не нашлось")}${C.r}`);

        const hint = flags["ready-line"] !== undefined ? t("с телефона, код: страница бота, Настройки") : t("с телефона, код {code}", { code: lanNow.code });
        for (const u of lanNow.urls) console.log(`  ${C.bl}\u25b8${C.r} ${C.b}${u}${C.r} ${C.f}${hint}${C.r}`);
      }

      nodeModule.flushCompileCache?.();
      if (flags["ready-line"] !== undefined) controlLine("WEBUI_READY", String(web.port));

      if (flags["no-open"] === undefined) {
        try {

          const { openPage } = await import("./src/bot/openPage.ts");
          openPage(process.platform, pageKey === null ? url : pageLink(url, pageKey.key), process.env.PATH);
        } catch {

        }
      }
    } catch (err) {
      console.log(t("окно в браузере не поднялось ({err})", { err: err instanceof Error ? err.message : String(err) }));
      if (flags["ready-line"] !== undefined) controlLine("WEBUI_FAIL", err instanceof Error ? err.message : String(err));
    }
  }

  telemetry.begin({
    brain: policyFile && policy ? "net" : bold ? "bold" : usePlanner ? "planner" : "scripted",
    toggles: { dummy: dummy !== null, lowCpu, strong, timing: inputTiming, preinput: preInput !== false, humanlike, pathfind: pathfind !== "off", edgeSkip, keepSide, hallRopeGate, lagParity, inputClock, gores: gores !== false, lan: web !== null && web.lanInfo().on === true, announce, mapBest, duoCoop, wbSideRetry, weakWarmShift, adaptiveSearch, solveChat },
    dummy: dummy !== null,
    relaunched: process.env.DDNET_AI_LAUNCHER === "restart",
  });

  let stopAutoUpdate = null;
  const noUpdateFile = existsSync(path.join(HERE, "no-update.txt"));
  if (noUpdateFile) console.log(t("обновления выключены: рядом лежит no-update.txt"));
  if (flags["no-update"] === undefined && !noUpdateFile) {
    try {
      const { startAutoUpdate } = await import("./src/bot/autoUpdate.ts");
      const updater = startAutoUpdate(
        HERE,
        (e) => {
          const text = t("обновление: {reply}", { reply: e.text });

          if (e.kind === "applied" && e.sha && flags["ready-line"] !== undefined) controlLine("UPDATE_APPLIED", e.sha);

          if (e.kind === "applied") stopWhy = "update";
          if (e.kind === "applied" || e.kind === "failed") telemetry.noteUpdate(e.kind);
          if (web !== null) web.push({ kind: "event", text });
          console.log(text);
        },

        () => void stop(75),
      );
      stopAutoUpdate = updater.stop;

      bot.checkUpdate = async () => {
        const r = await updater.check();
        return r.kind === "current" || r.text === "" ? t("обновлений нет, стоит свежая версия") : r.text;
      };
    } catch {

    }
  }

  let stopping = false;

  let interrupted = false;
  const onInterrupt = () => {
    if (stopping) interrupted = true;
  };
  const stop = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    for (const end of cleanups) end();
    await dummy?.stop().catch(() => {});
    stopAutoUpdate?.();
    web?.close();
    ui?.stop();
    console.log(`\n${t("Отключаюсь...")}`);
    await bot.stop().catch(() => {});

    await telemetry.stop(stopWhy ?? (code === "relaunch" ? "restart" : typeof code === "string" ? "signal" : code === 0 ? "quit" : "error")).catch(() => {});
    console.log(bot.statsLine ? bot.statsLine() : JSON.stringify(bot.stats));
    if (interrupted && (code === "relaunch" || code === RESTART_EXIT)) process.exit(0);
    if (code === "relaunch") {

      process.removeListener("SIGINT", stop);
      process.removeListener("SIGINT", onInterrupt);
      process.removeListener("SIGTERM", stop);
      process.removeListener("uncaughtExceptionMonitor", onCrashTelemetry);
      telemetry.attachBot(null);
      bot.telemetryCommand = null;
      bot.onCaughtError = null;
      bot.onOutput(null);
      return relaunch();
    }

    process.exit(typeof code === "number" ? code : 0);
  };

  const wantUi =
    flags["no-console"] !== undefined ? false
    : flags.console !== undefined ? true
    : web === null && stdin.isTTY === true;

  let ui = null;

  if ((wantUi || flags.ink !== undefined) && flags.plain === undefined && (stdin.isTTY === true || flags.ink !== undefined)) {
    try {
      const { startInkUi } = await import("./src/bot/ui.ts");
      ui = startInkUi(bot, () => void stop());
      if (ui === null) console.log(t("терминал не отдаёт клавиши напрямую, беру простую консоль"));
    } catch (err) {
      console.log(t("богатый интерфейс не поднялся ({err}), беру простой", { err: err instanceof Error ? err.message : String(err) }));
    }
  }
  if (ui === null && wantUi) {

    const { BotConsole } = await import("./src/bot/console.ts");
    ui = new BotConsole(bot, () => void stop());
  }
  bot.onQuitRequested(() => void stop());

  const restartFile = path.join(HERE, "runs", "restart-history.json");
  const processStart = Date.now() - Math.round(process.uptime() * 1000);
  let restarting = false;
  bot.onRestartRequested(() => {
    if (restarting || stopping) return t("уже перезапускаюсь");
    const now = Date.now();
    const verdict = restartVerdict(readRestartHistory(restartFile), now, processStart);
    if (!verdict.ok) {
      const s = Math.ceil(verdict.waitMs / 1000);
      return verdict.why === "soon"
        ? t("перезапуск не чаще раза в {gap} с: подожди {s} с", { gap: RESTART_GAP_MS / 1000, s })
        : t("слишком много перезапусков за {min} минут: следующий через {s} с", { min: RESTART_WINDOW_MS / 60_000, s });
    }
    restarting = true;
    stopWhy = "restart";
    noteRestart(restartFile, now);
    const waiting = restartList();

    setTimeout(() => {
      if (restartHeld(flags["ready-line"] !== undefined)) {
        if (flags["ready-line"] !== undefined) controlLine("RESTART");
        void stop(RESTART_EXIT);
      } else void stop("relaunch");
    }, 300);
    return waiting.length > 0 ? t("перезапускаюсь, применится: {what}", { what: waiting.map((k) => t(RESTART_LABELS[k])).join(", ") }) : t("перезапускаюсь с настройками из settings.json");
  });

  bot.onSwitchRequested(() => {
    stopWhy = "switch";
    if (flags["ready-line"] !== undefined) controlLine("SERVER_SWITCH");
    void stop(75);
  });

  if (process.env.DDNET_AI_LAUNCHER === "restart" && typeof process.send === "function") {
    process.channel?.unref();
    process.once("disconnect", () => void stop());
  }
  process.on("SIGINT", stop);
  process.on("SIGINT", onInterrupt);

  if (process.env.DDNET_AI_LAUNCHER === "android") process.on("SIGTERM", stop);
  if (ui !== null && typeof ui.start === "function") ui.start();

  if (dummy !== null) {

    if (web === null) dummy.onOutput((l) => { if (l.kind !== "chat" && l.kind !== "log") console.log(`[${dummyName}] ${terminalSafe(l.text)}`); });
    setTimeout(() => {
      dummy.start().catch((err) => console.log(`[${dummyName}] ${terminalSafe(err instanceof Error ? err.message : String(err))}`));
    }, 3000);
  }

  nodeModule.flushCompileCache?.();
  await bot.start();
}

main().catch(async (err) => {

  try {
    const { writeCrashReport } = await import("./src/bot/crashReport.ts");
    writeCrashReport(path.join(HERE, "runs", "last-crash.txt"), err, "main");
  } catch {

  }
  console.error(`\n${t("Ошибка: {err}", { err: err instanceof Error ? err.message : String(err) })}`);
  process.exit(1);
});
