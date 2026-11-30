/**
 * Pacing and term composition: when in a degree a course belongs, and what a
 * balanced term looks like. Both are data (a timing table and a mix table),
 * so schools can be given their own rows without touching the planner.
 *
 * Year of study counts from the entry term: entering Fall 2024, Fall 2024 and
 * Spring 2025 are year 1 and Summer 2025 belongs to year 1 too (summer closes
 * the academic year). Transfer credit from before BU adds a year per 32 credits,
 * so a junior transfer starts in year 3. The final year is the year of the target graduation term.
 */
import { matchesFilter, parseCode } from "./rules";
import { degreeTarget, transferYears } from "./cgs";
import { academicYear, nextTerm, parseStrm } from "./terms";
import type { Catalog, Load, PatternFilter, RequirementSet, RuleNode, Strm, Student } from "./types";

// ---------------------------------------------------------------- years

export function yearOfStudy(entry: Strm, strm: Strm, cgs = false, before = 0): number {
  return yearsFromEntry(entry, strm, cgs) + before;
}

/** A student's year of study in a term, counting the years their transfer credit stands for. */
export function studentYear(student: Student, strm: Strm): number {
  return yearOfStudy(student.entryStrm, strm, !!student.cgs, transferYears(student));
}

function yearsFromEntry(entry: Strm, strm: Strm, cgs: boolean): number {
  // a spring entrant's first year is their first two terms (spring, then fall); CGS keeps the academic year
  if (!cgs && parseStrm(entry).season === "spring" && strm >= entry) {
    let n = 0;
    for (let t = entry; t < strm; t = nextTerm(t, false)) n += 1;
    return Math.floor(n / 2) + 1;
  }
  const a = Number(academicYear(entry).slice(0, 4));
  const b = Number(academicYear(strm).slice(0, 4));
  return b - a + 1;
}

/**
 * A rule's latest year for this student: CGS students start their major in year 3, so a sophomore-year
 * course outside the core moves to year 3, and a transfer takes an earlier-year course in their first BU year.
 */
export function maxYearFor(r: TimingRule, code: string, cgs: boolean, start = 1): number | undefined {
  if (r.kind !== "year_window" || r.maxYear == null) return undefined;
  return Math.max(start, cgs && !code.startsWith("CGS ") && r.maxYear === 2 ? 3 : r.maxYear);
}

export function finalYear(student: Student): number {
  return studentYear(student, degreeTarget(student));
}

/**
 * Whether a final-year course may sit in this term: a course in two parts that runs part 1 in the spring and
 * part 2 in the fall (Capstone Project 1 and 2) takes part 1 in the spring before the final year.
 */
export function finalYearOk(code: string, strm: Strm, year: number, lastYear: number, catalog: Catalog): boolean {
  if (year >= lastYear) return true;
  if (year !== lastYear - 1 || parseStrm(strm).season !== "spring") return false;
  const p = parseCode(code);
  const stem = (c: string) => (catalog.get(c)?.title ?? "").replace(/\s+(\d+|[IVX]+)$/i, "").trim().toLowerCase();
  const next = p ? `${p.school} ${p.dept} ${p.numeric + 1}` : "";
  return !!p && catalog.has(next) && !!stem(code) && stem(code) === stem(next) && catalog.get(code)?.title !== catalog.get(next)?.title;
}

/** The first fall of the degree (the entry term if it is a fall). */
export function firstFall(entry: Strm): Strm {
  let t = entry;
  while (parseStrm(t).season !== "fall") t = nextTerm(t);
  return t;
}

/** The next fall or spring term after `strm`. */
export function nextRegularTerm(strm: Strm): Strm {
  return nextTerm(strm, false);
}

// ---------------------------------------------------------------- timing table

export type TimingKind =
  /** must fall inside [minYear, maxYear] */
  | "year_window"
  /** must be the first fall of the degree */
  | "first_fall"
  /** must be in the final year */
  | "final_year"
  /** courses of one department sequence in consecutive regular terms, no gaps */
  | "consecutive_sequence";

