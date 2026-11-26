import {
  APPLIED_TOWARD,
  BU_EQUIVALENT,
  CODE_ANYWHERE,
  COLUMN_HEADER,
  COLUMN_HEADER_STRICT,
  COURSE_ROW,
  DEGREE_WORDS,
  HONORS,
  INCOMPLETE_GRADES,
  INSTITUTION_LINE,
  INSTITUTION_WORDS,
  NO_GRADE,
  NOT_COMPLETED_GRADES,
  PAGE_CHROME,
  PASSING_GRADES,
  PERSONAL_FIELD,
  PROGRAM_DATE_LINE,
  PROGRAM_LABELLED,
  PROGRAM_PLAN_PREFIX,
  PROGRAM_PLAN_SUFFIX,
  PROGRAM_STATUS_PREFIX,
  PROGRAM_STATUS_WORDS,
  SCHOOL_WORDS,
  SECTION_HEADINGS,
  SPECIAL_TOPIC,
  TERM_HEADING,
  TERM_HEADING_YEAR_FIRST,
  TEST_ROW,
  TEST_ROW_STRICT,
  TOTALS,
  TOTALS_STRICT,
  TRANSFER_ROW,
} from "./patterns";
import type {
  CourseLine,
  CourseStatus,
  ParseOptions,
  ProgramKind,
  ProgramSuggestion,
  TranscriptIssue,
  TranscriptResult,
  TranscriptSection,
} from "./types";

/** Split text into trimmed, non-empty lines with tabs, NBSPs and runs of spaces collapsed. */
export function toLines(text: string): string[] {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) =>
      line
        .replace(/[\t   ]/g, " ")
        .replace(/[‘’ʼ]/g, "'")
        .replace(/[“”]/g, '"')
        .replace(/ {2,}/g, " ")
        .trim(),
    )
    .filter((line) => line.length > 0);
}

/**
 * Make a source line safe to show in the issues list. Dates and BU IDs are masked, grade-like tokens
 * are removed wherever they stand, and numbers are kept only as a course row's units: in a line that
 * starts with a course code, everything after the first unit value is cut; in any other line, every
 * decimal number is cut along with whatever follows it.
 */
export function redactLine(line: string): string {
  let out = line
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, "[date]")
    .replace(/\bU\d{8}\b/g, "[id]");
  const startsWithCode = COURSE_CODE_START.test(out);
  const decimal = out.match(/\d+\.\d+/);
  let cut = false;
  if (decimal && decimal.index !== undefined) {
    const end = startsWithCode ? decimal.index + decimal[0].length : decimal.index;
    cut = end < out.length;
    out = out.slice(0, end);
  }
  const words = out.split(" ").filter((w) => w !== "");
  const kept = words.filter((w, i) => !(isGradeToken(w) && (i > 0 || words.length === 1)));
  if (kept.length < words.length) cut = true;
  out = kept.join(" ");
  return cut ? `${out} …`.trim() : out;
}

const COURSE_CODE_START = /^[A-Z]{3}\s?[A-Z]{2,3}\s+\d/;

function isGradeToken(token: string): boolean {
  return (
    PASSING_GRADES.has(token) ||
    NOT_COMPLETED_GRADES.has(token) ||
    INCOMPLETE_GRADES.has(token) ||
    token === NO_GRADE
  );
}

const SEASON_START: Record<string, [month: number, day: number]> = {
  Spring: [0, 15],
  "Summer 1": [4, 15],
  Summer: [4, 15],
  "Summer 2": [6, 1],
  Fall: [8, 1],
};

function normalizeSeason(raw: string): string {
  const s = raw.replace(/\s+/g, " ").replace(/\bTerm\b\s*/i, "").trim();
  const lower = s.toLowerCase();
  if (lower.startsWith("fall")) return "Fall";
  if (lower.startsWith("spring")) return "Spring";
  const part = lower.replace(/^summer\s*/, "");
  if (part === "1" || part === "i" || part === "one") return "Summer 1";
  if (part === "2" || part === "ii" || part === "two") return "Summer 2";
  return "Summer";
}

/** Returns "Fall 2025", "Summer 1 2024", ... or null when the line is not a term heading. */
export function parseTermHeading(line: string): string | null {
  let m = line.match(TERM_HEADING);
  if (m) return `${normalizeSeason(m[1])} ${m[2]}`;
  m = line.match(TERM_HEADING_YEAR_FIRST);
  if (m) return `${normalizeSeason(m[2])} ${m[1]}`;
  return null;
}

