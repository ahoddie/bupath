/**
 * College of General Studies (CGS): the two-year core that a CGS student takes
 * before continuing into a degree school for junior and senior years.
 *
 * The calendar comes from the CGS Program of Study page: the program begins in
 * January with a term in Boston, then a six-week summer term (London, or Boston
 * for New England Studies), then the fall and spring of the second year. First-
 * year courses (1xx) go in the first spring, the London-term courses (104) in
 * the summer, and second-year courses (2xx) in fall (x01) and spring (x02).
 *
 * Everything here is fixed rules over term codes and course numbers.
 */
import { audit, buildPool } from "./audit";
import { childrenOf, creditsOf, parseCode } from "./rules";
import { transferYears } from "./standing";
import { nextTerm, parseStrm, strmOf, targetGraduationStrm, termRange } from "./terms";

export { STANDING_CREDITS, transferYears } from "./standing";
import type { CgsPath, Catalog, CourseRecord, Preferences, RequirementSet, RuleNode, Strm, Student } from "./types";

export const CGS_SCHOOL = "CGS";
export const CGS_PROGRAM_ID = "cgs-program-of-study";
/** The CGS core fills years 1 and 2; the continuing school's courses start in year 3. */
export const CGS_CORE_YEARS = 2;
/** Units a CGS student needs by the end of year 2 to continue into a degree school. */
export const CGS_CONTINUATION_UNITS = 63;
/**
 * The CGS Academic Pathways (bu.edu/cgs/resources/academic-advising/academics/pathways/, read 2026-11-28):
 * the majors each school's pathways reach. CAS lists sample pathways and plans its other majors with a CGS advisor.
 */
export const CGS_PATHWAYS: Record<string, string[] | "any"> = {
  cas: "any",
  com: ["com-bs-advertising", "com-bs-film-and-television", "com-bs-journalism", "com-bs-media-science", "com-bs-public-relations"],
  eng: ["eng-bs-biomedical-engineering", "eng-bs-computer-engineering", "eng-bs-electrical-engineering", "eng-bs-mechanical-engineering"],
  cds: ["cds-bs-data-science"],
  sar: ["sar-bs-behavior-and-health", "sar-bs-health-science", "sar-bs-human-physiology", "sar-bs-nutrition", "sar-bs-speech-language-and-hearing-sciences"],
  sha: ["sha-bs-hospitality-administration"],
  questrom: ["questrom-bsba-business-administration"],
  wheelock: ["wheelock-bs-education-and-human-development"],
};

/** A CGS Academic Pathway leads into this major in this school. */
export function cgsPathwayTo(school: string, programId: string | undefined): boolean {
  const p = CGS_PATHWAYS[school];
  return p === "any" || (!!p && !!programId && p.includes(programId));
}

export type { CgsPath };

export interface CgsCalendar {
  /** First spring: the Boston term. */
  spring1: Strm;
  /** The required six-week summer term (Summer 1). */
  summer: Strm;
  fall2: Strm;
  spring2: Strm;
}

/** The CGS terms for an entry term. CGS starts in January; a fall entry starts the core the spring after. */
export function cgsCalendar(entry: Strm): CgsCalendar {
  let s = entry;
  while (parseStrm(s).season !== "spring") s = nextTerm(s);
  const y = parseStrm(s).year;
  return { spring1: s, summer: strmOf("summer1", y), fall2: strmOf("fall", y), spring2: strmOf("spring", y + 1) };
}

export const isCgsCourse = (code: string) => parseCode(code)?.school === CGS_SCHOOL;

/**
 * The core term of a course in the Program of Study outline: 103 first spring,
 * 104 summer, 201 fall of year 2, 202 spring of year 2 (with any section
 * letter, as in CGS RH 104E). Other CGS courses are electives.
 */
export function cgsTermFor(code: string, cal: CgsCalendar): Strm | null {
  const p = parseCode(code);
  if (!p || p.school !== CGS_SCHOOL) return null;
  const n = p.numeric;
  return n === 103 ? cal.spring1 : n === 104 ? cal.summer : n === 201 ? cal.fall2 : n === 202 ? cal.spring2 : null;
}

/**
 * Target graduation: the spring that ends year 4 for a January start (the summer term stands in for a fall).
 * The target counts the whole degree, so a junior transfer aiming for 4 years has 2 years at BU.
 */
export function degreeTarget(student: Pick<Student, "entryStrm" | "prefs" | "cgs"> & { history?: CourseRecord[] }, prefs: Preferences = student.prefs): Strm {
  const springStart = parseStrm(student.entryStrm).season === "spring";
  const years = student.cgs && springStart ? prefs.graduationTargetYears - 0.5 : prefs.graduationTargetYears;
  return targetGraduationStrm(student.entryStrm, Math.max(1, years - transferYears(student)));
}

