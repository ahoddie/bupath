/**
 * BUPath engine types.
 *
 * Rule trees keep the exact field names the catalog scrape writes
 * (bupath-data `rules.tree`, program JSON `rule_tree`, course `prerequisites`),
 * so a tree read from the data loads without conversion. Everything else is
 * camelCase engine state; `adapters.ts` converts the scrape's snake_case rows.
 *
 * Nothing in the engine is probabilistic in the sense of being random: the
 * same input always gives the same output, and every result carries a reason.
 */

// ---------------------------------------------------------------- terms

/** Season names as the scrape writes them (`terms.season`). */
export type Season = "spring" | "summer1" | "summer2" | "fall";

/**
 * PeopleSoft term code, as in the scrape's `terms.strm`: "2" + two-digit year +
 * season digit (1 spring, 5 summer 1, 6 summer 2, 8 fall). "2268" = Fall 2026.
 * Codes sort chronologically as strings.
 */
export type Strm = string;

export interface Term {
  strm: Strm;
  season: Season;
  /** Calendar year the term runs in. */
  year: number;
  label: string;
}

// ---------------------------------------------------------------- HUB

export type HubCode =
  | "PLM" | "AEX" | "HCO" | "SI1" | "SO1" | "SI2" | "SO2" | "QR1" | "QR2"
  | "IIC" | "GCI" | "ETR" | "FYW" | "WRI" | "WIN" | "OSC" | "DME"
  | "CRT" | "RIL" | "TWC" | "CRI";

// ---------------------------------------------------------------- rule trees

interface NodeBase {
  label?: string | null;
  note?: string | null;
  /** A condition on courses counted elsewhere in the program ("at least three must be 300+"), not extra courses. Read from the label when absent. */
  overlap?: boolean;
  /** The same condition as `overlap`, as the hand-entered program files spell it. */
  overlay?: boolean;
  /** When the Bulletin places these courses: in the final year, or inside a window of years ("junior year"). */
  timing?: NodeTiming | null;
  /** Taken every term in residence: the units (or courses, for a node counted in courses) one term at BU holds. A term abroad takes one term's share off. */
  each_term?: number | null;
  source_url?: string | null;
}

/** A requirement's place in the degree, as the program files spell it. */
export interface NodeTiming {
  final_year?: boolean;
  min_year?: number;
  max_year?: number;
}

/** One specific course, code as "CAS CS 111". */
export interface CourseNode extends NodeBase {
  type: "course";
  course: string;
}

export interface AllOfNode extends NodeBase {
  type: "all_of";
  children: RuleNode[];
}

export interface OneOfNode extends NodeBase {
  type: "one_of";
  children: RuleNode[];
}

/** `n` children are needed. A missing `n` is read as "all of them". */
export interface NOfNode extends NodeBase {
  type: "n_of";
  n?: number;
  children: RuleNode[];
}

/** Courses totalling `credits` drawn from the children. */
export interface CreditsFromNode extends NodeBase {
  type: "credits_from";
  credits: number;
  children: RuleNode[];
}

/** Filter keys exactly as in the hand-drafting spec; all optional, combined with AND. */
export interface PatternFilter {
  school?: string;
  dept?: string;
  depts?: string[];
  min_number?: number;
  max_number?: number;
  hub?: HubCode | string;
  attribute?: string;
  exclude?: string[];
  /** Any course (the hand-drafting spec's free-elective filter); other keys narrow it. */
  any_course?: boolean;
  /** School prefixes whose courses do not match ("CGS"). */
  exclude_schools?: string[];
  /** School prefixes, any of which matches (["CAS", "GRS"] for a course renumbered between them). */
  schools?: string[];
  /** Set when the rule could not be expressed with the other keys: the engine cannot evaluate it. */
  free_text?: string;
  /** Only courses taught in the department's language, the later courses of a language sequence. */
  in_language?: boolean;
}

/** Any course matching the filter; `count` courses (default 1) or `credits` credits. */
export interface PatternNode extends NodeBase {
  type: "pattern";
  filter: PatternFilter;
  count?: number;
  credits?: number;
}

