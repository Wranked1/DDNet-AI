type Say = (s: string, p?: Record<string, unknown>) => string;

export type SolveActivity = "prepare" | "search" | "retry" | "back" | "recut";

export type SolveProgress = {

  phase: "search" | "polish";
  activity: SolveActivity;

  percent?: number;

  section: number;
  sections: number;

  pass?: number;
  passes?: number;

  elapsedMs: number;

  etaMs?: number;

  beat: number;

  paused: boolean;

  silentMs?: number;

  long?: boolean;

  offline?: boolean;

  rung?: string;
};

export const SILENT_AFTER_MS = 60_000;

export const PREPARE_SILENT_AFTER_MS = 600_000;

export const ETA_MIN_ACTIVE_MS = 60_000;
export const ETA_MIN_POINTS = 4;
export const ETA_MIN_GAIN = 5;
export const ETA_MAX_MS = 3 * 3_600_000;

export const ETA_RECENT_MIN_MS = 60_000;

export function percentOf(reach: number, pathEnd: number): number | undefined {
  if (!Number.isFinite(pathEnd) || pathEnd <= 0 || !Number.isFinite(reach)) return undefined;
  return Math.max(0, Math.min(100, (100 * Math.max(0, reach)) / pathEnd));
}

export class GainLog {
  private ts: number[] = [];
  private ps: number[] = [];

  reset(): void {
    this.ts = [];
    this.ps = [];
  }

  get started(): boolean {
    return this.ts.length > 0;
  }

  note(t: number, percent: number): void {
    const n = this.ps.length;
    if (n > 0 && percent <= this.ps[n - 1]) return;
    this.ts.push(t);
    this.ps.push(percent);
  }

  eta(now: number): number | undefined {
    const n = this.ps.length;
    if (n < ETA_MIN_POINTS) return undefined;
    const t0 = this.ts[0];
    const p0 = this.ps[0];
    const p = this.ps[n - 1];
    const ran = now - t0;
    if (ran < ETA_MIN_ACTIVE_MS || p - p0 < ETA_MIN_GAIN || p >= 100) return undefined;
    const whole = (ran * (100 - p)) / (p - p0);
    const from = now - Math.max(ETA_RECENT_MIN_MS, ran / 3);

    let i = 0;
    while (i + 1 < n && this.ts[i + 1] <= from) i++;
    const pw = i + 1 < n && this.ts[i] < from ? this.ps[i] + ((this.ps[i + 1] - this.ps[i]) * (from - this.ts[i])) / (this.ts[i + 1] - this.ts[i]) : this.ps[i];
    if (p - pw <= 0) return undefined;
    const recent = ((now - Math.max(from, t0)) * (100 - p)) / (p - pw);
    const eta = Math.max(whole, recent);
    return eta <= ETA_MAX_MS ? eta : undefined;
  }
}

export function silentOf(sinceLifeMs: number, paused: boolean, heard: boolean): number | undefined {
  if (paused) return undefined;
  return sinceLifeMs >= (heard ? SILENT_AFTER_MS : PREPARE_SILENT_AFTER_MS) ? sinceLifeMs : undefined;
}

export function activityOf(note: string): SolveActivity {

  if (note.startsWith("ladder: ")) return "search";
  if (/re-cutting|giving up this cut/.test(note)) return "recut";
  if (/backing up|given up/.test(note)) return "back";
  if (/searching again|look-back|looking back|explore|carry|no program|lead nowhere|no way on/.test(note)) return "retry";
  return "search";
}

export function durationOf(ms: number, t: Say): string {
  if (ms < 60_000) return t("меньше минуты");
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return t("{m} мин", { m: min });
  const five = Math.round(min / 5) * 5;
  const h = Math.floor(five / 60);
  const m = five % 60;
  return m === 0 ? t("{h} ч", { h }) : t("{h} ч {m} мин", { h, m });
}

export const TEXT_SPIN: readonly string[] = ["|", "/", "-", "\\"];

export function drawSolveLine(p: SolveProgress, t: Say, spin: readonly string[]): string {

  const clock = (ms: number): string => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  };
  const pct = p.percent === undefined ? "" : `${Math.floor(p.percent)}%`;
  if (p.silentMs !== undefined) {

    const quiet = t("{m} мин", { m: Math.floor(p.silentMs / 60_000) });
    return `${t("поиск маршрута не подаёт признаков жизни уже {t}: похоже, завис", { t: quiet })}${pct === "" ? "" : ` (${pct})`}`;
  }
  const parts = [p.phase === "polish" ? t("ищу маршрут быстрее уже {t}", { t: clock(p.elapsedMs) }) : t("ищу маршрут уже {t}", { t: clock(p.elapsedMs) })];
  if (p.phase === "polish" && p.pass !== undefined && p.passes !== undefined) parts.push(t("проход {k} из {n}", { k: p.pass, n: p.passes }));
  if (pct !== "") parts.push(pct);
  const known = p.section > 0 && p.sections > 0;
  if (p.activity === "prepare") parts.push(t("готовлю трассу"));
  else if (p.activity === "recut") parts.push(t("режу трассу на участки по-другому"));
  else if (p.activity === "back" && known) parts.push(t("тупик, отступаю к участку {n}", { n: p.section }));
  else if (p.activity === "retry" && known) parts.push(t("участок {n} из {m}: ищу тщательнее", { n: p.section, m: p.sections }));
  else if (known) parts.push(t("участок {n} из {m}", { n: p.section, m: p.sections }));

  const rung =
    p.rung === "plain" ? t("обычный поиск")
    : p.rung === "explore" ? t("разведка")
    : p.rung === "look2" ? t("разведка на два участка вперёд и назад")
    : p.rung === "fly" ? t("разведка с разгонами и раскачкой на крюке")
    : p.rung === "carry" ? t("разведка с удержанием крюка и разбегом")
    : p.rung === "far" ? t("дальняя разведка")
    : p.rung === "short" ? t("дальняя разведка с короткими перелётами")
    : "";
  if (rung !== "" && p.phase === "search") parts.push(t("способ: {r}", { r: rung }));
  if (p.etaMs !== undefined) parts.push(t("осталось около {t}", { t: durationOf(p.etaMs, t) }));
  if (p.long === true) parts.push(t("долго: эту карту бот может и не пройти"));

  const head = p.paused ? `${p.offline === true ? t("пауза, пока бот не в сети") : t("пауза, пока бот в бою")} ·` : p.activity === "prepare" ? "…" : spin[((p.beat % spin.length) + spin.length) % spin.length];
  return `${head} ${parts.join(" · ")}`;
}