/** Terms from `from` to the target, with the CGS summer term in them even when summers are off. */
export function degreeTerms(student: Pick<Student, "entryStrm" | "prefs" | "cgs" | "leaves"> & { history?: CourseRecord[] }, from: Strm, prefs: Preferences = student.prefs): Strm[] {
  // nothing is planned before the first semester at BU, or in a term away
  if (student.entryStrm > from) from = student.entryStrm;
  const away = new Set(student.leaves ?? []);
  const target = degreeTarget(student, prefs);
  const out = termRange(from, target, prefs.summer).filter((s) => !away.has(s));
  // a summer abroad is part of the plan whether or not the student takes summer classes at BU
  for (const a of prefs.abroadTerms ?? []) if (a.strm >= from && a.strm <= target && !out.includes(a.strm) && !away.has(a.strm)) out.push(a.strm);
  if (student.cgs) {
    const summer = cgsCalendar(student.entryStrm).summer;
    if (summer >= from && !out.includes(summer)) out.push(summer);
  }
  return out.sort();
}

/**
 * The catalog code for a core course: the code itself or its London section
 * ("CGS RH 104E"), whichever the newest Bulletin lists (the code itself on a tie).
 */
export function cgsCatalogCode(code: string, catalog: Catalog): string {
  const newest = (x: string) => [...(catalog.get(x)?.catalogYears ?? [])].sort().pop() ?? "";
  const london = `${code}E`;
  return catalog.has(london) && newest(london) > newest(code) ? london : code;
}

export interface CgsCoreCourse {
  code: string;
  strm: Strm;
  credits: number;
}

/**
 * The CGS core courses still to take, with their terms. Named courses come
 * straight from the program; a "choose n other HU/SS courses" line takes the
 * first-year course first, then whichever second-year course keeps the fall
 * and spring of year 2 even (the fall course on a tie).
 */
export function cgsCore(student: Student, catalog: Catalog, taken: (code: string) => boolean): CgsCoreCourse[] {
  if (!student.cgs) return [];
  const set = student.programs.find((s) => s.id === student.cgs!.programSetId);
  if (!set) return [];
  const cal = cgsCalendar(student.entryStrm);
  const r = audit({ catalog, sets: [set], pool: buildPool(student.history, null, catalog, { useAP: student.prefs.useAP }) });
  const out: CgsCoreCourse[] = [];
  const has = (code: string) => taken(code) || out.some((o) => o.code === code);
  const add = (code: string) => {
    const strm = cgsTermFor(code, cal);
    if (!strm || has(code)) return false;
    out.push({ code, strm, credits: creditsOf(code, catalog) });
    return true;
  };
  for (const slot of r.sets[0].open) {
    const named = slot.namedOptions.filter((x) => isCgsCourse(x));
    if (named.length && !slot.filters.length) {
      // a named course, or its London section: the catalog's code wins
      const pick = named.map((x) => cgsCatalogCode(x, catalog)).find((x) => slot.accepts(x)) ?? named[0];
      if (!named.some(has)) add(pick);
      continue;
    }
    if (!slot.filters.some((f) => f.school === CGS_SCHOOL)) continue;
    const cands = [...catalog.keys()].filter((x) => isCgsCourse(x) && slot.accepts(x) && cgsTermFor(x, cal) && !has(x)).sort();
    let need = slot.missingCourses;
    const firstYear = cands.filter((x) => cgsTermFor(x, cal) === cal.spring1);
    for (const x of firstYear) if (need > 0 && add(x)) need -= 1;
    while (need > 0) {
      const inTerm = (strm: Strm) => out.filter((o) => o.strm === strm).length;
      const rest = cands.filter((x) => !has(x) && cgsTermFor(x, cal) !== cal.spring1);
      if (!rest.length) break;
      rest.sort((a, b) => inTerm(cgsTermFor(a, cal)!) - inTerm(cgsTermFor(b, cal)!) || a.localeCompare(b));
      add(rest[0]);
      need -= 1;
    }
  }
  return out.sort((a, b) => a.strm.localeCompare(b.strm) || a.code.localeCompare(b.code));
}

/** Credits of the CGS summer term: its core courses, or two summer courses when none is left. */
export function cgsSummerCredits(core: CgsCoreCourse[], summer: Strm): number {
  const c = core.filter((x) => x.strm === summer).reduce((s, x) => s + x.credits, 0);
  return c || 8;
}

/**
 * CGS program course nodes also accept their London-section code: the Bulletin
 * names CGS RH 104 and the schedule lists CGS RH 104E. Patterns that exclude a
 * named course exclude its London section too.
 */