/** These may NOT count toward the enclosing requirement (or the whole program, at root). */
export interface ExclusionNode extends NodeBase {
  type: "exclusion";
  children: RuleNode[];
}

/** At most `max` of these (courses, or credits when unit = "credit") may count toward the enclosing requirement. */
export interface MaxFromNode extends NodeBase {
  type: "max_from";
  max: number;
  unit?: "course" | "credit";
  children: RuleNode[];
}

/** Non-course condition; appears in prerequisite trees only. */
export interface ConditionNode extends NodeBase {
  type: "condition";
  condition: "consent" | "standing" | "placement" | "other";
  value?: unknown;
}

export type RuleNode =
  | CourseNode
  | AllOfNode
  | OneOfNode
  | NOfNode
  | CreditsFromNode
  | PatternNode
  | ExclusionNode
  | MaxFromNode
  | ConditionNode;


// ---------------------------------------------------------------- courses

export interface CourseAttribute {
  /** e.g. "cas_divisional", "repeatable", "bulletin_offered", "lab". */
  type: string;
  value: unknown;
}

export interface Course {
  /** "CAS CS 237" */
  code: string;
  schoolPrefix: string;
  dept: string;
  /** "237", "101S" */
  number: string;
  /** 100, 200, ... */
  level: number;
  title: string;
  /** Bulletin description; timing wording ("typically taken in the first year") is read from it. */
  description?: string | null;
  /** Credits used for planning. Variable-credit courses use their minimum unless the record says otherwise. */
  credits: number;
  creditsMin?: number | null;
  creditsMax?: number | null;
  /** The Bulletin lists the credits as variable ("Var", applied lessons): a program's own units for one term decide them. */
  variableCredits?: boolean;
  prerequisites: RuleNode | null;
  prerequisitesParse?: "parsed" | "partial" | "unparsed" | "none";
  prerequisitesRaw?: string | null;
  corequisites: RuleNode | null;
  crossListings: string[];
  hubUnits: string[];
  attributes: CourseAttribute[];
  /** Catalog years whose Bulletin lists the course, e.g. ["2025-2026", "2026-2027"]. */
  catalogYears: string[];
  /** True when the course may be taken more than once for credit. */
  repeatable?: boolean;
  /** True when BU runs it only at a study-abroad site (from schedule campuses). */
  abroadOnly?: boolean;
  /** A lettered schedule code (CAS CH 101S, CAS EC 322E) names this home course. */
  variantOf?: string;
  /** The lettered schedule codes that stand in for this course, with the seasons each ran. */
  variants?: CourseVariant[];
  bulletinUrl?: string | null;
}

export interface CourseVariant {
  code: string;
  /** "fall", "spring", "summer" */
  seasons: string[];
  abroad: boolean;
}

export type Catalog = ReadonlyMap<string, Course>;

// ---------------------------------------------------------------- offering history

/** One term in which the schedule was captured. A term missing here is unknown, not "did not run". */
export interface ObservedTerm extends Term {
  /** False when the scrape got only part of the term's pages; such terms are skipped as evidence. */
  complete: boolean;
}

/** What one course did in one observed term (from the scrape's `course_offerings` view). */
export interface OfferingRecord {
  course: string;
  strm: Strm;
  sectionCount: number;
  totalCapacity?: number | null;
  totalEnrollment?: number | null;
}

export interface OfferingHistory {
  terms: ObservedTerm[];
  /** course code -> records, one per term it ran */
  byCourse: ReadonlyMap<string, OfferingRecord[]>;
  /** Current Bulletin year, e.g. "2026-2027": courses absent from it are treated as no longer listed. */
  currentCatalogYear: string;
  /** Courses that run only abroad: their program lists change year to year, so they stay out of calibration. */
  abroadOnly?: ReadonlySet<string>;
}

export type Confidence = "high" | "medium" | "low";