export interface TimingMatch {
  /** Exact course codes. */
  codes?: string[];
  /** Pattern filter, as in rule trees. */
  filter?: PatternFilter;
  /** Case-insensitive regular expression on the course title. */
  titlePattern?: string;
  /** Titles that keep a course out of the rule, e.g. culture courses taught "in English translation". */
  exceptTitle?: string;
  /** School prefix every match keeps to, e.g. WED. */
  school?: string;
}

export interface TimingRule {
  id: string;
  kind: TimingKind;
  match: TimingMatch;
  minYear?: number;
  maxYear?: number;
  /** School prefixes of the student's home college the rule applies to (empty = all). */
  schools?: string[];
  /** Issue the validator raises when the rule is broken. */
  issueCode: string;
  severity: "error" | "warning" | "info";
  /** Plain-language rule, used in placement reasons and issues. */
  text: string;
  source?: string;
}

/** CAS World Languages & Literatures department codes whose 1xx–2xx courses run as sequences. */
/** Level defaults: placement only, never the reason shown for a course. */
export const LEVEL_RULE_IDS = new Set(["intro-early", "upper-level-later", "graduate-level-later"]);

export const LANGUAGE_DEPTS = ["LC", "LF", "LG", "LH", "LI", "LJ", "LK", "LN", "LP", "LR", "LS", "LT", "LW", "LY", "LZ"];

export const DEFAULT_TIMING: TimingRule[] = [
  {
    id: "first-year-writing",
    kind: "year_window",
    match: { codes: ["CAS WR 120", "CAS WR 111", "CAS WR 112"], filter: { hub: "FYW" } },
    maxYear: 1,
    issueCode: "FIRST_YEAR_WRITING_LATE",
    severity: "error",
    text: "first-year writing seminar in year 1",
    source: "https://www.bu.edu/academics/cas/courses/writing-program/",
  },
  {
    id: "first-year-experience",
    kind: "first_fall",
    match: { filter: { dept: "FY", min_number: 101, max_number: 101 } },
    issueCode: "FIRST_YEAR_EXPERIENCE_NOT_FIRST_FALL",
    severity: "warning",
    text: "first-year experience course in the first fall",
  },
  {
    id: "second-year-writing",
    kind: "year_window",
    match: { filter: { school: "CAS", dept: "WR", min_number: 150, max_number: 159 } },
    maxYear: 2,
    issueCode: "SECOND_YEAR_WRITING_OFF_YEAR",
    severity: "warning",
    text: "writing course (WR 15x) after the first-year seminar, by the end of year 2",
  },
  {
    id: "language-sequence",
    kind: "consecutive_sequence",
    match: { filter: { depts: LANGUAGE_DEPTS, min_number: 100, max_number: 299 }, exceptTitle: "\\b(in (english )?translation|taught in english)\\b" },
    issueCode: "LANGUAGE_SEQUENCE_GAP",
    severity: "warning",
    text: "language sequence in consecutive terms with no gaps",
  },
  {
    id: "capstone",
    kind: "final_year",
    match: { titlePattern: "\\b(capstone|senior (thesis|seminar|project|design|portfolio|colloquium)|honors (thesis|research)|thesis)\\b" },
    issueCode: "CAPSTONE_BEFORE_FINAL_YEAR",
    severity: "warning",
    text: "capstone, thesis or senior seminar in the final year",
  },
  // Wheelock: student teaching (a licensure practicum for a grade band, "5-12") in the final year;
  // field practica and pre-practica from junior year, once students choose a specialization
  {
    id: "student-teaching",
    kind: "final_year",
    match: { titlePattern: "\\bstudent[- ]teaching\\b|\\bpracticum\\b.*\\b(pre-?k|pk|k|\\d{1,2})\\s*[-\u2013']\\s*\\d{1,2}\\b", exceptTitle: "\\bpre-?practicum\\b", school: "WED" },
    issueCode: "BULLETIN_TIMING",
    severity: "warning",
    text: "student-teaching practicum in the final year",
  },
  {
    id: "pre-practicum",
    kind: "year_window",
    match: { titlePattern: "\\b(pre-?)?practicum\\b", exceptTitle: "\\bpeer leadership\\b", school: "WED" },
    minYear: 3,
    issueCode: "BULLETIN_TIMING",
    severity: "warning",
    text: "practica from year 3",
  },
  // Kilachand: first-year seminars and studio in year 1, Global Challenges in year 2 or 3, People in Process in the final year
  {
    id: "khc-first-year",
    kind: "year_window",
    match: { filter: { school: "KHC", max_number: 199 } },
    maxYear: 1,
    issueCode: "BULLETIN_TIMING",
    severity: "warning",
    text: "Kilachand first-year seminars and studio in year 1",
    source: "https://www.bu.edu/academics/khc/programs/",
  },
  {
    id: "khc-global-challenges",
    kind: "year_window",
    match: { codes: ["KHC HC 301", "KHC HC 302"] },
    minYear: 2,
    maxYear: 3,
    issueCode: "BULLETIN_TIMING",
    severity: "warning",
    text: "Kilachand Global Challenges in year 2 or 3",
  },
  {
    id: "khc-people-in-process",
    kind: "final_year",
    match: { codes: ["KHC HC 501", "KHC HC 502", "KHC HC 512", "KHC HC 522"] },
    issueCode: "BULLETIN_TIMING",
    severity: "warning",
    text: "Kilachand People in Process in the final year",
  },
  // level defaults: soft placement rules, the more specific rules above win
  {
    id: "intro-early",
    kind: "year_window",
    match: { filter: { min_number: 100, max_number: 199 } },
    maxYear: 2,
    issueCode: "LEVEL_ORDER",
    severity: "info",
    text: "100-level courses by the end of year 2",
  },
  {
    id: "upper-level-later",
    kind: "year_window",
    match: { filter: { min_number: 300, max_number: 499 } },
    minYear: 2,
    issueCode: "LEVEL_ORDER",
    severity: "info",
    text: "300- and 400-level courses from year 2",
  },
  {
    id: "graduate-level-later",
    kind: "year_window",
    match: { filter: { min_number: 500, max_number: 999 } },
    minYear: 3,
    issueCode: "LEVEL_ORDER",
    severity: "info",
    text: "500-level courses from year 3",
  },
];

