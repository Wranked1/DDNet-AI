import type { Collision } from "../core/collision.ts";
import type { Course } from "./goresCourse.ts";
import { GOALS_KEPT_SOLVER } from "./goresMap.ts";
import type { CourseSource, MapSolution, SolvedSection } from "./goresMap.ts";
import { prefixOnCourse } from "./goresSolver.ts";
import { raceSourceFrom } from "./raceCourse.ts";
import type { RaceCourse } from "./raceCourse.ts";
import { SoloTourPlan, soloTourRun } from "./soloAuto.ts";
import { soloRaceCourse } from "./soloCourse.ts";
import { SoloWalk } from "./soloWalk.ts";
import type { SoloWalkOpts } from "./soloWalk.ts";

export type SoloTourCourseOf = { course: Course; made: RaceCourse; source: CourseSource };

export type SoloTourWalksOpts = {

  resume: MapSolution | null;

  walk?: Omit<SoloWalkOpts, "resume" | "turn" | "local" | "cap">;

  plan?: { ticks?: number; scale?: number; laser?: boolean };

  build?: (touch: number[][]) => SoloTourCourseOf | { why: string };
  onWalk: (walk: SoloWalk) => void;
  onCourse: (to: SoloTourCourseOf, said: string, secs: SolvedSection[]) => void;

  onNone?: (wallAt: number, why: string) => void;
};

export function soloTourCourse(col: Collision, base: Course["recipe"], touch: number[][]): SoloTourCourseOf | { why: string } {
  const r = soloRaceCourse(col, { flags: { ...(base ?? {}), touch } });
  if ("why" in r) return r;
  const source = raceSourceFrom(col, r.made, GOALS_KEPT_SOLVER, true);
  return { course: source.course, made: r.made, source };
}

export function* soloTourWalks(col: Collision, first: SoloTourCourseOf, o: SoloTourWalksOpts): Generator<number, { sol: MapSolution; on: SoloTourCourseOf }, void> {
  const build = o.build ?? ((touch: number[][]) => soloTourCourse(col, first.course.recipe, touch));

  const touch0 = first.course.recipe?.touch ?? first.course.touch;
  const plan = new SoloTourPlan<SoloTourCourseOf>(col, build, {
    ...(touch0 !== undefined && touch0.length > 0 ? { touch: touch0, course: first.course } : {}),
    ...(o.plan ?? {}),
    ...(o.onNone !== undefined ? { onNone: o.onNone } : {}),
  });

  let simBase = 0;
  let on = first;
  const run = soloTourRun<SoloTourCourseOf, number>(
    plan,
    { source: first, resume: o.resume },
    function* (leg) {
      let resume = leg.resume;
      if (leg.source !== on) {
        on = leg.source;

        if (leg.prefix && resume !== null) {
          const kept = prefixOnCourse(col, on.source, resume).sections;
          resume = kept.length === 0 ? null : { ...resume, sections: kept, solvedPrefix: kept.length, complete: false };
        }
        o.onCourse(on, leg.tour !== null ? leg.tour.said : "the pickup tour did not pay within its budget: back on the course before it", resume === null ? [] : resume.sections.slice());
      }
      const base = simBase;
      const given = o.walk?.given;
      const walk: SoloWalk = new SoloWalk(col, leg.source.source, {
        ...(o.walk ?? {}),
        resume,
        ...(leg.prefix ? { given: { ...(given ?? {}), resumePrefix: true } } : {}),

        cap: (s: number): string => plan.over(base + s, walk.reach),
        turn: (wall, route, next) => plan.turn(leg.source.course, wall, route, next),
        local: (at, frozen) => plan.local(at, frozen),
      });
      o.onWalk(walk);
      const out = yield* walk.run();
      simBase = base + walk.sim;
      return out;
    },
    { sim: () => simBase },
  );
  let step = run.next();
  while (step.done !== true) {
    yield step.value;
    step = run.next();
  }
  return { sol: step.value.sol, on: step.value.source };
}
