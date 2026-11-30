/**
 * Pure converters from the catalog scrape's rows (bupath-data `data/` JSON and
 * the Supabase tables in its migration) to engine types. No file or network
 * access here; `node/load-bupath-data.ts` reads the files.
 */
import { parseCode, renamedCode } from "./rules";
import { parseStrm } from "./terms";
import { LANGUAGE_DEPTS } from "./timing";
import type {
  AbroadCourse,
  AbroadProgram,
  Course,
  LayerKind,
  ObservedTerm,
  OfferingHistory,
  OfferingRecord,
  PolicyKind,
  ProgramPolicy,
  RequirementSet,
  RuleNode,
} from "./types";
import { BU_RULES } from "./types";

/** A course row as in `courses` / `data/catalog/courses_all.json`. */
export interface CourseRow {
  code: string;
  school_prefix: string;
  dept: string;
  number: string;
  level: number;
  title: string;
  description?: string | null;
  credits: number | null;
  credits_min?: number | null;
  credits_max?: number | null;
  prerequisites?: RuleNode | null;
  prerequisites_parse?: string;
  prerequisites_raw?: string | null;
  corequisites?: RuleNode | null;
  cross_listings?: string[];
  hub_units?: string[];
  attributes?: { type: string; value: unknown }[];
  catalog_years?: string[];
  bulletin_url?: string | null;
}

export function courseFromRow(r: CourseRow): Course {
  const attributes = r.attributes ?? [];
  return {
    code: r.code,
    schoolPrefix: r.school_prefix,
    dept: r.dept,
    number: r.number,
    level: r.level,
    title: r.title,
    description: r.description ?? null,
    credits: r.credits ?? r.credits_min ?? BU_RULES.creditsPerCourse,
    creditsMin: r.credits_min ?? null,
    creditsMax: r.credits_max ?? null,
    ...(r.credits == null && r.credits_min == null ? { variableCredits: true } : {}),
    // a course's own pre-lab (CH 204P for CH 204) runs in the same term: it counts as a corequisite
    prerequisites: withoutCode(withoutSelf(r.prerequisites ?? null, r.code), r.code + "P"),
    prerequisitesParse: (r.prerequisites_parse as Course["prerequisitesParse"]) ?? "none",
    prerequisitesRaw: r.prerequisites_raw ?? null,
    corequisites: withPreLab(withoutSelf(r.corequisites ?? null, r.code), r.prerequisites ?? null, r.code + "P"),
    crossListings: r.cross_listings ?? [],
    hubUnits: r.hub_units ?? [],
    attributes,
    catalogYears: r.catalog_years ?? [],
    repeatable: attributes.some((a) => a.type === "repeatable" && a.value !== false),
    bulletinUrl: r.bulletin_url ?? null,
  };
}

/** A schedule row as in `sections` / `data/schedule/<strm>.json` (only the fields the engine reads). */
export interface SectionRow {
  strm: string;
  course_code: string;
  section: string;
  class_capacity?: number | null;
  enrollment_total?: number | null;
  enrollment_status?: string | null;
  campus_location?: string | null;
  meetings?: { days?: string | null }[] | null;
}

/** Campuses in the U.S.; every other campus_location is a study-abroad site. */
const US_CAMPUS = /^(Charles River|Medical Campus|Extension - USA|Online|Woods Hole|Tanglewood|North Campus|Reformatory|.* - SSW)$/;

/**
 * Courses BU runs only abroad: at least one section at a site abroad, and no
 * U.S. section anyone enrolled in (abroad courses often carry an empty
 * 999-seat Boston listing).
 */
export function abroadOnlyCourses(sections: SectionRow[]): Set<string> {
  const abroad = new Set<string>();
  const home = new Set<string>();
  for (const s of sections) {
    const loc = s.campus_location;
    if (!loc) continue;
    if (!US_CAMPUS.test(loc)) abroad.add(s.course_code);
    else if ((s.enrollment_total ?? 0) > 0) home.add(s.course_code);
  }
  for (const c of home) abroad.delete(c);
  return abroad;
}