export function withLondonSections(node: RuleNode): RuleNode {
  if (node.type === "course" && isCgsCourse(node.course) && !/[A-Z]$/.test(node.course))
    return { type: "one_of", label: node.label ?? node.course, note: node.note, children: [node, { type: "course", course: `${node.course}E` }] };
  if (node.type === "pattern" && node.filter.exclude?.some(isCgsCourse))
    return { ...node, filter: { ...node.filter, exclude: [...node.filter.exclude, ...node.filter.exclude.filter(isCgsCourse).map((x) => `${x}E`)] } };
  if ("children" in node && Array.isArray(node.children)) return { ...node, children: childrenOf(node).map(withLondonSections) } as RuleNode;
  return node;
}

const course = (c: string): RuleNode => ({ type: "course", course: c });
const PAIR = (a: string, b: string): RuleNode[] => [course(a), course(b)];

/**
 * The CGS Natural Sciences requirement a pathway replaces (the pathway pages, read 2026-11-28): engineering and
 * physics students take Introductory Physics in place of NS 201 and NS 202, chemistry majors General Chemistry,
 * biology and human physiology students BI 108 in place of NS 202, and nutrition students BI 107 and BI 108.
 */
const CGS_SCIENCE: { test: (programId: string) => boolean; children: RuleNode[]; note: string }[] = [
  { test: (id) => id.startsWith("eng-bs-"), children: PAIR("CAS PY 211", "CAS PY 212"), note: "ENG pathway students in good standing take CAS PY 211 and PY 212 in place of CGS NS 201 and NS 202." },
  {
    test: (id) => id === "cas-ba-physics",
    children: [
      { type: "one_of", children: PAIR("CAS PY 211", "CAS PY 251") },
      { type: "one_of", children: PAIR("CAS PY 212", "CAS PY 252") },
    ],
    note: "Physics majors in good standing take Introductory Physics in place of CGS NS 201 and NS 202.",
  },
  { test: (id) => ["cas-ba-chemistry", "cas-ba-chemistry-chemical-biology", "cas-ba-chemistry-materials-and-nanoscience"].includes(id), children: PAIR("CAS CH 109", "CAS CH 110"), note: "Chemistry majors in good standing take CAS CH 109 and CH 110 in place of CGS NS 201 and NS 202." },
  { test: (id) => id === "cas-ba-biology" || id.startsWith("cas-ba-biology-") || id === "sar-bs-human-physiology", children: PAIR("CGS NS 201", "CAS BI 108"), note: "Biology and Human Physiology students take CAS BI 108 in place of CGS NS 202." },
  { test: (id) => id === "sar-bs-nutrition", children: PAIR("CAS BI 107", "CAS BI 108"), note: "Nutrition students take CAS BI 107 and BI 108 in place of CGS NS 201 and NS 202." },
];

/** The CGS core with the Natural Sciences courses the student's pathway takes in place of NS 201 and NS 202. */
export function withPathwayScience(node: RuleNode, programId: string | undefined): RuleNode {
  const rule = programId ? CGS_SCIENCE.find((r) => r.test(programId)) : undefined;
  if (!rule) return node;
  const swap = (n: RuleNode): RuleNode => {
    if (n.type === "all_of" && childrenOf(n).some((c) => c.type === "course" && /^CGS NS 20[12]$/.test(c.course)))
      return { ...n, note: rule.note, children: rule.children };
    if ("children" in n && Array.isArray(n.children)) return { ...n, children: childrenOf(n).map(swap) } as RuleNode;
    return n;
  };
  return swap(node);
}

/**
 * A degree school's writing courses as a CGS student meets them: CGS RH 104 (or its London section) is the
 * first-year writing seminar in place of CAS WR 120, and CGS RH 103 the writing and research seminar in place of WR 15x.
 */
export function withCgsWriting(node: RuleNode): RuleNode {
  const fyw = ["CGS RH 104", "CGS RH 104E"];
  if (node.type === "course" && node.course === "CAS WR 120") return { type: "one_of", label: node.label ?? node.course, note: node.note, children: [node, ...fyw.map(course)] };
  const kids = "children" in node && Array.isArray(node.children) ? childrenOf(node) : null;
  if (node.type === "one_of" && kids?.length && kids.every((c) => c.type === "course")) {
    const codes = kids.map((c) => (c as { course: string }).course);
    if (codes.every((c) => /^CAS WR 15\d$/.test(c))) return { ...node, children: [...kids, course("CGS RH 103")] };
    if (codes.includes("CAS WR 120") && codes.every((c) => /^(CAS WR 1[02]0|KHC ST 111)$/.test(c))) return { ...node, children: [...kids, ...fyw.map(course)] };
  }
  if (kids) return { ...node, children: kids.map(withCgsWriting) } as RuleNode;
  return node;
}

export const isCgsSet = (student: Student, set: RequirementSet) =>
  !!student.cgs && (set.id === student.cgs.programSetId || set.id === student.cgs.schoolSetId);