export type OfferingPattern =
  | "every_term"
  | "every_fall"
  | "every_spring"
  | "fall_only"
  | "spring_only"
  | "summer_only"
  | "alternate_years"
  | "irregular"
  | "new_or_unseen"
  | "not_in_bulletin";

export interface OfferingPrediction {
  course: string;
  strm: Strm;
  /** Calibrated probability that the course runs in that term (what the planner uses). */
  probability: number;
  /** Model probability before calibration. */
  rawProbability: number;
  confidence: Confidence;
  pattern: OfferingPattern;
  /** e.g. "ran 4 of the last 4 falls" */
  reason: string;
}

/** Monotone map from raw to calibrated probability (isotonic regression steps). */
export interface Calibration {
  /** Sorted by `upTo`; a raw probability p maps to the value of the first step with p <= upTo. */
  steps: { upTo: number; value: number }[];
  fittedOn?: string;
}

// ---------------------------------------------------------------- requirements

export type LayerKind = "university" | "hub" | "college" | "major" | "minor" | "special";

export type PolicyKind =
  | "double_count_cap"
  | "forbidden_pairing"
  | "shared_credits"
  | "min_grade"
  | "residency"
  | "second_major_college_layer"
  | "other";

export interface ProgramPolicy {
  kind: PolicyKind;
  /** The Bulletin sentence it came from. */
  text: string;
  /**
   * double_count_cap: { max, unit: "course" | "credit", with?: "major" | "minor" | "any" | <set id> }
   * shared_credits:   { max, unit: "unit" | "credit" | "course" }  (4+1 programs)
   * forbidden_pairing:{ other: <program id or name> }
   */
  value: Record<string, unknown>;
  sourceUrl?: string;
}

export interface RequirementSet {
  /** "<owner_id>@<catalog_year>" in the scrape; any unique id works. */
  id: string;
  layer: LayerKind;
  name: string;
  tree: RuleNode;
  policies: ProgramPolicy[];
  sourceUrl?: string;
  /**
   * Whether a course used here is "spent" for other consuming sets. Defaults:
   * university/hub/college overlay freely (false); major/minor/special consume (true).
   */
  consumes?: boolean;
  /** Whether one course may fill several leaves of this set (true for the HUB, where one course carries several units). */
  reuseWithinSet?: boolean;
  /** For a 4+1 graduate set: courses in terms at or after this term are graduate-only. */
  graduateStartStrm?: Strm;
}

// ---------------------------------------------------------------- student

export type CourseSource = "BU" | "AP" | "IB" | "transfer" | "abroad";
export type CourseStatus = "completed" | "in_progress" | "failed" | "withdrawn";

export interface CourseRecord {
  code: string;
  source: CourseSource;
  status: CourseStatus;
  /** Term taken; AP/IB/transfer records may leave it out (they count as before the first term). */
  strm?: Strm;
  /** Overrides the catalog credits (AP awards, transfer credit). */
  credits?: number;
  /** Pass/fail only. */
  grade?: "pass" | "fail";
}

export type Load = 3 | 4 | "overload";

export interface AbroadTerm {
  strm: Strm;
  programId: string;
}

export interface LockedCourse {
  code: string;
  strm: Strm;
}

export interface Preferences {
  /** Courses per regular term: 3, 4, or overload (5 courses, past the 18-credit line). */
  load: Load;
  summer: boolean;
  /** Count AP and IB credit as courses taken. */
  useAP: boolean;
  abroadTerms: AbroadTerm[];
  /** Years from entry to the bachelor's degree. */
  graduationTargetYears: 4 | 3.5 | 3;
  mustTake: string[];
  locked: LockedCourse[];
  /** Planner places a course only where its offering probability is at least this (default 0.5). */
  offeringThreshold?: number;
}

