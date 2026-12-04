import type { Collision } from "../core/collision.ts";
import { clockworkFull, setClockworkFull } from "../core/clockwork.ts";
import { BOT_RACE_COURSE_FLAGS, BOT_RACE_COURSE_MODE, raceCourseOf } from "./raceCourse.ts";
import type { CourseFlags, RaceCourse } from "./raceCourse.ts";
import { hasTimeCps, soloCourseFlags } from "./soloAuto.ts";

export type SoloRaceCourse = { made: RaceCourse; flags: Partial<CourseFlags>; said: string[] };

export function soloRaceCourse(col: Collision, opts: { mode?: "strict" | "fallback"; flags?: Partial<CourseFlags> } = {}): SoloRaceCourse | { why: string } {
  const mode = opts.mode ?? BOT_RACE_COURSE_MODE;
  const given = opts.flags ?? {};

  const build = (flags: Partial<CourseFlags>): RaceCourse | { why: string } => {
    const r = raceCourseOf(col, mode, { flags: { ...BOT_RACE_COURSE_FLAGS, ...flags } });
    return "why" in r ? r : { course: r.course, kinds: r.kinds };
  };
  const was = clockworkFull;
  setClockworkFull(false);
  try {
    const first = build(given);
    if ("why" in first) return first;
    const shaped = soloCourseFlags(col, given, build, first);
    return { made: shaped.source ?? first, flags: shaped.flags, said: shaped.said };
  } finally {
    setClockworkFull(was);
  }
}

export function soloCourseBuilds(col: Collision): number {
  const shapers = (col.hasDoors ? 1 : 0) + (hasTimeCps(col) ? 1 : 0);
  return 1 + shapers + (shapers === 2 ? 1 : 0);
}