/** A row of `terms` / `data/schedule/terms.json`. */
export interface TermRow {
  strm: string;
  label?: string;
  season?: string;
  year?: number;
  complete?: boolean;
  sections_captured?: number;
}

/**
 * Offering history from section rows. A course ran in a term when it has at
 * least one section that is not cancelled and does not have a zero cap.
 */
export function offeringHistoryFromSections(
  sections: SectionRow[],
  terms: TermRow[],
  currentCatalogYear: string,
): OfferingHistory {
  const observed: ObservedTerm[] = terms
    .map((t) => ({ ...parseStrm(t.strm), complete: t.complete ?? (t.sections_captured ?? 1) > 0 }))
    .sort((a, b) => a.strm.localeCompare(b.strm));
  const agg = new Map<string, OfferingRecord>();
  for (const s of sections) {
    if (s.enrollment_status && /cancel/i.test(s.enrollment_status)) continue;
    if (s.class_capacity === 0) continue;
    const k = `${s.course_code}|${s.strm}`;
    const r = agg.get(k) ?? { course: s.course_code, strm: s.strm, sectionCount: 0, totalCapacity: 0, totalEnrollment: 0 };
    r.sectionCount += 1;
    r.totalCapacity = (r.totalCapacity ?? 0) + (s.class_capacity ?? 0);
    r.totalEnrollment = (r.totalEnrollment ?? 0) + (s.enrollment_total ?? 0);
    agg.set(k, r);
  }
  const byCourse = new Map<string, OfferingRecord[]>();
  for (const r of [...agg.values()].sort((a, b) => a.course.localeCompare(b.course) || a.strm.localeCompare(b.strm))) {
    byCourse.set(r.course, [...(byCourse.get(r.course) ?? []), r]);
  }
  return { terms: observed, byCourse, currentCatalogYear, abroadOnly: abroadOnlyCourses(sections) };
}

/** A program record as in `data/catalog/<year>/programs/<id>.json`. */
export interface ProgramFile {
  program_id: string;
  school_id: string;
  name: string;
  kind: string;
  degree?: string | null;
  catalog_year: string;
  bulletin_url?: string | null;
  requirement_status?: string;
  rule_tree: RuleNode | null;
  policies?: { kind: string; text: string; value?: Record<string, unknown> }[];
}

export function layerForProgramKind(kind: string): LayerKind {
  switch (kind) {
    case "major":
    case "concentration":
    case "specialization":
      return "major";
    case "minor":
      return "minor";
    default:
      return "special";
  }
}

export function policiesFrom(rows: ProgramFile["policies"], sourceUrl?: string | null): ProgramPolicy[] {
  return (rows ?? []).map((p) => ({ kind: p.kind as PolicyKind, text: p.text, value: p.value ?? {}, sourceUrl: sourceUrl ?? undefined }));
}

export function requirementSetFromProgram(p: ProgramFile): RequirementSet | null {
  if (!p.rule_tree) return null;
  return {
    id: `${p.program_id}@${p.catalog_year}`,
    layer: layerForProgramKind(p.kind),
    name: p.name,
    tree: p.rule_tree,
    policies: policiesFrom(p.policies, p.bulletin_url),
    sourceUrl: p.bulletin_url ?? undefined,
  };
}

/** An abroad program as in `data/catalog/abroad_programs.json`. */
export interface AbroadRow {
  id: string;
  name: string;
  city?: string | null;
  country?: string | null;
  terms?: string[];
  credits_min?: number | null;
  credits_max?: number | null;
  term_credits?: number | null;
  music_lessons?: boolean;
  bu_courses_listed?: string[];
  hub_offered_raw?: string[];
  areas_of_study?: string[];
  /** The course blocks on the program's pages (`scripts/parse_abroad_courses.py`). */
  courses?: {
    code: string;
    codes?: string[];
    title?: string | null;
    credits?: number | null;
    hub?: string[];
    prerequisites?: RuleNode | null;
    prerequisites_raw?: string | null;
    required?: boolean;
    group?: string | null;
  }[];
}

