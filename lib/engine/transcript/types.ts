/**
 * Output shapes for the transcript reader.
 *
 * Grades, grade points, GPA, names, IDs and dates of birth never appear here:
 * the grade column only decides `status`, then it is dropped.
 */

/** Where a course-history line came from. */
export type CourseSource = "BU" | "AP" | "transfer";

/**
 * - `completed`: passing letter grade or P (or accepted transfer/test credit)
 * - `not_completed`: F, W, WF, NP, incomplete and similar
 * - `in_progress`: blank grade in a term that has already started
 * - `registered`: blank grade in a term that has not started yet
 */
export type CourseStatus = "completed" | "not_completed" | "in_progress" | "registered";

export type CourseFlag =
  /** Title comes from a "Special Topic:" line under the row. */
  | "special-topic"
  /** Code ends in TR (e.g. CAS AH 1TR): level credit in a department, not a named course. */
  | "generic-level-credit"
  /** Transfer line with no BU course code; the student matches it later. */
  | "no-bu-code"
  /** Grade column held something the reader does not know; status is a best guess. */
  | "unknown-grade"
  /** Incomplete (I / IN): not completed for now, may change. */
  | "incomplete"
  /** Test credit from an exam other than AP (IB, A-Level, ...); see `test.name`. */
  | "non-ap-exam";

export interface CourseLine {
  /** "Fall 2025", "Spring 2026", "Summer 1 2024", "Summer 2 2024"; null when the transcript gives none (test credit). */
  term: string | null;
  /** "CAS", "ENG", "QST", ... null for transfer lines with no BU code. */
  school: string | null;
  /** "CS", "MA", ... */
  dept: string | null;
  /** "111", "1TR", ... */
  number: string | null;
  title: string;
  units: number;
  status: CourseStatus;
  source: CourseSource;
  flags: CourseFlag[];
  /** Transfer credit only: the institution named on the transcript. */
  institution?: string;
  /** Test credit only: the exam ("AP", "IB") and the exam subject. */
  test?: { name: string; subject: string };
}

export type ProgramKind = "major" | "minor" | "concentration" | "specialization";

export interface ProgramSuggestion {
  /** "College of Arts & Sciences" */
  school: string | null;
  /** "Bachelor of Arts" */
  degree: string | null;
  kind: ProgramKind;
  /** One program, as printed: "Computer Science and Economics" stays one name. */
  name: string;
}

export type TranscriptSection = "header" | "programs" | "transfer" | "test" | "courses";

export interface TranscriptIssue {
  kind: "unparsed" | "uncertain";
  section: TranscriptSection;
  /** The source line, cut after its first unit value so no grade or grade points ride along. */
  text: string;
  reason: string;
}

export interface TranscriptResult {
  lines: CourseLine[];
  /** Programs from the latest "Active in Program" entry in Academic Program History. */
  programs: ProgramSuggestion[];
  issues: TranscriptIssue[];
}

export interface ParseOptions {
  /** Decides in_progress vs registered for blank-grade terms. Defaults to the current time. */
  now?: Date;
}