/** Lower-level courses before upper-level ones in the same department. */
export const LEVEL_ORDER_RULE = {
  issueCode: "LEVEL_ORDER",
  severity: "info" as const,
  text: "lower-level courses before upper-level ones in the same department",
};

export function ruleMatches(rule: TimingRule, code: string, catalog: Catalog): boolean {
  const m = rule.match;
  if (m.exceptTitle && new RegExp(m.exceptTitle, "i").test(catalog.get(code)?.title ?? "")) return false;
  if (m.school && !code.startsWith(`${m.school} `)) return false;
  if (m.codes?.includes(code)) return true;
  if (m.filter && matchesFilter(code, m.filter, catalog)) return true;
  if (m.titlePattern) {
    const title = catalog.get(code)?.title ?? "";
    if (new RegExp(m.titlePattern, "i").test(title)) return true;
  }
  return false;
}

export function rulesFor(code: string, table: TimingRule[], catalog: Catalog, homeSchool?: string): TimingRule[] {
  return table.filter((r) => (!r.schools?.length || (homeSchool && r.schools.includes(homeSchool))) && ruleMatches(r, code, catalog));
}

// ---------------------------------------------------------------- Bulletin wording -> timing rows

const YEAR_WORDS: [RegExp, number][] = [
  [/\b(first|freshman|1st)[- ]year\b|\byear (one|1)\b/i, 1],
  [/\b(second|sophomore|2nd)[- ]year\b|\byear (two|2)\b/i, 2],
  [/\b(third|junior|3rd)[- ]year\b|\byear (three|3)\b/i, 3],
  [/\b(fourth|senior|final|4th)[- ]year\b|\byear (four|4)\b/i, 4],
];
const TIMING_CUE = /\b(typically|usually|normally|ordinarily|generally|recommended|should be|is taken|are taken|taken in|completed in|during)\b/i;