function termStart(term: string): Date | null {
  const m = term.match(/^(Fall|Spring|Summer(?: [12])?) (\d{4})$/);
  if (!m) return null;
  const [month, day] = SEASON_START[m[1]];
  return new Date(Number(m[2]), month, day);
}

function sectionHeading(line: string): Exclude<TranscriptSection, "header"> | null {
  for (const [re, section] of SECTION_HEADINGS) if (re.test(line)) return section;
  return null;
}

function isPageChrome(line: string): boolean {
  return PERSONAL_FIELD.test(line) || PAGE_CHROME.some((re) => re.test(line));
}

function isTotals(line: string): boolean {
  return TOTALS.some((re) => re.test(line));
}

type GradeOutcome = { status: CourseStatus; skip?: boolean; flag?: "unknown-grade" | "incomplete"; reason?: string };

function statusFromGrade(grade: string | undefined, units: number, term: string | null, now: Date): GradeOutcome {
  if (!grade) {
    const start = term ? termStart(term) : null;
    return { status: start && start.getTime() > now.getTime() ? "registered" : "in_progress" };
  }
  if (PASSING_GRADES.has(grade)) return { status: "completed" };
  if (NOT_COMPLETED_GRADES.has(grade)) return { status: "not_completed" };
  if (INCOMPLETE_GRADES.has(grade)) return { status: "not_completed", flag: "incomplete" };
  if (grade === NO_GRADE) {
    if (units === 0) return { status: "not_completed", skip: true };
    return { status: "in_progress", flag: "unknown-grade", reason: "no grade (NG) on a course with credit" };
  }
  return { status: "not_completed", flag: "unknown-grade", reason: "grade column not recognized" };
}

interface ProgramEntry {
  date: number | null;
  order: number;
  school: string | null;
  degree: string | null;
  status: string | null;
  plans: Array<{ kind: ProgramKind; name: string }>;
}

/**
 * True when the whole line is a known kind of transcript line. Used to score PDF reading orders, so it
 * is strict: a line glued together from two columns must not count.
 */
export function isRecognizedLine(line: string): boolean {
  if (parseTermHeading(line) !== null || sectionHeading(line) !== null) return true;
  if (TOTALS_STRICT.test(line) || COLUMN_HEADER_STRICT.test(line)) return true;
  const row = line.match(COURSE_ROW);
  if (row) return isPlainText(row[4]);
  const test = line.match(TEST_ROW_STRICT);
  if (test) return isPlainText(test[2]) && isPlainText(test[6]);
  const rest =
    line.match(SPECIAL_TOPIC)?.[1] ??
    line.match(PROGRAM_DATE_LINE)?.[4] ??
    line.match(PROGRAM_STATUS_PREFIX)?.[1] ??
    line.match(PROGRAM_PLAN_PREFIX)?.[2];
  return rest !== undefined && isPlainText(rest);
}

/** Free text (a title, a program name) that carries no sign of a second line glued onto it. */
function isPlainText(text: string | undefined): boolean {
  if (!text) return true;
  return !(
    CODE_ANYWHERE.test(text) ||
    /\d+\.\d+/.test(text) ||
    /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/.test(text) ||
    /\b[A-Z][A-Za-z]*(?: [A-Z][A-Za-z]*)?\s*:/.test(text) ||
    /\b(?:Fall|Spring|Summer)\s+(?:\w+\s+)?\d{4}\b/.test(text) ||
    /\bEnd of\b|unofficial/i.test(text)
  );
}

/** Parse transcript text that is already in reading order (web version, pasted text, or rebuilt PDF text). */
export function parseTranscriptText(text: string, options: ParseOptions = {}): TranscriptResult {
  return parseTranscriptLines(toLines(text), options);
}