export function abroadProgramFromRow(r: AbroadRow): AbroadProgram {
  const courses: AbroadCourse[] = (r.courses ?? [])
    .filter((c) => parseCode(c.code))
    .map((c) => ({
      code: c.code,
      codes: c.codes?.length ? c.codes.filter((x) => parseCode(x)) : [c.code],
      title: c.title ?? null,
      credits: c.credits ?? null,
      hub: c.hub ?? [],
      prerequisites: c.prerequisites ?? null,
      prerequisitesRaw: c.prerequisites_raw ?? null,
      required: !!c.required,
      group: c.group ?? null,
    }));
  const listed = courses.length ? courses.flatMap((c) => c.codes) : (r.bu_courses_listed ?? []);
  return {
    id: r.id,
    name: r.name,
    terms: (r.terms ?? []).map((t) => t.toLowerCase()),
    creditsMin: r.credits_min ?? null,
    creditsMax: r.credits_max ?? null,
    termCredits: r.term_credits ?? null,
    musicLessons: !!r.music_lessons,
    offeredCourses: [...new Set(listed)],
    hubOffered: r.hub_offered_raw ?? [],
    courses,
    areas: r.areas_of_study ?? [],
    city: r.city ?? null,
    country: r.country ?? null,
  };
}

/**
 * Courses an abroad program lists that the Bulletin does not (CAS IT 113, Beginning Italian in Arezzo) join the
 * catalog as abroad-only courses, with the title, units, Hub units and prerequisites the program page gives, so
 * the audit can count them toward Hub units and department patterns. The codes listed together for one course
 * are cross-listings of each other.
 */
export function addAbroadCourses(catalog: Map<string, Course>, programs: Iterable<AbroadProgram>): number {
  let added = 0;
  for (const p of [...programs].sort((a, b) => a.id.localeCompare(b.id)))
    for (const e of p.courses ?? [])
      for (const code of e.codes) {
        const have = catalog.get(code);
        if (have) {
          // a course first added from another program picks up the Hub units this one lists
          if (have.attributes.some((a) => a.type === "abroad_listing")) for (const u of e.hub) if (!have.hubUnits.includes(u)) have.hubUnits.push(u);
          continue;
        }
        const pc = parseCode(code)!;
        const credits = e.credits != null && e.credits >= 0 ? e.credits : BU_RULES.creditsPerCourse;
        // a language course past the fourth semester follows it, as at BU (LF 300 Living French in Paris after LF 212)
        const fourth = `${pc.school} ${pc.dept} 212`;
        const langNext = !e.prerequisites && LANGUAGE_DEPTS.includes(pc.dept) && pc.numeric > 212 && pc.numeric < 500 && catalog.has(fourth);
        catalog.set(code, {
          code,
          schoolPrefix: pc.school,
          dept: pc.dept,
          number: pc.number,
          level: Math.floor(pc.numeric / 100) * 100,
          title: e.title ?? code,
          description: null,
          credits,
          creditsMin: credits,
          creditsMax: credits,
          prerequisites: langNext ? { type: "course", course: fourth } : withoutSelf(e.prerequisites, code),
          prerequisitesParse: e.prerequisites || langNext ? "parsed" : e.prerequisitesRaw ? "unparsed" : "none",
          prerequisitesRaw: e.prerequisitesRaw ?? null,
          corequisites: null,
          crossListings: e.codes.filter((x) => x !== code),
          hubUnits: [...e.hub],
          attributes: [{ type: "abroad_listing", value: p.id }],
          catalogYears: [],
          repeatable: false,
          abroadOnly: true,
          bulletinUrl: null,
        });
        added += 1;
      }
  return added;
}