/** The first sentence that says when something is taken, with its year. */
function timingSentence(text: string | null | undefined): { year: number; sentence: string } | null {
  if (!text) return null;
  for (const sentence of text.split(/(?<=[.;:!?])\s+|\n+/)) {
    if (!TIMING_CUE.test(sentence)) continue;
    for (const [rx, y] of YEAR_WORDS) if (rx.test(sentence)) return { year: y, sentence };
  }
  return null;
}

/** "Normally taken in the senior year." -> 4; null when the text states no year. */
export function yearFromText(text: string | null | undefined): number | null {
  return timingSentence(text)?.year ?? null;
}

/** The leaves a timing sentence is about: the ones it names ("ME 506" or "WED ME 506"), else all of them. */
function leavesNamed(sentence: string, leaves: string[]): string[] {
  const named = [...sentence.matchAll(/\b(?:[A-Z]{3} )?([A-Z]{2}) ?(\d{3}[A-Z]?)\b/g)].map((m) => `${m[1]} ${m[2]}`);
  if (!named.length) return leaves;
  return leaves.filter((c) => named.some((n) => c.endsWith(` ${n}`)));
}

function leafCodes(node: RuleNode, out: string[] = []): string[] {
  if (node.type === "course") out.push(node.course);
  if ("children" in node && Array.isArray(node.children) && node.type !== "exclusion") for (const c of node.children) leafCodes(c, out);
  return out;
}

/**
 * Timing rows from the Bulletin: requirement nodes with a `timing` entry (an honors
 * thesis in the final year), nodes whose label or note says "typically taken in
 * year N", and course descriptions that say so.
 */
