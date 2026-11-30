/**
 * Class standing from transfer credit: plain counting over the student's history,
 * shared by the engine and the app.
 */
import type { CourseRecord, Strm } from "./types";

/** Credits a year of class standing takes at BU (sophomore at 32, junior at 64, senior at 96). */
export const STANDING_CREDITS = 32;

/**
 * Years of the degree done before BU: transfer credit earned before the first BU term,
 * 32 credits a year. BU applies up to 68 transfer units, so a junior transfer (64 credits) starts in year 3.
 * AP and IB credit count toward the degree but leave a first-year a first-year.
 */
export function transferYears(student: { entryStrm: Strm; cgs?: unknown; history?: Pick<CourseRecord, "source" | "status" | "strm" | "credits">[] }): number {
  if (student.cgs) return 0;
  const credits = (student.history ?? [])
    .filter((r) => r.source === "transfer" && r.status === "completed" && (!r.strm || r.strm < student.entryStrm))
    .reduce((n, r) => n + (r.credits ?? 4), 0);
  return Math.min(2, Math.floor(credits / STANDING_CREDITS));
}
