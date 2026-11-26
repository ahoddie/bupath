/** Line patterns for the BU unofficial transcript. Shared by the text parser and the PDF column check. */

/** A BU code as printed: school and department joined ("CASMA 225"), or spaced ("CAS MA 225"). */
const CODE = String.raw`([A-Z]{3})\s?([A-Z]{2,3})\s+(\d{1,3}[A-Z]{0,3})`;
const UNITS = String.raw`(\d{1,2}\.\d{1,3})`;
const GRADE = String.raw`([A-Z]{1,3}[+-]?)`;

export const CODE_ANYWHERE = new RegExp(String.raw`\b${CODE}\b`);

/** Course row: code, title (optional, may wrap), units, optional earned units, optional grade, optional grade points. */
export const COURSE_ROW = new RegExp(
  String.raw`^${CODE}(?:\s+(.*?))?\s+${UNITS}(?:\s+${UNITS})?(?:\s+${GRADE})?(?:\s+(\d{1,3}\.\d{1,3}))?$`,
);

const TEST_NAMES = String.raw`AP|IB|A[- ]Level|GCE|CLEP|SAT(?:\s+II)?|Abitur|French Baccalaureate`;
/** Test credit row: exam, subject, BU equivalent code, BU title, credits, then anything (ignored). */
export const TEST_ROW = new RegExp(
  String.raw`^(${TEST_NAMES})\s+(.+?)\s+${CODE}(?:\s+(.*?))?\s+${UNITS}(?:\s+.*)?$`,
  "i",
);

/** BU schools, used to tell a BU equivalent inside a transfer row from the other school's own code ("PSYCH 101"). */
export const BU_SCHOOLS = [
  "CAS", "CDS", "CFA", "CGS", "COM", "ENG", "GMS", "KHC", "MET", "QST", "SAR", "SED", "SHA",
  "SPH", "SSW", "STH", "SDM", "LAW", "WED", "XAS", "XRG", "EOP", "OTP", "PDP", "UNI",
];
/** A BU equivalent somewhere in a transfer row's title: "... CASPS 101 General Psychology". */
export const BU_EQUIVALENT = new RegExp(
  String.raw`(?:^|\s)(${BU_SCHOOLS.join("|")})\s?([A-Z]{2,3})\s+(\d{1,3}[A-Z]{0,3})(?:\s+(.*))?$`,
);

/** Whole-line test row with nothing after the credits but an optional grade-like mark; used for scoring PDF readings. */
export const TEST_ROW_STRICT = new RegExp(
  String.raw`^(${TEST_NAMES})\s+(.+?)\s+${CODE}(?:\s+(.*?))?\s+${UNITS}(?:\s+[A-Z]{1,2})?$`,
  "i",
);

/** Whole-line totals or GPA row: labels and numbers only. */
export const TOTALS_STRICT =
  /^(?:(?:Term|Cum|Cumulative|Transfer|Test|Combined|Career|Overall|Undergraduate)\s+(?:GPA|Totals?)(?:\s+\d+\.\d+)*\s*)+$/i;

/** Whole-line column header row. */
export const COLUMN_HEADER_STRICT =
  /^(?:Course|Subject|Test)(?:\s+(?:Description|Title|Subject|Course|Units|Credits|Attempted|Earned|Grade|Points|Quality Points))+$/i;

/** Transfer row with no BU code: title (may start with the other school's code), credits, then anything. */
export const TRANSFER_ROW = new RegExp(String.raw`^(.+?)\s+${UNITS}(?:\s+.*)?$`);

/** "Fall 2025", "Spring 2026", "Summer 1 2024", "Summer II 2024", "2025 Fall", "Fall Term 2025". */
const SEASON = String.raw`(Fall|Spring|Summer(?:\s+(?:Term\s+)?(?:1|2|I|II|One|Two))?)`;
export const TERM_HEADING = new RegExp(String.raw`^${SEASON}(?:\s+Term)?\s+(\d{4})(?:\s+Term)?$`, "i");
export const TERM_HEADING_YEAR_FIRST = new RegExp(String.raw`^(\d{4})\s+${SEASON}(?:\s+Term)?$`, "i");