/** A course listed as its own prerequisite is a parse of a note ("ED 410 section C1 open to…"), not a rule. */
/** The tree without one named course. */
function withoutCode(node: RuleNode | null, code: string): RuleNode | null {
  if (!node) return null;
  if (node.type === "course") return node.course === code ? null : node;
  if (!("children" in node) || !Array.isArray(node.children)) return node;
  const kids = node.children.map((c) => withoutCode(c, code)).filter((c): c is RuleNode => c !== null);
  if (kids.length === node.children.length) return node;
  if (!kids.length) return null;
  if (node.type === "all_of" || node.type === "one_of") return kids.length === 1 ? kids[0] : { ...node, children: kids };
  if (node.type === "n_of") return { ...node, n: Math.min(node.n ?? kids.length, kids.length), children: kids } as RuleNode;
  return { ...node, children: kids } as RuleNode;
}

/** Corequisites, with the pre-lab added when the prerequisites name it. */
function withPreLab(coreqs: RuleNode | null, prereqs: RuleNode | null, preLab: string): RuleNode | null {
  const names = (n: RuleNode | null): boolean => !!n && (n.type === "course" ? n.course === preLab : "children" in n && Array.isArray(n.children) && n.children.some(names));
  if (!names(prereqs)) return coreqs;
  const lab: RuleNode = { type: "course", course: preLab };
  if (!coreqs) return lab;
  return { type: "all_of", children: [coreqs, lab] } as RuleNode;
}

function withoutSelf(node: RuleNode | null, code: string): RuleNode | null {
  if (!node) return null;
  // the course itself, under its code or its school's former one (SED ED 412 for WED ED 412)
  if (node.type === "course") return node.course === code || node.course === renamedCode(code) ? null : node;
  if (!("children" in node) || !Array.isArray(node.children)) return node;
  const kids = node.children.map((c) => withoutSelf(c, code)).filter((c): c is RuleNode => c !== null);
  if (kids.length === node.children.length) return node;
  if (!kids.length) return null;
  if (node.type === "all_of" || node.type === "one_of") return kids.length === 1 ? kids[0] : { ...node, children: kids };
  if (node.type === "n_of") return { ...node, n: Math.min(node.n ?? kids.length, kids.length), children: kids } as RuleNode;
  return { ...node, children: kids } as RuleNode;
}

const IN_LANGUAGE_DEPTS = ["LF", "LS", "LI", "LP"];
const IN_ORIGINAL = /\bin the original\b/i;
const LANGUAGE_NAME: Record<string, string> = {
  LC: "(?:Chinese|Mandarin)", LF: "French", LG: "German", LH: "Hebrew", LI: "Italian", LJ: "Japanese", LK: "Korean", LN: "(?:Hindi|Urdu)",
  LP: "Portuguese", LR: "Russian", LS: "Spanish", LT: "Turkish", LY: "Arabic", LZ: "(?:Persian|Farsi)",
};
// titles of courses that study the language itself
const LANGUAGE_STUDY = /\b(through|advanced|intermediate|heritage|kanji|press|readings?|writing|conversation|composition|grammar|classical|literary sinitic|directed study|prose|poetry|year)\b/i;
const IN_ENGLISH = /\bin (?:English )?translation\b|\btaught in English\b|\bin English\b|\bno knowledge of \w+ (?:is )?required\b/i;

function namesDept(node: RuleNode | null, school: string, dept: string): boolean {
  if (!node) return false;
  if (node.type === "course") {
    const p = parseCode(node.course);
    return !!p && p.school === school && p.dept === dept;
  }
  return "children" in node && Array.isArray(node.children) && node.children.some((k) => namesDept(k, school, dept));
}

function hasCondition(node: RuleNode): boolean {
  return node.type === "condition" || ("children" in node && Array.isArray(node.children) && node.children.some(hasCondition));
}

