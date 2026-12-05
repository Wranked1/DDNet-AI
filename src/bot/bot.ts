import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { availableParallelism } from "node:os";
import { lookup as dnsLookup } from "node:dns/promises";
import { heldAddress, heldName } from "./heldHosts.ts";
import { isIP, isIPv6 } from "node:net";
import { fileURLToPath } from "node:url";
import type { Vec2 } from "../core/vmath.ts";
import { vdistance } from "../core/vmath.ts";
import { Collision } from "../core/collision.ts";
import { PHYSICAL_SIZE, TUNING, tuningFromWire, tuningValue } from "../core/tuning.ts";
import type { PlayerInput, TeeState } from "../core/types.ts";
import { CHARACTERFLAG_COLLISION_DISABLED, CHARACTERFLAG_ENDLESS_HOOK, CHARACTERFLAG_HOOK_HIT_DISABLED, CHARACTERFLAG_SOLO, WEAPON_GRENADE, WEAPON_GUN, WEAPON_HAMMER, emptyInput, wireAngleRad } from "../core/types.ts";
import { HOOK_FLYING, HOOK_IDLE, HOOK_RETRACTED } from "../core/characterCore.ts";
import type { RecurrentPolicy } from "../nn/gru.ts";
import { PLANNER_DEFAULTS, Planner, ropeCatchAlong } from "../plan/planner.ts";
import type { PlannerConfig } from "../plan/planner.ts";
import { EN, getLang, isLang, makeT, setLang, t } from "../i18n.ts";
import type { Lang } from "../i18n.ts";

export const TRY_SETTINGS: Record<string, Record<string, unknown>> = {

  careful2: { selfFreezeBias: 2.0 },

  bold: { selfFreezeBias: 1.0 },

  preduel: { launchExposure: 1.0, jumplessHazardCost: 0.15 },

  readsyou: { opponentModel: "learned" },

  others2: { planOthers: 2 },
  oldcopy: { liveTransfer: "legacy" },

  smooth: { warmShiftElapsed: true },

  ropewary: { ropeExposure: 2.0 },

  sidehammer: { hammerBackSide: true },

  turnhold: { turnHold: true },

  lanes: { approachLanes: 4 },

  memctx: { memoryContext: true },

  oppweap: { oppWeapons: true },
};

const LIVE_BUDGET_MS = 18;

const MEMORY_VEL_MAX_GAP_TICKS = 4;

const FIGHT_QUIET_MS = 3000;

export const PLANNER_BOLD = { population: 64, iterations: 3, budgetMs: LIVE_BUDGET_MS } as const;
import { FLAT_TICK, SimWorld } from "../core/world.ts";
import { Rng } from "../nn/rng.ts";
import { ACTION_SIZE, decodeAction } from "../env/action.ts";
import { OBS_SIZE, encodeObs, isGrounded} from "../env/obs.ts";
import { scriptedAction } from "../env/scripted.ts";
import { LiveWorld, mapCollisionFromClient } from "./liveWorld.ts";
import { RingRecorder, snapInput, snapTee } from "../watch/recording.ts";
import type { RecFrame } from "../watch/recording.ts";
import { enemyInputFromSnapshot, syncOthers, syncPlanningWorld, syncPlanningWorldLegacy } from "../plan/livePlan.ts";
import { LaserTracker } from "../plan/liveLasers.ts";
import { HELD_HORIZON_TICKS, forecastHeld, passiveForecast, restsInFreeze, sealedIn, touchesFreeze } from "../plan/seal.ts";
import { escapeExists, saferInput } from "../plan/shield.ts";
import { proofFor } from "../plan/aimProof.ts";
import { HumanEmoter } from "./emoter.ts";
import { ECHO_MAX_TICKS, echoDecay, echoEvidence, echoLag, logAim, noteGap } from "./echoLag.ts";
import { datePress, hookLaunchTick } from "./hookClock.ts";
import type { HookSnap } from "./hookClock.ts";
import type { EmoteEvent } from "./emoter.ts";
import { HumanHands, bulletLineClear, handsSpots, handsTeleIns } from "./hands.ts";
import type { HandsOther, HandsOut, HandsPoint, HandsStats } from "./hands.ts";
import { HumanCursor, cursorTee, hintFrom } from "./cursor.ts";
import type { CursorHint, CursorProducer, CursorShape } from "./cursor.ts";
import { deadZone, findRoute, spawnTiles } from "../plan/route.ts";
import { RaceClock, RaceDriver, isRaceMap, parseFinishLine, raceMapLikely } from "../plan/race.ts";
import { GoresDriver, SOLO_RACE_DRIVER_OPTS } from "../plan/goresDriver.ts";
import { DUO_RESTART_TICKS, DuoDriver } from "../plan/duoDriver.ts";
import type { DuoMsg, DuoStats } from "../plan/duoDriver.ts";
import type { GoresStats } from "../plan/goresDriver.ts";
import { DUO_MAIN_ROLE_DEFAULT, duoActiveTee, duoMainRoleOf, duoMainTee, duoTeeOf } from "../plan/duoRoles.ts";
import type { DuoMainRole } from "../plan/duoRoles.ts";
import { DdraceTeam } from "./ddraceTeam.ts";
import type { TeamEvent, TeamStep } from "./ddraceTeam.ts";
import { goresCourseHash, goresSource, mapKeyOf, withSpawnRebuilt } from "../plan/goresMap.ts";
import type { CourseSource, DuoSolution, MapSolution, SolvedSection, SourceKind } from "../plan/goresMap.ts";
import { raceSourceFrom } from "../plan/raceCourse.ts";
import type { RaceCourse } from "../plan/raceCourse.ts";
import { soloCourseBuilds } from "../plan/soloCourse.ts";
import type { HintInit, RaceHint } from "./goresHintThread.ts";
import { FreezeMemory } from "../plan/memory.ts";
import { gridHash } from "../plan/routeChoice.ts";
import type { RouteStep } from "../plan/route.ts";
import { ApproachLanes } from "../plan/approach.ts";
import { PATH_MIN_REFRESH_TICKS, PATH_MOVED_PX, PATH_NEAR_PX, PATH_PROGRESS_WINDOW, PATH_REACHED_PX, PATH_REFRESH_TICKS, TargetPath } from "../plan/targetPath.ts";
import type { Mlp } from "../nn/mlp.ts";
import type { Recording } from "../watch/recording.ts";
import { findIncidents, mergeOverlapping } from "../watch/incidents.ts";
import { autoSpotsUsed, loadUserLibrary, saveUserLibrary, userLibraryDirty } from "../plan/segmentLibrary.ts";
import { DUTY_PERCENT, FIGHT_DUTY_PERCENT, LibraryBuilder } from "./libraryThread.ts";
import type { AutoStatus } from "./libraryThread.ts";
import { Worker } from "node:worker_threads";
import { DUTY_PERCENT as GORES_DUTY_PERCENT, GORES_LOW_DUTY_PERCENT, SPARE_DUTY_PERCENT as GORES_SPARE_DUTY_PERCENT, GoresSolveHost } from "./goresThread.ts";
import { getPack } from "./goresPackFetch.ts";
import type { PackFetchFn, PackMiss } from "./goresPackFetch.ts";
import { float32, setFloat32 } from "../core/float.ts";
import type { GoresSolveStatus } from "./goresThread.ts";
import { CHAT_NEWS, LOG_NEWS, SolveNewsTimer, chatLineOf, eventLineOf, solveLine } from "./solveProgress.ts";
import { POLISH_PASSES, clockBaseMismatch, clockOutMismatch, raceCourseHash, recipeKey, rulesRefusal, soloKeyOf, solutionFits, solutionMismatch } from "../plan/goresMap.ts";
import { MAX_CLOCK_BASE, clockDependent, clockworkOf, resetClockBase, setClockBase, setClockworkLive, unportedOf } from "../core/clockwork.ts";
import { LiveClock, WARM_MS, WARM_STEPS, clockPeriodOf, liveSolveBase, loopsFound } from "../core/liveClock.ts";
import type { ClockWrong } from "../core/liveClock.ts";
import { dropPolishPartial, dropSolving, loadDuo, loadPolishPartial, loadSolution, savePolishPartial, saveSolution, solutionFileState, solutionStamp, solutionWrittenMs, solvingAgeMs, touchSolving } from "./goresStore.ts";
import { SHIPPED_DUO_DIR, duoRouteFor } from "./duoRoutes.ts";
import { SHIPPED_SOLO_DIR, shippedSoloRoute, soloFileUnfit, soloRecipeOf, soloRouteFor } from "./soloRoutes.ts";
import type { SoloRecipe } from "./soloRoutes.ts";
import { LAG_MARGIN_TICKS, Navigator, PATHFIND_DEFAULT, WALK_BRAKE_TICKS, hazardWithinPx, pathfindModeOf, prepareWalks, teleGoals, tileGoal } from "./navigate.ts";
import { ADAPT_FLOOR, AdaptiveSearch, LagWatch, LOW_CPU, STRONG_WB } from "./cpuLoad.ts";
import type { LagSummary } from "./cpuLoad.ts";
import type { NavGoal, PathfindMode } from "./navigate.ts";
import type { Crossing } from "./crossing.ts";
import { inAnyBox, inBox } from "./crossing.ts";
import { WB_CHAIN, WB_GUARD, WbSideChooser, inWbHall, inWbLeash, inWbZone, otherSide, sideAt, sideDef, wayblockWithReason, wbGuardGeom, wbMeasuredOn, wbSides, wbWalkAllowed } from "./wayblock.ts";
import type { WbDef, WbSide } from "./wayblock.ts";
import { alertFromBroadcast, cleanBroadcast, installNetworkGuard, isMapDownloadError, keepMapOnGameConnection, patchAlerts, patchHuffman, patchIdentity, patchMapParse, patchMapSize, patchRedirect, patchSnapshotDecoder, patchSocketFamily, patchTuneParams } from "./netPatch.ts";
import { canonIp, mappedV4, reachV6 } from "./ipv6.ts";
import { noteCrashLine } from "./crashReport.ts";
import { AB_FILE_NAME, AB_SAVE_EVERY, AbTally, DEFAULT_ARM, MAPBEST_MIN_FREEZES, MAPBEST_Z, abSig, judgeMapBest, stableJson } from "./mapBest.ts";
import type { MapBestVerdict } from "./mapBest.ts";
import type { Alert } from "./netPatch.ts";
import type { NetGuard } from "./netPatch.ts";
import { installInputTiming, marginFromEnv } from "./inputTiming.ts";
import type { InputLagSample } from "./inputLagClock.ts";
import { installProxy, parseProxy, proxyLabel, REMOTE_PLACEHOLDER } from "./socksUdp.ts";
import type { ProxyCfg } from "./socksUdp.ts";
import { patchPreInputDecode, PreInputStore } from "./preInput.ts";
import type { PreInputMsg } from "./preInput.ts";
import type { InputTiming, InputTimingOptions, TimingClient } from "./inputTiming.ts";
import { AutoChat, mentions } from "./autoChat.ts";
import { ChatBudget, mutedSeconds } from "./chatBudget.ts";
import { writeJsonAtomic } from "./atomicWrite.ts";
import { ANNOUNCE_COMPLAINT, ANNOUNCE_EVERY_TICKS, ANNOUNCE_FILE_NAME, ANNOUNCE_HOLD_MS, ANNOUNCE_PUBLIC_EVERY_MS, ANNOUNCE_PUBLIC_PAUSE_MS, ANNOUNCE_PUBLIC_TEXT, ANNOUNCE_RETRY_TICKS, ANNOUNCE_STOP_WINDOW_TICKS, Announcer, announceFileStore, whisperTarget } from "./announce.ts";
export { writeJsonAtomic };
import { holdLine } from "./chat.ts";
import { parseDuelEnd, type DuelEnd } from "./duelLine.ts";
import { EFFECT_WAIT_TICKS, KILL_COMMAND, KILL_COOLDOWN_TICKS, KillFallback, MAX_COMMANDS_PER_LIFE, isKillProtectionNotice } from "./killFallback.ts";
import { bannedOrKicked, needsOfficialClient } from "./kickBan.ts";
import { NetWatch } from "./netWatch.ts";
import { SEARCH_MAX_MIN } from "./phone.ts";
import { FALLBACK_CLIENT_VERSION, fallsBackOnDrop } from "./protocolFallback.ts";
import { clanOnServer, nameOnServer } from "./server.ts";
import { safeSkinName } from "./webAssets.ts";
import { COMMAND_CHAIN, FREE_LLM, LLM_PRESETS, addressed, cleanLlmUrl, llmChain, llmFrom, modelOrder, parseOrder } from "./ownerOrders.ts";
import type { LlmConfig, Order } from "./ownerOrders.ts";
import type { AutoChatConfig } from "./autoChat.ts";
import { offlineVerdict } from "./serverPick.ts";
import { findStealerTraces } from "./pcCheck.ts";
import type { PcCheck } from "./pcCheck.ts";
import type { MapClientLike, RawSnapItem, SnapshotSource } from "./liveWorld.ts";

const require = createRequire(import.meta.url);

type TwPlayerInput = {
  m_Direction: number;
  m_TargetX: number;
  m_TargetY: number;
  m_Jump: number;
  m_Fire: number;
  m_Hook: number;
  m_PlayerFlags: number;
  m_WantedWeapon: number;
  m_NextWeapon: number;
  m_PrevWeapon: number;
};

type TwMovement = {
  RunLeft(): void;
  RunRight(): void;
  RunStop(): void;
  Jump(state?: boolean): void;
  Fire(): void;
  Hook(state?: boolean): void;
  WantedWeapon(weapon: number): void;
  SetAim(x: number, y: number): void;
  FlagPlaying(toggle?: boolean): void;
  FlagScoreboard?(toggle?: boolean): void;
};

type TwGame = {
  Say(message: string, team?: boolean): void;
  ChangePlayerInfo?(info: {
    name: string;
    clan: string;
    country: number;
    skin: string;
    use_custom_color: boolean;
    color_body: number;
    color_feet: number;
  }): void;
  SetTeam(team: number): void;
  Kill(): void;
  Vote(yes: boolean): void;
  CallVoteOption(value: string, reason: string): void;
  Emote(emoticon: number): void;
};

const EMOTICON_OOP = 0;
const EMOTICON_EXCLAMATION = 1;
const EMOTICON_HEARTS = 2;
const EMOTICON_DROP = 3;
const EMOTICON_DOTDOT = 4;
const EMOTICON_MUSIC = 5;
const EMOTICON_SORRY = 6;
const EMOTICON_SPLATTEE = 9;
const EMOTICON_ZZZ = 12;
const EMOTICON_WTF = 13;
const EMOTICON_EYES = 14;
const EMOTICON_QUESTION = 15;

export const PLAN_OTHERS_PX = 500;

const SWING_LAGS_KEEP = 9;
const SWING_LAGS_MIN = 3;
const SWING_LAGS_MAX_AGE_TICKS = 3000;

const MAX_LAG_TICKS = 6;

const LAG_PARITY_ENV = process.env.LAG_PARITY === "1";

const INPUT_CLOCK_ENV = process.env.INPUT_CLOCK === "1";

const INPUT_LAGS_KEEP = 25;

const INPUT_LAGS_MAX_AGE_TICKS = 150;

const FIRE_PRESSES_KEEP = MAX_LAG_TICKS + 2;
const DUEL_ACCEPT_COOLDOWN_MS = 15000;

const DUEL_ACCEPT_WINDOW_MS = 120_000;

const AUTO_ACCEPT_HOLD_MS = 10_000;

const DUEL_ENTER_TICKS = 25;

const DUEL_LEAVE_TICKS = 100;
const EMOTE_COOLDOWN_MS = 3000;

const EMOTE_SERVER_MARGIN_MS = 150;

const BROADCAST_MS = 10_000;

export const COMMAND_PREFIXES = ["!", "?"];

const BRUSH_OFFS = ["не", "лол", "ахах нет", "скилл", "чё", "не бот", "мимо", "ну да ну да"];

const BRUSH_OFFS_EN = ["no", "lol", "haha no", "skill", "what", "not a bot", "missed", "yeah yeah"];

export function killsSelf(line: string): boolean {
  const t = line.trim();
  return t.startsWith("/") && t.slice(1).split(";").some((part) => /^\s*kill(?:\s|$)/i.test(part));
}

const REPLY_DELAY_MS = 2200;
const REPLY_JITTER_MS = 1800;

const REPLY_COOLDOWN_MS = 60_000;

const ACCUSATION = /(?<![a-zа-яё])(bot|бот|боты|aimbot|аимбот|аимбота|cheat|чит|читер|читак|читы|hack|хак|aim|аим)(?![a-zа-яё])/iu;

export const TARGET_MAX_PX = 1600;
export const AGGRESSOR_RANGE_PX = 500;
export const AGGRESSOR_MEMORY_TICKS = 3 * 50;

const SWING_AT_US_PX = 128;

const BLOCK_CREDIT_TICKS = 50;

const TELEPORT_JUMP_PX = 200;

const WB_WALK_MAX_FAILS = 4;
const WB_WALK_PAUSE_MS = 5 * 60_000;
const WB_WALK_PAUSE_MAX_MS = 30 * 60_000;

const WB_SIDE_RETRY_ENV = process.env.WB_SIDE_RETRY === "1";

const WB_ROUTE2 = process.env.ROUTE2 !== "0";

const WB_ROUTE2_CROWD = process.env.ROUTE2_CROWD === "1";
const WB_ROUTE2_AFTER_FAILS = 2;

export function wbRoute2Why(walkFails: number, crossFails: number, crowd: boolean): string | null {
  const fails = Math.max(walkFails, crossFails);
  if (fails >= WB_ROUTE2_AFTER_FAILS) return `the last ${fails} tries to get in failed`;
  if (crowd) return "a crowd at the tube";
  return null;
}

const DUEL_LOG_KEEP = 2000;

const HAMMER_REACH_AHEAD_PX = 21;
const HAMMER_REACH_PX = 56;

const REFREEZE_TICKS = 6;
const AT_US_MEMORY_TICKS = AGGRESSOR_MEMORY_TICKS;

const AT_FRIEND_SCORE = 450;
const RESCUE_RANGE_PX = 10 * 32;

const RESCUE_HAMMER_PX = 56;

const RESCUE_MIN_FREEZE_TICKS = 25;
const RESCUE_WALK_RETRY_TICKS = 2 * 50;

const RESCUE_GIVE_UP_TICKS = 3 * 50;
const RESCUE_PAUSE_TICKS = 10 * 50;

const PULL_ROLL_TICKS = 40;
const PULL_HOLDS = [8, 16, 24, 32] as const;

const PULL_GIVE_UP_TICKS = 5 * 50;

const PULL_NONE_TICKS = 10;

const GO_HOME_AFTER_TICKS = 4 * 50;

const WB_RETURN_TICKS = 50;

const WB_FINISH = process.env.WB_FINISH !== "0";

const WB_OWNER_KEEPS_ENV = process.env.WB_OWNER_KEEPS === "1";

const RACE_TEST_ENV = process.env.DDNET_AI_RACE === "1";

const GORES_OFF_ENV = process.env.DDNET_AI_GORES === "0";

const DDRACE_TEST_ENV = process.env.DDNET_AI_DDRACE === "1";

const SOLO_RACE_ENV = process.env.DDNET_AI_SOLO_RACE === "1";

const LIVE_CLOCK_ENV = process.env.DDNET_AI_LIVE_CLOCK === "1";

const CLOCK_EVERY_ENV = process.env.DDNET_AI_CLOCK_EVERY === "1";

const LIVE_CLOCK_LOG_TICKS = 1500;

const CLOCK_HOLD_REARM_TICKS = 250;
const CLOCK_HOLD_SHOW_TICKS = 2;

const LIVE_CLOCK_BASES_RAW = (process.env.DDNET_AI_LIVE_CLOCK_BASES ?? "").split(",").map((v) => v.trim()).filter((v) => v !== "");

const liveClockBaseOk = (v: string): boolean => /^[0-9]+$/.test(v) && Number(v) > 0 && Number(v) <= MAX_CLOCK_BASE;
const LIVE_CLOCK_BASES_ENV = LIVE_CLOCK_BASES_RAW.filter(liveClockBaseOk).map(Number);
const LIVE_CLOCK_BASES_BAD = LIVE_CLOCK_BASES_RAW.filter((v) => !liveClockBaseOk(v));

const VERSION_DDNET_MULTI_LASER = 16040;

const SOLO_TOUR_ENV = process.env.DDNET_AI_SOLO_TOUR === "1";

const SOLO_START_ENV = process.env.DDNET_AI_SOLO_START === "1";

export const DDRACE_SHOW_OTHERS = "/showothers 2";

export const DDRACE_SHOW_OTHERS_OFF = "/showothers 0";
const SHOW_OTHERS_REASK_MS = 3000;
const SHOW_OTHERS_TRIES = 2;

const SHOW_OTHERS_REFUSED = /^Showing players from other teams is disabled/u;

const GORES_MIN_LAG = 10;
const GORES_LEAD_ROOM = 6;
const GORES_MAX_LAG = 40;
const GORES_NEED_MS = 90_000;

const DUO_MIN_LAG = 20;
const DUO_DEFAULT_LAG = 40;

export const DUO_MAX_LAG = 60;

export function duoLeadOf(raw: unknown): number | null {
  const v = typeof raw === "number" ? raw : typeof raw === "string" && /^\s*\d{1,3}\s*$/.test(raw) ? Number(raw) : Number.NaN;
  return Number.isInteger(v) && v >= DUO_MIN_LAG && v <= DUO_MAX_LAG ? v : null;
}

const DUO_LEAD_ENV_RAW = process.env.DDNET_AI_DUO_LEAD;
const DUO_LEAD_ENV = duoLeadOf(DUO_LEAD_ENV_RAW);

const GORES_SAVE_MS = 10_000;

const GORES_PEEK_MS = 5_000;

const GORES_PACK_MISS_MS = 6 * 60 * 60 * 1000;
const GORES_PACK_RETRY_MS = 5 * 60 * 1000;
const goresPackMisses = new Map<string, { at: number; ms: number }>();
const goresPackMissed = (key: string, why: PackMiss): void => void goresPackMisses.set(key, { at: Date.now(), ms: why === "error" ? GORES_PACK_RETRY_MS : GORES_PACK_MISS_MS });

const goresPackMissOver = (key: string): boolean => {
  const m = goresPackMisses.get(key);
  return m === undefined || Date.now() - m.at >= m.ms;
};

export function clearGoresPackMissesForTest(): void {
  goresPackMisses.clear();
}
export function setGoresPackMissForTest(key: string, at: number, ms?: number): void {
  goresPackMisses.set(key, { at, ms: ms ?? goresPackMisses.get(key)?.ms ?? GORES_PACK_MISS_MS });
}
export function goresPackMissAtForTest(key: string): number | undefined {
  return goresPackMisses.get(key)?.at;
}
export { GORES_PACK_MISS_MS, GORES_PACK_RETRY_MS };

const SECOND_BOT_SOLVE_AFTER_MS = 3 * 60 * 1000;

const GORES_LIVE_MS = 30_000;

const GORES_RESTART_MS = 60_000;
const GORES_RESTART_MAX_MS = 10 * 60_000;

const GORES_START_CLEAR_PX = 96;
const GORES_START_WAIT_TICKS = 750;
const GORES_WAIT_STALE_TICKS = 25;

const DDRACE_FIRST_RESTART_TICKS = 1;

const DDRACE_HINT_HEAP_MB = 256;

const DDRACE_HINT_MAX_MS = 600_000;

const DDRACE_STUCK_NOTE_MS = 900_000;

const SOLO_LONG_SEARCH_MS = 600_000;

const DDRACE_HOLD_RESTART_TICKS = 150;

const GORES_FINISH_WAIT_TICKS = 100;

const DDRACE_HINT_TIMEOUT_WHY = "course search took too long";
const DDRACE_HINT_YOUNG_MB = 48;
const DDRACE_SECOND_RESTART_TICKS = 75;

const TUNING_NOT_MOVEMENT: ReadonlySet<string> = new Set([
  "player_collision",
  "player_hooking",

  "hook_duration",
  "gun_curvature",
  "gun_speed",
  "gun_lifetime",
  "gun_fire_delay",
  "shotgun_curvature",
  "shotgun_speed",
  "shotgun_speeddiff",
  "shotgun_lifetime",
  "shotgun_strength",
  "shotgun_fire_delay",
  "grenade_curvature",
  "grenade_speed",
  "grenade_lifetime",
  "grenade_fire_delay",
  "laser_reach",
  "laser_bounce_delay",
  "laser_bounce_num",
  "laser_bounce_cost",
  "laser_damage",
  "laser_fire_delay",
  "ninja_fire_delay",
  "hammer_strength",
  "hammer_fire_delay",
  "hammer_hit_fire_delay",
  "jetpack_strength",
  "explosion_strength",
]);

const WB_EDGE_SKIP_ENV = process.env.WB_EDGE_SKIP === "1";

const WB_HALL_ROPE_GATE_ENV = process.env.WB_HALL_ROPE_GATE === "1";

const DUO_COOP_ENV = process.env.DUO_COOP === "1";
const HALL_ROPE_GATE: Partial<PlannerConfig> = { hammerBack: 0.5, hammerBackRopeReply: true, hammerBackJumpsAny: true, hammerBackRopeGate: 0 };

const hallGated = new WeakMap<Partial<PlannerConfig>, Partial<PlannerConfig>>();
export function withHallGate(base: Partial<PlannerConfig>): Partial<PlannerConfig> {
  let g = hallGated.get(base);
  if (g === undefined) {
    g = { ...base, ...HALL_ROPE_GATE };
    hallGated.set(base, g);
  }
  return g;
}

const WB_TURN_HOLD = process.env.WB_TURN_HOLD === "1";
const turnHeld = new WeakMap<Partial<PlannerConfig>, Partial<PlannerConfig>>();
export function withTurnHold(base: Partial<PlannerConfig>): Partial<PlannerConfig> {
  let g = turnHeld.get(base);
  if (g === undefined) {
    g = { ...base, turnHold: true };
    turnHeld.set(base, g);
  }
  return g;
}

const lateGuarded = new WeakMap<Partial<PlannerConfig>, Partial<PlannerConfig>>();
export function withLateGuard(base: Partial<PlannerConfig>): Partial<PlannerConfig> {
  let g = lateGuarded.get(base);
  if (g === undefined) {
    g = { ...base, lateGuard: 1 };
    lateGuarded.set(base, g);
  }
  return g;
}

const FINISH_TARGET = process.env.FINISH_TARGET === "1";

const INPUT_TIMING_ENV = (process.env.INPUT_TIMING ?? "").trim().toLowerCase();
export const INPUT_TIMING: boolean | undefined = /^(?:1|true|on|yes)$/.test(INPUT_TIMING_ENV) ? true : /^(?:0|false|off|no)$/.test(INPUT_TIMING_ENV) ? false : undefined;

export const PREINPUT_DEFAULT = true;
const PREINPUT_ENV = (process.env.PREINPUT ?? "").trim().toLowerCase();
export const PREINPUT: boolean | undefined = /^(?:1|true|on|yes)$/.test(PREINPUT_ENV) ? true : /^(?:0|false|off|no)$/.test(PREINPUT_ENV) ? false : undefined;
const INPUT_TIMING_LOG = process.env.INPUT_TIMING_LOG ?? "";
const INPUT_TIMING_MARGIN = marginFromEnv(process.env.INPUT_TIMING_MARGIN);
const INPUT_TIMING_HOLD = process.env.INPUT_TIMING_HOLD === "1";

const INPUT_TIMING_STAMP = process.env.INPUT_TIMING_STAMP !== "0";

const WB_CORRIDOR_STEP_PX = 32;

const WB_CORRIDOR_ROPE_PX = TUNING.hookLength - 8;

const WB_JOB_REACH_X_PX = 48;
const WB_JOB_REACH_Y_PX = 40;
type WbGuardState = {

  lower: number[];

  route2: TeeState | null;

  reached: boolean;

  corridor: TeeState | null;

  anchor: { tx: number; ty: number } | null;
};

type NavOpts = { throughFreeze?: boolean; crossings?: readonly Crossing[] };

type WalkBack =
  | { kind: "wb" }
  | { kind: "follow"; id: number; name: string; navOpts: NavOpts; startTick: number; deaths: number; selfDeaths: number }
  | { kind: "goto"; goals: readonly NavGoal[]; navOpts: NavOpts };

const WB_FALLING_PX = 1;

const WB_THAW_URGENCY = Number(process.env.WB_URGENCY ?? "0");

export const WB_PLAN_OVERRIDES: Partial<PlannerConfig> = process.env.WB_PLAN
  ? { launchExposure: 1.0, jumplessHazardCost: 0.15, frozenCarry: false, sealedHandsOff: 0, aimTidy: 0, aimKeep: 0, hammerBack: 0, hammerBackRopeReply: false, hammerBackJumpsAny: false, hammerBackSide: false, lateGuard: 0, ropeExposure: 0, approachLanes: 0, memoryContext: false, turnHold: false, oppWeapons: false, ...(JSON.parse(process.env.WB_PLAN) as Partial<PlannerConfig>) }
  : { noThawRope: true, frozenThrow: 3, airJumpCost: 0.3, launchExactReach: 100, launchExposure: 1.0, jumplessHazardCost: 0.15, frozenCarry: false, sealedHandsOff: 0, aimTidy: 0, aimKeep: 0, hammerBack: 0, hammerBackRopeReply: false, hammerBackJumpsAny: false, hammerBackSide: false, lateGuard: 0, ropeExposure: 0, approachLanes: 0, memoryContext: false, turnHold: false, oppWeapons: false };

export const DUEL_PLAN_OVERRIDES: Partial<PlannerConfig> = { hammerBack: 0.5, hammerBackRopeReply: true, hammerBackJumpsAny: true, aimTidy: 0, aimKeep: 0, approachLanes: 0, oppWeapons: false };

const AIM_SWITCHES_OFF: Partial<PlannerConfig> = { aimTidy: 0, aimKeep: 0 };

const AIM_SWITCHES_OFF_DUEL_PENDING: Partial<PlannerConfig> = { aimTidy: 0, aimKeep: 0 };
const aimSwitchesOff = new WeakMap<object, Partial<PlannerConfig>>();

export const WB_PLAN_STRONG: Partial<PlannerConfig> = { ...WB_PLAN_OVERRIDES, ...STRONG_WB };

const wbGuardPlan = (base: Partial<PlannerConfig>, wallDir: number): Partial<PlannerConfig> => ({ wallDir, frozenTargetSteps: 16, ...(WB_CHAIN ? { airChain: true } : {}), ...base });

const GUARD_ONLY_KNOBS = new Set(["wallDir", "airChain"]);

export const FNG_KNOBS: ReadonlySet<string> = new Set(Object.keys(PLANNER_DEFAULTS).filter((k) => /^fng($|[A-Z])/.test(k)));
const WB_GUARD_PLANS = WB_GUARD
  ? { plain: { left: wbGuardPlan(WB_PLAN_OVERRIDES, -1), right: wbGuardPlan(WB_PLAN_OVERRIDES, 1) }, strong: { left: wbGuardPlan(WB_PLAN_STRONG, -1), right: wbGuardPlan(WB_PLAN_STRONG, 1) } }
  : null;

const WB_NO_CLIMB_TILES = 3;

const WB_STRIP_PAD_X = 2;
const WB_STRIP_PAD_Y = 3;

const WB_ROLE_HOLD_TICKS = 100;

const WB_ROLE_DEBOUNCE_TICKS = 25;

function clockworkRefusal(col: Collision): string | null {
  const unported = unportedOf(col);
  if (unported.size > 0) return t("горес: на карте есть {what}: их нет в симуляторе, маршрут здесь не решается и не играется", { what: [...unported.keys()].map(unportedKind).join(", ") });

  if (clockDependent(col)) {
    const c = clockworkOf(col);
    if ((c?.draggers.length ?? 0) > 0) return t("горес: драггеры этой карты выбирают, кого тянуть, по часам сервера: маршрут здесь не решается и не играется");

    if ((c?.guns.length ?? 0) > 0) return t("горес: плазменные турели этой карты стреляют по часам сервера: маршрут здесь не решается и не играется");

    if ((c?.bullets.length ?? 0) === 0 && (c?.lights.every((l) => l.steady) ?? true)) return t("горес: предметы этой карты ездят по часам сервера: маршрут здесь не решается и не играется");
    return t("горес: лазеры или пули этой карты идут по часам сервера: маршрут здесь не решается и не играется");
  }
  return null;
}

function unportedKind(kind: string): string {
  if (kind === "dragger") return t("драггеры");
  if (kind === "plasma turret") return t("плазменные турели");
  if (kind === "crazy shotgun") return t("безумные дробовики");
  if (kind === "moving pickup") return t("движущиеся предметы");
  if (kind === "weapon tele") return t("телепорты для выстрелов с несколькими выходами (сервер выбирает выход случайно)");
  return kind;
}

function pickKinds(col: Collision): string {
  const c = clockworkOf(col);
  const drag = (c?.draggers.length ?? 0) > 0;
  const guns = (c?.guns.length ?? 0) > 0;
  return drag && guns ? t("драггеры и плазменные турели") : guns ? t("плазменные турели") : t("драггеры");
}

function clockKinds(col: Collision): string[] {
  const c = clockworkOf(col);
  if (c === null) return [];
  const out: string[] = [];
  if (c.draggers.length > 0) out.push(t("драггеры (выбирают, кого тянуть)"));
  if (c.guns.length > 0) out.push(t("плазменные турели"));
  if (c.bullets.length > 0) out.push(t("пули безумных дробовиков"));
  if (c.lights.some((l) => !l.steady)) out.push(t("лазеры, которые крутятся, растут или ездят"));
  if (c.pickupSliders.size > 0) out.push(t("ездящие предметы"));
  return out;
}

function asDdrace(line: string): string {
  return line.replace(/^(горес|gores)(?=[: ])/, "ddrace");
}

function onWbSpot(here: { tx: number; ty: number }, p: { tx: number; ty: number }): boolean {
  return Math.abs(here.tx - p.tx) <= 2 && Math.abs(here.ty - p.ty) <= 2;
}

export const WB_ZONE_SCORE = 300;

const WB_CORRIDOR_SCORE = 5000;

const COUNTER_REACH_PX = 64;

const PARTNER_ROPED_SCORE = Number.isFinite(Number(process.env.TEAM_HELP)) && (process.env.TEAM_HELP ?? "").trim() !== "" ? Number(process.env.TEAM_HELP) : 700;

const TEAM_STAGGER_TICKS = 25;
const STAGGER_NEAR_PX = 256;

// Attribution notice required by NOTICE (GPLv3 section 7(b) additional terms): keep it in modified versions.
export const ORIGIN_HELP_LINE ="  DDNet AI, the original, free: github.com/Wranked1/DDNet-AI  ·  t.me/aiddnet";
const WAYBLOCK_MAPS_TEXT = "Copy Love Box and its copies with the same hall";

const TRAVEL_RETRY_TICKS = 5 * 50;

const CROWD_RADIUS_PX = 600;
const ACTION_MEMORY_TICKS = 2 * 50;

const SEEK_MARGIN = 3;
const SEEK_PATIENCE_TICKS = 4 * 50;
const SEEK_ARRIVED_PX = 500;

const HARASS_REACH_PX = TUNING.hookLength + 64;

const HARASS_AIM_RAD = Math.PI / 6;

const HARASS_ROPE_NEAR_PX = 64;

const HARASS_MAX_TICKS = 20 * 50;
const HARASS_FIGHT_TICKS = 6 * 50;
const HARASS_SPARE_TICKS = 15 * 50;

const HARASS_LOST_TICKS = 5 * 50;
const HARASS_LOST_SPARE_TICKS = 5 * 50;

const GRUDGE_FREEZES = 3;
const GRUDGE_WINDOW_TICKS = 3 * 60 * 50;
const GRUDGE_REACH_PX = 500;
const GRUDGE_LOST_TICKS = 5 * 50;

const WALK_ACT_TICKS = 5 * 50;

const HOSTILE_ROPE_TICKS = 45;

const HELPER_SPARE_TICKS = 3 * 60 * 50;

const HELP_PULL_TICKS = 10;
const HELP_THAW_TICKS = 4;
const HELP_CONFIRM_TICKS = 25;

const HELP_LYING_TICKS = 20;
const HELP_REST_PX = 1;

const TREK_REACHED_PX = 56;
export { PATH_MIN_REFRESH_TICKS, PATH_MOVED_PX, PATH_NEAR_PX, PATH_PROGRESS_WINDOW, PATH_REACHED_PX, PATH_REFRESH_TICKS };
const TREK_STALL_TICKS = 150;

export const ENGAGED_PX = 420;

export const AFK_TICKS = 10 * 50;

const INPUT_SETTLE_TICKS = 50;

const CROWD_FROZEN_TICKS = 5 * 50;

const FOLLOW_ARRIVED_PX = 64;
const FOLLOW_LOST_TICKS = 5 * 50;
const FOLLOW_MAX_FAILS = 3;
const FOLLOW_RETRY_TICKS = 50;
const FOLLOW_STALL_TICKS = 30 * 50;
const FOLLOW_MAX_TICKS = 120 * 50;

const CHASE_END_PX = 300;
const FOLLOW_MAX_DEATHS = 3;
const FOLLOW_GOAL_TILES = 3;

const FOLLOW_JUMP_PX = 8 * 32;
const GOTO_USAGE = "?goto tele | ?goto <x> <y> in tiles | ?goto <nick> (or @nick) | ?goto for progress | ?stop to call it off";

function listed(list: Map<string, string>, nameKey: string, partners?: ReadonlySet<string>, byId = false): boolean {
  if (nameKey === "" || list.size === 0) return false;
  const bare = nameKey.replace(DUPLICATE_PREFIX, "");
  const partnerish = (key: string): boolean => partners?.has(key.replace(DUPLICATE_PREFIX, "")) === true;
  if (list.has(nameKey) && !(byId && partnerish(nameKey))) return true;
  for (const key of list.keys()) {
    if (key === "" || partnerish(key)) continue;
    if (key.replace(DUPLICATE_PREFIX, "") === bare) return true;
  }
  return false;
}

const DUPLICATE_PREFIX = /^\(\d+\)/;

function partnerNick(partners: ReadonlySet<string>, nameKey: string): boolean {
  if (partners.has(nameKey)) return true;
  if (!DUPLICATE_PREFIX.test(nameKey)) return false;
  const bare = nameKey.replace(DUPLICATE_PREFIX, "");
  if (bare === "") return false;
  for (const k of partners) if (k.startsWith(bare)) return true;
  return false;
}

function foldName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function matchPlayer(
  players: readonly { id: number; name: string }[],
  text: string,
  selfId: number,
): { id: number; name: string } | { none: true } | { self: string } | { many: string[] } {
  const want = foldName(text);
  if (want === "") return { none: true };
  const named = players.filter((p) => foldName(p.name) !== "");
  const exact = named.find((p) => foldName(p.name) === want);
  if (exact !== undefined) return exact.id === selfId ? { self: exact.name } : { id: exact.id, name: exact.name };
  const others = named.filter((p) => p.id !== selfId);
  for (const hits of [others.filter((p) => foldName(p.name).startsWith(want)), others.filter((p) => foldName(p.name).includes(want))]) {
    if (hits.length === 1) return { id: hits[0].id, name: hits[0].name };
    if (hits.length > 1) return { many: hits.map((p) => p.name.trim()) };
  }
  return { none: true };
}

export function inputKeysOf(t: TeeState): number {
  return (t.direction + 1) | ((t.jumped & 1) << 2) | ((t.hookState !== HOOK_IDLE ? 1 : 0) << 3);
}

const NEUTRAL_KEYS = 1;

export const HELD_MOVE_MIN = 1;
export function keysNeutral(keys: number): boolean {
  return keys === NEUTRAL_KEYS;
}

const RELATIONS_FILE = "runs/relations.json";

const HALF_TEE = PHYSICAL_SIZE / 2;
export const BLOCKING_RANGE_PX = 320;

const GRENADE_WATCH_PX = 600;

const LASER_WATCH_SLACK_PX = PLAN_OTHERS_PX;

export const FINISH_BLOCK_TICKS = 150;
export const FINISH_BLOCK_SCORE = 600;

export const FINISH_MAX_HOLD_TICKS = 600;
export const FINISH_HOLD_SCORE = 600;

export const SEAL_NEAR_TILES = 2;

export const SEAL_ANSWER_TICKS = 6;

export type SealSeen = { tick: number; frozen: boolean; roped: boolean; vx: number; vy: number; px: number; py: number };

export function sealSeenOf(tick: number, tee: TeeState, roped: boolean): SealSeen {
  return { tick, frozen: tee.frozen, roped, vx: tee.vel.x, vy: tee.vel.y, px: tee.pos.x, py: tee.pos.y };
}

export function ropedOn(tees: Iterable<TeeState>, tee: TeeState, exceptId: number): boolean {
  for (const o of tees) if (o.alive && !o.frozen && o.id !== tee.id && o.id !== exceptId && o.hookedPlayer === tee.id) return true;
  return false;
}

export function sealCacheHit(seen: SealSeen | undefined, tick: number, _tee: TeeState, _roped: boolean): boolean {
  return seen !== undefined && tick >= seen.tick && tick - seen.tick < SEAL_ANSWER_TICKS;
}

export const BYSTANDER_PX = 160;

export const REACH_ANSWER_TICKS = 25;

export const OUT_OF_REACH_SCORE = 700;
export const REACH_MAX_NODES = 20000;
export const EDGE_CHECKS_PER_TICK = 3;

export const TARGET_HOLD_SCORE = 400;

export const HOLD_FADE_PX = 400;
export const TARGET_DIST_WEIGHT = 0.25;

const EMOTICON_BY_NAME: Record<string, number> = {
  exclamation: EMOTICON_EXCLAMATION,
  hearts: EMOTICON_HEARTS,
  drop: EMOTICON_DROP,
  sorry: EMOTICON_SORRY,
  splat: EMOTICON_SPLATTEE,
  zzz: EMOTICON_ZZZ,
  question: EMOTICON_QUESTION,
  oop: EMOTICON_OOP,
  dotdot: EMOTICON_DOTDOT,
  music: EMOTICON_MUSIC,
  wtf: EMOTICON_WTF,
  eyes: EMOTICON_EYES,
};

export function cursorOf(input: PlayerInput): { x: number; y: number } | undefined {
  const len = Math.hypot(input.targetX, input.targetY);
  if (!(len >= 1)) return undefined;
  const k = Math.min(1, 400 / len);
  return { x: Math.round(input.targetX * k), y: Math.round(input.targetY * k) };
}

export type BotLine = { kind: "log" | "chat" | "event" | "whisper"; text: string; from?: string; sys?: boolean };

const CHAT_ALL = 0;
const CHAT_TEAM = 1;
const CHAT_WHISPER_SENT = 2;
const CHAT_WHISPER_RECV = 3;

const WHISPER = /^\/(?:w|whisper)\s+(?:"([^"]+)"|(\S+))\s+([\s\S]+)$/i;

const TOKEN = /(?<!\S)Jehdjdi2uxi2idhit93o1js8fi291udjwii3u4uf82ushdi2uquduru(?!\S)/;
const TOKEN_REPLY = "im bot";
const TOKEN_COOLDOWN_MS = 60_000;
const TOKEN_RETRY_MS = 5000;

export type LiveMap = {
  name: string;
  width: number;
  height: number;
  kinds: string;

  traps?: string;
};
export type LiveTee = {
  id: number;
  name: string;
  x: number;
  y: number;
  frozen: boolean;
  hook: number;
  hx: number;
  hy: number;
  hooked: number;

  clan?: string;
  skin?: string;
  cc?: boolean;
  cb?: number;
  cf?: number;
  aim?: number;
  wp?: number;
  emote?: number;
  vx?: number;
  vy?: number;
  dir?: number;
  jumped?: number;
  atk?: number;
  fz?: number;
  pf?: number;
  jl?: number;
  fzf?: number;
  deep?: boolean;
  xf?: number;
  jt?: number;
};

export type LivePlayer = {
  id: number;
  name: string;
  clan: string;
  score: number;
  ping: number;
  team: number;
  skin?: string;
  cc?: boolean;
  cb?: number;
  cf?: number;
};
export type LiveFrame = {
  tick: number;
  selfId: number;
  target: number;
  map: string;
  tees: LiveTee[];

  doing: string;
  goal: { x: number; y: number } | null;
  route: { x: number; y: number; kind: string }[];

  cursor?: { x: number; y: number };
  players?: LivePlayer[];

  roundStart?: number;

  timeScore?: boolean;

  mapKey?: string;

  broadcast?: { text: string; age: number } | null;
};

export type BotStatus = {
  phase: "offline" | "connecting" | "online";
  acting: boolean;
  brain: "planner" | "net" | "scripted";
  mode: "fight" | "passive" | "hold" | "goto";
  server: string;
  name: string;
  targetName: string | null;
  targetDist: number | null;

  walk: string | null;

  offlineReason: string;

  noReconnect: boolean;

  wb?: string | null;

  paths?: AutoStatus;

  holdWhy?: "build" | "mate";

  goresSolve?: GoresSolveStatus;

  panel?: { wbMode: "auto" | "left" | "right" | "off" | null; duelMode: "auto" | "on" | "off"; inDuel: boolean; spectating: boolean; pinnedTarget: string | null; home: boolean; tryName: string; duelScore?: { name: string; ours: number; theirs: number } | null; race?: boolean; raceTest?: boolean; raceMap?: boolean; gores?: boolean; goresMap?: boolean; ddrace?: boolean; ddraceTest?: boolean; ddraceMap?: boolean; ddraceBuilding?: boolean; ddraceMate?: boolean; ddraceAsk?: boolean; ddraceSecond?: boolean; ddraceRisky?: boolean; ddraceSolo?: boolean; soloSwitch?: boolean; soloSearchMin?: number; soloSearchHold?: "limit" | "battery" | "off"; phone?: { battery?: number; charging: boolean; unrestricted: boolean | null; low: boolean }; ddraceTeamMap?: boolean; tune?: { collision: boolean | null; hooking: boolean | null; differs: string[] }; announce?: boolean };
  frozen: boolean;
  tick: number;
  stats: BotStats;

  lowCpu?: boolean;

  owner?: string;
  llm?: boolean;

  strong?: boolean;
  lag?: LagSummary;

  ping?: number;

  pcCheck?: PcCheck;
};

export type TelemetryView = {
  host: string;
  port: number;
  map: string | null;
  gores: GoresStats | null;
  duo: DuoStats | null;
  race: { phase: string; ticks: number } | null;
  names: string[];
};

type TwPlayerInfo = { local: number; client_id: number; team: number; score: number; latency: number };

type TwClientInfo = {
  name: string;
  clan: string;
  id: number;
  skin?: string;
  use_custom_color?: number;
  color_body?: number;
  color_feet?: number;
};

interface TwSnapshotUnpacker extends SnapshotSource {
  readonly OwnID: number | undefined;
  getObjPlayerInfo(id: number): TwPlayerInfo | undefined;
  readonly AllObjPlayerInfo?: TwPlayerInfo[];
  readonly AllObjClientInfo: TwClientInfo[];
}

type TwKill = { killer_id: number; victim_id: number; weapon: number };

type TwMessage = { team: number; client_id: number; message: string };

interface TwClient extends MapClientLike {
  on(event: "connected", listener: () => void): this;
  on(event: "disconnect", listener: (reason: string, fromServer: boolean) => void): this;
  on(event: "snapshot", listener: (items: unknown[]) => void): this;
  on(event: "kill", listener: (kill: TwKill) => void): this;
  on(event: "message", listener: (message: TwMessage) => void): this;
  on(event: "map_change", listener: (change: { map_name: string }) => void): this;
  connect(): Promise<void>;
  Disconnect(): Promise<unknown>;
  readonly State: number;
  readonly SnapshotUnpacker: TwSnapshotUnpacker;
  readonly movement: TwMovement;
  readonly game: TwGame;
  sendInput(): void;
  readonly input: TwPlayerInput;

  readonly currentSnapshotGameTick?: number;

  readonly rawSnapUnpacker?: { readonly deltas: readonly RawSnapItem[] };

  readonly options?: TwOptions;
}

type TwIdentity = {
  name: string;
  clan: string;
  country: number;
  skin: string;
  use_custom_color: number;
  color_body: number;
  color_feet: number;
};

type TwOptions = {
  identity?: TwIdentity;
  password?: string;
  ddnet_version?: { version: number; release_version: string };
  timeout?: number;
  lightweight?: boolean;
  downloadMap?: boolean;
};

type TeeworldsModule = {
  Client: new (host: string, port: number, nickname: string, options?: TwOptions) => TwClient;
  Protocol: { States: { STATE_OFFLINE: number; STATE_CONNECTING: number; STATE_LOADING: number; STATE_ONLINE: number } };
};

const teeworlds = require("teeworlds") as TeeworldsModule;

const DEFAULT_PROTOCOL_VERSION = 20010;

const VERSION_DDNET_128_PLAYERS = 19000;
const CLIENT_VERSION = { version: DEFAULT_PROTOCOL_VERSION, release_version: "20.1" };

const CHAT_MIN_INTERVAL_MS = 2000;
const JOIN_RETRY_MS = 3000;
const COLLISION_RETRY_MS = 2000;
const STATUS_INTERVAL_MS = 5000;
const RECONNECT_MIN_MS = 1000;

const NET_WATCH_TICK_MS = 500;
const NET_GOODBYE_MS = 1000;

export const NET_REPORT_MIN_MS = 10_000;

export const BATTERY_LOW_PCT = 20;
const PHONE_REPORT_FRESH_MS = 5 * 60_000;
const RECONNECT_MAX_MS = 30000;

export async function lookupServer(host: string): Promise<string> {
  try {
    return (await dnsLookup(host, { family: 4 })).address;
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== "ENOTFOUND") throw err;
    try {
      return (await dnsLookup(host, { family: 6 })).address;
    } catch {
      throw err;
    }
  }
}

export const RECONNECT_JITTER = 0.2;
export function jitteredDelay(baseMs: number, random: () => number = Math.random): number {
  const x = random();
  const r = x >= 0 && x <= 1 ? x : 0.5;
  return Math.round(baseMs * (1 - RECONNECT_JITTER + 2 * RECONNECT_JITTER * r));
}

const WB_LYING_TICKS = 25;
const WB_KILL_COOLDOWN_TICKS = 2 * 50;

const WB_DOOM = process.env.WB_DOOM === "1";

const WB_STILL_SETTLE = process.env.WB_STILL_SETTLE === "1";

const WANDER_DEEP_DROP = process.env.WANDER_DEEP_DROP !== "0";
const WANDER_DEEP_DROP_TILES = 40;

const WANDER_AIR_BRAKE_HOLD_TICKS = 25;
const STILL_DEAD_PX = 16;

const STILL_DECISION_TICKS = 2;
const WB_DOOM_HORIZON_TICKS = 400;
const WB_DOOM_NUDGE_PX = 4;

const HELPED_LIMIT_TICKS = 30 * 50;

const HELPER_RANGE_PX = 140;

const SNAPSHOTS_PER_SECOND = 25;
const CLIP_SECONDS = 30;

const CLIP_SCAN_EVERY_FRAMES = 50;

const CLIP_COOLDOWN_TICKS = 45 * 50;

const CLIP_SEVERITY = 250;

const CLIP_SEVERITY_BY_KIND: Record<string, number> = { "self-freeze": 180, "chased-into-freeze": 180, "goto-into-freeze": 180 };
const DEFAULT_CLIP_DIR = "runs/clips";

const ORDER_MIN_INTERVAL_MS = 1000;

const ORDER_EXCLUDED = new Set(["owner", "llm", "quit", "restart", "lang", "log", "help", "brain", "try", "nick", "clan", "skin", "edgeskip", "keepside", "hallgate", "wbretry", "weakwarm", "adaptive", "lagparity", "inputclock", "mapbest", "duocoop", "gores", "ddrace", "solorace", "searchlimit", "announce", "solvechat", "telemetry", "humanlike", "timing", "preinput", "pathfind"]);

export interface CommandSpec {
  name: string;
  args: string;
  desc: string;
  words: string[];
  pool: "" | "nick" | "clan";
}
type Say = (s: string) => string;
const EN_T: Say = makeT(EN, "en").t;
export interface CommandListItem {
  name: string;
  args: string;
  ru: string;
  en: string;
  words: string[];
  pool: string;
}

export function commandSpecs(t: Say, race = false, gores = false, ddrace = false, solo = false): CommandSpec[] {
  const c = (name: string, args: string, desc: string, words: string[] = [], pool: CommandSpec["pool"] = ""): CommandSpec => ({ name, args, desc, words, pool });
  const onOff = ["on", "off"];

  const ddWhy = ddrace && solo ? t("ddrace: рейс-карта DDRace, один бот или со вторым ботом; вдвоём это бета") : solo ? t("ddrace: рейс-карта, бот проходит её один") : t("ddrace: рейс-карта DDRace со вторым ботом, бета");
  const dd = (spec: CommandSpec): CommandSpec => (ddrace || solo ? { ...spec, args: `${spec.args}|ddrace`, desc: `${spec.desc} (${ddWhy})`, words: [...spec.words, "ddrace"] } : spec);
  return [
    c("stop", "", t("остановиться и стоять на месте")),
    c("go", "", t("снова играть")),
    c("war", "[name|off]", t("драться с ним при встрече"), ["off"], "nick"),
    c("friend", "[name|off]", t("не трогать, защищать, выбивать молотом из фриза"), ["off"], "nick"),
    c("ignore", "[name|off]", t("не трогать и не отвечать"), ["off"], "nick"),
    c("clanwar", "[clan|off]", t("то же по тегу клана"), ["off"], "clan"),
    c("clanfriend", "[clan|off]", t("то же по тегу клана: друзья"), ["off"], "clan"),
    c("home", "[x y|off]", t("отметить место, куда вернуться, когда не с кем драться"), ["off"]),
    c("wb", "[off|left|right|auto]", t("держать ВБ (Copy Love Box): auto берёт более пустую сторону и держит её"), ["off", "left", "right", "auto"]),
    c("duel", "[on|off|auto]", t("1 на 1: без ВБ и прогулок; auto включает, когда принятая дуэль началась"), ["on", "off", "auto"]),
    dd(
      gores
        ? c(
            "style",
            race ? "default|wb|duel|race|gores" : "default|wb|duel|gores",
            race ? t("способы играть, как в окне (race: гонка от старта до финиша, тестовая; gores: проход gores-карты по готовому маршруту)") : t("способы играть, как в окне (gores: проход gores-карты по готовому маршруту)"),
            race ? ["default", "wb", "duel", "race", "gores"] : ["default", "wb", "duel", "gores"],
          )
        : race
        ? c("style", "default|wb|duel|race", t("способы играть, как в окне (race: гонка от старта до финиша, тестовая)"), ["default", "wb", "duel", "race"])
        : c("style", "default|wb|duel", ddrace ? t("способы играть, как в окне") : t("три способа играть, как в окне"), ["default", "wb", "duel"]),
    ),
    c("clip", "[note]", t("сохранить последние 30 с в файл для разбора")),
    c("log", "on|off", t("показывать все отладочные строки или только строку состояния"), onOff),
    dd(
      gores
        ? c(
            "mode",
            race ? "fight|passive|hold|race|gores" : "fight|passive|hold|gores",
            race ? t("fight (по умолчанию), passive (не вступать в бой), hold (стоять), race (гонка, тестовая) или gores (gores-карта)") : t("fight (по умолчанию), passive (не вступать в бой), hold (стоять) или gores (gores-карта)"),
            race ? ["fight", "passive", "hold", "race", "gores"] : ["fight", "passive", "hold", "gores"],
          )
        : race
        ? c("mode", "fight|passive|hold|race", t("fight (по умолчанию), passive (не вступать в бой), hold (стоять) или race (гонка, тестовая)"), ["fight", "passive", "hold", "race"])
        : c("mode", "fight|passive|hold", t("fight (по умолчанию), passive (не вступать в бой) или hold (стоять)"), ["fight", "passive", "hold"]),
    ),
    c("try", "<name>|off|auto", t("включить кандидата настройки планировщика на ходу"), [...Object.keys(TRY_SETTINGS), "off", "auto"]),
    c("target", "<nick>", t("драться только с этим игроком, '!target -' снимает (со вторым ботом: с обоими; !d target <nick> только со вторым)"), ["-"], "nick"),
    c("target1", "<nick>", t("то же, но только для первого бота"), ["-"], "nick"),
    c("brain", "<name>", t("planner | net | scripted, меняется на ходу"), ["planner", "net", "scripted"]),
    c("goto", "tele | <x> <y> | <nick>", t("идти к ближайшему телепорту, на тайл или к игроку; '!goto' без аргументов покажет ход ('!goto @nick', если ник похож на команду)"), ["tele", "stop"], "nick"),
    c("stats", "", t("счётчики")),
    c("where", "", t("позиция, цель и состояние заморозки")),
    c("emote", "<name>", Object.keys(EMOTICON_BY_NAME).join(", "), Object.keys(EMOTICON_BY_NAME)),
    c("reset", "", t("убить и возродить")),
    c("kill", "", t("то же, что !reset")),
    c("yes", "", t("голос за в идущем голосовании, как F3")),
    c("no", "", t("голос против, как F4")),
    c("votes", "", t("список голосований сервера")),
    c("vote", "<text>", t("вызвать голосование, имя которого подходит")),
    c("spec", "", t("уйти в наблюдатели")),
    c("join", "", t("вернуться в игру")),
    c("lang", "ru|en", t("язык консоли и окна бота"), ["ru", "en"]),
    c("low", "on|off", t("режим для слабого ПК: короче поиск, новый план раз в 2 снимка"), onOff),
    c("strong", "on|off", t("сильный режим: на ВБ поиск втрое больше (больше процессора)"), onOff),
    c("humanlike", "on|off", t("курсор между ключевыми моментами, руки, эмоции и, вне дуэли, прицел планировщика между бросками ведут себя как у человека (по умолчанию включено)"), onOff),
    c("timing", "on|off", t("каждый ввод называет тик сервера, для которого он, и ни один не теряется в копиях таймера библиотеки (по умолчанию выключено)"), onOff),
    c("preinput", "on|off", t("план играет клавиши других игроков, которые сервер присылает до их тика, их настоящие клавиши вместо «держит то, что держит» (по умолчанию включено)"), onOff),
    c("pathfind", "on|table|all|off", t("путь к ВБ через трубы фриза: on свой поиск пути проходит его (по умолчанию), table только где измерено быстрее, off только фиксированные взмахи, all (тест) поиск пути на каждом переходе, медленнее там, где нет библиотеки"), ["on", "table", "all", "off"]),
    c("edgeskip", "on|off", t("тест (по умолчанию выключено): на ВБ пропускать недоступных игроков"), onOff),
    c("keepside", "on|off", t("тест (по умолчанию выключено): держать заданную сторону ВБ"), onOff),
    c("hallgate", "on|off", t("тест (по умолчанию выключено): отвечать на крюк в зале ВБ"), onOff),
    c("wbretry", "on|off", t("тест (по умолчанию выключено): пробовать другую сторону ВБ, прежде чем ставить ВБ на паузу"), onOff),
    c("weakwarm", "on|off", t("тест для слабого ПК (по умолчанию выключено): тёплый старт на тики, прошедшие в слабом режиме"), onOff),
    c("adaptive", "on|off", t("тест для слабого ПК (по умолчанию выключено): размер популяции поиска следует за измеренным временем поиска"), onOff),
    c("lagparity", "on|off", t("тест (по умолчанию выключено): пинг по своему хуку — запуск верёвки датируется по её полёту, точная задержка без ударов молотом"), onOff),
    c("inputclock", "on|off", t("тест (по умолчанию выключено): пинг по ответам сервера — тик, на который сервер взял каждый ввод, точная задержка каждого решения без нажатий"), onOff),
    c("mapbest", "on|off", t("тест (по умолчанию выключено): начинать карту с пробной настройки (!try), которая на этой карте явно лучше настроек по умолчанию"), onOff),
    c("duocoop", "on|off", t("тест (по умолчанию выключено): два бота держат разные стороны ВБ"), onOff),
    c("gores", "on|off", t("режим gores (по умолчанию включён): решать маршрут gores-карты заранее в фоне и проходить её от старта до финиша; !style gores выбирает его"), onOff),

    ...(ddrace ? [c("ddrace", "on|off", t("бета (по умолчанию включено): рейс с дамми, бот и второй бот проходят командную карту вдвоём; !style ddrace выбирает его"), onOff)] : []),

    c("solorace", "on|off", t("соло-рейс (по умолчанию включён): один бот проходит рейс-карту от старта до финиша, второй бот не нужен; включённый, его выбирает кнопка «Рейс» на странице"), onOff),

    c("searchlimit", "<min>|off|more", t("соло-рейс: сколько минут искать маршрут карты за один заход на неё (0: не искать, только готовые маршруты; off: без лимита, так по умолчанию на ПК; на телефоне по умолчанию 10; more: искать ещё на этой карте, когда поиск остановлен)"), ["off", "0", "5", "10", "30", "more"]),
    c("announce", "on|off", t("по умолчанию включено: раз в минуту писать одному игроку в личку, что это бот и где его скачать (каждому один раз)"), onOff),
    c("solvechat", "on|off", t("по умолчанию выключено: пока бот ищет маршрут карты, коротко писать об этом в игровой чат (в начале, на 25/50/75% и когда маршрут найден, не чаще раза в минуту)"), onOff),
    c("nick", "<name>", t("сменить ник на ходу (сервер принимает смену раз в 5 с)")),
    c("clan", "<tag|->", t("сменить клан на ходу")),
    c("skin", "<name>", t("сменить скин на ходу")),
    c("owner", "<nick>|off", t("принимать приказы этого игрока в чате: «бот, иди сюда», «бот, стой», «бот, вб лево»"), ["off"], "nick"),
    c("llm", "on|off", t("языковая модель читает приказы, которые бот не понял сам (бесплатный LLM7, если settings.json не называет другую)"), onOff),
    c("say", "<text>", t("сказать это в игровой чат")),
    c("quit", "", t("отключиться и выйти")),
    c("telemetry", "on|off|newid", t("анонимная статистика для автора (по умолчанию включена): off выключает, newid даёт новый случайный id"), ["on", "off", "newid"]),
    c("restart", "", t("перезапустить бота с настройками из settings.json (сервер, второй бот и всё, что читается при запуске)")),
    c("help", "", t("этот список")),
  ];
}

function helpText(t: Say, race = false, gores = false, ddrace = false, solo = false): string {
  const lines = [
    ORIGIN_HELP_LINE,
    "",
    `  ${t("писать что угодно")}`.padEnd(26) + ` ${t("уйдёт в игровой чат от имени бота")}`,
    "",
  ];
  for (const s of commandSpecs(t, race, gores, ddrace, solo)) {
    const usage = `!${s.name}${s.args === "" ? "" : ` ${s.args}`}`;
    lines.push(`  ${usage.length >= 24 ? `${usage}  ` : usage.padEnd(24)} ${s.desc}`);
  }
  lines.push("", `  ${t("Работает и '?'. Ни один префикс не уходит на сервер.")}`);
  return lines.join("\n");
}

const ORDER_IDENTITY = /^\s*[!?](?:d\s+[!?]?)?(?:nick|clan|skin)\b/i;

const ORDER_CLIP_MS = 60_000;

export const ORDER_CLIP_KEEP = 20;

const PLAIN_RESET = /^[!/]?(?:reset|respawn|ресет|респавн)[!.]*$/iu;

const CROSS_CLIP_COOLDOWN_TICKS = 60 * 50;

const CLIP_KEEP = 24;
const CLIP_KEEP_PER_KIND = 16;

export const CLIP_TOTAL_MAX_BYTES = 200 * 1024 * 1024;

export const LIVE_PLANNER_CFG: Record<string, unknown> = { thirdTeeExposure: 0, partnerFreezeCost: 1.5, memoryTrust: 0.9, frozenThrow: 3, launchExposure: 1.5, jumplessHazardCost: 0.4, frozenCarry: true, sealedHandsOff: 0.5, aimTidy: 6, aimKeep: 0.6, hammerBack: 0.5, hammerBackRopeReply: true, hammerBackJumpsAny: true, lateGuard: 1 };

export type DuelRow = { at: string; seconds: number; opponent: string; ours: number; theirs: number; rounds?: boolean; left?: boolean; froze?: number; frozen?: number; by?: string };

export function readDuelFile(file: string): DuelRow[] {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((d): d is DuelRow => d !== null && typeof d === "object" && typeof (d as { opponent?: unknown }).opponent === "string" && typeof (d as { at?: unknown }).at === "string")
      .reverse();
  } catch {
    return [];
  }
}

export function bothBotsDuels(first: DuelRow[], firstName: string, second: DuelRow[], secondName: string): DuelRow[] {
  return [...first.map((d) => ({ ...d, by: firstName })), ...second.map((d) => ({ ...d, by: secondName }))].sort((a, b) => (b.at < a.at ? -1 : b.at > a.at ? 1 : 0));
}

export const IDENTITY_NAME_BYTES = 15;
export const IDENTITY_CLAN_BYTES = 11;

export const INFO_CHANGE_DELAY_MS = 5000;

export const NICK_BACK_MS = 10_000;
export const NICK_BACK_AFTER_FINISH_MS = 3000;

export const NICK_GHOST_MS = 150_000;

export type BotConfig = {
  host: string;
  port: number;
  name: string;
  clan?: string;

  second?: boolean;

  warnPc?: boolean;

  clipDir?: string;

  acceptDuels?: boolean;

  relationsFile?: string;

  settingsFile?: string;

  lowCpu?: boolean;

  strong?: boolean;

  inputTiming?: boolean;

  edgeSkip?: boolean;
  keepSide?: boolean;
  hallRopeGate?: boolean;

  race?: boolean;

  gores?: boolean;

  ddrace?: boolean;

  soloRace?: boolean;

  liveClock?: boolean;

  liveClockBases?: number[];

  clockEvery?: boolean;

  soloTour?: boolean;

  soloStart?: boolean;

  announce?: boolean;

  announceSeen?: boolean;

  solveChat?: boolean;

  wbSideRetry?: boolean;

  weakWarmShift?: boolean;
  adaptiveSearch?: boolean;

  lagParity?: boolean;

  inputClock?: boolean;

  mapBest?: boolean;

  duoCoop?: boolean;

  ddraceTeamLock?: boolean;

  duoLead?: number | string;

  duoMainRole?: string;

  preInput?: boolean;

  pathfind?: PathfindMode;

  autoServer?: boolean;

  autoAvoidFile?: string;

  lagCompensation?: boolean;

  password?: string;

  proxy?: string;
  skin?: string;
  country?: number;
  colorBody?: number;
  colorFeet?: number;
  policy?: RecurrentPolicy;

  planner?: boolean;

  plannerCfg?: ConstructorParameters<typeof Planner>[0];

  routesDir?: string;

  goresDir?: string;

  goresPolish?: boolean;

  goresFaster?: boolean;

  raceHintAsk?: boolean;

  soloSearchBudgetMs?: number;

  netWatch?: boolean;

  goresPack?: boolean;

  goresPackFetchFn?: PackFetchFn;

  autoLibrary?: boolean;

  memoryDir?: string;

  opponentDirNet?: Mlp | null;
  scripted?: boolean;
  mapDir: string;
  chat?: boolean;

  emotes?: boolean;

  humanlike?: boolean;

  humanlikeSeed?: number;
  targetName?: string;

  brushOff?: boolean;

  protocolVersion?: number;

  goto?: string;
  reconnect?: boolean;
  verbose?: boolean;

  resolveHost?: (host: string) => Promise<string>;

  reachV6?: (address: string, port: number) => Promise<string | null>;

  random?: () => number;
};

export type BotStats = {
  ticks: number;
  kills: number;
  deaths: number;
  selfKills: number;
  clips: number;
  hammerFires: number;
  hooksFired: number;
  disconnects: number;
  errors: number;

  blocks: number;
  blockedBy: number;
};

export type Travel = { start: Vec2 | null; end: Vec2 | null; distance: number };

export function wanderHazardBelow(col: { isSolid(x: number, y: number): boolean; isAnyFreeze(x: number, y: number): boolean; isDeath(x: number, y: number): boolean }, x: number, y: number, tiles = 6): boolean {
  for (let k = 1; k <= tiles; k++) {
    const yy = y + k * 32;
    if (col.isSolid(x, yy)) return false;
    if (col.isAnyFreeze(x, yy) || col.isDeath(x, yy)) return true;
  }
  return false;
}

const WANDER_TELE_FALL_TILES = 32;

function tileIndexAt(col: Collision, x: number, y: number): number {
  const tx = Math.floor(x / 32);
  const ty = Math.floor(y / 32);
  return tx < 0 || ty < 0 || tx >= col.width || ty >= col.height ? -1 : ty * col.width + tx;
}

export function wanderTeleAhead(col: Collision, teleTiles: ReadonlySet<number>, x0: number, y0: number, dir: number, px: number): boolean {
  if (teleTiles.size === 0 || dir === 0) return false;
  const offsets: number[] = [];
  for (let a = Math.min(24, px); a < px; a += 32) offsets.push(a);
  offsets.push(px);
  for (const ahead of offsets) {
    const x = x0 + dir * ahead;
    if (col.isSolid(x, y0)) return false;
    for (let k = 0; k <= WANDER_TELE_FALL_TILES; k++) {
      const y = y0 + k * 32;
      if (col.isSolid(x, y)) break;
      if (teleTiles.has(tileIndexAt(col, x, y))) return true;
    }
  }
  return false;
}

const WANDER_TELE_REACH_PX = TUNING.hookLength + 32;
const WANDER_TELE_BELOW_PX = 64;
export function teleWithin(points: readonly { x: number; y: number }[], x: number, y: number, r: number, belowPx = Infinity): boolean {
  const r2 = r * r;
  for (const p of points) {
    if (p.y > y + belowPx) continue;
    const dx = p.x - x;
    const dy = p.y - y;
    if (dx * dx + dy * dy <= r2) return true;
  }
  return false;
}

function groundStep(s: { x: number; v: number }, dir: number): void {
  const max = TUNING.groundControlSpeed;
  const acc = TUNING.groundControlAccel;
  if (dir < 0) s.v = s.v < -max ? s.v : Math.max(-max, s.v - acc);
  else if (dir > 0) s.v = s.v > max ? s.v : Math.min(max, s.v + acc);
  else s.v *= TUNING.groundFriction;
  s.x += s.v;
}

export function settleDir(x: number, vx: number, inFlight: readonly number[], anchorX: number, holdTicks = STILL_DECISION_TICKS, deadPx = STILL_DEAD_PX): number {
  const restAt = (d: number): number => {
    const s = { x, v: vx };
    for (const k of inFlight) groundStep(s, k);
    for (let t = 0; t < holdTicks; t++) groundStep(s, d);
    for (let t = 0; t < 16 && Math.abs(s.v) > 0.05; t++) groundStep(s, 0);
    return s.x - anchorX;
  };
  const stay = restAt(0);
  if (Math.abs(stay) <= deadPx) return 0;
  const d = stay > 0 ? -1 : 1;
  const go = restAt(d);
  return Math.abs(go) < Math.abs(stay) && (Math.sign(go) === Math.sign(stay) || Math.abs(go) <= deadPx) ? d : 0;
}

export function hookSnapOf(t: TeeState, tick: number): HookSnap | null {
  if (t.pos === undefined || t.hookPos === undefined || t.hookDir === undefined) return null;
  return {
    tick,
    alive: t.alive,
    x: t.pos.x,
    y: t.pos.y,
    hookState: t.hookState,
    hookX: t.hookPos.x,
    hookY: t.hookPos.y,
    hookDx: t.hookDir.x,
    hookDy: t.hookDir.y,
    hookedPlayer: t.hookedPlayer,
    hookTick: t.hookTick,
    endless: ((t.ddnetFlags ?? 0) & CHARACTERFLAG_ENDLESS_HOOK) !== 0,
  };
}

export function firePressed(prev: PlayerInput, cur: PlayerInput): boolean {
  return cur.fire !== prev.fire && (cur.fire & 1) !== 0;
}

let goresFloatBots = 0;

function raceHintOf(m: unknown): RaceHint {
  if (typeof m !== "object" || m === null) return { has: false, why: "no answer" };
  const o = m as { has?: unknown; why?: unknown; course?: { course?: { path?: unknown; width?: unknown }; kinds?: unknown } };
  if (o.has === true && Array.isArray(o.course?.course?.path) && typeof o.course?.course?.width === "number" && o.course?.kinds instanceof Uint8Array) return o as RaceHint;
  return { has: false, why: typeof o.why === "string" ? o.why : "no answer" };
}

type DdracePanel = { ddraceMap: boolean; ddraceBuilding: boolean; ddraceMate: boolean; ddraceAsk: boolean; ddraceSecond: boolean; ddraceRisky: boolean };

export class DdnetBot {
  readonly stats: BotStats = { ticks: 0, kills: 0, deaths: 0, selfKills: 0, clips: 0, hammerFires: 0, hooksFired: 0, disconnects: 0, errors: 0, blocks: 0, blockedBy: 0 };

  private readonly lastTouch = new Map<number, { by: number; tick: number }>();
  private readonly lastPosById = new Map<number, { x: number; y: number; tick: number }>();
  private readonly thawTickById = new Map<number, number>();
  readonly travel: Travel = { start: null, end: null, distance: 0 };

  private readonly cfg: BotConfig;
  private client: TwClient | undefined;
  private readonly world: LiveWorld;
  private collisionReady = false;
  private lastCollisionTryMs = 0;
  private phase: "offline" | "connecting" | "online" = "offline";
  private stopping = false;
  private acting = true;

  private mode: "fight" | "passive" | "hold" | "goto" = "fight";
  private nav: Navigator | null = null;

  private pendingGoto: string | null = null;

  private navReturnMode: "fight" | "passive" | "hold" = "fight";

  private navPending = false;
  private ownId = -1;
  private targetId = -1;
  private prevInput: PlayerInput = emptyInput();

  private cursor: HumanCursor | null = null;
  private cursorHint: CursorHint | null = null;
  private aimProof: { tick: number; input: PlayerInput; free: (x: number, y: number) => boolean } | null = null;
  private cursorReplaced = false;

  private hands: HumanHands | null = null;

  private handsWished = false;

  private handsSpotsOf: { collision: Collision; spots: readonly HandsOther[]; teleIns: readonly HandsPoint[]; teleTiles: ReadonlySet<number> } | null = null;
  private emoter: HumanEmoter | null = null;
  private lastWire: { x: number; y: number; planned: { targetX: number; targetY: number }; shape: CursorShape } | null = null;

  private sent: { tick: number; input: PlayerInput }[] = [];
  private readonly obs = new Float64Array(OBS_SIZE);
  private readonly raw = new Float64Array(ACTION_SIZE);
  private readonly rng = new Rng((Date.now() ^ process.pid) >>> 0);
  private reconnectDelayMs = RECONNECT_MIN_MS;

  private lastNetReportMs = 0;
  private lastNetResetMs = 0;

  private proxyRemoteDns = false;
  private remoteName: string | null = null;

  private ipv6Ready: boolean | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  private netWatch: NetWatch | null = null;
  private netWatchTimer: ReturnType<typeof setInterval> | undefined;
  private netChanging = false;

  private phoneInfo: { battery: number | null; charging: boolean; unrestricted: boolean | null; at: number } | null = null;
  private lastChatMs = 0;

  private readonly chatBudget = new ChatBudget();
  private lastJoinMs = 0;

  private wantSpectate = false;
  private lastStatusMs = 0;
  private lastPos: Vec2 | null = null;

  private stuckAnchor: Vec2 | null = null;
  private stuckAnchorTick = 0;
  private stuckAnchorMs = 0;
  private stuckAnchorFrozen = false;

  private frozenSince = -1;

  private lastDisconnect = "";

  private noReconnect = false;

  private readonly newerClientFor = new Set<string>();
  private builtVersion: TwOptions["ddnet_version"] | null = null;
  private announced = 0;

  private readonly frozenSinceById = new Map<number, number>();

  private readonly atUsById = new Map<number, number>();

  private readonly atFriendById = new Map<number, number>();
  private rescueWalkTick = -Infinity;
  private rescueSaidTick = -Infinity;

  private rescueId = -1;
  private rescueHammerSince = -1;
  private rescueHammerId = -1;
  private readonly rescuePausedUntil = new Map<number, number>();

  private pullSim: SimWorld | null = null;
  private rescuePullId = -1;
  private rescuePullSince = -1;
  private rescuePullAt = -Infinity;
  private readonly pullNone = new Map<number, { key: string; tick: number }>();

  private readonly lastInputById = new Map<
    number,
    { name: string; angle: number; attack: number; keys: number; x: number; y: number; at: number; firstSeen: number; changed: number; settleUntil: number }
  >();

  private readonly notPlayingIds = new Set<number>();

  private follow: {
    id: number;
    name: string;
    tx: number;
    ty: number;
    routedTick: number;
    seenTick: number;
    startTick: number;
    best: number;
    bestTick: number;
    fails: number;
    blockedAt: number;
    deaths: number;
    selfDeaths: number;
    last: Vec2 | null;
    waiting: boolean;
    navOpts: { throughFreeze?: boolean; crossings?: readonly Crossing[] };
  } | null = null;

  private readonly relations = {
    war: new Map<string, string>(),
    friend: new Map<string, string>(),
    clanWar: new Map<string, string>(),
    clanFriend: new Map<string, string>(),

    ignore: new Map<string, string>(),
  };

  private home: { tx: number; ty: number } | null = null;

  private homeMap = "?";

  private wbDef: WbDef | null = null;
  private wbMode: "auto" | "left" | "right" | "off" = "auto";
  private readonly wbChooser = new WbSideChooser();
  private wbCounts = { left: 0, right: 0 };
  private wbWalk = false;

  private wbWalkFails = 0;
  private wbPauses = 0;
  private wbPausedUntilMs = 0;
  private wbPauseKey = "";

  private wbSideRetried = false;

  private wbWhyKey = "";

  private routeKillTick = -1_000_000;

  private lastOwnerKillTick = -1_000_000;

  private wbCrowdSaid = false;

  private wbRoute2Crowd = false;
  private wbRoute2Said = false;

  private wbRoute2On = WB_ROUTE2;
  private wbRoute2CrowdOn = WB_ROUTE2_CROWD;

  private finishTargetOn = FINISH_TARGET;

  private wbDoomOn = WB_DOOM;

  private wbStillSettleOn = WB_STILL_SETTLE;

  private wanderDeepDropOn = WANDER_DEEP_DROP;
  private wanderAirBrake = 0;
  private wanderAirBrakeTick = -Infinity;

  private wbTurnHoldOn = WB_TURN_HOLD;

  private wbFoe: { id: number; name: string; grudge: boolean; acted: string | null; sinceTick: number; lostSinceTick: number; crossing: Crossing | null; walk: WalkBack } | null = null;

  private readonly wbHits = new Map<number, { name: string; ticks: number[] }>();
  private readonly wbFoeSpared = new Map<number, number>();

  private readonly walkActs = new Map<number, { name: string; tick: number; why: string }>();

  private navArgs: { goals: readonly NavGoal[]; navOpts: NavOpts } | null = null;

  private walkUnfreeTick = -1;

  private readonly helpers = new Map<number, { name: string; until: number }>();
  private stuck: { since: number; hostile: Set<number>; rope: Map<number, number>; hammer: Map<number, number>; tilesSince: number; rested: boolean; inTiles: boolean; frozen: boolean; left: number; pos: Vec2 } | null = null;
  private helpSeen: { ids: number[]; tick: number; thawed: boolean } | null = null;
  private readonly hitUsById = new Map<number, number>();

  private duelMode: "auto" | "on" | "off" = "auto";

  private raceOn = false;
  private raceGaveUpSaid = false;
  private race: RaceDriver | null = null;
  private raceNoMapSaid = false;

  private goresOn = false;
  private goresGaveUpSaid = false;

  private goresCutSaid = -1;
  private goresNoMapSaid = false;

  private liveClock: LiveClock | null = null;
  private liveClockSaid: string | null = null;
  private liveClockLogAt = -1;
  private liveClockBasesSaid = false;

  private readonly liveSkipSaid = new Set<string>();

  private clockTeamSaid: string | null = null;
  private clockTeamHeldAt = -1;

  private clockHold: { text: string; tick: number } | null = null;

  private soloLoopsCol: Collision | null = null;
  private loopSlice = { steps: WARM_STEPS, ms: WARM_MS };

  private goresClockHeld = false;

  private clockTeam: DdraceTeam | null = null;
  private clockTeamMap = "";
  private pairPickSaid: string | null = null;

  private clockStuckSaid: string | null = null;
  private clockNoTimingSaid = false;
  private gores: GoresDriver | null = null;
  private goresHost: GoresSolveHost | null = null;

  private goresSrc: { col: Collision; source: CourseSource | null; float: boolean } | null = null;

  private goresHint: { col: Collision; has: boolean | null; worker: Worker | null } | null = null;

  private goresHintKnown: { key: string; has: boolean } | null = null;

  private ddraceOn = false;

  private ddraceHint: { col: Collision; key: string; solo?: true; map: string; started: number; maxMs: number; answer: RaceHint | null; worker: Worker | null } | null = null;
  private ddraceHintKnown: { key: string; answer: RaceHint } | null = null;

  private ddraceHintKnownSolo: { key: string; answer: RaceHint } | null = null;
  private ddraceSrc: { col: Collision; source: CourseSource; float: boolean; solo: boolean } | null = null;

  private ddraceBuildSaid = false;

  private ddraceStuckSaid = false;

  private ddraceRiskSaid = false;
  private ddraceNoMapSaid = false;
  private ddracePartnerGone = false;

  private soloMateSaid = false;

  private soloTeamSaid = false;

  private goresFinish: { at: number; bot: number } | null = null;
  private goresServerFinish: { at: number; ticks: number } | null = null;

  private ddracePartnerGoneTick = 0;

  private ddraceHold: { why: "build" | "mate"; tick: number } | null = null;

  private ddraceRelayed = false;

  private showOthers: { at: number; tries: number; refused: boolean } | null = null;

  private showAll: "wait" | "due" | "sent" = "wait";

  private duo: DuoDriver | null = null;
  private duoLiteral = false;

  private firesTape = false;
  private duoNoTimingSaid = false;

  private duoGaveUpSaid = false;

  private team: DdraceTeam | null = null;

  private teamLeave: DdraceTeam | null = null;
  private teamsState: number[] | null = null;

  onDuo: ((m: DuoMsg) => void) | null = null;

  onDdrace: ((on: boolean) => void) | null = null;

  private goresKey = "";
  private goresGiven = false;
  private goresSavedMs = 0;
  private goresDirty = false;

  private goresMapName = "";
  private goresPackFlight: GoresDriver | null = null;

  private goresRestartAt = -1;
  private goresRestartWait = GORES_RESTART_MS;

  private goresFileSeenMs = 0;

  private goresMismatchSaid = "";
  private goresOwnSolve = false;

  private goresWrote: { at: number; size: number; complete: boolean; bestTicks: number; sections: number } | null = null;

  private goresDiskVerdict: { at: number; size: number; plays: boolean } | null = null;

  private goresLiveKey = "";
  private goresLiveMs = 0;

  private goresPolishDisk: { pass: number; count: number; last: SolvedSection | null } | null = null;
  private goresPolishMs = 0;
  private goresDoneSeen = false;
  private goresFailSaid = false;

  private goresRungSaid = "";

  private soloSearchBaseMs = 0;
  private soloSearchLastMs = 0;
  private soloSearchSpent = false;

  private soloSearchKey = "";

  private readonly solveLog = new SolveNewsTimer(LOG_NEWS);
  private readonly solveChat = new SolveNewsTimer(CHAT_NEWS);
  private solveNewsAt = 0;

  private goresTicks = 0;
  private goresBetter: MapSolution | null = null;

  private serverTuning: Record<string, number> | null = null;

  private serverTuneZone = 0;
  private goresTuneSaid = false;
  private goresWaitSince = -1;
  private goresWaitLast = -1;

  private goresWaitNow = false;
  private duelSeen = false;
  private duelForSince = -1;
  private duelAgainstSince = -1;
  private idleSinceTick = -1;

  private travelSinceTick = -1000;
  private dullSinceTick = -1;
  private seekingGame = false;

  private trek: { steps: RouteStep[]; at: number; since: number; best: number; bestTick: number } | null = null;

  private trekAvoid = new Set<number>();
  private trekAvoidMap: unknown = null;

  private deadCells: { width: number; cells: Uint8Array } | null = null;

  private memory: FreezeMemory | null = null;

  private memoryPath: string | null = null;
  private memoryDirty = false;
  private lastTileIndex = -1;

  private memoryVelX = 0;
  private memoryVelY = 0;
  private memoryVelTick = -1;

  private targetPath = new TargetPath();

  private readonly lanesRng = new Rng(0x1a9e5 ^ Date.now());
  private readonly approachLanes = new ApproachLanes(this.lanesRng);

  private readonly clipRing = new RingRecorder(CLIP_SECONDS * SNAPSHOTS_PER_SECOND);
  private clipMapSet = false;
  private lastClipTick = -Infinity;

  private heldClipTick = -Infinity;

  private lastCrossClipTick = -Infinity;

  private owner = "";
  private llm: LlmConfig | null = llmFrom(undefined);
  private lastOrderMs = 0;

  private orderSeq = 0;
  private lastOrderClipMs = -Infinity;
  private framesSinceScan = 0;
  private lastKillTick = -Infinity;

  private readonly killFb = new KillFallback();

  private fbAlive = false;

  private duelKillNoted = false;

  private lastKillCommandTick = -Infinity;

  private lastKillCommandForRoute = false;

  private serverPaused = false;
  private pausedAtTick = 0;
  private lastEmoteMs = 0;

  private answerEmote: { emoticon: number; atMs: number } | null = null;
  private lastAcceptMs = 0;

  private duelAnsweredMs = 0;

  private armAcceptLine = "";
  private armAcceptUntil = 0;

  private duelChallenger = "";
  private readonly lastSeenDist = new Map<number, number>();
  private readonly lastReplyMs = new Map<number, number>();
  private readonly replyTimers = new Set<NodeJS.Timeout>();
  private wanderDir = 0;
  private wanderUntilTick = 0;
  private wanderAim = 0;

  private wanderLook = 0;
  private wanderJumpUntilTick = 0;
  private wanderHookUntilTick = 0;

  private wanderHookByGuard = false;
  private readonly wanderRng = new Rng(0x5eed ^ Date.now());
  private planner: Planner | null = null;

  private lowCpu = false;

  private strong = false;

  private readonly lag = new LagWatch();

  private snapQueued = false;
  private snapArrived = 0;
  private snapTick: number | undefined = undefined;
  private snapFirstRead = 0;

  private reachLeft = -1;
  private planSim: SimWorld | null = null;

  private sealSim: SimWorld | null = null;

  private shieldSim: SimWorld | null = null;
  private sealAnswers = new Map<number, SealSeen & { sealed: boolean }>();
  private sealPassiveAnswers = new Map<number, SealSeen & { sealed: boolean }>();

  private sealHeldAnswers = new Map<number, SealSeen & { held: boolean }>();

  private reachAnswers = new Map<number, { tick: number; from: number; to: number; ok: boolean }>();

  private readonly reachWanted = new Set<number>();
  private reachWantTick = -1;

  private readonly planOthersIn = new Set<number>();

  private readonly planLasers = new LaserTracker();
  private planWeaponsOn = false;
  private planTargetId = -1;
  private planSelfId = -1;
  private planCollision: Collision | null = null;
  private wasFrozen = false;
  private wasAlive = false;
  private startWaiter: { resolve: () => void; reject: (err: Error) => void } | undefined;

  private readonly pcCheck: PcCheck = findStealerTraces({
    platform: process.platform,
    localAppData: process.env.LOCALAPPDATA,
    root: fileURLToPath(new URL("../..", import.meta.url)),
  });

  constructor(cfg: BotConfig) {
    if (!cfg.scripted && !cfg.policy && !cfg.planner) {
      throw new Error("DdnetBot: one of policy, scripted or planner is required");
    }

    Object.assign(this.baseCfg, LIVE_PLANNER_CFG, cfg.plannerCfg ?? {});
    Object.assign(this.startCfg, this.baseCfg);
    if (cfg.policy) {
      const { inputs, outputs } = cfg.policy.shape;
      if (inputs !== OBS_SIZE || outputs !== ACTION_SIZE) {
        throw new Error(`DdnetBot: policy shape ${inputs}->${outputs} does not match OBS_SIZE=${OBS_SIZE}/ACTION_SIZE=${ACTION_SIZE}`);
      }
    }
    this.cfg = { ...cfg, plannerCfg: { ...this.baseCfg } };
    this.lowCpu = cfg.lowCpu === true;
    this.strong = cfg.strong === true && !this.lowCpu;

    this.world = new LiveWorld(new Collision(1, 1, new Uint8Array(1)));
    this.loadRelations();
    this.loadOwner();

    this.autoChat = new AutoChat(join(dirname(this.cfg.relationsFile ?? RELATIONS_FILE), "autochat.json"));
  }

  private readonly autoChat: AutoChat;

  autoChatInfo(): AutoChatConfig & { cooldowns: ReturnType<AutoChat["cooldowns"]> } {
    return { ...this.autoChat.config(), cooldowns: this.autoChat.cooldowns() };
  }
  setAutoChat(raw: unknown): AutoChatConfig {
    const cfg = this.autoChat.set(raw);
    this.log(`auto chat: every ${cfg.periodic.on ? `${cfg.periodic.everySec}s` : "off"}, name ${cfg.mention.on ? "on" : "off"}, ${cfg.keywords.filter((k) => k.on).length} keyword rule(s)`);
    return cfg;
  }

  private autoSay(text: string, line: string | null = null): void {

    if (killsSelf(text) && this.duelHoldsKill()) {
      this.autoChat.sent(text, true);
      this.log(`auto chat: ${text} not sent, a duel is on`);
      return;
    }
    const ok = this.say(text, true);
    this.autoChat.sent(text, ok);
    if (ok) this.emit("event", t("автоответ в чат: {text}", { text }));
    if (line === null || !/^\/(?:accept|duel)\b/.test(text.trim().toLowerCase())) return;
    if (ok) {
      this.answeredInvitation(line);
      this.armAcceptUntil = 0;
    } else {
      this.armAcceptLine = line;
      this.armAcceptUntil = Date.now() + AUTO_ACCEPT_HOLD_MS;
    }
  }

  private answeredInvitation(line: string): void {
    if (!/\/(?:accept|duel)\b/i.test(line)) return;
    this.duelAnsweredMs = Date.now();

    const m = /^\s*'(.{1,40}?)'(?=\s)/u.exec(line) ?? /^\s*(.+?)\s+(?:challenged|invited|invites|challenges|вызвал|вызывает|пригласил|приглашает)(?![\p{L}])/iu.exec(line) ?? /(?<![\p{L}\p{N}_])(?:from|от)\s+(\S+)/iu.exec(line);
    this.duelChallenger = m === null ? "" : m[1].trim().toLowerCase().replace(/[\s,.!:;]+$/u, "");
  }

  start(): Promise<void> {
    if (WB_GUARD) this.log("WB guard on");
    this.announceNotice();
    if (this.cfg.warnPc !== false && this.pcCheck.ranHere) this.emit("event", t("ВНИМАНИЕ: на этом ПК запускался стилер из поддельной копии бота (%LOCALAPPDATA%\\DDNetServices). Отключи интернет и смени пароли с другого устройства."));
    if (this.cfg.warnPc !== false) for (const f of this.pcCheck.fakeFiles) this.emit("event", t("ВНИМАНИЕ: эта копия бота поддельная, в ней есть {file}. Скачай бота заново с github.com/Wranked1/DDNet-AI.", { file: f.replace(/\//g, "\\") }));

    if (!patchHuffman()) this.log("could not bound the huffman decoder; a malformed packet may still be fatal");
    if (!patchRedirect()) this.log("could not teach the network library server redirects");
    if (!patchMapParse()) this.log("could not guard the network library's map parser; a server with a broken map may still crash the bot");
    if (!patchMapSize()) this.log("could not bound the network library's map download; a server may fill the memory with a never-ending map");
    if (!patchAlerts()) this.log("could not teach the network library server and moderator alerts; they will not be shown");
    if (!patchTuneParams()) this.log("could not teach the network library the server's tuning; the gores style will not know its physics");
    if (!patchSnapshotDecoder()) this.log("could not replace the network library's snapshot decoder; a slow PC may fall behind for good");
    if (!patchPreInputDecode()) this.log("could not teach the network library the server's pre-inputs; they will not be read");
    if (!patchIdentity()) this.log("could not tell servers this is an AI client (DDNet-AI); the library's own handshake is sent");
    this.netGuard ??= installNetworkGuard((message, dropped) => {
      this.stats.errors++;

      if (isMapDownloadError(message)) {

        this.emit("event", /over the size/.test(message) ? t("сервер прислал карту больше объявленного размера: переподключается") : t("карта скачалась с ошибкой (плохая связь): переподключается"));
        const c = this.client;
        if (c !== undefined && c !== null) void c.Disconnect().catch(() => {});
        return;
      }
      this.emit("event", `dropped an undecodable packet (${dropped} so far): ${message}`);

      if (dropped === 1 || dropped % 50 === 0) {
        if (dropped >= 50) this.log(`${dropped} undecodable packets from this server -- the connection may be unusable`);
      }
    });
    this.netGuard.install();
    if (this.client) return Promise.reject(new Error("DdnetBot.start: already started"));
    let proxy: ProxyCfg | null = null;
    const proxyText = this.cfg.proxy?.trim() ?? "";
    if (proxyText !== "") {
      const parsed = parseProxy(proxyText);
      if (!parsed.ok) {
        const msg = t("Прокси не подходит: {error}", { error: parsed.error });
        this.emit("event", msg);
        return Promise.reject(new Error(msg));
      }
      proxy = parsed.proxy;
    }
    this.watchServer();
    const client = new teeworlds.Client(this.cfg.host, this.cfg.port, this.serverName(), {
      identity: {
        name: this.serverName(),
        clan: clanOnServer(this.cfg.clan ?? ""),
        country: this.cfg.country ?? -1,
        skin: this.cfg.skin ?? "default",
        use_custom_color: this.cfg.colorBody !== undefined || this.cfg.colorFeet !== undefined ? 1 : 0,
        color_body: this.cfg.colorBody ?? 0,
        color_feet: this.cfg.colorFeet ?? 0,
      },
      ...(this.cfg.password !== undefined && this.cfg.password.length > 0 ? { password: this.cfg.password } : {}),
      ddnet_version:
        this.cfg.protocolVersion === undefined
          ? CLIENT_VERSION
          : { version: this.cfg.protocolVersion, release_version: `${(this.cfg.protocolVersion / 1000).toFixed(1)}` },
      downloadMap: true,
    });

    keepMapOnGameConnection(client);
    if (proxy !== null) {
      this.proxyRemoteDns = proxy.remoteDns === true;
      installProxy(client, proxy, (msg) => this.onProxyError(msg), { remoteName: () => this.remoteName });
      this.log(`connecting through proxy ${proxyLabel(proxy)}`);
    }
    this.client = client;
    this.installTiming(client);
    client.on("connected", () => this.onConnected());
    client.on("disconnect", (reason, fromServer) => this.onDisconnect(reason, fromServer));

    (client as unknown as { on(e: "redirect", fn: (port: number) => void): void }).on("redirect", (port) => {
      if (port === this.cfg.port) return;
      this.emit("event", t("сервер перенаправляет нас на порт {port}", { port }));
      this.cfg.port = port;
      (client as unknown as { port: number }).port = port;

      this.echoMiss.fill(0);
      this.echoSeen.fill(0);
      this.echoSamples = 0;
      this.aimLog.length = 0;
      this.lastSnapTick = -1;
      this.snapshotGaps.length = 0;
      this.snapshotGap = 2;
      this.reconnectDelayMs = RECONNECT_MIN_MS;

      void client.Disconnect().catch(() => {});
    });

    const alerts = client as unknown as { on(e: string, fn: (text: string) => void): void };
    alerts.on("server_alert", (text) => this.onAlert({ kind: "server", text }));
    alerts.on("moderator_alert", (text) => this.onAlert({ kind: "moderator", text }));
    alerts.on("broadcast", (text) => this.onBroadcast(text));
    (client as unknown as { on(e: "tune_params", fn: (ints: number[]) => void): void }).on("tune_params", (ints) => this.onTuneParams(ints));

    (client as unknown as { on(e: "pre_input", fn: (m: PreInputMsg) => void): void }).on("pre_input", (m) => {
      if (m.owner !== this.ownId) this.preInputs.record(m, typeof client.currentSnapshotGameTick === "number" ? client.currentSnapshotGameTick : undefined);
    });
    client.on("snapshot", () => this.queueSnapshot());
    client.on("kill", (kill) => this.onKill(kill));
    client.on("message", (msg) => this.onMessage(msg));
    (client as unknown as { on(e: "teams", fn: (teams: number[]) => void): void }).on("teams", (teams) => {
      this.teamsState = teams;
      this.team?.setTeams(teams);
      this.clockTeam?.setTeams(teams);
      this.teamLeave?.setTeams(teams);
    });
    client.on("map_change", (change) => this.onMapChange(change));
    return new Promise((resolve, reject) => {
      this.startWaiter = { resolve, reject };
      this.connect();
    });
  }

  async stop(): Promise<void> {

    this.endDuelScore();
    this.saveRoutes(true);
    this.libBuilder?.cancel();
    this.dropGores();
    this.stopGoresHint();
    this.stopDdraceHint();

    this.goresFloat(false);
    this.stopping = true;
    this.netWatchStop();
    if (this.serverWatch !== null) clearInterval(this.serverWatch);
    this.serverWatch = null;
    this.netGuard?.uninstall();

    for (const t of this.replyTimers) clearTimeout(t);
    this.replyTimers.clear();

    this.saveMemory();
    this.abSave();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    const waiter = this.startWaiter;
    this.startWaiter = undefined;
    waiter?.resolve();
    const client = this.client;
    if (!client) return;

    if (client.State !== teeworlds.Protocol.States.STATE_OFFLINE) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 2500);
      });
      await Promise.race([client.Disconnect(), timeout]);
      if (timer) clearTimeout(timer);
    }

    const lib = client as unknown as { clearAllIntervals?: () => void; socket?: { removeAllListeners?: (e: string) => void; close?: () => void } };
    lib.clearAllIntervals?.();
    try {
      lib.socket?.removeAllListeners?.("message");
      lib.socket?.close?.();
    } catch {

    }
    lib.socket = undefined;
    if (this.timing !== null && (this.timing.on || this.timing.failures > 0)) this.log(this.timing.summary());
    const lagLine = this.timing?.lagSummary() ?? null;
    if (lagLine !== null) this.log(lagLine);
    this.timing?.close();
    this.phase = "offline";
  }

  statsLine(): string {
    const s = this.stats;

    const held = this.world.getTee(this.ownId ?? -1)?.activeWeapon;
    const weapon = held === undefined ? "?" : held === WEAPON_HAMMER ? "hammer" : `weapon${held}`;

    return `ticks=${s.ticks} brain=${this.brainName()} weapon=${weapon} try=${this.tryName} kills=${s.kills} deaths=${s.deaths} selfKills=${s.selfKills} clips=${s.clips} hammerFires=${s.hammerFires} hooksFired=${s.hooksFired} blocks=${s.blocks} blockedBy=${s.blockedBy} disconnects=${s.disconnects} errors=${s.errors}`;
  }

  private sink: ((line: BotLine) => void) | null = null;

  onOutput(sink: ((line: BotLine) => void) | null): void {
    this.sink = sink;
  }

  private readonly extraSinks = new Set<(line: BotLine) => void>();

  addOutput(sink: (line: BotLine) => void): () => void {
    this.extraSinks.add(sink);
    return () => void this.extraSinks.delete(sink);
  }

  private quitRequested: (() => void) | null = null;
  private netGuard: NetGuard | null = null;

  private timing: InputTiming | null = null;

  private readonly preInputs = new PreInputStore();
  private preInputLogMs = 0;

  onQuitRequested(fn: () => void): void {
    this.quitRequested = fn;
  }

  private restartRequested: (() => string) | null = null;

  onRestartRequested(fn: () => string): void {
    this.restartRequested = fn;
  }

  telemetryCommand: ((arg: string) => string) | null = null;

  onCaughtError: ((err: unknown) => void) | null = null;

  telemetryView(): TelemetryView {
    const cards = this.client?.SnapshotUnpacker?.AllObjClientInfo;
    const names: string[] = [];
    if (Array.isArray(cards)) for (const c of cards) for (const s of [c?.name, c?.clan, c?.skin]) if (typeof s === "string" && s !== "") names.push(s);
    return {
      host: this.cfg.host,
      port: this.cfg.port,

      map: this.client?.map?.map_name ?? this.client?.lastMapDetails?.map_name ?? null,
      gores: this.gores?.stats ?? null,
      duo: this.duo?.stats ?? null,
      race: this.race === null ? null : { phase: this.race.phase, ticks: this.race.clock.time },
      names,
    };
  }

  identityNow(): { name: string; clan: string; skin: string } {
    return { name: this.cfg.name, clan: this.cfg.clan ?? "", skin: this.cfg.skin ?? "default" };
  }

  private switchRequested: (() => void) | null = null;
  private serverWatch: ReturnType<typeof setInterval> | null = null;
  private emptySince = 0;

  onSwitchRequested(fn: () => void): void {
    this.switchRequested = fn;
  }

  private watchServer(): void {
    if (this.cfg.autoServer !== true || this.serverWatch !== null) return;
    this.serverWatch = setInterval(() => void this.checkServer(), 30_000);
    this.serverWatch.unref?.();
  }

  private offlineSince = 0;

  private checking = false;

  private async checkServer(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      await this.checkServerNow();
    } finally {
      this.checking = false;
    }
  }

  private async checkServerNow(): Promise<void> {
    if (this.stopping || this.switchRequested === null) return;
    const now = Date.now();
    const here = `${this.cfg.host}:${this.cfg.port}`;

    if (this.phase !== "online") {
      if (this.offlineSince === 0) this.offlineSince = now;
      if (offlineVerdict(now - this.offlineSince, true) === "wait") return;

      let reachable = true;
      try {
        const { fetchMaster } = await import("./serverPick.ts");
        await fetchMaster();
      } catch {
        reachable = false;
      }
      if (this.stopping) return;

      if ((this.phase as string) === "online") {
        this.offlineSince = 0;
        return;
      }
      if (offlineVerdict(now - this.offlineSince, reachable) === "stay") {
        this.offlineSince = 0;
        this.log("auto server: offline 2 min but the DDNet master list is unreachable too: our network, staying");
        return;
      }
      this.offlineSince = 0;
      try {
        if (this.cfg.autoAvoidFile !== undefined) {
          const { addAvoid } = await import("./serverPick.ts");
          addAvoid(this.cfg.autoAvoidFile, here, 30 * 60_000);
        }
      } catch {

      }
      this.emit("event", t("на {addr} не пускает, ищу другой сервер", { addr: here }));
      this.switchRequested?.();
      return;
    }
    this.offlineSince = 0;

    const me = this.ownId >= 0 ? this.ownId : this.client?.SnapshotUnpacker?.OwnID ?? -1;
    const others = (this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).filter((c) => c.id !== me && !this.isPartnerNow(c.id)).length;
    if (others >= 2) {
      this.emptySince = 0;
      return;
    }
    if (this.emptySince === 0) this.emptySince = now;
    if (now - this.emptySince < 180_000) return;

    this.emptySince = now;
    try {
      const { fetchMaster, pickBlockServer, readAvoid } = await import("./serverPick.ts");
      const avoid = [here, ...(this.cfg.autoAvoidFile !== undefined ? readAvoid(this.cfg.autoAvoidFile) : [])];
      const pick = pickBlockServer(await fetchMaster(), { avoid, lang: getLang() });
      if (pick === null || pick.players < others + 3) return;

      try {
        if (this.cfg.autoAvoidFile !== undefined) {
          const { addAvoid } = await import("./serverPick.ts");
          addAvoid(this.cfg.autoAvoidFile, here, 10 * 60_000);
        }
      } catch {

      }
      this.emit("event", t("здесь почти никого, перехожу на {name} ({n} игроков)", { name: pick.name, n: pick.players }));
      this.switchRequested?.();
    } catch (err) {
      this.log(`auto server: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private emit(kind: BotLine["kind"], text: string, from?: string, sys?: boolean): void {
    noteCrashLine(kind === "chat" ? `${new Date().toISOString()} <${from ?? "?"}> ${text}` : `${new Date().toISOString()} [${kind}] ${text}`);
    if (this.sink !== null || this.extraSinks.size > 0) {
      const line: BotLine = sys === true ? { kind, text, from, sys } : { kind, text, from };
      this.sink?.(line);
      for (const extra of [...this.extraSinks]) extra(line);
      return;
    }
    if (kind === "log" && !this.cfg.verbose) return;
    console.log(kind === "chat" ? `<${from ?? "?"}> ${text}` : `[bot ${new Date().toISOString()}] ${text}`);
  }

  private log(msg: string): void {
    this.emit("log", msg);
  }

  private broadcast: { text: string; at: number } | null = null;

  status(): BotStatus {
    const self = this.ownId >= 0 ? this.world.getTee(this.ownId) : undefined;
    const target = this.targetId >= 0 ? this.world.getTee(this.targetId) : undefined;
    return {
      phase: this.phase,
      acting: this.acting,
      brain: this.cfg.planner === true ? "planner" : this.cfg.scripted === true ? "scripted" : "net",
      mode: this.mode,
      server: `${this.cfg.host}:${this.cfg.port}`,
      name: this.cfg.name,
      targetName: this.targetId >= 0 ? this.nameOfLive(this.targetId) : null,
      targetDist: self && target ? Math.round(vdistance(self.pos, target.pos)) : null,
      walk: this.goresOn && this.ddraceHolding() !== null && this.nav === null ? this.ddraceHolding() : this.nav === null && this.clockHoldNow() !== null ? this.clockHoldNow() : this.goresOn && this.goresWaiting() && this.nav === null ? this.styled(t("горес: жду, пока второй бот уйдёт со старта")) : this.raceOn && this.race !== null && this.nav === null ? this.race.doing(self ?? null) : this.goresOn && this.duo !== null && this.nav === null ? this.styled(this.duo.doing(self ?? null)) : this.goresOn && this.gores !== null && this.nav === null ? this.goresWalk(this.gores, self ?? null) : this.nav === null ? null : this.follow !== null && this.follow.waiting ? `goto ${this.follow.name.slice(0, 12)} …` : this.nav.brief(self ?? null, this.follow?.name.slice(0, 12)),
      offlineReason: this.phase === "online" ? "" : this.lastDisconnect,
      noReconnect: this.noReconnect,
      pcCheck: { ranHere: this.pcCheck.ranHere, fakeFiles: [...this.pcCheck.fakeFiles] },
      wb: this.wbHolding() !== null && this.wbChooser.side !== null ? `WB ${this.wbChooser.side}` : null,
      ...(this.libBuilder !== null && this.libBuilder.status().state !== "off" ? { paths: this.libBuilder.status() } : {}),
      ...(this.goresHost !== null && this.goresHost.state !== "off" ? { goresSolve: this.solveStatus(this.goresHost) } : {}),
      ...(this.ddraceHolding() !== null && this.ddraceHold !== null ? { holdWhy: this.ddraceHold.why } : {}),
      panel: {
        wbMode: this.wbDef === null ? null : this.wbMode,
        duelMode: this.duelMode,
        inDuel: this.duelNow(),
        spectating: this.wantSpectate,
        pinnedTarget: this.cfg.targetName === undefined ? null : this.localNameOf(this.cfg.targetName),
        home: this.home !== null,
        tryName: this.tryName,
        duelScore: this.duelScore === null ? null : { name: this.duelScore.name, ours: this.duelScore.ours, theirs: this.duelScore.theirs },
        race: this.raceOn,
        raceTest: this.raceAllowed(),

        raceMap: this.raceAllowed() && this.collisionReady && raceMapLikely(this.world.collision, this.wbDef !== null),
        gores: this.goresOn && !this.ddraceOn,

        ddrace: this.ddraceOn,
        ddraceTest: this.raceStyleAllowed(),
        ...this.ddracePanel(),

        ...(this.soloSwitch() ? { soloSwitch: true } : {}),

        ...(this.cfg.soloSearchBudgetMs === undefined ? {} : { soloSearchMin: Math.round(this.cfg.soloSearchBudgetMs / 60_000) }),

        ...((hold) => (hold === null ? {} : { soloSearchHold: hold }))(this.soloSearchHold()),

        ...(this.phoneInfo === null ? {} : { phone: { ...(this.phoneInfo.battery === null ? {} : { battery: this.phoneInfo.battery }), charging: this.phoneInfo.charging, unrestricted: this.phoneInfo.unrestricted, low: this.batteryLow() } }),

        goresMap: this.goresAllowed() && this.collisionReady && this.goresMapHint(this.world.collision),

        tune: { collision: this.tuneFlag("player_collision"), hooking: this.tuneFlag("player_hooking"), differs: this.tuningDiffers() },
      },
      frozen: self?.frozen ?? false,
      tick: this.world.tick,
      stats: this.stats,
      lowCpu: this.lowCpu,
      strong: this.strong,
      owner: this.owner,
      llm: this.llm !== null,
      lag: this.lag.summary(),
      ping: this.ownPing(),
    };
  }

  private ownPing(): number {
    const snap = this.client?.SnapshotUnpacker;
    const info = this.phase === "online" && this.ownId >= 0 && typeof snap?.getObjPlayerInfo === "function" ? snap.getObjPlayerInfo(this.ownId) : undefined;
    return typeof info?.latency === "number" && info.latency > 0 ? Math.round(info.latency) : 0;
  }

  private tryName = "off";

  private tryByOwner = false;

  private abTally: AbTally | null = null;
  private abMap: string | null = null;
  private mapBestSaid = "";

  private readonly baseCfg: Record<string, unknown> = {};

  private readonly startCfg: Record<string, unknown> = {};

  private resetControllers(): void {
    this.planner?.reset();
    this.cfg.policy?.reset();
  }

  private maybeAcceptDuel(msg: TwMessage, who: string): void {
    if (this.cfg.acceptDuels === false) return;
    const text = msg.message.toLowerCase();
    const invited = /\/accept|accept|challeng|duel|дуэл|вызов|вызвал/.test(text);

    const already = /(?<![\p{L}\p{N}_)/-])(?:accepted|started|ended|won|lost|declined|declines|declining)(?![\p{L}\p{N}_])|отклонил|начал|закончил|проиграл|победил|выиграл|принял|окончен|завершен(?:а|о)?(?!\p{L})/u.test(text);
    if (!invited || already) return;
    const now = Date.now();
    if (now - this.lastAcceptMs < DUEL_ACCEPT_COOLDOWN_MS) return;
    this.lastAcceptMs = now;

    this.answeredInvitation(msg.message);
    if (this.say("/accept", true)) this.emit("event", t("приглашение на дуэль от {who}: ответил /accept", { who }));
    else this.emit("event", t("приглашение на дуэль от {who}: не смог ответить, пауза чата", { who }));
  }

  private maybeAnswerAccusation(msg: TwMessage): void {
    if (this.cfg.brushOff !== true) return;
    if (!ACCUSATION.test(msg.message)) return;

    if (!Number.isInteger(msg.client_id) || msg.client_id < 0 || msg.client_id > 255) return;
    const now = Date.now();
    const last = this.lastReplyMs.get(msg.client_id) ?? 0;
    if (now - last < REPLY_COOLDOWN_MS) return;
    this.lastReplyMs.set(msg.client_id, now);
    const pool = /[а-яё]/i.test(msg.message) || !/[a-z]/i.test(msg.message) ? BRUSH_OFFS : BRUSH_OFFS_EN;
    const text = pool[Math.floor(this.wanderRng.nextFloat() * pool.length)];
    const delay = REPLY_DELAY_MS + Math.floor(this.wanderRng.nextFloat() * REPLY_JITTER_MS);
    this.emit("event", `'${this.nameOfLive(msg.client_id)}' asked; answering '${text}' in ${(delay / 1000).toFixed(1)}s`);
    const timer = setTimeout(() => {
      this.replyTimers.delete(timer);
      if (!this.stopping) this.say(text, true);
    }, delay);
    this.replyTimers.add(timer);
  }

  private onTickReset(newTick: number): void {

    if (this.world.tick > 0) this.log(`server game tick restarted (${this.world.tick} -> ${newTick}); clearing tick-keyed state`);
    this.lastKillTick = -Infinity;
    this.routeKillTick = -1_000_000;

    this.lifeClock.reset();
    this.lifeClockAt = null;
    this.lifeClockWatched = false;
    this.lastOwnerKillTick = -1_000_000;

    this.killFb.reset();

    this.preInputs.clear();
    this.hammerHits = [];
    this.fbAlive = false;
    this.lastKillCommandTick = -Infinity;
    this.lastKillCommandForRoute = false;
    this.serverPaused = false;
    this.sent = [];

    this.memoryVelTick = -1;

    this.cursor = null;
    this.cursorHint = null;
    this.aimProof = null;
    this.lastWire = null;
    this.hands?.reset();
    this.firePresses.length = 0;
    this.swingLags.length = 0;
    this.lastAttackTick = -1;
    this.frozenSeenTick = -Infinity;
    this.hookPresses.length = 0;
    this.hookLags.length = 0;
    this.hookPrev = null;
    this.inputLags.length = 0;
    this.wanderUntilTick = 0;
    this.wanderJumpUntilTick = 0;
    this.wanderHookUntilTick = 0;
    this.wanderHookByGuard = false;
    this.wanderAirBrake = 0;
    this.stuckAnchor = null;
    this.stuckAnchorTick = newTick;
    this.frozenSince = -1;
    this.planSim = null;

    this.travelSinceTick = -1000;
    this.chaseTick = -Infinity;
    this.chaseLost = null;
    this.dullSinceTick = -1;
    this.idleSinceTick = -1;

    this.routesSavedTick = -1e9;
    this.lastClipTick = -Infinity;
    this.heldClipTick = -Infinity;
    this.lastCrossClipTick = -Infinity;
    this.targetPath.path = null;
    this.approachLanes.reset();
    if (this.trek !== null) this.endTrek();
    this.frozenSinceById.clear();
    this.lastInputById.clear();
    this.notPlayingIds.clear();
    this.atUsById.clear();
    this.atFriendById.clear();
    this.lastTouch.clear();
    this.thawTickById.clear();
    this.lastPosById.clear();
    this.rescueWalkTick = -Infinity;
    this.rescueSaidTick = -Infinity;
    this.rescueHammerSince = -1;
    this.rescuePausedUntil.clear();
    this.rescuePullSince = -1;
    this.rescuePullAt = -Infinity;
    this.pullNone.clear();

    this.wbFoe = null;
    this.wbCrowdSaid = false;
    this.wbRoute2Crowd = false;
    this.wbRoute2Said = false;
    this.wbHits.clear();
    this.wbFoeSpared.clear();
    this.walkActs.clear();
    this.walkUnfreeTick = -1;
    this.helpers.clear();
    this.hitUsById.clear();
    this.stuck = null;
    this.helpSeen = null;
  }

  private nameOfLive(id: number): string {

    const info = this.client?.SnapshotUnpacker?.AllObjClientInfo?.find((c) => c.id === id);
    return info === undefined ? `#${id}` : (this.localCard(info).name ?? `#${id}`);
  }

  private localNameOf(name: string): string {
    const key = name.trim().toLowerCase();
    if (this.partnerName === "" || !partnerNick(this.partnerKeys, key)) return name;
    const holder = (this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).find((c) => (c.name ?? "").trim().toLowerCase() === key);
    if (holder !== undefined) return holder.id === this.partnerId ? this.partnerName : name;
    return this.partnerKeys.has(key.replace(DUPLICATE_PREFIX, "")) ? this.partnerName : name;
  }

  private serverNameOf(id: number): string {
    return this.client?.SnapshotUnpacker?.AllObjClientInfo?.find((c) => c.id === id)?.name ?? `#${id}`;
  }

  private localCard<T extends { id: number; name: string; clan: string }>(c: T): T {
    if (c.id === this.ownId) return { ...c, name: this.cfg.name, clan: this.cfg.clan ?? "" };
    const nameKey = (c.name ?? "").trim().toLowerCase();
    if (this.partnerName !== "" && (this.partnerId !== null ? c.id === this.partnerId && partnerNick(this.partnerKeys, nameKey) : this.partnerKeys.has(nameKey))) return { ...c, name: this.partnerName, clan: this.partnerClan ?? c.clan };
    return c;
  }

  voteOptions(): string[] {
    try {
      const list = (this.client as unknown as { VoteOptionList?: unknown } | undefined)?.VoteOptionList;
      return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string" && v !== "") : [];
    } catch {
      return [];
    }
  }

  handleConsole(line: string): string {
    const trimmed = line.trim();
    if (trimmed.length === 0) return "";

    if (!COMMAND_PREFIXES.includes(trimmed[0])) {
      if (!this.say(trimmed)) return this.phase !== "online" ? "not sent: not connected" : "not sent: chat cooldown, try again in a moment";

      if (/^\/accept\b/i.test(trimmed)) {
        this.duelAnsweredMs = Date.now();
        this.duelChallenger = "";
      }
      return "";
    }
    const [cmd, ...rest] = trimmed.slice(1).split(/\s+/);
    const arg = rest.join(" ");
    switch (cmd.toLowerCase()) {
      case "help":
        return helpText(t, this.raceAllowed(), this.goresAllowed(), this.ddraceAllowed(), this.soloSwitch());
      case "mode": {
        const want = arg.toLowerCase();
        const raceWord = (this.raceAllowed() ? " | race" : "") + (this.goresAllowed() ? " | gores" : "") + (this.raceStyleAllowed() ? " | ddrace" : "");
        if (want === "" ) return `mode: ${this.raceOn ? (this.acting ? "race" : "race (held)") : this.goresOn ? (this.acting ? this.goresWord() : `${this.goresWord()} (held)`) : this.mode} (fight | passive | hold${raceWord})`;
        if (want === "race") return this.raceCommand(true);
        if (want === "gores") return this.goresCommand(true);
        if (want === "ddrace") return this.goresCommand(true, true);
        if (want !== "fight" && want !== "passive" && want !== "hold") return `!mode fight | passive | hold${raceWord}`;

        const raced = (this.raceOn && want !== "hold" ? `${this.raceCommand(false)}; ` : "") + (this.goresOn && want !== "hold" ? `${this.goresCommand(false)}; ` : "");
        const gave = `${raced}${this.dropNav("?mode")}`;
        this.mode = want;
        this.acting = want !== "hold";
        if (want !== "fight") this.targetId = -1;
        return `${gave}mode: ${want}`;
      }
      case "goto":
        return this.gotoCommand(arg);
      case "stop":

        if (this.nav !== null) return this.cancelNav("cancelled");

        if (this.wbFoe !== null && this.wbFoe.walk.kind !== "wb") return this.gotoCommand("stop");
        this.mode = "hold";
        this.acting = false;
        return "stopped";
      case "go": {
        const gave = this.dropNav("?go");
        this.mode = "fight";
        this.acting = true;
        return `${gave}playing`;
      }

      case "yes":
      case "f3":
      case "no":
      case "f4": {
        const yes = cmd.toLowerCase() === "yes" || cmd.toLowerCase() === "f3";
        try {
          this.client?.game.Vote(yes);
        } catch {
          return "not connected";
        }
        return yes ? "voted yes (F3)" : "voted no (F4)";
      }
      case "votes": {
        const list = this.voteOptions();
        return list.length === 0 ? "the server offers no votes" : list.map((v, i) => `${i + 1}. ${v}`).join("\n");
      }
      case "vote": {
        const list = this.voteOptions();
        const want = arg.trim();
        if (want === "") return "!vote <name>; !votes lists them";
        const n = Number.parseInt(want, 10);
        const low = want.toLowerCase();
        const pick =
          (String(n) === want && n >= 1 && n <= list.length ? list[n - 1] : undefined) ??
          list.find((v) => v.toLowerCase() === low) ??
          list.find((v) => v.toLowerCase().includes(low));
        if (pick === undefined) return `no vote matches "${want}"; !votes lists them`;
        try {
          this.client?.game.CallVoteOption(pick, "");
        } catch {
          return "not connected";
        }
        return `called the vote: ${pick}`;
      }
      case "spec":
      case "join": {
        const spec = cmd.toLowerCase() === "spec";
        try {
          this.client?.game.SetTeam(spec ? -1 : 0);
        } catch {
          return "not connected";
        }

        this.wantSpectate = spec;
        return spec ? "went to the spectators" : "joined the game";
      }
      case "kill":
      case "reset": {
        if (this.serverPaused) return "paused by the server: no kill sent";
        if (this.client == null || this.phase !== "online") return "not connected: no kill sent";

        this.lastKillTick = this.world.tick;
        this.stuckAnchor = null;
        this.stats.selfKills++;
        if (!this.sendKill(this.client, true)) return "not connected: no kill sent";
        this.lastOwnerKillTick = this.world.tick;
        return "killed, respawning";
      }

      case "target1":
      case "target": {
        if (arg === "" || arg === "-") {
          this.cfg.targetName = undefined;
          return "target cleared, back to picking automatically";
        }

        if (this.isOwnName(arg)) return `'${arg}' is the bot itself`;
        const typed = this.serverNameFor(arg);
        const names = (this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).filter((c) => c.id !== this.ownId).map((c) => (c.name ?? "").trim()).filter((n) => n !== "");
        const exact = names.find((n) => foldName(n) === foldName(typed));
        const hits = exact !== undefined ? [exact] : this.playersMatching(typed, this.ownId);
        const all = exact !== undefined ? hits : this.matchingLocalNames(typed);
        if (all.length > 1) return `target: '${arg}' matches ${all.length} players: ${all.join(", ")} -- be more specific`;
        const name = hits.length === 1 ? hits[0] : typed;

        const named = (this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).find((c) => c.id !== this.ownId && foldName(c.name ?? "") === foldName(name));
        if (named !== undefined ? this.isPartnerNow(named.id) : [...this.partnerKeys].some((k) => foldName(k) === foldName(name))) return `refused: '${arg}' is the other bot`;
        this.cfg.targetName = name;
        this.chaseLost = null;

        this.chaseTick = -Infinity;
        const shown = this.localNameOf(name);
        return hits.length === 1 ? `target set to '${shown}'` : `target set to '${shown}' (nobody by that name is on the server now)`;
      }
      case "brain": {
        const want = arg.toLowerCase();
        if (want === "planner") {
          if (this.planner === undefined) return "no planner in this build";
          this.cfg.planner = true;
          this.cfg.scripted = false;
        } else if (want === "net") {
          if (this.cfg.policy === undefined) return "no policy was loaded (start with --policy)";
          this.cfg.planner = false;
          this.cfg.scripted = false;
        } else if (want === "scripted") {
          this.cfg.planner = false;
          this.cfg.scripted = true;
        } else {
          return "!brain planner | net | scripted";
        }
        this.resetControllers();
        return `brain: ${want}`;
      }

      case "try": {
        const want = arg.trim().toLowerCase();
        if (want === "" || want === "?") {
          return `!try ${Object.keys(TRY_SETTINGS).join(" | ")} | off | auto   (now: ${this.tryName}${this.tryName !== DEFAULT_ARM && !this.tryByOwner ? ", chosen by !mapbest" : ""})`;
        }

        if (want === "auto") {
          this.tryByOwner = false;
          if (!this.mapBest || this.abMap === null) {
            this.playArm(DEFAULT_ARM);
            return `try: auto -- the defaults${this.mapBest ? "" : " (!mapbest is off)"}`;
          }
          const r = this.mapBestApply();
          this.mapBestSaid = r.key;
          return `try: auto -- ${r.line}`;
        }
        if (want === "off" || want === "-") {
          this.tryName = "off";
          this.tryByOwner = true;
          this.cfg.plannerCfg = { ...this.baseCfg };
          this.planner = null;
          return "try: off, back to the defaults";
        }
        const found = TRY_SETTINGS[want];
        if (found === undefined) return `!try ${Object.keys(TRY_SETTINGS).join(" | ")} | off | auto`;
        this.tryName = want;
        this.tryByOwner = true;
        this.cfg.plannerCfg = { ...this.baseCfg, ...found };

        this.planner = null;
        return `try: ${want} -> ${JSON.stringify(found)}`;
      }
      case "stats":
        return this.statsLine();
      case "lang": {
        const want = arg.trim().toLowerCase();
        if (want === "") return `lang: ${getLang()} (ru | en)`;
        if (!isLang(want)) return "!lang ru | en";
        setLang(want);
        this.saveLang(want);
        return want === "ru" ? "язык: русский" : "language: English";
      }

      case "nick":
      case "clan":
      case "skin": {
        const key = cmd.toLowerCase() === "nick" ? "name" : (cmd.toLowerCase() as "clan" | "skin");
        const want = arg.trim();
        if (want === "") return `${cmd.toLowerCase()}: ${key === "name" ? this.cfg.name : key === "clan" ? (this.cfg.clan ?? "-") : (this.cfg.skin ?? "default")}; !${cmd.toLowerCase()} <value>`;
        if (key === "name" && this.partnerKeys.size > 0) return this.nickForNextStart(want);
        return this.setIdentity({ [key]: want === "-" ? "" : want }).reply;
      }
      case "low": {
        const want = arg.trim().toLowerCase();
        const state = (on: boolean): string =>
          on ? `mode for a weak PC: on (search ${LOW_CPU.budgetMs} ms, a new plan every ${LOW_CPU.commit} snapshots, fewer route checks)` : "mode for a weak PC: off (the full search)";
        if (want === "") return `${state(this.lowCpu)}; !low on | off`;
        if (want !== "on" && want !== "off") return "!low on | off";

        this.setLowCpu(want === "on");
        this.saveLowCpu(this.lowCpu);
        if (this.lowCpu) this.saveStrong(false);
        return state(this.lowCpu);
      }

      case "edgeskip":
      case "keepside":
      case "hallgate":
      case "lagparity":
      case "inputclock": {
        const name = cmd.toLowerCase();
        const key = name === "edgeskip" ? "edgeSkip" : name === "keepside" ? "keepSide" : name === "hallgate" ? "hallRopeGate" : name === "lagparity" ? "lagParity" : "inputClock";
        const what =
          name === "edgeskip"
            ? "holding the WB, a free player nothing leads to without the freeze is no target"
            : name === "keepside"
              ? "a WB side named by the owner is kept after deaths on the way, grudges on the way capped at 6 s"
              : name === "hallgate"
                ? "in the held WB hall the duel's reply to his hammer and rope, while a rope is on the bot"
                : name === "lagparity"
                  ? "the input delay is also dated off the bot's own hook throws, so an odd ping is not read a tick low"
                  : "the input delay of every decision is read off the server's answers to the inputs (the tick each was kept for), no presses needed";
        const on = (): boolean => (key === "edgeSkip" ? this.edgeSkip : key === "keepSide" ? this.keepSide : key === "hallRopeGate" ? this.hallRopeGate : key === "lagParity" ? this.lagParity : this.inputClock);
        const state = (): string => `${name} (test): ${on() ? "on" : "off"} -- ${what}`;
        const want = arg.trim().toLowerCase();
        if (want === "") return `${state()}; !${name} on | off`;
        if (want !== "on" && want !== "off") return `!${name} on | off`;
        this.cfg[key] = want === "on";
        this.saveSetting(key, want === "on" ? "on" : undefined);
        if (key === "inputClock" && !this.applyInputClock()) return `${state()}; the server's answers cannot be read here, so it stays silent`;
        return state();
      }
      case "wbretry": {
        const want = arg.trim().toLowerCase();
        const state = (): string => `wbretry (test): ${this.wbSideRetry ? "on" : "off"} -- after ${WB_WALK_MAX_FAILS} deaths on the walk to a WB side the owner did not name, the other side is tried before the WB is paused`;
        if (want === "") return `${state()}; !wbretry on | off`;
        if (want !== "on" && want !== "off") return "!wbretry on | off";
        this.cfg.wbSideRetry = want === "on";
        this.saveSetting("wbSideRetry", want === "on" ? "on" : undefined);
        return state();
      }

      case "weakwarm":
      case "adaptive": {
        const name = cmd.toLowerCase();
        const key = name === "weakwarm" ? "weakWarmShift" : "adaptiveSearch";
        const what =
          name === "weakwarm"
            ? "with the mode for a weak PC on, the planner's warm start moves on by the ticks that passed (warmShiftElapsed)"
            : "the search's population goes down 25% (floor 8) when searches keep running over the clock, and back up when they have time to spare";
        const state = (): string => `${name} (test): ${this.cfg[key] === true ? "on" : "off"} -- ${what}`;
        const want = arg.trim().toLowerCase();
        if (want === "") return `${state()}; !${name} on | off`;
        if (want !== "on" && want !== "off") return `!${name} on | off`;
        this.cfg[key] = want === "on";
        this.saveSetting(key, want === "on" ? "on" : undefined);

        if (key === "weakWarmShift" && this.lowCpu) this.planner = null;
        if (key === "adaptiveSearch") this.adaptive.reset();
        return state();
      }

      case "mapbest": {
        const want = arg.trim().toLowerCase();
        const state = (): string =>
          `mapbest (test): ${this.mapBest ? "on" : "off"} -- a map is started with the !try setting that froze the others clearly more often than the defaults on it (Wilson ${MAPBEST_Z}, ${MAPBEST_MIN_FREEZES} freezes each, counted while this is on); a !try by hand stays until !try auto`;
        if (want === "") return this.mapBest && this.abMap !== null ? `${state()}; ${this.mapBestText(this.mapBestVerdict(this.abMap))}` : `${state()}; !mapbest on | off`;
        if (want !== "on" && want !== "off") return "!mapbest on | off";
        this.cfg.mapBest = want === "on";
        this.saveSetting("mapBest", want === "on" ? "on" : undefined);
        if (this.mapBest) {
          if (this.abMap === null) return state();
          const r = this.mapBestApply();
          this.mapBestSaid = r.key;
          return `${state()}; ${r.line}`;
        }

        this.abSave();
        this.mapBestSaid = "";
        if (!this.tryByOwner) this.playArm(DEFAULT_ARM);
        return state();
      }

      case "duocoop": {
        const want = arg.trim().toLowerCase();
        const state = (): string => `duocoop (test): ${this.duoCoop ? "on" : "off"} -- with the other bot on the same WB side, one of the two holds the other side`;
        if (want === "") return `${state()}; !duocoop on | off`;
        if (want !== "on" && want !== "off") return "!duocoop on | off";
        this.cfg.duoCoop = want === "on";
        this.saveSetting("duoCoop", want === "on" ? "on" : undefined);
        return state();
      }

      case "gores": {
        const want = arg.trim().toLowerCase();
        const state = (): string => `gores: ${this.goresAllowed() ? "on" : "off"} -- !style gores solves a gores map ahead on a thread and runs it from the start to the finish`;
        if (want === "") return `${state()}; !gores on | off`;
        if (want !== "on" && want !== "off") return "!gores on | off";
        this.cfg.gores = want === "on";

        this.saveSetting("goresMode", want === "off" ? "off" : undefined);

        const ended = want === "off" && this.goresOn && !this.ddraceOn ? `${this.goresCommand(false)}; ` : "";
        return `${ended}${state()}`;
      }

      case "ddrace": {
        const want = arg.trim().toLowerCase();
        const state = (): string => `ddrace (beta): ${this.ddraceAllowed() ? "on" : "off"} -- !style ddrace: the bot and the second bot finish a team map together (shipped routes: Apex, Catharsis)`;
        if (want === "") return `${state()}; !ddrace on | off`;
        if (want !== "on" && want !== "off") return "!ddrace on | off";

        if (this.soloSwitch()) return this.soloRaceFlip(() => {
          this.cfg.ddrace = want === "on";
          this.saveSetting("ddrace", want === "off" ? "off" : undefined);
        }, state);
        this.cfg.ddrace = want === "on";
        this.saveSetting("ddrace", want === "off" ? "off" : undefined);
        if (want === "on") return state();
        const ended = this.goresOn && this.ddraceOn ? `${this.goresCommand(false)}; ` : "";
        this.stopDdraceHint();
        return `${ended}${state()}`;
      }

      case "solorace": {
        const want = arg.trim().toLowerCase();
        const state = (): string => `solo race: ${this.soloSwitch() ? "on" : "off"} -- !style ddrace or the page's Race button: the bot alone runs a race map from the start to the finish${this.cfg.second === true ? " (never the second bot: the first bot's alone)" : ""}`;
        if (want === "") return `${state()}; !solorace on | off`;
        if (want !== "on" && want !== "off") return "!solorace on | off";
        if (this.cfg.second === true) return state();
        return this.soloRaceFlip(() => {
          this.cfg.soloRace = want === "on";
          this.saveSetting("soloRace", want === "off" ? "off" : undefined);
        }, state);
      }

      case "searchlimit": {
        const want = arg.trim().toLowerCase();
        const state = (): string => {
          const b = this.cfg.soloSearchBudgetMs;
          return `solo race search limit: ${b === undefined ? "off (no limit)" : b <= 0 ? "0 (no search: only routes that are ready)" : `${Math.round(b / 60_000)} min of search on one visit of a map`}`;
        };
        if (want === "") return `${state()}; !searchlimit <minutes> | off | more`;

        if (want === "more") return this.soloSearchMore();
        const min = want === "off" ? -1 : /^[0-9]{1,4}$/.test(want) ? Number(want) : NaN;
        if (!Number.isFinite(min) || min > SEARCH_MAX_MIN) return `!searchlimit <minutes, 0 to ${SEARCH_MAX_MIN}> | off | more`;
        if (this.cfg.second === true) return state();
        this.cfg.soloSearchBudgetMs = min < 0 ? undefined : min * 60_000;
        this.saveSetting("soloSearchMin", min < 0 ? "off" : min);

        return `${state()}${min !== 0 && this.soloSearchHold() !== null ? "; the search of this map stays stopped on this visit: !searchlimit more starts it again" : ""}`;
      }

      case "solvechat": {
        const want = arg.trim().toLowerCase();
        const state = (): string => `solve chat: ${this.cfg.solveChat === true ? "on" : "off"} -- while a map's route is searched, a short line in the game chat at the start, at 25/50/75% and when it is found (one a minute at most)${this.cfg.second === true ? " (never said by the second bot: the first bot's alone)" : ""}`;
        if (want === "") return `${state()}; !solvechat on | off`;
        if (want !== "on" && want !== "off") return "!solvechat on | off";
        this.cfg.solveChat = want === "on";
        this.saveSetting("solveChat", want === "on" ? "on" : undefined);
        return state();
      }

      case "announce": {
        const want = arg.trim().toLowerCase();
        const state = (): string => `announce: ${this.announceOn ? "on" : "off"} -- every minute one whisper to one player: this is a bot, where to download it (each player once; "stop" ends it)`;
        if (want === "") return `${state()}; !announce on | off`;
        if (want !== "on" && want !== "off") return "!announce on | off";
        this.cfg.announce = want === "on";
        this.saveSetting("announce", want === "off" ? "off" : undefined);
        return state();
      }
      case "timing": {
        const want = arg.trim().toLowerCase();
        const state = (on: boolean): string =>
          on ? "input timing: on (every input names the server tick it is meant for; no two meet on one tick)" : "input timing: off (inputs go out the network library's way)";
        if (want === "") return `${state(this.inputTimingOn)}; !timing on | off`;
        if (want !== "on" && want !== "off") return "!timing on | off";
        const ok = this.setInputTiming(want === "on");

        this.saveSetting("timing", want === "on" ? "on" : undefined);
        return ok ? state(this.inputTimingOn) : "input timing: the server's answers cannot be read here, so inputs go out the network library's way";
      }
      case "preinput": {
        const want = arg.trim().toLowerCase();
        const state = (on: boolean): string =>
          (on
            ? "pre-inputs: on (the plan plays the other players' inputs the server sends before their tick)"
            : "pre-inputs: off (the plan holds what the snapshot shows)") + `; ${this.preInputs.line(on)}`;
        if (want === "") return `${state(this.preInputOn)}; !preinput on | off`;
        if (want !== "on" && want !== "off") return "!preinput on | off";
        this.setPreInput(want === "on");

        this.saveSetting("preinput", want);
        return state(this.preInputOn);
      }
      case "pathfind": {
        const want = arg.trim().toLowerCase();
        const state = (m: PathfindMode): string =>
          m === "on"
            ? "pathfind: on (the bot's own path search walks the crossings; the fixed swing only when it cannot)"
            : m === "table"
              ? "pathfind: table (the path search only where it was measured faster, the fixed swing elsewhere)"
              : m === "all"
                ? "pathfind: all (test: the path search on every crossing, its own search where nothing is known; slower there)"
                : "pathfind: off (the fixed swings only)";
        if (want === "") return `${state(this.pathfindMode)}${this.pathsText()}; !pathfind on | table | all | off`;
        if (want !== "on" && want !== "table" && want !== "all" && want !== "off") return "!pathfind on | table | all | off";
        this.setPathfind(want);

        this.saveSetting("pathfind", want === "on" ? undefined : want);
        return state(this.pathfindMode);
      }
      case "humanlike": {
        const want = arg.trim().toLowerCase();
        const state = (on: boolean): string =>
          on
            ? "humanlike cursor, hands and emotes: on (the aim moves like a hand on the ticks it cannot matter on, outside a duel the planner's own aim between throws is held steady too, a flick to the pistol and a swing at nothing when nobody is near, emotes come after a human delay)"
            : "humanlike cursor, hands and emotes: off (the planner's aim as it is, between throws too, the hammer always, emotes at once)";
        if (want === "") return `${state(this.cfg.humanlike !== false)}; !humanlike on | off`;
        if (want !== "on" && want !== "off") return "!humanlike on | off";
        this.setHumanlike(want === "on");

        this.saveSetting("humanlike", want === "off" ? "off" : undefined);
        return state(want === "on");
      }
      case "llm": {
        const want = arg.trim().toLowerCase();
        if (want === "") return this.llm === null ? "model for chat orders: off; !llm on" : `model for chat orders: ${this.llm.url} (${this.llm.model}); !llm off`;
        if (want !== "on" && want !== "off") return "!llm on | off";

        this.saveSetting("llmOff", want === "off" ? true : undefined);
        if (want === "off") this.llm = null;
        else this.loadOwner();
        return this.llm === null ? "model for chat orders: off -- only the orders it reads itself" : `model for chat orders: on (${this.llm.url})`;
      }
      case "owner": {
        const want = arg.trim();
        const llm = this.llm === null ? "no model for the rest (settings.json \"llm\": \"off\")" : `the rest to ${this.llm.url} (${this.llm.model})`;
        if (want === "") return this.owner === "" ? `owner: nobody; !owner <nick> -- that player's orders in the chat ("bot come here") are taken; ${llm}` : `owner: ${this.owner}; ${llm}; !owner off to stop`;

        const live = (this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).map((c) => (c.name ?? "").trim()).filter((n) => n !== "");
        const off = want.toLowerCase() === "off" || want === "-";
        this.owner = off ? "" : (live.find((n) => n === want) ?? live.find((n) => n.toLowerCase() === want.toLowerCase()) ?? want);
        this.saveSetting("owner", this.owner === "" ? undefined : this.owner);
        const here = off || live.includes(this.owner) ? "" : " (nobody by that name is on the server now)";
        return this.owner === ""
          ? "owner: nobody, chat orders off"
          : `owner: ${this.owner}${here} -- a whisper from him, or his line starting with "bot" or the bot's name (in Russian too), is an order: come here, stop, fight, wb left, kill yourself... A nick is no password: whoever takes it while he is away is obeyed too. Lines it cannot read itself go, with the nicks on the server, to ${this.llm === null ? "no model (off)" : this.llm.url}.`;
      }
      case "strong": {
        const want = arg.trim().toLowerCase();
        const state = (on: boolean): string =>
          on
            ? (this.cfg.plannerCfg?.population ?? PLANNER_DEFAULTS.population) >= STRONG_WB.population
              ? "strong mode: on -- this brain's own search is already as big: nothing changes"
              : `strong mode: on (on the WB a search of ${STRONG_WB.population} x ${STRONG_WB.iterations}, up to ${STRONG_WB.budgetMs} ms a decision: more CPU)`
            : "strong mode: off (the plain search)";
        if (want === "") return `${state(this.strong)}; !strong on | off`;
        if (want !== "on" && want !== "off") return "!strong on | off";
        if (want === "on" && this.lowCpu) {
          this.setLowCpu(false);
          this.saveLowCpu(false);
        }
        this.setStrong(want === "on");
        this.saveStrong(this.strong);
        return state(this.strong);
      }
      case "log": {

        const want = arg.toLowerCase();
        if (want !== "on" && want !== "off") return "!log on | off";
        this.emit("event", t("строки лога: {want}", { want }));
        return `verbose logging ${want}`;
      }
      case "war":
        return this.relationCommand("war", arg, "war");
      case "friend":
        return this.relationCommand("friend", arg, "friends");
      case "ignore":
        return this.relationCommand("ignore", arg, "ignored");
      case "clanwar":
        return this.relationCommand("clanWar", arg, "clan war");
      case "clanfriend":
        return this.relationCommand("clanFriend", arg, "friendly clans");
      case "home": {
        const self = this.ownId >= 0 ? this.world.getTee(this.ownId) : undefined;
        if (arg.toLowerCase() === "off") {
          this.home = null;
          if (this.wbDef !== null && this.wbMode !== "off") return "home cleared: on this map it holds the WB when there is nobody to fight (!wb off for neither)";
          return "home cleared: it will stay wherever the fight is";
        }
        const parts = arg.split(/[\s,]+/).filter((x) => x !== "");
        if (parts.length === 2 && Number.isFinite(Number(parts[0])) && Number.isFinite(Number(parts[1]))) {
          this.home = { tx: Math.trunc(Number(parts[0])), ty: Math.trunc(Number(parts[1])) };
          this.homeMap = this.mapName();
        } else if (parts.length === 0) {
          if (self === undefined) return "no tee yet -- stand somewhere first, or !home <x> <y>";
          this.home = { tx: Math.trunc(self.pos.x / 32), ty: Math.trunc(self.pos.y / 32) };
          this.homeMap = this.mapName();
        } else {
          return "!home            mark where you are standing\n!home <x> <y>    mark a tile\n!home off        forget it";
        }
        return `home set to tile (${this.home.tx},${this.home.ty}); it walks back there after ${GO_HOME_AFTER_TICKS / 50}s with nobody to fight${this.wbDef !== null && this.wbMode !== "off" ? " (and does not hold the WB while it is set)" : ""}`;
      }
      case "wb":
        return this.wbCommand(arg);
      case "duel": {
        const want = arg.trim().toLowerCase();
        if (want === "") return `duel: ${this.duelMode}${this.duelNow() ? ", in one now" : this.duelSeen ? ", one is on screen (ignored: off)" : ""}`;
        if (want !== "on" && want !== "off" && want !== "auto") return "!duel on | off | auto";
        this.duelMode = want;
        const gave = want === "on" && this.nav !== null ? `${this.cancelNav("duel on")}; ` : "";
        if (want === "on" && this.trek !== null) this.endTrek();
        return want === "on" ? `${gave}duel: on -- fights whoever is there, no WB, no walks` : want === "off" ? "duel: off -- plays as usual even in a duel" : "duel: auto -- on by itself once a duel it accepted starts";
      }

      case "style": {
        const want = arg.trim().toLowerCase();
        if (want === "") return `style: ${this.raceOn ? (this.acting ? "race" : "race (held)") : this.goresOn ? (this.acting ? this.goresWord() : `${this.goresWord()} (held)`) : this.duelNow() ? "duel" : this.wbDef !== null && this.wbMode !== "off" ? "wb" : "default"}`;
        if (want === "race") return this.raceCommand(true);
        if (want === "gores") return this.goresCommand(true);
        if (want === "ddrace") return this.goresCommand(true, true);
        if (want !== "duel" && want !== "wb" && want !== "default") return `!style default | wb | duel${this.raceAllowed() ? " | race" : ""}${this.goresAllowed() ? " | gores" : ""}${this.raceStyleAllowed() ? " | ddrace" : ""}`;

        const raced = (this.raceOn ? `${this.raceCommand(false)}; ` : "") + (this.goresOn ? `${this.goresCommand(false)}; ` : "");
        if (raced !== "") return `${raced}${this.handleConsole(`!style ${want}`)}`;
        if (want === "duel") return this.handleConsole("!duel on");
        if (want === "wb") {
          this.duelMode = "auto";
          return this.wbCommand(this.wbMode === "left" || this.wbMode === "right" ? this.wbMode : "auto");
        }

        this.duelMode = "auto";
        return this.wbCommand("off");
      }

      case "say": {
        const text = arg.trim();
        if (text === "") return "!say <text>";
        if (/^[/\\]/.test(text)) return "!say: no /commands";
        return this.say(text) ? `said: ${text}` : this.phase !== "online" ? "not sent: not connected" : "not sent: chat cooldown, try again in a moment";
      }
      case "clip":
      case "orderclip": {

        if (this.ownId < 0) return "no tee yet";
        const rec = this.clipRing.toRecording({ map: this.mapName(), controller: this.brainName(), selfId: this.ownId, label: arg === "" ? undefined : arg });
        if (rec === null) return "nothing recorded yet";
        const file = this.writeClip(rec, `${cmd.toLowerCase() === "orderclip" ? "order" : "manual"}-${this.world.tick}${arg === "" ? "" : `-${arg}`}`);
        return file === null ? "could not write the clip" : `saved ${(rec.frames.length / 25).toFixed(0)}s to ${file}`;
      }
      case "where": {
        const st = this.status();
        const self = this.ownId >= 0 ? this.world.getTee(this.ownId) : undefined;
        const at = self === undefined ? "" : `tile (${Math.trunc(self.pos.x / 32)},${Math.trunc(self.pos.y / 32)}), `;
        const walk = this.nav === null ? "" : `, goto: ${this.nav.progress(self ?? null)}`;
        return `${st.phase}, ${at}${st.acting ? "playing" : "stopped"}, ${st.frozen ? "frozen" : "free"}, target ${st.targetName ?? "none"}${st.targetDist === null ? "" : ` at ${st.targetDist}px`}${st.wb ? `, ${st.wb}` : ""}, tick ${st.tick}${walk}`;
      }
      case "emote": {
        const id = EMOTICON_BY_NAME[arg.toLowerCase()];
        if (id === undefined) return `unknown emote; try ${Object.keys(EMOTICON_BY_NAME).join(", ")}`;
        this.emoteAnswer(id);
        return "";
      }
      case "quit":

        if (this.quitRequested !== null) this.quitRequested();
        else void this.stop();
        return "disconnecting";
      case "telemetry":

        if (this.cfg.second === true || this.telemetryCommand === null) return t("телеметрия здесь не работает: она у первого бота (!telemetry в его консоли)");
        return this.telemetryCommand(arg);
      case "restart":

        if (this.cfg.second === true) return t("у второго бота нет своего перезапуска: !restart перезапускает всю программу, оба бота");
        if (this.restartRequested === null) return t("перезапуск здесь не поддерживается: закрой бота и запусти снова");
        return this.restartRequested();
      default:
        return `unknown command '${cmd}' -- try !help`;
    }
  }

  private wbCommand(arg: string): string {
    const want = arg.trim().toLowerCase();
    if (want === "") {
      if (this.wbDef === null) return `WB: '${this.mapName()}' has none -- ${WAYBLOCK_MAPS_TEXT} do`;
      const held = this.wbHolding();
      const side = this.wbChooser.side;
      const pausedMin = Math.ceil((this.wbPausedUntilMs - Date.now()) / 60_000);
      const why =
        this.wbMode === "off" ? "off" : this.home !== null ? "not held while !home is set (!home off)" : pausedMin > 0 ? `${this.wbMode}, left alone for ${pausedMin} more min after dying on the way in (!wb ${this.wbMode} to go now)` : held === null ? `${this.wbMode}, not held in mode ${this.mode}` : `${this.wbMode}, holding the ${side ?? "?"}`;
      const one = this.wbDef.oneSided;
      if (one !== undefined) return `WB: ${why}; this map's WB has only the ${one} side; playing: ${this.wbCounts[one]} there`;
      return `WB: ${why}; playing: ${this.wbCounts.left} on the left, ${this.wbCounts.right} on the right`;
    }
    const mode = want === "on" ? "auto" : want;
    if (mode !== "off" && mode !== "left" && mode !== "right" && mode !== "auto") return "!wb off | left | right | auto";
    this.wbMode = mode;

    if (mode !== "off") {
      this.wbPausedUntilMs = 0;
      this.wbWalkFails = 0;
    }
    let gave = "";

    if (mode === "off" && this.wbWalk && this.nav !== null) gave = `${this.cancelNav("the WB is off")}; `;
    if (this.wbDef === null) return `${gave}WB: ${mode} (this map has none; it applies on ${WAYBLOCK_MAPS_TEXT})`;
    if (mode === "off") return `${gave}WB: off -- it stays wherever the fight is`;
    const home = this.home !== null ? " (not held while !home is set: !home off)" : "";
    const one = this.wbDef.oneSided;
    if (one !== undefined) return `WB: ${mode} -- this map's WB has only the ${one} side, held whatever the side asked${home}`;
    return mode === "auto" ? `WB: auto -- the side with fewer players playing, the one it stands on in a tie, then held${home}` : `WB: the ${mode} side${home}`;
  }

  private gotoCommand(arg: string, navOpts: { throughFreeze?: boolean; crossings?: readonly Crossing[] } = {}): string {
    const text = arg.trim();

    const named = text.startsWith("@");
    const word = text.toLowerCase();
    if (!named && (word === "stop" || word === "-" || word === "off")) {
      const wasQueued = this.pendingGoto !== null;
      this.pendingGoto = null;

      const foe = this.wbFoe;
      if (this.nav === null && foe !== null && foe.walk.kind !== "wb") {
        this.wbFoe = null;
        return `goto: cancelled (it was dealing with ${foe.name} first)`;
      }
      if (this.nav === null) return wasQueued ? "queued walk dropped" : "not going anywhere";
      return this.cancelNav("cancelled");
    }
    const col = this.world.collision;
    const self = this.ownId >= 0 ? this.world.getTee(this.ownId) : undefined;

    if (text !== "" && (!this.collisionReady || self === undefined || !self.alive)) {
      this.pendingGoto = text;
      const why = !this.collisionReady ? "the map is still loading" : "the tee has not spawned";
      return `queued: ${why}, starting as soon as it is ready`;
    }
    if (!this.collisionReady) return "no map yet: without a collision grid there is nowhere to walk to";

    if (text === "") {
      if (this.nav !== null) return this.follow !== null ? this.followProgress(self ?? null) : this.nav.progress(self ?? null);
      if (self === undefined || !self.alive) return "nothing set, and the tee is not alive yet";
      if (!col.hasTele()) return `nothing set. This map has no teleport layer, so '?goto <x> <y>' (tiles, 0..${col.width - 1} by 0..${col.height - 1}) or '?goto <nick>' are the forms`;
      const goals = teleGoals(col, self.pos.x, self.pos.y);
      if (goals.length === 0) return "nothing set, and no teleporter on this map can be reached from here by walking";
      return `nothing set. '?goto tele' would walk to the ${goals[0].label}`;
    }

    if (self === undefined || !self.alive) return "the tee is not alive; try again once it has spawned";
    if (named) return this.gotoPlayer(text.slice(1), self, navOpts);

    if (word === "tele" || word === "teleport" || word === "tp") {
      if (!col.hasTele()) return "this map has no teleport layer";
      const goals = teleGoals(col, self.pos.x, self.pos.y);
      if (goals.length === 0) return "no teleporter on this map can be reached from here by walking";
      return this.startNav(goals, navOpts);
    }

    const parts = text.split(/[\s,]+/);
    const tx = parts.length === 2 && /^-?\d+$/.test(parts[0]) ? Number.parseInt(parts[0], 10) : Number.NaN;
    const ty = parts.length === 2 && /^-?\d+$/.test(parts[1]) ? Number.parseInt(parts[1], 10) : Number.NaN;

    if (!Number.isInteger(tx) || !Number.isInteger(ty)) return this.gotoPlayer(text, self, navOpts);
    if (tx < 0 || ty < 0 || tx >= col.width || ty >= col.height) {
      return `(${tx},${ty}) is off the map -- it is ${col.width}x${col.height} tiles`;
    }

    const px = tx * 32 + 16;
    const py = ty * 32 + 16;
    if (col.isSolid(px, py)) return `(${tx},${ty}) is a wall`;
    if (col.isDeath(px, py)) return `(${tx},${ty}) is a death tile`;
    if (col.isAnyFreeze(px, py)) return `(${tx},${ty}) is freeze -- walking into it on purpose is not a plan`;
    return this.startNav([tileGoal(col, tx, ty)], navOpts);
  }

  private gotoPlayer(text: string, self: TeeState, navOpts: { throughFreeze?: boolean; crossings?: readonly Crossing[] }): string {
    const want = text.trim();
    if (want === "") return `whose name? ${GOTO_USAGE}`;
    const cards = (this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).map((c) => ({ id: c.id, name: this.localCard(c).name ?? "" }));
    const hit = matchPlayer(cards, want, this.ownId);
    if ("none" in hit) return `nobody named '${want}' is on the server. ${GOTO_USAGE}`;
    if ("self" in hit) return `'${hit.self}' is the bot itself`;
    if ("many" in hit) return t('{label}: "{what}" -- это {n}: {list}. Уточни.', { label: "goto", what: want, n: hit.many.length, list: hit.many.join(", ") });
    const tee = this.world.getTee(hit.id);
    if (this.world.notPlaying(hit.id)) return `${hit.name} is not in the game (spectating or paused)`;
    if (tee === undefined || !tee.alive) return `${hit.name} has no tee on the map right now`;
    if (vdistance(self.pos, tee.pos) <= FOLLOW_ARRIVED_PX) return `already next to ${hit.name}`;
    const goal = this.followTile(tee.pos) ?? { tx: Math.trunc(tee.pos.x / 32), ty: Math.trunc(tee.pos.y / 32) };

    const reply = this.startNav([this.followGoal(goal, hit.name)], navOpts, false);
    const tick = this.world.tick;
    this.follow = {
      id: hit.id,
      name: hit.name,
      tx: goal.tx,
      ty: goal.ty,
      routedTick: tick,
      seenTick: tick,
      startTick: tick,
      best: vdistance(self.pos, tee.pos),
      bestTick: tick,
      fails: 0,
      blockedAt: -1,
      deaths: 0,
      selfDeaths: 0,
      last: { x: tee.pos.x, y: tee.pos.y },
      waiting: false,
      navOpts,
    };
    return `${reply}, following them as they move; ${this.afterArrival(hit.id, hit.name)}`;
  }

  private afterArrival(id: number, name: string): string {
    const back = this.navReturnMode;
    if (back !== "fight") return `nobody is touched on the way, and it goes back to ${back} there, which fights nobody`;
    const card = this.client?.SnapshotUnpacker?.AllObjClientInfo?.find((c) => c.id === id);
    const nameKey = (card?.name ?? name).trim().toLowerCase();
    const clanKey = (card?.clan ?? "").trim().toLowerCase();
    if (this.onList("friend", nameKey, id) || this.clanFriend(clanKey, id)) return `${name} is a friend, never touched on the way or after`;
    if (this.onList("ignore", nameKey, id)) return `${name} is ignored, never touched on the way or after`;
    if (this.onList("war", nameKey, id) || listed(this.relations.clanWar, clanKey)) return `not touched on the way; after arriving ${name} is fought, being on the war list`;
    const tee = this.world.getTee(id);
    if (tee !== undefined && this.afk(tee)) return `not touched on the way, nor after while ${name} is away from the keyboard`;
    return `not touched on the way; after arriving it is back to fight, and ${name} is a target there like anybody else who is playing`;
  }

  private followTile(pos: Vec2): { tx: number; ty: number } | null {
    const col = this.world.collision;
    const cx = Math.trunc(pos.x / 32);
    const cy = Math.trunc(pos.y / 32);
    const free = (tx: number, ty: number): boolean => {
      if (tx < 0 || ty < 0 || tx >= col.width || ty >= col.height) return false;
      const px = tx * 32 + 16;
      const py = ty * 32 + 16;
      return !col.isSolid(px, py) && !col.isAnyFreeze(px, py) && !col.isDeath(px, py);
    };
    let best: { tx: number; ty: number } | null = null;
    let bestD = Infinity;
    for (let oy = -FOLLOW_GOAL_TILES; oy <= FOLLOW_GOAL_TILES; oy++) {
      for (let ox = -FOLLOW_GOAL_TILES; ox <= FOLLOW_GOAL_TILES; ox++) {
        const d = ox * ox + oy * oy + (col.isSolid((cx + ox) * 32 + 16, (cy + oy + 1) * 32 + 16) ? 0 : 5);
        if (d < bestD && free(cx + ox, cy + oy)) {
          bestD = d;
          best = { tx: cx + ox, ty: cy + oy };
        }
      }
    }
    return best;
  }

  private followGoal(tile: { tx: number; ty: number }, name: string): NavGoal {
    return { tx: tile.tx, ty: tile.ty, label: `${name} at (${tile.tx},${tile.ty})`, tele: null };
  }

  private followProgress(self: TeeState | null): string {
    const f = this.follow;
    if (f === null || this.nav === null) return "not going anywhere";
    if (f.waiting) return `waiting for ${f.name}: no tee on the map for ${((this.world.tick - f.seenTick) / 50).toFixed(1)}s`;
    return `following ${f.name}: ${this.nav.progress(self)}`;
  }

  private steerFollow(self: TeeState): "go" | "wait" | "over" {
    const f = this.follow;
    const nav = this.nav;
    if (f === null || nav === null) return "go";
    const tick = this.world.tick;
    const end = (why: string): "over" => {
      const back = this.navReturnMode;
      this.endNav();
      this.emit("event", t("goto: {why} -- обратно в режим {back}", { why, back }));
      return "over";
    };

    if (tick < f.startTick) {
      f.startTick = f.routedTick = f.seenTick = f.bestTick = tick;
      if (f.blockedAt >= 0) f.blockedAt = tick;
    }
    if (tick - f.startTick > FOLLOW_MAX_TICKS) return end(`gave up on ${f.name} after ${FOLLOW_MAX_TICKS / 50}s of walking`);
    if (f.selfDeaths >= FOLLOW_MAX_DEATHS) return end(`died ${f.selfDeaths} times on the way to ${f.name}; giving up`);
    if (f.deaths >= FOLLOW_MAX_DEATHS) return end(`${f.name} died ${f.deaths} times before it got to them; giving up`);

    const card = this.client?.SnapshotUnpacker?.AllObjClientInfo?.find((c) => c.id === f.id);
    if (card === undefined || foldName(this.localCard(card).name ?? "") !== foldName(f.name)) return end(`${f.name} left the server`);
    const tee = this.world.getTee(f.id);
    const away = this.world.notPlaying(f.id);
    if (tee === undefined || !tee.alive || away) {
      if (tick - f.seenTick > FOLLOW_LOST_TICKS) return end(`${f.name} is not in the game (${away ? "spectating or paused" : "no tee on the map"})`);
      f.waiting = true;
      return "wait";
    }
    f.waiting = false;
    const jumped = f.last !== null && vdistance(f.last, tee.pos) > FOLLOW_JUMP_PX;
    f.seenTick = tick;
    f.last = { x: tee.pos.x, y: tee.pos.y };
    const d = vdistance(self.pos, tee.pos);
    if (d <= FOLLOW_ARRIVED_PX && !self.frozen) {
      const said = this.afterArrival(f.id, f.name);
      return end(`arrived at ${f.name}; ${said}`);
    }
    if (d < f.best - 32) {
      f.best = d;
      f.bestTick = tick;
      f.fails = 0;
    } else if (tick - f.bestTick > FOLLOW_STALL_TICKS) {
      return end(`no closer to ${f.name} in ${FOLLOW_STALL_TICKS / 50}s; giving up`);
    }
    const goal = this.followTile(tee.pos);
    const moved = goal !== null && Math.hypot(goal.tx - f.tx, goal.ty - f.ty) * 32 >= PATH_MOVED_PX;
    let reroute = false;
    if (nav.phase === "blocked") {

      if (f.blockedAt < 0) {
        f.blockedAt = tick;
        f.fails++;
        if (f.fails >= FOLLOW_MAX_FAILS) return end(`no way to ${f.name} from here: ${nav.outcome}`);
        this.emit("event", t("goto: пути к {name} пока нет ({outcome}); пробует снова, пока он двигается", { name: f.name, outcome: nav.outcome }));
      }
      if (!(goal !== null && (goal.tx !== f.tx || goal.ty !== f.ty)) && tick - f.blockedAt < FOLLOW_RETRY_TICKS) return "wait";
      reroute = true;
    } else if (nav.phase === "arrived" && !jumped && goal !== null && goal.tx === f.tx && goal.ty === f.ty) {

      return end(`as near ${f.name} as it gets without the freeze; ${this.afterArrival(f.id, f.name)}`);
    } else if (nav.phase === "arrived" || jumped) {

      reroute = true;
    } else if (moved && tick - f.routedTick >= PATH_REFRESH_TICKS) {
      reroute = true;
    }
    if (reroute && goal !== null) {
      this.nav = new Navigator(this.world.collision, [this.followGoal(goal, f.name)], this.navOptsFor(f.navOpts, false));
      f.tx = goal.tx;
      f.ty = goal.ty;
      f.routedTick = tick;
      f.blockedAt = -1;
    }

    return this.nav === null || this.nav.done ? "wait" : "go";
  }

  private startNav(goals: NavGoal[], navOpts: { throughFreeze?: boolean; crossings?: readonly Crossing[] } = {}, askWalks = true): string {
    if (this.nav !== null) this.emit("event", t("goto: заменён новой целью"));

    if (this.mode !== "goto") this.navReturnMode = this.mode;

    this.seekingGame = false;

    this.follow = null;
    this.wbWalk = false;
    this.nav = new Navigator(this.world.collision, goals, this.navOptsFor(navOpts, askWalks));
    this.navArgs = { goals, navOpts };
    this.mode = "goto";
    this.acting = true;
    this.targetId = -1;
    const rest = goals.length > 1 ? `, then ${goals.length - 1} more candidate${goals.length > 2 ? "s" : ""} if it is not a doorway` : "";
    return `goto: ${goals[0].label}${rest}`;
  }

  private navOptsFor(navOpts: { throughFreeze?: boolean; crossings?: readonly Crossing[] }, askWalks = true): { throughFreeze?: boolean; crossings?: readonly Crossing[]; allowKill: () => boolean; mapName: string; pathfind: boolean | "table" | "all"; askWalks: boolean } {
    const allowKill = (): boolean => !this.duelNow();

    const mode = this.pathfindMode;
    const named = { ...navOpts, allowKill, askWalks, mapName: this.mapName(), pathfind: mode === "on" ? true : mode === "table" ? ("table" as const) : mode === "all" ? ("all" as const) : false };
    if (named.crossings !== undefined || this.wbDef === null) return named;
    return { ...named, crossings: this.wbDef.crossings };
  }

  private lastPlanMs = -Infinity;
  private fighting(): boolean {
    return Date.now() - this.lastPlanMs < FIGHT_QUIET_MS;
  }

  private libBuilder: LibraryBuilder | null = null;

  private libSpareCores = availableParallelism() > 2;
  private libThrottle(fighting: boolean): void {
    if (this.goresHost !== null) {
      this.goresThrottle(fighting);
      this.goresLive();
    }
    const b = this.libBuilder;
    if (b === null) return;

    b.setDuty(fighting ? FIGHT_DUTY_PERCENT : DUTY_PERCENT);

    b.setPaused(this.lowCpu || this.duelNow() || (fighting && (!this.libSpareCores || this.lag.hint)));
  }

  private startAutoLibrary(): void {
    const def = this.wbDef;
    if (this.cfg.autoLibrary === false || this.cfg.routesDir === undefined || !this.walkerMode || !this.collisionReady) {
      this.libBuilder?.cancel();
      return;
    }
    this.libBuilder ??= new LibraryBuilder({
      log: (msg) => this.emit("event", msg),
      changed: () => {},
      save: (force) => this.saveRoutes(force === true),
      verdicts: () => this.prepareBuiltWalks(),
    });
    this.libThrottle(this.fighting());
    this.libBuilder.start(this.mapName(), this.world.collision, def);
  }

  private pathsText(): string {
    const st = this.libBuilder?.status();
    return st === undefined || st.state === "off" ? "" : `; ${st.text}`;
  }

  private forwardWalkAsks(nav: Navigator): void {
    const builder = this.libBuilder;
    if (builder === null) return;
    for (const ask of nav.takeWalkAsks()) builder.ask(ask.from, ask.goal);
  }

  private prepareBuiltWalks(): void {
    const def = this.wbDef;
    if (!this.collisionReady || !this.walkerMode) return;
    const col = this.world.collision;
    prepareWalks(this.mapName(), col, [...(def === null ? [] : wbSides(def).flatMap((s) => sideDef(def, s).spots)), ...autoSpotsUsed(this.mapName(), col)], def?.crossings ?? []);
  }

  private routesFile(map: string): string {
    return join(this.cfg.routesDir ?? "", `${map.replace(/[^A-Za-z0-9._-]+/g, "_")}.json`);
  }

  private routesMap: string | null = null;

  private saveRoutes(force = false): void {
    const map = this.routesMap;
    if (this.cfg.routesDir === undefined || map === null || !userLibraryDirty(map)) return;
    if (!force && this.world.tick - this.routesSavedTick < 30 * 50) return;
    this.routesSavedTick = this.world.tick;
    saveUserLibrary(this.routesFile(map), map);
  }
  private routesSavedTick = -1e9;

  private endNav(): void {
    this.saveRoutes();
    this.nav = null;
    this.follow = null;
    this.rescueId = -1;
    this.seekingGame = false;
    this.wbWalk = false;
    this.mode = this.navReturnMode;
    this.acting = this.mode !== "hold";
    if (this.mode !== "fight") this.targetId = -1;
  }

  private cancelNav(why: string): string {
    this.nav?.cancel(why);
    const back = this.navReturnMode;
    this.endNav();
    return `goto: ${why}, back to ${back}`;
  }

  private dropNav(by: string): string {

    if (this.nav === null && this.wbFoe !== null && this.wbFoe.walk.kind !== "wb") {
      this.wbFoe = null;
      return `goto: dropped by ${by}. `;
    }
    if (this.nav === null) return "";
    this.nav.cancel(`dropped by ${by}`);
    this.nav = null;
    this.follow = null;
    this.rescueId = -1;
    this.wbWalk = false;
    return `goto: dropped by ${by}. `;
  }

  private driveNav(client: TwClient, self: TeeState): void {
    if (this.nav === null) return;

    if (this.world.collision !== this.nav.collision) {
      this.emit("event", t("goto: карта сменилась по дороге, отказ"));
      this.endNav();
      this.idle();
      return;
    }
    const following = this.follow !== null;
    if (following && this.steerFollow(self) !== "go") {
      this.idle();
      return;
    }

    const nav = this.nav;
    if (nav === null) return;
    nav.crossBudgetMs = this.navBudgetMs;

    const lagNow = this.lag.summary();
    nav.starved = lagNow.skipped >= 2 || lagNow.hint;
    const want = nav.step(
      self,
      this.world.tick,
      this.world.allTees().filter((t) => t.id !== self.id && t.alive),
      this.lagTicks(),
    );

    this.forwardWalkAsks(nav);

    const input = nav.crossing || nav.plannedFreeze ? want : this.guard(self, want);

    if (input !== want) nav.vetoed();

    for (const note of nav.takeNotes()) {
      if (following) this.log(`goto: ${note}`);
      else this.emit("event", `goto: ${note}`);
      if (/; trying again from the spawn$|^no way through /.test(note)) this.clipCrossFail(note);
    }

    if (nav.takeKill()) {
      if (this.duelHoldsKill()) {

      } else if (this.world.tick - this.lastKillTick >= KILL_COOLDOWN_TICKS) {
        this.lastKillTick = this.world.tick;
        this.routeKillTick = this.world.tick;
        this.stats.selfKills++;
        this.emit("event", t("goto: путь туда начинается с респауна -> /kill"));

        this.sendKill(client);
      } else {
        this.emit("event", t("goto: путь туда начинается с респауна, но /kill на паузе"));
      }
    }
    this.applyInput(client, input, self.activeWeapon, "nav", input !== want);

    if (nav.done && !following) {
      const back = this.navReturnMode;
      this.endNav();
      this.emit("event", back === "hold" ? t("goto: ждёт на месте") : t("goto: обратно в режим {back}", { back }));
    }
  }

  raceAllowed(): boolean {
    return this.cfg.race ?? RACE_TEST_ENV;
  }

  private raceCommand(on: boolean): string {
    if (!on) {
      if (!this.raceOn) return "race: off";
      this.raceOn = false;
      this.race = null;
      return "race: off -- plays as usual";
    }
    if (!this.raceAllowed()) return "race: a test feature, switched off (start the bot with DDNET_AI_RACE=1 to try it)";
    const known = this.collisionReady ? isRaceMap(this.world.collision) : null;

    const gone = this.goresOn ? `${this.goresCommand(false)}; ` : "";
    const gave = (this.nav !== null ? `${this.cancelNav("race on")}; ` : "") + gone;
    if (this.trek !== null) this.endTrek();

    if (this.duelMode === "on") this.duelMode = "auto";
    this.targetId = -1;
    this.mode = "fight";
    this.acting = true;
    this.raceOn = true;
    this.race = null;
    this.raceNoMapSaid = false;
    this.raceGaveUpSaid = false;
    const what = known === false ? "but this map has no finish line: it waits (!style default to play as usual)" : known === null ? "it starts once the map is loaded" : "it runs from the spawn through the start line to the finish and fights nobody (a test feature)";
    return `${gave}race: on -- ${what}`;
  }

  private driveRace(client: TwClient, self: TeeState): void {
    const col = this.world.collision;
    if (this.race === null || this.race.col !== col) {
      this.race = null;
      if (!isRaceMap(col)) {
        if (!this.raceNoMapSaid) {
          this.raceNoMapSaid = true;
          this.emit("event", t("гонка: на этой карте нет финиша, бот ждёт (!style default, чтобы играть как обычно)"));
        }
        this.idle();
        return;
      }

      this.race = new RaceDriver(col, { killCooldownTicks: KILL_COOLDOWN_TICKS });
      this.raceNoMapSaid = false;
      this.raceGaveUpSaid = false;
      this.emit("event", t("гонка: бежит от старта к финишу"));
    }
    const race = this.race;
    const was = race.phase;
    race.noteKill(this.lastKillTick);
    const r = race.step(self, this.world.tick, this.lagTicks());
    if (race.gaveUp && !this.raceGaveUpSaid) {
      this.raceGaveUpSaid = true;
      this.emit("event", t("гонка: нет пути, бот ждёт"));
    }
    for (const n of race.takeNotes()) this.log(`race: ${n}`);
    if (was !== "done" && race.phase === "done") this.emit("event", t("гонка: финиш за {s} с", { s: (race.clock.time / 50).toFixed(2) }));
    if (r.kill && this.world.tick - this.lastKillTick >= KILL_COOLDOWN_TICKS && this.sendKill(client)) {
      this.lastKillTick = this.world.tick;
      this.stats.selfKills++;
    }
    this.applyInput(client, r.input, self.activeWeapon, "nav");
  }

  private goresWord(): string {
    return this.ddraceOn ? "ddrace" : "gores";
  }

  private styled(line: string): string {
    return this.ddraceOn ? line.replace(/^(горес|gores)(?=[: ])/, "ddrace") : line;
  }

  goresAllowed(): boolean {
    return this.cfg.gores ?? !GORES_OFF_ENV;
  }

  private goresMapHint(col: Collision): boolean {

    if (this.clockRefusal(col, false) !== null) return false;
    if (this.goresSrc !== null && this.goresSrc.col === col) return this.goresSrc.source !== null;
    const h = this.goresHint;
    if (h !== null && h.col === col) return h.has === true;
    this.stopGoresHint();
    const key = mapKeyOf(col, null);
    const known = this.goresHintKnown;
    if (known !== null && known.key === key) {
      this.goresHint = { col, has: known.has, worker: null };
      return known.has;
    }
    const hint: { col: Collision; has: boolean | null; worker: Worker | null } = { col, has: null, worker: null };
    this.goresHint = hint;
    try {
      const w = new Worker(new URL("./goresHintThread.ts", import.meta.url), { workerData: col.snapshot(), resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 48 } });
      w.unref();
      hint.worker = w;
      w.once("message", (m: unknown) => {
        if (this.goresHint === hint) hint.has = m === true;
        this.goresHintKnown = { key, has: m === true };
        hint.worker = null;
        void w.terminate();
      });
      w.once("error", () => {
        if (this.goresHint === hint) hint.has = false;
        hint.worker = null;
      });
    } catch {
      hint.has = false;
    }
    return false;
  }

  private stopGoresHint(): void {
    const w = this.goresHint?.worker;
    if (w !== undefined && w !== null) void w.terminate();
    this.goresHint = null;
  }

  private goresSourceOf(col: Collision): CourseSource | null {
    if (this.goresSrc === null || this.goresSrc.col !== col) this.goresSrc = { col, source: goresSource(col), float: float32 };
    else if (float32 && !this.goresSrc.float) {
      const src = this.goresSrc.source;
      this.goresSrc = { col, source: src === null ? null : withSpawnRebuilt(col, src), float: true };
    }
    return this.goresSrc.source;
  }

  ddraceAllowed(): boolean {
    return this.cfg.ddrace ?? DDRACE_TEST_ENV;
  }

  private soloRace(): boolean {
    return this.soloSwitch() && !this.duoFirst();
  }

  private soloSwitch(): boolean {
    return this.cfg.second !== true && (this.cfg.soloRace ?? SOLO_RACE_ENV);
  }

  private raceStyleAllowed(): boolean {
    return this.ddraceAllowed() || this.soloSwitch();
  }

  private duoFirst(): boolean {
    if (!this.ddraceAllowed() || this.partnerName === "" || !this.collisionReady) return false;
    return this.duoRouteThere(this.world.collision);
  }

  private duoRouteOf: { col: Collision; there: boolean } | null = null;
  private duoRouteThere(col: Collision): boolean {
    if (this.duoRouteOf?.col !== col) {
      const dir = this.goresDir();
      const there = dir !== null && clockworkRefusal(col) === null && rulesRefusal(col, "duo") === null && (this.shippedDuoFile(col) || existsSync(join(dir, `${mapKeyOf(col, null, "duo")}.json`)));
      this.duoRouteOf = { col, there };
    }
    return this.duoRouteOf.there;
  }

  private shippedDuoFile(col: Collision): boolean {
    return existsSync(join(SHIPPED_DUO_DIR, `${mapKeyOf(col, null, "duo")}.json`));
  }

  private soloTeamWhy: { col: Collision; duo: boolean; why: string | null } | null = null;
  private soloTeamRefusal(col: Collision): string | null {
    if (col.svTeam !== 2) return null;

    const duo = this.ddraceAllowed();
    if (this.soloTeamWhy?.col !== col || this.soloTeamWhy.duo !== duo) {
      const why = t("ddrace: эта карта требует команду минимум из двух (sv_team 2): один бот здесь не стартует, соло-рейс для неё не подходит");
      const more = duo ? t("для неё есть готовый маршрут на двоих: включи второго бота") : t("для неё есть готовый маршрут на двоих: включи «Рейс с дамми (бета)» и второго бота");
      this.soloTeamWhy = { col, duo, why: this.shippedDuoFile(col) ? `${why}; ${more}` : why };
    }
    return this.soloTeamWhy.why;
  }

  private soloClockSaid: { col: Collision; live: boolean } | null = null;
  private soloClockNote(col: Collision): void {
    const live = this.clockRunLive(col);
    if ((this.soloClockSaid?.col === col && this.soloClockSaid.live === live) || clockworkRefusal(col) === null) return;
    this.soloClockSaid = { col, live };
    const unported = unportedOf(col);
    if (!this.liveClockOn()) {
      const c = clockworkOf(col);
      const what =
        unported.size > 0
          ? t("ddrace: на карте есть {what}: их нет в симуляторе, бот ищет маршрут без них, и там, где они мешают, бег может сорваться", { what: [...unported.keys()].map(unportedKind).join(", ") })
          : (c?.draggers.length ?? 0) > 0
            ? t("ddrace: драггеры этой карты выбирают, кого тянуть, по часам сервера: бот ищет маршрут, но у них бег может сорваться")
            : (c?.guns.length ?? 0) > 0
              ? t("ddrace: плазменные турели этой карты стреляют по часам сервера: бот ищет маршрут, но у них бег может сорваться")
              : (c?.bullets.length ?? 0) === 0 && (c?.lights.every((l) => l.steady) ?? true)
                ? t("ddrace: предметы этой карты ездят по часам сервера: бот ищет маршрут, но там бег может сорваться")
                : t("ddrace: лазеры или пули этой карты идут по часам сервера: бот ищет маршрут, но у них бег может сорваться");
      this.emit("event", what);
      return;
    }
    const kinds = clockKinds(col).join(", ");
    if (live) {
      this.emit("event", t("ddrace: на этой карте по часам сервера идут {kinds}: бот сверил часы, ищет и бежит маршрут по ним, каждый забег ждёт на старте нужного такта часов", { kinds }));
      return;
    }
    if (unported.size > 0) {
      const what = [...unported.keys()].map(unportedKind).join(", ");
      this.emit(
        "event",
        kinds === ""
          ? t("ddrace: на карте есть {what}: их нет в симуляторе, бот ищет маршрут без них, и там, где они мешают, бег может сорваться", { what })
          : t("ddrace: на карте есть {what}: их нет в симуляторе; ещё по часам сервера идут {kinds}: бот ищет маршрут без всего этого, и там, где оно мешает, бег может сорваться", { what, kinds }),
      );
      return;
    }

    const lc = this.liveClock !== null && this.liveClock.col === col ? this.liveClock : null;
    const why =
      lc !== null && lc.wrongWhy !== null
        ? t(" (часы сервера не помогли: {why})", { why: this.clockWrongText(lc.wrongWhy) })
        : clockPeriodOf(col).kind !== "periodic"
          ? t(" (часы сервера здесь не помогают: ход этих вещей не повторяется, маршрут годился бы только на один тик)")
          : "";
    this.emit("event", t("ddrace: на этой карте по часам сервера идут {kinds}: бот ищет маршрут без них, и там, где они мешают, бег может сорваться", { kinds }) + why);
  }

  private soloRaceFlip(flip: () => void, state: () => string): string {
    const was = this.soloRace();
    flip();
    const ended = this.goresOn && this.ddraceOn && (!this.raceStyleAllowed() || this.soloRace() !== was) ? `${this.goresCommand(false)}; ` : "";
    if (!this.raceStyleAllowed() || this.soloRace() !== was) this.stopDdraceHint();
    return `${ended}${state()}`;
  }

  private soloRun(): boolean {
    return this.ddraceOn && this.soloRace();
  }

  private readonly lifeClock = new RaceClock();
  private lifeClockAt: { x: number; y: number } | null = null;
  private lifeClockWatched = false;

  private noteLifeClock(self: TeeState): void {
    if (!this.soloSwitch() || !this.collisionReady) {
      this.lifeClockWatched = false;
      return;
    }
    const prev = this.lifeClockAt;
    const jumped = prev === null || Math.hypot(self.pos.x - prev.x, self.pos.y - prev.y) > 160;
    this.lifeClock.observe(this.world.collision, jumped ? self.pos : prev, self.pos, this.world.tick);
    this.lifeClockAt = { x: self.pos.x, y: self.pos.y };
  }

  private lifeRaceStarted(): boolean {
    return !this.lifeClockWatched || this.lifeClock.state === "started";
  }

  private ddraceAnswer(col: Collision): RaceHint | null {

    const refused = this.soloRace() ? null : this.clockRefusal(col, false);
    if (refused !== null) return { has: false, why: refused };

    const solo = this.soloRace();

    const recipe = solo ? this.soloRecipe(col) : null;
    const h = this.ddraceHint;
    if (h !== null && h.col === col && (h.solo === true) === solo) {

      if (h.answer === null && h.worker !== null && Date.now() - h.started > h.maxMs) {
        void h.worker.terminate();
        h.worker = null;
        h.answer = { has: false, why: DDRACE_HINT_TIMEOUT_WHY };
        h.key = "";
      }
      return h.answer;
    }

    const key = solo ? this.soloHintKey(col, recipe) : mapKeyOf(col, null, "race");

    if (h !== null && h.key === key) {
      h.col = col;
      return h.answer;
    }
    this.stopDdraceHint();

    const known = solo ? this.ddraceHintKnownSolo : this.ddraceHintKnown;

    const maxMs = DDRACE_HINT_MAX_MS * (solo ? soloCourseBuilds(col) : 1);
    if (known !== null && (known.key === key || (solo && this.soloAnswerIs(col, known, recipe)))) {
      this.ddraceHint = { col, key, ...(solo ? { solo: true as const } : {}), map: this.mapName(), started: Date.now(), maxMs, answer: known.answer, worker: null };
      return known.answer;
    }
    const hint: { col: Collision; key: string; solo?: true; map: string; started: number; maxMs: number; answer: RaceHint | null; worker: Worker | null } = { col, key, ...(solo ? { solo: true as const } : {}), map: this.mapName(), started: Date.now(), maxMs, answer: null, worker: null };
    this.ddraceHint = hint;
    const done = (answer: RaceHint): void => {
      hint.worker = null;

      if (this.ddraceHint !== hint || hint.answer !== null) return;
      hint.answer = answer;
      if (solo) this.ddraceHintKnownSolo = { key, answer };
      else this.ddraceHintKnown = { key, answer };
    };
    try {
      const w = new Worker(new URL("./goresHintThread.ts", import.meta.url), { workerData: { kind: "race", snapshot: col.snapshot(), ...(solo ? { solo: true as const } : {}), ...(recipe !== null ? { flags: recipe.flags, ...(recipe.whole ? { whole: true as const } : {}) } : {}) } satisfies HintInit, resourceLimits: { maxOldGenerationSizeMb: DDRACE_HINT_HEAP_MB, maxYoungGenerationSizeMb: DDRACE_HINT_YOUNG_MB } });
      w.unref();
      hint.worker = w;
      w.once("message", (m: unknown) => {
        done(raceHintOf(m));
        void w.terminate();
      });

      w.once("error", (e: unknown) => {
        if (this.ddraceHint === hint) hint.answer = { has: false, why: e instanceof Error ? e.message : String(e) };

        hint.key = "";
        hint.worker = null;
      });
    } catch (e) {
      hint.answer = { has: false, why: e instanceof Error ? e.message : String(e) };
    }
    return null;
  }

  private soloHintKey(col: Collision, recipe: SoloRecipe | null): string {
    return `${mapKeyOf(col, null, "race")}|solo${recipe !== null ? `|recipe ${recipe.whole ? "whole" : "tiles"} ${recipeKey(recipe.flags)}` : ""}`;
  }

  private soloAnswerIs(col: Collision, known: { key: string; answer: RaceHint }, recipe: SoloRecipe | null): boolean {
    if (recipe === null || !recipe.whole || !known.answer.has || !known.key.startsWith(`${mapKeyOf(col, null, "race")}|solo`)) return false;
    const made = known.answer.course.course.recipe;
    return made !== undefined && recipeKey(made) === recipeKey(recipe.flags);
  }

  private soloRecipeKept: { col: Collision; recipe: SoloRecipe | null } | null = null;
  private soloRecipe(col: Collision): SoloRecipe | null {
    if (this.soloRecipeKept === null || this.soloRecipeKept.col !== col) {
      const dir = this.goresDir();
      this.soloFilesRead.clear();
      const recipe = soloRecipeOf([dir === null ? null : this.readKept(dir, soloKeyOf(col)), this.readKept(this.shippedSoloDir, mapKeyOf(col, null, "race"))], col.width * col.height, (s) => soloFileUnfit(s, col));
      const sets = recipe?.flags.touch?.length ?? 0;
      if (sets > 0) this.log(`solo race: the route of this map carries its course's recipe (${sets} touched ${sets === 1 ? "set" : "sets"}): the course is made with it`);
      this.soloRecipeKept = { col, recipe };
    }
    return this.soloRecipeKept.recipe;
  }

  private readonly soloFilesRead = new Map<string, { stamp: string; sol: MapSolution }>();
  private readKept(dir: string, key: string): MapSolution | null {
    const stamp = solutionStamp(dir, key);
    const sol = loadSolution(dir, key);
    if (stamp !== null && sol !== null) this.soloFilesRead.set(`${dir}\0${key}`, { stamp, sol });
    return sol;
  }
  private readRoute(dir: string, key: string): MapSolution | null {
    const at = `${dir}\0${key}`;
    const kept = this.soloFilesRead.get(at);
    if (kept !== undefined) {
      this.soloFilesRead.delete(at);
      if (solutionStamp(dir, key) === kept.stamp) return kept.sol;
    }
    return loadSolution(dir, key);
  }

  private soloTourOn(): boolean {
    return this.cfg.soloTour ?? SOLO_TOUR_ENV;
  }

  private soloStartOn(): boolean {
    return this.cfg.soloStart ?? SOLO_START_ENV;
  }

  private soloCourseTaken(host: GoresSolveHost, moved: { course: RaceCourse; said: string }): boolean {
    if (!this.collisionReady || !this.soloRun()) return false;
    const col = this.world.collision;
    const course = moved.course.course;
    if (course.width !== col.width || course.height !== col.height || host.key !== soloKeyOf(col)) return false;
    const recipe: SoloRecipe | null = course.recipe !== undefined ? { flags: course.recipe, whole: true } : null;
    const key = this.soloHintKey(col, recipe);
    const answer: RaceHint = { has: true, course: moved.course };
    this.stopDdraceHint();
    this.ddraceHint = { col, key, solo: true, map: this.mapName(), started: Date.now(), maxMs: 0, answer, worker: null };
    this.ddraceHintKnownSolo = { key, answer };
    this.soloRecipeKept = { col, recipe };
    this.ddraceSrc = null;
    this.log(`solo race: the search goes on on another course of this map (${moved.said}): the bot plays on that course from here`);
    return true;
  }

  private stopDdraceHint(): void {
    const w = this.ddraceHint?.worker;
    if (w !== undefined && w !== null) void w.terminate();
    this.ddraceHint = null;
  }

  private ddracePanelOf(): DdracePanel {
    const second = this.cfg.second === true;
    const none = { ddraceMap: false, ddraceBuilding: false, ddraceMate: false, ddraceAsk: false, ddraceSecond: second, ddraceRisky: false };
    if (!this.raceStyleAllowed()) return none;

    const mate = this.partnerOnServer() >= 0 || this.soloRace();
    if (!this.collisionReady) return { ...none, ddraceMate: mate };
    const col = this.world.collision;

    const risky = (a: RaceHint | null): boolean => a !== null && a.has && this.courseRisk(a.course.course) !== null && !this.duoSure(col);

    if ((!second || this.ddraceOn) && this.shippedDuoThere(col)) return { ...none, ddraceMap: true, ddraceMate: mate };
    if (!this.ddraceOn && (second || this.lowCpu || this.cfg.raceHintAsk === true)) {

      const h = this.ddraceHint;
      if (!second && h !== null && h.col === col && (h.solo === true) === this.soloRace()) return { ...none, ddraceMap: h.answer !== null && h.answer.has, ddraceBuilding: h.answer === null, ddraceMate: mate, ddraceRisky: risky(h.answer) };

      if (!second && this.soloRace() && this.soloSure(col)) return { ...none, ddraceMap: true, ddraceMate: mate };
      return { ...none, ddraceMate: mate, ddraceAsk: !second };
    }
    const a = this.ddraceAnswer(col);
    return { ...none, ddraceMap: a !== null && a.has, ddraceBuilding: a === null, ddraceMate: mate, ddraceRisky: risky(a) };
  }

  private ddracePanel(): DdracePanel & { ddraceSolo?: boolean; ddraceTeamMap?: boolean } {
    if (!this.soloSwitch()) return this.ddracePanelOf();
    const solo = this.soloRace();
    if (solo && this.collisionReady && this.soloTeamRefusal(this.world.collision) !== null) return { ddraceMap: false, ddraceBuilding: false, ddraceMate: true, ddraceAsk: false, ddraceSecond: false, ddraceRisky: false, ddraceSolo: true, ddraceTeamMap: true };
    const p = this.ddracePanelOf();

    return { ...p, ddraceSolo: solo, ...(solo && p.ddraceRisky && this.collisionReady && this.soloSure(this.world.collision) ? { ddraceRisky: false } : {}) };
  }

  private soloSure(col: Collision): boolean {
    if (this.gores !== null && this.gores.col === col && this.gores.solution?.complete === true) return true;
    if (this.shippedSoloFileOf?.col !== col) this.shippedSoloFileOf = { col, there: existsSync(join(this.shippedSoloDir, `${mapKeyOf(col, null, "race")}.json`)) };
    return this.shippedSoloFileOf.there;
  }
  private shippedSoloFileOf: { col: Collision; there: boolean } | null = null;

  private shippedSoloDir = SHIPPED_SOLO_DIR;

  private shippedSoloKept: { key: string; hash: string; sol: MapSolution | null } | null = null;
  private shippedSoloOf(col: Collision, source: CourseSource, key: string): MapSolution | null {
    const hash = raceCourseHash(source.course);
    if (this.shippedSoloKept === null || this.shippedSoloKept.key !== key || this.shippedSoloKept.hash !== hash) {
      const r = shippedSoloRoute(col, source, key, this.shippedSoloDir, (d, k) => this.readRoute(d, k));
      if (r !== null && "why" in r) this.log(`solo race: the shipped route of this map is not taken (${r.why})`);
      this.shippedSoloKept = { key, hash, sol: r !== null && "sol" in r ? r.sol : null };
    }
    return this.shippedSoloKept.sol;
  }

  private courseRisk(course: { loose?: true; struck?: number[] }): "struck" | "loose" | null {
    return course.struck !== undefined && course.struck.length > 0 ? "struck" : course.loose === true ? "loose" : null;
  }

  private ddraceRiskNote(source: CourseSource): void {
    if (this.ddraceRiskSaid) return;
    const risk = this.courseRisk(source.course);
    if (risk === null) return;
    this.ddraceRiskSaid = true;
    this.emit("event", risk === "struck" ? t("ddrace: надёжной трассы нет: путь идёт через {n} мест(а), которые один ти по расчёту не проходит, маршрут может не найтись", { n: source.course.struck?.length ?? 0 }) : t("ddrace: трасса нестрогая: через фриз, проходимость которого не проверена до конца"));
  }

  get ddraceActive(): boolean {
    return this.ddraceOn && !this.soloRace();
  }

  private ddraceSourceOf(col: Collision): CourseSource | null {
    const a = this.ddraceAnswer(col);
    if (a === null || !a.has) return null;

    const soloNow = this.soloRace();
    if (this.ddraceSrc === null || this.ddraceSrc.col !== col || (float32 && !this.ddraceSrc.float) || this.ddraceSrc.solo !== soloNow) {

      const made = raceSourceFrom(col, a.course);
      const noted = made.weapons === true && !soloNow;
      this.ddraceSrc = { col, source: noted ? { ...made, weapons: undefined } : made, float: float32, solo: soloNow };
      if (noted) this.log("ddrace: a grenade or a jetpack lies near the route; not used (two bots on one route: a blast would push the other off it)");
    }
    return this.ddraceSrc.source;
  }

  private liveClockOn(): boolean {
    return this.cfg.liveClock ?? LIVE_CLOCK_ENV;
  }

  private clockEveryOn(): boolean {
    return this.liveClockOn() && (this.cfg.clockEvery ?? CLOCK_EVERY_ENV);
  }

  private liveClockFor(col: Collision): boolean {
    const lc = this.liveClock;
    return lc !== null && lc.col === col && lc.ready;
  }

  private clockRefusal(col: Collision, ready: boolean): string | null {
    const base = clockworkRefusal(col);
    if (base === null) return null;
    if (!this.liveClockOn() || !clockDependent(col) || unportedOf(col).size > 0) return base;
    const lc = this.liveClock !== null && this.liveClock.col === col ? this.liveClock : null;
    if (lc !== null && lc.wrongWhy !== null) return t("горес: часы карты не совпали с сервером ({why}): маршрут здесь не играется", { why: this.clockWrongText(lc.wrongWhy) });
    if (!ready) return null;
    if (lc === null) {
      this.liveClock = new LiveClock(col);

      this.world.clockOn = true;
      this.liveClockSaid = null;
      this.liveClockLogAt = -1;

      if (this.announced > 0 && this.announced < VERSION_DDNET_MULTI_LASER) this.liveClock.refuse({ kind: "protocol", version: this.announced }, `this client announces version ${this.announced}, below ${VERSION_DDNET_MULTI_LASER}: the server sends no laser item it could check`);
    }
    const now = this.liveClock as LiveClock;
    if (now.wrongWhy !== null) return t("горес: часы карты не совпали с сервером ({why}): маршрут здесь не играется", { why: this.clockWrongText(now.wrongWhy) });
    if (!now.ready) return t("горес: часы карты сверяются с сервером: маршрут начнётся сам, как только сверятся");
    return null;
  }

  private sayClockStuck(why: string | null, origin: number, notQuiet = false): void {
    if (why === null) return;
    const key = `${this.mapName()}|${origin}|${notQuiet ? 1 : 0}`;
    if (this.clockStuckSaid === key) return;
    this.clockStuckSaid = key;
    this.log(`live clock: the route is not played: ${why}`);
    this.emit(
      "event",
      this.styled(
        notQuiet
          ? t("горес: начало маршрута не тихое (туда достают лазеры, пули, драггеры или турели, или ти не лежит там спокойно): ждать часов сервера там нельзя, маршрут не играется")
          : t("горес: ни один тик сервера не совпадает с часами маршрута (origin {o}): маршрут не играется", { o: origin }),
      ),
    );
  }

  private clockTeamShared(col: Collision, withMate = false): boolean {
    const clock = clockworkOf(col);
    if (clock === null || (clock.draggers.length === 0 && clock.guns.length === 0) || !this.liveClockFor(col)) return false;
    const self = this.world.getTee(this.ownId);
    if (self !== undefined && ((self.ddnetFlags ?? 0) & CHARACTERFLAG_SOLO) !== 0) return false;
    const mate = withMate ? -2 : this.partnerOnServer();
    const ts = this.teamsState;
    const own = ts !== null && this.ownId >= 0 && this.ownId < ts.length ? ts[this.ownId] : undefined;
    for (const t of this.world.allTees()) {
      if (!t.alive || t.id === this.ownId || t.id === mate || ((t.ddnetFlags ?? 0) & CHARACTERFLAG_SOLO) !== 0) continue;
      if (own === undefined || ts === null || t.id >= ts.length || ts[t.id] === own) return true;
    }
    return false;
  }

  private teamPickOpen(): boolean {
    const self = this.world.getTee(this.ownId);
    if (self !== undefined && ((self.ddnetFlags ?? 0) & CHARACTERFLAG_SOLO) !== 0) return false;
    const ts = this.teamsState;
    const own = ts !== null && this.ownId >= 0 && this.ownId < ts.length ? ts[this.ownId] : undefined;
    if (own !== undefined && own !== 0) return false;
    return (this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).some((c) => c.id !== this.ownId);
  }

  private clockTeamHold(col: Collision, withMate = false): boolean {
    if (!this.clockTeamShared(col, withMate)) return false;
    const tick = this.world.tick;
    const map = this.mapName();
    const held = this.clockTeamHeldAt;
    const text = t("горес: {what} этой карты выбирают цель в команде, а в команде бота есть другие игроки: маршрут ждёт (нужна своя команда, /team, или соло)", { what: pickKinds(col) });
    if (this.clockTeamSaid !== map || held < 0 || tick < held || tick - held > CLOCK_HOLD_REARM_TICKS) {
      this.clockTeamSaid = map;
      this.log("live clock: another player is in this bot's DDRace team on a map whose draggers or plasma turrets pick their tee per team: the route waits");
      this.emit("event", this.styled(text));
    }
    this.clockTeamHeldAt = tick;
    this.clockHold = { text, tick };
    this.idle();
    return true;
  }

  private clockHoldNow(): string | null {
    const h = this.clockHold;
    if (h === null || !this.goresOn) return null;
    const d = this.world.tick - h.tick;
    return d >= 0 && d <= CLOCK_HOLD_SHOW_TICKS ? this.styled(h.text) : null;
  }

  private clockTeamGate(client: TwClient, self: TeeState, col: Collision): boolean {
    const map = this.mapName();
    let team = this.clockTeam;
    if (team === null || this.clockTeamMap !== map) {
      team = new DdraceTeam(0, { solo: true });
      team.configure(col.svTeam, false, map);
      team.setTeams(this.teamsState);
      this.clockTeam = team;
      this.clockTeamMap = map;
      if (team.needed) {
        this.log(`live clock: team mode ${col.svTeam ?? "unknown"}: joining a DDRace team of this bot's own and locking it before the run (the map's draggers or turrets pick their tee per team)`);

        if (this.teamLeave !== null) {
          this.teamLeave = null;
          this.log("team: the team being left is left by joining the bot's own");
        }
      }
    }
    if (!team.needed) {

      for (const n of team.takeNotes()) this.log(`team: ${n}`);
      for (const e of team.takeEvents()) this.clockTeamEvent(e, team.teamNumber);
      return false;
    }
    const tick = this.world.tick;
    const r = team.step({ tick, alive: self.alive, pre: true, ownId: this.ownId, mateId: -1, chatHeld: !this.chatBudget.allows("/lock 1", Date.now(), true) });
    this.teamOut(client, team, r, tick);
    if (!r.hold) return false;
    this.clockHold = { text: t("горес: вхожу в свою команду ({what} этой карты выбирают цель в команде)", { what: pickKinds(col) }), tick };
    this.idle();
    return true;
  }

  private clockTeamEvent(e: TeamEvent, number: number): void {
    if (e === "joined" || e === "locked") this.emit("event", this.styled(t("горес: бот в своей команде {team}: {what} этой карты выбирают цель в команде", { team: number, what: pickKinds(this.world.collision) })));
    else if (e === "gaveUp") this.emit("event", this.styled(t("горес: не удалось войти в свою команду, бот стоит и попробует снова чуть позже")));
    else if (e === "disabled") this.emit("event", this.styled(t("горес: сервер не даёт команд (Teams are disabled): маршрут играется, только пока в команде бота нет других игроков")));
  }

  private liveClockOff(): void {
    const lc = this.liveClock;
    if (lc === null) return;
    this.world.clockOn = false;
    if (lc.wrongWhy !== null) return;
    this.liveClock = null;
    this.liveClockSaid = null;
    this.liveClockLogAt = -1;
    if (!lc.ready) return;
    setClockworkLive(lc.col, false);
    this.planSim = null;
    this.shieldSim = null;
    this.sealSim = null;
    this.pullSim = null;
    this.world.applyDrag(() => undefined);
    this.world.applyPlasma(() => undefined);
    this.log("live clock: the style is off, the map's clock is followed no more");
  }

  private clockWarming(col: Collision): boolean {

    if (this.soloLoopsCol === col && this.ddraceOn && this.soloRace()) return true;
    const lc = this.liveClock;
    return lc !== null && lc.col === col && lc.wrongWhy === null && !lc.ready && clockworkRefusal(col) !== null;
  }

  private soloClockLive(col: Collision): boolean {
    if (!this.liveClockOn() || !clockDependent(col) || unportedOf(col).size > 0 || clockPeriodOf(col).kind !== "periodic") return false;
    const lc = this.liveClock;
    return lc === null || lc.col !== col || lc.wrongWhy === null;
  }

  private soloClockWait(col: Collision): string | null {

    if (this.liveClockOn() && clockDependent(col) && unportedOf(col).size === 0 && !loopsFound(col, this.loopSlice.steps, this.loopSlice.ms)) {
      this.soloLoopsCol = col;
      return t("горес: часы карты просчитываются: маршрут начнётся сам, как только просчитаются");
    }
    this.soloLoopsCol = null;
    if (!this.soloClockLive(col)) return null;
    const r = this.clockRefusal(col, true);
    return r !== null && this.clockWarming(col) ? r : null;
  }

  private clockRunLive(col: Collision): boolean {
    return this.liveClockFor(col) && (!(this.ddraceOn && this.soloRace()) || this.soloClockLive(col));
  }

  private clockWrongText(w: ClockWrong): string {
    if (w.kind === "round") return t("сервер начал новый раунд на тике {tick}", { tick: w.tick });
    if (w.kind === "pause") return t("сервер поставил игру на паузу на тике {tick}", { tick: w.tick });
    if (w.kind === "laser") return t("лазер в ({x}, {y}) не там, где у симулятора (тик {tick})", { x: w.x, y: w.y, tick: w.tick });
    if (w.kind === "dragger") return t("драггер в ({x}, {y}), которого у симулятора там нет (тик {tick})", { x: w.x, y: w.y, tick: w.tick });
    if (w.kind === "protocol") return t("версия клиента {version} слишком старая: сервер не шлёт лазеры", { version: w.version });
    if (w.kind === "turret") return t("плазменная турель в ({x}, {y}), которой у симулятора там нет (тик {tick})", { x: w.x, y: w.y, tick: w.tick });
    if (w.kind === "plasma") return t("плазменный снаряд в ({x}, {y}) не оттуда, откуда его выпустил бы симулятор (тик {tick})", { x: w.x, y: w.y, tick: w.tick });
    if (w.kind === "bullet") return t("пуля безумного дробовика в ({x}, {y}) не там, где у симулятора (тик {tick})", { x: w.x, y: w.y, tick: w.tick });
    if (w.kind === "pickup") return t("предмет в ({x}, {y}) не там, где у симулятора (тик {tick})", { x: w.x, y: w.y, tick: w.tick });
    return t("на карте есть то, чего нет в симуляторе: {what}", { what: w.what });
  }

  private liveClockStep(snap: SnapshotSource): void {
    const lc = this.liveClock;
    const col = this.world.collision;
    if (lc === null || lc.col !== col) return;
    const wasReady = lc.ready;
    const info = (snap as { AllObjGameInfo?: { round_start_tick?: number; game_state_flags?: number; warmup_timer?: number }[] }).AllObjGameInfo?.[0];
    const num = (v: number | undefined): number | undefined => (typeof v === "number" ? v : undefined);
    lc.observe(this.world.tick, num(info?.round_start_tick), this.world.clockLasers, undefined, undefined, { flags: num(info?.game_state_flags), warmup: num(info?.warmup_timer) }, { projectiles: this.world.clockProjectiles, pickups: this.world.clockPickups, tees: this.world.clockTees });
    if (!wasReady && lc.ready) {
      setClockworkLive(col, true);
      this.planSim = null;
      this.shieldSim = null;
      this.sealSim = null;
      this.pullSim = null;
      const p = lc.period;
      this.log(`live clock: following ${this.mapName()} on the server's clock from tick ${lc.tick} (${p.kind === "periodic" ? `alike every ${p.period} ticks from ${p.from}: ${p.what}` : p.kind === "exact" ? `exact: ${p.why}` : p.kind}; the round began at tick ${info?.round_start_tick ?? "?"}; ${lc.checked} beams matched)`);

      const picks = (clockworkOf(col)?.draggers.length ?? 0) + (clockworkOf(col)?.guns.length ?? 0) > 0;
      const what = pickKinds(col);
      if (this.goresOn)
        this.emit(
          "event",
          this.styled(
            picks
              ? t("горес: часы этой карты сверены с часами сервера (тик {tick}): маршруты играются с тика, совпадающего с их часами; {what} считаются по настройкам самой карты, и сервер, настроенный иначе, может сорвать бег", { tick: lc.tick, what })
              : t("горес: часы этой карты сверены с часами сервера (тик {tick}): маршруты играются с тика, совпадающего с их часами", { tick: lc.tick }),
          ),
        );
    }
    if (lc.wrong !== null && this.liveClockSaid !== lc.wrong) {
      this.liveClockSaid = lc.wrong;
      this.log(`live clock: ${lc.wrong} (${lc.checked} beams matched before)`);

      setClockworkLive(col, false);
      this.planSim = null;
      this.shieldSim = null;
      this.sealSim = null;
      this.pullSim = null;
      if (this.goresOn && lc.wrongWhy !== null) this.emit("event", this.styled(t("горес: часы карты не совпали с сервером ({why}): маршрут здесь не играется", { why: this.clockWrongText(lc.wrongWhy) })));
      if ((this.gores !== null && this.gores.col === col) || (this.duo !== null && this.duo.col === col)) {

        const leaving = this.team;
        this.dropGores();
        if (leaving !== null && leaving.beginLeave(this.world.tick)) {
          this.teamLeave = leaving;
          this.log("team: the route is dropped, the server's clock is not the map's: leaving the team");
        }
      }

      this.goresNoMapSaid = true;
    }
    if (lc.ready) {
      this.world.applyDrag((id) => lc.dragFor(id, this.world.tick));

      const ts = this.teamsState;
      const teamOf = (id: number): number | undefined => (ts !== null && id >= 0 && id < ts.length ? ts[id] : undefined);

      this.world.applyPlasma((id) => lc.plasmaFor(id, this.world.tick, (other) => teamOf(id) === undefined || teamOf(other) === undefined || teamOf(id) === teamOf(other)));

      const mate = this.partnerOnServer();
      const own = teamOf(this.ownId);
      const solo = (id: number): boolean => ((this.world.getTee(id)?.ddnetFlags ?? 0) & CHARACTERFLAG_SOLO) !== 0;
      const apart = (id: number): boolean => solo(this.ownId) || solo(id) || (own !== undefined && teamOf(id) !== undefined && teamOf(id) !== own);
      if (this.gores !== null && this.gores.col === col) {
        const beams = lc.foreignBeams([this.ownId], apart);
        const guns = lc.foreignShots([this.ownId], apart);
        if (beams.length > 0 || guns.length > 0) this.gores.foreignBeams(beams, guns);
      }
      if (this.duo !== null && this.duo.col === col) {
        const mine = mate >= 0 ? [this.ownId, mate] : [this.ownId];
        const beams = lc.foreignBeams(mine, apart);
        const guns = lc.foreignShots(mine, apart);
        if (beams.length > 0 || guns.length > 0) this.duo.foreignBeams(beams, guns);
      }
    }

    if (lc.ready && (this.liveClockLogAt < 0 || this.world.tick - this.liveClockLogAt >= LIVE_CLOCK_LOG_TICKS || this.world.tick < this.liveClockLogAt)) {
      this.liveClockLogAt = this.world.tick;
      const pf = lc.plasmaFor(this.ownId, this.world.tick);
      this.log(`live clock: tick ${this.world.tick}, ${lc.checked} beams of the snapshots matched the clockwork${lc.turretsChecked + lc.plasmaChecked > 0 ? `, ${lc.turretsChecked} turrets and ${lc.plasmaChecked} plasma bullets` : ""}${lc.bulletsChecked > 0 ? `, ${lc.bulletsChecked} crazy shotgun bullets` : ""}${lc.pickupsChecked > 0 ? `, ${lc.pickupsChecked} moving pickups` : ""}, the draggers' beams on this tee ${JSON.stringify(lc.dragFor(this.ownId, this.world.tick) ?? [])}${pf === undefined ? "" : `, plasma at it ${pf.shots.length} (turret clocks ${JSON.stringify(pf.clocks)})`}`);
    }
  }

  private liveLookup<T extends { clockBase?: number; clockOut?: boolean }>(col: Collision, kind: "gores" | "race" | "duo", load: (key: string) => T | null, keyOf: () => string = () => mapKeyOf(col, null, kind)): { key: string; sol: T | null } {
    const clock = clockworkOf(col);

    const first = clock?.base ?? 0;

    if (clock === null || !this.clockRunLive(col)) {
      resetClockBase(col);
      const k = keyOf();
      return { key: k, sol: load(k) };
    }
    const p = clockPeriodOf(col);

    const own = liveSolveBase(col);

    const outBase = p.kind === "periodic" && p.from === 0 ? 0 : -1;

    const solo = this.soloRun();
    const bases = [...new Set([own, 0, first, ...this.liveClockBases()])].filter((b) => Number.isInteger(b) && b >= 0 && b <= MAX_CLOCK_BASE && b !== outBase);
    let firstKey: string | null = null;
    for (const b of bases) {
      setClockBase(col, b);
      const key = keyOf();
      firstKey ??= key;
      const sol = load(key);
      if (sol === null) continue;

      if (sol.clockOut === true || (solo && sol.clockOut !== false)) {
        if (!this.liveSkipSaid.has(key)) {
          this.liveSkipSaid.add(key);
          this.log(
            sol.clockOut === true
              ? "live clock: the stored route of this map was searched with the clockwork left out: it is no route of the server's clock and is skipped"
              : "live clock: the stored route of this map does not say it was searched on the clock (the solo race's search without the live clock leaves the clockwork out): it is skipped",
          );
        }
        continue;
      }

      const never = this.neverPlays(col, sol);
      if (never !== null) {
        if (!this.liveSkipSaid.has(key)) {
          this.liveSkipSaid.add(key);

          const then = p.kind === "periodic" && this.cfg.second !== true ? `the route is solved at base ${own}` : "no route is played from it";
          this.log(`live clock: the stored route of this map at clock base ${sol.clockBase ?? 0} is skipped: ${never}; ${then}`);
        }
        continue;
      }
      setClockBase(col, sol.clockBase ?? 0);
      return { key, sol };
    }
    setClockBase(col, own);
    return { key: firstKey ?? keyOf(), sol: null };
  }

  private neverPlays(col: Collision, sol: { clockBase?: number }): string | null {
    const st = (sol as { sections?: { startState?: Float64Array }[] }).sections?.[0]?.startState;
    if (st === undefined) return null;
    const origin = (sol.clockBase ?? 0) + st[FLAT_TICK];
    const p = clockPeriodOf(col);
    if (p.kind === "periodic" && origin < p.from) return `its clock origin ${origin} is before the clockwork's period begins (tick ${p.from}): no server tick is alike it`;
    if (p.kind === "exact" && origin < this.world.tick) return `its clock origin ${origin} is past (the server is at tick ${this.world.tick}) and the clockwork never repeats`;
    return null;
  }

  private liveClockBases(): number[] {
    if (this.cfg.liveClockBases !== undefined) return this.cfg.liveClockBases;
    if (LIVE_CLOCK_BASES_BAD.length > 0 && !this.liveClockBasesSaid) {
      this.liveClockBasesSaid = true;
      this.log(`live clock: DDNET_AI_LIVE_CLOCK_BASES has what is no clock base (a whole number of ticks from 1 to ${MAX_CLOCK_BASE}): ${LIVE_CLOCK_BASES_BAD.join(", ")}, left out`);
    }
    return LIVE_CLOCK_BASES_ENV;
  }

  private styleSourceOf(col: Collision): CourseSource | null {
    return this.ddraceOn ? this.ddraceSourceOf(col) : this.goresSourceOf(col);
  }

  private styleKind(): SourceKind {
    return this.ddraceOn ? "race" : "gores";
  }

  private styleStart(): { kind: SourceKind; course?: RaceCourse; courseHash?: string; weapons?: true; ladder?: true; tour?: true; start?: true; recipe?: SoloRecipe } {

    if (!this.ddraceOn) return this.gores === null ? { kind: "gores" } : { kind: "gores", courseHash: goresCourseHash(this.gores.source.course) };

    const a = this.ddraceHint !== null && (this.ddraceHint.solo === true) === this.soloRace() ? this.ddraceHint.answer : undefined;

    const solo = this.soloRace() ? { weapons: true as const, ladder: true as const, ...(this.soloTourOn() ? { tour: true as const } : {}), ...(this.soloStartOn() ? { start: true as const } : {}) } : {};
    if (a !== undefined && a !== null && a.has) return { kind: "race", course: a.course, ...solo };

    const recipe = this.soloRace() && this.collisionReady ? this.soloRecipe(this.world.collision) : null;
    return { kind: "race", ...solo, ...(recipe !== null ? { recipe } : {}) };
  }

  private startThread(host: GoresSolveHost, col: Collision, key: string, resume: MapSolution | null, partial: { pass: number; sol: MapSolution } | null, from: Pick<MapSolution, "clockBase"> | null): boolean {
    if (this.threadRefusal(col) !== null) return false;
    host.start(col, key, resume, {}, partial, this.threadStart(col, from));
    return true;
  }

  private threadRefusal(col: Collision): string | null {
    if (!this.clockRunLive(col)) return null;
    const p = clockPeriodOf(col);
    return p.kind === "exact" ? p.why : null;
  }

  private threadStart(col: Collision, from: Pick<MapSolution, "clockBase"> | null): { kind: SourceKind; course?: RaceCourse; courseHash?: string; weapons?: true; ladder?: true; tour?: true; start?: true; recipe?: SoloRecipe; clock?: true; clockEvery?: true; clockBase?: number } {
    if (!this.clockRunLive(col)) return this.styleStart();
    const base = from?.clockBase ?? liveSolveBase(col);
    return { ...this.styleStart(), clock: true, clockBase: base, ...(this.clockEveryOn() ? { clockEvery: true as const } : {}) };
  }

  private partnerOnServer(): number {
    if (this.partnerId === -1) return -1;
    for (const c of this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []) if (c.id !== this.ownId && this.isPartnerTee(c.id)) return c.id;
    return -1;
  }

  private partnerForPrediction(): TeeState | null {
    const noCollision = this.tuneFlag("player_collision") === false;
    const noHooking = this.tuneFlag("player_hooking") === false;
    if (noCollision && noHooking) return null;
    const id = this.partnerOnServer();
    if (id < 0) return null;
    const tee = this.world.getTee(id);
    if (tee === undefined || !tee.alive) return null;
    if (!noCollision && !noHooking) return tee;

    return { ...tee, ddnetFlags: (tee.ddnetFlags ?? 0) | (noCollision ? CHARACTERFLAG_COLLISION_DISABLED : 0) | (noHooking ? CHARACTERFLAG_HOOK_HIT_DISABLED : 0) };
  }

  private goresDir(): string | null {
    if (this.cfg.goresDir !== undefined && this.cfg.goresDir !== "") return this.cfg.goresDir;
    return this.cfg.routesDir === undefined ? null : join(this.cfg.routesDir, "gores");
  }

  private onTuneParams(ints: number[]): void {
    this.serverTuning = tuningFromWire(ints).values;
    this.serverTuneZone = -1;
  }

  private goresTuneZoneNow(self: TeeState): void {
    if (this.serverTuneZone !== -1 || this.serverTuning === null || !this.collisionReady) return;
    this.serverTuneZone = this.world.collision.tuneZoneAt(self.pos);
    this.warnGoresTuning();
  }

  private tuneFlag(name: string): boolean | null {
    const v = this.serverTuning?.[name];
    return v === undefined ? null : v !== 0;
  }

  private tuningDiffers(): string[] {
    const out: string[] = [];

    if (this.serverTuning === null || this.serverTuneZone < 0) return out;
    const ours = this.collisionReady ? this.world.collision.tuningOfZone(this.serverTuneZone) : TUNING;
    for (const [name, value] of Object.entries(this.serverTuning)) {
      if (TUNING_NOT_MOVEMENT.has(name)) continue;

      if (name === "ground_jump_impulse" && value === 0) continue;
      const base = tuningValue(ours, name);
      if (base !== undefined && Math.abs(value - base) > 0.005) out.push(name);
    }
    return out;
  }

  private warnGoresTuning(): void {
    if (!this.goresOn || this.goresTuneSaid) return;
    const names = this.tuningDiffers();
    if (names.length === 0) return;
    this.goresTuneSaid = true;
    const list = names.slice(0, 5).join(", ") + (names.length > 5 ? ", ..." : "");
    this.emit("event", this.styled(t("горес: на этом сервере изменена физика ({list}): маршрут рассчитан на физику самой карты и может не пройти", { list })));
  }

  private ddraceHolding(): string | null {
    const h = this.ddraceHold;
    if (!this.ddraceOn || h === null || this.world.tick - h.tick < 0 || this.world.tick - h.tick > GORES_WAIT_STALE_TICKS) return null;
    return h.why === "build" ? t("ddrace: строю трассу…") : this.cfg.second === true ? t("ddrace: первого бота нет на сервере, бот стоит, пока тот не вернётся") : t("ddrace: второго бота нет на сервере, бот стоит, пока тот не вернётся");
  }

  private goresWaiting(): boolean {
    const tick = this.world.tick;
    return this.goresWaitNow && tick - this.goresWaitLast >= 0 && tick - this.goresWaitLast <= GORES_WAIT_STALE_TICKS;
  }

  private goresWaitsForOthers(self: TeeState, gores: GoresDriver): boolean {
    const tick = this.world.tick;

    if (this.goresWaitSince > tick) this.goresWaitSince = -1;
    const waited = this.goresWaitNow && tick - this.goresWaitLast >= 0 && tick - this.goresWaitLast <= GORES_WAIT_STALE_TICKS;
    const free = this.serverTuning !== null && this.tuneFlag("player_collision") === false && this.tuneFlag("player_hooking") === false;
    const start = gores.startPos;
    let blocked = false;
    if (!free && !gores.running && !gores.gaveUp && start !== null && !self.frozen && self.hookState === HOOK_IDLE && isGrounded(this.world, self)) {
      const apart = (flags: number): boolean => (flags & CHARACTERFLAG_SOLO) !== 0 || ((flags & CHARACTERFLAG_COLLISION_DISABLED) !== 0 && (flags & CHARACTERFLAG_HOOK_HIT_DISABLED) !== 0);
      for (const o of this.world.allTees()) {

        if (o.id === self.id || !o.alive || o.id > self.id || this.partnerId === -1 || !this.isPartnerTee(o.id)) continue;
        if (apart(o.ddnetFlags ?? 0) || apart(self.ddnetFlags ?? 0)) continue;
        if (vdistance(o.pos, self.pos) <= GORES_START_CLEAR_PX || vdistance(o.pos, start) <= GORES_START_CLEAR_PX) {
          blocked = true;
          break;
        }
      }
    }
    if (blocked && this.goresWaitSince < 0) this.goresWaitSince = tick;
    const wait = blocked && tick - this.goresWaitSince < GORES_START_WAIT_TICKS;
    this.goresWaitNow = wait;
    if (wait) {
      this.goresWaitLast = tick;
      return true;
    }

    if (waited) gores.resume(tick);
    return false;
  }

  private goresCommand(on: boolean, ddrace = false, keepClock = false): string {
    if (!on) {
      if (!this.goresOn) return "gores: off";
      const was = this.ddraceOn;

      const leaving = (was ? this.team : null) ?? (this.clockTeam !== null && this.clockTeamMap === this.mapName() ? this.clockTeam : null);
      this.clockTeam = null;

      this.dropGores();

      if (leaving !== null && leaving.beginLeave(this.world.tick)) {
        this.teamLeave = leaving;
        this.log("team: the style is off, leaving the team");
      }
      this.goresOn = false;
      this.ddraceOn = false;
      this.ddraceHold = null;
      if (was) this.releaseShowOthers();
      this.goresFloat(false);
      if (!keepClock) this.liveClockOff();

      if (this.timing !== null) this.timing.clock.fixedHold = null;
      if (!this.goresTimingWas) this.setInputTiming(false);
      if (was) {

        if (this.cfg.second === true && this.ddraceHint?.answer === null) this.stopDdraceHint();
        this.ddraceRelay(false);
        return t("ddrace: выключен, бот играет как обычно");
      }
      return "gores: off -- plays as usual";
    }
    if (ddrace) {

      if (!this.raceStyleAllowed()) return this.cfg.second === true ? t("ddrace: выключен (включи в настройках «Рейс с дамми (бета)» или !ddrace on)") : t("ddrace: выключен (включи в настройках «Соло-рейс» или «Рейс с дамми (бета)», или !solorace on, !ddrace on)");
    } else if (!this.goresAllowed()) return "gores: switched off (say !gores on to switch it back on)";
    if (!this.collisionReady) return ddrace ? t("ddrace: карта ещё не загружена, попробуй через секунду") : "gores: the map is not loaded yet, try again in a moment";

    if (ddrace && this.partnerOnServer() < 0 && !this.soloRace()) return this.cfg.second === true ? t("ddrace: нужен первый бот на этом сервере") : this.partnerName !== "" ? t("ddrace: второй бот ещё не на сервере, попробуй через минуту") : t("ddrace: нужен второй бот (дамми) на этом сервере: включи его в окне");
    const col = this.world.collision;

    const refused = ddrace && this.soloRace() ? null : this.clockRefusal(col, false);
    if (refused !== null && !this.clockWarming(col)) return ddrace ? asDdrace(refused) : refused;

    const teamWhy = ddrace && this.soloRace() ? this.soloTeamRefusal(col) : null;
    if (teamWhy !== null) return teamWhy;

    let building = false;

    if (ddrace && !this.shippedDuoThere(col)) {
      const a = this.ddraceAnswer(col);
      if (a !== null && !a.has) return this.ddraceNoCourseText(a.why);
      building = a === null;
    } else if (!ddrace && this.goresSourceOf(col) === null) return "gores: this map has no gores course (no spawn with a way to a finish line): staying as it is";

    const switched = this.goresOn && this.ddraceOn !== ddrace ? `${this.goresCommand(false, false, true)}; ` : "";

    if (this.goresOn && this.ddraceOn === ddrace && ((this.gores !== null && this.gores.col === col) || (this.duo !== null && this.duo.col === col))) {

      if (this.nav !== null) this.cancelNav(ddrace ? "ddrace on" : "gores on");
      this.mode = "fight";
      this.acting = true;

      if (ddrace) {
        this.ddraceRelayed = false;
        this.ddraceRelay(true);
      }
      return ddrace ? t("ddrace: включён") : "gores: on";
    }

    const ended = this.raceOn ? `${this.raceCommand(false)}; ` : "";
    const gave = this.nav !== null ? `${this.cancelNav(ddrace ? "ddrace on" : "gores on")}; ` : "";
    if (this.trek !== null) this.endTrek();

    if (this.duelMode === "on") this.duelMode = "auto";
    this.targetId = -1;
    this.mode = "fight";
    this.acting = true;
    const wasOn = this.goresOn;

    if (!wasOn) this.soloSearchKey = "";
    this.goresOn = true;
    this.ddraceOn = ddrace;

    this.goresFloat(true);
    this.goresNoMapSaid = false;
    this.goresGaveUpSaid = false;
    this.goresCutSaid = -1;
    this.goresTuneSaid = false;
    this.ddraceBuildSaid = false;
    this.ddraceStuckSaid = false;
    this.ddraceNoMapSaid = false;
    this.ddracePartnerGone = false;
    this.soloMateSaid = false;
    this.soloTeamSaid = false;
    this.warnGoresTuning();

    if (!wasOn) this.goresTimingWas = this.inputTimingOn;
    try {
      if (!this.inputTimingOn) this.setInputTiming(true);
    } catch (e) {

      this.log(`gores: input timing could not be switched on (${e instanceof Error ? e.message : String(e)})`);
    }

    this.goresLag = this.goresLeadNow();
    if (this.timing !== null) this.timing.clock.fixedHold = this.goresLag;
    if (ddrace) {

      const solving = building ? true : this.startGores(col);
      this.ddraceRelay(true);

      if (!solving && this.clockWarming(col)) {
        this.goresNoMapSaid = true;
        return `${switched}${ended}${gave}${asDdrace(t("горес: часы карты сверяются с сервером: маршрут начнётся сам, как только сверятся"))}`;
      }

      if (building) this.ddraceBuildSaid = true;

      const mateNote = this.soloRace() && this.partnerOnServer() >= 0 && this.gores?.source.weapons === true ? `; ${t("ddrace: второй бот на сервере, маршрут со стрельбой стоит, пока он здесь: выключи второго бота")}` : "";
      return `${switched}${ended}${gave}${building ? t("ddrace: строю трассу…") : `${t("ddrace: включён")} -- ${solving ? (this.cfg.second === true ? t("маршрут берётся у первого бота (он решает его в фоне), дальше бот бежит от старта до финиша вместе с первым ботом") : this.soloRace() ? t("маршрут решается в фоне или берётся с диска, дальше бот бежит от старта до финиша один") : t("маршрут решается в фоне или берётся с диска, дальше бот бежит от старта до финиша вместе со вторым ботом")) : t("нет трассы")}${mateNote}`}`;
    }
    const solving = this.startGores(col);
    if (!solving && this.clockWarming(col)) {
      this.goresNoMapSaid = true;
      return `${switched}${ended}${gave}${t("горес: часы карты сверяются с сервером: маршрут начнётся сам, как только сверятся")}`;
    }
    return `${switched}${ended}${gave}gores: on -- ${solving ? "the route is being solved on a thread (or read from disk), then it runs from the start to the finish" : "no course"} and it fights nobody`;
  }

  private ddraceRelay(on: boolean): void {

    if (on === this.ddraceRelayed || (on && this.soloRace())) return;
    this.ddraceRelayed = on;
    try {
      this.onDdrace?.(on);
    } catch {

    }
  }

  private goresFloatOn = false;
  private goresFloat(on: boolean): void {
    if (on === this.goresFloatOn) return;
    this.goresFloatOn = on;
    goresFloatBots += on ? 1 : -1;
    setFloat32(goresFloatBots > 0);
  }

  private startGores(col: Collision, keep: GoresSolveHost | null = null): boolean {

    const refused = this.ddraceOn && this.soloRace() ? this.soloClockWait(col) : this.clockRefusal(col, true);
    if (refused !== null) {

      if (this.clockWarming(col)) return false;
      this.dropGores();
      this.goresFloat(false);
      return false;
    }
    if (this.ddraceOn && this.soloRace()) this.soloClockNote(col);

    this.goresFloat(true);

    if (this.ddraceOn && this.soloSwitch()) this.ddraceRelay(!this.soloRace());

    if (this.ddraceOn && this.soloRace() && this.soloTeamRefusal(col) !== null) {
      this.dropGores();
      this.goresFloat(false);
      return false;
    }

    const shipped = this.ddraceOn ? this.shippedDuoRoute(col) : null;
    if (shipped !== null) {
      if (this.startDuo(col, null, shipped)) return true;
      if (this.shippedDuo !== null) this.shippedDuo.sol = null;
    }
    const source = this.styleSourceOf(col);
    if (source === null) {
      this.dropGores();

      this.goresFloat(false);
      return false;
    }

    if (this.ddraceOn && !this.soloRace() && this.startDuo(col, source)) {
      if (this.duo?.solution.complete !== true) this.ddraceRiskNote(source);
      return true;
    }

    if (this.ddraceOn && !this.soloRun()) this.ddraceRiskNote(source);
    const dir = this.goresDir();

    const soloKey = this.soloRun() ? (): string => soloKeyOf(col) : undefined;

    const live = this.clockRunLive(col);
    const found = this.liveLookup(col, this.styleKind(), (k) => (dir === null || !live ? null : loadSolution(dir, k)), soloKey);
    const key = found.key;
    const styleKey = mapKeyOf(col, null, this.styleKind());

    let kept = this.goresHost !== null && (this.goresHost.running || this.goresHost === keep) && this.goresHost.key === key && this.goresHost.clockOut === (clockDependent(col) ? !live : undefined) ? this.goresHost : null;

    if (kept !== null && kept.touring && kept.courseHash !== raceCourseHash(source.course)) {
      const on = kept.courseNow;
      kept.takeCourse();
      if (on !== null && keep === null && this.soloCourseTaken(kept, on)) return this.startGores(col, kept);
      kept = null;
    }
    this.dropGores(kept === null);

    const second = this.cfg.goresPolish === false && dir !== null;

    const fits = (s: MapSolution | null): MapSolution | null => (s !== null && solutionFits(s, source) && clockBaseMismatch(s, col) === null && clockOutMismatch(s, col, live) === null ? s : null);
    const fitting = (k: string): MapSolution | null => fits(dir === null ? null : this.readRoute(dir, k));

    const reread = dir === null ? null : this.readRoute(dir, key);
    const own = fits(reread !== null && live && (reread.clockOut === true || (this.soloRun() && reread.clockOut !== false) || this.neverPlays(col, reread) !== null) ? null : reread);
    let stored = own;

    if (key !== styleKey && (stored === null || !stored.complete)) {
      const shared = fitting(styleKey);
      if (shared !== null && (stored === null || shared.complete)) stored = { ...shared, key };
    }

    else if (this.ddraceOn && key === styleKey && (stored === null || !stored.complete)) {
      const solo = fitting(soloKeyOf(col));
      if (solo !== null && solo.complete) stored = { ...solo, key };
    }

    if (kept !== null) stored = kept.solution() ?? stored;

    let shippedSolo = false;
    if (this.soloRun()) {

      const pick = soloRouteFor(stored, () => (live ? null : this.shippedSoloOf(col, source, styleKey)));
      shippedSolo = pick?.from === "shipped";
      if (pick !== null) stored = pick.sol;
    }

    this.soloFilesRead.clear();

    const driver = new GoresDriver(col, source, {
      killCooldownTicks: KILL_COOLDOWN_TICKS,
      ...(this.ddraceOn ? { repeatAfterTicks: this.cfg.second === true ? DDRACE_SECOND_RESTART_TICKS : DDRACE_FIRST_RESTART_TICKS } : {}),
      ...(this.soloRun() ? SOLO_RACE_DRIVER_OPTS : {}),
      ...(live ? { liveClock: true, ...(this.clockEveryOn() ? { clockEvery: true } : {}) } : {}),
    });
    if (this.soloRun()) driver.startedBefore = () => this.lifeRaceStarted();
    driver.setSwitchSeed((sim) => this.world.seedSwitches(sim));

    this.team = this.ddraceOn && !this.soloRace() ? this.newTeam(col, false) : null;
    driver.killHold = (tick) => this.team?.holdsKill(tick) === true;
    if (stored !== null) {
      driver.setSolution(stored);

      if (!driver.playable) {
        const back = own !== null && own !== stored ? own : null;
        driver.setSolution(back);
        stored = back !== null && driver.playable ? back : null;
        if (stored === null) driver.setSolution(null);
        shippedSolo = false;
      }
    }
    if (this.soloRun() && !(stored !== null && stored.complete)) this.ddraceRiskNote(source);
    this.gores = driver;
    this.goresKey = key;
    this.goresMapName = this.mapName();
    this.goresGiven = stored !== null;
    this.goresSavedMs = Date.now();
    this.goresDirty = false;
    if (kept === null) {
      this.goresRestartAt = -1;
      this.goresRestartWait = GORES_RESTART_MS;
      this.goresPeekWritten = null;
      this.goresPeekMs = 0;
      this.goresOwnSolve = false;
      this.goresWrote = null;
    }
    this.goresFileSeenMs = Date.now();

    const passesLeft = stored !== null && stored.complete && (stored.polish ?? 0) < POLISH_PASSES.length;
    let partial = dir === null || !passesLeft || !this.goresPolishes() ? null : loadPolishPartial(dir, key);

    if (partial !== null && stored !== null && partial.pass < (stored.polish ?? 0)) {
      if (dir !== null) dropPolishPartial(dir, key);
      partial = null;
    }
    this.goresPolishDisk = partial === null ? null : { pass: partial.pass, count: partial.sol.sections.length, last: partial.sol.sections[partial.sol.sections.length - 1] ?? null };
    this.goresPolishMs = Date.now();

    this.goresDoneSeen = stored !== null && stored.complete;
    this.goresTicks = stored !== null && stored.complete ? stored.bestTicks : 0;
    this.goresBetter = null;
    this.goresFailSaid = false;
    this.goresGaveUpSaid = false;
    this.goresRungSaid = "";
    let noSolve = false;

    if (kept === null && key !== this.soloSearchKey) {
      this.soloSearchBaseMs = 0;
      this.soloSearchLastMs = 0;
      this.soloSearchSpent = false;
    }
    this.soloSearchKey = key;

    const budgetSpent = this.soloRun() && this.soloSearchSpent && !(stored !== null && stored.complete);

    const zeroBudget = this.soloRun() && this.cfg.soloSearchBudgetMs !== undefined && this.cfg.soloSearchBudgetMs <= 0 && !(stored !== null && stored.complete);

    const noSearch = zeroBudget || (this.soloRun() && this.batteryLow() && !(stored !== null && stored.complete));
    if (kept !== null) this.goresThrottle(this.fighting());

    else if (!second && !noSearch && !budgetSpent && !(this.soloRun() && stored !== null && stored.complete) && (stored === null || !stored.complete || (this.goresPolishes() && (stored.polish ?? 0) < POLISH_PASSES.length))) {

      const never = this.threadRefusal(col);
      if (never !== null) {
        noSolve = true;
        this.log(`live clock: no route is solved on ${this.mapName()} (its clockwork never repeats: ${never}); a stored one for a tick of this server ahead plays`);
      } else {

        this.goresHost ??= new GoresSolveHost({ plays: (sol) => this.goresPlays(sol), polish: this.goresPolishes() });
        this.goresThrottle(this.fighting());
        this.startThread(this.goresHost, col, key, stored, partial, stored);
      }
    }

    if (keep === null) {
      if (shippedSolo) this.emit("event", t("ddrace: готовый маршрут этой карты идёт вместе с ботом и проверен целиком: бот бежит его сразу"));

      else if (budgetSpent) this.log("ddrace: the route search of this visit of the map is over (its limit spent, or 0): none is started again");

      else if (noSearch && !second) {
        this.soloSearchSpent = true;
        if (!zeroBudget) this.emit("event", t("ddrace: батарея телефона ниже {n}%, поэтому бот не ищет маршрут этой карты и бегает только готовое; поиск начнётся в следующий заход на карту, когда телефон заряжен или на зарядке", { n: BATTERY_LOW_PCT }));
        else this.emit("event", stored === null ? t("ddrace: готового маршрута для этой карты нет, а поиск выключен (!searchlimit 0): бот ждёт маршрут из общего набора") : t("ddrace: маршрут этой карты найден не целиком, а поиск выключен (!searchlimit 0): бот бегает найденную часть"));
      }

      else if (this.soloRun() && stored === null && !noSolve) this.emit("event", t("ddrace: готового маршрута для этой карты нет: бот ищет его сам (ход поиска в строке состояния) и пока бегает найденную часть"));

      else this.emit("event", noSolve ? this.styled(stored === null ? t("горес: часы этой карты не повторяются: маршрут здесь не решается, играется только сохранённый для тика этого сервера") : t("горес: маршрут этой карты взят с диска")) : second && !(stored !== null && stored.complete) ? this.styled(t("горес: маршрут берётся у первого бота, свой не решается")) : stored === null ? this.styled(t("горес: маршрут решается в фоне")) : stored.complete ? this.styled(t("горес: маршрут этой карты взят с диска")) : this.styled(t("горес: маршрут этой карты взят с диска, решение продолжается")));
    }

    if ((stored === null || !stored.complete) && dir !== null && this.cfg.goresPack !== false && this.cfg.goresPolish !== false && (!this.ddraceOn || this.soloRun()) && !live) this.fetchGoresPack(col, key, dir, driver, source);
    return true;
  }

  private startDuo(col: Collision, source: CourseSource | null, shipped: DuoSolution | null = null): boolean {
    const dir = this.goresDir();
    if (dir === null) return false;

    const rulesWhy = rulesRefusal(col, "duo");
    if (rulesWhy !== null) {
      this.log(`ddrace: no duo route on this map (${rulesWhy}), playing the solo route`);
      return false;
    }

    const found = shipped !== null ? { sol: shipped, from: "shipped" as const } : source !== null ? duoRouteFor(dir, col, source, undefined, (load) => this.liveLookup(col, "duo", load).sol) : null;
    if (found === null) return false;
    const sol = found.sol;
    if (found.from === "shipped") this.log("ddrace: the duo route is the one shipped with the bot (src/plan/duoRoutes)");
    let driver: DuoDriver;
    const main = duoMainTee(sol, this.duoMainRole());
    const tee = duoTeeOf(main.tee, this.cfg.second === true);
    try {
      driver = new DuoDriver(col, sol, tee, { restartTicks: DUO_RESTART_TICKS[tee], ...(this.liveClockFor(col) ? { liveClock: true } : {}) });

      this.log(`ddrace: the duo route: this bot plays tee ${tee} (the first bot's tee: ${main.why})`);
    } catch (e) {
      this.log(`ddrace: the duo route does not play (${e instanceof Error ? e.message : String(e)}), playing the solo route`);
      return false;
    }
    this.dropGores(true);
    driver.setSwitchSeed((sim) => this.world.seedSwitches(sim));
    this.duo = driver;

    this.goresLag = Math.max(this.goresLag, this.goresLeadNow());
    if (this.timing !== null && this.timing.clock.fixedHold !== null) this.timing.clock.fixedHold = this.goresLag;
    driver.killHold = (tick) => this.team?.holdsKill(tick) === true;
    const refused = this.duoLeadRefusal();
    if (refused !== null) this.log(`ddrace: ${refused} is not a whole number of ticks from ${DUO_MIN_LAG} to ${DUO_MAX_LAG}: the duo route plays the default lead, ${DUO_DEFAULT_LAG}`);
    this.team = this.newTeam(col, true);
    this.goresMapName = this.mapName();
    this.emit("event", t("ddrace: найден общий маршрут для двух ботов ({n} тиков), бот играет за ти {tee}", { n: sol.bestTicks, tee: driver.role }));
    return true;
  }

  private shippedDuo: { col: Collision; key: string; sol?: DuoSolution | null } | null = null;
  private shippedDuoThere(col: Collision): boolean {
    const dir = this.goresDir();
    if (dir === null || this.soloRace() || clockworkRefusal(col) !== null || rulesRefusal(col, "duo") !== null) return false;
    if (this.shippedDuo?.col !== col) this.shippedDuo = { col, key: mapKeyOf(col, null, "duo") };
    const file = `${this.shippedDuo.key}.json`;
    return this.shippedDuo.sol !== null && !existsSync(join(dir, file)) && existsSync(join(SHIPPED_DUO_DIR, file));
  }
  private shippedDuoRoute(col: Collision): DuoSolution | null {
    if (!this.shippedDuoThere(col) || this.shippedDuo === null) return null;
    if (this.shippedDuo.sol === undefined) {

      const was = float32;
      setFloat32(true);
      try {
        const sol = loadDuo(SHIPPED_DUO_DIR, this.shippedDuo.key, col);
        this.shippedDuo.sol = sol !== null && sol.complete ? sol : null;
      } finally {
        setFloat32(was);
      }
    }
    return this.shippedDuo.sol;
  }

  private duoSureOf: { col: Collision; sure: boolean } | null = null;
  private duoSure(col: Collision): boolean {
    if (this.duo !== null && this.duo.col === col) return this.duo.solution.complete;
    if (this.duoSureOf?.col === col) return this.duoSureOf.sure;
    const dir = this.goresDir();
    const source = dir !== null && !this.soloRace() && rulesRefusal(col, "duo") === null && existsSync(join(dir, `${mapKeyOf(col, null, "duo")}.json`)) ? this.ddraceSourceOf(col) : null;

    const was = float32;
    setFloat32(true);
    try {
      this.duoSureOf = { col, sure: source !== null && dir !== null && duoRouteFor(dir, col, source)?.sol.complete === true };
    } finally {
      setFloat32(was);
    }
    return this.duoSureOf.sure;
  }

  private duoIdsFor(mate: number): { own: number; mate: number } | undefined {
    return this.announced >= VERSION_DDNET_128_PLAYERS ? { own: this.ownId, mate } : undefined;
  }

  private duoSwapped(duo: DuoDriver): void {
    const active = duoActiveTee(duo.solution);
    if (this.cfg.second !== true && active !== null && duo.role !== active.tee) {
      this.emit("event", t("ddrace: на этом маршруте сервер требует, чтобы ти 0 играл бот с меньшим номером клиента, а он у второго бота: бот с твоим ником теперь играет груз (ти {tee}), второй бот проходит карту", { tee: duo.role }));
      return;
    }
    this.emit("event", t("ddrace: этому маршруту нужен ти 0 у бота с меньшим номером на сервере: бот теперь играет за ти {tee}", { tee: duo.role }));
  }

  private duoMainRole(): DuoMainRole {
    const raw = this.cfg.duoMainRole;
    if (raw === undefined) return DUO_MAIN_ROLE_DEFAULT;
    const v = duoMainRoleOf(raw);
    if (v !== null) return v;
    this.log(`ddrace: the setting duoMainRole ${String(raw)} is not active, tee0 or tee1: the first bot plays the default, ${DUO_MAIN_ROLE_DEFAULT}`);
    return DUO_MAIN_ROLE_DEFAULT;
  }

  duoFromMate(m: DuoMsg): void {
    if (m.t === "duoTeam" || m.t === "duoTeamIn") this.team?.receive(m);
    else this.duo?.receive(m);
  }

  private newTeam(col: Collision, duo: boolean): DdraceTeam {

    const asked = this.cfg.ddraceTeamLock ?? process.env.DDRACE_TEAM_LOCK !== "0";
    const lock = duo;
    if (duo && !asked) this.log("ddrace: the team lock is switched off in the settings, but the joint route cannot start in an unlocked team: locking it for this route");
    this.teamLeave = null;
    const team = new DdraceTeam(this.cfg.second === true ? 1 : 0, { lock });
    team.configure(col.svTeam, duo, this.mapName());
    team.setTeams(this.teamsState);
    if (team.needed) this.log(`ddrace: team mode ${col.svTeam ?? "unknown"}, joining a team before the start${lock ? " and locking it" : ""}`);
    return team;
  }

  private teamNames(): { own: string[]; mate: string[] } {
    const cards = this.client?.SnapshotUnpacker?.AllObjClientInfo;
    const name = (id: number | null): string | undefined => (id === null ? undefined : cards?.find((c) => c.id === id)?.name);
    const keep = (l: Array<string | undefined>): string[] => l.filter((n): n is string => typeof n === "string" && n !== "");

    return { own: keep([name(this.ownId)]), mate: keep([name(this.partnerId)]) };
  }

  private askShowOthers(client: TwClient): void {
    const now = Date.now();
    const s = this.showOthers;
    if (s !== null) {
      if (s.refused || s.tries >= SHOW_OTHERS_TRIES || now - s.at < SHOW_OTHERS_REASK_MS) return;
      const id = this.partnerOnServer();
      if (id < 0 || this.world.getTee(id)?.alive === true) return;
    }
    try {
      client.game.Say(DDRACE_SHOW_OTHERS);
      this.showOthers = { at: now, tries: (s?.tries ?? 0) + 1, refused: false };
      this.log(`ddrace: ${DDRACE_SHOW_OTHERS} (the other bot is seen in a solo part too)${s === null ? "" : ", asked again: the other bot is on the server and its tee not seen"}`);
    } catch {

    }
  }

  private releaseShowOthers(): void {
    const s = this.showOthers;
    if (s === null) return;
    this.showOthers = null;
    if (s.refused) return;
    try {
      this.client?.game.Say(DDRACE_SHOW_OTHERS_OFF);
      this.log(`ddrace: ${DDRACE_SHOW_OTHERS_OFF} (the style is off)`);
    } catch {

    }
  }

  private teamGate(client: TwClient, self: TeeState, pre: boolean): boolean {
    const team = this.team;
    if (team === null || !team.needed) return false;
    const tick = this.world.tick;
    const r = team.step({ tick, alive: self.alive, pre, ownId: this.ownId, mateId: this.partnerOnServer(), chatHeld: !this.chatBudget.allows("/lock 1", Date.now(), true) });
    this.teamOut(client, team, r, tick);
    return r.hold;
  }

  private teamOut(client: TwClient, team: DdraceTeam, r: TeamStep, tick: number): void {
    for (const m of r.send) {
      try {
        this.onDuo?.(m);
      } catch {

      }
    }

    for (const line of r.commands) {
      try {
        client.game.Say(line);

        this.chatBudget.record(line, Date.now());
        this.log(`team: ${line}`);
      } catch {

      }
    }
    for (const n of team.takeNotes()) this.log(`team: ${n}`);
    for (const e of team.takeEvents()) {
      if (team.solo) this.clockTeamEvent(e, team.teamNumber);
      else this.teamEvent(e, team.teamNumber);
    }
    if (r.kill && tick - this.lastKillTick >= KILL_COOLDOWN_TICKS && this.sendKill(client)) {
      this.lastKillTick = tick;
      this.stats.selfKills++;
    }
  }

  private teamLeaveStep(client: TwClient, self: TeeState): void {
    const team = this.teamLeave;
    if (team === null) return;
    const tick = this.world.tick;
    const r = team.step({ tick, alive: self.alive, pre: true, ownId: this.ownId, mateId: this.partnerId ?? -1, chatHeld: !this.chatBudget.allows("/lock 1", Date.now(), true) });

    if (!this.acting || this.nav !== null) r.kill = false;
    this.teamOut(client, team, r, tick);
    if (!team.leaving) {
      this.log(`team: ${team.left ? "out of the team" : "could not leave the team"}`);
      this.teamLeave = null;
    }
  }

  private teamEvent(e: TeamEvent, number: number): void {
    if (e === "joined") this.emit("event", t("ddrace: оба бота в одной команде {team}", { team: number }));
    else if (e === "locked") this.emit("event", t("ddrace: оба бота в одной команде {team}, команда закрыта", { team: number }));
    else if (e === "gaveUp") this.emit("event", t("ddrace: не удалось собрать общую команду, боты стоят и попробуют снова чуть позже"));
    else if (e === "noWord") this.emit("event", t("ddrace: первый бот не прислал номер команды, бот играет без команды"));
    else if (e === "disabled") this.emit("event", t("ddrace: сервер не даёт команд (Teams are disabled), боты играют без команды"));
    else if (e === "mateWait") this.emit("event", t("ddrace: второй бот ещё не вошёл в команду {team}, первый бот держит её и ждёт", { team: number }));
    else this.emit("event", t("ddrace: сервер требует команду для старта (sv_team 2), боты вступают в команду"));
  }

  private fetchGoresPack(col: Collision, key: string, dir: string, driver: GoresDriver, source: CourseSource): void {
    if (this.goresPackFlight === driver || !goresPackMissOver(key)) return;
    this.goresPackFlight = driver;
    void (async () => {
      try {

        const packKey = source.kind === "race" ? mapKeyOf(col, null, "race") : key;
        const got = await getPack(col, packKey, dir, { source, fetchFn: this.cfg.goresPackFetchFn, ...(source.kind === "race" ? { race: true } : {}) });

        if (typeof got === "string") {
          if (this.gores === driver) goresPackMissed(key, got);
        } else this.takeGoresPack(col, key, driver, got.sol);
      } catch (e) {
        if (this.gores === driver) goresPackMissed(key, "error");
        try {
          this.log(`gores: the route pack could not be used (${e instanceof Error ? e.message : String(e)})`);
        } catch {

        }
      } finally {
        if (this.goresPackFlight === driver) this.goresPackFlight = null;
      }
    })();
  }

  private takeGoresPack(col: Collision, key: string, driver: GoresDriver, given: MapSolution): void {
    if (!this.goresOn || this.goresKey !== key || this.gores !== driver || driver.col !== col || this.world.collision !== col) return;

    if (this.clockRunLive(col)) return;

    const sol = given.key === key ? given : { ...given, key };
    if (!sol.complete) {
      goresPackMissed(key, "absent");
      return;
    }

    if ((driver.solution !== null && driver.solution.complete) || this.goresHost?.solution()?.complete === true || this.goresBetter?.complete === true) return;
    if (driver.running) {

      if (!this.goresPlays(sol)) {
        goresPackMissed(key, "absent");
        return;
      }
      this.goresBetter = sol;
    } else {

      const before = driver.solution;
      driver.setSolution(sol);
      if (!driver.playable) {
        driver.setSolution(before);
        goresPackMissed(key, "absent");
        return;
      }
    }

    goresPackMisses.delete(key);
    const dir = this.goresDir();
    if (dir !== null && saveSolution(dir, key, sol)) this.goresNoteWrite(dir, key, sol);
    this.goresGiven = true;
    this.goresDoneSeen = true;
    this.goresTicks = sol.bestTicks;
    this.goresDirty = false;
    this.goresSavedMs = Date.now();
    this.emit("event", this.styled(t("горес: маршрут этой карты взят из общего набора маршрутов и проверен здесь")));

    this.solveChat.forgo();

    if (this.soloRun()) {
      this.goresHost?.cancel();
      return;
    }
    this.goresHost ??= new GoresSolveHost({ plays: (s) => this.goresPlays(s), polish: this.goresPolishes() });
    this.goresHost.cancel();
    this.goresThrottle(this.fighting());

    if (!this.goresPolishes()) return;
    this.startThread(this.goresHost, col, key, sol, null, sol);
  }

  private goresPolishes(): boolean {
    return this.cfg.goresPolish !== false && this.cfg.goresFaster !== false;
  }

  private goresPeekMs = 0;
  private goresPeekWritten: number | null = null;
  private goresPeekFile(): void {
    if (this.cfg.goresPolish !== false || !this.goresOn || this.gores === null || this.goresKey === "") return;

    const gores = this.gores;
    const whole = gores.solution !== null && gores.solution.complete;
    const host = this.goresHost;
    const solving = host !== null && host.state === "solving";
    if (whole && solving) return;
    const dir = this.goresDir();
    if (dir === null) return;
    const now = Date.now();
    if (now - this.goresPeekMs < GORES_PEEK_MS) return;
    this.goresPeekMs = now;
    const written = solutionWrittenMs(dir, this.goresKey);

    const own = this.goresIsOwnWrite(solutionFileState(dir, this.goresKey));
    const lived = solvingAgeMs(dir, this.goresKey);
    const alive = lived !== null && lived < SECOND_BOT_SOLVE_AFTER_MS;
    if (written === null || written === this.goresPeekWritten) {

      if (!whole && !this.goresOwnSolve && !solving && !alive && now - this.goresFileSeenMs >= SECOND_BOT_SOLVE_AFTER_MS) this.goresSolveAlone(gores);
      else if (this.goresOwnSolve && solving && alive && written !== null && !own) {
        const back = loadSolution(dir, this.goresKey);
        if (back !== null && solutionFits(back, gores.source) && !back.complete && back.sections.length >= (host?.solution()?.sections.length ?? 0)) this.goresYieldToFirst();
      }
      return;
    }
    this.goresPeekWritten = written;
    if (own) return;
    this.goresFileSeenMs = now;
    const sol = loadSolution(dir, this.goresKey);

    if (sol === null) return;
    const why = solutionMismatch(sol, gores.source);
    if (why !== null) {

      const said = `${this.goresKey}|${sol.courseHash ?? "-"}`;
      if (this.goresMismatchSaid !== said) {
        this.goresMismatchSaid = said;
        this.emit("event", this.styled(t("горес: маршрут первого бота не этой трассы, второй бот его не берёт ({why})", { why })));
      } else this.log(`first bot's route of another course not taken (${why})`);
      return;
    }
    if (!whole && !sol.complete) {

      const had = gores.solution;
      if (solving) {

        if (!(this.goresOwnSolve && alive && sol.sections.length >= (host?.solution()?.sections.length ?? 0))) return;
        this.goresYieldToFirst();
      }
      if (had !== null && sol.sections.length <= had.sections.length) return;
      gores.extend(sol);
      if (!gores.playable) {
        gores.setSolution(had);
        return;
      }
      this.goresGiven = true;
      return;
    }
    if (!sol.complete) return;
    if (!whole) {

      const had = gores.solution;
      if (gores.running) gores.extend(sol);
      else gores.setSolution(sol);
      if (!gores.playable) {
        gores.setSolution(had);
        return;
      }
      this.goresHost?.cancel();
      this.goresOwnSolve = false;
      this.goresGiven = true;
      this.goresDoneSeen = true;
      this.goresTicks = sol.bestTicks;
      this.goresDirty = false;
      this.emit("event", this.styled(t("горес: маршрут этой карты взят у первого бота")));
      return;
    }
    const playing = gores.solution;
    const was = playing !== null && playing.complete ? playing.bestTicks : this.goresTicks;
    if (was > 0 && sol.bestTicks < was) this.goresBetter = sol;
  }

  private goresYieldToFirst(): void {
    this.goresHost?.cancel();
    this.goresOwnSolve = false;
    this.goresDirty = false;
    this.emit("event", this.styled(t("горес: первый бот снова ведёт этот маршрут, второй бот перестал решать его сам")));
  }

  private goresSolveAlone(gores: GoresDriver): void {
    if (this.threadRefusal(gores.col) !== null) return;
    this.goresOwnSolve = true;
    this.goresHost ??= new GoresSolveHost({ plays: (sol) => this.goresPlays(sol), polish: false });
    this.goresThrottle(this.fighting());
    this.startThread(this.goresHost, gores.col, this.goresKey, gores.solution, null, gores.solution);
    this.emit("event", this.styled(t("горес: первый бот давно не пишет маршрут этой карты, второй решает её сам")));
  }

  private goresPlays(sol: MapSolution): boolean {
    return this.goresProbe(sol) === true;
  }

  private goresProbe(sol: MapSolution): boolean | null {
    const col = this.world.collision;

    if (this.gores !== null && this.gores.col !== col) return null;
    const source = this.styleSourceOf(col);
    if (source === null) return null;

    if (!solutionFits(sol, source)) return false;

    const probe = new GoresDriver(col, source, { killCooldownTicks: KILL_COOLDOWN_TICKS, ...(this.clockRunLive(col) ? { liveClock: true, ...(this.soloRun() ? { clockMarkOnly: true } : {}) } : {}) });
    probe.setSolution(sol);
    return probe.playable;
  }

  private goresTimingWas = false;
  private goresLag = GORES_MIN_LAG;

  private goresSendTick: number | null = null;

  private goresNeeds: { at: number; need: number }[] = [];
  private goresNeedPeak(): number {
    let peak = 0;
    for (const n of this.goresNeeds) if (n.need > peak) peak = n.need;
    return peak;
  }

  private goresWantLag(): number {
    return Math.min(this.goresLagCap(), Math.max(this.duo !== null ? this.duoLeadFloor() : GORES_MIN_LAG, this.goresNeedPeak() + GORES_LEAD_ROOM));
  }

  private duoLeadFloor(): number {
    return this.cfg.duoLead !== undefined ? (duoLeadOf(this.cfg.duoLead) ?? DUO_DEFAULT_LAG) : (DUO_LEAD_ENV ?? DUO_DEFAULT_LAG);
  }

  private duoLeadRefusal(): string | null {
    if (this.cfg.duoLead !== undefined) return duoLeadOf(this.cfg.duoLead) === null ? `the setting duoLead ${String(this.cfg.duoLead)}` : null;
    return DUO_LEAD_ENV_RAW !== undefined && DUO_LEAD_ENV_RAW.trim() !== "" && DUO_LEAD_ENV === null ? `DDNET_AI_DUO_LEAD=${DUO_LEAD_ENV_RAW}` : null;
  }

  private goresLagCap(): number {
    return this.duo !== null ? Math.max(GORES_MAX_LAG, this.duoLeadFloor()) : GORES_MAX_LAG;
  }

  private goresLeadNow(): number {
    const want = this.goresWantLag();
    if (this.timing === null) return want;
    const named = this.timing.clock.newestStamp - this.world.tick - 1;
    return Math.min(this.goresLagCap(), Math.max(want, named));
  }

  private dropGores(cancel = true): void {
    this.settleGoresFinish(true);

    this.goresServerFinish = null;

    this.saveGores(true, false);
    if (cancel) {
      this.goresHost?.cancel();
      this.goresLiveDrop();
    }
    this.gores = null;
    this.duo = null;
    this.team = null;
    this.duoNoTimingSaid = false;
    this.goresGiven = false;
    this.goresDirty = false;
    this.goresBetter = null;
  }

  private goresThrottle(fighting: boolean): void {
    const h = this.goresHost;
    if (h === null) return;

    h.setDuty(this.lowCpu || (!this.libSpareCores && this.lag.hint) ? GORES_LOW_DUTY_PERCENT : fighting ? FIGHT_DUTY_PERCENT : this.libSpareCores && !this.lag.hint ? GORES_SPARE_DUTY_PERCENT : GORES_DUTY_PERCENT);
    h.setPaused(this.duelNow() || (fighting && (!this.libSpareCores || this.lag.hint)) || this.searchOffline());
  }

  private searchOffline(): boolean {
    return this.phase !== "online" && this.cfg.soloSearchBudgetMs !== undefined && this.soloRun();
  }

  private saveGores(force: boolean, adopt = true): void {
    this.saveGoresRoute(force, adopt);
    this.saveGoresPolish(force);
  }

  private saveGoresPolish(force: boolean): void {
    const dir = this.goresDir();
    const host = this.goresHost;
    if (this.cfg.goresPolish === false || dir === null || host === null || this.goresKey === "") return;
    const part = host.polishPartial();
    const disk = this.goresPolishDisk;
    if (part === null) {

      const s = host.solution() ?? this.gores?.solution ?? null;
      const polish = s?.polish ?? 0;
      if (disk !== null && !this.goresDirty && polish > disk.pass) {
        dropPolishPartial(dir, this.goresKey);
        this.goresPolishDisk = null;
      }
      return;
    }
    const count = part.sol.sections.length;
    const last = part.sol.sections[count - 1] ?? null;

    if (disk !== null && disk.pass === part.pass && count === disk.count && last === disk.last) return;

    if (disk !== null && disk.pass !== part.pass && this.goresDirty) return;
    const now = Date.now();
    if (!force && now - this.goresPolishMs < GORES_SAVE_MS) return;
    this.goresPolishMs = now;
    this.goresPolishDisk = { pass: part.pass, count, last };
    savePolishPartial(dir, this.goresKey, part);
  }

  private saveGoresRoute(force: boolean, adopt = true): void {

    if (this.cfg.goresPolish === false && !this.goresOwnSolve) return;
    const dir = this.goresDir();
    const host = this.goresHost;

    if (force && host !== null && host.state !== "off" && (host.takeSections() !== null || (host.state === "done" && !this.goresDoneSeen) || host.improvedPending || host.takeLadder())) this.goresDirty = true;
    if (!this.goresDirty || dir === null || host === null || this.goresKey === "") return;
    const now = Date.now();
    if (!force && now - this.goresSavedMs < GORES_SAVE_MS) return;
    const sol = host.solution();
    if (sol === null) return;
    this.goresSavedMs = now;
    this.goresDirty = false;

    const second = this.cfg.goresPolish === false;
    if (!sol.complete || second) {
      const disk = this.goresDiskNow(dir);
      if (disk !== null) {

        if (disk.complete && this.goresDiskPlays(disk) && (!sol.complete || sol.bestTicks >= disk.bestTicks)) {
          if (disk.sol !== undefined && adopt) this.goresTakeDisk(disk.sol);
          return;
        }

        if (disk.complete && !sol.complete && this.soloRun() && disk.sol !== undefined) {
          const source = this.styleSourceOf(this.world.collision);
          if (source === null || solutionFits(disk.sol, source)) return;
        }
        if (second && !disk.complete && !sol.complete && disk.sections > sol.sections.length) return;
      }
    }
    if (saveSolution(dir, this.goresKey, sol)) this.goresNoteWrite(dir, this.goresKey, sol);
  }

  private goresDiskPlays(disk: { at: number; size: number; sol?: MapSolution }): boolean {
    if (disk.sol === undefined) return true;
    const v = this.goresDiskVerdict;
    if (v !== null && v.at === disk.at && v.size === disk.size) return v.plays;

    if (this.gores === null) return true;
    const plays = this.goresProbe(disk.sol);
    if (plays === null) return true;
    this.goresDiskVerdict = { at: disk.at, size: disk.size, plays };
    return plays;
  }

  private goresDiskNow(dir: string): { at: number; size: number; complete: boolean; bestTicks: number; sections: number; sol?: MapSolution } | null {
    const state = solutionFileState(dir, this.goresKey);
    if (state === null) return null;
    if (this.goresIsOwnWrite(state)) return this.goresWrote;
    const sol = loadSolution(dir, this.goresKey);
    return sol === null ? null : { ...state, complete: sol.complete, bestTicks: sol.bestTicks, sections: sol.sections.length, sol };
  }

  private goresIsOwnWrite(state: { at: number; size: number } | null): boolean {
    return state !== null && this.goresWrote !== null && this.goresWrote.at === state.at && this.goresWrote.size === state.size;
  }

  private goresNoteWrite(dir: string, key: string, sol: MapSolution): void {
    const state = solutionFileState(dir, key);
    this.goresWrote = state === null ? null : { ...state, complete: sol.complete, bestTicks: sol.bestTicks, sections: sol.sections.length };
  }

  private goresTakeDisk(sol: MapSolution): void {
    const gores = this.gores;
    if (gores === null || !sol.complete || !this.goresOn) return;
    const playing = gores.solution;

    if (playing !== null && playing.complete) {
      if (sol.bestTicks < playing.bestTicks && this.goresPlays(sol)) this.goresBetter = sol;
      return;
    }
    if (!this.goresPlays(sol)) return;
    if (gores.running) this.goresBetter = sol;
    else gores.setSolution(sol);
    this.goresGiven = true;
    this.goresDoneSeen = true;
    this.goresTicks = sol.bestTicks;
    this.goresDirty = false;
    const host = this.goresHost;
    if (host === null) return;

    this.solveChat.forgo();
    host.cancel();
    if (this.cfg.goresPolish === false) this.goresOwnSolve = false;

    else if (!this.soloRun()) {
      this.goresThrottle(this.fighting());
      this.startThread(host, gores.col, this.goresKey, sol, null, sol);
    }
  }

  private goresLive(): void {
    if (this.cfg.goresPolish === false) return;
    const host = this.goresHost;
    const dir = this.goresDir();
    if (host === null || dir === null) return;
    if (!host.running || host.key === "") {
      this.goresLiveDrop();
      return;
    }
    const now = Date.now();
    if (host.key === this.goresLiveKey && now - this.goresLiveMs < GORES_LIVE_MS) return;
    if (this.goresLiveKey !== "" && this.goresLiveKey !== host.key) dropSolving(dir, this.goresLiveKey);
    this.goresLiveKey = host.key;
    this.goresLiveMs = now;
    touchSolving(dir, host.key);
  }

  private goresLiveDrop(): void {
    const dir = this.goresDir();
    if (this.goresLiveKey !== "" && dir !== null) dropSolving(dir, this.goresLiveKey);
    this.goresLiveKey = "";
  }

  private drainGores(driver: GoresDriver, host: GoresSolveHost): boolean {

    const moved = host.touring ? host.takeCourse() : null;
    if (moved !== null) {
      if (this.soloCourseTaken(host, moved)) this.startGores(this.world.collision, host);

      else host.cancel();
      return true;
    }
    const fresh = host.takeSections();

    if (fresh !== null) this.goresRestartWait = GORES_RESTART_MS;
    const st = this.solveStatus(host);
    this.solveNews(host.key, st);

    const rung = st.progress?.rung ?? "";
    if (rung !== this.goresRungSaid) {
      this.goresRungSaid = rung;
      if (rung !== "") this.log(`ddrace: the search's rung: ${rung} (${st.text})`);
    }

    const improved = host.takeImproved();

    const ended = st.state === "done" && !this.goresDoneSeen;
    if (ended) this.goresDoneSeen = true;
    if (fresh !== null || ended) {
      const sol = host.solution();
      if (sol !== null && sol.sections.length > 0) {
        if (!this.goresGiven) {
          driver.setSolution(sol);
          this.goresGiven = true;
          if (sol.complete) this.goresTicks = sol.bestTicks;
        } else if (improved === null || !improved.faster) {
          driver.extend(sol);
          if (sol.complete) this.goresTicks = sol.bestTicks;
        }

        this.goresDirty = true;
      }
    }

    if (host.takeLadder()) this.goresDirty = true;

    if (improved !== null) {
      this.goresDirty = true;
      const playing = driver.solution;
      const was = playing !== null && playing.complete ? playing.bestTicks : this.goresTicks;
      if (improved.faster && improved.sol.complete && (was <= 0 || improved.sol.bestTicks < was) && playing !== improved.sol) {
        this.goresBetter = improved.sol;
        if (was > 0) this.emit("event", this.styled(t("горес: найден маршрут быстрее: {a} с вместо {b} с", { a: (improved.sol.bestTicks / 50).toFixed(1), b: (was / 50).toFixed(1) })));
      }
    }
    if (st.state === "failed" && !this.goresFailSaid) {
      this.goresFailSaid = true;

      if (this.soloRun() && !host.threadLost) {
        this.log(`ddrace: the solve stopped: ${host.status().text}`);
        this.emit("event", t("ddrace: эту карту бот пройти не может: его поиск остановился, найдено участков: {n} из {m}; бот бегает найденную часть", { n: st.done, m: st.total }));
      } else this.emit("event", this.styled(t("горес: решение остановилось: {why}", { why: st.text })));
    }
    this.saveGores(ended);

    if (this.soloSearchOver(host, st)) return false;

    if (st.state === "failed" && host.threadLost) this.goresRestart(driver, host);
    return false;
  }

  private soloSearchOver(host: GoresSolveHost, st: GoresSolveStatus): boolean {
    const budget = this.cfg.soloSearchBudgetMs;

    const low = this.batteryLow();
    if ((budget === undefined && !low) || this.cfg.second === true || !this.soloRun()) return false;
    const p = st.progress;
    if (st.state === "solving" && p !== undefined && p.phase === "search") {
      if (p.elapsedMs < this.soloSearchLastMs) this.soloSearchBaseMs += this.soloSearchLastMs;
      this.soloSearchLastMs = p.elapsedMs;
    }

    const searching = (st.state === "solving" && (p === undefined || p.phase === "search")) || (st.state === "failed" && host.threadLost);

    const spent = budget !== undefined && this.soloSearchBaseMs + this.soloSearchLastMs >= budget ? budget : undefined;
    if (!searching || st.complete || (spent === undefined && !low)) return false;
    this.saveGores(true);
    host.cancel();
    this.goresRestartAt = -1;
    if (!this.soloSearchSpent && spent === undefined) {
      this.soloSearchSpent = true;
      this.emit("event", t("ddrace: поиск маршрута остановлен: батарея телефона ниже {n}%. Найденное сохранено; поиск продолжится в следующий заход на карту, когда телефон заряжен или на зарядке", { n: BATTERY_LOW_PCT }));
    } else if (!this.soloSearchSpent && spent !== undefined) {
      this.soloSearchSpent = true;

      const min = Math.max(1, Math.round((this.soloSearchBaseMs + this.soloSearchLastMs) / 60_000));

      if (spent <= 0) this.emit("event", st.done > 0 ? t("ddrace: маршрут этой карты найден не целиком, а поиск выключен (!searchlimit 0): бот бегает найденную часть") : t("ddrace: готового маршрута для этой карты нет, а поиск выключен (!searchlimit 0): бот ждёт маршрут из общего набора"));
      else this.emit("event", st.done > 0 ? t("ddrace: поиск маршрута остановлен через {n} мин (лимит поиска, !searchlimit): найдено участков: {a} из {b}, бот бегает найденную часть; в следующий заход на карту поиск продолжится", { n: min, a: st.done, b: st.total }) : t("ddrace: поиск маршрута остановлен через {n} мин (лимит поиска, !searchlimit): маршрут пока не найден; в следующий заход на карту поиск продолжится", { n: min }));
    }
    return true;
  }

  private soloSearchHold(): "limit" | "battery" | "off" | null {
    const driver = this.gores;
    if (this.cfg.second === true || !this.soloRun() || driver === null || !this.soloSearchSpent || driver.solution?.complete === true) return null;

    if (this.phase !== "online") return null;
    const budget = this.cfg.soloSearchBudgetMs;
    return budget !== undefined && budget <= 0 ? "off" : this.batteryLow() ? "battery" : "limit";
  }

  private soloSearchMore(): string {

    if (this.phase !== "online") return "search more: the bot is not in the game; say it again once it is";
    const hold = this.soloSearchHold();
    const driver = this.gores;
    if (hold === null || driver === null) return "search more: nothing to go on with (the solo race's search of this map was not stopped)";
    if (hold === "off") return "search more: the search is off (!searchlimit 0): choose a limit first";
    if (hold === "battery") return `search more: the phone's battery is below ${BATTERY_LOW_PCT}% and not charging`;
    const never = this.threadRefusal(driver.col);
    if (never !== null) return `search more: no route is solved on this map on the live clock (its clockwork never repeats: ${never})`;
    const key = this.goresKey;
    const dir = this.goresDir();
    const source = this.styleSourceOf(driver.col);
    let stored = dir === null ? null : loadSolution(dir, key);

    const live = this.clockRunLive(driver.col);
    if (stored !== null && (stored.complete || source === null || !solutionFits(stored, source) || clockBaseMismatch(stored, driver.col) !== null || clockOutMismatch(stored, driver.col, live) !== null || (live && clockDependent(driver.col) && stored.clockOut !== false))) stored = null;
    stored ??= driver.solution;
    this.soloSearchBaseMs = 0;
    this.soloSearchLastMs = 0;
    this.soloSearchSpent = false;
    this.goresRestartAt = -1;
    this.goresRestartWait = GORES_RESTART_MS;
    this.goresFailSaid = false;
    this.goresGaveUpSaid = false;
    this.goresDoneSeen = false;
    this.goresHost ??= new GoresSolveHost({ plays: (sol) => this.goresPlays(sol), polish: this.goresPolishes() });
    this.goresThrottle(this.fighting());
    this.startThread(this.goresHost, driver.col, key, stored, null, stored);
    const b = this.cfg.soloSearchBudgetMs;
    this.emit("event", b === undefined ? t("ddrace: поиск маршрута этой карты запущен снова, с найденного места") : t("ddrace: поиск маршрута этой карты запущен снова, с найденного места: ещё до {n} мин", { n: Math.round(b / 60_000) }));
    return `search more: on again from ${stored === null ? 0 : stored.sections.length} sections${b === undefined ? "" : `, up to ${Math.round(b / 60_000)} min more`}`;
  }

  private goresRestart(driver: GoresDriver, host: GoresSolveHost): void {
    const now = Date.now();
    if (this.goresRestartAt < 0) {
      this.goresRestartAt = now + this.goresRestartWait;
      return;
    }
    if (now < this.goresRestartAt) return;

    if (this.threadRefusal(driver.col) !== null) return;
    this.goresRestartAt = -1;
    this.goresRestartWait = Math.min(this.goresRestartWait * 2, GORES_RESTART_MAX_MS);
    this.goresFailSaid = false;
    this.emit("event", this.styled(t("горес: поток решения потерян, запускаю его снова с того места, где он остановился")));
    this.goresThrottle(this.fighting());
    this.startThread(host, driver.col, this.goresKey, host.solution(), null, host.solution() ?? driver.solution);
    const dir = this.goresDir();
    const source = this.ddraceOn && !this.soloRun() ? null : this.styleSourceOf(driver.col);

    if (dir !== null && source !== null && this.cfg.goresPack !== false && this.cfg.goresPolish !== false && driver.solution?.complete !== true && !this.clockRunLive(driver.col)) {
      goresPackMisses.delete(this.goresKey);
      this.fetchGoresPack(driver.col, this.goresKey, dir, driver, source);
    }
  }

  private goresPackAgain(col: Collision, gores: GoresDriver): void {
    if ((!this.ddraceOn || this.soloRun()) && this.cfg.goresPolish !== false && this.cfg.goresPack !== false && this.goresPackFlight !== gores && !(gores.solution !== null && gores.solution.complete) && this.goresHost?.solution()?.complete !== true && !(this.goresBetter?.complete === true) && !this.clockRunLive(col)) {
      const dir = this.goresDir();
      const source = this.styleSourceOf(col);
      if (dir !== null && source !== null && goresPackMisses.has(this.goresKey) && goresPackMissOver(this.goresKey)) this.fetchGoresPack(col, this.goresKey, dir, gores, source);
    }
  }

  private solveStatus(host: GoresSolveHost): GoresSolveStatus {
    const st = host.status();
    if (!this.soloRun()) return st;
    let out = st;
    const p = st.progress;
    if (p !== undefined) {
      const rest = { ...p };
      delete rest.etaMs;
      const long = st.state === "solving" && p.phase === "search" && p.elapsedMs >= SOLO_LONG_SEARCH_MS;

      const offline = p.paused && this.searchOffline();
      out = { ...out, progress: { ...rest, ...(long ? { long: true as const } : {}), ...(offline ? { offline: true as const } : {}) } };
    }
    if (st.state === "failed" && !host.threadLost) out = { ...out, text: t("бот не проходит эту карту: поиск остановился, найдено участков: {n} из {m}", { n: st.done, m: st.total }) };
    return out;
  }

  private goresWalk(gores: GoresDriver, self: TeeState | null): string {
    const doing = this.styled(gores.doing(self)) + this.goresStuckText();
    const st = this.goresHost === null ? undefined : this.solveStatus(this.goresHost);
    if (st === undefined || st.state !== "solving" || st.progress === undefined) return doing;
    return `${solveLine(st.progress, t)} -- ${doing}`;
  }

  private solveNews(key: string, st: GoresSolveStatus): void {
    const now = Date.now();
    if (now < this.solveNewsAt) return;
    this.solveNewsAt = now + 1000;
    const news = { key, state: st.state, complete: st.complete, ...(st.progress === undefined ? {} : { progress: st.progress }) };
    const logged = this.solveLog.next(news, now);
    if (logged !== null) {
      this.solveLog.sent(now);
      const line = eventLineOf(logged, t);
      if (line !== "") this.emit("event", this.styled(line));
    }
    if (this.cfg.solveChat !== true || this.cfg.second === true) return;
    const said = this.solveChat.next(news, now);
    if (said !== null && this.say(chatLineOf(said), true)) this.solveChat.sent(now);
  }

  private goresStuckText(): string {
    const st = this.goresHost?.status();
    if (st === undefined || st.stuckMs === undefined) return "";
    return ` -- ${t("застрял на участке {n} уже {m} мин", { n: st.done + 1, m: Math.floor(st.stuckMs / 60_000) })}`;
  }

  private ddraceStuckNote(): void {
    const st = this.goresHost?.status();
    const ms = st?.stuckMs ?? 0;
    if (ms === 0) this.ddraceStuckSaid = false;
    if (!this.ddraceOn || st === undefined || this.ddraceStuckSaid || ms < DDRACE_STUCK_NOTE_MS) return;
    this.ddraceStuckSaid = true;

    if (this.soloRun()) {
      this.emit("event", t("ddrace: участок {n} не решается уже {m} мин, решение продолжается", { n: st.done + 1, m: Math.floor(ms / 60_000) }));
      return;
    }
    this.emit("event", t("ddrace: участок {n} не решается уже {m} мин: возможно, этой карте нужны оба бота вместе, решение продолжается", { n: st.done + 1, m: Math.floor(ms / 60_000) }));
  }

  private ddraceNoCourseText(why: string): string {

    if (why === this.clockRefusal(this.world.collision, false)) return asDdrace(why);
    return why === DDRACE_HINT_TIMEOUT_WHY
      ? t("ddrace: поиск трассы не уложился в {m} мин, остановлен: загрузи карту заново, и он начнётся снова", { m: Math.round((this.ddraceHint?.maxMs ?? DDRACE_HINT_MAX_MS) / 60_000) })
      : t("ddrace: на этой карте нет рейс-трассы (причина: {why})", { why });
  }

  private ddraceCourseReady(col: Collision): boolean {
    const a = this.ddraceAnswer(col);
    if (a === null) {
      if (!this.ddraceBuildSaid) {
        this.ddraceBuildSaid = true;
        this.emit("event", t("ddrace: строю трассу…"));
      }
      this.ddraceHold = { why: "build", tick: this.world.tick };
      this.idle();
      return false;
    }
    if (a.has) return true;
    if (!this.ddraceNoMapSaid) {
      this.ddraceNoMapSaid = true;
      this.emit("event", this.ddraceNoCourseText(a.why));
    }
    this.goresCommand(false);
    this.idle();
    return false;
  }

  private noteGoresNeed(): void {
    if (this.timing === null) return;
    const now = Date.now();
    const need = this.timing.clock.needAt(1);
    const last = this.goresNeeds[this.goresNeeds.length - 1];
    if (last !== undefined && now - last.at < 1000) last.need = Math.max(last.need, need);
    else this.goresNeeds.push({ at: now, need });
    while (this.goresNeeds.length > 0 && now - this.goresNeeds[0].at > GORES_NEED_MS) this.goresNeeds.shift();
  }

  private driveDuo(client: TwClient, self: TeeState, duo: DuoDriver): void {
    this.askShowOthers(client);
    const held = this.timing !== null && this.inputTimingOn && INPUT_TIMING_STAMP && this.timing.clock.fixedHold !== null;
    if (!held) {

      if (!this.duoNoTimingSaid) {
        this.duoNoTimingSaid = true;
        this.emit("event", t("ddrace: общий маршрут играется только с входным таймингом (!timing on), бот стоит"));
      }
      this.idle();
      return;
    }
    this.duoNoTimingSaid = false;

    if (this.teamGate(client, self, duo.phaseName === "wait")) {
      this.idle();
      return;
    }

    if (duo.clockLocked && duo.meetsTeamPick && duo.phaseName !== "go" && this.clockTeamHold(duo.col)) return;
    const tick = this.world.tick;
    const id = this.partnerOnServer();
    const partner = id < 0 ? null : (this.world.getTee(id) ?? null);
    duo.noteKill(this.lastKillTick);
    this.noteGoresNeed();
    const lag = this.goresLag;

    try {
      const soonest = this.timing?.soonest() ?? null;
      for (const m of duo.catchUp(self, tick, lag, soonest ?? undefined)) {
        this.goresSendTick = m.tick;
        this.sendDuoInput(client, m.input, self.activeWeapon);
      }
    } finally {
      this.goresSendTick = null;
    }
    const was = duo.phaseOfRace;
    const teeWas = duo.role;
    const r = duo.step(self, partner, tick, lag, id >= 0, this.duoIdsFor(id));
    if (duo.role !== teeWas) this.duoSwapped(duo);
    for (const m of r.send) {
      try {
        this.onDuo?.(m);
      } catch {

      }
    }
    if (r.lagPlus > 0) {
      this.goresLag += r.lagPlus;
      if (this.timing !== null) this.timing.clock.fixedHold = this.goresLag;
    }
    for (const n of duo.takeNotes()) this.log(`duo: ${n}`);
    this.sayClockStuck(duo.clockStuck, duo.clockOrigin);
    if (duo.gaveUp !== this.duoGaveUpSaid) {
      this.duoGaveUpSaid = duo.gaveUp;
      if (duo.gaveUp) this.emit("event", t("ddrace: общий маршрут раз за разом не начинается или срывается, боты стоят и попробуют снова чуть позже"));
    }
    if (was !== "done" && duo.phaseOfRace === "done") {
      this.goresFinish = { at: tick, bot: duo.clock.time };
      this.team?.noteFinished(tick);
    }
    this.settleGoresFinish();
    if (r.kill && tick - this.lastKillTick >= KILL_COOLDOWN_TICKS && this.sendKill(client)) {
      this.lastKillTick = tick;
      this.stats.selfKills++;
    }
    this.sendDuoInput(client, r.input, self.activeWeapon);
  }

  private sendDuoInput(client: TwClient, input: PlayerInput, activeWeapon: number): void {
    this.duoLiteral = true;
    try {
      this.applyInput(client, input, activeWeapon, "nav");
    } finally {
      this.duoLiteral = false;
    }
  }

  private driveGores(client: TwClient, self: TeeState): void {
    const col = this.world.collision;

    if (this.duo !== null && this.duo.col === col) {
      this.driveDuo(client, self, this.duo);
      return;
    }
    if (this.gores === null || this.gores.col !== col) {

      if (this.ddraceOn && this.soloRace()) {
        const teamWhy = this.soloTeamRefusal(col);
        if (teamWhy !== null) {
          if (!this.soloTeamSaid) {
            this.soloTeamSaid = true;
            this.emit("event", teamWhy);
          }
          this.goresCommand(false);
          this.idle();
          return;
        }
      }

      if (this.ddraceOn && this.shippedDuoRoute(col) === null && !this.ddraceCourseReady(col)) return;
      if (!this.startGores(col)) {
        if (!this.goresNoMapSaid) {
          this.goresNoMapSaid = true;

          this.emit("event", this.styled((this.ddraceOn && this.soloRace() ? this.soloClockWait(col) : this.clockRefusal(col, true)) ?? t("горес: на этой карте нет gores-трассы, бот ждёт (!style default, чтобы играть как обычно)")));
        }
        this.idle();
        return;
      }
      this.goresNoMapSaid = false;
    }
    const gores = this.gores;
    if (gores === null) return;
    if (this.goresHost !== null && this.goresHost.state !== "off" && this.drainGores(gores, this.goresHost)) {

      this.idle();
      return;
    }
    this.ddraceStuckNote();

    if (this.cfg.goresPolish === false && !(gores.solution !== null && gores.solution.complete)) this.goresPeekFile();
    this.goresPackAgain(col, gores);

    if (this.ddraceOn && !this.soloRace()) {
      if (this.partnerOnServer() < 0) {
        if (!this.ddracePartnerGone) {
          this.ddracePartnerGone = true;
          this.ddracePartnerGoneTick = this.world.tick;
          this.emit("event", this.cfg.second === true ? t("ddrace: первого бота нет на сервере, бот стоит, пока тот не вернётся") : t("ddrace: второго бота нет на сервере, бот стоит, пока тот не вернётся"));
        }
        this.ddraceHold = { why: "mate", tick: this.world.tick };
        this.idle();
        return;
      }
      if (this.ddracePartnerGone) {
        this.ddracePartnerGone = false;
        const held = this.world.tick - this.ddracePartnerGoneTick;
        gores.resume(this.world.tick);

        if (held > DDRACE_HOLD_RESTART_TICKS && gores.restart()) this.log(`ddrace: held for ${held} ticks mid-run, starting the run again`);
        this.emit("event", this.cfg.second === true ? t("ddrace: первый бот снова на сервере, бег продолжается") : t("ddrace: второй бот снова на сервере, бег продолжается"));
      }
    }
    if (this.ddraceOn && !this.soloRace()) this.askShowOthers(client);

    if (this.ddraceOn && !this.soloRace() && this.teamGate(client, self, gores.phase === "start")) {
      this.idle();
      return;
    }

    if (this.goresWaitsForOthers(self, gores)) {
      this.idle();
      return;
    }

    if (this.ddraceOn) gores.setPartner(this.partnerForPrediction());
    if (this.soloRun() && !this.soloMateSaid && gores.firesTape && this.partnerForPrediction() !== null) {
      this.soloMateSaid = true;
      this.emit("event", t("ddrace: второй бот на сервере, маршрут со стрельбой стоит, пока он здесь: выключи второго бота"));
    }
    const was = gores.phase;
    gores.noteKill(this.lastKillTick);

    const held = this.timing !== null && this.inputTimingOn && INPUT_TIMING_STAMP && this.timing.clock.fixedHold !== null;

    if (gores.clockLocked && !held) {
      if (!this.clockNoTimingSaid) {
        this.clockNoTimingSaid = true;
        this.emit("event", this.styled(t("горес: маршрут по часам сервера играется только с входным таймингом (!timing on), бот стоит")));
      }
      this.goresClockHeld = true;
      this.idle();
      return;
    }
    this.clockNoTimingSaid = false;

    if (gores.clockLocked && gores.meetsTeamPick && gores.startTick < 0) {

      if (this.ddraceOn && !this.soloRace()) {
        const text = t("ddrace: {what} этой карты выбирают одну цель на команду, а оба бота в одной команде: сольный маршрут здесь не играется", { what: pickKinds(gores.col) });
        const key = `${this.mapName()}|${gores.clockOriginTick}`;
        if (this.pairPickSaid !== key) {
          this.pairPickSaid = key;
          this.log("live clock: the solo route meets a dragger or a turret, which pick their tee per DDRace team, and both bots are in one team: the route is not played");
          this.emit("event", text);
        }
        this.clockHold = { text, tick: this.world.tick };
        this.goresClockHeld = true;
        this.idle();
        return;
      }

      if (this.clockTeamGate(client, self, gores.col) || this.clockTeamHold(gores.col, true)) {
        this.goresClockHeld = true;
        return;
      }
    }

    gores.strangersMayPick(gores.clockLocked && gores.meetsTeamPick && this.teamPickOpen());

    if (this.goresClockHeld) {
      this.goresClockHeld = false;
      gores.resume(this.world.tick);
    }
    const lag = held ? this.goresLag : this.lagTicks();
    if (held) this.noteGoresNeed();

    if (held) {
      try {

        const soonest = this.timing?.soonest() ?? null;
        for (const m of gores.catchUp(self, this.world.tick, lag, soonest ?? undefined)) {
          this.goresSendTick = m.tick;
          this.sendGoresInput(client, m.input, self.activeWeapon, gores.firesTape);
        }
      } finally {
        this.goresSendTick = null;
      }
    }
    const r = gores.step(self, this.world.tick, lag);

    if (r.lagPlus !== undefined && r.lagPlus > 0 && this.timing !== null) {
      this.goresLag += r.lagPlus;
      this.timing.clock.fixedHold = this.goresLag;
    }
    this.sayClockStuck(gores.clockStuck, gores.clockLocked ? gores.clockOriginTick : -1, gores.clockStuckNotQuiet);
    if (gores.gaveUp && !this.goresGaveUpSaid) {
      this.goresGaveUpSaid = true;
      this.emit("event", this.styled(t("горес: маршрут не проходится, бот ждёт")));
    } else if (!gores.gaveUp) this.goresGaveUpSaid = false;

    if (gores.cutBefore !== this.goresCutSaid) {
      this.goresCutSaid = gores.cutBefore;
      if (gores.cutBefore >= 0) this.emit("event", t("ddrace: участок {k} три раза подряд срывается: бот бегает маршрут до него и пробует участок снова, когда маршрут меняется или чуть позже", { k: gores.cutBefore + 1 }));
    }
    for (const n of gores.takeNotes()) this.log(`gores: ${n}`);
    if (was !== "done" && gores.phase === "done") {
      this.goresFinish = { at: this.world.tick, bot: gores.clock.time };
      this.team?.noteFinished(this.world.tick);
    }
    this.settleGoresFinish();

    if (r.kill && this.world.tick - this.lastKillTick >= gores.killCooldown && this.sendKill(client)) {
      this.lastKillTick = this.world.tick;
      this.stats.selfKills++;
    }

    if (held && gores.searchedWalk) {
      try {
        this.goresSendTick = this.world.tick;
        this.sendGoresInput(client, r.input, self.activeWeapon, gores.firesTape);
      } finally {
        this.goresSendTick = null;
      }
      return;
    }
    this.sendGoresInput(client, r.input, self.activeWeapon, gores.firesTape);
  }

  private sendGoresInput(client: TwClient, input: PlayerInput, activeWeapon: number, fires: boolean): void {
    this.firesTape = fires;
    try {
      this.applyInput(client, input, activeWeapon, "nav");
    } finally {
      this.firesTape = false;
    }
  }

  private connect(): void {
    const client = this.client;
    if (!client || this.stopping) return;
    if (client.State !== teeworlds.Protocol.States.STATE_OFFLINE) return;

    if (this.proxyFresh) {
      this.proxyFresh = false;
      const c = client as unknown as { socket?: { close?: () => void } };
      if (c.socket !== undefined) {
        try {
          c.socket.close?.();
        } catch {

        }
        c.socket = undefined;
      }
    }
    this.phase = "connecting";
    this.noReconnect = false;
    this.announceVersion(client);
    this.log(`connecting to ${this.cfg.host}:${this.cfg.port} as '${this.cfg.name}'`);

    const typed = this.cfg.host.trim();
    const host = typed.startsWith("[") && typed.endsWith("]") ? typed.slice(1, -1) : typed;
    const kind = isIP(host);

    this.remoteName = null;
    if (kind === 0 && this.proxyRemoteDns && host !== "") {
      this.remoteName = host;
      (client as unknown as { host: string }).host = REMOTE_PLACEHOLDER;
      this.connectNow(client);
      return;
    }
    if (kind === 4) {
      (client as unknown as { host: string }).host = host;
      this.connectNow(client);
      return;
    }

    (client as unknown as { clearAllIntervals?: () => void }).clearAllIntervals?.();
    if (kind === 6) {
      this.connectTo(client, host);
      return;
    }
    const resolve = this.cfg.resolveHost ?? lookupServer;
    void Promise.resolve()
      .then(() => resolve(host))
      .then(
        (address) => {
          if (this.stopping || this.client !== client || client.State !== teeworlds.Protocol.States.STATE_OFFLINE || this.phase !== "connecting") return;
          this.connectTo(client, address);
        },
        (err: unknown) => {
          if (this.stopping || this.client !== client || client.State !== teeworlds.Protocol.States.STATE_OFFLINE || this.phase !== "connecting") return;
          this.stats.errors++;
          this.emit("event", t("не удалось найти {host}: {err}", { host: this.cfg.host, err: err instanceof Error ? err.message : String(err) }));
          this.onDisconnect(`could not resolve ${this.cfg.host}`, false);
        },
      );
  }

  private connectTo(client: TwClient, address: string): void {
    const v4 = isIPv6(address) ? mappedV4(address) : null;
    if (!isIPv6(address) || v4 !== null) {
      (client as unknown as { host: string }).host = v4 ?? address;
      this.connectNow(client);
      return;
    }
    const proxied = typeof this.cfg.proxy === "string" && this.cfg.proxy.trim() !== "";
    if (!proxied && (this.ipv6Ready ??= patchSocketFamily()) === false) {

      const reason = `IPv6 server addresses cannot be played: the network library would not take an IPv6 socket, use the server's IPv4 address (${this.cfg.host})`;
      this.stats.errors++;
      this.emit("event", t("{host} -- адрес IPv6, а сетевая библиотека не открыла для него IPv6-сокет; нужен IPv4-адрес этого сервера", { host: this.cfg.host }));
      this.phase = "offline";
      this.lastDisconnect = reason;
      this.noReconnect = true;

      if (this.cfg.reconnect === false) {
        const waiter = this.startWaiter;
        this.startWaiter = undefined;
        waiter?.reject(new Error(reason));
      }
      return;
    }
    const v6 = canonIp(address);
    (client as unknown as { host: string }).host = v6;
    if (proxied) {
      this.connectNow(client);
      return;
    }
    const reach = this.cfg.reachV6 ?? reachV6;
    void Promise.resolve()
      .then(() => reach(v6, this.cfg.port))
      .then(
        (code) => code,

        () => null,
      )
      .then((code) => {
        if (this.stopping || this.client !== client || client.State !== teeworlds.Protocol.States.STATE_OFFLINE || this.phase !== "connecting") return;
        if (code === null) {
          this.connectNow(client);
          return;
        }

        this.stats.errors++;
        this.emit("event", t("нет связи по IPv6 с {host} ({err}): у этого компьютера, похоже, нет IPv6; нужен IPv4-адрес этого сервера", { host: this.cfg.host, err: code }));
        this.onDisconnect(`no IPv6 route to ${this.cfg.host} (${code})`, false);
      });
  }

  private connectNow(client: TwClient): void {

    const target = (client as unknown as { host: string }).host;
    if (heldAddress(target) || heldName(this.cfg.host) || (this.remoteName !== null && heldName(this.remoteName))) {
      const wait = (client.options?.timeout ?? 15000) + 2500;
      const timer = setTimeout(() => {
        if (this.stopping || this.client !== client || this.phase !== "connecting") return;
        this.onDisconnect(`Timed Out. (no packets received for ${wait}ms)`, false);
      }, wait);
      timer.unref();
      return;
    }
    client.connect().catch((err: unknown) => {
      this.stats.errors++;
      this.emit("event", t("не удалось подключиться к {host}:{port}: {err}", { host: this.cfg.host, port: this.cfg.port, err: String(err) }));
      this.onDisconnect(`connect failed: ${String(err)}`, false);
    });
  }

  private netWatchStart(): void {
    if (this.cfg.netWatch !== true || this.netWatchTimer !== undefined) return;
    if (typeof this.cfg.proxy === "string" && this.cfg.proxy.trim() !== "") return;
    this.netWatch ??= new NetWatch({
      now: () => Date.now(),
      lastRecv: () => {
        const at = (this.client as unknown as { lastRecvTime?: unknown } | null)?.lastRecvTime;
        return this.phase === "online" && !this.stopping && !this.netChanging && typeof at === "number" ? at : null;
      },
      target: () => {
        const host = (this.client as unknown as { host?: unknown } | null)?.host;
        return typeof host === "string" && isIP(host) !== 0 ? { host, port: this.cfg.port } : null;
      },
      dead: (ms) => {
        this.log(`net watch: the server answers a question from a new socket while the connection has been silent for ${ms}ms`);
        this.networkChanged("silent");
      },
    });
    this.netWatchTimer = setInterval(() => this.netWatch?.tick(), NET_WATCH_TICK_MS);
    this.netWatchTimer.unref();
  }

  private netWatchStop(): void {
    if (this.netWatchTimer !== undefined) clearInterval(this.netWatchTimer);
    this.netWatchTimer = undefined;
    this.netWatch?.stop();
  }

  networkChanged(why: "report" | "silent" = "report"): boolean {
    const client = this.client;
    if (!client || this.stopping || this.noReconnect || this.cfg.reconnect === false || this.netChanging) return false;

    if (why === "report" && Date.now() - this.lastNetReportMs < NET_REPORT_MIN_MS) return false;
    const again = (): void => {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
      }
      const at = Date.now();
      if (at - this.lastNetResetMs >= NET_REPORT_MIN_MS) {
        this.reconnectDelayMs = RECONNECT_MIN_MS;
        this.lastNetResetMs = at;
      }
      this.connect();
    };
    if (this.phase === "offline") {
      if (!this.reconnectTimer) return false;
      if (why === "report") this.lastNetReportMs = Date.now();
      again();
      return true;
    }
    const lib = client as unknown as { _Disconnect?: (closeSocket: boolean) => Promise<unknown>; socket?: { removeAllListeners?: (e: string) => void; close?: () => void } };
    if (typeof lib._Disconnect !== "function" || client.State === teeworlds.Protocol.States.STATE_OFFLINE) return false;
    this.netChanging = true;
    if (why === "report") this.lastNetReportMs = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, NET_GOODBYE_MS);
    });

    const bye = Promise.resolve()
      .then(() => lib._Disconnect?.(false))
      .then(
        () => {},
        () => {},
      );
    void Promise.race([bye, waited]).then(() => {
      if (timer) clearTimeout(timer);
      this.netChanging = false;
      if (this.stopping || this.client !== client) return;
      try {
        lib.socket?.removeAllListeners?.("message");
        lib.socket?.close?.();
      } catch {

      }
      lib.socket = undefined;

      this.lastLossMs = Date.now();
      this.onDisconnect(why === "silent" ? t("сервер отвечает, а соединение молчит: подключаюсь заново") : t("сеть сменилась: подключаюсь заново"), false);
      if (this.noReconnect || this.stopping) return;
      again();
    });
    return true;
  }

  phoneReport(raw: unknown): { ok: true; reconnect: boolean } {
    const r = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    if (r.present !== undefined || r.battery !== undefined) {
      const level = typeof r.battery === "number" && Number.isFinite(r.battery) ? Math.round(r.battery) : -1;
      const read = r.present === true ? level >= 0 && level <= 100 : r.present === undefined && level >= 1 && level <= 100 && typeof r.charging === "boolean";
      this.phoneInfo = { battery: read ? level : null, charging: read && r.charging === true, unrestricted: typeof r.unrestricted === "boolean" ? r.unrestricted : null, at: Date.now() };
    }
    return { ok: true, reconnect: r.net === true ? this.networkChanged("report") : false };
  }

  private batteryLow(): boolean {
    const p = this.phoneInfo;
    return p !== null && p.battery !== null && !p.charging && p.battery < BATTERY_LOW_PCT && Date.now() - p.at < PHONE_REPORT_FRESH_MS;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.stopping) return;
    const delay = jitteredDelay(this.reconnectDelayMs, this.cfg.random);
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, RECONNECT_MAX_MS);
    this.log(`reconnecting in ${delay}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, delay);
  }

  private announceVersion(client: TwClient): void {
    const opts = client.options;
    if (opts === undefined) return;
    if (this.builtVersion === null) this.builtVersion = opts.ddnet_version;
    const v = this.newerClientFor.has(`${this.cfg.host}:${this.cfg.port}`) ? FALLBACK_CLIENT_VERSION : this.builtVersion;
    opts.ddnet_version = v;
    this.announced = v?.version ?? 0;
  }

  private onConnected(): void {
    const client = this.client;
    if (!client) return;
    this.phase = "online";
    this.identityAt = Date.now();
    this.nickBackAsked = false;
    this.reconnectDelayMs = RECONNECT_MIN_MS;
    this.netWatchStart();
    this.ownId = -1;
    this.targetId = -1;
    this.lastPos = null;
    this.wasAlive = false;
    this.teamsState = null;
    this.team?.setTeams(null);
    this.clockTeam?.setTeams(null);
    this.teamLeave = null;
    this.killFb.reset();
    this.fbAlive = false;
    this.lastKillCommandTick = -Infinity;
    this.lastKillCommandForRoute = false;
    this.serverPaused = false;
    this.wantSpectate = false;

    this.answerEmote = null;

    this.endDuelScore();
    this.duelSeen = false;
    this.duelForSince = -1;
    this.duelAnsweredMs = 0;
    this.duelChallenger = "";
    this.armAcceptUntil = 0;
    this.navPending = this.cfg.goto !== undefined && this.cfg.goto.trim().length > 0;
    this.announceFresh = true;
    client.movement.FlagPlaying(true);
    client.movement.SetAim(0, -1);

    this.lastWire = null;
    this.idle();

    client.game.Say("/showall 1");
    this.showAll = "sent";
    this.log(`connected (map '${client.map?.map_name ?? "?"}')`);
    if (!this.collisionReady) this.refreshCollision();
    const waiter = this.startWaiter;
    this.startWaiter = undefined;
    waiter?.resolve();
  }

  private onDisconnect(reason: string, fromServer: boolean): void {
    this.endDuelScore();

    for (const t of this.replyTimers) clearTimeout(t);
    this.replyTimers.clear();
    this.lastReplyMs.clear();
    this.lastSeenDist.clear();
    this.planSim = null;

    this.sent = [];

    this.broadcast = null;

    this.serverTuning = null;

    if (this.cfg.soloSearchBudgetMs !== undefined && this.soloRun()) this.goresHost?.setPaused(true);

    if (typeof this.cfg.proxy === "string" && this.cfg.proxy.trim() !== "") this.proxyFresh = true;

    const here = `${this.cfg.host}:${this.cfg.port}`;
    const newer =
      !this.stopping && this.phase === "connecting" && this.client?.options !== undefined && fallsBackOnDrop(reason, fromServer, this.announced, this.cfg.protocolVersion);
    if (newer) this.newerClientFor.add(here);

    if (fromServer && this.cfg.autoServer === true && !newer && bannedOrKicked(reason) && this.switchRequested !== null && !this.stopping) {
      void import("./serverPick.ts")
        .then(({ addAvoid }) => {
          if (this.cfg.autoAvoidFile !== undefined) addAvoid(this.cfg.autoAvoidFile, here, 60 * 60_000);
        })
        .catch(() => {})
        .finally(() => {
          this.emit("event", t("{addr} забанил или кикнул нас, выбираю другой сервер", { addr: here }));
          this.switchRequested?.();
        });
    }

    if (this.phase === "offline") return;
    this.phase = "offline";
    this.lastPos = null;

    if (!fromServer && reason.startsWith("Timed Out")) this.lastLossMs = Date.now();

    this.emit("event", t(fromServer ? "отключён СЕРВЕРОМ: {reason}" : "отключился: {reason}", { reason: reason || t("(причина не указана)") }));
    this.lastDisconnect = reason || (fromServer ? "kicked, no reason given" : "connection lost");
    if (this.stopping) return;
    this.stats.disconnects++;

    if (newer) {
      const v = FALLBACK_CLIENT_VERSION;
      this.emit("event", t("{here} просит более новый клиент: переподключается как DDNet {release} ({version}), запомнено для этого сервера", { here, release: v.release_version, version: v.version }));
      this.reconnectDelayMs = RECONNECT_MIN_MS;
      this.scheduleReconnect();
      return;
    }

    if (fromServer && bannedOrKicked(reason)) {

      if (needsOfficialClient(reason)) {
        this.emit("event", t("{addr} пускает только официальный клиент DDNet, поэтому бот не может играть на этом сервере", { addr: here }));
      }
      this.lastDisconnect = `banned or kicked by the server: ${reason} -- not reconnecting, restart the bot to try again`;
      this.noReconnect = true;
      this.emit("event", this.lastDisconnect);

      if (this.cfg.reconnect === false) {
        const w = this.startWaiter;
        this.startWaiter = undefined;
        w?.reject(new Error(this.lastDisconnect));
      }
      return;
    }
    if (this.cfg.reconnect === false) {
      this.noReconnect = true;
      const waiter = this.startWaiter;
      this.startWaiter = undefined;
      waiter?.reject(new Error(`connection to ${this.cfg.host}:${this.cfg.port} lost: ${reason}`));
      return;
    }
    this.scheduleReconnect();
  }

  private onBroadcast(text: string): void {
    const raw = String(text);
    const clean = cleanBroadcast(raw);
    this.broadcast = clean.trim() === "" ? null : { text: clean, at: performance.now() };
    const alert = alertFromBroadcast(raw);
    if (alert !== null) this.onAlert(alert);
  }

  private broadcastNow(): { text: string; age: number } | null {
    const b = this.broadcast;
    if (b === null) return null;
    const age = Math.max(0, Math.round(performance.now() - b.at));
    return age < BROADCAST_MS ? { text: b.text, age } : null;
  }

  private onAlert(alert: Alert): void {

    const text = Array.from(alert.text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/ {2,}/g, " ").trim()).slice(0, 500).join("");
    if (text === "") return;
    this.emit("event", alert.kind === "moderator" ? t("Предупреждение модератора: {text}", { text }) : t("Оповещение сервера: {text}", { text }));
  }

  private onKill(kill: TwKill): void {

    this.lastTouch.delete(kill.victim_id);
    this.thawTickById.delete(kill.victim_id);
    if (this.ownId < 0) return;

    const seen = this.lastInputById.get(kill.victim_id);
    if (seen !== undefined) seen.settleUntil = this.world.tick + INPUT_SETTLE_TICKS;

    if (this.follow !== null) {
      if (kill.victim_id === this.follow.id) this.follow.deaths++;
      if (kill.victim_id === this.ownId && this.world.tick - Math.max(this.lastKillTick, this.lastKillCommandTick) > 50) this.follow.selfDeaths++;
    }
    if (kill.victim_id === this.ownId) {
      this.stats.deaths++;
      this.killFb.onDead(this.world.tick);
      this.fbAlive = false;

      if (this.wbWalk && this.world.tick - this.routeKillTick > 50 && this.world.tick - this.lastOwnerKillTick > 50 && !(this.lastKillCommandForRoute && this.world.tick - this.lastKillCommandTick <= 50)) this.noteWbWalkDeath();

      this.wasAlive = false;
      this.lastPos = null;
      this.wasFrozen = false;
      this.memoryVelTick = -1;
      this.humanEmote("death", kill.killer_id === this.ownId ? EMOTICON_ZZZ : EMOTICON_SORRY);
    } else if (kill.killer_id === this.ownId) {
      this.stats.kills++;
      this.humanEmote("kill", EMOTICON_SPLATTEE);
    } else if (kill.victim_id === this.targetId) {

      this.humanEmote("otherKill", EMOTICON_QUESTION);
    }
  }

  private humanEmote(kind: EmoteEvent, old: number): void {
    if (this.cfg.humanlike === false) {
      this.emote(old);
      return;
    }
    if (this.cfg.emotes === false) return;
    this.humanEmoter().event(kind, this.world.tick);
  }

  private nearestOtherPx(self: TeeState): number {
    let best = Infinity;
    for (const t of this.world.allTees()) {
      if (t.id === self.id || !t.alive) continue;
      const d = vdistance(t.pos, self.pos);
      if (d < best) best = d;
    }
    return best;
  }

  private humanEmoter(): HumanEmoter {
    return (this.emoter ??= new HumanEmoter((this.cfg.humanlikeSeed ?? (Date.now() ^ (this.cfg.name.length * 40503))) ^ 0x656d6f74, (e) => this.emote(e)));
  }

  private emote(emoticon: number): void {
    if (this.cfg.emotes === false) return;

    if (this.answerEmote !== null) return;
    const now = Date.now();
    if (now - this.lastEmoteMs < EMOTE_COOLDOWN_MS) return;
    this.lastEmoteMs = now;
    try {
      this.client?.game.Emote(emoticon);
    } catch {

    }
  }

  private emoteAnswer(emoticon: number): void {
    if (this.cfg.emotes === false) return;
    const at = this.lastEmoteMs + EMOTE_COOLDOWN_MS + EMOTE_SERVER_MARGIN_MS;
    this.answerEmote = { emoticon, atMs: at };
    this.flushAnswerEmote();
  }

  private flushAnswerEmote(): void {
    const a = this.answerEmote;
    if (a === null || Date.now() < a.atMs) return;
    this.answerEmote = null;
    this.lastEmoteMs = 0;
    this.emote(a.emoticon);
  }

  private onServerFinishLine(message: string, ours: string[]): void {
    const fin = parseFinishLine(message);
    if (fin === null || !ours.includes(fin.name)) return;

    this.ownFinishMs = Date.now();
    if (!this.goresOn || (this.gores === null && this.duo === null)) return;
    this.goresServerFinish = { at: this.world.tick, ticks: fin.ticks };
    this.team?.noteServerFinish(this.world.tick);
    this.settleGoresFinish();
  }

  private settleGoresFinish(flush = false): void {
    const tick = this.world.tick;
    const f = this.goresFinish;
    let s = this.goresServerFinish;

    if (s !== null && (tick - s.at >= GORES_FINISH_WAIT_TICKS || tick < s.at)) s = this.goresServerFinish = null;
    if (f === null) return;
    let ticks = f.bot;
    const finisher = this.gores ?? this.duo;
    if (s !== null && finisher !== null) {
      const both = finisher.noteServerTime(s.ticks);
      if (both !== null) {
        ticks = both.server;
        if (both.bot !== both.server) this.log(`gores: the server counted ${both.server} ticks for the finish, the bot ${both.bot}`);
      }
    } else if (!flush && tick - f.at < GORES_FINISH_WAIT_TICKS && tick >= f.at) return;
    this.goresFinish = null;
    this.goresServerFinish = null;
    this.emit("event", this.styled(t("горес: финиш за {s} с", { s: (ticks / 50).toFixed(2) })));
  }

  private onMessage(msg: TwMessage): void {

    if (msg.client_id < 0) {

      if (isKillProtectionNotice(msg.client_id, msg.message)) this.killFb.onNotice();

      if (SHOW_OTHERS_REFUSED.test(msg.message) && this.showOthers !== null && !this.showOthers.refused) {
        this.showOthers.refused = true;
        this.log("ddrace: the server refuses /showothers (sv_show_others 0)");
        this.emit("event", t("ddrace: сервер не даёт видеть игроков в соло-зонах (sv_show_others 0): второго бота там не видно, общий маршрут может не начаться"));
      }
      this.emit("chat", msg.message, t("сервер"), true);

      let muted = mutedSeconds(msg.message) ?? 0;
      const mutedBy = /^'(.+)' has been muted for (\d+) seconds/u.exec(msg.message);
      if (muted === 0 && mutedBy !== null) {
        const cards = this.client?.SnapshotUnpacker?.AllObjClientInfo;
        const ours = [this.serverName(), this.partnerName, cards?.find((c) => c.id === this.ownId)?.name, this.partnerId === null ? undefined : cards?.find((c) => c.id === this.partnerId)?.name];
        if (ours.some((n) => typeof n === "string" && n !== "" && n === mutedBy[1])) muted = Number(mutedBy[2]);
      }
      if (muted > 0) this.chatBudget.hold(muted, Date.now());

      const card = this.client?.SnapshotUnpacker?.AllObjClientInfo?.find((c) => c.id === this.ownId)?.name;
      const end = parseDuelEnd(msg.client_id, msg.message, typeof card === "string" ? [card] : [this.serverName()]);
      if (end !== null) this.onDuelEndLine(end);
      this.onServerFinishLine(msg.message, typeof card === "string" ? [card] : [this.serverName()]);
      this.team?.hear(msg.message, this.teamNames());
      this.clockTeam?.hear(msg.message, this.teamNames());
      this.teamLeave?.hear(msg.message, this.teamNames());
      const answer = this.autoChat.onChat({ from: "", text: msg.message, server: true, me: this.cfg.name, meSaid: this.serverName() });
      if (answer !== null) this.autoSay(answer, msg.message);
      return;
    }
    if (msg.client_id === this.ownId) {
      this.emit("chat", msg.message, this.cfg.name);
      return;
    }

    if (msg.team === CHAT_WHISPER_SENT) {
      this.emit("chat", `[→ ${this.nameOfLive(msg.client_id)}] ${msg.message}`, this.cfg.name);
      return;
    }

    const who = this.serverNameOf(msg.client_id);
    const shown = this.nameOfLive(msg.client_id);
    const whisper = msg.team === CHAT_WHISPER_RECV;

    const mentioned = mentions(msg.message, this.cfg.name, this.nameAlias());
    if (whisper) this.emit("whisper", msg.message, shown);
    else this.emit("chat", `${msg.team === CHAT_TEAM ? "(team) " : ""}${mentioned ? "*" : ""}${msg.message}`, shown);

    if (this.announceOn) {
      this.announcerOf().heard(who, msg.message, whisper, this.world.tick);

      const since = this.world.tick - this.announcePublicTick;
      if (msg.client_id >= 0 && msg.client_id !== this.ownId && !this.isPartnerTee(msg.client_id) && since >= 0 && since <= ANNOUNCE_STOP_WINDOW_TICKS && ANNOUNCE_COMPLAINT.test(msg.message)) {
        this.announcePublicPauseUntil = Date.now() + ANNOUNCE_PUBLIC_PAUSE_MS;
        this.log(`announce: the public line paused for ten minutes (${who} answered it)`);
      }
    }

    if (TOKEN.test(msg.message) && !this.isPartnerTee(msg.client_id)) this.tokenReply(who);
    if (this.onList("ignore", who.trim().toLowerCase(), msg.client_id)) return;
    if (this.ownerOrder(who, msg.message, whisper)) return;
    const answer = this.autoChat.onChat({ from: who, text: msg.message, server: false, me: this.cfg.name, meSaid: this.serverName(), alias: this.nameAlias() });
    if (answer !== null) this.autoSay(answer, whisper ? msg.message : null);
    if (whisper) this.maybeAcceptDuel(msg, who);
    this.maybeAnswerAccusation(msg);
    if (!this.cfg.chat) return;
    const text = msg.message.trim().toLowerCase();
    const me = this.serverName();
    if (text === "!bot") {
      this.say(`${me}: DDNet AI bot (${this.cfg.scripted ? "scripted baseline" : "neural policy"}); commands: !bot !stop !go !stats !reset !hi`, true);
      this.emote(EMOTICON_HEARTS);
    } else if (text === "!stop") {
      this.acting = false;
      this.say(`${me}: stopped (say !go to resume)`, true);
    } else if (text === "!go") {
      this.acting = true;
      this.say(`${me}: resumed`, true);
    } else if (text === "!stats") {
      this.say(`${me}: ${this.statsLine()}`, true);
    } else if (text.startsWith("!try")) {

      this.say(`${me}: ${this.handleConsole(text).split("\n")[0]}`, true);
    } else if (text === "!hi" || text === "!hello" || text === "!привет") {

      this.emoteAnswer(EMOTICON_HEARTS);
      this.say(`${me}: hi`, true);
    } else if (text === "!reset") {

      if (this.serverPaused) {
        this.say(`${me}: paused by the server: no kill sent`, true);
        return;
      }

      const owners = this.owner !== "" && who === this.owner;

      if (!owners && this.duelHoldsKill()) {
        this.say(`${me}: in a duel: no kill sent`, true);
        return;
      }
      if (!owners && this.world.tick - this.lastKillTick < KILL_COOLDOWN_TICKS) {
        this.say(`${me}: reset is on cooldown`, true);
        return;
      }
      this.lastKillTick = this.world.tick;
      this.stuckAnchor = null;
      this.stats.selfKills++;
      this.say(`${me}: resetting (kill + respawn)`, true);

      if (this.sendKill(this.client, owners) && owners) this.lastOwnerKillTick = this.world.tick;
    }
  }

  private readonly tokenSeen = new Map<string, number>();
  private tokenQueue: { text: string; name: string; until: number }[] = [];

  private tokenReply(name: string): void {
    const now = Date.now();
    for (const [k, at] of this.tokenSeen) if (now - at >= TOKEN_COOLDOWN_MS) this.tokenSeen.delete(k);
    const key = name.trim().toLowerCase();
    if (this.tokenSeen.has(key)) return;
    this.tokenSeen.set(key, now);
    const target = whisperTarget(name);
    if (target === null) return;
    this.tokenQueue.push({ text: `/w ${target} ${TOKEN_REPLY}`, name, until: now + TOKEN_RETRY_MS });
    this.sendTokenReplies();
  }

  private sendTokenReplies(): void {
    const now = Date.now();
    this.tokenQueue = this.tokenQueue.filter((p) => p.until > now);
    while (this.tokenQueue.length > 0 && this.say(this.tokenQueue[0].text, true)) {
      this.tokenQueue.shift();
    }
  }

  private announcer: Announcer | null = null;

  private announceFresh = true;
  private announceLookTick = -Infinity;

  private announceHoldMs = 0;

  private announceLastMs = -Infinity;

  private announcePublicMs = -Infinity;
  private announcePublicTick = -Infinity;
  private announcePublicPauseUntil = 0;

  private announcerOf(): Announcer {
    if (this.announcer === null) {

      const file = join(dirname(this.cfg.relationsFile ?? RELATIONS_FILE), ANNOUNCE_FILE_NAME);
      this.announcer = new Announcer({ ownName: this.serverName(), dummyName: this.partnerName, store: announceFileStore(file) });
    }
    return this.announcer;
  }

  private announceNotice(): void {
    if (!this.announceOn) return;
    if (this.cfg.announceSeen === true) {
      this.emit("event", t("сообщения игрокам о боте включены (!announce off, чтобы выключить)"));
      return;
    }
    this.emit("event", t("бот раз в минуту пишет одному игроку в личку, что он бот и где его скачать (каждому один раз). Выключить: переключатель «Сообщать игрокам, где скачать бота» в настройках или !announce off"));
    this.saveSetting("announceSeen", "1");
    this.announceHoldMs = Date.now() + ANNOUNCE_HOLD_MS;
  }

  private announceStep(snap: TwSnapshotUnpacker, ownId: number): void {
    if (!this.announceOn || this.phase !== "online" || this.client === null || this.client === undefined) return;
    const tick = this.world.tick;
    if (this.announceFresh) {
      this.announcerOf().joined(tick);
      this.announceFresh = false;
      this.announceLookTick = -Infinity;
    }
    if (tick < this.announceLookTick) return;
    this.announceLookTick = tick + ANNOUNCE_RETRY_TICKS;
    const now = Date.now();

    if (now < this.announceHoldMs || now - this.announceLastMs < ANNOUNCE_EVERY_TICKS * 20) return;

    if (!this.chatBudget.allows("/w a b", now, true)) return;
    if (now - this.lastChatMs < CHAT_MIN_INTERVAL_MS) return;
    const players = snap.AllObjClientInfo.filter((c) => c.id !== ownId && !this.isPartnerTee(c.id)).map((c) => ({ id: c.id, name: c.name ?? "", clan: c.clan }));
    const announcer = this.announcerOf();
    const out = announcer.next(tick, ownId, players, Math.random);
    if (out === null) {

      if (!announcer.poolEmpty || announcer.humans(players, ownId) === 0) return;
      if (now - this.announcePublicMs < ANNOUNCE_PUBLIC_EVERY_MS || now < this.announcePublicPauseUntil) return;
      if (!this.chatBudget.allows(ANNOUNCE_PUBLIC_TEXT, now, true)) return;
      try {
        this.client.game.Say(ANNOUNCE_PUBLIC_TEXT);
      } catch {
        return;
      }
      this.chatBudget.record(ANNOUNCE_PUBLIC_TEXT, now);
      this.lastChatMs = now;
      this.announcePublicMs = now;
      this.announcePublicTick = tick;
      this.log("announce: said in the public chat (nobody left to whisper)");
      return;
    }

    try {
      this.client.game.Say(out.text);
    } catch {
      return;
    }
    this.chatBudget.record(out.text, now);
    this.lastChatMs = now;
    this.announceLastMs = now;
    this.log(`announce: whispered ${out.name}`);
  }

  private sendKill(client: { game: { Kill(): void } } | null | undefined = this.client, ownerOrdered = false): boolean {
    if (!ownerOrdered && this.duelHoldsKill()) return false;
    try {
      client?.game.Kill();
    } catch {
      return false;
    }
    if (!ownerOrdered) this.killFb.onProtocolKill(this.world.tick);
    return true;
  }

  private duelHoldsKill(): boolean {
    if (!this.duelNow()) return false;
    if (!this.duelKillNoted) {
      this.duelKillNoted = true;
      this.emit("event", t("дуэль: не убивает себя, смерть засчитывается сопернику"));
    }
    return true;
  }

  private sendKillCommand(tick: number, noticed: boolean): void {
    this.lastKillCommandTick = tick;

    this.lastKillCommandForRoute = this.killFb.awaitedTick() === this.routeKillTick;
    try {
      this.client?.game.Say(KILL_COMMAND);
    } catch {

    }
    this.emit("event", noticed ? `the server dropped the kill (kill protection) -> ${KILL_COMMAND}` : `no death ${EFFECT_WAIT_TICKS} ticks after the kill -> ${KILL_COMMAND}`);
    this.log(`kill fallback at tick ${tick}: ${KILL_COMMAND}`);
  }

  private killFallbackStep(tick: number, self: TeeState | undefined): void {
    if (this.serverPaused) {

      this.killFb.cancelPending();
      return;
    }
    const alive = self !== undefined && self.alive;
    if (!alive) this.killFb.onDead(tick);
    else if (!this.fbAlive) {
      const learned = this.killFb.onLifeStarted(tick);
      if (learned !== null) this.emit("event", `kill protection: the server drops Cl_Kill from a life older than ${Math.round(learned.lifeMinutes * 60)}s`);
      this.duelKillNoted = false;
    }
    this.fbAlive = alive;

    const awaited = this.killFb.awaitedTick();
    if (awaited !== null && this.duelHoldsKill()) this.killFb.cancelPending();
    const wasGivingUp = this.killFb.gaveUp();
    if (this.killFb.poll(tick)) this.sendKillCommand(tick, this.killFb.noticed());
    else if (!wasGivingUp && this.killFb.gaveUp()) this.emit("event", `${KILL_COMMAND} sent ${MAX_COMMANDS_PER_LIFE} times without a death: not asking again this life`);
  }

  private say(text: string, automatic = false): boolean {
    if (this.phase !== "online") return false;
    const now = Date.now();
    if (now - this.lastChatMs < CHAT_MIN_INTERVAL_MS) return false;
    if (this.client === undefined || this.client === null) return false;
    const out = this.whisperAsServer(text);
    const held = this.lineHeld(out);
    if (!held && !this.chatBudget.allows(out, now, automatic)) return false;
    this.lastChatMs = now;
    if (held) this.echoLocally(text);
    else {
      this.client.game.Say(out);
      this.chatBudget.record(out, now);
    }
    return true;
  }

  private whisperAsServer(text: string): string {
    const whisper = WHISPER.exec(text.trim());
    const typed = whisper === null ? undefined : (whisper[1] ?? whisper[2]);
    if (whisper === null || typed === undefined) return text;
    const server = this.serverNameFor(typed);
    const target = server === typed ? null : whisperTarget(server);
    return target === null ? text : `/w ${target} ${whisper[3]}`;
  }

  private lineHeld(text: string): boolean {
    if (WHISPER.exec(text.trim())?.[3] === TOKEN_REPLY) return false;
    return holdLine(text);
  }

  private echoLocally(text: string): void {
    const line = text.trim();
    const whisper = WHISPER.exec(line);
    if (whisper !== null) {

      const typed = whisper[1] ?? whisper[2];
      const server = whisper[1] === undefined ? this.serverNameFor(typed).toLowerCase() : "";
      const card = whisper[1] === undefined ? (this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).find((c) => (c.name ?? "").toLowerCase() === server) : undefined;
      const to = whisper[1] ?? (card === undefined ? typed : this.nameOfLive(card.id));
      this.emit("chat", `[→ ${to}] ${whisper[3]}`, this.cfg.name);
    }
    else if (!line.startsWith("/")) this.emit("chat", text, this.cfg.name);
  }

  private onMapChange(change: { map_name: string }): void {

    this.saveRoutes(true);
    this.libBuilder?.cancel();

    if (change.map_name !== this.goresMapName) this.soloSearchKey = "";
    this.dropGores(change.map_name !== this.goresMapName);
    this.goresSrc = null;
    this.stopGoresHint();

    this.ddraceSrc = null;
    if (this.ddraceHint !== null && change.map_name !== this.ddraceHint.map) this.stopDdraceHint();
    this.ddraceBuildSaid = false;
    this.ddraceStuckSaid = false;
    this.ddraceNoMapSaid = false;
    this.ddraceRiskSaid = false;
    this.soloMateSaid = false;
    this.soloTeamSaid = false;

    this.clockTeamSaid = null;
    this.clockTeamHeldAt = -1;
    this.clockHold = null;
    this.clockTeam = null;
    this.clockTeamMap = "";
    this.pairPickSaid = null;
    this.goresTuneSaid = false;
    this.goresWaitNow = false;
    this.collisionReady = false;
    this.lastCollisionTryMs = 0;
    this.announceFresh = true;

    this.onTickReset(0);
    this.targetId = -1;
    this.lastSeenDist.clear();

    if (this.nav !== null) {
      this.emit("event", t("goto: сброшен, карта теперь '{map}'", { map: change.map_name }));
      this.endNav();
    }

    if (this.home !== null) {
      if (this.homeMap === "?") this.homeMap = change.map_name;
      else if (change.map_name !== this.homeMap) {
        this.emit("event", t("дом ({x},{y}) забыт: он был на '{was}', карта теперь '{map}'", { x: this.home.tx, y: this.home.ty, was: this.homeMap, map: change.map_name }));
        this.home = null;
      }
    }

    this.wbDef = null;
    this.wbChooser.reset();

    this.duoLatch = null;

    this.navPending = this.cfg.goto !== undefined && this.cfg.goto.trim().length > 0;

    this.broadcast = null;

    this.abSave();
    this.abMap = null;

    this.showOthers = null;

    this.showAll = "wait";
    this.log(`map change: ${change.map_name}`);
  }

  private refreshCollision(): void {
    const client = this.client;
    if (!client) return;
    const now = Date.now();
    if (now - this.lastCollisionTryMs < COLLISION_RETRY_MS) return;
    this.lastCollisionTryMs = now;
    const collision = mapCollisionFromClient(client, this.cfg.mapDir);
    if (!collision) {
      this.log(
        `no collision grid for map '${client.map?.map_name ?? "?"}' (downloaded ${client.map?.mapBuffer?.length ?? 0} bytes, fallback ${this.cfg.mapDir}); idling`,
      );
      return;
    }
    this.world.setCollision(collision);
    this.collisionReady = true;

    this.liveClock = null;
    this.world.clockOn = false;
    this.liveClockSaid = null;
    this.liveClockLogAt = -1;
    const hadWb = this.wbDef;
    const found = wayblockWithReason(this.mapName(), collision);
    this.wbDef = found.def;
    const key = `${this.mapName()}|${collision.width}x${collision.height}`;
    if (key !== this.wbPauseKey) {

      this.wbWalkFails = 0;
      this.wbPauses = 0;
      this.wbPausedUntilMs = 0;
      this.wbSideRetried = false;
    }
    this.wbPauseKey = key;
    if (this.wbDef === null && hadWb === null && wbMeasuredOn(this.mapName())) {
      this.emit("event", t("ВБ: '{map}' здесь другая версия карты, на которой ВБ измеряли (нет такого зала в тайлах, или отличается точка, якорь верёвки трубы, начало взмаха или выход прохода); не держит его", { map: this.mapName() }));
    } else if (this.wbDef !== null && hadWb !== this.wbDef) {
      const state = this.wbMode === "off" ? t("не держит его (!wb off)") : this.home !== null ? t("не держит, пока задан !home") : t("держит, когда не с кем драться (!wb off, чтобы остановить)");
      const named = this.wbDef.name.toLowerCase() !== this.mapName().trim().toLowerCase();
      const head = named ? t("ВБ на этой карте есть ({wb}); {state}", { wb: this.wbDef.name, state }) : t("ВБ на этой карте есть; {state}", { state });
      this.emit("event", this.wbDef.noRouteNote !== undefined ? t("{head} [{note}]", { head, note: this.wbDef.noRouteNote }) : head);
    }

    const whyKey = `${this.mapKey()}|${collision.width}x${collision.height}`;
    if (this.wbWhyKey !== whyKey) {
      this.wbWhyKey = whyKey;
      const why = found.why;
      if (this.wbDef === null && why !== null && (why.code !== "hall" || wbMeasuredOn(this.mapName()))) this.emit("event", t("ВБ: на карте '{map}' его нет ({check}): {detail}", { map: this.mapName(), check: why.code, detail: why.detail }));
    }

    this.clipRing.clear();
    this.clipMapSet = false;

    const spawns = spawnTiles(collision);
    this.deadCells = spawns.length === 0 ? null : { width: collision.width, cells: deadZone(collision, spawns) };
    let deadCount = 0;
    if (this.deadCells !== null) for (const v of this.deadCells.cells) deadCount += v;
    this.planner?.setDeadZone(this.deadCells);
    this.saveMemory();

    const memoryKey = this.memoryKey(collision);
    this.memoryPath = this.memoryFile(memoryKey);
    this.memory = FreezeMemory.load(this.memoryPath, collision.width, collision.height, memoryKey);
    this.memoryDirty = false;
    this.planner?.setFreezeMemory(this.memory);

    this.mapBestOnMap(memoryKey);
    this.routesMap = this.mapName();
    if (this.cfg.routesDir !== undefined) loadUserLibrary(this.routesFile(this.routesMap));

    const legsWay = this.wbDef?.crossings.some((c) => c.legs !== undefined) === true;
    if (this.walkerMode || legsWay) {
      const def = this.wbDef;
      prepareWalks(this.mapName(), collision, [...(def === null ? [] : wbSides(def).flatMap((s) => sideDef(def, s).spots)), ...autoSpotsUsed(this.mapName(), collision)], def?.crossings ?? []);
    }
    this.startAutoLibrary();
    this.log(
      `collision grid ready: ${collision.width}x${collision.height} tiles` +
        (this.deadCells === null ? "" : `, ${deadCount} of them no way back from (${spawns.length} spawns)`),
    );
  }

  private queueSnapshot(): void {
    this.listenHammerHits();
    const tick = this.client?.currentSnapshotGameTick;
    this.snapTick = typeof tick === "number" ? tick : undefined;
    if (this.snapArrived === 0) this.snapFirstRead = performance.now();
    this.snapArrived++;
    if (this.showAll === "wait") this.showAll = "due";
    if (this.snapQueued) return;
    this.snapQueued = true;
    setImmediate(() => {
      this.snapQueued = false;
      const arrived = this.snapArrived;
      const firstRead = this.snapFirstRead;
      this.snapArrived = 0;
      if (this.stopping || this.client === null) return;
      const t0 = performance.now();
      this.onSnapshot({ tick: this.snapTick });
      let line = this.lag.note(firstRead, arrived, t0, performance.now());

      if (line !== null && this.strong) line += " -- or first the strong mode off (!strong off)";
      if (line !== null) this.log(line);
    });
  }

  private hammerHits: { x: number; y: number; tick: number }[] = [];
  private hammerListenOn: unknown = null;
  private listenHammerHits(): void {
    const snap = this.client?.SnapshotUnpacker as unknown as { on?: (e: string, fn: (ev: { common?: { x?: number; y?: number } }) => void) => unknown } | undefined;
    if (snap === undefined || snap === null || typeof snap.on !== "function" || snap === this.hammerListenOn) return;
    this.hammerListenOn = snap;
    snap.on("hammerhit", (ev) => {
      const x = ev?.common?.x;
      const y = ev?.common?.y;

      const tick = this.client?.currentSnapshotGameTick;
      if (typeof x !== "number" || typeof y !== "number" || typeof tick !== "number") return;
      this.hammerHits.push({ x, y, tick });
      if (this.hammerHits.length > 64) this.hammerHits.splice(0, this.hammerHits.length - 64);
    });
  }

  private plannerCfgNow(): PlannerConfig {
    const base: PlannerConfig = { budgetMs: LIVE_BUDGET_MS, explain: true, ...this.cfg.plannerCfg };
    if (!this.lowCpu) return base;
    const budget = base.budgetMs ?? LIVE_BUDGET_MS;
    return {
      ...base,
      budgetMs: budget > 0 ? Math.min(budget, LOW_CPU.budgetMs) : LOW_CPU.budgetMs,
      hardMs: base.hardMs !== undefined && base.hardMs > 0 ? Math.min(base.hardMs, LOW_CPU.hardMs) : LOW_CPU.hardMs,
      commitDecisions: Math.max(base.commitDecisions ?? 1, LOW_CPU.commit),
      explain: false,

      shieldCadence: true,

      ...(this.weakWarmShift ? { warmShiftElapsed: true } : {}),
    };
  }

  setLowCpu(on: boolean): void {
    if (on) this.strong = false;
    if (this.lowCpu === on) return;
    this.lowCpu = on;
    this.planner = null;
    this.adaptive.reset();
    if (this.nav !== null) this.nav.crossBudgetMs = this.navBudgetMs;
  }

  private get navBudgetMs(): number {
    return this.lowCpu ? LOW_CPU.navMs : 0;
  }
  private get reachBudget(): number {
    return this.lowCpu ? LOW_CPU.reachChecks : -1;
  }

  get lowCpuOn(): boolean {
    return this.lowCpu;
  }

  setHumanlike(on: boolean): void {
    this.cfg.humanlike = on;
    this.cursor = null;
    this.cursorHint = null;
    this.aimProof = null;
    this.lastWire = null;
    this.emoter = null;
    this.hands = null;

    if (this.client) this.wishHands(this.client, 0);
  }

  get handsStats(): Readonly<HandsStats> | null {
    return this.hands === null ? null : this.hands.stats;
  }

  setPathfind(mode: PathfindMode): void {
    const was = this.pathfindMode;
    this.cfg.pathfind = mode;

    const walkerWas = was === "on" || was === "all";
    if (this.walkerMode && !walkerWas && this.collisionReady) this.prepareBuiltWalks();
    if (this.collisionReady && this.walkerMode !== walkerWas) this.startAutoLibrary();
  }

  get pathfindMode(): PathfindMode {
    return pathfindModeOf(this.cfg.pathfind) ?? PATHFIND_DEFAULT;
  }

  get walkerMode(): boolean {
    return this.pathfindMode === "on" || this.pathfindMode === "all";
  }

  get humanlikeOn(): boolean {
    return this.cfg.humanlike !== false;
  }

  setStrong(on: boolean): void {
    this.strong = on && !this.lowCpu;
  }

  get strongOn(): boolean {
    return this.strong;
  }

  private proxyErrorAt = new Map<string, number>();

  private proxyFresh = false;
  private onProxyError(msg: string): void {
    const now = Date.now();
    const last = this.proxyErrorAt.get(msg);
    if (last !== undefined && now - last < 60_000) return;
    this.proxyErrorAt.set(msg, now);
    this.stats.errors++;
    this.emit("event", msg);
  }

  private installTiming(client: TwClient): void {
    const timingOn = this.timingWanted;
    const clockOn = this.inputClock;
    if (!timingOn && INPUT_TIMING_LOG === "" && !clockOn) return;
    this.timing = installInputTiming(client as unknown as TimingClient, this.timingOpts(timingOn));
    if (this.timing === null) {
      this.log(`could not read the server's input timing; inputs go out the library's way${INPUT_TIMING_LOG === "" ? "" : ", and no INPUT_TIMING_LOG is written"}${clockOn ? ", and the input clock (!inputclock) stays silent" : ""}`);
      return;
    }
    if (timingOn)
      this.log(
        INPUT_TIMING_STAMP
          ? `input timing on: every input names its tick, ${INPUT_TIMING_MARGIN} ms ahead, ${INPUT_TIMING_HOLD ? "decisions held to one lag" : "no holding"}`
          : "input timing on: the library's tick, its timer quiet while the bot sends",
      );
    if (this.timing.logError !== null) this.log(`INPUT_TIMING_LOG ${INPUT_TIMING_LOG} cannot be written (${this.timing.logError}); playing on without it`);
  }

  private timingOpts(on: boolean): InputTimingOptions {
    return {
      on,
      logPath: INPUT_TIMING_LOG,
      marginMs: INPUT_TIMING_MARGIN,
      hold: INPUT_TIMING_HOLD,
      stamp: INPUT_TIMING_STAMP,
      onFail: (err) => this.timingFailed(err),
      ...(this.inputClock ? { onLag: this.inputLagSink } : {}),
      onLagFail: () => this.inputClockFailed(),
    };
  }

  private inputClockFailed(): void {
    this.inputLags.length = 0;
    this.emit("event", t("часы ввода отказали и выключены; !inputclock on, чтобы попробовать снова"));
  }

  setInputTiming(on: boolean): boolean {
    this.cfg.inputTiming = on;
    const client = this.client;
    if (this.timing !== null) {
      this.timing.setOn(on);
      return true;
    }
    if (!on || client === undefined) return true;
    this.timing = installInputTiming(client as unknown as TimingClient, this.timingOpts(true));
    return this.timing !== null;
  }

  private applyInputClock(): boolean {
    if (!this.inputClock) {
      this.timing?.setLagListener(null);
      this.inputLags.length = 0;
      return true;
    }
    if (this.timing !== null) {
      this.timing.setLagListener(this.inputLagSink);
      return true;
    }
    const client = this.client;
    if (client === undefined) return true;
    this.timing = installInputTiming(client as unknown as TimingClient, this.timingOpts(false));
    return this.timing !== null;
  }

  private timingFailed(err: unknown): void {
    this.emit("event", `input timing failed (${err instanceof Error ? err.message : String(err)}): inputs go out the network library's way; !timing on to try again`);
  }

  private get timingWanted(): boolean {
    return INPUT_TIMING ?? this.cfg.inputTiming === true;
  }

  get inputTimingOn(): boolean {
    if (this.timing !== null) return this.timing.on;
    return this.client === undefined ? this.timingWanted : false;
  }

  setPreInput(on: boolean): void {
    this.cfg.preInput = on;
  }

  get preInputOn(): boolean {
    return PREINPUT ?? this.cfg.preInput ?? PREINPUT_DEFAULT;
  }

  get preInputInfo(): { on: boolean; line: string; stats: Readonly<PreInputStore["stats"]> } {
    return { on: this.preInputOn, line: this.preInputs.line(this.preInputOn), stats: this.preInputs.stats };
  }

  get heldTargetName(): string | undefined {
    return this.cfg.targetName;
  }

  private onSnapshot(saved?: { tick: number | undefined }): void {
    const client = this.client;
    if (!client) return;
    try {
      this.stats.ticks++;

      this.flushAnswerEmote();
      this.reachLeft = this.reachBudget;
      if (!this.collisionReady) this.refreshCollision();

      this.libThrottle(this.fighting());

      const snap = client.SnapshotUnpacker;
      const ownId = snap.OwnID;
      if (ownId === undefined) {
        this.idle();
        return;
      }
      this.ownId = ownId;
      this.nickBackStep(snap.AllObjClientInfo, ownId, Date.now());

      if (this.showAll === "due" && this.phase === "online") {
        client.game.Say("/showall 1");
        this.showAll = "sent";
        this.log("/showall 1 again: a new map, whose players the server made anew");
      }
      if (this.tokenQueue.length > 0) this.sendTokenReplies();

      const autoLine = this.autoChat.due(this.serverName());
      if (autoLine !== null) this.autoSay(autoLine, Date.now() < this.armAcceptUntil ? this.armAcceptLine : null);

      const tick = saved !== undefined ? saved.tick : typeof client.currentSnapshotGameTick === "number" ? client.currentSnapshotGameTick : undefined;
      if (tick !== undefined && tick < this.world.tick) this.onTickReset(tick);
      this.world.noteHammerHits(this.hammerHits);
      this.hammerHits = [];
      this.world.updateFromSnapshot(snap, ownId, tick, client.rawSnapUnpacker?.deltas);
      this.liveClockStep(snap);
      this.notePreInputs(ownId);

      this.refreshInputClock();
      this.announceStep(snap, ownId);

      this.updateDuel(ownId);

      if (this.serverPauseStep(snap, ownId)) return;
      const self = this.world.getTee(ownId);
      this.killFallbackStep(this.world.tick, self);
      if (!self || !self.alive) {

        this.lastPos = null;
        this.wasAlive = false;
        this.memoryVelTick = -1;

        this.wasFrozen = false;

        this.stuck = null;
        this.helpSeen = null;
        this.walkUnfreeTick = this.world.tick;

        this.lifeClock.reset();
        this.lifeClockAt = null;
        this.lifeClockWatched = true;

        this.goresWaitSince = -1;
        this.goresWaitNow = false;

        if (this.goresOn && this.timing !== null && this.timing.clock.fixedHold !== null) {
          const want = this.goresWantLag();
          if (want < this.timing.clock.fixedHold) this.timing.clock.fixedHold = want;
        }
        this.maybeJoinGame(snap, ownId);
        this.idle();
        return;
      }
      if (!this.wasAlive) {

        this.wasAlive = true;
        this.cfg.policy?.reset();
        this.prevInput = emptyInput();

        this.planner?.dropCommit();

        this.cursor = null;
        this.cursorHint = null;
        this.hands?.reset();

        this.sent = [];

        this.wanderUntilTick = 0;
        this.wanderJumpUntilTick = 0;
        this.wanderHookUntilTick = 0;
        this.wanderHookByGuard = false;
        this.wanderAirBrake = 0;

        if (this.pendingGoto !== null && this.collisionReady) {
          const want = this.pendingGoto;
          this.pendingGoto = null;
          this.emit("event", `starting the queued walk: ${this.gotoCommand(want)}`);
        }

        this.nav?.respawned();

        this.race?.respawned();

        this.goresPeekFile();

        if (this.goresBetter !== null && this.gores !== null) {

          const better = this.goresBetter;
          const had = this.gores.solution;
          this.goresBetter = null;
          this.gores.setSolution(better);
          if (this.gores.playable) this.goresTicks = better.bestTicks;
          else {
            this.gores.setSolution(had);
            this.log("gores: the faster route does not play, keeping the old one");
          }
        }
        this.gores?.respawned();
        this.duo?.respawned();
        this.team?.noteRespawn(this.world.tick);
        this.clockTeam?.noteRespawn(this.world.tick);
        if (this.goresOn && this.timing !== null && this.timing.clock.fixedHold !== null) {
          this.goresLag = this.goresLeadNow();
          this.timing.clock.fixedHold = this.goresLag;
        }

        this.wbRoute2Crowd = false;
        this.wbRoute2Said = false;
      }
      this.trackTravel(self.pos);
      this.noteLifeClock(self);

      this.goresTuneZoneNow(self);

      if (this.memory !== null && self.alive && !self.frozen && !this.raceOn && !this.goresOn) {
        this.memoryVelX = self.vel.x;
        this.memoryVelY = self.vel.y;
        this.memoryVelTick = this.world.tick;
        const tile = Math.trunc(self.pos.y / 32) * this.world.collision.width + Math.trunc(self.pos.x / 32);
        if (tile !== this.lastTileIndex) {
          this.lastTileIndex = tile;
          this.memory.notePass(self.pos.x, self.pos.y);
          this.memoryDirty = true;
        }
      }
      this.measureEcho(self);

      if (this.cfg.humanlike !== false && this.cfg.emotes !== false) this.humanEmoter().tick(this.world.tick, { alive: self.alive, frozen: self.frozen, nearest: this.nearestOtherPx(self) });
      this.recordFrame(self);
      this.maybeLogStatus(self);
      if (self.frozen) this.walkUnfreeTick = this.world.tick;
      this.forgetWalkActs();
      this.noteHelp(self);
      this.maybeUnstick(client, self);
      this.teamLeaveStep(client, self);

      if (self.frozen !== this.wasFrozen) {
        this.humanEmote(self.frozen ? "freeze" : "thaw", self.frozen ? EMOTICON_DROP : EMOTICON_EXCLAMATION);

        if (self.frozen && this.memory !== null && !this.raceOn && !this.goresOn) {

          const gap = this.world.tick - this.memoryVelTick;
          if (this.memoryVelTick >= 0 && gap >= 0 && gap <= MEMORY_VEL_MAX_GAP_TICKS) this.memory.note(self.pos.x, self.pos.y, this.memoryVelX, this.memoryVelY);
          else this.memory.note(self.pos.x, self.pos.y);
          this.memoryDirty = true;
          if (this.memory.noted % 20 === 0) this.saveMemory();
        }
        this.wasFrozen = self.frozen;
      }

      if (!this.collisionReady || !this.acting) {
        this.idle();
        return;
      }

      if (this.raceOn && this.nav === null) {
        this.driveRace(client, self);
        return;
      }

      if (this.goresOn && this.timing !== null && this.inputTimingOn) this.timing.clock.fixedHold = this.nav === null ? this.goresLag : null;
      if (this.goresOn && this.nav === null) {
        this.driveGores(client, self);
        return;
      }

      this.updateWbSide(ownId, self);

      if (this.wbWalk && this.nav !== null && !self.frozen && this.wbDef !== null && this.wbChooser.side !== null) {

        const goal = this.nav.goal ?? null;
        const tx = Math.trunc(self.pos.x / 32);
        const ty = Math.trunc(self.pos.y / 32);

        if (goal !== null && inWbHall(this.wbDef, this.wbChooser.side, tx, ty) && ty - goal.ty >= WB_NO_CLIMB_TILES && sideDef(this.wbDef, this.wbChooser.side).crossing.legs === undefined) {
          this.log(this.cancelNav(`below the WB spot (${goal.tx},${goal.ty}) inside the hall: no climb up to it`));
          this.idleSinceTick = this.world.tick - WB_RETURN_TICKS - 1;
        }
      }
      this.noteWalkRopes(self);
      this.updateWbFoe(ownId, self);

      if ((this.wbWalkFails > 0 || this.wbPauses > 0 || this.wbRoute2Crowd || this.wbSideRetried) && !self.frozen && this.wbDef !== null) {
        const tx = Math.trunc(self.pos.x / 32);
        const ty = Math.trunc(self.pos.y / 32);
        if (inWbHall(this.wbDef, "left", tx, ty) || inWbHall(this.wbDef, "right", tx, ty)) {
          this.wbWalkFails = 0;
          this.wbPauses = 0;
          this.wbSideRetried = false;
          this.wbRoute2Crowd = false;
        }
      }
      this.updateWbRoute2(self);

      if (this.navPending && this.nav === null) {
        this.navPending = false;
        const reply = this.gotoCommand(this.cfg.goto ?? "");
        this.emit("event", `--goto ${this.cfg.goto}: ${reply}`);
      }

      if (this.trek !== null && this.someoneWorthFighting(ownId, self.pos, SEEK_ARRIVED_PX)) {
        this.endTrek();
        this.log("found a game on the way; stopping the walk");
      }

      let picked: number | undefined;

      const walkingTo = this.rescueId >= 0 ? this.world.getTee(this.rescueId) : undefined;
      if (this.nav !== null && this.rescueId >= 0 && (!this.rescuable(self, walkingTo) || this.inFreezeTiles(walkingTo.pos))) {
        this.log("the friend it was walking to needs no rescue now; ending the walk");
        this.endNav();
      }
      this.updateChase(snap, self);
      if (this.nav !== null) {

        if (
          this.seekingGame &&
          (!this.wbWalk || this.wbWalkCuttable(self)) &&
          this.someoneWorthFighting(ownId, self.pos, SEEK_ARRIVED_PX) &&
          (picked = this.pickTarget(snap, ownId, self.pos)) !== -1
        ) {
          this.seekingGame = false;
          this.endNav();
          this.log("found a game on the way; stopping the walk");
        } else {
          this.driveNav(client, self);
          return;
        }
      }

      const foeId = this.wbFoe !== null && this.mode === "fight" ? this.wbFoe.id : -1;
      const targetId = this.mode === "fight" ? (foeId >= 0 ? foeId : picked ?? this.pickTarget(snap, ownId, self.pos)) : -1;
      if (targetId !== this.targetId) {
        this.targetId = targetId;

        if (targetId === -1) this.log("no target in reach");
      }

      if (
        this.mode === "fight" &&

        targetId !== -1 &&
        this.seekEnabled() &&

        this.wbHolding() === null &&
        this.nav === null &&
        this.world.tick - this.travelSinceTick > TRAVEL_RETRY_TICKS &&
        !this.engagedNow(ownId, self) &&

        !this.someoneWorthFighting(ownId, self.pos, SEEK_ARRIVED_PX)
      ) {
        const here = this.crowdAt(ownId, self.pos);
        const spot = this.gameSpot(ownId, self.pos);
        if (spot !== null && spot.tees + spot.busy >= here.tees + here.busy + SEEK_MARGIN) {
          if (this.dullSinceTick < 0) this.dullSinceTick = this.world.tick;
          if (this.world.tick - this.dullSinceTick > SEEK_PATIENCE_TICKS) {
            this.travelSinceTick = this.world.tick;
            this.dullSinceTick = -1;
            const tx = Math.trunc(spot.x / 32);
            const ty = Math.trunc(spot.y / 32);
            const reply = this.startTrek(self.pos, spot);
            this.log(
              `here: ${here.tees} tees, ${here.busy} fighting; there: ${spot.tees}/${spot.busy} at (${tx},${ty}), ${Math.round(spot.dist)}px -- ${reply}`,
            );

          }
        } else this.dullSinceTick = -1;
      }

      if (targetId === -1) {

        if (this.trek !== null) this.endTrek();
        if (this.idleSinceTick < 0) this.idleSinceTick = this.world.tick;
        if (!this.duelNow() && this.rescueFriend(client, self)) return;
        const holding = this.wbHolding();

        if (holding === null && this.nav === null && !this.duelNow() && this.world.tick - this.travelSinceTick > TRAVEL_RETRY_TICKS) {
          const spot = this.gameSpot(ownId, self.pos);
          if (spot !== null) {
            this.travelSinceTick = this.world.tick;
            const tx = Math.trunc(spot.x / 32);
            const ty = Math.trunc(spot.y / 32);

            const way = findRoute(this.world.collision, self.pos, spot, { nearTiles: 3, partial: false, allowKill: true, throughFreeze: false, maxNodes: REACH_MAX_NODES });
            if (way === null) {
              this.log(`nobody in reach; the game is at (${tx},${ty}) but there is no way there without freeze -- staying`);
            } else {
              const reply = this.gotoCommand(`${tx} ${ty}`, { throughFreeze: false });

              this.seekingGame = this.nav !== null && this.navReturnMode === "fight";
              this.log(`nobody in reach; walking to where the game is: (${tx},${ty}), ${Math.round(spot.dist)}px, ${spot.tees} tees, ${spot.busy} of them fighting -- ${reply}`);
            }
          }
        }
        if (this.home !== null && this.nav === null && !this.duelNow() && this.world.tick - this.idleSinceTick > GO_HOME_AFTER_TICKS) {
          const here = { tx: Math.trunc(self.pos.x / 32), ty: Math.trunc(self.pos.y / 32) };
          if (Math.abs(here.tx - this.home.tx) > 2 || Math.abs(here.ty - this.home.ty) > 2) {
            const reply = this.gotoCommand(`${this.home.tx} ${this.home.ty}`);
            this.emit("event", `nobody to fight: walking home to (${this.home.tx},${this.home.ty}) -- ${reply}`);
          }
          this.idleSinceTick = this.world.tick;
        } else if (holding !== null && this.nav === null && this.world.tick - this.idleSinceTick > WB_RETURN_TICKS) {
          this.walkToWb(ownId, self);
          this.idleSinceTick = this.world.tick;
        }

        const side = holding === null ? null : this.wbChooser.side;
        const spot = holding === null || side === null ? null : this.wbSpot(ownId, holding, side, { tx: Math.trunc(self.pos.x / 32), ty: Math.trunc(self.pos.y / 32) });
        const near = spot !== null && side !== null && holding !== null && inWbHall(holding, side, Math.trunc(self.pos.x / 32), Math.trunc(self.pos.y / 32));
        const watch = near ? sideDef(holding, side).watch : null;

        this.wander(client, self, near ? spot.tx * 32 + 16 : undefined, watch === null ? undefined : { x: watch.tx * 32 + 16, y: watch.ty * 32 + 16 }, this.wbGuardFor(holding) && near && !this.wbLowerRole(ownId, holding, side));
        return;
      }
      this.idleSinceTick = -1;

      if (!this.duelNow() && this.rescueFriend(client, self, true)) return;

      if (this.staggered(ownId, self, targetId)) {
        this.idle();
        return;
      }
      let input: PlayerInput;
      if (this.cfg.planner) {
        input = this.planAction(ownId, targetId, self);
        this.applyInput(client, input, self.activeWeapon, "planner", this.cursorReplaced);
        return;
      }
      encodeObs(this.world, ownId, targetId, this.obs);
      if (this.cfg.scripted || !this.cfg.policy) {
        input = scriptedAction(this.world, ownId, targetId, this.prevInput, this.rng);
      } else {
        this.raw.set(this.cfg.policy.act(this.obs));
        input = decodeAction(this.raw, this.prevInput, undefined, !isGrounded(this.world, self));
      }

      input = this.guard(self, input);
      this.applyInput(client, input, self.activeWeapon);
    } catch (err) {
      this.stats.errors++;
      this.log(`snapshot error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
      try {
        this.onCaughtError?.(err);
      } catch {

      }
    }
  }

  private maybeJoinGame(snap: TwSnapshotUnpacker, ownId: number): void {

    if (this.wantSpectate) return;
    const info = snap.getObjPlayerInfo(ownId);
    if (!info || info.team !== -1) return;
    const now = Date.now();
    if (now - this.lastJoinMs < JOIN_RETRY_MS) return;
    this.lastJoinMs = now;
    this.log("in spectators, joining the game");
    this.client?.game.SetTeam(0);

    this.sendIdentity();
  }

  serverName(): string {
    return nameOnServer(this.cfg.name, this.cfg.second === true);
  }

  private nameAlias(): string | undefined {
    const server = this.serverName();
    return server === this.cfg.name ? undefined : server.replace(/^@/, "");
  }

  private identityAt = 0;

  private identityNameSent = "";
  private identityTimer: ReturnType<typeof setTimeout> | null = null;

  setIdentity(patch: { name?: string; clan?: string; skin?: string }): { ok: boolean; reply: string } {
    const bytes = (s: string): number => Buffer.byteLength(s, "utf8");
    if (patch.name !== undefined) {
      const n = patch.name.trim();
      if (n === "" || bytes(n) > IDENTITY_NAME_BYTES) return { ok: false, reply: `the nick is 1 to ${IDENTITY_NAME_BYTES} bytes` };
      patch = { ...patch, name: n };
    }
    if (patch.clan !== undefined) {
      const c = patch.clan.trim();
      if (bytes(c) > IDENTITY_CLAN_BYTES) return { ok: false, reply: `the clan is at most ${IDENTITY_CLAN_BYTES} bytes` };
      patch = { ...patch, clan: c };
    }
    if (patch.skin !== undefined) {
      const k = patch.skin.trim() === "" ? "default" : safeSkinName(patch.skin.trim());
      if (k === null) return { ok: false, reply: "not a skin name DDNet accepts" };
      patch = { ...patch, skin: k };
    }
    if (patch.name !== undefined) this.cfg.name = patch.name;
    if (patch.clan !== undefined) this.cfg.clan = patch.clan === "" ? undefined : patch.clan;
    if (patch.skin !== undefined) this.cfg.skin = patch.skin;

    if (this.cfg.second !== true) {
      if (patch.name !== undefined) this.saveSetting("name", patch.name);
      if (patch.clan !== undefined) this.saveSetting("clan", patch.clan);
      if (patch.skin !== undefined) this.saveSetting("skin", patch.skin);
    }
    if (this.client === undefined || this.phase !== "online") return { ok: true, reply: "identity: saved, goes out when it joins" };
    const wait = this.identityAt + INFO_CHANGE_DELAY_MS - Date.now();
    if (wait <= 0) {
      this.sendIdentity();
      return { ok: true, reply: "identity: now" };
    }
    if (this.identityTimer === null) {
      this.identityTimer = setTimeout(() => {
        this.identityTimer = null;
        if (this.phase === "online") this.sendIdentity();
      }, wait + 100);
      this.identityTimer.unref?.();
    }
    return { ok: true, reply: `identity: in ${Math.ceil(wait / 1000)} s` };
  }

  private nickForNextStart(want: string): string {
    const n = want.trim();
    if (n === "" || n === "-" || Buffer.byteLength(n, "utf8") > IDENTITY_NAME_BYTES) return `the nick is 1 to ${IDENTITY_NAME_BYTES} bytes`;
    if (this.cfg.second === true) return "the second bot's nick changes at the next start: set it in the window";
    this.saveSetting("name", n);
    return "identity: saved for the next start (the second bot knows this one by its nick)";
  }

  private nickBackAt = 0;
  private nickBackAsked = false;
  private nickHeldSaid = false;

  private lastLossMs = 0;
  private ownFinishMs = 0;
  private nickBackStep(cards: readonly { id: number; name: string }[] | undefined, ownId: number, now: number): void {
    if (now - this.nickBackAt < NICK_BACK_MS || this.phase !== "online") return;
    this.nickBackAt = now;
    if (!Array.isArray(cards)) return;
    const want = this.serverName();
    const mine = cards.find((c) => c.id === ownId)?.name;

    if (mine === want) this.nickHeldSaid = false;
    if (typeof mine !== "string" || mine === want || !DUPLICATE_PREFIX.test(mine)) return;

    const bare = mine.replace(DUPLICATE_PREFIX, "");
    if (bare === "" || !want.startsWith(bare)) return;

    if (!this.nickHeldSaid) {
      this.nickHeldSaid = true;
      this.emit(
        "event",
        now - this.lastLossMs < NICK_GHOST_MS
          ? t("ник бота сейчас «{mine}», а не «{want}»: бот его не менял. После смены сети или обрыва связи сервер ещё около полутора минут держит прежнее соединение бота под ником «{want}». Когда сервер его отпустит, бот сам вернёт свой ник", { mine, want })
          : t("ник «{want}» на этом сервере сейчас занят, поэтому сервер дал боту ник «{mine}»: бот его не менял. Его держит другой игрок или прежнее соединение самого бота (после перезапуска бота сервер помнит его ещё около полутора минут). Когда «{want}» освободится, бот сам вернёт свой ник", { mine, want }),
      );
    }
    if (cards.some((c) => c.id !== ownId && c.name === want)) {
      this.nickBackAsked = false;
      return;
    }
    if (this.nickBackAsked) return;
    if (now - this.identityAt < INFO_CHANGE_DELAY_MS || now - this.ownFinishMs < NICK_BACK_AFTER_FINISH_MS) return;
    if (this.chatBudget.held(now) || !this.chatBudget.allows("name change", now, true) || now - this.lastChatMs < CHAT_MIN_INTERVAL_MS) return;
    this.nickBackAsked = true;
    this.log(`the nick is free again: asking the server for '${want}' in place of '${mine}'`);
    this.chatBudget.record("name change", now);
    this.lastChatMs = now;
    this.sendIdentity();
  }

  private sendIdentity(): void {
    const game = this.client?.game;
    if (game === undefined || typeof game.ChangePlayerInfo !== "function") return;
    this.identityAt = Date.now();
    const sentName = this.serverName();
    try {
      game.ChangePlayerInfo({
        name: sentName,
        clan: clanOnServer(this.cfg.clan ?? ""),
        country: this.cfg.country ?? -1,
        skin: this.cfg.skin ?? "default",
        use_custom_color: this.cfg.colorBody !== undefined || this.cfg.colorFeet !== undefined,
        color_body: this.cfg.colorBody ?? 0,
        color_feet: this.cfg.colorFeet ?? 0,
      });
    } catch {

      return;
    }

    if (this.identityNameSent !== "" && this.identityNameSent !== sentName) this.chatBudget.record("name change", this.identityAt);
    this.identityNameSent = sentName;
  }

  liveMap(): LiveMap | null {
    if (!this.collisionReady) return null;
    const c = this.world.collision;
    const kinds = new Uint8Array(c.width * c.height);
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const px = x * 32 + 16;
        const py = y * 32 + 16;

        kinds[y * c.width + x] = c.isSolid(px, py)
          ? c.isNoHook(px, py)
            ? 5
            : 1
          : c.isDeath(px, py)
            ? 3
            : c.isFreeze(px, py)
              ? 2
              : c.isUnFreeze(px, py)
                ? 4
                : c.teleAt(px, py).type > 0
                  ? 6
                  : 0;
      }
    }
    return {
      name: this.mapName(),
      width: c.width,
      height: c.height,
      kinds: Buffer.from(kinds).toString("base64"),
      traps: this.deadCells === null ? undefined : Buffer.from(this.deadCells.cells).toString("base64"),
    };
  }

  liveFrame(): LiveFrame | null {
    if (!this.collisionReady || this.ownId < 0) return null;
    const tees: LiveTee[] = [];

    const snap = this.client?.SnapshotUnpacker;
    const cards = new Map((snap?.AllObjClientInfo ?? []).map((c) => [c.id, this.localCard(c)]));
    const chars = new Map((snap?.AllObjCharacter ?? []).map((c) => [c.client_id, c]));
    for (const t of this.world.allTees()) {
      if (!t.alive) continue;
      const card = cards.get(t.id);
      const ch = chars.get(t.id);
      const ex = snap?.getObjExDDNetCharacter(t.id);
      tees.push({
        id: t.id,
        name: this.nameOfLive(t.id),
        x: Math.round(t.pos.x),
        y: Math.round(t.pos.y),
        frozen: t.frozen,
        hook: t.hookState,
        hx: Math.round(t.hookPos.x),
        hy: Math.round(t.hookPos.y),
        hooked: t.hookedPlayer,
        clan: card?.clan ?? "",
        skin: card?.skin ?? "default",
        cc: (card?.use_custom_color ?? 0) !== 0,
        cb: card?.color_body ?? 0,
        cf: card?.color_feet ?? 0,
        aim: Math.round(wireAngleRad(t.angle) * 100) / 100,
        wp: t.activeWeapon,
        emote: ch?.emote ?? 0,
        vx: Math.round(t.vel.x * 1000) / 1000,
        vy: Math.round(t.vel.y * 1000) / 1000,
        dir: t.direction,
        jumped: t.jumped,
        atk: Math.max(0, this.world.tick - t.attackTick),
        fz: t.freezeTicksLeft,
        pf: ch?.player_flags ?? 0,
        jl: t.jumpsLeft,
        fzf: t.frozenFor,
        deep: t.deepFrozen === true,
        xf: ex?.m_Flags,
        jt: ex?.m_Jumps,
      });
    }
    const players: LivePlayer[] = [];
    for (const c of cards.values()) {
      const p = snap?.getObjPlayerInfo(c.id);
      players.push({
        id: c.id,
        name: c.name,
        clan: c.clan,
        score: p?.score ?? 0,
        ping: p?.latency ?? 0,
        team: p?.team ?? 0,
        skin: c.skin ?? "default",
        cc: (c.use_custom_color ?? 0) !== 0,
        cb: c.color_body ?? 0,
        cf: c.color_feet ?? 0,
      });
    }
    const gameInfo = (snap as { AllObjGameInfo?: { round_start_tick?: number }[] } | undefined)?.AllObjGameInfo?.[0];

    const exInfo = (snap as { AllObjExGameInfo?: { m_Flags?: number }[] } | undefined)?.AllObjExGameInfo?.[0];
    const goal = this.planner?.travelGoal ?? null;
    const steps = this.trek !== null ? this.trek.steps.slice(this.trek.at) : (this.targetPath.path?.steps ?? []);
    const self = this.world.getTee(this.ownId);
    const doing =
      self === undefined || !self.alive
        ? t("мёртв")
        : self.frozen
          ? this.inDeadZone(self.pos)
            ? t("во фризе в кармане без выхода")
            : t("во фризе")
          : this.nav !== null
            ? this.navDoing(self)
            : this.trek !== null
            ? t("идёт туда, где игра ({n} шагов)", { n: this.trek.steps.length - this.trek.at })
            : this.targetId >= 0
              ? goal !== null
                ? t("идёт к цели в обход ({n} тайлов до точки)", { n: Math.round(vdistance(self.pos, goal) / 32) })
                : t("дерётся")
              : this.wbHolding() !== null && this.wbChooser.side !== null
                ? this.wbChooser.side === "left"
                  ? t("держит ВБ слева")
                  : t("держит ВБ справа")
                : t("цели нет");
    return {
      tick: this.world.tick,
      selfId: this.ownId,
      target: this.targetId,
      map: this.mapName(),
      tees,
      doing,
      goal: goal === null ? null : { x: Math.round(goal.x), y: Math.round(goal.y) },
      route: steps.slice(0, 40).map((s) => ({ x: s.x, y: s.y, kind: s.kind })),
      cursor: cursorOf(this.prevInput),
      players,
      roundStart: typeof gameInfo?.round_start_tick === "number" ? gameInfo.round_start_tick : undefined,
      timeScore: exInfo === undefined ? undefined : ((exInfo.m_Flags ?? 0) & 1) !== 0,
      mapKey: this.mapKey(),
      broadcast: this.broadcastNow(),
    };
  }

  private navDoing(self: TeeState): string {
    const nav = this.nav;
    if (nav === null) return t("цели нет");
    const left = nav.tilesLeft(self);
    const n = left < 0 ? "?" : left;
    const f = this.follow;
    if (f !== null) return f.waiting ? t("ждёт {name}", { name: f.name }) : t("идёт к {name} ({n} тайлов)", { name: f.name, n });
    const goal = nav.goal;
    if (this.wbWalk) return this.wbChooser.side === "right" ? t("идёт на ВБ справа ({n} тайлов)", { n }) : t("идёт на ВБ слева ({n} тайлов)", { n });
    if (this.seekingGame || goal === null) return t("идёт туда, где игра ({n} тайлов)", { n });
    return t("идёт в ({x},{y}) ({n} тайлов)", { x: goal.tx, y: goal.ty, n });
  }

  private nearFreeze(pos: Vec2): boolean {
    const c = this.world.collision;
    for (let oy = -SEAL_NEAR_TILES; oy <= SEAL_NEAR_TILES; oy++) {
      for (let ox = -SEAL_NEAR_TILES; ox <= SEAL_NEAR_TILES; ox++) {
        if (c.isFreeze(pos.x + ox * 32, pos.y + oy * 32)) return true;
      }
    }
    return false;
  }

  private guard(self: TeeState, input: PlayerInput): PlayerInput {
    if (self.frozen || !self.alive || !this.collisionReady) return input;
    if (this.shieldSim === null || this.shieldSim.collision !== this.world.collision || this.shieldSim.noWeakHook !== this.world.noWeakHook) {
      this.shieldSim = new SimWorld(this.world.collision, { svHit: true, respawnDelayTicks: 0, infiniteAmmo: true, noWeakHook: this.world.noWeakHook, liveClock: true });
    }
    const sim = this.shieldSim;
    try {
      for (const other of sim.allTees()) if (other.id !== self.id) sim.removeTee(other.id);
      if (sim.getTee(self.id) === undefined) sim.addTee(self.id, self.pos);
      sim.applyTeeState(self.id, self);

      sim.clockAt(this.world.tick);
      for (let t = 0; t < this.lagTicks(); t++) {
        sim.setInput(self.id, this.prevInput);
        sim.step();
      }
      if (escapeExists(sim, self.id, input, 2)) return input;
      return saferInput(sim, self.id, input, 2, new Map(), this.prevInput) ?? input;
    } catch {
      return input;
    }
  }

  private isFriendId(id: number): boolean {
    const card = this.client?.SnapshotUnpacker?.AllObjClientInfo?.find((c) => c.id === id);
    if (card === undefined) return false;
    return this.onList("friend", (card.name ?? "").trim().toLowerCase(), id) || this.clanFriend((card.clan ?? "").trim().toLowerCase(), id);
  }

  private reachable(from: Vec2, tee: TeeState): boolean {
    const w = this.world.collision.width;
    const a = Math.trunc(from.y / 32) * w + Math.trunc(from.x / 32);

    if (this.reachLeft >= 0 && this.world.tick !== this.reachWantTick) {
      this.reachWantTick = this.world.tick;
      this.checkWanted(from, a);
    }
    const b = Math.trunc(tee.pos.y / 32) * w + Math.trunc(tee.pos.x / 32);
    const seen = this.reachAnswers.get(tee.id);
    if (seen !== undefined && seen.from === a && seen.to === b && this.world.tick - seen.tick < REACH_ANSWER_TICKS && this.world.tick >= seen.tick) return seen.ok;
    if (this.reachLeft >= 0) {
      this.reachWanted.add(tee.id);
      return seen === undefined ? true : seen.ok;
    }
    return this.checkReach(from, a, tee, b);
  }

  private edgeFree(wb: WbDef, side: WbSide, tee: TeeState): boolean {
    const tx = Math.trunc(tee.pos.x / 32);
    const ty = Math.trunc(tee.pos.y / 32);
    return inAnyBox(sideDef(wb, side).approach, tx, ty) || (wb.guard !== false && inBox(wbGuardGeom(wb, side).corridor, tx, ty));
  }

  private edgeReachable(from: Vec2, tee: TeeState): boolean {
    const w = this.world.collision.width;
    const a = Math.trunc(from.y / 32) * w + Math.trunc(from.x / 32);
    const b = Math.trunc(tee.pos.y / 32) * w + Math.trunc(tee.pos.x / 32);
    const now = this.world.tick;
    const seen = this.edgeAnswers.get(tee.id);
    if (seen !== undefined && seen.from === a && seen.to === b && now - seen.tick < REACH_ANSWER_TICKS && now >= seen.tick) return seen.ok;
    if (this.edgeTick !== now) {
      this.edgeTick = now;
      this.edgeLeft = EDGE_CHECKS_PER_TICK;
    }
    if (this.edgeLeft <= 0) return seen === undefined ? true : seen.ok;
    this.edgeLeft--;
    let ok = true;
    try {
      ok = findRoute(this.world.collision, from, tee.pos, { nearTiles: 1, partial: false, maxNodes: REACH_MAX_NODES, throughFreeze: false }) !== null;
    } catch {
      ok = true;
    }
    this.edgeAnswers.set(tee.id, { tick: now, from: a, to: b, ok });
    if (this.edgeAnswers.size > 64) for (const id of this.edgeAnswers.keys()) if (!this.world.getTee(id)?.alive) this.edgeAnswers.delete(id);
    return ok;
  }
  private readonly edgeAnswers = new Map<number, { tick: number; from: number; to: number; ok: boolean }>();
  private edgeTick = -1;
  private edgeLeft = 0;

  get edgeSkip(): boolean {
    return this.cfg.edgeSkip ?? WB_EDGE_SKIP_ENV;
  }
  get keepSide(): boolean {
    return this.cfg.keepSide ?? WB_OWNER_KEEPS_ENV;
  }
  get wbSideRetry(): boolean {
    return this.cfg.wbSideRetry ?? WB_SIDE_RETRY_ENV;
  }
  get hallRopeGate(): boolean {
    return this.cfg.hallRopeGate ?? WB_HALL_ROPE_GATE_ENV;
  }
  get weakWarmShift(): boolean {
    return this.cfg.weakWarmShift === true;
  }
  get adaptiveSearch(): boolean {
    return this.cfg.adaptiveSearch === true;
  }
  get mapBest(): boolean {
    return this.cfg.mapBest === true;
  }
  get duoCoop(): boolean {
    return this.cfg.duoCoop ?? DUO_COOP_ENV;
  }

  get announceOn(): boolean {
    return this.cfg.announce !== false && this.cfg.second !== true;
  }

  private checkWanted(from: Vec2, a: number): void {
    const wanted = [...this.reachWanted];
    this.reachWanted.clear();
    const now = this.world.tick;

    const age = (id: number): number => {
      const t = this.reachAnswers.get(id)?.tick;
      return t === undefined || t > now ? -Infinity : t;
    };
    wanted.sort((x, y) => {
      const ax = age(x);
      const ay = age(y);
      return ax === ay ? x - y : ax < ay ? -1 : 1;
    });
    const w = this.world.collision.width;
    for (const id of wanted) {
      if (this.reachLeft <= 0) break;
      const tee = this.world.getTee(id);
      if (tee === undefined) continue;
      const b = Math.trunc(tee.pos.y / 32) * w + Math.trunc(tee.pos.x / 32);
      const seen = this.reachAnswers.get(id);
      if (seen !== undefined && seen.from === a && seen.to === b && now - seen.tick < REACH_ANSWER_TICKS && now >= seen.tick) continue;
      this.reachLeft--;
      this.checkReach(from, a, tee, b);
    }
  }

  private checkReach(from: Vec2, a: number, tee: TeeState, b: number): boolean {
    let ok = true;
    try {
      ok = findRoute(this.world.collision, from, tee.pos, { nearTiles: 3, partial: false, maxNodes: REACH_MAX_NODES, throughFreeze: false }) !== null;
    } catch {
      ok = true;
    }
    this.reachAnswers.set(tee.id, { tick: this.world.tick, from: a, to: b, ok });

    if (this.reachAnswers.size > 64) {
      for (const id of this.reachAnswers.keys()) if (!this.world.getTee(id)?.alive) this.reachAnswers.delete(id);
      while (this.reachAnswers.size > 64) {
        let oldest = -1;
        let at = Infinity;
        for (const [id, v] of this.reachAnswers) {
          if (v.tick < at) {
            at = v.tick;
            oldest = id;
          }
        }
        this.reachAnswers.delete(oldest);
      }
    }
    return ok;
  }

  private sealWorld(): SimWorld {
    if (this.sealSim === null || this.sealSim.collision !== this.world.collision || this.sealSim.noWeakHook !== this.world.noWeakHook) {
      this.sealSim = new SimWorld(this.world.collision, { svHit: true, respawnDelayTicks: 0, infiniteAmmo: true, noWeakHook: this.world.noWeakHook, liveClock: true });
    }

    this.sealSim.clockAt(this.world.tick);
    return this.sealSim;
  }

  private isSealed(tee: TeeState, passive = false, roped = ropedOn(this.world.allTees(), tee, this.ownId)): boolean {
    const answers = passive ? this.sealPassiveAnswers : this.sealAnswers;
    const seen = answers.get(tee.id);
    if (seen !== undefined && sealCacheHit(seen, this.world.tick, tee, roped)) return seen.sealed;
    let sealed = false;
    try {
      sealed = sealedIn(this.sealWorld(), tee.id, tee, enemyInputFromSnapshot(tee), passive);
    } catch {
      sealed = false;
    }
    answers.set(tee.id, { ...sealSeenOf(this.world.tick, tee, roped), sealed });
    if (answers.size > 64) answers.clear();
    return sealed;
  }

  private isHeld(tee: TeeState, roped = ropedOn(this.world.allTees(), tee, this.ownId)): boolean {
    const seen = this.sealHeldAnswers.get(tee.id);
    if (seen !== undefined && sealCacheHit(seen, this.world.tick, tee, roped)) return seen.held;
    let held = false;
    try {
      held = forecastHeld(passiveForecast(this.sealWorld(), tee.id, tee, HELD_HORIZON_TICKS));
    } catch {
      held = false;
    }
    this.sealHeldAnswers.set(tee.id, { ...sealSeenOf(this.world.tick, tee, roped), held });
    if (this.sealHeldAnswers.size > 64) this.sealHeldAnswers.clear();
    return held;
  }

  private refreshInputClock(): void {
    const tick = this.world.tick;
    const cards = this.client?.SnapshotUnpacker?.AllObjClientInfo;
    const names = cards !== undefined && cards.length > 0 ? new Map(cards.map((c) => [c.id, foldName(c.name ?? "")])) : null;
    if (names !== null) for (const id of [...this.lastInputById.keys()]) if (!names.has(id)) this.lastInputById.delete(id);

    if (names !== null) {
      const snap = this.client?.SnapshotUnpacker;
      for (const id of [...this.notPlayingIds]) if (!names.has(id)) this.notPlayingIds.delete(id);
      const teamById = new Map<number, number>((snap?.AllObjPlayerInfo ?? []).map((p) => [p.client_id, p.team]));
      for (const id of names.keys()) {
        const isOut = this.world.notPlaying(id) || teamById.get(id) === -1;
        if (!isOut && this.notPlayingIds.has(id)) this.lastInputById.delete(id);
        if (isOut) this.notPlayingIds.add(id);
        else this.notPlayingIds.delete(id);
      }
    }
    const me = this.ownId >= 0 ? this.world.getTee(this.ownId) : undefined;
    const friends = this.world.allTees().filter((t) => t.alive && t.id !== this.ownId && this.isFriendId(t.id));
    for (const id of [...this.atUsById.keys()]) if (this.world.getTee(id) === undefined) this.atUsById.delete(id);
    for (const id of [...this.atFriendById.keys()]) if (this.world.getTee(id) === undefined) this.atFriendById.delete(id);
    for (const id of [...this.hitUsById.keys()]) if (this.world.getTee(id) === undefined) this.hitUsById.delete(id);

    for (const a of this.world.allTees()) {
      const was = this.lastPosById.get(a.id);
      if (was !== undefined && tick - was.tick <= 4 && Math.hypot(a.pos.x - was.x, a.pos.y - was.y) > TELEPORT_JUMP_PX) this.lastTouch.delete(a.id);
      this.lastPosById.set(a.id, { x: a.pos.x, y: a.pos.y, tick });
    }
    const roping = new Map<number, number[]>();
    for (const a of this.world.allTees()) {
      if (!a.alive || a.hookedPlayer < 0) continue;
      const on = roping.get(a.hookedPlayer);
      if (on === undefined) roping.set(a.hookedPlayer, [a.id]);
      else on.push(a.id);
    }
    for (const [victim, on] of roping) {
      const had = this.lastTouch.get(victim);
      this.lastTouch.set(victim, { by: had !== undefined && on.includes(had.by) ? had.by : Math.min(...on), tick });
    }
    for (const a of this.world.allTees()) {
      if (!a.alive) continue;
      const seenA = this.lastInputById.get(a.id);
      if (seenA === undefined || seenA.at === tick || a.attackTick === seenA.attack || a.activeWeapon !== WEAPON_HAMMER) continue;
      const r = wireAngleRad(a.angle);
      const hp = { x: a.pos.x + Math.cos(r) * HAMMER_REACH_AHEAD_PX, y: a.pos.y + Math.sin(r) * HAMMER_REACH_AHEAD_PX };
      for (const b of this.world.allTees()) {
        if (b.id === a.id || !b.alive || vdistance(hp, b.pos) >= HAMMER_REACH_PX) continue;
        this.lastTouch.set(b.id, { by: a.id, tick });

        if (b.id === this.ownId) this.hitUsById.set(a.id, tick);
      }
    }
    for (const tee of this.world.allTees()) {
      if (!tee.alive) {
        this.thawTickById.delete(tee.id);
        this.lastTouch.delete(tee.id);
      } else if (!tee.frozen && this.frozenSinceById.has(tee.id)) this.thawTickById.set(tee.id, tick);
      if (!tee.alive || !tee.frozen) this.frozenSinceById.delete(tee.id);
      else if (!this.frozenSinceById.has(tee.id)) {
        this.frozenSinceById.set(tee.id, tick);

        if (tick - (this.thawTickById.get(tee.id) ?? -Infinity) > REFREEZE_TICKS) this.onFreezeOnset(tee, me, tick);
      }
      if (!tee.alive) continue;
      const name = names?.get(tee.id);
      const keys = tee.frozen ? -1 : inputKeysOf(tee);
      const seen = this.lastInputById.get(tee.id);
      if (seen === undefined || (name !== undefined && seen.name !== name)) {
        this.lastInputById.set(tee.id, {
          name: name ?? "",
          angle: tee.angle,
          attack: tee.attackTick,
          keys,
          x: tee.pos.x,
          y: tee.pos.y,
          at: tick,
          firstSeen: tick,
          changed: -1,

          settleUntil: 0,
        });
        continue;
      }
      if (seen.at === tick) continue;

      const changed =
        tee.angle !== seen.angle ||
        tee.attackTick !== seen.attack ||
        (keys >= 0 && seen.keys >= 0 && keys !== seen.keys) ||
        (keys >= 0 && !keysNeutral(keys) && Math.hypot(tee.pos.x - seen.x, tee.pos.y - seen.y) >= HELD_MOVE_MIN);
      if (changed && tick >= seen.settleUntil) seen.changed = tick;
      if (me !== undefined && tee.id !== me.id && ((tee.attackTick !== seen.attack && vdistance(tee.pos, me.pos) < SWING_AT_US_PX) || tee.hookedPlayer === me.id)) this.atUsById.set(tee.id, tick);

      if (tee.id !== this.ownId && friends.some((f) => f.id !== tee.id && ((tee.attackTick !== seen.attack && !f.frozen && vdistance(tee.pos, f.pos) < SWING_AT_US_PX) || tee.hookedPlayer === f.id))) this.atFriendById.set(tee.id, tick);
      seen.angle = tee.angle;
      seen.attack = tee.attackTick;
      if (keys >= 0) seen.keys = keys;
      seen.x = tee.pos.x;
      seen.y = tee.pos.y;
      seen.at = tick;
    }
  }

  private inputIdle(t: TeeState, strict = false): boolean {
    const seen = this.lastInputById.get(t.id);
    if (seen === undefined) return strict;
    if (seen.changed < 0) return strict || this.world.tick - seen.firstSeen > AFK_TICKS;
    return this.world.tick - seen.changed > AFK_TICKS;
  }

  private afk(t: TeeState, strict = false): boolean {
    return this.world.serverAfk(t.id) || this.world.notPlaying(t.id) || this.inputIdle(t, strict);
  }

  private awayInGame(t: TeeState): boolean {
    return !this.world.notPlaying(t.id) && (this.world.serverAfk(t.id) || this.inputIdle(t));
  }

  private parkedInFreeze(t: TeeState): boolean {
    if (!t.frozen) return false;
    return t.deepFrozen === true || this.world.tick - (this.frozenSinceById.get(t.id) ?? this.world.tick) > CROWD_FROZEN_TICKS;
  }

  private spared(t: TeeState, card: TwClientInfo | undefined): boolean {
    const nameKey = (card?.name ?? "").trim().toLowerCase();
    const clanKey = (card?.clan ?? "").trim().toLowerCase();
    if (this.onList("ignore", nameKey, t.id)) return true;
    if (!t.frozen && (this.onList("friend", nameKey, t.id) || this.clanFriend(clanKey, t.id))) return true;

    if (!t.frozen && this.helping(t.id)) return true;
    const atWar = this.onList("war", nameKey, t.id) || listed(this.relations.clanWar, clanKey);

    return !atWar && !this.duelNow() && this.awayInGame(t);
  }

  private updateChase(snap: TwSnapshotUnpacker, self: TeeState): void {
    const name = this.cfg.targetName;
    const tick = this.world.tick;

    if (this.chase && (this.nav === null || this.navArgs !== this.chaseWalk)) this.chase = false;
    if (name === undefined || this.duelNow()) {
      if (this.chase) this.log(this.cancelNav(name === undefined ? "target cleared" : "a duel"));
      this.chase = false;
      this.chaseLost = null;
      return;
    }
    const want = foldName(name);
    const card = snap.AllObjClientInfo.find((c) => c.id !== this.ownId && !this.isPartnerNow(c.id) && foldName(c.name ?? "") === want);
    const tee = card === undefined ? undefined : this.world.getTee(card.id);
    if (this.chase) {

      if (want !== this.chaseFor) {
        this.log(this.cancelNav("a new target"));
        this.chase = false;
        return;
      }
      if (card === undefined || this.world.notPlaying(card.id) || (tee !== undefined && tee.alive && vdistance(self.pos, tee.pos) <= CHASE_END_PX)) {
        this.log(this.cancelNav(card === undefined ? "the target left" : "at the target"));
        this.chase = false;
      }
      return;
    }
    if (card === undefined || tee === undefined || this.mode !== "fight" || this.nav !== null || self.frozen || !self.alive) return;
    if (this.world.notPlaying(card.id) || tick - this.chaseTick < TRAVEL_RETRY_TICKS) return;
    let reply: string;
    if (tee.alive) {
      if (vdistance(self.pos, tee.pos) <= ENGAGED_PX) return;
      reply = this.gotoPlayer(this.localCard(card).name ?? card.name, self, {});
    } else {
      const key = `${Math.trunc(tee.pos.x / 32)},${Math.trunc(tee.pos.y / 32)}`;
      if (key === this.chaseLost) return;
      const goal = this.followTile(tee.pos);
      if (goal === null) return;
      this.chaseLost = key;
      reply = this.startNav([this.followGoal(goal, `${card.name} (last seen)`)], {}, false);
    }
    this.chaseTick = tick;
    if (this.nav === null) return;
    this.chase = true;
    this.chaseWalk = this.navArgs;
    this.chaseFor = want;
    this.log(`target ${card.name}: out of reach, going to ${tee.alive ? "them" : "where they were last seen"} -- ${reply}`);
  }
  private chase = false;
  private chaseTick = -Infinity;
  private chaseLost: string | null = null;

  private chaseWalk: { goals: readonly NavGoal[]; navOpts: NavOpts } | null = null;
  private chaseFor = "";

  private staggered(ownId: number, self: TeeState, targetId: number): boolean {
    if (TEAM_STAGGER_TICKS <= 0) return false;
    const tick = this.world.tick;

    if (this.staggerId === targetId && tick >= this.staggerFrom - 1) {
      if (tick >= this.staggerUntil) return false;

      if (!this.staggerHolds(ownId, self, targetId) || (this.atUsById.get(targetId) ?? -Infinity) >= this.staggerFrom) {
        this.staggerUntil = -1;
        return false;
      }
      return true;
    }
    this.staggerId = targetId;
    this.staggerFrom = tick;
    this.staggerUntil = -1;
    const pid = this.partnerId;
    if (pid === null || pid < 0 || ownId < pid || !this.staggerHolds(ownId, self, targetId)) return false;
    const mate = this.world.getTee(pid) as TeeState;
    if (vdistance(mate.pos, self.pos) > STAGGER_NEAR_PX || mate.hookedPlayer >= 0 || this.cfg.targetName !== undefined) return false;
    if (this.world.tick - (this.atUsById.get(targetId) ?? -Infinity) < AT_US_MEMORY_TICKS) return false;
    this.staggerUntil = tick + TEAM_STAGGER_TICKS;
    return true;
  }

  private staggerHolds(ownId: number, self: TeeState, targetId: number): boolean {
    const pid = this.partnerId;
    if (pid === null || pid < 0 || this.duelNow() || !this.isPartnerNow(pid)) return false;
    const mate = this.world.getTee(pid);
    const him = this.world.getTee(targetId);
    if (mate === undefined || him === undefined || !mate.alive || !him.alive || mate.frozen || self.frozen || self.hookedPlayer >= 0 || him.hookedPlayer === ownId) return false;
    return isGrounded(this.world, self);
  }
  private staggerId = -1;
  private staggerFrom = 0;
  private staggerUntil = -1;

  private partnerFinishes(tee: TeeState, ownId: number, me: TeeState | undefined): boolean {
    const pid = this.partnerId;
    if (pid === null || pid < 0 || !tee.frozen || tee.id === pid || this.duelNow()) return false;
    const mate = this.world.getTee(pid);
    if (mate === undefined || !mate.alive || mate.frozen || mate.hookedPlayer !== tee.id || !this.isPartnerNow(pid)) return false;
    if (tee.hookedPlayer === pid || this.world.tick - (this.atFriendById.get(tee.id) ?? -Infinity) < AT_US_MEMORY_TICKS) return false;
    return !(me?.hookedPlayer === tee.id && ownId < pid);
  }

  private pickTarget(snap: TwSnapshotUnpacker, ownId: number, selfPos: Vec2): number {

    if (this.cfg.targetName !== undefined && !this.duelNow()) {

      const want = foldName(this.cfg.targetName);
      const info = snap.AllObjClientInfo.find((c) => foldName(c.name ?? "") === want);
      if (!info || info.id === ownId || this.isPartnerNow(info.id)) return -1;
      const tee = this.world.getTee(info.id);
      if (tee === undefined || !tee.alive) return -1;

      return this.partnerFinishes(tee, ownId, this.world.getTee(ownId)) ? -1 : info.id;
    }

    const me = this.world.getTee(ownId);
    let best = -1;
    let bestScore = -Infinity;

    this.refreshInputClock();
    const info = new Map(snap.AllObjClientInfo.map((c) => [c.id, c]));
    let keepSettled = false;

    const wb = this.wbHolding();
    const wbSide = wb === null ? null : this.wbChooser.side;

    const meInLeash = wb !== null && wbSide !== null && inWbHall(wb, wbSide, Math.trunc(selfPos.x / 32), Math.trunc(selfPos.y / 32));

    const ropeOnUs = this.world.allTees().some((t) => t.alive && t.id !== ownId && t.hookedPlayer === ownId && !this.isFriendId(t.id));

    const lowerRole = this.wbGuardFor(wb) && wb !== null && wbSide !== null && this.wbLowerRole(ownId, wb, wbSide);
    const guard = this.wbGuardFor(wb) && !lowerRole && wb !== null && wbSide !== null && meInLeash && me !== undefined ? this.wbGuard(ownId, wb, wbSide, me) : null;

    const finish = this.finishTargetOn;
    const hunted =
      finish &&
      this.world
        .allTees()
        .some(
          (t) =>
            t.alive &&
            t.id !== ownId &&
            !t.frozen &&
            !this.spared(t, info.get(t.id)) &&
            (t.hookedPlayer === ownId || this.world.tick - (this.atUsById.get(t.id) ?? -Infinity) < AT_US_MEMORY_TICKS),
        );
    for (const tee of this.world.allTees()) {
      if (tee.id === ownId || !tee.alive) continue;
      const card = info.get(tee.id);
      const nameKey = (card?.name ?? "").trim().toLowerCase();
      const clanKey = (card?.clan ?? "").trim().toLowerCase();

      if (this.onList("friend", nameKey, tee.id) || this.onList("ignore", nameKey, tee.id)) continue;
      if (this.clanFriend(clanKey, tee.id)) continue;

      if (this.helping(tee.id)) continue;
      const atWar = this.onList("war", nameKey, tee.id) || listed(this.relations.clanWar, clanKey);

      if (!atWar && !this.duelNow() && this.awayInGame(tee)) continue;

      if (!atWar && !this.duelNow() && this.world.notPlaying(tee.id) && !wbWalkAllowed(this.wbDef, Math.trunc(tee.pos.x / 32), Math.trunc(tee.pos.y / 32))) continue;
      const d = vdistance(selfPos, tee.pos);
      if (d > TARGET_MAX_PX) continue;
      if (this.partnerFinishes(tee, ownId, me)) continue;
      let inWb = false;
      let counter = false;

      let leashKept = false;
      if (wb !== null && wbSide !== null) {
        const ttx = Math.trunc(tee.pos.x / 32);
        const tty = Math.trunc(tee.pos.y / 32);

        const atUs = this.world.tick - (this.atUsById.get(tee.id) ?? -Infinity) < AT_US_MEMORY_TICKS;
        if (!meInLeash) {
          if (!atWar) continue;
        } else {
          const roped = tee.hookedPlayer === ownId || me?.hookedPlayer === tee.id;

          if (atUs && d <= TUNING.hookLength + COUNTER_REACH_PX && !inWbLeash(wb, wbSide, ttx, tty)) counter = true;
          if (!roped && !atWar && !counter && guard?.corridor?.id !== tee.id && !inWbLeash(wb, wbSide, ttx, tty)) {

            if (!(finish && tee.id === this.targetId && tee.frozen && this.world.tick - (this.frozenSinceById.get(tee.id) ?? this.world.tick) <= FINISH_MAX_HOLD_TICKS)) continue;
            leashKept = true;
          }
        }
        inWb = inWbZone(wb, wbSide, ttx, tty);

        if (this.wbGuardFor(wb) && !lowerRole && inWb && !atWar && tee.hookedPlayer !== ownId && me?.hookedPlayer !== tee.id) {
          if (!tee.frozen && !atUs && tee.vel.y > 0 && !inAnyBox(sideDef(wb, wbSide).zone, ttx, tty)) continue;
          if (tee.frozen && tee.vel.y > WB_FALLING_PX) continue;
        }

        if (guard !== null && !atWar && guard.lower.includes(tee.id) && tee.hookedPlayer !== ownId && me?.hookedPlayer !== tee.id) {
          if (guard.route2?.id !== tee.id) continue;
          if (!guard.reached && tee.id !== this.targetId) continue;
        }
      }

      if (this.trapCare() && this.inDeadZone(tee.pos) && !this.inDeadZone(selfPos) && guard?.corridor?.id !== tee.id) continue;

      const frozenFor = tee.frozen ? this.world.tick - (this.frozenSinceById.get(tee.id) ?? this.world.tick) : 0;

      const settledAnyway =
        finish &&
        tee.frozen &&
        frozenFor > (this.cfg.plannerCfg?.settledFreezeTicks ?? PLANNER_DEFAULTS.settledFreezeTicks) &&
        !(tee.id === this.targetId && frozenFor <= FINISH_MAX_HOLD_TICKS) &&
        !(WB_FINISH && wb !== null && wbSide !== null && meInLeash && inWb);

      const roped = ropedOn(this.world.allTees(), tee, this.ownId);
      const sealed =
        !settledAnyway &&
        !roped &&
        guard?.corridor?.id !== tee.id &&
        (tee.frozen || (tee.id === this.targetId && this.nearFreeze(tee.pos))) &&
        (this.wbGuardFor(wb) && !lowerRole && inWb && tee.frozen && me !== undefined ? this.wbSealedNow(tee, me) || (finish && this.isHeld(tee, roped)) : finish && tee.frozen ? this.isHeld(tee, roped) : this.isSealed(tee, false, roped));

      const wbFinish = WB_FINISH && wb !== null && wbSide !== null && meInLeash && tee.frozen && !sealed && inWb;

      const finishing =
        wbFinish ||
        (tee.id === this.targetId && tee.frozen && !sealed && (finish ? frozenFor <= FINISH_MAX_HOLD_TICKS : frozenFor <= FINISH_BLOCK_TICKS && this.nearFreeze(tee.pos)));
      const settled =
        sealed || (!finishing && frozenFor > (this.cfg.plannerCfg?.settledFreezeTicks ?? PLANNER_DEFAULTS.settledFreezeTicks));

      if (settled) {
        if (tee.id === this.targetId && !leashKept) keepSettled = true;
        continue;
      }

      const outOfReach = d >= PATH_NEAR_PX && !atWar && tee.hookedPlayer !== ownId && me?.hookedPlayer !== tee.id && guard?.corridor?.id !== tee.id && !this.reachable(selfPos, tee);

      if (outOfReach && this.world.notPlaying(tee.id) && this.inputIdle(tee)) continue;

      if (this.edgeSkip && wb !== null && wbSide !== null && meInLeash && !inWb && !tee.frozen && !atWar && !counter && guard?.corridor?.id !== tee.id) {
        const roped = tee.hookedPlayer === ownId || me?.hookedPlayer === tee.id;
        const atUsNow = this.world.tick - (this.atUsById.get(tee.id) ?? -Infinity) < AT_US_MEMORY_TICKS;
        if (!roped && !atUsNow && !this.edgeFree(wb, wbSide, tee) && !this.edgeReachable(selfPos, tee)) continue;
      }
      let score = 0;
      if (atWar) score += 900;
      if (tee.hookedPlayer === ownId) score += 1000;
      if (me?.hookedPlayer === tee.id) score += 800;

      if (tee.id === this.targetId && tee.frozen && d < BLOCKING_RANGE_PX) score += this.cfg.plannerCfg?.blockHoldScore ?? PLANNER_DEFAULTS.blockHoldScore;
      if (finish && tee.id === this.targetId && tee.frozen && d < ENGAGED_PX && !hunted) score += FINISH_HOLD_SCORE;
      if (finishing && d < BLOCKING_RANGE_PX && !hunted) score += FINISH_BLOCK_SCORE;

      if (wbFinish && WB_THAW_URGENCY > 0) score += WB_THAW_URGENCY * (1 - Math.min(1, tee.freezeTicksLeft / 150));
      if (this.world.tick - tee.attackTick < AGGRESSOR_MEMORY_TICKS && d < AGGRESSOR_RANGE_PX) score += 500;
      if (this.world.tick - (this.atFriendById.get(tee.id) ?? -Infinity) < AT_US_MEMORY_TICKS) score += AT_FRIEND_SCORE;

      if (!ropeOnUs && !this.duelNow() && tee.hookedPlayer >= 0 && this.isPartnerNow(tee.hookedPlayer)) score += PARTNER_ROPED_SCORE;
      const prev = this.lastSeenDist.get(tee.id);
      if (prev !== undefined && d < prev - 1) score += 200;

      if (tee.id === this.targetId) {
        const hold = this.cfg.plannerCfg?.targetHold ?? TARGET_HOLD_SCORE;
        score += d <= ENGAGED_PX ? hold : hold * Math.max(0, 1 - (d - ENGAGED_PX) / HOLD_FADE_PX);
      }
      score -= d * TARGET_DIST_WEIGHT;
      if (outOfReach) score -= OUT_OF_REACH_SCORE;
      if (inWb) score += WB_ZONE_SCORE;
      if (guard?.corridor?.id === tee.id) score += WB_CORRIDOR_SCORE;
      this.lastSeenDist.set(tee.id, d);
      if (score > bestScore) {
        bestScore = score;
        best = tee.id;
      }
    }

    if (best === -1 && keepSettled) return this.targetId;
    return best;
  }

  private lastPlan: RecFrame["plan"] = undefined;

  private readonly aimLog: { tick: number; x: number; y: number }[] = [];
  private readonly echoMiss = new Float64Array(ECHO_MAX_TICKS + 1);
  private readonly echoSeen = new Float64Array(ECHO_MAX_TICKS + 1);
  private echoSamples = 0;
  private snapshotGap = 2;
  private readonly snapshotGaps: number[] = [];
  private lastSnapTick = -1;

  private readonly firePresses: number[] = [];
  private readonly swingLags: { at: number; lag: number }[] = [];
  private lastAttackTick = -1;
  private frozenSeenTick = -Infinity;

  private readonly hookPresses: number[] = [];
  private readonly hookLags: { at: number; lag: number }[] = [];
  private lastSentHook = 0;
  private hookPrev: HookSnap | null = null;

  private readonly inputLags: { at: number; lag: number }[] = [];
  private readonly inputLagSink = (s: InputLagSample): void => this.noteInputLag(s);

  private recordFrame(self: TeeState): void {

    if (!this.acting) this.heldClipTick = this.world.tick;
    if (!this.clipMapSet && this.collisionReady) {
      this.clipRing.setMap(this.world.collision);
      this.clipMapSet = true;
    }
    if (!this.clipMapSet) return;

    const near = this.world
      .allTees()
      .filter((t) => t.id !== self.id && t.alive)
      .sort((a, b) => vdistance(a.pos, self.pos) - vdistance(b.pos, self.pos))
      .slice(0, 3);
    const wire = this.cfg.humanlike === false ? null : this.lastWire;
    this.clipRing.push({
      tick: this.world.tick,
      tees: [snapTee(self), ...near.map(snapTee)],

      inputs: [snapInput(self.id, wire === null ? this.prevInput : { ...this.prevInput, targetX: wire.x, targetY: wire.y })],
      events: [],
      ...(wire === null ? {} : { planned: wire.planned, cursor: { pinned: wire.shape.pinned, reason: wire.shape.reason } }),
      plan: this.lastPlan,
      walk: this.nav?.goal?.label,

      ...((this.nav !== null && (this.nav.crossing || this.nav.plannedFreeze)) || (this.soloRun() && this.gores?.running === true) ? { plannedFreeze: true } : {}),
    });

    this.lastPlan = undefined;
    if (++this.framesSinceScan >= CLIP_SCAN_EVERY_FRAMES) {
      this.framesSinceScan = 0;
      this.maybeClip(self.id);
    }
  }

  private clipCrossFail(note: string): void {
    if (this.ownId < 0 || this.world.tick - this.lastCrossClipTick < CROSS_CLIP_COOLDOWN_TICKS) return;
    const rec = this.clipRing.toRecording({ map: this.mapName(), controller: this.brainName(), selfId: this.ownId });
    if (rec === null || rec.frames.length < 50) return;
    this.lastCrossClipTick = this.world.tick;

    const file = this.writeClip(rec, `cross-fail-${this.world.tick}-s0`);
    if (file !== null) this.emit("event", `clip saved: cross-fail (${note}) -> ${file}`);
  }

  private maybeClip(selfId: number): void {
    if (this.world.tick - this.lastClipTick < CLIP_COOLDOWN_TICKS) return;

    if (!this.acting) return;
    const rec = this.clipRing.toRecording({ map: this.mapName(), controller: this.brainName(), selfId });
    if (rec === null || rec.frames.length < 50) return;
    const worst = mergeOverlapping(findIncidents(rec, { selfId, noFoe: this.goresOn, ddrace: this.ddraceOn }))
      .filter((i) => i.severity >= (CLIP_SEVERITY_BY_KIND[i.kind] ?? CLIP_SEVERITY))

      .filter((i) => i.tick >= rec.frames[Math.floor(rec.frames.length / 2)].tick)

      .filter((i) => i.tick > this.heldClipTick)
      .sort((a, b) => b.severity - a.severity)[0];
    if (worst === undefined) return;
    this.lastClipTick = this.world.tick;
    const file = this.writeClip(rec, `${worst.kind}-${worst.tick}-s${Math.round(worst.severity)}`);
    if (file !== null) this.emit("event", `clip saved: ${worst.kind} (${worst.note}) -> ${file}`);
  }

  private writeClip(rec: Recording, name: string): string | null {
    try {
      const dir = this.cfg.clipDir ?? DEFAULT_CLIP_DIR;
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${name.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`);
      const cards = this.client?.SnapshotUnpacker?.AllObjClientInfo ?? [];
      rec.players = cards.map((card) => {
        const c = this.localCard(card);
        return {
          id: c.id,
          name: c.name ?? "",
          clan: c.clan ?? "",
          skin: c.skin ?? "default",
          cc: (c.use_custom_color ?? 0) !== 0,
          cb: c.color_body ?? 0,
          cf: c.color_feet ?? 0,
        };
      });
      writeFileSync(file, JSON.stringify(rec));
      this.stats.clips++;
      this.pruneClips(dir);
      return file;
    } catch (err) {
      this.log(`could not write clip: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  private pruneClips(dir: string, maxBytes: number = CLIP_TOTAL_MAX_BYTES): void {
    try {
      const auto: { file: string; kind: string; mtime: number; severity: number; size: number }[] = [];
      const orders: { file: string; mtime: number; size: number }[] = [];

      const withHtml = (file: string, size: number): number => {
        try {
          return size + statSync(file.replace(/\.json$/, ".html")).size;
        } catch {
          return size;
        }
      };
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".json") || name.startsWith("manual-")) continue;
        if (name.startsWith("order-")) {
          const file = join(dir, name);
          const st = statSync(file);
          orders.push({ file, mtime: st.mtimeMs, size: withHtml(file, st.size) });
          continue;
        }
        const m = /^(.*)-\d+-s(\d+)\.json$/.exec(name);

        const old = m === null ? /^(cross-fail)-\d+\.json$/.exec(name) : null;
        if (m === null && old === null) continue;
        const file = join(dir, name);
        const st = statSync(file);
        auto.push({ file, kind: (m ?? old)![1], mtime: st.mtimeMs, severity: m === null ? 0 : Number(m[2]), size: withHtml(file, st.size) });
      }
      const drop = (file: string): void => {
        rmSync(file, { force: true });
        rmSync(file.replace(/\.json$/, ".html"), { force: true });
      };

      const survivors: { file: string; mtime: number; size: number }[] = [];
      orders.sort((a, b) => b.mtime - a.mtime);
      for (const c of orders.slice(ORDER_CLIP_KEEP)) drop(c.file);
      survivors.push(...orders.slice(0, ORDER_CLIP_KEEP));
      auto.sort((a, b) => b.mtime - a.mtime || b.severity - a.severity);
      const perKind = new Map<string, number>();
      let kept = 0;
      for (const c of auto) {
        const n = perKind.get(c.kind) ?? 0;
        if (kept < CLIP_KEEP && n < CLIP_KEEP_PER_KIND) {
          perKind.set(c.kind, n + 1);
          kept++;
          survivors.push(c);
          continue;
        }
        drop(c.file);
      }

      survivors.sort((a, b) => b.mtime - a.mtime);
      let total = survivors.reduce((sum, c) => sum + c.size, 0);
      while (total > maxBytes && survivors.length > 1) {
        const c = survivors.pop()!;
        drop(c.file);
        total -= c.size;
      }
    } catch (err) {
      this.log(`could not prune clips: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private ensurePlanner(): Planner {
    if (this.planner === null) {
      this.planner = new Planner(this.plannerCfgNow());
      this.planner.setDeadZone(this.deadCells);
      this.planner.setFreezeMemory(this.memory);
      if (this.cfg.opponentDirNet) this.planner.setOpponentDirNet(this.cfg.opponentDirNet);
    }
    return this.planner;
  }

  duelList(): DuelRow[] {
    return readDuelFile(join(dirname(this.cfg.relationsFile ?? RELATIONS_FILE), "duels.json"));
  }

  clipList(): { name: string; size: number; when: number }[] {
    try {
      const dir = this.cfg.clipDir ?? DEFAULT_CLIP_DIR;
      return readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => {
          const st = statSync(join(dir, f));
          return { name: f, size: st.size, when: st.mtimeMs };
        })
        .sort((a, b) => b.when - a.when)
        .slice(0, 200);
    } catch {
      return [];
    }
  }

  clipPath(name: string): string | null {
    if (!/^[\w.-]+\.json$/.test(name)) return null;
    const dir = this.cfg.clipDir ?? DEFAULT_CLIP_DIR;
    const full = join(dir, name);
    return existsSync(full) ? full : null;
  }

  commandNames(): string[] {
    return commandSpecs((s) => s, this.raceAllowed(), this.goresAllowed(), this.ddraceAllowed(), this.soloSwitch()).map((c) => c.name);
  }

  commandList(): CommandListItem[] {
    const en = commandSpecs(EN_T, this.raceAllowed(), this.goresAllowed(), this.ddraceAllowed(), this.soloSwitch());
    return commandSpecs((s) => s, this.raceAllowed(), this.goresAllowed(), this.ddraceAllowed(), this.soloSwitch()).map((c, i) => ({ name: c.name, args: c.args, ru: c.desc, en: en[i].desc, words: c.words, pool: c.pool }));
  }

  knobs(): { key: string; value: unknown; def: unknown; changed: boolean }[] {
    const over = (this.cfg.plannerCfg ?? {}) as Record<string, unknown>;
    return Object.entries(PLANNER_DEFAULTS)
      .filter(([key]) => (WB_GUARD || !GUARD_ONLY_KNOBS.has(key)) && !FNG_KNOBS.has(key))
      .map(([key, plannerDef]) => {

        const def = key in this.startCfg ? this.startCfg[key] : plannerDef;
        const value = key in over ? over[key] : def;
        return { key, value, def, changed: value !== def };
      })
      .sort((a, b) => (a.key < b.key ? -1 : 1));
  }

  resetKnobs(): string {
    this.cfg.plannerCfg = { ...this.startCfg } as BotConfig["plannerCfg"];
    for (const k of Object.keys(this.baseCfg)) delete this.baseCfg[k];
    Object.assign(this.baseCfg, this.startCfg);

    this.tryName = DEFAULT_ARM;
    this.planner = null;
    this.log("search settings: all back to the release defaults");
    return "all search settings back to the defaults";
  }

  setKnob(key: string, raw: unknown): string {
    const defaults = PLANNER_DEFAULTS as Record<string, unknown>;
    if (!(key in defaults) || (!WB_GUARD && GUARD_ONLY_KNOBS.has(key)) || FNG_KNOBS.has(key)) return t("нет такой настройки: {key}", { key });

    const def = key in this.startCfg ? this.startCfg[key] : defaults[key];
    let value: unknown = raw;
    if (raw === undefined || raw === null || String(raw).trim() === "") value = def;
    else if (typeof def === "number") {
      const n = typeof raw === "number" ? raw : Number(String(raw).trim().replace(",", "."));
      if (!Number.isFinite(n)) return t("{key}: нужно число", { key });
      value = n;
    } else if (typeof def === "boolean") {
      value = raw === true || raw === "true" || raw === 1 || raw === "1";
    } else if (typeof def === "string") {
      value = String(raw);
    }
    const next = { ...(this.cfg.plannerCfg ?? {}) } as Record<string, unknown>;

    if (value === def && !(key in this.startCfg)) delete next[key];
    else next[key] = value;
    this.cfg.plannerCfg = next as BotConfig["plannerCfg"];

    if (value === def && !(key in this.startCfg)) delete this.baseCfg[key];
    else this.baseCfg[key] = value;
    this.planner = null;
    this.log(t(value === def ? "настройка {key} = {value} (по умолчанию)" : "настройка {key} = {value}", { key, value: JSON.stringify(value) }));
    return `${key} = ${JSON.stringify(value)}`;
  }

  configInfo(): {
    map: string;
    planner: Record<string, unknown>;
    memory: { events: number; map: string } | null;
    traps: number;
  } {
    let traps = 0;
    if (this.deadCells !== null) for (const v of this.deadCells.cells) traps += v;
    return {
      map: this.mapName(),
      planner: { ...(this.cfg.plannerCfg ?? {}) },
      memory: this.memory === null ? null : { events: this.memory.noted, map: this.mapName() },
      traps,
    };
  }

  private brainName(): string {
    return this.cfg.planner === true ? "planner" : this.cfg.scripted === true ? "scripted" : "net";
  }

  private loadRelations(): void {
    try {
      const raw = JSON.parse(readFileSync(this.cfg.relationsFile ?? RELATIONS_FILE, "utf8")) as Record<string, string[]> & { v?: number };
      this.relationsVersion = typeof raw.v === "number" ? raw.v : 1;
      for (const key of ["war", "friend", "clanWar", "clanFriend", "ignore"] as const) {

        for (const v of raw[key] ?? []) if (!new RegExp(COMMAND_CHAIN.source, "i").test(v)) this.relations[key].set(v.trim().toLowerCase(), v);
      }
    } catch {

    }
  }

  private saveLang(l: Lang): void {
    const file = this.cfg.settingsFile;
    if (file === undefined) return;
    try {
      const cur = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as unknown;
      if (cur === null || typeof cur !== "object" || Array.isArray(cur) || typeof (cur as Record<string, unknown>).server !== "string") return;
      if ((cur as Record<string, unknown>).lang === l) return;
      writeJsonAtomic(file, JSON.stringify({ ...(cur as Record<string, unknown>), lang: l }, null, 2));
    } catch {

    }
  }

  private saveLowCpu(on: boolean): void {
    const file = this.cfg.settingsFile;
    if (file === undefined) return;
    try {
      const cur = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as unknown;
      if (cur === null || typeof cur !== "object" || Array.isArray(cur) || typeof (cur as Record<string, unknown>).server !== "string") return;
      const v = on ? "on" : "off";
      if ((cur as Record<string, unknown>).lowCpu === v) return;
      writeJsonAtomic(file, JSON.stringify({ ...(cur as Record<string, unknown>), lowCpu: v }, null, 2));
    } catch {

    }
  }

  private ownerOrder(who: string, message: string, whisper: boolean): boolean {
    if (this.owner === "" || who !== this.owner) return false;
    let text: string | null = null;
    for (const n of new Set([this.serverName().replace(/^@/, ""), this.cfg.name])) {
      text = addressed(message, n, whisper);
      if (text !== null) break;
    }
    if (text === null) return false;
    const now = Date.now();
    if (now - this.lastOrderMs < ORDER_MIN_INTERVAL_MS) {
      this.tellOwner(false);
      return true;
    }
    this.lastOrderMs = now;
    const seq = ++this.orderSeq;
    const players = (this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).filter((c) => c.id !== this.ownId).map((c) => (c.name ?? "").trim()).filter((n) => n !== "");
    const order = parseOrder(text, this.owner, players);
    if (order !== null) {
      this.runOrder(text, order);
      return true;
    }
    if (this.llm === null) {
      this.emit("event", t("владелец {owner}: \"{text}\" -- такого приказа не знает (модель не настроена)", { owner: this.owner, text }));
      this.tellOwner(false);
      return true;
    }
    const owner = this.owner;

    const ownerClan = (this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).find((c) => c.id !== this.ownId && (c.name ?? "").trim() === owner)?.clan ?? "";

    const selfNames = [this.cfg.name, this.partnerName].filter((n) => n !== "");
    void modelOrder(text, owner, players, llmChain(this.llm), this.orderReference(), this.ownerCommands(), fetch, 8000, this.orderState(), ownerClan, selfNames)
      .then((o) => {
        if (this.stopping || this.owner !== owner || seq !== this.orderSeq) return;
        if (o === null) {
          this.emit("event", t("владелец {owner}: \"{text}\" -- модель не дала приказа", { owner, text }));
          this.tellOwner(false);
        } else if (/^!d\s+!?(?:kill|reset)\b/i.test(o.command)) {

          this.emit("event", t("владелец {owner}: \"{text}\" -> {command}: не по слову модели (второй бот может быть в дуэли; !d kill в окне делает это)", { owner, text, command: o.command }));
          this.tellOwner(false);
        } else if (/^!(?:kill|reset)\b/i.test(o.command) && !PLAIN_RESET.test(text) && this.duelHoldsKill()) {

          this.emit("event", t("владелец {owner}: \"{text}\" -> {command}: не по слову модели в дуэли, смерть засчитывается сопернику (\"убей себя\" или !kill в консоли делает это)", { owner, text, command: o.command }));
          this.tellOwner(false);
        } else this.runOrder(text, o);
      })
      .catch((e: unknown) => this.emit("event", t("приказ владельца не выполнен: {err}", { err: e instanceof Error ? e.message : String(e) })));
    return true;
  }

  private ownerCommands(): Set<string> {
    const set = new Set(this.commandNames().filter((c) => !ORDER_EXCLUDED.has(c)));
    set.add("d");

    set.delete("vote");
    return set;
  }

  private orderState(): string {
    const lists = this.relationsInfo();
    const list = (k: "friend" | "war" | "ignore"): string => (lists[k].length === 0 ? "nobody" : lists[k].join(", "));
    const target = this.targetId >= 0 ? this.serverNameOf(this.targetId) : "none, picks itself";
    return `target ${target}; mode ${this.mode}; friends: ${list("friend")}; war: ${list("war")}; ignored: ${list("ignore")}; WB ${this.wbMode}; duel ${this.duelMode}; race ${this.raceOn ? "on" : "off"}; gores ${this.goresOn ? "on" : "off"}.`;
  }

  private orderReference(): string {
    const lines = helpText(EN_T, this.raceAllowed(), this.goresAllowed(), this.ddraceAllowed(), this.soloSwitch()).split("\n");
    if (lines[0] === ORIGIN_HELP_LINE) lines.splice(0, 2);
    return lines
      .filter((l) => {
        const m = /^\s*!(\w+)/.exec(l);
        if (m === null) return true;
        const w = m[1].toLowerCase();
        return !ORDER_EXCLUDED.has(w) && w !== "vote";
      })
      .join("\n");
  }

  private runOrder(text: string, order: Order): void {

    if (ORDER_IDENTITY.test(order.command)) {
      this.emit("event", t("владелец {owner}: \"{text}\" -> {command}: не из чата (ник, клан и скин меняют окно или консоль)", { owner: this.owner, text, command: order.command }));
      this.tellOwner(false);
      return;
    }

    const isClip = /^!(?:d\s+!?)?clip\b/i.test(order.command);
    if (isClip) {
      const now = Date.now();
      if (now - this.lastOrderClipMs < ORDER_CLIP_MS) {
        this.emit("event", t("владелец {owner}: \"{text}\" -> {command}: не чаще раза в минуту", { owner: this.owner, text, command: order.command }));
        this.tellOwner(false);
        return;
      }
      this.lastOrderClipMs = now;
    }
    const line = isClip ? order.command.replace(/^!(d\s+)?!?clip\b/i, (_m, d: string | undefined) => (d === undefined ? "!orderclip" : `!${d}!orderclip`)) : order.command;

    const out = (this.handleConsole as (line: string) => string | Promise<string>)(line);
    void Promise.resolve(out)
      .then((r) => {
        const reply = String(r).split("\n")[0];
        this.emit("event", t("владелец {owner}: \"{text}\" -> {command}: {reply} ({said})", { owner: this.owner, text, command: order.command, reply, said: t(order.reply, order.args) }));

        const said = /^!d\b/i.test(order.command) ? reply.replace(/^[^:]*:\s*/, "") : reply;
        this.tellOwner(!/cooldown|nobody|not connected|refused|not alive|no map|not in the game|no tee|unknown|itself|not running|no answer|not sent|^!\w+[ :]/i.test(said));
      })
      .catch((e: unknown) => this.emit("event", t("приказ владельца не выполнен: {err}", { err: e instanceof Error ? e.message : String(e) })));
  }

  private tellOwner(done: boolean): void {
    this.emoteAnswer(done ? EMOTICON_EXCLAMATION : EMOTICON_QUESTION);
  }

  private loadOwner(): void {
    const file = this.cfg.settingsFile;
    if (file === undefined) return;
    try {
      const cur = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
      if (typeof cur.owner === "string") this.owner = cur.owner.trim();
      this.llm = cur.llmOff === true ? null : llmFrom(cur.llm);
      if (cur.llm !== undefined && this.llm === null && cur.llm !== "off") this.log(`settings.json "llm" is not {url, model, key} with an http(s) url (no login, query or #fragment in it): no model for chat orders`);
    } catch {

      this.llm = llmFrom(undefined);
    }
  }

  llmInfo(): { off: boolean; url: string; model: string; hasKey: boolean; presets: typeof LLM_PRESETS } {
    const l = this.llm;
    return { off: l === null, url: l?.url ?? FREE_LLM.url, model: l?.model ?? FREE_LLM.model, hasKey: (l?.key ?? "") !== "", presets: LLM_PRESETS };
  }

  setLlm(raw: unknown): string {
    if (raw === null) {
      this.saveSetting("llm", undefined);
      this.saveSetting("llmOff", undefined);
      this.llm = llmFrom(undefined);
      return `model for chat orders: ${FREE_LLM.url} (${FREE_LLM.model})`;
    }
    const o = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const url = typeof o.url === "string" ? (cleanLlmUrl(o.url) ?? "") : "";

    const saved = this.llm ?? this.savedLlm();
    const keep = saved !== null && saved.url === url ? saved.key : "";
    const next = llmFrom({ url, model: o.model, key: typeof o.key === "string" && o.key.trim() !== "" ? o.key : keep });
    if (next === null) return "no: an http(s) address (no login or key in it) and a model name are needed";
    this.saveSetting("llm", next);
    this.saveSetting("llmOff", undefined);
    this.llm = next;
    return `model for chat orders: ${next.url} (${next.model})${next.key !== "" ? ", key saved" : ""}`;
  }

  private savedLlm(): LlmConfig | null {
    const file = this.cfg.settingsFile;
    if (file === undefined) return null;
    try {
      const cur = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
      return cur.llm !== undefined ? llmFrom(cur.llm) : null;
    } catch {
      return null;
    }
  }

  private saveSetting(key: string, value: unknown): void {
    const file = this.cfg.settingsFile;
    if (file === undefined) return;
    try {
      const cur = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as unknown;
      if (cur === null || typeof cur !== "object" || Array.isArray(cur) || typeof (cur as Record<string, unknown>).server !== "string") return;
      const next: Record<string, unknown> = { ...(cur as Record<string, unknown>) };
      if (value === undefined) delete next[key];
      else next[key] = value;
      writeJsonAtomic(file, JSON.stringify(next, null, 2));
    } catch {

    }
  }

  private saveStrong(on: boolean): void {
    const file = this.cfg.settingsFile;
    if (file === undefined) return;
    try {
      const cur = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as unknown;
      if (cur === null || typeof cur !== "object" || Array.isArray(cur) || typeof (cur as Record<string, unknown>).server !== "string") return;
      const v = on ? "on" : "off";
      if ((cur as Record<string, unknown>).strong === v) return;
      writeJsonAtomic(file, JSON.stringify({ ...(cur as Record<string, unknown>), strong: v }, null, 2));
    } catch {

    }
  }

  private saveRelations(): void {
    try {
      const file = this.cfg.relationsFile ?? RELATIONS_FILE;
      mkdirSync(dirname(file), { recursive: true });
      writeJsonAtomic(
        file,
        JSON.stringify(
          {
            v: this.relationsVersion,
            war: [...this.relations.war.values()],
            friend: [...this.relations.friend].filter(([key]) => !this.teammates.has(key)).map(([, name]) => name),
            clanWar: [...this.relations.clanWar.values()],
            clanFriend: [...this.relations.clanFriend.values()],
            ignore: [...this.relations.ignore.values()],
          },
          null,
          1,
        ),
      );
    } catch (err) {
      this.log(`could not save the war list: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.onRelationsSaved?.();
  }

  onRelationsSaved: (() => void) | null = null;

  private relationCommand(key: "war" | "friend" | "clanWar" | "clanFriend" | "ignore", arg: string, label: string): string {
    const set = this.relations[key];
    let what = arg.trim();

    if (what !== "" && what.toLowerCase() !== "off" && (key === "war" || key === "friend" || key === "ignore") && !set.has(what.toLowerCase())) {
      if (this.isOwnName(what)) return `'${what}' is the bot itself`;
      what = this.serverNameFor(what);
      const hits = this.playersMatching(what, this.ownId);

      const exact = hits.find((h) => h.toLowerCase() === what.toLowerCase());

      const all = this.matchingLocalNames(what);
      if (exact !== undefined) what = exact;
      else if (all.length > 1) return t('{label}: "{what}" -- это {n}: {list}. Уточни.', { label, what: this.localNameOf(what), n: all.length, list: all.join(", ") });
      else if (hits.length === 1) what = hits[0];
    }
    if (what === "") {

      return set.size === 0 ? `${label}: nobody` : `${label}: ${[...set.values()].map((n) => this.localNameOf(n)).join(", ")}`;
    }
    if (what.toLowerCase() === "off") {

      const mates = key === "friend" ? [...set].filter(([k]) => this.teammates.has(k)) : [];
      set.clear();
      for (const [k, n] of mates) set.set(k, n);
      this.saveRelations();
      return `${label}: cleared`;
    }
    const who = what.toLowerCase();

    if (key === "friend" && this.teammates.has(who)) {
      this.teammates.delete(who);
      this.saveRelations();
      return `${label}: ${this.localNameOf(set.get(who) ?? what)}`;
    }
    if (key === "war") this.teammates.delete(who);
    if (set.has(who)) {
      const had = set.get(who) ?? what;
      set.delete(who);
      this.saveRelations();
      return `${label}: removed ${this.localNameOf(had)}`;
    }

    const opposites: ("war" | "friend" | "clanWar" | "clanFriend" | "ignore")[] =
      key === "war" ? ["friend", "ignore"] : key === "friend" ? ["war"] : key === "clanWar" ? ["clanFriend"] : key === "ignore" ? ["war"] : ["clanWar"];
    const moved = opposites.filter((o) => this.relations[o].delete(who));
    set.set(who, what);
    this.saveRelations();
    return `${label}: ${this.localNameOf(what)}${moved.length > 0 ? ` (was on the ${moved.join("/")} list)` : ""}`;
  }

  relationsInfo(): Record<"war" | "friend" | "ignore" | "clanWar" | "clanFriend" | "partner", string[]> {
    const r = this.relations;
    return {
      war: [...r.war.values()],
      friend: [...r.friend.values()],
      ignore: [...r.ignore.values()],
      clanWar: [...r.clanWar.values()],
      clanFriend: [...r.clanFriend.values()],

      partner: [...this.partnerKeys],
    };
  }

  private readonly teammates = new Set<string>();

  private readonly partnerKeys = new Set<string>();

  private partnerId: number | null = null;

  setPartnerId(id: number | null): void {

    if (id !== this.partnerId) this.duoLatch = null;
    this.partnerId = id;
  }

  private partnerWb: { side: WbSide; fixed: boolean } | null = null;
  setPartnerWbSide(side: WbSide | null, fixed = false): void {
    this.partnerWb = side === null ? null : { side, fixed };
  }

  wbSideHeld(): { side: WbSide; fixed: boolean } | null {
    const def = this.wbHolding();
    const side = this.wbChooser.side;
    if (def === null || side === null) return null;
    return { side, fixed: def.oneSided !== undefined || this.wbMode === "left" || this.wbMode === "right" };
  }

  private duoLatch: { side: WbSide; give: boolean } | null = null;
  private duoSide(ownId: number, def: WbDef, side: WbSide, self: TeeState): WbSide {
    const mate = this.partnerWb;
    const pid = this.partnerId;
    if (mate === null || pid === null || pid < 0 || pid === ownId || !this.isPartnerNow(pid) || this.duelNow()) {
      this.duoLatch = null;
      return side;
    }
    if (this.duoLatch !== null && mate.side !== this.duoLatch.side) this.duoLatch = null;
    if (mate.side !== side) return side;
    let give: boolean;
    if (this.duoLatch !== null && this.duoLatch.side === side) give = this.duoLatch.give;
    else {
      if (mate.fixed) give = true;
      else {
        const zone = sideDef(def, side).zone;
        const inHall = (t: TeeState | undefined): boolean => t !== undefined && t.alive && inAnyBox(zone, Math.trunc(t.pos.x / 32), Math.trunc(t.pos.y / 32));
        const meIn = inHall(self);
        const mateIn = inHall(this.world.getTee(pid));
        give = meIn !== mateIn ? !meIn : ownId > pid;
      }
      this.duoLatch = { side, give };
    }
    if (give) return otherSide(side);

    this.wbChooser.adopt(side);
    return side;
  }

  private partnerName = "";
  private partnerClan: string | null = null;
  setPartnerName(name: string, clan?: string): void {
    this.partnerName = name;
    this.partnerClan = clan ?? null;
  }

  ownClientId(): number {
    return this.phase === "online" ? this.ownId : -1;
  }

  private onList(list: "friend" | "ignore" | "war", nameKey: string, id: number): boolean {
    if (list !== "war" && id >= 0 && id === this.duelFoe()) return false;
    const byId = this.partnerId !== null;
    if (byId && id === this.partnerId && partnerNick(this.partnerKeys, nameKey)) {
      for (const key of this.relations[list].keys()) if (this.partnerKeys.has(key) || key === nameKey) return true;
      return false;
    }
    return listed(this.relations[list], nameKey, this.partnerKeys, byId);
  }

  private clanFriend(clanKey: string, id: number): boolean {
    return !(id >= 0 && id === this.duelFoe()) && listed(this.relations.clanFriend, clanKey);
  }

  private duelFoe(): number {
    return this.duelSeen && this.duelNow() && this.duelScore !== null ? this.duelScore.id : -1;
  }

  private isPartnerTee(id: number): boolean {
    if (this.partnerKeys.size === 0) return false;
    const nameKey = this.nameKeyOf(id);
    if (this.partnerId !== null && this.partnerId >= 0) return id === this.partnerId && partnerNick(this.partnerKeys, nameKey);
    return this.partnerKeys.has(nameKey.replace(DUPLICATE_PREFIX, ""));
  }

  private namedChallenger(id: number): boolean {
    const c = this.duelChallenger;
    if (c === "") return false;
    const n = this.nameKeyOf(id);
    if (n === "") return false;
    return [n, n.replace(DUPLICATE_PREFIX, "")].some((k) => k !== "" && (c === k || c.endsWith(` ${k}`) || c.endsWith(`]${k}`) || c.replace(DUPLICATE_PREFIX, "") === k));
  }

  private nameKeyOf(id: number): string {
    const card = this.client?.SnapshotUnpacker?.AllObjClientInfo?.find((c) => c.id === id);
    return (card?.name ?? "").trim().toLowerCase();
  }

  private relationsVersion = 2;
  setTeammate(name: string): void {
    const what = name.trim();
    if (what === "") return;
    const who = what.toLowerCase();

    if (this.relationsVersion < 2) {
      const had = this.relations.friend.delete(who);
      this.relationsVersion = 2;
      if (had) this.saveRelations();
    }

    this.partnerKeys.add(who);
    if (this.relations.friend.has(who)) return;

    this.teammates.add(who);
    this.relations.friend.set(who, what);
  }

  setRelation(list: "war" | "friend" | "ignore", name: string, on: boolean): string {
    const what = name.trim();
    if (what === "" || !["war", "friend", "ignore"].includes(list)) return "";
    const who = what.toLowerCase();

    if (list === "friend" || (list === "war" && on)) this.teammates.delete(who);
    const r = this.relations;
    if (!on) {

      for (const key of [...r[list].keys()]) {

        if (key === who || (key !== "" && !this.partnerKeys.has(key.replace(DUPLICATE_PREFIX, "")) && key.replace(DUPLICATE_PREFIX, "") === who.replace(DUPLICATE_PREFIX, ""))) {
          r[list].delete(key);
          if (list === "friend") this.teammates.delete(key);
        }
      }
      this.saveRelations();
      return `${list}: removed ${what}`;
    }
    if (list === "war") {
      r.friend.delete(who);
      r.ignore.delete(who);
    } else r.war.delete(who);
    r[list].set(who, what);
    this.saveRelations();
    return `${list}: ${what}`;
  }

  private duelScore: { id: number; name: string; startMs: number; ours: number; theirs: number } | null = null;
  private duelSwapSince = -1;

  private onDuelEndLine(end: DuelEnd): void {
    const d = this.duelScore;
    const same = (a: string, b: string): boolean => a.replace(DUPLICATE_PREFIX, "").trim().toLowerCase() === b.replace(DUPLICATE_PREFIX, "").trim().toLowerCase();
    if (d !== null && !same(end.other, d.name) && !same(end.other, this.serverNameOf(d.id))) {
      this.log(`1vs1 end line about '${end.other}', not the duel with '${d.name}': not taken`);
      return;
    }
    if (d === null) this.duelScore = { id: -1, name: end.other, startMs: Date.now(), ours: 0, theirs: 0 };
    this.endDuelScore(end);

    this.duelSeen = false;
    this.duelForSince = -1;
    this.duelAgainstSince = -1;
    this.duelAnsweredMs = 0;
    this.duelChallenger = "";
  }

  private endDuelScore(end: DuelEnd | null = null): void {
    const d = this.duelScore;
    this.duelScore = null;
    if (d === null) return;
    if (end !== null) this.emit("event", t("дуэль с {name} окончена: раундов {ours} : {theirs}, заморозил {froze}, заморозили {frozen}", { name: d.name, ours: end.ours, theirs: end.theirs, froze: d.ours, frozen: d.theirs }));
    else this.emit("event", t("дуэль с {name} окончена: заморозил {ours}, заморозили {theirs}", { name: d.name, ours: d.ours, theirs: d.theirs }));
    const file = join(dirname(this.cfg.relationsFile ?? RELATIONS_FILE), "duels.json");
    try {
      let list: unknown[] = [];
      if (existsSync(file)) {
        try {
          const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
          if (Array.isArray(raw)) list = raw;
        } catch {

          renameSync(file, `${file}.bad-${Date.now()}`);
        }
      }
      const row: DuelRow = { at: new Date(d.startMs).toISOString(), seconds: Math.round((Date.now() - d.startMs) / 1000), opponent: d.name, ours: end?.ours ?? d.ours, theirs: end?.theirs ?? d.theirs, froze: d.ours, frozen: d.theirs };
      if (end !== null) {
        row.rounds = true;
        if (end.how === "left") row.left = true;
      }
      list.push(row);
      mkdirSync(dirname(file), { recursive: true });

      writeFileSync(`${file}.tmp`, JSON.stringify(list.slice(-DUEL_LOG_KEEP), null, 1));
      renameSync(`${file}.tmp`, file);
    } catch (err) {
      this.log(`could not save the duel: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private onFreezeOnset(tee: TeeState, me: TeeState | undefined, tick: number): void {
    if (me === undefined || !me.alive) return;
    const last = this.lastTouch.get(tee.id);
    if (last === undefined || tick - last.tick > BLOCK_CREDIT_TICKS) return;
    if (tee.id === me.id) {
      if (last.by === me.id || this.isFriendId(last.by)) return;
      this.stats.blockedBy++;
      this.abNote(false);

      const helped = this.helpers.get(last.by);
      if (helped !== undefined) {
        this.helpers.delete(last.by);
        if (helped.until > tick && helped.name === this.nameOfLive(last.by)) this.log(`${helped.name} froze us after helping us out: not sparing him any more`);
      }
      if (this.walkOn(me) !== null && this.wbFoeKind(last.by)) this.noteWalkAct(last.by, "froze us", tick);
      this.noteWbFreeze(last.by, me, tick);
      if (this.duelScore !== null && last.by === this.duelScore.id) this.duelScore.theirs++;
      this.emit("event", t("меня заморозил {name}", { name: this.nameOfLive(last.by) }));
      return;
    }
    if (last.by !== me.id || this.isFriendId(tee.id)) return;
    this.stats.blocks++;
    this.abNote(true);
    if (this.cfg.humanlike !== false) this.humanEmote("given", EMOTICON_ZZZ);
    if (this.duelScore !== null && tee.id === this.duelScore.id) this.duelScore.ours++;
    this.emit("event", t("заморозил {name}", { name: this.nameOfLive(tee.id) }));
  }

  private inFreezeTiles(pos: Vec2): boolean {
    return this.inFreezeTilesIn(this.world.collision, pos);
  }

  private rescuable(self: TeeState, t: TeeState | undefined): t is TeeState {
    if (t === undefined || t.id === this.ownId || !t.alive || !t.frozen || t.deepFrozen === true || t.freezeTicksLeft < RESCUE_MIN_FREEZE_TICKS) return false;
    if (!this.isFriendId(t.id) || this.world.notPlaying(t.id)) return false;
    if ((this.rescuePausedUntil.get(t.id) ?? -Infinity) > this.world.tick) return false;
    if (vdistance(self.pos, t.pos) > RESCUE_RANGE_PX) return false;
    const wb = this.wbHolding();
    const side = wb === null ? null : this.wbChooser.side;
    if (wb !== null && side !== null && !inWbLeash(wb, side, Math.trunc(t.pos.x / 32), Math.trunc(t.pos.y / 32))) return false;
    return true;
  }

  private rescueFriend(client: TwClient, self: TeeState, fighting = false): boolean {
    if (self.frozen || this.mode !== "fight") return false;
    if (fighting && this.world.allTees().some((t) => t.id !== this.ownId && t.alive && t.hookedPlayer === this.ownId && !this.isFriendId(t.id))) return false;
    const cands = this.world
      .allTees()
      .filter((t) => this.rescuable(self, t))
      .sort((a, b) => vdistance(self.pos, a.pos) - vdistance(self.pos, b.pos));
    if (cands.length === 0) {
      this.rescueHammerSince = -1;
      this.rescuePullSince = -1;
      return false;
    }

    const inFreezeAll = cands.filter((t) => this.inFreezeTiles(t.pos));
    const pulling = inFreezeAll.find((t) => t.id === this.rescuePullId && this.world.tick - this.rescuePullAt < 10);
    const inFreeze =
      pulling ??
      inFreezeAll.find((t) => {
        const none = this.pullNone.get(t.id);
        return none === undefined || none.key !== this.pullKey(self, t) || this.world.tick - none.tick >= PULL_NONE_TICKS;
      }) ??
      inFreezeAll[0];
    if (inFreeze !== undefined && (!this.lowCpu || pulling !== undefined || this.stats.ticks % 3 === 0)) {
      const him = inFreeze;
      const pull = this.pullLine(self, him);

      if (pull === null && self.hookState !== HOOK_IDLE && self.hookedPlayer !== him.id && this.rescuePullId === him.id && this.world.tick - this.rescuePullAt < 10) {
        this.applyInput(client, this.guard(self, { ...this.prevInput, hook: 0 }), self.activeWeapon);
        return true;
      }

      const safe = pull === null ? null : this.guard(self, pull);
      if (pull !== null && safe === pull) {

        if (this.rescuePullId !== him.id || this.rescuePullSince < 0 || this.world.tick - this.rescuePullAt > 25) {
          this.rescuePullId = him.id;
          this.rescuePullSince = this.world.tick;
        } else if (this.world.tick - this.rescuePullSince > PULL_GIVE_UP_TICKS) {
          this.rescuePausedUntil.set(him.id, this.world.tick + RESCUE_PAUSE_TICKS);
          this.rescuePullSince = -1;
          this.log(`friend ${this.nameOfLive(him.id)} is still in the freeze after ${PULL_GIVE_UP_TICKS / 50}s of pulling; leaving him for ${RESCUE_PAUSE_TICKS / 50}s`);
          return false;
        }
        this.rescuePullAt = this.world.tick;
        if (this.world.tick - this.rescueSaidTick > 5 * 50) {
          this.rescueSaidTick = this.world.tick;
          this.emit("event", t("тянет друга {name} из фриза верёвкой", { name: this.nameOfLive(him.id) }));
        }
        this.applyInput(client, safe, self.activeWeapon);
        return true;
      }
    }
    if (inFreeze === undefined) this.rescuePullSince = -1;
    const him = cands.find((t) => !this.inFreezeTiles(t.pos));
    if (him === undefined) return false;
    const name = this.nameOfLive(him.id);
    const d = vdistance(self.pos, him.pos);
    if (d > RESCUE_HAMMER_PX * 3) {
      if (fighting) return false;

      if (this.nav === null && this.world.tick - this.rescueWalkTick > RESCUE_WALK_RETRY_TICKS && this.reachable(self.pos, him)) {
        this.rescueWalkTick = this.world.tick;
        const reply = this.gotoCommand(`@${name}`, { throughFreeze: false, crossings: [] });
        if (this.nav !== null) {
          this.rescueId = him.id;
          this.seekingGame = this.navReturnMode === "fight";
        }
        this.log(`friend ${name} lies frozen ${Math.round(d / 32)} tiles off; walking to him -- ${reply}`);
      }
      return false;
    }
    if (fighting && d > RESCUE_HAMMER_PX) return false;
    const input: PlayerInput = { ...emptyInput(), targetX: him.pos.x - self.pos.x, targetY: him.pos.y - self.pos.y, fire: this.prevInput.fire, wantedWeapon: WEAPON_HAMMER + 1 };
    if (d <= RESCUE_HAMMER_PX && this.rescueHitSafe(self, him)) {
      if (this.rescueHammerId !== him.id || this.rescueHammerSince < 0) {
        this.rescueHammerId = him.id;
        this.rescueHammerSince = this.world.tick;
      } else if (this.world.tick - this.rescueHammerSince > RESCUE_GIVE_UP_TICKS) {

        this.rescuePausedUntil.set(him.id, this.world.tick + RESCUE_PAUSE_TICKS);
        this.rescueHammerSince = -1;
        this.log(`friend ${name} does not thaw under the hammer; leaving him for ${RESCUE_PAUSE_TICKS / 50}s`);
        return false;
      }

      input.fire = this.prevInput.fire + 1;
      if (this.world.tick - this.rescueSaidTick > 5 * 50) {
        this.rescueSaidTick = this.world.tick;
        this.emit("event", t("бьёт молотом по другу {name}, выбивая из фриза", { name }));
      }
    } else {
      if (fighting) return false;
      if (d > RESCUE_HAMMER_PX && Math.abs(him.pos.x - self.pos.x) > 8) input.direction = him.pos.x > self.pos.x ? 1 : -1;

      if (input.fire & 1) input.fire++;
    }
    this.applyInput(client, this.guard(self, input), self.activeWeapon);
    return true;
  }

  private pullLine(self: TeeState, him: TeeState): PlayerInput | null {
    if (vdistance(self.pos, him.pos) > TUNING.hookLength) return null;
    const onHim = self.hookedPlayer === him.id;

    if (!onHim && self.hookState !== HOOK_IDLE && self.hookState !== HOOK_FLYING) return null;
    const key = this.pullKey(self, him);
    const none = this.pullNone.get(him.id);
    if (none !== undefined && none.key === key && this.world.tick - none.tick < PULL_NONE_TICKS && this.world.tick >= none.tick) return null;
    const sim = this.pullWorld();

    const others = this.world.allTees().filter((t) => t.alive && t.id !== self.id && t.id !== him.id && vdistance(t.pos, self.pos) < TUNING.hookLength + 64);
    let best: PlayerInput | null = null;
    let start: ReturnType<SimWorld["saveState"]> | null = null;
    try {
      for (const t of sim.allTees()) sim.removeTee(t.id);
      sim.addTee(self.id, self.pos);
      sim.applyTeeState(self.id, self);
      sim.addTee(him.id, him.pos);
      sim.applyTeeState(him.id, him);
      for (const o of others) {
        sim.addTee(o.id, o.pos);
        sim.applyTeeState(o.id, o);
      }

      const order = new Map<number, number>();
      for (const t of [self, him, ...others]) if (t.strongWeakId !== undefined) order.set(t.id, t.strongWeakId);
      sim.orderByStrongWeak(order);
      const hold0 = (): void => {
        sim.setInput(him.id, emptyInput());
        for (const o of others) sim.setInput(o.id, emptyInput());
      };
      for (let t = 0; t < this.lagTicks(); t++) {
        sim.setInput(self.id, this.prevInput);
        hold0();
        sim.step();
      }
      start = sim.saveState();
      const holds = onHim ? [0, ...PULL_HOLDS] : PULL_HOLDS;
      search: for (const hold of holds) {
        for (const dir of [0, -1, 1]) {
          for (const jump of [0, 1]) {
            sim.restoreState(start);
            let caught = onHim;
            let ok = true;
            let first: PlayerInput | null = null;
            for (let t = 0; t < PULL_ROLL_TICKS && ok; t++) {
              const me = sim.getTee(self.id);
              const fr = sim.getTee(him.id);
              if (me === undefined || fr === undefined) {
                ok = false;
                break;
              }
              const input: PlayerInput = {
                ...emptyInput(),
                direction: t < hold ? dir : 0,
                jump: jump === 1 && t < 2 ? 1 : 0,
                hook: t < hold ? 1 : 0,
                targetX: fr.pos.x - me.pos.x,
                targetY: fr.pos.y - me.pos.y,
                wantedWeapon: WEAPON_HAMMER + 1,
              };
              if (t === 0) {
                first = input;

                if (!onHim && hold > 0 && self.hookState === HOOK_IDLE && others.length > 0 && this.ropeCatches(self, input, others, him)) {
                  ok = false;
                  break;
                }
              }
              sim.setInput(self.id, input);
              hold0();
              sim.step();
              const meAfter = sim.getTee(self.id);
              if (meAfter === undefined || !meAfter.alive || meAfter.frozen) ok = false;
              else if (meAfter.hookedPlayer === him.id) caught = true;
              else if (meAfter.hookedPlayer >= 0) ok = false;
            }
            if (!ok || !caught || first === null) continue;
            const end = sim.getTee(him.id);
            if (end === undefined || !end.alive || this.inFreezeTilesIn(sim.collision, end.pos) || restsInFreeze(sim.collision, end.pos, end.vel, true) > 0) continue;
            best = first;
            break search;
          }
        }
      }
    } catch {
      best = null;
    } finally {
      if (start !== null) sim.restoreState(start);
    }
    if (best === null) this.pullNone.set(him.id, { key, tick: this.world.tick });
    else this.pullNone.delete(him.id);
    return best;
  }

  private pullKey(self: TeeState, him: TeeState): string {
    return `${Math.trunc(self.pos.x / 32)},${Math.trunc(self.pos.y / 32)}:${Math.trunc(him.pos.x / 32)},${Math.trunc(him.pos.y / 32)}:${self.hookState}:${self.hookedPlayer === him.id ? 1 : 0}`;
  }

  private inFreezeTilesIn(c: Collision, pos: Vec2): boolean {
    if (c.isFreeze(pos.x, pos.y)) return true;
    return [-HALF_TEE, HALF_TEE].some((dx) => [-HALF_TEE, HALF_TEE].some((dy) => c.isFreeze(pos.x + dx, pos.y + dy)));
  }

  private rescueHitSafe(self: TeeState, him: TeeState): boolean {
    const dx = him.pos.x - self.pos.x;
    const dy = him.pos.y - self.pos.y;
    const n = Math.hypot(dx, dy) || 1;
    const ux = dx / n;
    const uy = dy / n - 1.1;
    const m = Math.hypot(ux, uy) || 1;
    const vel = { x: him.vel.x + (ux / m) * 10, y: him.vel.y + (uy / m) * 10 };
    if (restsInFreeze(this.world.collision, him.pos, vel, true) > 0) return false;
    for (const t of this.world.allTees()) {
      if (t.id === this.ownId || t.id === him.id || !t.alive || !t.frozen || this.isFriendId(t.id)) continue;
      if (vdistance(t.pos, self.pos) < RESCUE_HAMMER_PX + 16) return false;
    }
    return true;
  }

  private wbHolding(): WbDef | null {
    if (this.wbDef === null || this.wbMode === "off" || this.home !== null || this.duelNow()) return null;
    if (Date.now() < this.wbPausedUntilMs) return null;
    return this.mode === "fight" || (this.mode === "goto" && this.navReturnMode === "fight") ? this.wbDef : null;
  }

  duelNow(): boolean {
    return this.duelMode === "on" || (this.duelMode === "auto" && this.duelSeen);
  }

  private updateDuel(ownId: number): void {

    const all = this.world.allTees().filter((t) => t.id !== ownId && t.alive);
    const visible = all.length;
    const others = all.filter((t) => !this.isPartnerTee(t.id) && (!this.isFriendId(t.id) || this.namedChallenger(t.id)));
    const accepted = this.duelAnsweredMs > 0 && Date.now() - this.duelAnsweredMs < DUEL_ACCEPT_WINDOW_MS;
    const now = this.world.tick;
    if (!this.duelSeen) {
      if (!(visible === 1 && others.length === 1 && accepted)) {
        this.duelForSince = -1;
        return;
      }
      if (this.duelForSince < 0 || now < this.duelForSince) this.duelForSince = now;
      if (now - this.duelForSince < DUEL_ENTER_TICKS) return;
      this.duelSeen = true;
      this.duelAgainstSince = -1;
      const foe = others[0];
      if (foe !== undefined) this.duelScore = { id: foe.id, name: this.nameOfLive(foe.id), startMs: Date.now(), ours: 0, theirs: 0 };
      if (this.duelMode === "off") return;
      if (this.nav !== null) this.cancelNav("a duel started");
      if (this.trek !== null) this.endTrek();
      this.emit("event", t("дуэль: на экране только соперник -- играет 1 на 1 (без ВБ и прогулок)"));
      return;
    }

    const d = this.duelScore;
    if (d !== null && visible === 1 && others.length === 1 && others[0].id !== d.id) {
      const name = this.nameOfLive(others[0].id);
      if (name === d.name) {
        d.id = others[0].id;
        this.duelSwapSince = -1;
      } else {
        if (this.duelSwapSince < 0 || now < this.duelSwapSince) this.duelSwapSince = now;
        if (now - this.duelSwapSince >= DUEL_ENTER_TICKS) {
          this.endDuelScore();
          this.duelScore = { id: others[0].id, name, startMs: Date.now(), ours: 0, theirs: 0 };
          this.duelSwapSince = -1;
        }
      }
    } else this.duelSwapSince = -1;

    if (visible < 2 && others.length === visible) {
      this.duelAgainstSince = -1;
      return;
    }
    if (this.duelAgainstSince < 0 || now < this.duelAgainstSince) this.duelAgainstSince = now;
    if (now - this.duelAgainstSince < DUEL_LEAVE_TICKS) return;
    this.duelSeen = false;
    this.duelForSince = -1;
    this.endDuelScore();

    this.duelAnsweredMs = 0;
    this.duelChallenger = "";
    if (this.duelMode === "auto") this.emit("event", t("дуэль закончилась: на экране снова сервер"));
  }

  private noteWbWalkDeath(): void {
    this.wbWalkFails++;
    if (this.wbWalkFails < WB_WALK_MAX_FAILS) return;
    if (this.keepSide && (this.wbMode === "left" || this.wbMode === "right")) {

      if (this.wbWalkFails % WB_WALK_MAX_FAILS === 0) this.emit("event", t("ВБ: {n} попыток подряд погибли по пути (пинг {lag} тиков) -- сторона задана, иду дальше", { n: this.wbWalkFails, lag: this.lagTicks() }));
      return;
    }

    const def = this.wbDef;
    const side = this.wbChooser.side;

    if (
      this.wbSideRetry &&
      !this.wbSideRetried &&
      def !== null &&
      def.oneSided === undefined &&
      side !== null &&
      this.wbMode === "auto" &&
      !(this.duoCoop && this.partnerWb?.side === otherSide(side) && this.partnerId !== null && this.isPartnerNow(this.partnerId))
    ) {
      this.wbSideRetried = true;
      this.wbWalkFails = 0;
      const other = otherSide(side);
      this.wbChooser.adopt(other);
      if (this.nav !== null && this.wbWalk) {
        this.nav.cancel("the WB side changed");
        this.endNav();
      }
      this.idleSinceTick = this.world.tick - WB_RETURN_TICKS - 1;
      this.emit("event", t("ВБ: {n} попыток подряд погибли по пути на {side} (пинг {lag} тиков) -- пробую другую сторону", { n: WB_WALK_MAX_FAILS, side: side === "left" ? t("левый ВБ") : t("правый ВБ"), lag: this.lagTicks() }));
      return;
    }
    this.wbWalkFails = 0;
    this.wbPauses++;
    const pauseMs = Math.min(WB_WALK_PAUSE_MAX_MS, WB_WALK_PAUSE_MS * 2 ** (this.wbPauses - 1));
    this.wbPausedUntilMs = Date.now() + pauseMs;
    const lag = this.lagTicks();
    if (this.nav !== null && this.wbWalk) this.cancelNav("the WB cannot be reached");
    this.emit("event", t("ВБ: {n} попыток подряд погибли по пути (пинг {lag} тиков) -- {min} мин играю там, где стою", { n: WB_WALK_MAX_FAILS, lag, min: Math.round(pauseMs / 60_000) }));
  }

  private wbFoeKind(id: number): boolean {
    return !this.isFriendId(id) && !this.isPartnerTee(id) && !this.onList("ignore", this.nameKeyOf(id), id) && !this.helping(id);
  }

  private wbFoeAwake(t: TeeState): boolean {
    return t.id !== this.ownId && t.alive && !t.frozen && !this.afk(t, true) && this.wbFoeKind(t.id);
  }

  private wbFoeActing(t: TeeState, self: TeeState): boolean {
    const tick = this.world.tick;
    if (tick - (this.atUsById.get(t.id) ?? -Infinity) < AT_US_MEMORY_TICKS) return true;
    if (t.hookState >= HOOK_FLYING && (t.hookedPlayer === this.ownId || vdistance(t.hookPos, self.pos) <= HARASS_ROPE_NEAR_PX)) return true;
    if (tick - t.attackTick >= ACTION_MEMORY_TICKS) return false;
    const dx = self.pos.x - t.pos.x;
    const dy = self.pos.y - t.pos.y;
    const d = Math.hypot(dx, dy);
    const aim = wireAngleRad(t.angle);
    return d < 1 || Math.cos(aim) * dx + Math.sin(aim) * dy >= d * Math.cos(HARASS_AIM_RAD);
  }

  private crossingApproach(self: TeeState): Crossing | null {
    const st = this.nav?.crossingState ?? null;
    if (st === null || this.wbDef === null) return null;
    const tx = Math.trunc(self.pos.x / 32);
    const ty = Math.trunc(self.pos.y / 32);
    if (this.wbDef.crossings.some((c) => inAnyBox(c.landing, tx, ty) || inAnyBox(c.exit, tx, ty))) return null;

    if (st.thrown || st.crossing.legs !== undefined || !inAnyBox(st.crossing.from, tx, ty)) return null;
    return st.crossing;
  }

  private noteWbFreeze(by: number, me: TeeState, tick: number): void {
    const def = this.wbHolding();
    if (def === null || !this.wbFoeKind(by)) return;
    const tx = Math.trunc(me.pos.x / 32);
    const ty = Math.trunc(me.pos.y / 32);

    if (inAnyBox(sideDef(def, "left").zone, tx, ty) || inAnyBox(sideDef(def, "right").zone, tx, ty)) return;
    const onTheWay =
      (this.wbWalk && this.nav !== null) ||
      (this.wbFoe !== null && this.wbFoe.walk.kind === "wb") ||
      def.crossings.some((c) => inAnyBox(c.from, tx, ty) || inBox(c.chamber, tx, ty) || inAnyBox(c.landing, tx, ty) || inAnyBox(c.exit, tx, ty));
    if (!onTheWay) return;
    const name = this.nameOfLive(by);
    const seen = this.wbHits.get(by);
    const ticks = (seen !== undefined && seen.name === name ? seen.ticks : []).filter((x) => x <= tick && tick - x <= GRUDGE_WINDOW_TICKS);
    ticks.push(tick);
    this.wbHits.set(by, { name, ticks });
  }

  private updateWbFoe(ownId: number, self: TeeState): void {
    const tick = this.world.tick;
    const foe = this.wbFoe;
    if (foe !== null) {

      if (this.mode !== "fight" || this.duelNow() || this.cfg.targetName !== undefined || (foe.walk.kind === "wb" && this.wbHolding() === null)) {
        this.wbFoe = null;

        if (this.cfg.targetName !== undefined && foe.walk.kind !== "wb") this.emit("event", t("goto: сброшен ради названной цели (сначала он занимался {name})", { name: foe.name }));
        return;
      }
      const him = this.world.getTee(foe.id);
      let why: string | null = null;
      if (him === undefined || !him.alive || this.nameOfLive(foe.id) !== foe.name) why = "gone";
      else if (!this.wbFoeKind(foe.id)) why = this.helping(foe.id) ? "he helped us out of the freeze" : "not one to fight now";

      else if (foe.walk.kind === "wb" && this.inHeldHall(self.pos)) why = "in the WB hall";
      else if (him.frozen) why = "frozen";
      else if (this.afk(him)) why = "away";
      else if (vdistance(self.pos, him.pos) > (foe.grudge ? GRUDGE_REACH_PX : HARASS_REACH_PX)) {
        if (foe.lostSinceTick < 0) foe.lostSinceTick = tick;
        if (tick - foe.lostSinceTick >= (foe.grudge ? GRUDGE_LOST_TICKS : HARASS_LOST_TICKS)) {
          why = "out of reach";
          this.wbFoeSpared.set(foe.id, tick + HARASS_LOST_SPARE_TICKS);
        }
      } else foe.lostSinceTick = -1;

      const ownerWalk = this.keepSide && foe.walk.kind === "wb" && (this.wbMode === "left" || this.wbMode === "right");
      const cap = foe.grudge && !ownerWalk ? HARASS_MAX_TICKS : HARASS_FIGHT_TICKS;
      if (why === null && tick - foe.sinceTick >= cap) {
        why = `no result in ${cap / 50}s`;
        this.wbFoeSpared.set(foe.id, tick + HARASS_SPARE_TICKS);
      }

      if (why === null && foe.crossing !== null && this.wbCrowd(self, foe.crossing).length >= 2) {
        why = "crowd at the tube";
        this.wbCrowdSaid = true;
        this.wbFoeSpared.set(foe.id, tick + HARASS_SPARE_TICKS);
      }
      if (why === null) return;
      this.wbFoe = null;
      if (foe.grudge) this.wbHits.delete(foe.id);

      this.walkActs.delete(foe.id);
      this.log(foe.walk.kind === "wb" ? `WB walk: done with ${foe.name} (${why}); on to the WB` : `goto: done with ${foe.name} (${why}); on with the walk`);
      this.resumeWalk(foe.walk, ownId, self);
      return;
    }
    if (this.nav === null || self.frozen || !self.alive || this.cfg.targetName !== undefined || this.duelNow()) return;
    const def = this.wbHolding();
    const toWb = this.wbWalk;
    if (toWb ? def === null : !this.errand()) return;
    let pick: { him: TeeState; grudge: boolean; acted: string | null } | null = null;
    const col = this.world.collision;
    const tx = Math.trunc(self.pos.x / 32);
    const ty = Math.trunc(self.pos.y / 32);

    const standing = isGrounded(this.world, self);
    const crossings = this.wbDef?.crossings ?? [];
    const swinging = this.nav.crossingState?.thrown === true || crossings.some((c) => inAnyBox(c.landing, tx, ty) || inAnyBox(c.exit, tx, ty));

    const inHall = toWb && this.inHeldHall(self.pos);
    if (toWb && !swinging && standing && !inHall) {
      let near = Infinity;
      for (const [id, hits] of this.wbHits) {
        if (hits.ticks.filter((x) => x <= tick && tick - x <= GRUDGE_WINDOW_TICKS).length < GRUDGE_FREEZES) continue;
        const him = this.world.getTee(id);
        if (him === undefined || !this.wbFoeAwake(him) || this.nameOfLive(id) !== hits.name) continue;
        const d = vdistance(self.pos, him.pos);
        if (d > GRUDGE_REACH_PX || d >= near || col.intersectLineHook(self.pos, him.pos).collision !== 0) continue;
        near = d;
        pick = { him, grudge: true, acted: null };
      }
    }
    const crossing = pick === null && standing ? this.crossingApproach(self) : null;

    if (pick === null && !swinging && standing && !inHall) {
      let near = Infinity;
      this.forgetWalkActs();
      for (const [id, act] of this.walkActs) {
        const him = this.world.getTee(id);
        if (him === undefined || !this.wbFoeAwake(him) || this.nameOfLive(id) !== act.name || (this.wbFoeSpared.get(id) ?? -Infinity) > tick) continue;
        const d = vdistance(self.pos, him.pos);
        if (d > HARASS_REACH_PX || d >= near || col.intersectLineHook(self.pos, him.pos).collision !== 0) continue;
        near = d;
        pick = { him, grudge: false, acted: act.why };
      }
    }
    if (crossing !== null) {
      let near = Infinity;
      for (const him of pick === null ? this.world.allTees() : []) {
        if (!this.wbFoeAwake(him) || !this.wbFoeActing(him, self) || (this.wbFoeSpared.get(him.id) ?? -Infinity) > tick) continue;
        const d = vdistance(self.pos, him.pos);
        if (d > HARASS_REACH_PX || d >= near) continue;

        const hx = Math.trunc(him.pos.x / 32);
        const hy = Math.trunc(him.pos.y / 32);
        if (!inBox(crossing.chamber, hx, hy)) continue;

        if (col.intersectLineHook(self.pos, him.pos).collision !== 0) continue;
        near = d;
        pick = { him, grudge: false, acted: null };
      }

      const crowd = this.wbCrowd(self, crossing).length >= 2;
      if (pick !== null && crowd) {
        pick = null;
        if (!this.wbCrowdSaid) this.log(`${toWb ? "WB walk" : "goto"}: crowd at the tube, crossing`);
        this.wbCrowdSaid = true;
      }
      if (!crowd) this.wbCrowdSaid = false;
    }
    if (pick === null) return;
    const name = this.nameOfLive(pick.him.id);
    const walk = this.walkBackNow();
    this.wbFoe = { id: pick.him.id, name, grudge: pick.grudge, acted: pick.acted, sinceTick: tick, lostSinceTick: -1, crossing: pick.grudge ? null : crossing, walk };
    this.cancelNav(`${name} first`);
    this.targetId = pick.him.id;
    const on = toWb ? "WB walk" : "goto";
    this.log(
      pick.grudge
        ? `WB walk: ${name} has frozen us ${GRUDGE_FREEZES} times on the way, dealing with him first`
        : pick.acted !== null
          ? `${on}: ${name} ${pick.acted} on the way, dealing with him first`
          : `${on}: ${name} is at the tube, dealing with him first`,
    );
  }

  private errand(): boolean {
    return this.nav !== null && this.mode === "goto" && this.navReturnMode === "fight" && !this.wbWalk && !this.seekingGame && this.rescueId < 0;
  }

  private walkBackNow(): WalkBack {
    if (this.wbWalk) return { kind: "wb" };
    const f = this.follow;
    if (f !== null) return { kind: "follow", id: f.id, name: f.name, navOpts: f.navOpts, startTick: f.startTick, deaths: f.deaths, selfDeaths: f.selfDeaths };
    const args = this.navArgs;
    if (args === null) return { kind: "goto", goals: [], navOpts: {} };
    const goal = this.nav?.goal ?? null;
    const at = goal === null ? -1 : args.goals.indexOf(goal);
    return { kind: "goto", goals: at < 0 ? args.goals : args.goals.slice(at), navOpts: args.navOpts };
  }

  private resumeWalk(walk: WalkBack, ownId: number, self: TeeState): void {
    if (walk.kind === "wb") {
      this.walkToWb(ownId, self, true);
      return;
    }
    let reply: string;

    let ended = false;
    if (walk.kind === "goto") {
      ended = walk.goals.length === 0;
      reply = ended ? "nowhere left to go" : this.startNav([...walk.goals], walk.navOpts);
    } else if (this.nameOfLive(walk.id) !== walk.name) {
      ended = true;
      reply = `${walk.name} has left`;
    } else {
      reply = this.gotoPlayer(walk.name, self, walk.navOpts);
      const f = this.follow;

      ended = f === null || f.id !== walk.id;
      if (f !== null && f.id === walk.id) {
        f.startTick = walk.startTick;
        f.deaths = walk.deaths;
        f.selfDeaths = walk.selfDeaths;
      }
    }
    this.log(`goto: on with the walk -- ${reply.replace(/^goto: /, "")}`);

    if (ended) this.emit("event", `goto: ${reply}`);
  }

  private walkOn(self: TeeState): "wb" | "goto" | null {
    if (this.duelNow() || this.cfg.targetName !== undefined) return null;
    const foe = this.wbFoe;
    if ((foe !== null && foe.walk.kind !== "wb") || this.errand()) return "goto";
    const def = this.wbHolding();
    if (def === null || this.inHeldHall(self.pos)) return null;
    if (foe !== null || (this.wbWalk && this.nav !== null)) return "wb";
    const tx = Math.trunc(self.pos.x / 32);
    const ty = Math.trunc(self.pos.y / 32);
    return def.crossings.some((c) => inAnyBox(c.from, tx, ty) || inBox(c.chamber, tx, ty) || inAnyBox(c.landing, tx, ty) || inAnyBox(c.exit, tx, ty)) ? "wb" : null;
  }

  private inHeldHall(pos: Vec2): boolean {
    const def = this.wbHolding();
    if (def === null) return false;
    const tx = Math.trunc(pos.x / 32);
    const ty = Math.trunc(pos.y / 32);
    return wbSides(def).some((s) => inWbHall(def, s, tx, ty));
  }

  private noteWalkAct(id: number, why: string, tick: number): void {
    this.walkActs.set(id, { name: this.nameOfLive(id), tick, why });
  }

  private forgetWalkActs(): void {
    const tick = this.world.tick;
    for (const [id, act] of this.walkActs) if (act.tick > tick || tick - Math.max(act.tick, this.walkUnfreeTick) > WALK_ACT_TICKS) this.walkActs.delete(id);
  }

  private noteWalkRopes(self: TeeState): void {
    let walk: "wb" | "goto" | null | undefined;
    for (const t of this.world.allTees()) {
      if (!t.alive || t.id === self.id || t.hookedPlayer !== self.id) continue;
      walk ??= this.walkOn(self);
      if (walk === null) return;
      if (this.wbFoeKind(t.id) && this.ropeIntoFreeze(self, t)) this.noteWalkAct(t.id, "roped us toward the freeze", this.world.tick);
    }
  }

  private ropeIntoFreeze(self: TeeState, him: TeeState): boolean {
    const sim = this.pullWorld();
    try {
      for (const t of sim.allTees()) sim.removeTee(t.id);
      sim.addTee(self.id, self.pos);
      sim.applyTeeState(self.id, self);
      sim.addTee(him.id, him.pos);
      sim.applyTeeState(him.id, him);
      const order = new Map<number, number>();
      for (const t of [self, him]) if (t.strongWeakId !== undefined) order.set(t.id, t.strongWeakId);
      sim.orderByStrongWeak(order);
      const start = sim.saveState();
      const lands = (hold: boolean): boolean => {
        sim.restoreState(start);
        const his: PlayerInput = { ...emptyInput(), direction: him.direction, hook: hold ? 1 : 0, targetX: self.pos.x - him.pos.x, targetY: self.pos.y - him.pos.y };
        for (let t = 0; t < HOSTILE_ROPE_TICKS; t++) {
          sim.setInput(self.id, emptyInput());
          sim.setInput(him.id, his);
          sim.step();
          const me = sim.getTee(self.id);
          if (me === undefined || !me.alive) return true;
          if ((me.frozen && !self.frozen) || touchesFreeze(sim.collision, me.pos.x, me.pos.y)) return true;
        }
        return false;
      };
      return lands(true) && !lands(false);
    } catch {
      return false;
    }
  }

  private pullWorld(): SimWorld {
    if (this.pullSim === null || this.pullSim.collision !== this.world.collision || this.pullSim.noWeakHook !== this.world.noWeakHook) {
      this.pullSim = new SimWorld(this.world.collision, { svHit: true, respawnDelayTicks: 0, infiniteAmmo: true, noWeakHook: this.world.noWeakHook, liveClock: true });
    }

    this.pullSim.clockAt(this.world.tick);
    return this.pullSim;
  }

  private noteHelp(self: TeeState): void {
    const tick = this.world.tick;
    const inTiles = this.inFreezeTiles(self.pos);
    const seen = this.helpSeen;
    if (seen !== null) {
      if (inTiles || (seen.thawed && self.frozen)) this.helpSeen = null;
      else if (tick - seen.tick >= HELP_CONFIRM_TICKS) {
        this.helpSeen = null;
        for (const id of seen.ids) this.spareHelper(id);
      }
    }
    let st = this.stuck;

    if (st !== null && (vdistance(st.pos, self.pos) > TELEPORT_JUMP_PX || tick < st.since)) {
      st = this.stuck = null;
      this.helpSeen = null;
    }
    if (st === null) {
      if (!self.frozen && !inTiles) return;
      const hostile = new Set<number>();
      for (const [id, at] of this.atUsById) if (tick - at < AT_US_MEMORY_TICKS) hostile.add(id);
      const last = this.lastTouch.get(self.id);
      if (last !== undefined && tick - last.tick <= BLOCK_CREDIT_TICKS) hostile.add(last.by);
      st = this.stuck = { since: tick, hostile, rope: new Map(), hammer: new Map(), tilesSince: inTiles ? tick : -1, rested: false, inTiles, frozen: self.frozen, left: self.freezeTicksLeft, pos: { x: self.pos.x, y: self.pos.y } };
    }
    for (const t of this.world.allTees()) if (t.alive && t.id !== self.id && t.hookedPlayer === self.id) st.rope.set(t.id, tick);
    for (const [id, at] of this.hitUsById) if (at >= st.since && at <= tick) st.hammer.set(id, at);

    if (inTiles && !st.inTiles) {
      for (const touches of [st.rope, st.hammer]) for (const [id, at] of touches) if (tick - at <= BLOCK_CREDIT_TICKS) st.hostile.add(id);
      const last = this.lastTouch.get(self.id);
      if (last !== undefined && tick - last.tick <= BLOCK_CREDIT_TICKS) st.hostile.add(last.by);
    }
    const cameOut = st.inTiles && !inTiles && (st.rested || (st.tilesSince >= 0 && tick - st.tilesSince >= HELP_LYING_TICKS));
    const thawed = st.frozen && !self.frozen && !inTiles && st.left > HELP_THAW_TICKS;
    if ((cameOut || thawed) && !this.duelNow() && !this.inHeldHall(self.pos)) {
      const ids = new Set<number>(this.helpSeen?.ids ?? []);
      if (cameOut) for (const touches of [st.rope, st.hammer]) for (const [id, at] of touches) if (tick - at <= HELP_PULL_TICKS) ids.add(id);
      if (thawed) for (const [id, at] of st.hammer) if (tick - at <= HELP_THAW_TICKS) ids.add(id);
      const helpers = [...ids].filter((id) => !st.hostile.has(id) && this.world.getTee(id) !== undefined && this.helperKind(id));

      if (helpers.length > 0) this.helpSeen = { ids: helpers, tick, thawed: !self.frozen || this.helpSeen?.thawed === true };
    }
    if (inTiles && !st.inTiles) st.tilesSince = tick;
    else if (!inTiles) st.tilesSince = -1;
    st.rested = inTiles && (st.rested || Math.hypot(self.vel.x, self.vel.y) < HELP_REST_PX);
    st.inTiles = inTiles;
    st.frozen = self.frozen;
    st.left = self.freezeTicksLeft;
    st.pos = { x: self.pos.x, y: self.pos.y };
    if (!self.frozen && !inTiles) this.stuck = null;
  }

  private helperKind(id: number): boolean {
    return id !== this.ownId && !this.isFriendId(id) && !this.isPartnerTee(id) && !this.onList("ignore", this.nameKeyOf(id), id) && !this.atWarId(id);
  }

  private atWarId(id: number): boolean {
    const card = this.client?.SnapshotUnpacker?.AllObjClientInfo?.find((c) => c.id === id);
    return this.onList("war", (card?.name ?? "").trim().toLowerCase(), id) || listed(this.relations.clanWar, (card?.clan ?? "").trim().toLowerCase());
  }

  private spareHelper(id: number): void {
    const tick = this.world.tick;
    const name = this.nameOfLive(id);
    const was = this.helpers.get(id);
    this.helpers.set(id, { name, until: tick + HELPER_SPARE_TICKS });
    this.walkActs.delete(id);
    if (was === undefined || was.name !== name || was.until <= tick) this.log(`${name} helped us out of the freeze: not touching him`);
  }

  private helping(id: number): boolean {
    const h = this.helpers.get(id);
    if (h === undefined) return false;
    if (h.until <= this.world.tick || this.nameOfLive(id) !== h.name) {
      this.helpers.delete(id);
      return false;
    }
    return !this.duelNow() && !this.atWarId(id);
  }

  private wbCrowd(self: TeeState, crossing: Crossing): TeeState[] {
    const out: TeeState[] = [];
    for (const him of this.world.allTees()) {
      if (!this.wbFoeAwake(him) || vdistance(self.pos, him.pos) > HARASS_REACH_PX) continue;
      const hx = Math.trunc(him.pos.x / 32);
      const hy = Math.trunc(him.pos.y / 32);
      if (inAnyBox(crossing.from, hx, hy) || inBox(crossing.chamber, hx, hy)) out.push(him);
    }
    return out;
  }

  private updateWbRoute2(self: TeeState): void {
    const nav = this.nav;
    if (nav === null) return;
    const def = this.wbHolding();
    if (!this.wbRoute2On || !this.wbWalk || def === null) {
      nav.wallRoute = false;
      return;
    }
    if (this.wbRoute2CrowdOn && !this.wbRoute2Crowd && !self.frozen && isGrounded(this.world, self)) {
      const crossing = this.crossingApproach(self);
      if (crossing !== null && this.wbCrowd(self, crossing).length >= 2) this.wbRoute2Crowd = true;
    }

    const side = this.wbChooser.side;
    const why = side !== null && sideDef(def, side).crossing.wall !== undefined ? wbRoute2Why(this.wbWalkFails, nav.crossFails, this.wbRoute2Crowd) : null;
    nav.wallRoute = why !== null;
    if (why !== null && !this.wbRoute2Said && !self.frozen) {
      this.wbRoute2Said = true;
      this.emit("event", `WB walk: route 2 this time (${why}): out of the passage through its far wall, onto the lower shelf`);
    }
  }

  private wbWalkCuttable(self: TeeState): boolean {
    const def = this.wbHolding();
    const side = this.wbChooser.side;
    if (def === null || side === null || self.frozen) return false;
    const tx = Math.trunc(self.pos.x / 32);
    const ty = Math.trunc(self.pos.y / 32);

    return sideDef(def, side).zone.some((b) => tx >= b.x0 && tx <= b.x1 && ty > b.y0 && ty <= b.y1);
  }

  private updateWbSide(ownId: number, self: TeeState): void {
    const def = this.wbDef;
    if (def === null) return;
    const counts = { left: 0, right: 0 };
    for (const t of this.world.allTees()) {
      if (t.id === ownId || !t.alive) continue;
      if (this.afk(t, true) || this.parkedInFreeze(t)) continue;
      const at = sideAt(def, Math.trunc(t.pos.x / 32), Math.trunc(t.pos.y / 32));
      if (at !== null) counts[at]++;
    }
    this.wbCounts = counts;
    const before = this.wbChooser.side;
    let side: WbSide;

    const fixed = def.oneSided ?? (this.wbMode === "left" || this.wbMode === "right" ? this.wbMode : null);
    if (fixed !== null) {
      side = fixed;
      this.wbChooser.side = side;
    } else {
      const here = sideAt(def, Math.trunc(self.pos.x / 32), Math.trunc(self.pos.y / 32));

      const nearer = Math.abs(self.pos.x / 32 - def.left.watch.tx) <= Math.abs(self.pos.x / 32 - def.right.watch.tx) ? "left" : "right";
      side = this.wbChooser.update(counts, here, this.world.tick, nearer);

      const tx = Math.trunc(self.pos.x / 32);
      const ty = Math.trunc(self.pos.y / 32);
      const standing = self.alive && !self.frozen ? wbSides(def).find((s) => inAnyBox(sideDef(def, s).zone, tx, ty)) : undefined;
      if (standing !== undefined && standing !== side) {
        this.wbChooser.adopt(standing);
        side = standing;
      }

      if (this.duoCoop) {
        const split = this.duoSide(ownId, def, side, self);
        if (split !== side) {
          this.wbChooser.adopt(split);

          if (before !== split) this.log(`duocoop: the other bot holds the ${side} side; taking the ${split}`);
          side = split;
        }
      }
    }
    if (before === null || before === side || this.wbHolding() === null) return;
    this.emit("event", t("ВБ: перешёл на {side} сторону ({left} играют слева, {right} справа)", { side: t(side === "left" ? "левую" : "правую"), left: counts.left, right: counts.right }));

    if (this.wbWalk && this.nav !== null) {
      this.nav.cancel("the WB side changed");
      this.endNav();
      this.idleSinceTick = this.world.tick - WB_RETURN_TICKS - 1;
    }
  }

  private isPartnerNow(id: number): boolean {
    return this.partnerId !== null && this.partnerId >= 0 && this.isPartnerTee(id);
  }

  private wbGuardFor(def: WbDef | null): boolean {
    return WB_GUARD && def?.guard !== false;
  }

  private wbSpot(ownId: number, def: WbDef, side: WbSide, here?: { tx: number; ty: number }): { tx: number; ty: number } {
    if (this.wbGuardFor(def)) {
      const me = this.world.getTee(ownId);
      const job = me === undefined || this.wbLowerRole(ownId, def, side) ? null : this.wbGuard(ownId, def, side, me);
      if (job?.anchor) return job.anchor;
    }
    return this.wbBaseSpot(ownId, def, side, here);
  }

  private wbLowerRole(ownId: number, def: WbDef, side: WbSide): boolean {
    if (!this.wbGuardFor(def)) return false;
    const tick = this.world.tick;
    if (this.wbLowerTick === tick) return this.wbLower;
    const me = this.world.getTee(ownId);
    if (me === undefined) return this.wbLower;
    this.wbLowerTick = tick;
    const first = sideDef(def, side).spots[0];
    const job = wbGuardGeom(def, side).job;
    const lo = Math.min(first.tx, job.tx) - WB_STRIP_PAD_X;
    const hi = Math.max(first.tx, job.tx) + WB_STRIP_PAD_X;
    const here = { tx: Math.trunc(me.pos.x / 32), ty: Math.trunc(me.pos.y / 32) };
    const onFirst = onWbSpot(here, first);
    const below = inWbHall(def, side, here.tx, here.ty) && here.ty - first.ty >= WB_NO_CLIMB_TILES;
    let held = false;
    let race = false;
    for (const t of this.world.allTees()) {
      if (t.id === ownId || !t.alive) continue;
      const partner = this.isPartnerNow(t.id);
      if (!partner && (t.frozen || !this.isFriendId(t.id) || this.awayInGame(t))) continue;
      const there = { tx: Math.trunc(t.pos.x / 32), ty: Math.trunc(t.pos.y / 32) };
      if (there.tx >= lo && there.tx <= hi && Math.abs(there.ty - first.ty) <= WB_STRIP_PAD_Y) held = true;
      if (partner && onFirst && onWbSpot(there, first) && ownId > t.id) race = true;
    }
    if (held && !onFirst) this.wbLowerHeldTick = tick;
    else if (onFirst) this.wbLowerHeldTick = -Infinity;
    const since = tick - this.wbLowerHeldTick;
    const lower = race || below || (!onFirst && (held || (since >= 0 && since < WB_ROLE_HOLD_TICKS)));
    if (lower === this.wbLower) this.wbWantSince = -1;
    else {
      if (this.wbWantSince < 0 || tick < this.wbWantSince) this.wbWantSince = tick;
      if (race || tick - this.wbWantSince >= WB_ROLE_DEBOUNCE_TICKS) {
        this.wbLower = lower;
        this.wbWantSince = -1;
        this.wbRoleFlips++;
        this.log(`WB guard: ${lower ? "lower" : "upper"} shelf`);
      }
    }
    return this.wbLower;
  }
  private wbWantSince = -1;
  private wbLower = false;
  private wbLowerTick = -1;
  private wbLowerHeldTick = -Infinity;

  private wbRoleFlips = 0;

  private wbBaseSpot(ownId: number, def: WbDef, side: WbSide, here?: { tx: number; ty: number }): { tx: number; ty: number } {
    const all = sideDef(def, side).spots;
    const inside = here !== undefined && inWbHall(def, side, here.tx, here.ty);
    const reachable = inside ? all.filter((p) => here.ty - p.ty < WB_NO_CLIMB_TILES) : all;
    const spots = reachable.length > 0 ? reachable : all;

    const taken = (p: { tx: number; ty: number }): boolean =>
      this.world.allTees().some((t) => {
        if (t.id === ownId || !t.alive) return false;

        if (this.isPartnerNow(t.id) || (!t.frozen && this.isFriendId(t.id))) return onWbSpot({ tx: Math.trunc(t.pos.x / 32), ty: Math.trunc(t.pos.y / 32) }, p);
        return !t.frozen && Math.abs(t.pos.x - (p.tx * 32 + 16)) < 32 && Math.abs(t.pos.y - (p.ty * 32 + 16)) < 32;
      });

    const friendHolds = (p: { tx: number; ty: number }): boolean =>
      this.world.allTees().some((t) => t.id !== ownId && t.alive && !t.frozen && !this.isPartnerNow(t.id) && this.isFriendId(t.id) && onWbSpot({ tx: Math.trunc(t.pos.x / 32), ty: Math.trunc(t.pos.y / 32) }, p));
    return spots.find((p) => (here !== undefined && onWbSpot(here, p)) || !taken(p)) ?? spots.find((p) => !friendHolds(p)) ?? (inside ? here : spots[0]);
  }

  private wbGuardMemo: { tick: number; def: WbDef; side: WbSide; ownId: number; state: WbGuardState } | null = null;

  private wbGuard(ownId: number, def: WbDef, side: WbSide, me: TeeState): WbGuardState {
    const memo = this.wbGuardMemo;
    if (memo !== null && memo.tick === this.world.tick && memo.def === def && memo.side === side && memo.ownId === ownId) return memo.state;
    const g = wbGuardGeom(def, side);
    const first = sideDef(def, side).spots[0];
    const home = { x: first.tx * 32 + 16, y: first.ty * 32 + 16 };
    const lower: TeeState[] = [];
    const corridorTees: TeeState[] = [];
    let route1 = false;
    for (const t of this.world.allTees()) {
      if (t.id === ownId || !t.alive || !this.wbFoeKind(t.id) || this.awayInGame(t) || this.world.notPlaying(t.id)) continue;
      const tx = Math.trunc(t.pos.x / 32);
      const ty = Math.trunc(t.pos.y / 32);
      if (t.frozen) {
        if ((inBox(g.shelf, tx, ty) || (inBox(g.column, tx, ty) && t.vel.y > WB_FALLING_PX)) && !this.wbSealedNow(t, me)) lower.push(t);
        else if (inBox(g.landing, tx, ty) || (inBox(g.foot, tx, ty) && t.vel.y > WB_FALLING_PX)) route1 = true;
      } else if (inBox(g.corridor, tx, ty)) corridorTees.push(t);
      else if ((inBox(g.foot, tx, ty) || inBox(g.passage, tx, ty)) && t.vel.y > 0) route1 = true;
    }

    const onLower = Math.trunc(me.pos.y / 32) - g.job.ty >= WB_NO_CLIMB_TILES;
    if (onLower) lower.length = 0;
    lower.sort((a, b) => a.freezeTicksLeft - b.freezeTicksLeft);
    const ours = lower.find((t) => me.hookedPlayer === t.id);

    const begun = lower.find((t) => t.id === this.targetId);
    const route2 = ours ?? (route1 ? null : begun ?? lower[0] ?? null);

    const ropedWith = this.world.allTees().some(
      (t) => t.alive && t.id !== ownId && !this.isFriendId(t.id) && !corridorTees.some((c) => c.id === t.id) && (t.hookedPlayer === ownId || me.hookedPlayer === t.id),
    );
    let corridor: TeeState | null = null;
    let stepOff = false;
    if (!ropedWith) {
      let best = Infinity;
      for (const t of corridorTees) {
        const dist = vdistance(me.pos, t.pos);
        if (dist <= WB_CORRIDOR_ROPE_PX && this.world.collision.intersectLineHook(me.pos, t.pos).collision === 0 && dist < best) {
          best = dist;
          corridor = t;
        }
      }

      if (!onLower) {
        let homeRope = false;
        let homeNear = false;
        for (const t of corridorTees) {
          const dist = vdistance(home, t.pos);
          if (dist <= WB_CORRIDOR_ROPE_PX && this.world.collision.intersectLineHook(home, t.pos).collision === 0) homeRope = true;
          else if (dist <= TUNING.hookLength + WB_CORRIDOR_STEP_PX) homeNear = true;
        }
        stepOff = homeNear && !homeRope;
      }
    }
    const anchor = route2 !== null ? g.job : stepOff ? g.stepOff : null;
    const reached = route2 !== null && Math.abs(me.pos.x - (g.job.tx * 32 + 16)) <= WB_JOB_REACH_X_PX && Math.abs(me.pos.y - (g.job.ty * 32 + 16)) <= WB_JOB_REACH_Y_PX;
    const state: WbGuardState = { lower: lower.map((t) => t.id), route2, reached, corridor, anchor };
    this.wbGuardMemo = { tick: this.world.tick, def, side, ownId, state };
    return state;
  }

  private wbSealedNow(tee: TeeState, me: TeeState): boolean {
    const roped = ropedOn(this.world.allTees(), tee, this.ownId);
    return (
      !roped &&
      (this.isSealed(tee, false, roped) ||
      (me.hookedPlayer !== tee.id && !this.world.allTees().some((o) => o.alive && o.id !== tee.id && o.hookedPlayer === tee.id) && this.isSealed(tee, true, roped)))
    );
  }

  private walkToWb(ownId: number, self: TeeState, resume = false): void {
    const def = this.wbHolding();
    const side = this.wbChooser.side;
    if (def === null || side === null) return;
    const col = this.world.collision;
    const tx = Math.trunc(self.pos.x / 32);
    const ty = Math.trunc(self.pos.y / 32);
    const inside = inWbHall(def, side, tx, ty);

    const spots = [this.wbSpot(ownId, def, side, { tx, ty }), ...sideDef(def, side).spots];

    const legs = sideDef(def, side).crossing.legs !== undefined;
    let spot: { tx: number; ty: number } | null = null;
    for (const p of spots) {
      if (onWbSpot({ tx, ty }, p)) return;
      if (!inside || legs) {
        spot = p;
        break;
      }

      if (ty - p.ty >= WB_NO_CLIMB_TILES) continue;
      const way = findRoute(col, self.pos, { x: p.tx * 32 + 16, y: p.ty * 32 + 16 }, { nearTiles: 1, partial: false, allowKill: false, throughFreeze: false, maxNodes: REACH_MAX_NODES });
      if (way !== null) {
        spot = p;
        break;
      }
    }
    if (spot === null) {
      this.log(`WB ${side}: no way back to its spots from (${tx},${ty}) without the freeze; holding here`);
      return;
    }
    const reply = this.startNav([tileGoal(col, spot.tx, spot.ty)], inside && !legs ? { throughFreeze: false } : { crossings: def.crossings });
    this.wbWalk = this.nav !== null;

    this.seekingGame = this.nav !== null && this.navReturnMode === "fight";
    const line = `WB ${side}: back to (${spot.tx},${spot.ty}) -- ${reply}`;
    if (inside || resume) this.log(line);
    else this.emit("event", line);
  }

  private crowdAt(ownId: number, at: Vec2): { tees: number; busy: number } {
    let tees = 0;
    let busy = 0;
    for (const t of this.world.allTees()) {
      if (t.id === ownId || !t.alive) continue;
      if (vdistance(at, t.pos) > CROWD_RADIUS_PX) continue;
      if (this.afk(t, true) || this.parkedInFreeze(t)) continue;
      tees++;
      if (t.hookState >= HOOK_FLYING || this.world.tick - t.attackTick < ACTION_MEMORY_TICKS) busy++;
    }
    return { tees, busy };
  }

  private engagedNow(ownId: number, self: TeeState): boolean {
    if (self.frozen || self.hookedPlayer >= 0) return true;
    for (const t of this.world.allTees()) {
      if (t.id === ownId || !t.alive) continue;
      if (t.hookedPlayer === ownId) return true;
      if (!t.frozen && vdistance(self.pos, t.pos) < ENGAGED_PX && (!this.afk(t) || (t.id === this.targetId && this.world.notPlaying(t.id)))) return true;
    }
    return false;
  }

  private someoneWorthFighting(ownId: number, at: Vec2, within: number): boolean {
    for (const t of this.world.allTees()) {
      if (t.id === ownId || !t.alive || t.frozen) continue;
      if (vdistance(at, t.pos) > within) continue;
      if (!this.afk(t)) return true;
    }
    return false;
  }

  private freezeWithin(tx: number, ty: number, r: number): boolean {
    const c = this.world.collision;
    for (let oy = -r; oy <= r; oy++) for (let ox = -r; ox <= r; ox++) if (c.isFreeze((tx + ox) * 32 + 16, (ty + oy) * 32 + 16)) return true;
    return false;
  }

  private startTrek(from: Vec2, to: { x: number; y: number }): string {

    if (this.trekAvoidMap !== this.world.collision) {
      this.trekAvoid = new Set();
      this.trekAvoidMap = this.world.collision;
    }
    let route = findRoute(this.world.collision, from, to, { nearTiles: 3, partial: true, allowKill: !this.duelNow(), throughFreeze: false, avoid: this.trekAvoid });

    if (route !== null && route.steps.length > 0) {
      const end = route.steps[route.steps.length - 1];
      const gx = Math.trunc(to.x / 32);
      const gy = Math.trunc(to.y / 32);
      const short = Math.abs(end.x - gx) > 3 || Math.abs(end.y - gy) > 3;
      if (short && this.freezeWithin(end.x, end.y, 2)) route = null;
    }
    if (route === null || route.steps.length === 0) {
      this.trek = null;
      this.seekingGame = false;
      const t = { x: Math.trunc(to.x / 32), y: Math.trunc(to.y / 32) };
      return `no route there (map ${this.mapName()}, to tile ${t.x},${t.y})`;
    }
    this.trek = { steps: route.steps, at: 0, since: this.world.tick, best: Infinity, bestTick: this.world.tick };
    this.seekingGame = true;
    const hooks = route.steps.filter((s) => s.kind === "hook").length;
    return `walking over: ${route.steps.length} steps${hooks > 0 ? `, ${hooks} on the rope` : ""}`;
  }

  private trekGoal(self: TeeState): Vec2 | null {
    const trek = this.trek;
    if (trek === null) return null;
    while (trek.at < trek.steps.length) {
      const s = trek.steps[trek.at];

      if (s.kind === "kill") {

        if (!this.duelHoldsKill() && this.world.tick - this.lastKillTick < KILL_COOLDOWN_TICKS) {
          trek.bestTick = this.world.tick;
          return null;
        }
        trek.at++;
        trek.best = Infinity;
        trek.bestTick = this.world.tick;
        if (this.duelHoldsKill()) {

        } else {
          this.lastKillTick = this.world.tick;
          this.stats.selfKills++;
          this.log("the way there starts with a respawn -> /kill");

          this.sendKill();
        }
        continue;
      }
      const p = { x: s.x * 32 + 16, y: s.y * 32 + 16 };
      const d = vdistance(self.pos, p);

      const teleNext = s.tele === true ? trek.steps[trek.at + 1] : undefined;
      if (teleNext !== undefined ? vdistance(self.pos, { x: teleNext.x * 32 + 16, y: teleNext.y * 32 + 16 }) < TREK_REACHED_PX : d < TREK_REACHED_PX) {
        trek.at++;
        trek.best = Infinity;
        trek.bestTick = this.world.tick;
        continue;
      }
      if (d < trek.best - 8) {
        trek.best = d;
        trek.bestTick = this.world.tick;
      } else if (this.world.tick - trek.bestTick > TREK_STALL_TICKS) {
        this.log(`the walk stalled ${Math.round(d)}px from step ${trek.at + 1}/${trek.steps.length} (${s.kind}); rethinking without that move`);
        if (s.move !== undefined) {

          if (this.trekAvoid.size >= 24) this.trekAvoid.clear();
          this.trekAvoid.add(s.move);
        }
        this.endTrek();
        return null;
      }
      return p;
    }

    this.trekAvoid.clear();
    this.endTrek();
    return null;
  }

  private pathGoal(self: TeeState, target: TeeState): Vec2 | null {
    if (((this.cfg.plannerCfg as { pathToTarget?: boolean } | undefined)?.pathToTarget ?? PLANNER_DEFAULTS.pathToTarget) !== true) return null;

    const plan = this.cfg.plannerCfg as { approachLanes?: number; approachDwell?: number } | undefined;
    const lanes = plan?.approachLanes ?? PLANNER_DEFAULTS.approachLanes;
    if (lanes > 0 && this.wbPlanOverrides(self) === null) {
      const g = this.approachLanes.goal(this.world.collision, this.world.tick, self, target, { temperature: lanes, dwell: plan?.approachDwell ?? PLANNER_DEFAULTS.approachDwell });
      if (g !== undefined) return g;
    } else {
      this.approachLanes.reset();
    }
    return this.targetPath.goal(this.world.collision, this.world.tick, self, target);
  }

  private endTrek(): void {
    this.trek = null;
    this.seekingGame = false;
    this.planner?.setTravelGoal(null);
  }

  private trapCare(): boolean {
    return (this.cfg.plannerCfg?.deadZoneCost ?? 0) > 0;
  }

  private seekEnabled(): boolean {

    if (this.duelNow()) return false;
    return (this.cfg.plannerCfg as { seek?: boolean } | undefined)?.seek !== false;
  }

  private saveMemory(): void {
    if (this.memory === null || this.memoryPath === null || !this.memoryDirty) return;

    if (this.memory.save(this.memoryPath)) this.memoryDirty = false;
  }

  private memoryKey(collision: Collision): string {
    const key = this.mapKey();
    return key.includes("#") ? key : `${key}#g${gridHash(collision)}`;
  }

  private memoryFile(key: string): string {
    const safe = key.replace(/[^\w.-]+/g, "_");
    return (this.cfg.memoryDir ?? "runs/memory") + `/${safe}.json`;
  }

  private abFile(): string {
    return join(dirname(this.cfg.relationsFile ?? RELATIONS_FILE), AB_FILE_NAME);
  }

  private abSigOf(plannerCfg: Record<string, unknown>): string {
    return abSig(plannerCfg, this.lowCpu, this.strong);
  }

  private abLoaded(): AbTally {
    if (this.abTally === null || (this.abTally.store.unreadable === true && this.abTally.unsaved === 0)) this.abTally = AbTally.load(this.abFile());
    return this.abTally;
  }

  private abNote(won: boolean): void {
    if (!this.mapBest || this.abMap === null || this.cfg.planner !== true) return;
    const tally = this.abLoaded();
    tally.note(this.abMap, this.abSigOf((this.cfg.plannerCfg ?? {}) as Record<string, unknown>), this.tryName, won);

    if (tally.unsaved % AB_SAVE_EVERY === 0) this.abSave();
  }

  private abSave(): void {
    const tally = this.abTally;
    if (tally === null || tally.unsaved === 0) return;
    if (!tally.save(this.abFile())) this.log(`map best: could not write ${this.abFile()}, kept for the next try`);
  }

  private mapBestOnMap(key: string): void {
    this.abMap = key;
    if (!this.mapBest) return;
    const r = this.mapBestApply();
    if (r.key === this.mapBestSaid) return;
    this.mapBestSaid = r.key;
    this.emit("event", r.line);
  }

  private mapBestApply(): { line: string; key: string } {
    const map = this.abMap ?? "";
    if (this.tryByOwner) {
      return { line: t("лучшее на карте {map}: остаётся !try {arm}, выбранная вручную", { map: this.mapName(), arm: this.tryName }), key: `${map}|hand|${this.tryName}` };
    }
    const verdict = this.mapBestVerdict(map);
    const arm = verdict.kind === "pick" ? verdict.best.arm : DEFAULT_ARM;
    this.playArm(arm);
    return { line: this.mapBestText(verdict), key: `${map}|${arm}` };
  }

  private mapBestVerdict(map: string): MapBestVerdict {
    const turned = new Set([...Object.keys(this.baseCfg), ...Object.keys(this.startCfg)].filter((k) => stableJson(this.baseCfg[k]) !== stableJson(this.startCfg[k])));
    const arms = Object.entries(TRY_SETTINGS)
      .filter(([, set]) => !Object.keys(set).some((k) => turned.has(k)))
      .map(([arm, set]) => ({ arm, sig: this.abSigOf({ ...this.baseCfg, ...set }) }));
    return judgeMapBest(this.abLoaded().rows(), map, this.abSigOf({ ...this.baseCfg }), arms);
  }

  private mapBestText(v: MapBestVerdict): string {
    const map = this.mapName();
    const pct = (x: number): string => (Math.round(x * 1000) / 10).toString();
    if (v.kind === "pick") {
      return t("лучшее на карте {map}: {arm} -- наших {share}% из {n} заморозок (не меньше {lo}% при 99,9%), у настроек по умолчанию {defShare}% из {defN} (не больше {defHi}%)", {
        map,
        arm: v.best.arm,
        share: pct(v.best.share),
        n: v.best.n,
        lo: pct(v.best.lo),
        defShare: pct(v.def.share),
        defN: v.def.n,
        defHi: pct(v.def.hi),
      });
    }
    if (v.kind === "nodata") return t("лучшее на карте {map}: настройки по умолчанию, по этой карте ещё ничего не записано", { map });
    if (v.kind === "few") {
      return t("лучшее на карте {map}: настройки по умолчанию, мало заморозок ({arm}: {n}, по умолчанию: {defN}; нужно по {min})", { map, arm: v.best?.arm ?? "-", n: v.best?.n ?? 0, defN: v.def.n, min: MAPBEST_MIN_FREEZES });
    }
    return t("лучшее на карте {map}: настройки по умолчанию, явно лучше нет ({arm}: не меньше {lo}%, по умолчанию: не больше {defHi}%)", { map, arm: v.best.arm, lo: pct(v.best.lo), defHi: pct(v.def.hi) });
  }

  private playArm(arm: string): void {
    const set = arm === DEFAULT_ARM ? undefined : TRY_SETTINGS[arm];
    const want = { ...this.baseCfg, ...(set ?? {}) };
    this.tryName = set === undefined ? DEFAULT_ARM : arm;
    if (stableJson(want) === stableJson(this.cfg.plannerCfg ?? {})) return;
    this.cfg.plannerCfg = want;
    this.planner = null;
  }

  private helperNear(self: TeeState): boolean {
    const cards = this.client?.SnapshotUnpacker?.AllObjClientInfo;
    if (cards === undefined) return false;
    const info = new Map(cards.map((c) => [c.id, c]));
    for (const other of this.world.allTees()) {
      if (other.id === self.id || !other.alive || other.frozen) continue;
      if (vdistance(other.pos, self.pos) > HELPER_RANGE_PX) continue;
      const card = info.get(other.id);
      const nameKey = (card?.name ?? "").trim().toLowerCase();
      const clanKey = (card?.clan ?? "").trim().toLowerCase();
      if (this.onList("friend", nameKey, other.id) || this.onList("ignore", nameKey, other.id)) return true;
      if (this.clanFriend(clanKey, other.id)) return true;
    }
    return false;
  }

  private fallEndsInFreeze(self: TeeState): boolean {
    for (const dx of [0, -WB_DOOM_NUDGE_PX, WB_DOOM_NUDGE_PX]) {
      const pos = { x: self.pos.x + dx, y: self.pos.y };
      if (dx !== 0 && this.world.collision.testBox(pos, { x: PHYSICAL_SIZE, y: PHYSICAL_SIZE })) continue;
      const f = passiveForecast(this.sealWorld(), self.id, dx === 0 ? self : { ...self, pos }, WB_DOOM_HORIZON_TICKS);

      if (f.died || f.freeIn !== null || f.steps >= WB_DOOM_HORIZON_TICKS) return false;
    }
    return true;
  }

  private inDeadZone(pos: Vec2): boolean {
    const dead = this.deadCells;
    if (dead === null) return false;
    const tx = Math.trunc(pos.x / 32);
    const ty = Math.trunc(pos.y / 32);
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const i = (ty + oy) * dead.width + (tx + ox);
        if (i >= 0 && i < dead.cells.length && dead.cells[i] === 1) return true;
      }
    }
    return false;
  }

  private busiestSpot(ownId: number, from: Vec2): { x: number; y: number; dist: number; tees: number; busy: number } | null {
    const tees = this.world.allTees().filter((t) => t.alive && t.id !== ownId);
    const active = (t: TeeState): boolean => t.hookState >= HOOK_FLYING || this.world.tick - t.attackTick < ACTION_MEMORY_TICKS;

    const awake = (t: TeeState): boolean => !this.afk(t, true) && !this.parkedInFreeze(t);
    let best: { x: number; y: number; dist: number; tees: number; busy: number } | null = null;
    let bestScore = -Infinity;
    for (const centre of tees) {
      if (!awake(centre)) continue;
      let near = 0;
      let busy = 0;
      for (const other of tees) {
        if (vdistance(centre.pos, other.pos) > CROWD_RADIUS_PX) continue;
        if (!awake(other)) continue;
        near++;
        if (active(other)) busy++;
      }
      const dist = vdistance(from, centre.pos);
      const score = near + busy - dist / 1500;
      if (score > bestScore) {
        bestScore = score;
        best = { x: centre.pos.x, y: centre.pos.y, dist, tees: near, busy };
      }
    }

    if (best === null || best.dist < TARGET_MAX_PX / 2) return null;
    return best;
  }

  private gameSpot(ownId: number, from: Vec2): ReturnType<DdnetBot["busiestSpot"]> {
    const spot = this.busiestSpot(ownId, from);
    return spot !== null && wbWalkAllowed(this.wbDef, Math.trunc(spot.x / 32), Math.trunc(spot.y / 32)) ? spot : null;
  }

  private serverNameFor(text: string): string {
    const low = text.trim().toLowerCase();
    if (low === "") return text;
    const want = foldName(text);
    if ((this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).some((c) => c.id !== this.ownId && c.id !== this.partnerId && foldName(c.name ?? "") === want)) return text;
    if (this.partnerName !== "" && low === this.partnerName.toLowerCase()) {
      const card = this.partnerId !== null ? this.client?.SnapshotUnpacker?.AllObjClientInfo?.find((c) => c.id === this.partnerId) : undefined;
      const server = (card?.name ?? "").trim();
      if (server !== "" && partnerNick(this.partnerKeys, server.toLowerCase())) return server;
      const key = [...this.partnerKeys][0];
      if (key !== undefined) return key;
    }
    return text;
  }

  private isOwnName(text: string): boolean {
    const want = foldName(text);
    const server = this.serverName();
    const bare = server !== this.cfg.name && want === foldName(server.replace(/^@/, ""));
    if (want === "" || (want !== foldName(server) && !bare && want !== foldName(this.cfg.name))) return false;
    return !(this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).some((c) => c.id !== this.ownId && foldName(c.name ?? "") === want);
  }

  private matchingLocalNames(text: string): string[] {
    const needle = text.trim().toLowerCase();
    if (needle === "") return [];
    const out: string[] = [];
    for (const c of this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []) {
      const name = (c.name ?? "").trim();
      if (name !== "" && name.toLowerCase().includes(needle)) out.push(this.localCard(c).name ?? name);
    }
    return out;
  }

  private playersMatching(text: string, skipId?: number): string[] {
    const needle = text.trim().toLowerCase();
    if (needle === "") return [];
    const snap = this.client?.SnapshotUnpacker;
    const out: string[] = [];
    for (const c of snap?.AllObjClientInfo ?? []) {
      if (c.id === skipId) continue;
      const name = (c.name ?? "").trim();
      if (name !== "" && name.toLowerCase().includes(needle)) out.push(name);
    }
    return out;
  }

  private lagTicks(): number {
    if (this.cfg.lagCompensation === false) return 0;
    const swing = this.swingLagTicks();
    if (swing >= 0) return Math.min(MAX_LAG_TICKS, swing);
    const echo = this.echoLagTicks();
    if (echo >= 0) return Math.min(MAX_LAG_TICKS, echo);
    return Math.min(MAX_LAG_TICKS, this.pingLagTicks());
  }

  private pingLagTicks(): number {
    const snap = this.client?.SnapshotUnpacker;

    const info = this.ownId >= 0 && typeof snap?.getObjPlayerInfo === "function" ? snap.getObjPlayerInfo(this.ownId) : undefined;
    const ms = typeof info?.latency === "number" && info.latency > 0 ? info.latency : 0;
    return Math.round(ms / 20);
  }

  private echoLagTicks(): number {
    return echoLag(this.echoMiss, this.echoSeen, this.echoSamples, this.snapshotGap);
  }

  private measureSwing(self: TeeState): void {
    const a = self.attackTick;
    const seen = this.lastAttackTick;
    this.lastAttackTick = a;
    const frozenAt = this.frozenSeenTick;
    if (self.frozen) this.frozenSeenTick = this.world.tick;
    if (!self.alive || self.frozen || !(seen >= 0) || !(a > seen) || a > this.world.tick) return;
    if (a - frozenAt <= MAX_LAG_TICKS) return;
    const near = this.firePresses.filter((p) => p <= a && p >= a - MAX_LAG_TICKS);
    if (near.length !== 1) return;
    this.swingLags.unshift({ at: a, lag: a - near[0] });
    if (this.swingLags.length > SWING_LAGS_KEEP) this.swingLags.length = SWING_LAGS_KEEP;
  }

  private measureHook(self: TeeState): void {
    if (!this.lagParity) {
      this.hookPrev = null;
      this.hookLags.length = 0;
      return;
    }
    const prev = this.hookPrev;
    const cur = hookSnapOf(self, this.world.tick);
    this.hookPrev = cur;
    if (prev === null || cur === null || self.frozen) return;
    const launch = hookLaunchTick(prev, cur, false);
    if (launch === null || launch - this.frozenSeenTick <= MAX_LAG_TICKS) return;
    if (this.swingLags.some((s) => s.at === launch - 1)) return;
    const lag = datePress(this.hookPresses, launch, MAX_LAG_TICKS);
    if (lag < 0) return;
    this.hookLags.unshift({ at: launch - 1, lag });
    if (this.hookLags.length > SWING_LAGS_KEEP) this.hookLags.length = SWING_LAGS_KEEP;
  }

  get lagParity(): boolean {
    return this.cfg.lagParity ?? LAG_PARITY_ENV;
  }

  get inputClock(): boolean {
    return this.cfg.inputClock ?? INPUT_CLOCK_ENV;
  }

  private noteInputLag(s: InputLagSample): void {
    if (!this.inputClock) return;
    const now = this.world.tick;
    if (s.snap > now || now - s.snap > INPUT_LAGS_MAX_AGE_TICKS) return;
    this.inputLags.unshift({ at: s.at, lag: s.lag });
    if (this.inputLags.length > INPUT_LAGS_KEEP) this.inputLags.length = INPUT_LAGS_KEEP;
  }

  private lagUnsure(): boolean {
    const now = this.world.tick;
    let lo = Infinity;
    let hi = -Infinity;
    let n = 0;
    for (const s of this.swingLags) {
      if (now - s.at > SWING_LAGS_MAX_AGE_TICKS) continue;
      n++;
      if (s.lag < lo) lo = s.lag;
      if (s.lag > hi) hi = s.lag;
    }
    return n >= SWING_LAGS_MIN && hi !== lo;
  }

  private swingLagTicks(): number {
    const now = this.world.tick;
    const pressed = [...this.swingLags, ...(this.lagParity ? this.hookLags : [])].filter((s) => now - s.at <= SWING_LAGS_MAX_AGE_TICKS);
    const answered = this.inputClock ? this.inputLags.filter((s) => now - s.at <= INPUT_LAGS_MAX_AGE_TICKS) : [];
    const lags = [...pressed, ...answered].map((s) => s.lag).sort((x, y) => x - y);
    return lags.length < SWING_LAGS_MIN ? -1 : lags[(lags.length - 1) >> 1];
  }

  private measureEcho(self: TeeState): void {
    const now = this.world.tick;
    if (this.lastSnapTick > 0 && now > this.lastSnapTick && now - this.lastSnapTick <= 4) {
      this.snapshotGap = noteGap(this.snapshotGaps, now - this.lastSnapTick);
    }
    this.lastSnapTick = now;
    this.measureSwing(self);
    this.measureHook(self);
    if (!self.alive || this.aimLog.length < 2) return;
    const a = wireAngleRad(self.angle);
    this.echoSamples += echoEvidence(this.echoMiss, this.echoSeen, this.aimLog, now, Math.cos(a), Math.sin(a));
    if (echoDecay(this.echoMiss, this.echoSeen)) this.echoSamples *= 0.5;
  }

  private noteAim(input: PlayerInput): void {
    logAim(this.aimLog, this.world.tick, input.targetX, input.targetY);
  }

  private mapName(): string {
    return this.client?.map?.map_name ?? this.client?.lastMapDetails?.map_name ?? "?";
  }

  private mapKey(): string {
    const crc = (this.client?.map as { crc?: number } | undefined)?.crc;
    return typeof crc === "number" ? `${this.mapName()}#${(crc >>> 0).toString(16)}` : this.mapName();
  }

  private maybeUnstick(client: TwClient, self: TeeState): void {

    const STUCK_FROZEN_TICKS = 9 * 50;
    const STUCK_WEDGED_TICKS = 4 * 50;
    const STUCK_RADIUS = 48;

    const FROZEN_HARD_LIMIT_TICKS = 8 * 50;

    const FROZEN_IN_TILE_TICKS = 4 * 50;

    if (!self.frozen) this.frozenSince = -1;
    else if (this.frozenSince < 0) this.frozenSince = this.world.tick;
    const frozenFor = self.frozen && this.frozenSince >= 0 ? this.world.tick - this.frozenSince : 0;

    if (this.goresOn && this.duo !== null) {
      this.stuckAnchor = null;
      return;
    }

    if (!this.acting) {
      this.stuckAnchor = null;
      return;
    }

    if (!self.frozen && this.targetId === -1) {
      this.stuckAnchor = null;
      return;
    }

    const inTiles =
      self.frozen &&

      (self.deepFrozen === true ||
        [-HALF_TEE, HALF_TEE].some((dx) =>
          [-HALF_TEE, HALF_TEE].some((dy) => this.world.collision.isAnyFreeze(self.pos.x + dx, self.pos.y + dy)),
        ));
    const hooked = this.world.allTees().some((o) => o.id !== self.id && o.alive && o.hookedPlayer === self.id);

    const trapped = !hooked && this.inDeadZone(self.pos);
    const TRAPPED_TICKS = 1.5 * 50;

    const helped = this.helperNear(self);
    const overdue =
      (frozenFor >= FROZEN_HARD_LIMIT_TICKS ||
        (inTiles && !hooked && frozenFor >= FROZEN_IN_TILE_TICKS) ||

        (trapped && frozenFor >= TRAPPED_TICKS && this.nav?.walkerOnPlan !== true)) &&

      (!helped || frozenFor >= HELPED_LIMIT_TICKS);

    const wbDef = this.wbHolding();
    const wbAway = wbDef !== null && !(["left", "right"] as const).some((s) => inAnyBox(sideDef(wbDef, s).zone, Math.trunc(self.pos.x / 32), Math.trunc(self.pos.y / 32)));
    const wbLying =
      wbAway &&
      self.frozen &&
      (this.world.collision.isAnyFreeze(self.pos.x, self.pos.y) || self.deepFrozen === true) &&
      !hooked &&
      !helped &&

      this.nav?.walkerOnPlan !== true &&
      Math.hypot(self.vel.x, self.vel.y) < 0.5 &&
      frozenFor >= WB_LYING_TICKS;

    const wbDoomed = this.wbDoomOn && wbAway && !wbLying && self.frozen && !hooked && !helped && this.world.tick - this.lastKillTick >= WB_KILL_COOLDOWN_TICKS && this.fallEndsInFreeze(self);
    if ((wbLying || wbDoomed) && this.world.tick - this.lastKillTick >= WB_KILL_COOLDOWN_TICKS) {
      if (this.duelHoldsKill()) {

        this.stuckAnchor = null;
        this.frozenSince = -1;
        return;
      }
      this.lastKillTick = this.world.tick;
      this.stuckAnchor = null;
      this.frozenSince = -1;
      this.stats.selfKills++;
      this.log(wbLying ? `WB: lying in the freeze tiles for ${(frozenFor / 50).toFixed(1)}s with no rope on it -> /kill` : "WB: frozen, and the fall ends lying in the freeze tiles with no rope on it -> /kill");

      this.sendKill(client);
      return;
    }
    if (overdue && this.world.tick - this.lastKillTick >= KILL_COOLDOWN_TICKS) {
      if (this.duelHoldsKill()) {
        this.stuckAnchor = null;
        this.frozenSince = -1;
        return;
      }
      this.lastKillTick = this.world.tick;
      this.stuckAnchor = null;
      this.frozenSince = -1;
      this.stats.selfKills++;
      this.log(
        trapped && frozenFor < FROZEN_IN_TILE_TICKS
          ? `frozen ${(frozenFor / 50).toFixed(1)}s where there is no way back to the game -> /kill`
          : `frozen without a break for ${(frozenFor / 50).toFixed(1)}s${inTiles ? " standing in the tiles" : ""} (a strong player's longest in an hour is 4.0s) -> /kill`,
      );

      this.sendKill(client);
      return;
    }

    if (this.stuckAnchor === null || vdistance(self.pos, this.stuckAnchor) > STUCK_RADIUS || self.frozen !== this.stuckAnchorFrozen) {
      this.stuckAnchor = { x: self.pos.x, y: self.pos.y };
      this.stuckAnchorTick = this.world.tick;
      this.stuckAnchorMs = Date.now();
      this.stuckAnchorFrozen = self.frozen;
      return;
    }
    const stuckTicks = this.world.tick - this.stuckAnchorTick;
    if (stuckTicks < (self.frozen ? STUCK_FROZEN_TICKS : STUCK_WEDGED_TICKS)) return;

    if (self.frozen) {

      for (const other of this.world.allTees()) {
        if (other.id !== self.id && other.alive && other.hookedPlayer === self.id) return;
      }

      if (this.helperNear(self) && stuckTicks < HELPED_LIMIT_TICKS) return;

      if (!this.world.collision.isAnyFreeze(self.pos.x, self.pos.y) && self.deepFrozen !== true) return;
    }

    if (!self.frozen) {
      const held = this.targetId >= 0 ? this.world.getTee(this.targetId) : undefined;
      if (held !== undefined && held.alive && held.frozen && (this.duelNow() || self.hookedPlayer === held.id || vdistance(self.pos, held.pos) < TUNING.hookLength)) return;
    }
    if (this.world.tick - this.lastKillTick < KILL_COOLDOWN_TICKS) return;
    if (this.duelHoldsKill()) {
      this.stuckAnchor = null;
      return;
    }
    this.lastKillTick = this.world.tick;
    const wallMs = Date.now() - this.stuckAnchorMs;
    this.stuckAnchor = null;
    this.stats.selfKills++;
    this.log(`stuck for ${(stuckTicks / 50).toFixed(1)}s of server ticks (${wallMs}ms wall clock)${self.frozen ? " (frozen)" : ""} -> /kill`);

    this.sendKill(client);
  }

  private planAction(ownId: number, targetId: number, self: TeeState): PlayerInput {
    this.lastPlanMs = Date.now();

    this.libThrottle(true);
    const target = this.world.getTee(targetId);
    if (target === undefined) return emptyInput();

    if (this.planSim === null || this.planSelfId !== ownId || this.planCollision !== this.world.collision || this.planSim.noWeakHook !== this.world.noWeakHook) {
      this.planSim = new SimWorld(this.world.collision, { svHit: true, respawnDelayTicks: 0, infiniteAmmo: true, noWeakHook: this.world.noWeakHook, liveClock: true });
      this.planSim.addTee(ownId, self.pos);
      this.planOthersIn.clear();
      this.planTargetId = -1;
      this.planSelfId = ownId;
      this.planCollision = this.world.collision;
      this.ensurePlanner().reset();
    }
    const sim = this.planSim;

    sim.clockAt(this.world.tick);

    if (this.planTargetId !== targetId) {
      if (this.planTargetId >= 0 && !this.planOthersIn.has(this.planTargetId) && sim.getTee(this.planTargetId) !== undefined) {
        sim.removeTee(this.planTargetId);
      }
      if (sim.getTee(targetId) === undefined) sim.addTee(targetId, target.pos);

      this.planOthersIn.delete(targetId);
      this.planTargetId = targetId;
    }
    let enemyInput = enemyInputFromSnapshot(target);

    const lag = this.lagTicks();

    const planOver = this.adaptiveOverrides(this.humanlikePlanOverrides(this.wbPlanOverrides(self)));
    const oppWeapons = this.ensurePlanner().oppWeaponsUnder(planOver);

    const nOthers = Math.max(0, Math.floor(this.cfg.plannerCfg?.planOthers ?? 0));
    const others =
      nOthers === 0
        ? []
        : this.world
            .allTees()
            .filter((t) => t.alive && t.id !== ownId && t.id !== targetId && vdistance(t.pos, self.pos) <= PLAN_OTHERS_PX)
            .sort((a, b) => vdistance(a.pos, self.pos) - vdistance(b.pos, self.pos))
            .slice(0, nOthers);

    const mate = (this.cfg.plannerCfg?.partnerFreezeCost ?? 0) > 0 && !this.duelNow() && !this.lowCpu && this.partnerId !== null && this.partnerId >= 0 && this.partnerId !== targetId ? this.world.getTee(this.partnerId) : undefined;
    const mateIn = mate !== undefined && mate.alive && this.isPartnerNow(mate.id) && vdistance(mate.pos, self.pos) <= PLAN_OTHERS_PX;
    if (mateIn && !others.some((t) => t.id === mate.id)) others.push(mate);
    syncOthers(sim, this.planOthersIn, others);

    const strongWeak = new Map<number, number>();
    for (const t of [self, target, ...others]) if (t.strongWeakId !== undefined) strongWeak.set(t.id, t.strongWeakId);
    sim.orderByStrongWeak(strongWeak);

    sim.setGrenades(
      this.world
        .projectiles()
        .filter((p) => p.type === WEAPON_GRENADE && vdistance(p.pos, self.pos) <= GRENADE_WATCH_PX)
        .map((p) => ({ owner: p.owner, spawnPos: p.spawnPos, dir: p.dir, ageTicks: Math.max(0, this.world.tick - p.startTick) })),
    );

    if (oppWeapons) {
      const world = this.world;
      const seeds = this.planLasers.update(
        world.collision,
        world.lasers().map((l) => ({ id: l.id, owner: l.owner, type: l.type, from: l.spawnPos, to: l.pos, startTick: l.startTick })),
        world.tick,
        (id) => world.getTee(id)?.attackTick,
      );
      sim.setLasers(seeds.filter((b) => Math.hypot(b.state.posX - self.pos.x, b.state.posY - self.pos.y) <= b.state.energy + LASER_WATCH_SLACK_PX));
    } else if (this.planWeaponsOn) {
      this.planLasers.clear();
      sim.setLasers([]);
      for (const t of sim.allTees()) sim.resetWeapons(t.id);
    }
    this.planWeaponsOn = oppWeapons;

    const planSelf = this.planningSelf(self);

    const pre = this.preInputOn ? this.preInputs.plan(target, this.world.tick, enemyInput) : null;
    if (this.preInputOn) {
      this.preInputs.stats.decisions++;
      if (pre !== null) this.preInputs.stats.decisionsReal++;
    }
    let enemyKnown: PlayerInput[] | null = null;
    if (this.cfg.plannerCfg?.liveTransfer === "legacy") syncPlanningWorldLegacy(sim, ownId, planSelf, targetId, target, this.prevInput, enemyInput, lag);
    else {
      const flight = this.inFlightInputs(this.world.tick, lag);

      let modelPos: Vec2 | null = null;
      if (pre !== null) {
        try {
          const kept = sim.saveState();
          syncPlanningWorld(sim, ownId, planSelf, targetId, target, this.prevInput, enemyInput, lag, flight.inFlight, flight.held, undefined, undefined, oppWeapons);
          const at = sim.getTee(targetId)?.pos;
          if (at !== undefined) modelPos = { x: at.x, y: at.y };
          sim.restoreState(kept);
        } catch {
          modelPos = null;
        }
      }
      syncPlanningWorld(sim, ownId, planSelf, targetId, target, this.prevInput, enemyInput, lag, flight.inFlight, flight.held, pre?.ahead, pre?.held, oppWeapons);
      if (pre !== null) {
        const at = sim.getTee(targetId)?.pos;
        if (modelPos !== null && at !== undefined) this.preInputs.expect(targetId, this.world.tick + lag, at, modelPos);
        enemyKnown = pre.ahead.slice(lag);

        const last = pre.ahead[pre.ahead.length - 1];
        const rolled = enemyKnown.length === 0 ? sim.getTee(targetId) : undefined;
        enemyInput = last.hook !== 0 && rolled !== undefined && rolled.hookState === HOOK_RETRACTED ? { ...last, hook: 0 } : last;
      }
    }

    const planner = this.ensurePlanner();

    planner.setTravelGoal(this.trek === null ? this.pathGoal(self, target) : this.trekGoal(self));

    planner.setPartner(mateIn ? mate.id : -1, mate?.frozen === true);
    planner.setThirdTees(
      (this.cfg.plannerCfg?.thirdTeeExposure ?? 0) > 0
        ? this.world
            .allTees()
            .filter((t) => t.alive && !t.frozen && t.id !== ownId && t.id !== targetId && vdistance(t.pos, self.pos) <= TUNING.hookLength)
            .sort((a, b) => vdistance(a.pos, self.pos) - vdistance(b.pos, self.pos))
            .slice(0, 2)
            .map((t) => ({ x: t.pos.x, y: t.pos.y }))
        : [],
    );

    const flyTicks = planner.bystanderAheadOn ? lag + planner.planHorizonTicks() : 0;
    const reachPad = (t: TeeState): number => (flyTicks > 0 ? Math.hypot(t.vel.x, t.vel.y) * flyTicks : 0);
    const bystanders = this.world
      .allTees()
      .filter((t) => t.alive && t.frozen && t.id !== ownId && t.id !== targetId && vdistance(t.pos, self.pos) <= BYSTANDER_PX + reachPad(t) && !this.isFriendId(t.id));
    planner.setFrozenBystanders(
      bystanders.map((t) => ({ x: t.pos.x, y: t.pos.y })),
      bystanders.map((t) => ({ x: t.vel.x, y: t.vel.y })),
      lag,
    );

    const cards = new Map((this.client?.SnapshotUnpacker?.AllObjClientInfo ?? []).map((c) => [c.id, c]));
    const spare = this.world
      .allTees()
      .filter((t) => t.alive && t.id !== ownId && t.id !== targetId && vdistance(t.pos, self.pos) <= TUNING.hookLength + 64 && this.spared(t, cards.get(t.id)));
    planner.setSpareBystanders(
      spare.map((t) => ({ x: t.pos.x, y: t.pos.y })),
      spare.map((t) => ({ x: t.vel.x, y: t.vel.y })),
      lag,
    );
    planner.setOverrides(planOver);
    planner.setBand(this.wbBand(self));

    planner.setLiveTick(this.world.tick, lag);
    planner.setEnemyKnown(enemyKnown);
    let out = planner.decide(sim, ownId, targetId, this.prevInput, enemyInput);
    this.noteAdaptive(planner);

    let banned: PlayerInput | null = null;

    const sparesAt = planner.sparesAheadNow;
    const ropeSelf = sparesAt === null ? self : (sim.getTee(ownId) ?? self);
    const ropeTarget = sparesAt === null ? target : (sim.getTee(targetId) ?? target);
    const ropeSpare = sparesAt === null ? spare : spare.map((t, i) => ({ ...t, pos: sparesAt[i] ?? t.pos }));
    if (out.hook !== 0 && (spare.length > 0 || self.hookedPlayer >= 0)) {

      const holding = self.hookedPlayer >= 0 && (spare.some((t) => t.id === self.hookedPlayer) || this.isFriendId(self.hookedPlayer));
      if (holding || (self.hookState === HOOK_IDLE && this.ropeCatches(ropeSelf, out, ropeSpare, ropeTarget))) {
        out = { ...out, hook: 0 };
        banned = out;

        if (!self.frozen) {
          const g = this.guard(self, out);
          out = g.hook !== 0 && (holding || this.ropeCatches(ropeSelf, g, ropeSpare, ropeTarget)) ? { ...g, hook: 0 } : g;
        }
      }
    }
    this.lastPlan = {
      target: targetId,
      lag,
      lagPing: this.pingLagTicks(),
      others: others.length,
      arm: this.tryName,
      trek: this.trek === null ? -1 : this.trek.steps.length - this.trek.at,
      ...planner.lastInfo,
    };
    if (this.cfg.humanlike !== false) {

      const info = planner.lastInfo;
      this.cursorHint = hintFrom(info, this.world.tick, this.cursorHint);
      this.cursorReplaced = info.shielded === true || (banned !== null && out !== banned);
      this.aimProof = { tick: this.world.tick, input: out, free: proofFor(sim, ownId, targetId, enemyInput, others, out, lag) };
    }
    return out;
  }

  private notePreInputs(ownId: number): void {
    try {
      const tees = this.world.allTees();

      const infos = this.client?.SnapshotUnpacker?.AllObjClientInfo;
      const inGame = Array.isArray(infos) ? new Set(infos.map((c) => c.id)) : undefined;
      this.preInputs.noteSnapshot(this.world.tick, ownId, tees, inGame);
      this.preInputs.settle(this.world.tick, tees);
      const now = Date.now();
      if (now - this.preInputLogMs >= 10_000) {
        this.preInputLogMs = now;
        if (this.preInputs.stats.received > 0) this.log(this.preInputs.line(this.preInputOn));
      }
    } catch {

    }
  }

  private wbBand(self: TeeState): { x0: number; y0: number; x1: number; y1: number } | null {
    const def = this.wbHolding();
    const side = this.wbChooser.side;
    if (def === null || side === null || !inWbHall(def, side, Math.trunc(self.pos.x / 32), Math.trunc(self.pos.y / 32))) return null;
    const sd = sideDef(def, side);
    const foot = sd.crossing.exit[sd.crossing.exit.length - 1];
    const top = sd.zone[0];
    return { x0: (foot.x0 - 1) * 32, x1: (foot.x1 + 2) * 32, y0: (top.y0 + 1) * 32, y1: (top.y1 - 2) * 32 };
  }

  private readonly adaptive = new AdaptiveSearch();
  private readonly adaptedOver = new WeakMap<object, Map<number, Partial<PlannerConfig>>>();
  private readonly adaptedNull = new Map<number, Partial<PlannerConfig>>();

  private adaptNatural = 0;
  private adaptFloor = ADAPT_FLOOR;

  private hallPlanNow = false;
  private naturalPopulation(over: Partial<PlannerConfig> | null): number {
    return over?.population ?? this.cfg.plannerCfg?.population ?? PLANNER_DEFAULTS.population;
  }
  private adaptiveOverrides(over: Partial<PlannerConfig> | null): Partial<PlannerConfig> | null {
    if (!this.adaptiveSearch) return over;
    const natural = (this.adaptNatural = this.naturalPopulation(over));
    const floor = (this.adaptFloor = this.hallPlanNow ? Math.min(natural, PLANNER_DEFAULTS.population) : ADAPT_FLOOR);
    const pop = this.adaptive.population(natural, floor);
    if (pop >= natural) return over;
    let byPop: Map<number, Partial<PlannerConfig>> | undefined;
    if (over === null) byPop = this.adaptedNull;
    else {
      byPop = this.adaptedOver.get(over);
      if (byPop === undefined) this.adaptedOver.set(over, (byPop = new Map()));
    }
    let made = byPop.get(pop);
    if (made === undefined) byPop.set(pop, (made = { ...over, population: pop }));
    return made;
  }

  private noteAdaptive(planner: Planner): void {
    if (!this.adaptiveSearch) return;
    const info = planner.lastInfo;
    if (!info.searched || info.searchMs === undefined) return;
    const step = this.adaptive.note(info.searchMs, planner.budget.budgetMs, this.adaptNatural, this.adaptFloor);
    if (step !== null) {
      this.emit("event", t("Поиск по замерам: p90 {p90} мс при бюджете {budget} мс, популяция {from} -> {to}", { p90: step.p90.toFixed(0), budget: step.budgetMs, from: step.from, to: step.to }));
    }
  }

  private humanlikePlanOverrides(over: Partial<PlannerConfig> | null): Partial<PlannerConfig> | null {
    if (this.cfg.humanlike !== false) return over;
    if (over === null) return AIM_SWITCHES_OFF;
    let off = aimSwitchesOff.get(over);
    if (off === undefined) {
      off = { ...over, ...AIM_SWITCHES_OFF };
      aimSwitchesOff.set(over, off);
    }
    return off;
  }

  private wbPlanOverrides(self: TeeState): Partial<PlannerConfig> | null {
    this.hallPlanNow = false;
    if (this.duelNow()) return DUEL_PLAN_OVERRIDES;
    const def = this.wbHolding();
    const side = this.wbChooser.side;
    if (def === null || side === null || !inWbHall(def, side, Math.trunc(self.pos.x / 32), Math.trunc(self.pos.y / 32))) {
      return this.duelMode !== "off" && this.duelForSince >= 0 ? AIM_SWITCHES_OFF_DUEL_PENDING : null;
    }

    const strong = this.strong && (this.cfg.plannerCfg?.population ?? PLANNER_DEFAULTS.population) < STRONG_WB.population;
    const hall = WB_GUARD_PLANS !== null && this.wbGuardFor(def) && !this.wbLowerRole(self.id, def, side) ? WB_GUARD_PLANS[strong ? "strong" : "plain"][side] : strong ? WB_PLAN_STRONG : WB_PLAN_OVERRIDES;
    const gated = this.hallRopeGate ? withHallGate(hall) : hall;
    this.hallPlanNow = true;
    const held = this.wbTurnHoldOn ? withTurnHold(gated) : gated;
    return this.lagUnsure() ? withLateGuard(held) : held;
  }

  private ropeCatches(self: TeeState, input: PlayerInput, tees: readonly TeeState[], before?: TeeState): boolean {
    const n = Math.hypot(input.targetX, input.targetY);
    if (n === 0) return false;
    const dir = { x: input.targetX / n, y: input.targetY / n };
    const L = TUNING.hookLength;
    const hit = this.world.collision.intersectLineHook(self.pos, { x: self.pos.x + dir.x * L, y: self.pos.y + dir.y * L });
    let stop = hit.collision !== 0 ? vdistance(self.pos, hit.outPos) : L;
    if (before !== undefined && before.alive) stop = Math.min(stop, ropeCatchAlong(self.pos, dir, before.pos));
    return tees.some((t) => t.id !== self.id && t.alive && ropeCatchAlong(self.pos, dir, t.pos) < stop);
  }

  private planningSelf(self: TeeState): TeeState {
    return this.hands !== null && self.activeWeapon === WEAPON_GUN && this.hands.settling(this.world.tick) ? { ...self, activeWeapon: WEAPON_HAMMER } : self;
  }

  private wishHands(client: TwClient, weapon: number): void {
    if (weapon !== 0) {
      if (!this.handsWished) client.movement.WantedWeapon(weapon);
      this.handsWished = true;
    } else if (this.handsWished) {
      client.movement.WantedWeapon(WEAPON_HAMMER + 1);
      this.handsWished = false;
    }
  }

  private noteFirePress(): void {
    this.firePresses.unshift(this.world.tick);
    if (this.firePresses.length > FIRE_PRESSES_KEEP) this.firePresses.length = FIRE_PRESSES_KEEP;
  }

  private handsStep(input: PlayerInput, producer: CursorProducer, aimX: number, aimY: number, prevFire = this.prevInput.fire): HandsOut {
    const none: HandsOut = { weapon: 0, press: false };
    if (this.cfg.humanlike === false || this.ownId < 0) return none;
    const self = this.world.getTee(this.ownId);
    if (self === undefined) return none;
    const tick = this.world.tick;
    const lag = this.lagTicks();
    const hands = (this.hands ??= new HumanHands((this.cfg.humanlikeSeed ?? (Date.now() ^ (this.cfg.name.length * 40503))) ^ 0x68616e64));
    const others = this.world
      .allTees()
      .filter((t) => t.id !== self.id && t.alive)
      .map((t) => ({ x: t.pos.x, y: t.pos.y, vx: t.vel.x, vy: t.vel.y }));
    const h = this.cursorHint;
    const keyIn = producer === "planner" && h !== null && h.keyAt >= 0 ? h.keyAt - (tick - h.keyTick) : null;
    const collision = this.world.collision;
    const spotsOf = this.spotsOf(collision);

    const gate = spotsOf.spots.length === 0 ? others : [...others, ...spotsOf.spots];
    return hands.step({
      tick,
      lag,
      duel: this.duelNow(),
      producer,
      self: {
        alive: self.alive,
        frozen: self.frozen,
        hookState: self.hookState,
        hookedPlayer: self.hookedPlayer,
        activeWeapon: self.activeWeapon,
        flags: self.ddnetFlags,
        x: self.pos.x,
        y: self.pos.y,
        vx: self.vel.x,
        vy: self.vel.y,
        sinceAttack: self.sinceAttack ?? 1e9,
      },
      others: gate,
      teleIns: spotsOf.teleIns,
      planned: { fire: input.fire, hook: input.hook, wantedWeapon: input.wantedWeapon },
      prevFire,
      keyIn,

      rayClear: () =>
        bulletLineClear(
          { x: self.pos.x, y: self.pos.y, vx: self.vel.x, vy: self.vel.y },
          aimX,
          aimY,
          others,
          (a, b) => {
            const hit = collision.intersectLine(a, b);
            return hit.collision !== 0 ? hit.outPos : null;
          },
          lag + 1,
        ),
    });
  }

  private spotsOf(collision: Collision): { spots: readonly HandsOther[]; teleIns: readonly HandsPoint[]; teleTiles: ReadonlySet<number> } {
    if (this.handsSpotsOf?.collision !== collision) {
      const teleIns = handsTeleIns(collision);
      const teleTiles = new Set(teleIns.map((p) => Math.floor(p.y / 32) * collision.width + Math.floor(p.x / 32)));
      this.handsSpotsOf = { collision, spots: handsSpots(collision), teleIns, teleTiles };
    }
    return this.handsSpotsOf;
  }

  private wireInput(input: PlayerInput, producer: CursorProducer, replaced: boolean): PlayerInput {
    if (this.cfg.humanlike === false) return input;
    const self = this.ownId >= 0 ? this.world.getTee(this.ownId) : undefined;
    const planner = producer === "planner";
    const foe = planner && this.targetId >= 0 ? this.world.getTee(this.targetId) : undefined;
    const proof = this.aimProof;
    const cursor = (this.cursor ??= new HumanCursor(this.cfg.humanlikeSeed ?? (Date.now() ^ (this.cfg.name.length * 2654435761)) >>> 0));
    const shape = cursor.shape(input, {
      tick: this.world.tick,
      lag: this.lagTicks(),
      producer,
      replaced,

      tee: self === undefined ? null : cursorTee(this.planningSelf(self)),
      enemy: foe === undefined ? null : { x: foe.pos.x, y: foe.pos.y, alive: foe.alive, hooked: self !== undefined && self.hookedPlayer === foe.id },
      hint: planner ? this.cursorHint : null,

      free: planner && proof !== null && proof.tick === this.world.tick && proof.input === input ? proof.free : null,

      prevHook: this.prevInput.hook,
    });
    this.lastWire = { x: shape.x, y: shape.y, planned: { targetX: input.targetX, targetY: input.targetY }, shape };
    return shape.pinned ? input : { ...input, targetX: shape.x, targetY: shape.y };
  }

  private applyInput(client: TwClient, input: PlayerInput, activeWeapon: number, producer: CursorProducer = "other", replaced = false): void {
    const mv = client.movement;
    if (input.direction < 0) mv.RunLeft();
    else if (input.direction > 0) mv.RunRight();
    else mv.RunStop();

    mv.Jump(input.jump !== 0);

    if (input.hook !== 0 && this.prevInput.hook === 0) this.stats.hooksFired++;
    mv.Hook(input.hook !== 0);

    const wire = this.duoLiteral || this.firesTape ? input : this.wireInput(input, producer, replaced);
    mv.SetAim(wire.targetX, wire.targetY);

    this.noteAim(wire);

    mv.FlagScoreboard?.(this.world.tick % 50 < 2);

    const hands: HandsOut = this.duoLiteral || this.firesTape ? { weapon: 0, press: false } : this.handsStep(input, producer, wire.targetX, wire.targetY);

    mv.WantedWeapon(hands.weapon !== 0 ? hands.weapon : input.wantedWeapon === 0 && !this.firesTape ? WEAPON_HAMMER + 1 : input.wantedWeapon);
    this.handsWished = hands.weapon !== 0;

    if (this.firesTape && ((input.fire - this.prevInput.fire) & 63) === 3 && (input.fire & 1) === 0) {

      const n = client.input.m_Fire & 1 ? 3 : 2;
      for (let i = 0; i < n; i++) mv.Fire();
    } else if (firePressed(this.prevInput, input)) {
      this.noteFirePress();
      if (client.input.m_Fire & 1) mv.Fire();
      mv.Fire();
      if (activeWeapon === WEAPON_HAMMER) this.stats.hammerFires++;
    } else if ((input.fire & 1) === 0 && client.input.m_Fire & 1) {
      mv.Fire();
    }
    if (hands.press) {
      if (client.input.m_Fire & 1) mv.Fire();
      mv.Fire();
      this.noteFirePress();
    }

    try {
      this.flushInput(client);
    } catch {

    }

    this.prevInput = { ...input };

    this.recordSent(input);
  }

  private recordSent(input: PlayerInput): void {
    this.sent.push({ tick: this.world.tick, input: { ...input } });
    if (this.sent.length > 16) this.sent.shift();

    if (input.hook !== 0 && this.lastSentHook === 0) {
      this.hookPresses.unshift(this.world.tick);
      if (this.hookPresses.length > FIRE_PRESSES_KEEP) this.hookPresses.length = FIRE_PRESSES_KEEP;
    }
    this.lastSentHook = input.hook;
  }

  private inFlightInputs(tick: number, lag: number): { held: PlayerInput; inFlight: PlayerInput[] } {
    const at = (k: number): PlayerInput => {
      let pick: PlayerInput | undefined;
      for (const d of this.sent) if (d.tick <= tick + k - lag - 1) pick = d.input;
      return pick ?? this.prevInput;
    };
    const inFlight: PlayerInput[] = [];
    for (let k = 1; k <= lag; k++) inFlight.push(at(k));
    return { held: at(0), inFlight };
  }

  private wander(client: TwClient, self: TeeState, anchorX?: number, lookAt?: Vec2, still = false): void {
    if (!this.collisionReady || !this.acting) {
      this.idle();
      return;
    }
    const mv = client.movement;
    const tick = this.world.tick;
    if (tick >= this.wanderUntilTick) {

      this.wanderDir = this.wanderRng.nextFloat() < 0.22 ? 0 : this.wanderRng.nextFloat() < 0.5 ? -1 : 1;
      this.wanderUntilTick = tick + 25 + Math.floor(this.wanderRng.nextFloat() * 175);
      this.wanderLook = this.wanderRng.nextFloat() * 2 - 1;
      this.wanderAim = this.wanderLook * Math.PI;
    }
    if (lookAt !== undefined) this.wanderAim = Math.atan2(lookAt.y - self.pos.y, lookAt.x - self.pos.x) + this.wanderLook * 0.2;

    const col = this.world.collision;
    if (still && anchorX !== undefined) {
      const off = anchorX - self.pos.x;

      const grounded = col !== undefined && (col.isSolid(self.pos.x + 14, self.pos.y + 19) || col.isSolid(self.pos.x - 14, self.pos.y + 19));
      if (this.wbStillSettleOn && grounded) {
        const flight = this.inFlightInputs(tick, this.lagTicks()).inFlight.map((i) => i.direction);
        this.wanderDir = settleDir(self.pos.x, self.vel.x, flight, anchorX);
      } else this.wanderDir = Math.abs(off) > STILL_DEAD_PX ? Math.sign(off) : 0;
    } else if (anchorX !== undefined && this.wanderDir !== 0 && Math.abs(self.pos.x - anchorX) > 48 && Math.sign(anchorX - self.pos.x) !== this.wanderDir) {
      this.wanderDir = -this.wanderDir;
      this.wanderUntilTick = tick + 40;
    }

    const ahead = { x: self.pos.x + this.wanderDir * 40, y: self.pos.y };
    if (this.wanderDir !== 0 && col !== undefined) {
      const far = Math.max(40, this.wanderBrakePx(Math.max(0, self.vel.x * this.wanderDir)));
      const farX = self.pos.x + this.wanderDir * far;
      const blocked = col.isSolid(ahead.x, ahead.y) || col.isAnyFreeze(ahead.x, ahead.y) || col.isDeath(ahead.x, ahead.y)
        || (far > 40 && hazardWithinPx(col, self.pos.x, self.pos.y, this.wanderDir, far));
      const drop = !col.isSolid(ahead.x, self.pos.y + 40) && !col.isSolid(ahead.x, self.pos.y + 80);
      const fallTiles = this.wanderDeepDropOn ? WANDER_DEEP_DROP_TILES : 6;
      const hazardBelow = wanderHazardBelow(col, ahead.x, self.pos.y, fallTiles) || (far > 40 && wanderHazardBelow(col, farX, self.pos.y, fallTiles));

      const teleTiles = this.spotsOf(col).teleTiles;
      if (blocked || hazardBelow || (drop && (still || this.wanderRng.nextFloat() < 0.7)) || wanderTeleAhead(col, teleTiles, self.pos.x, self.pos.y, this.wanderDir, far)) {

        const back = -this.wanderDir;
        this.wanderDir = still || wanderTeleAhead(col, teleTiles, self.pos.x, self.pos.y, back, Math.max(40, this.wanderBrakePx(Math.max(0, self.vel.x * back)))) ? 0 : back;
        this.wanderUntilTick = tick + 40;
      }
    }

    if (col !== undefined && Math.abs(self.vel.x) > 0.5) {
      const going = Math.sign(self.vel.x);
      if (hazardWithinPx(col, self.pos.x, self.pos.y, going, this.wanderBrakePx(Math.abs(self.vel.x)))) {

        const grounded = col.isSolid(self.pos.x + 14, self.pos.y + 19) || col.isSolid(self.pos.x - 14, self.pos.y + 19);
        if (grounded) this.wanderDir = 0;
        else if (!this.wanderDeepDropOn) this.wanderDir = -going;
        else {

          const reverses = this.wanderAirBrake !== 0 && -going !== this.wanderAirBrake && tick - this.wanderAirBrakeTick < WANDER_AIR_BRAKE_HOLD_TICKS;
          this.wanderDir = reverses ? 0 : -going;
          if (!reverses) {
            this.wanderAirBrake = -going;
            this.wanderAirBrakeTick = tick;
          }
        }
        this.wanderUntilTick = tick + 25;
      }
    }

    if (this.wanderDir < 0) mv.RunLeft();
    else if (this.wanderDir > 0) mv.RunRight();
    else mv.RunStop();

    const teleIns = col === undefined ? [] : this.spotsOf(col).teleIns;
    const teleNear = teleWithin(teleIns, self.pos.x, self.pos.y, WANDER_TELE_REACH_PX);
    const teleAbove = teleNear && teleWithin(teleIns, self.pos.x, self.pos.y, WANDER_TELE_REACH_PX, WANDER_TELE_BELOW_PX);
    if (anchorX === undefined && tick >= this.wanderJumpUntilTick && this.wanderRng.nextFloat() < 0.03) {
      const until = tick + 3 + Math.floor(this.wanderRng.nextFloat() * 8);
      if (!teleAbove) this.wanderJumpUntilTick = until;
    }
    if (anchorX === undefined && tick >= this.wanderHookUntilTick && this.wanderRng.nextFloat() < 0.02) {
      const until = tick + 15 + Math.floor(this.wanderRng.nextFloat() * 35);
      if (!teleNear) {
        this.wanderHookUntilTick = until;
        this.wanderHookByGuard = false;
      }
    }
    let jump = tick < this.wanderJumpUntilTick;
    let hook = tick < this.wanderHookUntilTick;

    const want = { ...this.prevInput, direction: this.wanderDir, jump: jump ? 1 : 0, hook: hook ? 1 : 0 };
    const safe = this.guard(self, want);
    const guarded = safe !== want;
    if (guarded) {
      this.wanderDir = safe.direction;
      jump = safe.jump !== 0;
      hook = safe.hook !== 0;

      if (hook) {
        this.wanderHookUntilTick = Math.max(this.wanderHookUntilTick, tick + 20);
        this.wanderAim = Math.atan2(safe.targetY, safe.targetX);
        this.wanderHookByGuard = true;
      }
      if (this.wanderDir < 0) mv.RunLeft();
      else if (this.wanderDir > 0) mv.RunRight();
      else mv.RunStop();
      this.wanderUntilTick = tick + 25;
    }

    const cur = Math.atan2(this.prevInput.targetY, this.prevInput.targetX);
    let d = this.wanderAim - cur;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    const step = Math.max(-0.12, Math.min(0.12, d));
    const a = cur + step;
    const tx = guarded && hook ? safe.targetX : Math.round(Math.cos(a) * 300);
    const ty = guarded && hook ? safe.targetY : Math.round(Math.sin(a) * 300);

    if (hook && !guarded && ((teleNear && !this.wanderHookByGuard) || self.hookedPlayer >= 0 || (self.hookState === HOOK_IDLE && this.ropeCatches(self, { ...this.prevInput, targetX: tx, targetY: ty }, this.world.allTees())))) {
      hook = false;
      this.wanderHookUntilTick = tick;
    }
    if (!hook) this.wanderHookByGuard = false;
    mv.Jump(jump);
    mv.Hook(hook);
    if (client.input.m_Fire & 1) mv.Fire();

    const fireOut = this.prevInput.fire + (this.prevInput.fire & 1);
    const wire = this.cfg.humanlike === false ? null : this.wireInput({ ...this.prevInput, direction: this.wanderDir, jump: jump ? 1 : 0, hook: hook ? 1 : 0, fire: fireOut, targetX: tx, targetY: ty }, "wander", guarded);
    mv.SetAim(wire === null ? tx : wire.targetX, wire === null ? ty : wire.targetY);

    if (wire !== null) {
      const hands = this.handsStep({ ...this.prevInput, fire: fireOut, hook: hook ? 1 : 0 }, "wander", wire.targetX, wire.targetY, fireOut);
      this.wishHands(client, hands.weapon);
      if (hands.press) {
        mv.Fire();
        this.noteFirePress();
      }
    } else this.wishHands(client, 0);
    this.prevInput.targetX = tx === 0 && ty === 0 ? 300 : tx;
    this.prevInput.targetY = ty;
    this.prevInput.direction = this.wanderDir;
    this.prevInput.jump = jump ? 1 : 0;
    this.prevInput.hook = hook ? 1 : 0;
    this.noteAim(wire ?? this.prevInput);
    this.recordSent(this.prevInput);
    this.flushInput(client);
  }

  private flushInput(client: TwClient): void {

    if (this.timing !== null) this.timing.sendDecision(this.goresSendTick ?? this.world.tick, this.timing.logging ? this.lagTicks() : null, this.goresSendTick !== null);
    else client.sendInput();
  }

  private wanderBrakePx(speed: number): number {
    return 24 + speed * (this.lagTicks() + WALK_BRAKE_TICKS + LAG_MARGIN_TICKS);
  }

  private serverPauseStep(snap: TwSnapshotUnpacker, ownId: number): boolean {

    const info = snap.getObjPlayerInfo(ownId);
    const paused = info !== undefined && info.team !== -1 && this.world.notPlaying(ownId);
    const tick = this.world.tick;
    if (paused !== this.serverPaused) {
      this.serverPaused = paused;
      if (paused) {
        this.pausedAtTick = tick;
        this.emit("event", t("сервер поставил на паузу (/pause или /spec): ждёт, пока она кончится"));
      } else {
        const gap = Math.max(0, tick - this.pausedAtTick);
        this.emit("event", t("пауза сервера кончилась: снова играет"));
        this.wasAlive = false;
        this.lastPos = null;
        this.wasFrozen = false;
        this.stuckAnchor = null;
        this.stuckAnchorTick = tick;
        this.stuckAnchorMs = Date.now();
        this.frozenSince = -1;
        this.travelSinceTick = -1000;
        this.dullSinceTick = -1;
        this.idleSinceTick = -1;
        this.rescueWalkTick = -Infinity;
        this.rescueHammerSince = -1;
        this.rescuePullSince = -1;

        if (this.wbFoe !== null) this.wbFoe.lostSinceTick = -1;

        this.stuck = null;
        this.helpSeen = null;
        this.targetId = -1;
        if (this.trek !== null) {
          this.trek.since += gap;
          this.trek.bestTick = tick;
        }
        const f = this.follow;
        if (f !== null) {
          f.startTick += gap;
          f.routedTick = f.seenTick = f.bestTick = tick;
          if (f.blockedAt >= 0) f.blockedAt = tick;
        }
      }
    }
    if (!paused) return false;

    this.killFb.cancelPending();
    this.lastPos = null;
    this.idle();
    return true;
  }

  private idle(): void {
    const client = this.client;
    if (!client) return;
    const mv = client.movement;
    mv.RunStop();
    mv.Jump(false);
    mv.Hook(false);
    if (client.input.m_Fire & 1) mv.Fire();

    this.hands?.interrupt(this.world.tick);
    this.wishHands(client, 0);
    this.prevInput.direction = 0;
    this.prevInput.jump = 0;
    this.prevInput.hook = 0;

    this.recordSent(this.prevInput);
    if (this.timing?.on === true) this.flushInput(client);
  }

  private trackTravel(pos: Vec2): void {
    if (!this.travel.start) this.travel.start = { ...pos };
    if (this.lastPos) this.travel.distance += vdistance(this.lastPos, pos);
    this.lastPos = { ...pos };
    this.travel.end = this.lastPos;
  }

  private maybeLogStatus(self: { pos: Vec2; vel: Vec2; activeWeapon: number; frozen: boolean }): void {
    if (!this.cfg.verbose) return;
    const now = Date.now();
    if (now - this.lastStatusMs < STATUS_INTERVAL_MS) return;
    this.lastStatusMs = now;
    this.log(
      `status: tick=${this.world.tick} id=${this.ownId} pos=(${self.pos.x}, ${self.pos.y}) vel=(${self.vel.x.toFixed(2)}, ${self.vel.y.toFixed(2)}) weapon=${self.activeWeapon} frozen=${self.frozen} target=${this.targetId} travelled=${this.travel.distance.toFixed(0)}px ${this.statsLine()}`,
    );
  }
}
