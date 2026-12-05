import { parentPort, workerData } from "node:worker_threads";
import { readlinkSync } from "node:fs";
import { setPriority } from "node:os";
import { Collision } from "../core/collision.ts";
import type { CollisionSnapshot } from "../core/collision.ts";
import { setFloat32 } from "../core/float.ts";
import { courseOf } from "../plan/goresCourse.ts";
import { BOT_RACE_COURSE_FLAGS, BOT_RACE_COURSE_MODE, raceCourseOf } from "../plan/raceCourse.ts";
import type { RaceCourse } from "../plan/raceCourse.ts";
import { soloRaceCourse } from "../plan/soloCourse.ts";
import type { CourseRecipe, SourceKind } from "../plan/goresMap.ts";

export type RaceHint = { has: true; course: RaceCourse } | { has: false; why: string };

export type HintInit = { kind: SourceKind; snapshot: CollisionSnapshot; solo?: true; flags?: CourseRecipe; whole?: true };

const given = workerData as HintInit | CollisionSnapshot;
const init: HintInit = "kind" in given && "snapshot" in given ? given : { kind: "gores", snapshot: given as CollisionSnapshot };

try {
  const tid = Number(readlinkSync("/proc/thread-self").split("/").pop());
  if (Number.isInteger(tid) && tid > 0) setPriority(tid, 19);
} catch {

}

if (init.kind === "race") {
  let answer: RaceHint;
  try {

    setFloat32(true);
    const col = Collision.fromSnapshot(init.snapshot);
    if (init.solo === true) {
      const s = soloRaceCourse(col, init.flags === undefined ? {} : { flags: init.flags, whole: init.whole === true });
      answer = "why" in s ? { has: false, why: s.why } : { has: true, course: s.made };
    } else {
      const r = raceCourseOf(col, BOT_RACE_COURSE_MODE, { flags: BOT_RACE_COURSE_FLAGS });

      answer = "why" in r ? { has: false, why: r.why } : { has: true, course: { course: r.course, kinds: r.kinds } };
    }
  } catch (e) {
    answer = { has: false, why: e instanceof Error ? e.message : String(e) };
  }
  parentPort?.postMessage(answer);
} else {
  let has = false;
  try {
    has = courseOf(Collision.fromSnapshot(init.snapshot)) !== null;
  } catch {
    has = false;
  }
  parentPort?.postMessage(has);
}