export interface AbroadProgram {
  id: string;
  name: string;
  /** "fall" | "spring" | "summer" */
  terms: string[];
  creditsMin?: number | null;
  creditsMax?: number | null;
  /** Credits a term on the program holds (the load its pages state, else 16 for a semester and 8 for a summer). */
  termCredits?: number | null;
  /** BU course codes the program offers. Empty means unknown, and every course placed there is flagged. */
  offeredCourses: string[];
  /** HUB areas its courses can carry, when known. */
  hubOffered: string[];
  /** The program's course list, read from its BU Study Abroad pages. Empty when the pages list no BU courses. */
  courses?: AbroadCourse[];
  /** Areas of study the program lists ("Economics", "International Relations"). */
  areas?: string[];
  /** The program gives music majors their lessons and ensembles (London Music with the Royal College of Music). */
  musicLessons?: boolean;
  city?: string | null;
  country?: string | null;
}

/** One course on an abroad program's list. */
export interface AbroadCourse {
  /** The code the planner uses: the first one listed. */
  code: string;
  /** Every code listed for it: cross-listings ("CAS HI 254/IR 306") and paired levels ("CAS IT 113/114"). */
  codes: string[];
  title: string | null;
  /** Units the program page gives, when it gives them. */
  credits: number | null;
  /** BU Hub unit codes the program page lists for it. */
  hub: string[];
  prerequisites: RuleNode | null;
  prerequisitesRaw?: string | null;
  /** Listed under a "Required" heading. */
  required: boolean;
  /** The heading it sits under ("Required Language Course", "Economics"). */
  group: string | null;
}

export interface Student {
  /** First term of enrollment. */
  entryStrm: Strm;
  history: CourseRecord[];
  prefs: Preferences;
  /** Requirement sets in priority order: majors first, then college, minors, special, HUB, university. */
  programs: RequirementSet[];
  /** 4+1: the graduate set id and the graduate year's first term. */
  accelerated?: { gradSetId: string; gradStartStrm: Strm };
  /** College of General Studies: the CGS sets, taken in years 1 and 2 before the continuing school. */
  cgs?: CgsPath;
  /** Fall or spring terms away from BU (gap semesters): nothing is planned in them. */
  leaves?: Strm[];
}

/** The CGS program of study and CGS school set ids, for a student who starts in CGS. */
export interface CgsPath {
  programSetId: string;
  schoolSetId?: string;
}

// ---------------------------------------------------------------- plan

export type TermKind = "regular" | "summer" | "abroad" | "graduate" | "extra";

export interface PlanItem {
  /** Course code, or null for a placeholder slot (free elective, unresolved requirement). */
  code: string | null;
  /** Placeholder text when code is null, e.g. "Free elective". */
  placeholder?: string;
  credits: number;
  locked?: boolean;
  /** Requirement set ids and node paths this item was placed for. */
  for: { setId: string; path: string }[];
  /** The student confirmed (with an advisor) that this course meets the requirements in `for` the audit cannot check. */
  confirmed?: boolean;
  /** Calibrated offering probability in this term, when known. */
  probability?: number;
  reason: string;
  /** For a requirement to confirm with an advisor: BU's wording for it and the page it comes from. */
  note?: string;
  sourceUrl?: string;
}

export interface PlanTerm {
  strm: Strm;
  label: string;
  kind: TermKind;
  abroadProgramId?: string;
  /** The abroad program's name, for showing the term. */
  abroadProgramName?: string;
  items: PlanItem[];
}

export interface PlanFlag {
  code: string;
  courses: string[];
  strm?: Strm;
  reason: string;
}

export interface Plan {
  terms: PlanTerm[];
  flags: PlanFlag[];
  /** Last term with any item, bachelor's terms only. */
  graduationStrm: Strm | null;
  targetGraduationStrm: Strm;
}

// ---------------------------------------------------------------- constants

export interface DegreeRules {
  totalCredits: number;
  fullTimeCredits: number;
  overloadLine: number;
  standardCourses: number;
  creditsPerCourse: number;
  summerCoursesPerSession: number;
}

export const BU_RULES: DegreeRules = {
  totalCredits: 128,
  fullTimeCredits: 12,
  overloadLine: 18,
  standardCourses: 4,
  creditsPerCourse: 4,
  summerCoursesPerSession: 2,
};