export const SECTION_HEADINGS: Array<[RegExp, "programs" | "transfer" | "test" | "courses"]> = [
  [/^Academic Program History$/i, "programs"],
  [/^Transfer Credits?(?:\s+(?:Summary|History))?$/i, "transfer"],
  [/^Test Credits?(?:\s+(?:Summary|History))?$/i, "test"],
  [/^(?:Beginning of\s+)?Undergraduate (?:Record|Career)$/i, "courses"],
  [/^(?:Course History|Academic Record|Institution Credit)$/i, "courses"],
];

/** Personal header fields. Matched anywhere, because PDFs repeat the header on every page. */
export const PERSONAL_FIELD =
  /^(?:Student\s+)?(?:Name|BU\s*ID|Student\s*ID|ID(?:\s*Number)?|Birth\s*Date|Date\s+of\s+Birth|DOB|Date\s+Printed|Print(?:ed)?\s+Date|Address|Email)\b\s*:?/i;

/** Watermark, title, footer and page furniture. */
export const PAGE_CHROME = [
  /unofficial/i,
  /^Boston University$/i,
  /^Office of the (?:University )?Registrar/i,
  /^Page\s+\d+(?:\s+of\s+\d+)?$/i,
  /^End of (?:Transcript|Record)/i,
  /^[-_=•·*\s]+$/,
  /^U\d{8}$/,
  /^\d{1,2}\/\d{1,2}\/\d{2,4}$/,
];

/** Column header rows above each term table. */
export const COLUMN_HEADER = /^(?:Course|Subject|Test)\s+(?:Description|Title|Subject|Course)\b/i;

/** Term Totals, Cum Totals, GPA and other summary rows. */
export const TOTALS = [
  /\b(?:Term|Cum|Cumulative|Transfer|Test|Combined|Career|Overall|Undergraduate)\s+Totals?\b/i,
  /^Totals?\b/i,
  /\bGPA\b/,
];

/** Dean's List and other honors or standing lines inside the course record. */
export const HONORS = /dean.?s\s+list|\bhonou?rs\b|cum laude|academic standing|good standing|probation|academic warning/i;

export const SPECIAL_TOPIC = /^Special\s+Topics?\s*:\s*(.+)$/i;

export const APPLIED_TOWARD = /\bapplied toward\b/i;

export const INSTITUTION_LINE = [
  /^Transfer Credits?\s+from\s+(.+)$/i,
  /^(?:Institution|Source|School)\s*:\s*(.+)$/i,
];
export const INSTITUTION_WORDS = /\b(?:College|University|Institute|Academy|School)\b/i;

/* Academic Program History */
export const PROGRAM_DATE_LINE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s*:?\s*(.*)$/;
export const PROGRAM_STATUS_PREFIX = /^Status\s*:\s*(.+)$/i;
export const PROGRAM_STATUS_WORDS =
  /^(?:Active in Program|Active|Cancell?ed|Completed Program|Completed|Discontinued|Leave of Absence|Withdrawn|Dismissed|Inactive)\b/i;
export const PROGRAM_PLAN_PREFIX = /^(Major|Minor|Concentration|Specialization)\s*:\s*(.+)$/i;
export const PROGRAM_PLAN_SUFFIX = /^(.+?)\s+(Major|Minor|Concentration|Specialization)$/i;
export const PROGRAM_LABELLED = /^(Degree|Program|Career|College|School)\s*:\s*(.+)$/i;
export const DEGREE_WORDS = /^(?:Bachelor|Master|Doctor|Associate)\b|^B\.?[AS]\.?(?:\s|$)|^BS\b|^BA\b/i;
export const SCHOOL_WORDS =
  /\b(?:College|School|Questrom|Kilachand|Sargent|Wheelock|Pardee|Metropolitan|Faculty|Institute)\b/i;

/* Grades: read only to set status, never kept. */
export const PASSING_GRADES = new Set([
  "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D", "D-", "P", "CR", "S",
]);
export const NOT_COMPLETED_GRADES = new Set([
  "F", "W", "WF", "WP", "WD", "NP", "NC", "U", "AU", "NR", "X",
]);
export const INCOMPLETE_GRADES = new Set(["I", "IN", "INC"]);
export const NO_GRADE = "NG";
