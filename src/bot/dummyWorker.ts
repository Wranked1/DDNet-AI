import { parentPort, workerData } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { DdnetBot } from "./bot.ts";
import type { BotConfig } from "./bot.ts";
import { Mlp } from "../nn/mlp.ts";
import { setLang, t } from "../i18n.ts";
import type { DummyInit, DummyStatus, FromDummy, ToDummy } from "./dummyThread.ts";

const port = parentPort;
if (port === null) throw new Error("dummyWorker.ts runs only as a worker thread");
const init = workerData as DummyInit;
if (init.lang !== undefined) setLang(init.lang);

const cfg: BotConfig = { ...init.cfg, warnPc: false, autoLibrary: false };
if (init.opponentFile !== undefined) {
  try {
    cfg.opponentDirNet = Mlp.fromJSON(JSON.parse(readFileSync(init.opponentFile, "utf8")));
  } catch {

  }
}
const bot = new DdnetBot(cfg);

if (init.teammate !== undefined) bot.setTeammate(init.teammate);
if (init.teammateLocal !== undefined) bot.setPartnerName(init.teammateLocal, init.teammateLocalClan);

const wanted = new Set(init.relations.map(([list, name]) => `${list}\u0000${name.toLowerCase()}`));
const had = bot.relationsInfo();
for (const list of ["war", "friend", "ignore"] as const) {
  for (const name of had[list]) {
    if (list === "friend" && init.teammate !== undefined && name.toLowerCase() === init.teammate.toLowerCase()) continue;
    if (!wanted.has(`${list}\u0000${name.toLowerCase()}`)) bot.setRelation(list, name, false);
  }
}
for (const [list, name] of init.relations) bot.setRelation(list, name, true);

const post = (m: FromDummy): void => port.postMessage(m);
bot.onOutput((line) => post({ t: "out", line }));

bot.onDuo = (m) => post(m);

function status(): DummyStatus {
  const s = bot.status();
  return { phase: s.phase, frozen: s.frozen, acting: s.acting, mode: s.mode, wb: s.wb ?? null, target: s.targetName, selfId: bot.ownClientId(), wbSide: bot.wbSideHeld(), duelScore: s.panel?.duelScore ?? null, panel: s.panel ?? null, walk: s.walk === null || s.walk === undefined ? null : s.walk.slice(0, 160), holdWhy: s.holdWhy ?? null, goresSolve: s.goresSolve === undefined ? null : { state: s.goresSolve.state, done: s.goresSolve.done, total: s.goresSolve.total, ...(s.goresSolve.stuckMs === undefined ? {} : { stuckMs: s.goresSolve.stuckMs }) }, blocks: s.stats.blocks, blockedBy: s.stats.blockedBy, kills: s.stats.kills, deaths: s.stats.deaths, hooks: s.stats.hooksFired };
}

const statusTimer = setInterval(() => post({ t: "status", status: status() }), 250);

let lastSelfId = -1;
const idTimer = setInterval(() => {
  const id = bot.ownClientId();
  if (id === lastSelfId) return;
  lastSelfId = id;
  post({ t: "status", status: status() });
}, 50);

port.on("message", (m: ToDummy) => {
  switch (m.t) {
    case "start":
      bot.start().catch((err) => post({ t: "out", line: { kind: "event", text: err instanceof Error ? err.message : String(err) } }));
      return;
    case "console": {
      let reply: string;
      try {
        reply = bot.handleConsole(m.line);
      } catch (err) {
        console.error("[dummy] console:", err);
        reply = t("внутренняя ошибка, подробности в логе бота");
      }

      post({ t: "reply", id: m.id, text: reply, pinned: bot.heldTargetName ?? null });
      post({ t: "status", status: status() });
      return;
    }
    case "relation":
      bot.setRelation(m.list, m.name, m.on);
      return;
    case "partner":
      bot.setPartnerId(m.id);
      return;
    case "partnerSide":
      bot.setPartnerWbSide(m.side, m.fixed);
      return;
    case "duoReady":
    case "duoStart":
    case "duoAbort":
    case "duoTeam":
    case "duoTeamIn":
      bot.duoFromMate(m);
      return;
    case "stop":
      clearInterval(statusTimer);
      clearInterval(idTimer);
      bot
        .stop()
        .catch(() => {})
        .finally(() => post({ t: "stopped" }));
      return;
  }
});