export function timingFromBulletin(sets: RequirementSet[], catalog: Catalog): TimingRule[] {
  const rows: TimingRule[] = [];
  const seen = new Set<string>();
  const add = (codes: string[], year: number, source: string, quote: string) => {
    const key = `${codes.join(",")}|${year}`;
    if (!codes.length || seen.has(key)) return;
    seen.add(key);
    rows.push({
      id: `bulletin:${codes[0]}:${year}`,
      kind: "year_window",
      match: { codes },
      minYear: year,
      maxYear: year,
      issueCode: "BULLETIN_TIMING",
      severity: "warning",
      text: `the Bulletin says year ${year}: "${quote.trim().slice(0, 120)}"`,
      source,
    });
  };
  for (const set of sets) {
    const walk = (n: RuleNode) => {
      const when = n.timing;
      if (when) {
        const codes = [...new Set(leafCodes(n))].sort();
        const what = n.label ?? codes.join(", ");
        const key = `${codes.join(",")}|${when.final_year ? "final" : `${when.min_year ?? ""}-${when.max_year ?? ""}`}`;
        if (codes.length && !seen.has(key)) {
          seen.add(key);
          rows.push(
            when.final_year
              ? { id: `program:${codes[0]}:final`, kind: "final_year", match: { codes }, issueCode: "BULLETIN_TIMING", severity: "warning", text: `${what} in the final year`, source: set.sourceUrl ?? set.id }
              : {
                  id: `program:${codes[0]}:${when.min_year ?? ""}-${when.max_year ?? ""}`,
                  kind: "year_window",
                  match: { codes },
                  minYear: when.min_year,
                  maxYear: when.max_year,
                  issueCode: "BULLETIN_TIMING",
                  severity: "warning",
                  text: `${what} ${when.min_year && when.min_year === when.max_year ? `in year ${when.min_year}` : when.max_year ? `by the end of year ${when.max_year}` : `from year ${when.min_year}`}`,
                  source: set.sourceUrl ?? set.id,
                },
          );
        }
      }
      for (const t of [n.note, n.label]) {
        const hit = timingSentence(t);
        if (hit) add(leavesNamed(hit.sentence, [...new Set(leafCodes(n))].sort()), hit.year, set.sourceUrl ?? set.id, hit.sentence);
      }
      if ("children" in n && Array.isArray(n.children)) n.children.forEach(walk);
    };
    walk(set.tree);
  }
  for (const r of descriptionTiming(catalog)) {
    const key = `${r.match.codes!.join(",")}|${r.minYear}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(r);
  }
  return rows;
}

const descriptionRows = new WeakMap<Catalog, TimingRule[]>();

/** Timing rows from course descriptions; read once per catalog object. */
function descriptionTiming(catalog: Catalog): TimingRule[] {
  const hit = descriptionRows.get(catalog);
  if (hit) return hit;
  const rows: TimingRule[] = [];
  for (const c of [...catalog.values()].sort((a, b) => a.code.localeCompare(b.code))) {
    const y = yearFromText(c.description);
    if (!y) continue;
    rows.push({
      id: `bulletin:${c.code}:${y}`,
      kind: "year_window",
      match: { codes: [c.code] },
      minYear: y,
      maxYear: y,
      issueCode: "BULLETIN_TIMING",
      severity: "warning",
      text: `the Bulletin says year ${y}: "${c.description!.trim().slice(0, 120)}"`,
      source: c.bulletinUrl ?? c.code,
    });
  }
  descriptionRows.set(catalog, rows);
  return rows;
}

// ---------------------------------------------------------------- term mix

export type MixCategory = "major" | "requirement" | "flexible";

export interface TermMix {
  major: number;
  /** college or HUB requirement */
  requirement: number;
  /** elective or minor */
  flexible: number;
  /** most major courses in one term */
  maxMajor: number;
}

export interface MixTable {
  /** by courses per term */
  default: Record<3 | 4 | 5, TermMix>;
  /** school prefix -> overrides by courses per term */
  bySchool: Record<string, Partial<Record<3 | 4 | 5, TermMix>>>;
}

export const DEFAULT_MIX: MixTable = {
  default: {
    3: { major: 2, requirement: 1, flexible: 0, maxMajor: 3 },
    4: { major: 2, requirement: 1, flexible: 1, maxMajor: 3 },
    5: { major: 3, requirement: 1, flexible: 1, maxMajor: 3 },
  },
  bySchool: {},
};

export function mixFor(load: Load, homeSchool: string | undefined, table: MixTable = DEFAULT_MIX): TermMix {
  const n = (load === "overload" ? 5 : load) as 3 | 4 | 5;
  return (homeSchool && table.bySchool[homeSchool]?.[n]) || table.default[n];
}

/** Distance from the mix: sum of shortfalls and overshoots across categories. */
export function mixDistance(counts: Record<MixCategory, number>, m: TermMix): number {
  return Math.abs(counts.major - m.major) + Math.abs(counts.requirement - m.requirement) + Math.abs(counts.flexible - m.flexible);
}

/** The student's home school prefix ("CAS"), from their first major set id or name. */
export function homeSchoolOf(student: Student): string | undefined {
  const major = student.programs.find((s) => s.layer === "major") ?? student.programs.find((s) => s.layer === "college");
  if (!major) return undefined;
  const id = major.id.split("@")[0];
  const prefix = id.split("-")[0].toUpperCase();
  const map: Record<string, string> = { QUESTROM: "QST", WHEELOCK: "WED", SARGENT: "SAR" };
  return map[prefix] ?? prefix;
}

export function sameDeptLowerFirst(a: string, b: string): boolean | null {
  const pa = parseCode(a);
  const pb = parseCode(b);
  if (!pa || !pb || pa.school !== pb.school || pa.dept !== pb.dept) return null;
  return Math.floor(pa.numeric / 100) < Math.floor(pb.numeric / 100);
}

