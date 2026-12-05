import type { Collision } from "../core/collision.ts";
import { clockworkFull, setClockworkFull } from "../core/clockwork.ts";
import { recipeOf } from "./goresMap.ts";
import type { CourseRecipe } from "./goresMap.ts";
import { BOT_RACE_COURSE_FLAGS, BOT_RACE_COURSE_MODE, raceCourseOf } from "./raceCourse.ts";
import type { CourseFlags, RaceCourse } from "./raceCourse.ts";
import { hasTimeCps, soloCourseFlags } from "./soloAuto.ts";

export type SoloRaceCourse = { made: RaceCourse; flags: Partial<CourseFlags>; said: string[] };

export const FIRST_EXIT_REFUSED = "the first exit is a diagnosis switch: not sound on a live server";

export function soloRaceCourse(col: Collision, opts: { mode?: "strict" | "fallback"; flags?: Partial<CourseFlags> & Pick<CourseRecipe, "mode" | "clockOut">; whole?: boolean } = {}): SoloRaceCourse | { why: string } {
  const { mode: recipeMode, clockOut: _clockOut, ...given } = opts.flags ?? {};
  const mode = opts.mode ?? recipeMode ?? BOT_RACE_COURSE_MODE;

  if (given.firstExit === true || given.firstExitLast === true) return { why: FIRST_EXIT_REFUSED };

  const build = (flags: Partial<CourseFlags>): RaceCourse | { why: string } => {
    const r = raceCourseOf(col, mode, { flags: { ...BOT_RACE_COURSE_FLAGS, ...flags } });
    return "why" in r ? r : { course: r.course, kinds: r.kinds };
  };
  const was = clockworkFull;
  setClockworkFull(false);
  try {
    const first = build(given);
    if ("why" in first) return first;
    const shaped = opts.whole === true ? { flags: { ...given }, source: null, said: ["a stored route's whole recipe: no shaper tried"] } : soloCourseFlags(col, given, build, first);
    const made = shaped.source ?? first;

    const inEffect: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(BOT_RACE_COURSE_FLAGS)) inEffect[k] = (given as Record<string, unknown>)[k] ?? v;
    const recipe = mode === BOT_RACE_COURSE_MODE || mode === recipeMode ? recipeOf({ ...shaped.flags, ...inEffect, mode, clockOut: true }, col.width * col.height) : null;
    return { made: recipe !== null && "recipe" in recipe ? { course: { ...made.course, recipe: recipe.recipe }, kinds: made.kinds } : made, flags: shaped.flags, said: shaped.said };
  } finally {
    setClockworkFull(was);
  }
}

export function soloCourseBuilds(col: Collision): number {
  const shapers = (col.hasDoors ? 1 : 0) + (hasTimeCps(col) ? 1 : 0);
  return 1 + shapers + (shapers === 2 ? 1 : 0);
}