/** Former-school codes in a rule, under the code their course carries now when the catalog lists that one later. */
function currentCodes(node: RuleNode | null, catalog: ReadonlyMap<string, Course>): RuleNode | null {
  if (!node) return null;
  if (node.type === "course") {
    const to = renamedCode(node.course);
    const now = to ? catalog.get(to) : undefined;
    const was = catalog.get(node.course);
    const last = (c: Course | undefined) => [...(c?.catalogYears ?? [])].sort().at(-1) ?? "";
    return now && last(now) > last(was) ? { ...node, course: to! } : node;
  }
  if (!("children" in node) || !Array.isArray(node.children)) return node;
  const kids = node.children.map((k) => currentCodes(k, catalog)!);
  return kids.every((k, i) => k === node.children[i]) ? node : ({ ...node, children: kids } as RuleNode);
}

/**
 * Rules for what the scraped Bulletin leaves out:
 * - a language course past the fourth semester whose prerequisite names no course in its language needs the language's
 *   fourth-semester course (CAS LF 350 after CAS LF 212), as the Bulletin's
 *   "Level 1 Advanced course or equivalent" lines say in words;
 * - a lettered abroad section (CAS LF 343E) that never runs on a US campus is abroad only;
 * - a prerequisite that did not parse but names a class standing ("Restricted to Juniors and Seniors") needs that standing;
 * - prerequisites listed only for graduate students leave an undergraduate with none, and a prerequisite under a
 *   school's former code (SED ED 410) is the course under its current one (WED ED 410);
 * - a course a program lists in several terms, or for more credits than one term carries, is repeatable,
 *   and so is one a program note takes "every term" or "each semester";
 * - the School of Music's applied lessons (CFA ML) and music organizations (CFA MP 600–699) repeat, a term at a time.
 */