export function parseTranscriptLines(lines: string[], options: ParseOptions = {}): TranscriptResult {
  const now = options.now ?? new Date();
  const out: CourseLine[] = [];
  const issues: TranscriptIssue[] = [];
  const entries: ProgramEntry[] = [];

  // Kept on an object so TypeScript does not narrow them across the helper closures below.
  const st: { section: TranscriptSection; last: CourseLine | null } = { section: "header", last: null };
  let term: string | null = null;
  let transferTerm: string | null = null;
  let institution: string | undefined;
  let pendingSchool: string | null = null;
  // st.last: the last course line, while the next line may still continue its title.

  const issue = (kind: TranscriptIssue["kind"], text: string, reason: string) =>
    issues.push({ kind, section: st.section, text: redactLine(text), reason });

  const enterSection = (next: TranscriptSection) => {
    st.section = next;
    st.last = null;
    if (next !== "transfer") {
      transferTerm = null;
      institution = undefined;
    }
  };

  const addCourseRow = (m: RegExpMatchArray, raw: string) => {
    const [, school, dept, number, title = "", units1, , grade] = m;
    const units = Number(units1);
    const outcome = statusFromGrade(grade, units, term, now);
    if (outcome.skip) {
      st.last = null;
      return;
    }
    const line: CourseLine = {
      term,
      school,
      dept,
      number,
      title: title.trim(),
      units,
      status: outcome.status,
      source: "BU",
      flags: [],
    };
    if (/TR$/.test(number)) line.flags.push("generic-level-credit");
    if (outcome.flag) line.flags.push(outcome.flag);
    if (outcome.reason) issue("uncertain", raw, outcome.reason);
    if (!term) issue("uncertain", raw, "course row before any term heading");
    out.push(line);
    st.last = line;
  };

  for (const raw of lines) {
    // Personal fields, watermark, footer and page numbers: dropped wherever they appear.
    if (isPageChrome(raw)) continue;

    const heading = sectionHeading(raw);
    if (heading) {
      enterSection(heading);
      continue;
    }

    // Everything before the first section heading is the personal header, unless the paste starts mid-record.
    if (st.section === "header") {
      if (parseTermHeading(raw) || COURSE_ROW.test(raw)) enterSection("courses");
      else continue;
    }

    if (COLUMN_HEADER.test(raw) || APPLIED_TOWARD.test(raw)) {
      st.last = null;
      continue;
    }

    if (isTotals(raw)) {
      st.last = null;
      if (st.section === "transfer" && /^Transfer\s+Totals?/i.test(raw)) enterSection("courses");
      if (st.section === "test" && /^Test\s+Totals?/i.test(raw)) enterSection("courses");
      continue;
    }

    if (st.section === "programs") {
      parseProgramLine(raw);
      continue;
    }

    const termHeading = parseTermHeading(raw);
    if (termHeading) {
      st.last = null;
      if (st.section === "transfer") transferTerm = termHeading;
      else {
        if (st.section === "test") enterSection("courses");
        term = termHeading;
      }
      continue;
    }

    if (st.section === "test") {
      parseTestLine(raw);
      continue;
    }

    if (st.section === "transfer") {
      parseTransferLine(raw);
      continue;
    }

    // section === "courses"
    const topic = raw.match(SPECIAL_TOPIC);
    if (topic) {
      if (st.last) {
        st.last.title = topic[1].trim();
        if (!st.last.flags.includes("special-topic")) st.last.flags.push("special-topic");
      } else issue("unparsed", raw, "special topic with no course row above it");
      continue;
    }

    const row = raw.match(COURSE_ROW);
    if (row) {
      addCourseRow(row, raw);
      continue;
    }

    if (HONORS.test(raw) && !/\d\.\d/.test(raw)) {
      st.last = null;
      continue;
    }

    if (st.last && isContinuation(raw)) {
      st.last.title = `${st.last.title} ${raw}`.trim();
      continue;
    }

    issue("unparsed", raw, CODE_ANYWHERE.test(raw) ? "course row without a units value" : "line not recognized");
    st.last = null;
  }

  return { lines: out, programs: suggestPrograms(entries), issues };

  function isContinuation(line: string): boolean {
    return line.length <= 80 && /^[A-Za-z(&'"]/.test(line) && !/\b\d{1,2}\.\d{1,3}\b/.test(line) && !CODE_ANYWHERE.test(line);
  }

  function parseTestLine(raw: string) {
    const m = raw.match(TEST_ROW);
    if (!m) {
      issue("unparsed", raw, "test credit line not recognized");
      return;
    }
    const [, testName, subject, school, dept, number, title = "", units] = m;
    const name = testName.toUpperCase() === "AP" ? "AP" : testName.replace(/\s+/g, " ");
    const line: CourseLine = {
      term: null,
      school,
      dept,
      number,
      title: title.trim(),
      units: Number(units),
      status: "completed",
      source: name === "AP" ? "AP" : "transfer",
      flags: [],
      test: { name, subject: subject.trim() },
    };
    if (/TR$/.test(number)) line.flags.push("generic-level-credit");
    if (name !== "AP") line.flags.push("non-ap-exam");
    out.push(line);
  }

  function parseTransferLine(raw: string) {
    for (const re of INSTITUTION_LINE) {
      const m = raw.match(re);
      if (m) {
        institution = m[1].trim();
        st.last = null;
        return;
      }
    }
    const m = raw.match(TRANSFER_ROW);
    if (m) {
      const titleText = m[1].trim();
      const code = titleText.match(BU_EQUIVALENT);
      const line: CourseLine = {
        term: transferTerm,
        school: null,
        dept: null,
        number: null,
        title: titleText,
        units: Number(m[2]),
        status: "completed",
        source: "transfer",
        flags: [],
      };
      // A transfer row that already names a BU equivalent ("... CASPS 101 General Psychology 4.00").
      if (code) {
        line.school = code[1];
        line.dept = code[2];
        line.number = code[3];
        line.title = (code[4] ?? titleText).trim() || titleText;
        if (/TR$/.test(code[3])) line.flags.push("generic-level-credit");
      } else line.flags.push("no-bu-code");
      if (institution) line.institution = institution;
      out.push(line);
      st.last = line;
      return;
    }
    if (INSTITUTION_WORDS.test(raw) && !/\d/.test(raw)) {
      institution = raw;
      st.last = null;
      return;
    }
    if (st.last && isContinuation(raw)) {
      st.last.title = `${st.last.title} ${raw}`.trim();
      return;
    }
    issue("unparsed", raw, "transfer credit line not recognized");
  }

  function parseProgramLine(raw: string) {
    const current = entries[entries.length - 1];
    const dated = raw.match(PROGRAM_DATE_LINE);
    if (dated) {
      const [, mm, dd, yyyy, rest] = dated;
      const entry: ProgramEntry = {
        date: new Date(Number(yyyy), Number(mm) - 1, Number(dd)).getTime(),
        order: entries.length,
        school: pendingSchool,
        degree: null,
        status: null,
        plans: [],
      };
      pendingSchool = null;
      entries.push(entry);
      if (rest) classifyProgramText(rest.trim(), entry, raw);
      return;
    }
    if (!current) {
      if (SCHOOL_WORDS.test(raw) || PROGRAM_LABELLED.test(raw)) {
        pendingSchool = raw.replace(PROGRAM_LABELLED, "$2").trim();
        return;
      }
      issue("uncertain", raw, "program history line before any dated entry");
      return;
    }
    classifyProgramText(raw, current, raw);
  }

  function classifyProgramText(text: string, entry: ProgramEntry, raw: string) {
    let m = text.match(PROGRAM_STATUS_PREFIX);
    if (m) {
      entry.status = m[1].trim();
      return;
    }
    if (PROGRAM_STATUS_WORDS.test(text)) {
      entry.status = text;
      return;
    }
    m = text.match(PROGRAM_PLAN_PREFIX);
    if (m) {
      entry.plans.push({ kind: m[1].toLowerCase() as ProgramKind, name: m[2].trim() });
      return;
    }
    m = text.match(PROGRAM_PLAN_SUFFIX);
    if (m) {
      entry.plans.push({ kind: m[2].toLowerCase() as ProgramKind, name: m[1].trim() });
      return;
    }
    m = text.match(PROGRAM_LABELLED);
    if (m) {
      const value = m[2].trim();
      if (DEGREE_WORDS.test(value) || /^degree$/i.test(m[1])) entry.degree = value;
      else entry.school = value;
      return;
    }
    if (DEGREE_WORDS.test(text)) {
      entry.degree = text;
      return;
    }
    if (SCHOOL_WORDS.test(text)) {
      if (!entry.school) entry.school = text;
      else if (!entry.degree) entry.degree = text;
      return;
    }
    issue("uncertain", raw, "program history line not recognized");
  }
}

function suggestPrograms(entries: ProgramEntry[]): ProgramSuggestion[] {
  const active = entries.filter((e) => e.status !== null && /^active/i.test(e.status) && e.plans.length > 0);
  if (active.length === 0) return [];
  const latest = active.reduce((best, e) => {
    const a = best.date ?? -Infinity;
    const b = e.date ?? -Infinity;
    return b > a || (b === a && e.order > best.order) ? e : best;
  });
  return latest.plans.map((plan) => ({ school: latest.school, degree: latest.degree, kind: plan.kind, name: plan.name }));
}
