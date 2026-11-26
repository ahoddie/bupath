import type { CourseLine } from "./types";

export interface CourseKey {
  school: string;
  dept: string;
  number: string;
  /** "CAS CS 111", the spaced form the catalog uses. */
  code: string;
}

/** Looks a BU course up in the catalog. Return null/undefined when it is not there. */
export type CatalogLookup<T> = (key: CourseKey) => T | null | undefined;

export type LineMatch<T> =
  | { status: "matched"; course: T }
  | { status: "unmatched"; reason: "no-bu-code" | "generic-level-credit" | "not-in-catalog" };

export type MatchedCourseLine<T> = CourseLine & { match: LineMatch<T> };

export function courseKey(line: Pick<CourseLine, "school" | "dept" | "number">): CourseKey | null {
  if (!line.school || !line.dept || !line.number) return null;
  return { school: line.school, dept: line.dept, number: line.number, code: `${line.school} ${line.dept} ${line.number}` };
}

/**
 * Mark each line matched or unmatched against a catalog. Transfer lines without a BU code and
 * TR level credit are never looked up: they stay unmatched for the student to place.
 */
export function matchCourseLines<T>(lines: CourseLine[], lookup: CatalogLookup<T>): MatchedCourseLine<T>[] {
  return lines.map((line) => {
    const key = courseKey(line);
    if (!key) return { ...line, match: { status: "unmatched", reason: "no-bu-code" } };
    if (line.flags.includes("generic-level-credit")) {
      return { ...line, match: { status: "unmatched", reason: "generic-level-credit" } };
    }
    const course = lookup(key);
    return course == null
      ? { ...line, match: { status: "unmatched", reason: "not-in-catalog" } }
      : { ...line, match: { status: "matched", course } };
  });
}