export function fillCatalogGaps(catalog: ReadonlyMap<string, Course>, sections: SectionRow[], trees: (RuleNode | null)[] = []): void {
  // a course a program of study lists in several terms ("CFA TH 339 Production (2 terms)") repeats
  const walk = (n: RuleNode | null | undefined) => {
    if (!n) return;
    if (n.type === "pattern" && (n.count ?? 1) > 1) {
      const f = n.filter;
      if (f.school && f.dept && f.min_number != null && f.min_number === f.max_number) {
        const c = catalog.get(`${f.school} ${f.dept} ${f.min_number}`);
        if (c) c.repeatable = true;
      }
    }
    // "Performance and Repertory: 3 units of CFA DA 400" at 1 unit a term asks for the course again
    if (n.type === "credits_from" && n.children.length === 1 && n.children[0].type === "course") {
      const c = catalog.get(n.children[0].course);
      if (c && (c.credits ?? 0) > 0 && n.credits > c.credits) c.repeatable = true;
    }
    // "Applied Organ: taken every term (repeatable)"
    if ("note" in n && typeof n.note === "string" && /\b(every|each) (term|semester)\b|\brepeatable\b/i.test(n.note) && "children" in n && Array.isArray(n.children))
      for (const ch of n.children) if (ch.type === "course") { const c = catalog.get(ch.course); if (c) c.repeatable = true; }
    if ("children" in n && Array.isArray(n.children)) n.children.forEach(walk);
  };
  trees.forEach(walk);
  for (const c of catalog.values()) {
    const p = parseCode(c.code);
    if (p?.school === "CFA" && (p.dept === "ML" || (p.dept === "MP" && p.numeric >= 600 && p.numeric < 700))) c.repeatable = true;
  }
  // a lettered abroad code (CAS LF 344E, Post-Colonial Paris) is home only with someone enrolled in a section that
  // meets on a campus: abroad courses carry empty Boston listings, BU registers students abroad through
  // Extension - USA, and an abroad program's sections list Charles River with no meeting time (AH 374E in Sydney)
  const meets = (s: SectionRow) => !s.meetings || s.meetings.some((m) => !!m.days && m.days !== "TBA");
  const home = new Set(
    sections
      .filter((s) => s.campus_location && US_CAMPUS.test(s.campus_location) && !/^Extension/.test(s.campus_location) && (s.enrollment_total ?? 0) > 0 && meets(s))
      .map((s) => s.course_code),
  );
  for (const c of catalog.values()) {
    const p = parseCode(c.code);
    if (!p) continue;
    if (/\d{3}E$/.test(c.code) && p.school !== "CGS" && !home.has(c.code)) c.abroadOnly = true;
    // prerequisites the Bulletin lists only for graduate students ("Graduate Prerequisites: (WEDSE 706)" on
    // WED SE 515): an undergraduate meets the course's undergraduate ones, and it lists none
    if (c.prerequisites && /^\s*Graduate Prerequisites/i.test(c.prerequisitesRaw ?? "") && !/Undergraduate Prerequisites/i.test(c.prerequisitesRaw ?? "") && !hasCondition(c.prerequisites))
      c.prerequisites = null;
    // a prerequisite named by its school's former code (SED ED 410 for WED ED 412) is the course under its current one
    c.prerequisites = currentCodes(c.prerequisites, catalog);
    c.corequisites = currentCodes(c.corequisites, catalog);
    // "junior or senior standing", "Restricted to Juniors and Seniors" in a prerequisite that did not parse
    if (!c.prerequisites && c.prerequisitesRaw) {
      const m = /\b(sophomore|junior|senior)s?\b/i.exec(c.prerequisitesRaw);
      if (m) c.prerequisites = { type: "condition", condition: "standing", value: m[1].toLowerCase() };
    }
    // and so does one whose prerequisite names no course in its language when it is taught in that language:
    // French, Spanish, Italian and Portuguese courses from the 300 level (LF 458, after the writing seminar only),
    // and any course its description says is in the language ("in the original", "conducted in German")
    const text = `${c.title} ${(c.description ?? "").slice(0, 400)}`;
    const inLanguage = (IN_LANGUAGE_DEPTS.includes(p.dept) && p.numeric >= 300) || IN_ORIGINAL.test(text) || new RegExp(`\\b(?:in|conducted in|taught in) ${LANGUAGE_NAME[p.dept] ?? "\\0"}\\b`, "i").test(text);
    // a course that lists no prerequisite at all counts as language study when it is taught in the language or its
    // title reads as language study ("Japanese through Food Culture", "Advanced Arabic", "Contemporary Russian Press");
    // a culture course taught in English (LC 261 Chinese Religion, LJ 460 Haruki Murakami and His Sources) needs none
    const studiesLanguage = inLanguage || (p.numeric >= 300 && LANGUAGE_STUDY.test(c.title));
    if (LANGUAGE_DEPTS.includes(p.dept) && p.numeric > 212 && p.numeric < 500 && (c.prerequisites ? inLanguage && !namesDept(c.prerequisites, p.school, p.dept) : studiesLanguage) && !IN_ENGLISH.test(text)) {
      const fourth = `${p.school} ${p.dept} 212`;
      if (catalog.has(fourth)) c.prerequisites = c.prerequisites ? { type: "all_of", children: [c.prerequisites, { type: "course", course: fourth }] } : { type: "course", course: fourth };
    }
  }
  // a lettered schedule code (CAS CH 101S, a summer section; CAS EC 322E, an abroad one) stands in for its home course
  const ran = new Map<string, Set<string>>();
  for (const s of sections) {
    if (!/\d[SE]$/.test(s.course_code) || !/^\d{3}[1568]$/.test(s.strm)) continue;
    const season = parseStrm(s.strm).season;
    const set = ran.get(s.course_code) ?? new Set<string>();
    set.add(season.startsWith("summer") ? "summer" : season);
    ran.set(s.course_code, set);
  }
  for (const c of [...catalog.values()].sort((a, b) => a.code.localeCompare(b.code))) {
    if (!/\d[SE]$/.test(c.code)) continue;
    const home = catalog.get(c.code.slice(0, -1));
    if (!home) continue;
    c.variantOf = home.code;
    if (home.variants?.some((v) => v.code === c.code)) continue;
    const order = ["fall", "spring", "summer"];
    (home.variants ??= []).push({ code: c.code, seasons: order.filter((x) => ran.get(c.code)?.has(x)), abroad: !!c.abroadOnly });
  }
}