export function solveLine(p: SolveProgress, t: Say, spin: readonly string[] = TEXT_SPIN): string {
  return drawSolveLine(p, t, spin);
}

export type SolveNews = { kind: "start" | "milestone" | "done"; percent?: number; etaMs?: number };

export const SOLVE_MILESTONES: readonly number[] = [25, 50, 75];

export const SOLVE_CHAT_START_MS = 60_000;
export const SOLVE_CHAT_GAP_MS = 60_000;

export type SolveNewsOpts = { startMs: number; gapMs: number; start: boolean; done: boolean };

export const CHAT_NEWS: SolveNewsOpts = { startMs: SOLVE_CHAT_START_MS, gapMs: SOLVE_CHAT_GAP_MS, start: true, done: true };

export const LOG_NEWS: SolveNewsOpts = { startMs: 0, gapMs: 0, start: false, done: false };

export type SolveNewsInput = { key: string; state: string; complete: boolean; progress?: SolveProgress };

const milestoneAt = (percent: number | undefined): number => {
  let m = 0;
  if (percent === undefined) return 0;
  for (const x of SOLVE_MILESTONES) if (Math.floor(percent) >= x) m = x;
  return m;
};

export class SolveNewsTimer {
  private readonly opts: SolveNewsOpts;
  private key = "";
  private started = false;
  private said = 0;
  private doneSaid = false;
  private lastMs = -Infinity;
  private pending: { kind: SolveNews["kind"]; milestone: number } | null = null;

  constructor(opts: SolveNewsOpts) {
    this.opts = opts;
  }

  next(s: SolveNewsInput, now: number): SolveNews | null {
    if (s.key !== this.key) {
      this.key = s.key;
      this.started = false;
      this.said = 0;
      this.doneSaid = false;
    }
    this.pending = null;
    if (s.key === "" || now - this.lastMs < this.opts.gapMs) return null;
    const p = s.progress;
    if (s.state === "solving" && p !== undefined && p.phase === "search") {
      if (p.paused || p.silentMs !== undefined) return null;
      const eta = p.etaMs === undefined ? {} : { etaMs: p.etaMs };
      if (this.opts.start && !this.started) {
        if (p.elapsedMs < this.opts.startMs) return null;

        this.pending = { kind: "start", milestone: milestoneAt(p.percent) };
        return { kind: "start", ...eta };
      }
      const m = milestoneAt(p.percent);
      if (m <= this.said || p.percent === undefined) return null;
      this.pending = { kind: "milestone", milestone: m };
      return { kind: "milestone", percent: Math.floor(p.percent), ...eta };
    }
    if (this.opts.done && s.state === "done" && s.complete && this.started && !this.doneSaid && s.progress?.paused !== true) {
      this.pending = { kind: "done", milestone: 0 };
      return { kind: "done" };
    }
    return null;
  }

  forgo(): void {
    this.doneSaid = true;
  }

  sent(now: number): void {
    const p = this.pending;
    this.pending = null;
    if (p === null) return;
    this.lastMs = now;
    if (p.kind === "start") this.started = true;
    if (p.kind === "done") this.doneSaid = true;
    this.said = Math.max(this.said, p.milestone);
  }
}

function chatDuration(ms: number): string {
  if (ms < 60_000) return "under a minute";
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `${min} min`;
  const five = Math.round(min / 5) * 5;
  return five % 60 === 0 ? `${five / 60} h` : `${Math.floor(five / 60)} h ${five % 60} min`;
}

export function chatLineOf(n: SolveNews): string {
  const left = n.etaMs === undefined ? "" : `, about ${chatDuration(n.etaMs)} left`;
  if (n.kind === "start") return `Working out a route for this map${left}`;
  if (n.kind === "done") return "Route found";
  return `Route search: ${n.percent ?? 0}%${left}`;
}

export function eventLineOf(n: SolveNews, t: Say): string {
  if (n.kind !== "milestone") return "";
  return n.etaMs === undefined ? t("горес: поиск маршрута: {p}%", { p: n.percent ?? 0 }) : t("горес: поиск маршрута: {p}%, осталось около {t}", { p: n.percent ?? 0, t: durationOf(n.etaMs, t) });
}
