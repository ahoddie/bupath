/**
 * Planner: deterministic semester-by-semester placement.
 *
 * 1. Choose what to take. Must-take courses first, then, layer by layer
 *    (major and college, minors, special programs, HUB), the courses that fill
 *    each open requirement: named options and catalog courses matching the
 *    requirement's patterns, ranked by how many other open requirements they
 *    also fill, how likely they are to run, how many prerequisites they need,
 *    and level. The audit is re-run after each layer so the HUB sees what the
 *    major already covers. Prerequisites and corequisites are added until closed.
 * 2. Place. Locked courses stay where the student put them. The rest go in
 *    topological order (prerequisites before the courses that need them),
 *    must-take first, then courses in longer prerequisite chains, then by layer.
 *    Each goes to the earliest term where its prerequisites are done, there is
 *    room under the load and the 18-credit line, and its offering probability
 *    clears the threshold. If none qualifies, the planner tries a swap with a
 *    course in a better term, else takes the most likely feasible term and
 *    flags it, else opens a term past the target. Moving a course re-flows any
 *    course that needed it.
 * 3. Fill. Free electives top terms up to full time and the degree up to 128.
 */
import { abroadLists, abroadLoad, abroadPlaceholders, chooseAbroadCourses } from "./abroad";
import { codesMatching } from "./catalog-index";
import { LANGUAGE_DEPTS } from "./timing";
import { audit, buildPool, type AuditResult, type OpenSlot } from "./audit";
import { coursesPerTerm } from "./capacity";
import { CGS_CONTINUATION_UNITS, CGS_CORE_YEARS, cgsCalendar, cgsCore, cgsSummerCredits, cgsTermFor, degreeTarget, degreeTerms, isCgsSet, transferYears } from "./cgs";
import { coursesNamed, coursesToMeet, covers, creditsOf, evalPrereq, parseCode, sameCourse } from "./rules";
import { isSummer, nextTerm, parseStrm, termLabel } from "./terms";
import {
  DEFAULT_MIX,
  DEFAULT_TIMING,
  finalYear,
  firstFall,
  homeSchoolOf,
  LEVEL_RULE_IDS,
  mixDistance,
  mixFor,
  nextRegularTerm,
  rulesFor,
  sameDeptLowerFirst,
  timingFromBulletin,
  maxYearFor,
  yearOfStudy,
  type MixCategory,
  type MixTable,
  type TimingRule,
} from "./timing";
import type {
  AbroadProgram,
  Catalog,
  LayerKind,
  OfferingPrediction,
  Plan,
  PlanFlag,
  PlanItem,
  PlanTerm,
  RequirementSet,
  Strm,
  Student,
  TermKind,
  RuleNode,
} from "./types";
import { BU_RULES } from "./types";

/** A course the planner picks for the student (not one a requirement names alone) runs at least this often. */
const AUTO_PICK_MIN = 0.5;

/** ROTC's Army, Navy and Air Force courses. */
const ROTC_COURSE = /^OTP (MS|NS|AS) /;

export type OfferingLookup = (code: string, strm: Strm) => OfferingPrediction;

export interface PlannerOptions {
  /** Offering probability a placement must reach (default: prefs.offeringThreshold ?? 0.5). */
  threshold?: number;
  /** Most terms the planner may add past the target (default 4). */
  maxExtraTerms?: number;
  /** Timing table (default: DEFAULT_TIMING plus rows read from the Bulletin). */
  timing?: TimingRule[];
  /** Term mix table (default: DEFAULT_MIX). */
  mix?: MixTable;
}

export interface PlannerInput {
  catalog: Catalog;
  student: Student;
  /** First term open for planning (the term after the current one). */
  startStrm: Strm;
  offering: OfferingLookup;
  abroadPrograms?: ReadonlyMap<string, AbroadProgram>;
  /** Median fall/spring sections per course: between equal picks, the course BU runs widely (WR 120 over a one-section seminar). */
  typicalSections?: ReadonlyMap<string, number>;
  options?: PlannerOptions;
}

export interface PlannerResult {
  plan: Plan;
  /** Audit of history plus the plan. */
  audit: AuditResult;
}

interface Work {
  code: string;
  credits: number;
  for: { setId: string; path: string }[];
  /** 0 must-take, 1 major/college, 2 minor, 3 special, 4 HUB, 5 prerequisite-only */
  rank: number;
  why: string;
  /** For prerequisites: the course this one leads into. */
  leadsTo?: string;
  graduate: boolean;
}

// majors first: college and Hub requirements count what the major already takes before adding courses
const LAYER_GROUPS: LayerKind[][] = [["major"], ["college"], ["minor"], ["special"], ["hub"]];
const LAYER_RANK: Record<LayerKind, number> = { major: 1, college: 1, minor: 2, special: 3, hub: 4, university: 4 };

interface TermSlot {
  strm: Strm;
  kind: TermKind;
  maxCourses: number;
  maxCredits: number;
  abroad?: AbroadProgram;
  items: PlanItem[];
}

/**
 * A prerequisite as a plan follows it: "CAS CS 210 or consent of instructor" means taking CS 210;
 * consent stays an option only where no course is listed.
 */
function coursePath(node: RuleNode | null | undefined): RuleNode | null | undefined {
  if (!node || !("children" in node) || !Array.isArray(node.children)) return node;
  const kids = node.children.map((c) => coursePath(c)).filter((c): c is RuleNode => !!c);
  if (node.type === "one_of") {
    const real = kids.filter((c) => !(c.type === "condition" && c.condition === "consent"));
    if (real.length && real.length < kids.length) return real.length === 1 ? real[0] : { ...node, children: real };
  }
  return { ...node, children: kids } as RuleNode;
}

/**
 * Plans the degree. A course chosen for a term abroad whose prerequisites the plan around it could not
 * place in time gives way to another from the program's list: the plan runs again without it.
 */
export function planDegree(input: PlannerInput): PlannerResult {
  const excluded = new Set<string>();
  let r = planOnce(input, excluded);
  for (let i = 0; i < 3 && r.brokenAbroad.length; i++) {
    for (const c of r.brokenAbroad) excluded.add(c);
    r = planOnce(input, excluded);
  }
  // a Hub pick that runs past the target gives way to another Hub course, when that plan finishes sooner
  const skipped = new Set<string>();
  for (let i = 0; i < 2 && r.lateHubPicks.length; i++) {
    for (const c of r.lateHubPicks) skipped.add(c);
    const next = planOnce(input, excluded, skipped);
    const errors = (x: typeof r) => x.plan.flags.filter((f) => f.code === "UNPLACED").length + x.audit.sets.reduce((n, a) => n + a.open.filter((o) => !o.unresolved && o.missingCourses > 0).length, 0);
    if (!next.plan.graduationStrm || !r.plan.graduationStrm || next.plan.graduationStrm >= r.plan.graduationStrm || errors(next) > errors(r)) break;
    r = next;
  }
  return { plan: r.plan, audit: r.audit };
}

function planOnce(
  input: PlannerInput,
  excludedAbroad: ReadonlySet<string>,
  skippedPicks: ReadonlySet<string> = new Set(),
): PlannerResult & { brokenAbroad: string[]; lateHubPicks: string[] } {
  const { catalog, student } = input;
  const prefs = student.prefs;
  const threshold = input.options?.threshold ?? prefs.offeringThreshold ?? 0.5;
  // room past the target: three more years, so a heavy double degree still gets every course a term
  const maxExtra = input.options?.maxExtraTerms ?? 6;
  const cpc = BU_RULES.creditsPerCourse;
  const gradId = student.accelerated?.gradSetId;
  const gradStart = student.accelerated?.gradStartStrm;
  const target = degreeTarget(student);
  const flags: PlanFlag[] = [];
  const cr = (code: string) => creditsOf(code, catalog);

  // ------------------------------------------------------------ CGS core: fixed terms in years 1 and 2
  const cgsCal = student.cgs ? cgsCalendar(student.entryStrm) : null;
  const counted = (r: Student["history"][number]) => r.status !== "failed" && r.status !== "withdrawn" && r.grade !== "fail";
  const core = cgsCore(student, catalog, (code) => student.history.some((r) => r.code === code && counted(r)) || prefs.locked.some((l) => l.code === code));
  const coreCodes = new Set(core.map((k) => k.code));

  // ------------------------------------------------------------ terms
  const regularCourses = coursesPerTerm(prefs.load);
  const regularCredits = prefs.load === "overload" ? regularCourses * cpc : BU_RULES.overloadLine;
  const mkTerm = (strm: Strm, kind: TermKind): TermSlot => {
    // the required CGS summer term holds its core courses
    if (cgsCal && strm === cgsCal.summer) {
      const n = core.filter((k) => k.strm === strm).length;
      return { strm, kind: "summer", maxCourses: n || BU_RULES.summerCoursesPerSession, maxCredits: cgsSummerCredits(core, strm), items: [] };
    }
    // a term abroad, fall, spring or summer, holds the program's credit load
    const ab = prefs.abroadTerms.find((a) => a.strm === strm);
    if (ab) {
      const p = input.abroadPrograms?.get(ab.programId);
      const credits = abroadLoad(p);
      return {
        strm,
        kind: "abroad",
        // abroad courses often carry 3 units: the credits bound the term, not the count
        maxCourses: Math.max(1, Math.ceil(credits / 3)),
        maxCredits: credits,
        abroad: p ?? { id: ab.programId, name: ab.programId, terms: [], offeredCourses: [], hubOffered: [] },
        items: [],
      };
    }
    if (isSummer(strm))
      return { strm, kind: "summer", maxCourses: BU_RULES.summerCoursesPerSession, maxCredits: BU_RULES.summerCoursesPerSession * cpc, items: [] };
    return { strm, kind, maxCourses: regularCourses, maxCredits: regularCredits, items: [] };
  };
  const terms: TermSlot[] = degreeTerms(student, input.startStrm).map((s) => mkTerm(s, "regular"));
  // a course an abroad program lists runs there in its term; everywhere else the offering model says
  const abroadAt = new Map(terms.filter((t) => t.kind === "abroad").map((t) => [t.strm, t]));
  const baseOffering = input.offering;
  const offering: OfferingLookup = (code, strm) => {
    const t = abroadAt.get(strm);
    if (t && abroadLists(t.abroad, code))
      return { course: code, strm, probability: 1, rawProbability: 1, confidence: "high", pattern: "irregular", reason: `${t.abroad!.name} offers it` };
    return baseOffering(code, strm);
  };
  const gradTerms: TermSlot[] = [];
  if (gradStart) {
    gradTerms.push(mkTerm(gradStart, "graduate"), mkTerm(nextTerm(gradStart, false), "graduate"));
  }
  let extraAdded = 0;
  const addExtraTerm = (): TermSlot | null => {
    if (extraAdded >= maxExtra) return null;
    const last = terms[terms.length - 1]?.strm ?? target;
    let s = nextTerm(last, false);
    const away = new Set(student.leaves ?? []);
    for (;;) {
      if (gradStart && s >= gradStart && s <= gradTerms[gradTerms.length - 1].strm) s = nextTerm(s, false);
      else if (away.has(s)) s = nextTerm(s, false);
      else break;
    }
    const t = mkTerm(s, "extra");
    terms.push(t);
    extraAdded += 1;
    return t;
  };

  // ------------------------------------------------------------ fixed: history and locked
  const history = student.history.filter(
    (r) => r.status !== "failed" && r.status !== "withdrawn" && r.grade !== "fail" && (prefs.useAP || (r.source !== "AP" && r.source !== "IB")),
  );
  const historyCodes = new Set(history.map((r) => r.code));
  // the audit's own pool: a course entered twice (transfer and AP) counts once
  const historyCredits = buildPool(student.history, null, catalog, { useAP: prefs.useAP }).reduce((s, c) => s + c.credits, 0);

  const allTerms = () => [...terms, ...gradTerms].sort((a, b) => a.strm.localeCompare(b.strm));
  const termOf = (strm: Strm) => allTerms().find((t) => t.strm === strm);
  const placedAt = new Map<string, Strm>();
  const lockedCodes = new Set<string>();

  for (const l of prefs.locked) {
    let t = termOf(l.strm);
    if (!t) {
      t = mkTerm(l.strm, l.strm > target ? "extra" : "regular");
      terms.push(t);
      terms.sort((a, b) => a.strm.localeCompare(b.strm));
    }
    t.items.push({ code: l.code, credits: cr(l.code), locked: true, for: [], probability: offering(l.code, l.strm).probability, reason: "You set this term." });
    placedAt.set(l.code, l.strm);
    lockedCodes.add(l.code);
  }

  // ------------------------------------------------------------ 1. choose courses
  const chosen = new Map<string, Work>();
  const isTaken = (code: string) => historyCodes.has(code) || chosen.has(code) || lockedCodes.has(code);
  // the same course under another code: a cross-listing, or a lettered variant (CS 411E) with the same title
  const baseOf = (code: string) => code.replace(/(\d)[A-Z]$/, "$1");
  const sameAs = (a: string, b: string) => {
    if (sameCourse(a, b, catalog)) return true;
    if (baseOf(a) !== baseOf(b)) return false;
    const ta = catalog.get(a)?.title, tb = catalog.get(b)?.title;
    return !!ta && ta === tb;
  };
  const hasEquivalent = (code: string) =>
    [...historyCodes, ...chosen.keys(), ...lockedCodes].some((o) => o !== code && sameAs(code, o));

  const planSoFar = (): Plan => ({
    terms: [
      {
        strm: input.startStrm,
        label: "",
        kind: "regular",
        items: [...lockedCodes, ...chosen.keys()].map((code) => ({ code, credits: cr(code), for: [], reason: "" })),
      },
    ],
    flags: [],
    graduationStrm: null,
    targetGraduationStrm: target,
  });
  // graduate courses must carry a graduate-term strm so the audit keeps them out of the bachelor's
  const poolNow = () => {
    const plan = planSoFar();
    plan.terms.push({
      strm: gradStart ?? "2999",
      label: "",
      kind: "graduate",
      items: plan.terms[0].items.filter((i) => chosen.get(i.code!)?.graduate),
    });
    plan.terms[0].items = plan.terms[0].items.filter((i) => !chosen.get(i.code!)?.graduate);
    return buildPool(student.history, plan, catalog, { useAP: prefs.useAP, gradStartStrm: gradStart });
  };
  // the audit before placement depends only on the chosen courses: the same choice reuses its audit
  const auditMemo = new Map<string, AuditResult>();
  const runAudit = (): AuditResult => {
    const key = [...chosen.values()].map((w) => (w.graduate ? "g:" : "") + w.code).sort().join("|");
    let a = auditMemo.get(key);
    if (!a) {
      if (auditMemo.size > 64) auditMemo.clear();
      a = audit({ catalog, sets: student.programs, pool: poolNow(), accelerated: student.accelerated });
      auditMemo.set(key, a);
    }
    return a;
  };

  const bestProb = (code: string) => {
    let best = 0;
    for (const t of allTerms()) best = Math.max(best, baseOffering(code, t.strm).probability);
    return best;
  };
  // courses kept for students in a program: the Core Curriculum, Kilachand, CGS
  // and Metropolitan College (evening and part-time courses) for its own students
  const inKhc = student.programs.some((p) => p.id.startsWith("khc"));
  const inMet = student.programs.some((p) => p.id.startsWith("met-") || p.id === "school-met" || /^school-met\b/.test(p.id));
  // the Core Curriculum (its minor, or a Core section a program names) opens CAS CC courses
  const inCore = student.programs.some((p) => /core-curriculum/.test(p.id));
  // Questrom's Cross-Functional Core (QST SM 323, 16 credits) is the business school's own junior semester
  const inQst = student.programs.some((p) => p.id.startsWith("questrom-") || /^school-questrom\b/.test(p.id));
  const programOnly = (code: string) =>
    !historyCodes.has(code) && !prefs.mustTake.includes(code) && !lockedCodes.has(code) &&
    ((/^CAS CC /.test(code) && !inCore) || (/^KHC /.test(code) && !inKhc) || (/^CGS /.test(code) && !cgsCal) || (/^MET /.test(code) && !inMet) || (code === "QST SM 323" && !inQst));
  // between requisite options, a course that runs every term and in many sections (WR 120 over a one-section seminar)
  const avoidRank = (code: string) =>
    (programOnly(code) ? 50 : 0) + 1 - bestProb(code) + 0.5 / (1 + (input.typicalSections?.get(code) ?? 0));
  /** Courses a pick brings with it: its whole unmet prerequisite and corequisite chain (one with no plannable path counts as 4). */
  const prereqGap = (code: string) => {
    const done = new Set([...historyCodes, ...chosen.keys(), ...lockedCodes]);
    const extra = new Set<string>();
    // prerequisites and corequisites both come along, each with its own chain
    const walk = (c: string, depth: number): number => {
      if (depth > 5) return 0;
      let n = 0;
      for (const tree of [coursePath(catalog.get(c)?.prerequisites), catalog.get(c)?.corequisites]) {
        if (!tree) continue;
        const need = coursesToMeet(tree, { catalog, done: new Set([...done, ...extra, c]), creditsEarned: 999 }, avoidRank);
        if (need === null) {
          n += 4;
          continue;
        }
        for (const x of need) {
          if (extra.has(x)) continue;
          extra.add(x);
          n += 1 + walk(x, depth + 1);
        }
      }
      return n;
    };
    return walk(code, 0);
  };

  for (const code of prefs.mustTake) {
    if (isTaken(code)) continue;
    chosen.set(code, { code, credits: cr(code), for: [], rank: 0, why: "You chose to take this course", graduate: false });
  }
  for (const k of core)
    if (!isTaken(k.code)) chosen.set(k.code, { code: k.code, credits: k.credits, for: [], rank: 1, why: "Part of the CGS core", graduate: false });

  const home = homeSchoolOf(student);
  const timing = input.options?.timing ?? [...DEFAULT_TIMING, ...timingFromBulletin(student.programs, catalog)];
  // a language course starts or continues a sequence: a Hub pick stays in a language the student already studies
  const isLanguageCourse = (code: string) => {
    const c = catalog.get(code);
    return !!c && c.dept !== "LT" && LANGUAGE_DEPTS.includes(c.dept) && c.level < 300 && !/\bin (english )?translation\b/i.test(c.title ?? "");
  };
  const studiesLanguage = (code: string) => {
    const dept = code.slice(0, 6);
    return [...historyCodes, ...chosen.keys(), ...lockedCodes, ...prefs.mustTake].some((x) => x.startsWith(dept) && isLanguageCourse(x));
  };
  // the student's interests: the departments their majors, minors and programs name
  const interestDepts = new Set(
    student.programs
      .filter((p) => p.layer !== "hub" && p.layer !== "university")
      .flatMap((p) => JSON.stringify(p.tree).match(/\b[A-Z]{3} [A-Z]{2}(?= \d{3})/g) ?? []),
  );
  /** How well a course suits a Hub unit: offered often, no prerequisites to add, close to the student's interests, otherwise an intro course. */
  const hubPref = (code: string) => {
    const c = catalog.get(code);
    const level = c?.level ?? 100;
    const widely = Math.min(3, Math.log2(1 + (input.typicalSections?.get(code) ?? 0))) * 0.5;
    const rs = rulesFor(code, timing, catalog, home);
    const timed = rs.some((r) => !LEVEL_RULE_IDS.has(r.id)) ? 6 : 0;
    // a first-year seminar that runs in none of the year-1 terms left (EN 120 is fall only) gives way to one that does (WR 120)
    const yearOne = rs.some((r) => r.kind === "first_fall" || (r.kind === "year_window" && r.maxYear === 1));
    const misses = yearOne && !allTerms().some((t) => t.kind === "regular" && yearOfStudy(student.entryStrm, t.strm, !!student.cgs, transferYears(student)) === 1 && baseOffering(code, t.strm).probability >= threshold) ? 20 : 0;
    return bestProb(code) * 5 - timed - misses - prereqGap(code) * 12 - Math.max(0, cpc - cr(code)) * 1.5 + (interestDepts.has(code.slice(0, 6)) ? 3 : 0) - (level - 100) / 50 + widely;
  };
  /**
   * The fewest Hub courses that cover the open Hub units. A course counts toward every unit it carries,
   * so one course with three units beats three with one each; ties go to hubPref.
   */
  const hubCover = (slots: OpenSlot[], allOpen: OpenSlot[]): { code: string; slots: OpenSlot[] }[] => {
    const need = slots.map((s) => Math.max(1, s.missingCourses));
    const pool = new Set<string>();
    for (const s of slots) for (const code of candidatesFor(s, allOpen).slice(0, 40)) pool.add(code);
    const covers = new Map<string, number[]>();
    const pref = new Map<string, number>();
    for (const code of pool) {
      if (isTaken(code) || hasEquivalent(code)) continue;
      covers.set(code, slots.flatMap((s, i) => (s.accepts(code) ? [i] : [])));
      pref.set(code, hubPref(code));
    }
    const gain = (code: string, left: number[]) => covers.get(code)!.filter((i) => left[i] > 0).length;
    // greedy cover first: an upper bound for the search
    const greedy = (): string[] => {
      const left = [...need];
      const out: string[] = [];
      while (left.some((x) => x > 0)) {
        let best: string | null = null;
        for (const code of covers.keys())
          if (!out.includes(code) && gain(code, left) > 0 && (!best || gain(code, left) > gain(best, left) || (gain(code, left) === gain(best, left) && pref.get(code)! > pref.get(best)!)))
            best = code;
        if (!best) break;
        out.push(best);
        for (const i of covers.get(best)!) left[i] -= 1;
      }
      return out;
    };
    let best = greedy();
    const score = (xs: string[]) => xs.reduce((t, c) => t + pref.get(c)!, 0);
    const units = need.reduce((a, b) => a + b, 0);
    const widest = Math.max(1, ...[...covers.values()].map((v) => v.length));
    // the courses for each unit, widest first: the search branches on the unit with the fewest
    const byUnit = slots.map((_, i) =>
      [...covers.keys()].filter((c) => covers.get(c)!.includes(i)).sort((a, b) => covers.get(b)!.length - covers.get(a)!.length || pref.get(b)! - pref.get(a)!),
    );
    let steps = 0;
    const search = (picked: string[], left: number[]) => {
      if (++steps > 3000) return;
      const remaining = left.reduce((a, b) => a + Math.max(0, b), 0);
      if (!remaining) {
        if (picked.length < best.length || (picked.length === best.length && score(picked) > score(best))) best = [...picked];
        return;
      }
      if (picked.length + Math.ceil(remaining / widest) > best.length) return;
      let at = -1;
      left.forEach((x, i) => {
        if (x > 0 && (at < 0 || byUnit[i].length < byUnit[at].length)) at = i;
      });
      const options = byUnit[at]
        .filter((c) => !picked.includes(c))
        .slice(0, 24)
        .sort((a, b) => gain(b, left) - gain(a, left) || pref.get(b)! - pref.get(a)!)
        .slice(0, 8);
      for (const c of options) {
        for (const i of covers.get(c)!) left[i] -= 1;
        picked.push(c);
        search(picked, left);
        picked.pop();
        for (const i of covers.get(c)!) left[i] += 1;
      }
    };
    if (units > 1) search([], [...need]);
    return best.map((code) => ({ code, slots: covers.get(code)!.map((i) => slots[i]) }));
  };

  // first-year writing is timed for every student, so it marks no seminar as a majors-only course
  const SHARED_RULE_IDS = new Set(["first-year-writing"]);
  const majorsTimed = (code: string) =>
    !interestDepts.has(code.slice(0, 6)) && rulesFor(code, timing, catalog, home).some((r) => !LEVEL_RULE_IDS.has(r.id) && !SHARED_RULE_IDS.has(r.id) && r.kind === "year_window");
  // a program's home department: the one most of its named courses come from ("ENG ME" for Mechanical Engineering)
  // a course one of the student's programs places in given years (an honors thesis in the final year)
  // comes in through that program, with its timing, rather than as a home-department elective
  const timedCodes = new Set<string>();
  {
    const walk = (n: RuleNode | undefined, timed: boolean) => {
      if (!n) return;
      const here = timed || !!n.timing;
      if (n.type === "course" && here) timedCodes.add(n.course);
      if ("children" in n && Array.isArray(n.children)) n.children.forEach((c) => walk(c, here));
    };
    for (const p of student.programs) walk(p.tree, false);
  }
  const homeDeptOf = new Map<string, string | null>();
  const homeDept = (setId: string): string | null => {
    if (!homeDeptOf.has(setId)) {
      const tree = student.programs.find((p) => p.id === setId)?.tree;
      const counts = new Map<string, number>();
      const walk = (n: RuleNode | undefined) => {
        if (!n) return;
        if (n.type === "course") counts.set(n.course.slice(0, 6), (counts.get(n.course.slice(0, 6)) ?? 0) + 1);
        if ("children" in n && Array.isArray(n.children)) n.children.forEach(walk);
      };
      walk(tree);
      const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
      homeDeptOf.set(setId, top && top[1] >= 3 ? top[0] : null);
    }
    return homeDeptOf.get(setId)!;
  };
  const candidatesFor = (slot: OpenSlot, allOpen: OpenSlot[]): string[] => {
    const named = slot.namedOptions;
    const gradOk = slot.filters.some((f) => (f.min_number ?? 0) >= 500);
    const matching = [...new Set(slot.filters.flatMap((f) => codesMatching(f, catalog)))].sort();
    // 500-level courses are open to undergraduates: a list with too few lower-level courses
    // (MET's urban affairs offerings are all 500-level) takes them too
    const lower = matching.filter((code) => catalog.get(code)!.level < 500);
    const fromFilters = gradOk ? matching : lower.length >= Math.max(1, slot.missingCourses) * 2 ? lower : matching.filter((code) => catalog.get(code)!.level < 600);
    const fits = [...new Set([...named, ...fromFilters])].filter(
      (code) => slot.accepts(code) && (!isTaken(code) || catalog.get(code)?.repeatable) && !hasEquivalent(code) && !catalog.get(code)?.abroadOnly && !programOnly(code) &&
        (slot.layer !== "hub" || !skippedPicks.has(code)) &&
        // a schedule variant ("CAS BI 315S", a summer section) stands in for its home course only when the list names it
        (named.includes(code) || baseOf(code) === code || !catalog.has(baseOf(code))) &&
        // a CGS core course (103, 104, 201, 202) runs in its own core term: only the student's own core takes one
        !(cgsCal && cgsTermFor(code, cgsCal) && !coreCodes.has(code)),
    );
    // a course BU's course list lacks (an old code a program still lists) only when the listed ones run short
    const listed = fits.filter((code) => catalog.has(code));
    if (listed.length >= Math.max(1, slot.missingCourses)) fits.splice(0, fits.length, ...listed);
    // a Hub unit starts no new language: one the student already studies, or a course outside the languages
    // and takes no course the Bulletin times for its own majors ("a workshop for majors, sophomore year")
    const outsideLanguages = slot.layer === "hub" ? fits.filter((code) => named.includes(code) || ((!isLanguageCourse(code) || studiesLanguage(code)) && !majorsTimed(code))) : fits;
    const all = outsideLanguages.length >= Math.max(1, slot.missingCourses) ? outsideLanguages : fits;
    // a course picked for the student runs at least half the time; a slot with too few such courses keeps them all
    const likely = all.filter((code) => bestProb(code) >= AUTO_PICK_MIN);
    const cands = likely.length >= Math.max(1, slot.missingCourses) ? likely : all;
    const score = (code: string) => {
      const others = allOpen.filter((o) => o !== slot && !o.unresolved && o.accepts(code)).length;
      const variant = baseOf(code) !== code ? 2 : 0;
      // each course a pick brings along costs more than one other requirement it also covers
      // a short course (3 credits) leaves the degree a credit short later on
      const short = Math.max(0, cpc - cr(code));
      const widely = Math.min(3, Math.log2(1 + (input.typicalSections?.get(code) ?? 0))) * 0.5;
      // among a program's open electives, its own department's courses come first, as an advisor would suggest
      const home = slot.layer === "major" || slot.layer === "minor" ? homeDept(slot.setId) : null;
      const own = home && code.startsWith(home + " ") && !timedCodes.has(code) && (catalog.get(code)?.level ?? 100) < 500 ? 2 : 0;
      return others * 10 + bestProb(code) * 5 - prereqGap(code) * 12 - short * 1.5 - (catalog.get(code)?.level ?? 100) / 200 - variant + widely + own;
    };
    const scored = cands.map((code) => ({ code, s: score(code) }));
    scored.sort((a, b) => b.s - a.s || a.code.localeCompare(b.code));
    return scored.map((x) => x.code);
  };

  // ------------------------------------------------------------ terms abroad: the program's courses first
  // (abroad.ts): they count toward the requirements like locked courses, so the rest of the plan works around them
  const abroadFixed = new Map<string, Strm>();
  {
    const before = transferYears(student);
    const yearAt = (strm: Strm) => yearOfStudy(student.entryStrm, strm, !!student.cgs, before);
    const lastYr = finalYear(student);
    const timedOk = (code: string, strm: Strm) =>
      rulesFor(code, timing, catalog, home).every((r) => {
        if (LEVEL_RULE_IDS.has(r.id)) return true;
        const y = yearAt(strm);
        if (r.kind === "year_window") {
          const maxY = maxYearFor(r, code, !!student.cgs, before + 1);
          if (maxY != null && yearAt(input.startStrm) > maxY) return true;
          return !((r.minYear != null && y < r.minYear) || (maxY != null && y > maxY));
        }
        if (r.kind === "first_fall") return false;
        if (r.kind === "final_year") return y >= lastYr;
        return true;
      });
    for (const t of terms.filter((x) => x.kind === "abroad" && x.abroad).sort((a, b) => a.strm.localeCompare(b.strm))) {
      const program = t.abroad!;
      chooseAbroadCourses({
        catalog,
        program,
        load: t.maxCredits,
        open: () => runAudit().sets.flatMap((x) => x.open),
        usable: (code) =>
          !isTaken(code) && !hasEquivalent(code) && !excludedAbroad.has(code) && !programOnly(code) && (catalog.get(code)?.level ?? 0) < 600 &&
          !(cgsCal && cgsTermFor(code, cgsCal) && !coreCodes.has(code)) && timedOk(code, t.strm),
        gap: (code) => prereqGap(code),
        interest: (code) => interestDepts.has(code.slice(0, 6)),
        known: () => [...historyCodes, ...chosen.keys(), ...[...lockedCodes].filter((c) => abroadFixed.get(c) !== t.strm)],
        add: (pick) => {
          lockedCodes.add(pick.code);
          abroadFixed.set(pick.code, t.strm);
          placedAt.set(pick.code, t.strm);
          t.items.push({ code: pick.code, credits: cr(pick.code), for: pick.slots.map((o) => ({ setId: o.setId, path: o.path })), probability: 1, reason: pick.reason });
        },
      });
    }
  }

  const placeholders: { label: string; credits: number; for: { setId: string; path: string }; graduate: boolean; note?: string; sourceUrl?: string }[] = [];
  // slots with no course found, reported only if still open once choosing is done
  const noCandidate = new Map<string, string>();
  // "any course" slots (CGS's electives outside CGS) fill last, from what the other requirements already chose
  let anyCoursePass = false;
  const fillLayers = (sets: RequirementSet[], graduate: boolean) => {
    for (const group of LAYER_GROUPS) {
      const ids = new Set(sets.filter((s) => group.includes(s.layer)).map((s) => s.id));
      if (!ids.size) continue;
      for (let round = 0; round < 3; round++) {
        const a = runAudit();
        const allOpen = a.sets.flatMap((s) => s.open);
        // conditions ("three of these at the 300 level") first: their picks also count toward the requirement they sit in
        const open = allOpen
          .filter((o) => ids.has(o.setId) && (anyCoursePass || !o.filters.some((f) => f.any_course)))
          .sort((x, y) => Number(y.overlap) - Number(x.overlap));
        const conditionPicks: { setId: string; code: string }[] = [];
        let added = 0;
        // a Hub course counts toward each of its units: a pick made this round for one unit
        // already covers any later unit it also carries
        const pickedThisRound: string[] = [];
        if (group.includes("hub") && !anyCoursePass) {
          const hubSlots = open.filter((o) => !o.unresolved && sets.find((x) => x.id === o.setId)?.layer === "hub");
          for (const { code, slots } of hubCover(hubSlots, allOpen)) {
            chosen.set(code, {
              code,
              credits: cr(code),
              for: slots.map((o) => ({ setId: o.setId, path: o.path })),
              rank: LAYER_RANK.hub,
              why: `Fills ${slots.map((o) => o.label).join(", ")} (BU Hub)`,
              graduate,
            });
            added += 1;
          }
          // the next round checks the cover against the audit and fills anything left one unit at a time
          if (added) continue;
        }
        for (const slot of open) {
          if (slot.unresolved) {
            // a check on courses counted elsewhere ("one premodern course") adds no course of its own
            if (round === 0 && !anyCoursePass && !slot.overlap)
              for (let i = 0; i < Math.max(1, slot.missingCourses); i++)
                placeholders.push({ label: `To confirm with an advisor: ${slot.label}`, credits: cpc, for: { setId: slot.setId, path: slot.path }, graduate, note: slot.note, sourceUrl: slot.sourceUrl });
            continue;
          }
          let needCourses = slot.missingCourses;
          let needCredits = slot.missingCredits;
          if (sets.find((x) => x.id === slot.setId)?.layer === "hub")
            for (const code of pickedThisRound)
              if (slot.accepts(code)) {
                needCourses -= 1;
                needCredits -= cr(code);
              }
          if (!slot.overlap)
            for (let k = conditionPicks.length - 1; k >= 0; k--) {
              const p = conditionPicks[k];
              if (p.setId !== slot.setId || !slot.accepts(p.code) || (needCourses <= 0 && needCredits <= 0)) continue;
              needCourses -= 1;
              needCredits -= cr(p.code);
              conditionPicks.splice(k, 1);
            }
          // picks under a cap ("at most one from outside the department") stop once it is full
          const capUsed = new Map<string, number>();
          // and courses outside the cap come first, leaving its room to the requirements that need it
          const cands = candidatesFor(slot, allOpen);
          const ordered = [...cands.filter((c) => !slot.capFor(c)), ...cands.filter((c) => slot.capFor(c))];
          for (const code of ordered) {
            if (needCourses <= 0 && needCredits <= 0) break;
            if (isTaken(code) || hasEquivalent(code)) continue;
            const cap = slot.capFor(code);
            if (cap) {
              if ((capUsed.get(cap.id) ?? 0) >= cap.room) continue;
              capUsed.set(cap.id, (capUsed.get(cap.id) ?? 0) + 1);
            }
            const set = sets.find((s) => s.id === slot.setId)!;
            chosen.set(code, {
              code,
              credits: cr(code),
              for: [{ setId: slot.setId, path: slot.path }],
              rank: LAYER_RANK[set.layer],
              why: `Fills ${slot.group && slot.group !== slot.label ? `${slot.group}: ` : ""}${slot.label} (${set.name})`,
              graduate,
            });
            needCourses -= 1;
            needCredits -= cr(code);
            added += 1;
            pickedThisRound.push(code);
            if (slot.overlap) conditionPicks.push({ setId: slot.setId, code });
          }
          if (needCourses > 0 && round === 2) noCandidate.set(`${slot.setId}|${slot.path}`, `No course found for ${slot.label} (${slot.setId})`);
        }
        if (!added) break;
      }
    }
  };
  fillLayers(
    student.programs.filter((s) => s.id !== gradId),
    false,
  );
  anyCoursePass = true;
  fillLayers(
    student.programs.filter((s) => s.id !== gradId),
    false,
  );
  if (gradId) fillLayers(student.programs.filter((s) => s.id === gradId), true);

  // a pick the audit counts nowhere (a cap such as "no more than three outside the department"
  // turned it away) only adds a course: drop it
  {
    const used = new Set(runAudit().assignments.map((x) => x.code));
    // picks made for a requirement only: your own choices and the CGS core stay
    for (const [code, w] of [...chosen]) if (w.rank > 0 && w.for.length && !used.has(code)) chosen.delete(code);
    const stillOpen = new Set(runAudit().sets.flatMap((x) => x.open.filter((o) => o.missingCourses > 0).map((o) => `${o.setId}|${o.path}`)));
    for (const [k, reason] of noCandidate) if (stillOpen.has(k)) flags.push({ code: "NO_CANDIDATE", courses: [], reason });
  }

  // prerequisite and corequisite closure
  for (let pass = 0; pass < 10; pass++) {
    let added = 0;
    for (const w of [...chosen.values(), ...[...lockedCodes].map((code) => ({ code, graduate: false }) as Work)]) {
      const c = catalog.get(w.code);
      if (!c) continue;
      const doneNow = new Set([...historyCodes, ...chosen.keys(), ...lockedCodes]);
      // a CGS London section (CGS RH 104E) meets a requisite that names the Boston code (CGS RH 104)
      for (const x of [...doneNow]) if (/^CGS .*\dE$/.test(x)) doneNow.add(x.slice(0, -1));
      const rank = (x: string) => (doneNow.has(x) ? 0 : avoidRank(x));
      for (const [tree, kind] of [
        [coursePath(c.prerequisites), "prerequisite"],
        [c.corequisites, "corequisite"],
      ] as const) {
        if (!tree) continue;
        const need = coursesToMeet(tree, { catalog, done: doneNow, creditsEarned: 999 }, rank);
        if (need === null) {
          flags.push({ code: "PREREQ_UNPLANNABLE", courses: [w.code], reason: `Could not find courses that meet the ${kind}s of ${w.code}` });
          continue;
        }
        for (const p of need) {
          if (isTaken(p) || hasEquivalent(p)) continue;
          chosen.set(p, { code: p, credits: cr(p), for: [], rank: 5, why: `${kind === "prerequisite" ? "Prerequisite" : "Corequisite"} for ${w.code}`, leadsTo: w.code, graduate: w.graduate });
          added += 1;
        }
      }
    }
    if (!added) break;
  }

  // trim: a pick whose removal opens no requirement and costs no other course a prerequisite
  // is an extra course (a second route to the same requirement, or one the counting no longer needs)
  {
    const shortfall = () => runAudit().sets.reduce((n, x) => n + x.missingCredits + x.unresolvedCredits, 0);
    const met = () => {
      const done = new Set([...historyCodes, ...chosen.keys(), ...lockedCodes]);
      const ok = new Set<string>();
      for (const code of chosen.keys())
        [coursePath(catalog.get(code)?.prerequisites), catalog.get(code)?.corequisites].forEach((tree, i) => {
          if (!tree || evalPrereq(tree, { catalog, done, creditsEarned: 999 }).met) ok.add(`${code}|${i}`);
        });
      return ok;
    };
    const first = runAudit();
    let base = first.sets.reduce((n, x) => n + x.missingCredits + x.unresolvedCredits, 0);
    let baseMet = met();
    // only picks their own requirement no longer counts, and prerequisite-only courses
    const usedFor = new Set(first.assignments.map((a) => `${a.code}|${a.setId}`));
    const suspect = (code: string, w: Work) => !w.for.length || !w.for.some((f) => usedFor.has(`${code}|${f.setId}`));
    // later picks first: prerequisites and second routes come after the requirement picks they serve
    for (const code of [...chosen.keys()].reverse()) {
      const w = chosen.get(code)!;
      if (w.rank === 0 || coreCodes.has(code) || prefs.mustTake.includes(code) || !suspect(code, w)) continue;
      chosen.delete(code);
      const now = shortfall();
      const nowMet = met();
      if (now <= base && [...baseMet].every((k) => k.startsWith(`${code}|`) || nowMet.has(k))) {
        base = now;
        baseMet = nowMet;
      } else chosen.set(code, w);
    }
    // each pick says what it counts toward now, not the slot it was first picked for
    const counts = new Map<string, { setId: string; path: string }[]>();
    for (const a of runAudit().assignments) counts.set(a.code, [...(counts.get(a.code) ?? []), { setId: a.setId, path: a.path }]);
    for (const [code, w] of chosen) {
      const now = counts.get(code);
      if (w.for.length && now?.length) chosen.set(code, { ...w, for: now });
    }
  }

  // ------------------------------------------------------------ 2. place
  const codesChosen = [...chosen.keys()].sort();
  const deps = new Map<string, string[]>(); // course -> chosen courses its tree names
  const hubPatterns = (n: RuleNode | null | undefined, out: string[] = []): string[] => {
    if (!n) return out;
    if (n.type === "pattern" && typeof n.filter.hub === "string") out.push(n.filter.hub);
    if ("children" in n && Array.isArray(n.children)) for (const c of n.children) hubPatterns(c, out);
    return out;
  };
  for (const code of codesChosen) {
    const pre = coursePath(catalog.get(code)?.prerequisites);
    const named = coursesNamed(pre);
    const hubs = hubPatterns(pre);
    // a prerequisite met by an equivalent pick (BI 218 for BI 203) still orders the chain
    deps.set(code, codesChosen.filter((x) => x !== code && (named.has(x) || [...named].some((n) => sameAs(n, x) || covers(x, n)) || hubs.some((h) => catalog.get(x)?.hubUnits?.includes(h)))));
  }
  const dependents = (code: string) => codesChosen.filter((x) => deps.get(x)!.includes(code));
  const height = new Map<string, number>();
  const h = (code: string, seen = new Set<string>()): number => {
    if (height.has(code)) return height.get(code)!;
    if (seen.has(code)) return 0;
    seen.add(code);
    const v = dependents(code).reduce((m, d) => Math.max(m, 1 + h(d, seen)), 0);
    height.set(code, v);
    return v;
  };
  codesChosen.forEach((x) => h(x));
  const coreqMemo = new Map<string, string[]>();
  const coreqOf = (code: string) => {
    let out = coreqMemo.get(code);
    if (out) return out;
    const tree = catalog.get(code)?.corequisites;
    const named = tree ? coursesNamed(tree) : new Set<string>();
    // the corequisite itself, its equivalent (CH 218 for CH 203), or its CGS London section
    out = tree ? codesChosen.filter((x) => x !== code && (named.has(x) || (/^CGS .*\dE$/.test(x) && named.has(x.slice(0, -1))) || [...named].some((n) => sameAs(n, x)))) : [];
    coreqMemo.set(code, out);
    return out;
  };

  // ---- pacing and composition inputs
  const mix = mixFor(prefs.load, home, input.options?.mix ?? DEFAULT_MIX);
  const lastYear = finalYear(student);
  const fall1 = firstFall(student.entryStrm);
  const yearsBefore = transferYears(student);
  const yearOf = (strm: Strm) => yearOfStudy(student.entryStrm, strm, !!student.cgs, yearsBefore);

  // mix category of each course: what it counts toward in an audit of the whole selection
  const layerOf = new Map(student.programs.map((p) => [p.id, p.layer]));
  const catOf = new Map<string, MixCategory>();
  const continuingCodes = new Set<string>();
  {
    const a = runAudit();
    const direct = new Map<string, MixCategory>();
    for (const code of [...codesChosen, ...lockedCodes]) {
      const ls = a.assignments.filter((x) => x.code === code).map((x) => layerOf.get(x.setId)!);
      if (ls.includes("major")) direct.set(code, "major");
      else if (ls.some((l) => l === "college" || l === "hub")) direct.set(code, "requirement");
      else if (ls.length) direct.set(code, "flexible");
    }
    // prerequisite-only courses take the category of what they lead to
    const resolve = (code: string, seen = new Set<string>()): MixCategory => {
      const d = direct.get(code);
      if (d) return d;
      if (seen.has(code)) return "flexible";
      seen.add(code);
      const ds = chosen.has(code) ? dependents(code).map((x) => resolve(x, seen)) : [];
      return ds.includes("major") ? "major" : ds.includes("requirement") ? "requirement" : "flexible";
    };
    for (const code of [...codesChosen, ...lockedCodes]) catOf.set(code, resolve(code));
    // CGS: courses for the school the student continues into
    const contSets = new Set(student.programs.filter((p) => p.layer === "college" && !isCgsSet(student, p)).map((p) => p.id));
    for (const x of a.assignments) if (contSets.has(x.setId)) continuingCodes.add(x.code);
  }
  // a prescribed major (Engineering's four major courses a term) raises the per-term cap to what it needs
  const majorCap = (() => {
    const n = [...catOf.values()].filter((c) => c === "major").length;
    const regular = terms.filter((t) => t.kind === "regular").length || 1;
    const load = prefs.load === "overload" ? 5 : Number(prefs.load);
    return Math.min(load, Math.max(mix.maxMajor, Math.ceil(n / regular) + 1));
  })();
  const itemCat = (i: PlanItem): MixCategory => {
    if (i.code) return catOf.get(i.code) ?? "flexible";
    const l = i.for[0] ? layerOf.get(i.for[0].setId) : undefined;
    return l === "major" ? "major" : l === "college" || l === "hub" ? "requirement" : "flexible";
  };
  const mixCounts = (t: TermSlot): Record<MixCategory, number> => {
    const c = { major: 0, requirement: 0, flexible: 0 };
    // first-year writing and FY 101 keep their own year: they leave the term's mix to everything else
    for (const i of t.items) if (i.credits > 0 && !(i.code && earlyTimed(i.code))) c[itemCat(i)] += 1;
    return c;
  };

  // ---- timing rules
  // a course's own year rule (writing, capstone, a program's timing) wins over the level defaults
  const rulesMemo = new Map<string, TimingRule[]>();
  const rulesOf = (code: string) => {
    let out = rulesMemo.get(code);
    if (out) return out;
    const rs = rulesFor(code, timing, catalog, home);
    const own = rs.some((r) => !LEVEL_RULE_IDS.has(r.id) && (r.kind === "year_window" || r.kind === "final_year" || r.kind === "first_fall"));
    out = own ? rs.filter((r) => !LEVEL_RULE_IDS.has(r.id)) : rs;
    rulesMemo.set(code, out);
    return out;
  };
  const seqKey = (code: string) => {
    const p = parseCode(code);
    return p ? `${p.school} ${p.dept}` : code;
  };
  /** The course just before `code` in its sequence (taken or placed), with its term. */
  const seqPrev = (code: string, rule: TimingRule): { code: string; strm?: Strm } | null => {
    const me = parseCode(code);
    if (!me) return null;
    const cands: { code: string; strm?: Strm; n: number }[] = [];
    for (const r of history) {
      const p = parseCode(r.code);
      if (p && seqKey(r.code) === seqKey(code) && p.numeric < me.numeric && ruleMatchesCode(rule, r.code)) cands.push({ code: r.code, strm: r.strm, n: p.numeric });
    }
    for (const [c, strm] of placedAt) {
      const p = parseCode(c);
      if (p && seqKey(c) === seqKey(code) && p.numeric < me.numeric && ruleMatchesCode(rule, c)) cands.push({ code: c, strm, n: p.numeric });
    }
    cands.sort((a, b) => b.n - a.n);
    // the course right before it is the one its prerequisites name: a culture course (CAS LG 235) follows none
    const named = [...coursesNamed(catalog.get(code)?.prerequisites ?? null)];
    const linked = cands.filter((x) => named.some((n) => sameCourse(n, x.code, catalog)));
    return linked[0] ?? null;
  };
  /** Courses with a first-year timing rule (first fall, year 1, WR 15x after the seminar). */
  const earlyMemo = new Map<string, boolean>();
  const earlyTimed = (code: string) => {
    let v = earlyMemo.get(code);
    if (v === undefined)
      earlyMemo.set(code, (v = rulesOf(code).some((r) => r.kind === "first_fall" || (r.kind === "year_window" && r.maxYear === 1) || r.id === "second-year-writing")));
    return v;
  };
  const ruleMatchesCode = (rule: TimingRule, code: string) => rulesFor(code, [rule], catalog, home).length > 0;
  /** CGS: major and continuing-school courses start in year 3; the ones other planned courses build on may come earlier. */
  const cgsWaits = (code: string, t: TermSlot) =>
    !!student.cgs &&
    yearOf(t.strm) <= CGS_CORE_YEARS &&
    !coreCodes.has(code) &&
    (catOf.get(code) === "major" || continuingCodes.has(code)) &&
    (height.get(code) ?? 0) === 0;
  const timingOk = (code: string, t: TermSlot, levels = true): boolean => {
    if (cgsWaits(code, t)) return false;
    for (const r of rulesOf(code)) {
      if (!levels && LEVEL_RULE_IDS.has(r.id)) continue;
      const y = yearOf(t.strm);
      const maxYear = maxYearFor(r, code, !!student.cgs, yearsBefore + 1);
      if (r.kind === "year_window" && ((r.minYear != null && y < r.minYear) || (maxYear != null && y > maxYear))) {
        // a window already behind the student cannot be met; take the earliest term instead
        if (maxYear != null && yearOf(input.startStrm) > maxYear) continue;
        return false;
      }
      if (r.kind === "first_fall" && t.strm !== fall1 && fall1 >= input.startStrm) return false;
      if (r.kind === "final_year" && y < lastYear) return false;
      if (r.kind === "consecutive_sequence") {
        const prev = seqPrev(code, r);
        if (prev?.strm) {
          const want = nextRegularTerm(prev.strm);
          if (want >= input.startStrm && t.strm !== want) return false;
        }
      }
    }
    return true;
  };

  /** The timing rules that hold a course back (minimum years, the final year, the CGS wait, a language sequence): moving earlier only risks these. */
  const earlyEnough = (code: string, t: TermSlot): boolean => {
    if (cgsWaits(code, t)) return false;
    const y = yearOf(t.strm);
    for (const r of rulesOf(code)) {
      if (r.kind === "year_window" && r.minYear != null && y < r.minYear) return false;
      if (r.kind === "final_year" && y < lastYear) return false;
      if (r.kind === "consecutive_sequence") {
        const prev = seqPrev(code, r);
        if (prev?.strm && nextRegularTerm(prev.strm) >= input.startStrm && t.strm !== nextRegularTerm(prev.strm)) return false;
      }
    }
    return true;
  };

  // ---- chain slack: a course with h dependents in a chain needs h regular terms after it
  const regularStrms = terms.filter((t) => t.kind !== "summer" && t.strm <= target).map((t) => t.strm);
  const slackOk = (code: string, t: TermSlot) => {
    if (t.strm > target) return true;
    const after = regularStrms.filter((s) => s > t.strm).length;
    return after >= Math.min(height.get(code) ?? 0, regularStrms.length - 1);
  };
  const capOk = (code: string, t: TermSlot) =>
    catOf.get(code) !== "major" || t.kind === "summer" || mixCounts(t).major < majorCap;

  // topological order with priority: must-take, chains (longest first), then layer, lower level first
  const order: string[] = [];
  const indeg = new Map(codesChosen.map((x) => [x, deps.get(x)!.length]));
  const key = (x: string) => {
    const w = chosen.get(x)!;
    // a Hub or elective pick with a prerequisite waits for the major's chains unless one of them needs it
    const inChain = height.get(x)! > 0 || (deps.get(x)!.length > 0 && w.rank <= 2);
    const firstYear = earlyTimed(x);
    const group = w.rank === 0 ? 0 : firstYear ? 0.5 : inChain ? 1 : w.rank + 1;
    return [group, -height.get(x)!, parseCode(x)?.numeric ?? 0, x] as const;
  };
  const cmp = (a: string, b: string) => {
    const ka = key(a);
    const kb = key(b);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2] || ka[3].localeCompare(kb[3]);
  };
  const ready = codesChosen.filter((x) => indeg.get(x) === 0);
  const visited = new Set<string>();
  while (order.length < codesChosen.length) {
    if (!ready.length) {
      // a cycle in the data: release the smallest remaining course
      const rest = codesChosen.filter((x) => !visited.has(x)).sort(cmp);
      ready.push(rest[0]);
    }
    ready.sort(cmp);
    const x = ready.shift()!;
    if (visited.has(x)) continue;
    visited.add(x);
    order.push(x);
    for (const d of dependents(x)) {
      indeg.set(d, indeg.get(d)! - 1);
      if (indeg.get(d) === 0 && !visited.has(d)) ready.push(d);
    }
  }

  const creditsIn = (t: TermSlot) => t.items.reduce((s, i) => s + i.credits, 0);
  // the course load counts full-size courses; 1- and 2-credit ensembles and labs ride along under the credit line
  const FULL_SIZE = 3;
  // ROTC's courses meet on top of a full load, in their own year and season (MS 301 in the fall of year 3)
  const isRotc = (code: string | null) => !!code && ROTC_COURSE.test(code);
  const seat = (code: string | null, credits: number) => credits >= FULL_SIZE && !isRotc(code);
  const countIn = (t: TermSlot) => t.items.filter((i) => seat(i.code, i.credits)).length;
  const rotcIn = (t: TermSlot) => t.items.reduce((s, i) => s + (isRotc(i.code) ? i.credits : 0), 0);
  // fall and spring terms plan at the standard load; overload room opens only
  // when a required course has no other term (stretch), and electives never use it
  const stretchable = (t: TermSlot) => t.kind === "regular" || t.kind === "extra";
  const stdCourses = (t: TermSlot) => (stretchable(t) ? Math.min(t.maxCourses, BU_RULES.standardCourses) : t.maxCourses);
  const stdCredits = (t: TermSlot) => (stretchable(t) ? Math.min(t.maxCredits, BU_RULES.overloadLine + rotcIn(t)) : t.maxCredits);
  let stretch = false;
  const capCourses = (t: TermSlot) => (stretch ? t.maxCourses : stdCourses(t));
  const capCredits = (t: TermSlot) => (stretch ? t.maxCredits : stdCredits(t));
  const hasRoom = (t: TermSlot, codes: string[]) =>
    countIn(t) + codes.filter((c) => seat(c, cr(c))).length <= capCourses(t) &&
    creditsIn(t) + codes.reduce((s, c) => s + cr(c), 0) <= capCredits(t);
  const doneBefore = (strm: Strm) => {
    const s = new Set(history.filter((r) => !r.strm || r.strm < strm).map((r) => r.code));
    let credits = history.filter((r) => !r.strm || r.strm < strm).reduce((x, r) => x + creditsOf(r.code, catalog, r.credits), 0);
    // fall, spring and abroad terms count at their full load: free electives fill them later
    for (const t of allTerms())
      if (t.strm < strm) {
        let here = 0;
        for (const i of t.items) {
          if (i.code) s.add(i.code);
          here += i.credits;
        }
        const full = t.kind === "abroad" ? t.maxCredits : stretchable(t) ? Math.min(stdCredits(t), stdCourses(t) * cpc) : 0;
        credits += Math.max(here, full);
      }
    return { done: s, credits };
  };
  const prereqOk = (code: string, strm: Strm) => {
    const tree = coursePath(catalog.get(code)?.prerequisites);
    if (!tree) return true;
    const { done, credits } = doneBefore(strm);
    return evalPrereq(tree, { catalog, done, creditsEarned: credits }).met;
  };
  const termAllows = (t: TermSlot, code: string) => {
    if (t.kind === "abroad") return !!t.abroad?.offeredCourses.includes(code);
    return true;
  };
  const candidateTerms = (w: Work) => (w.graduate ? gradTerms : terms).slice().sort((a, b) => a.strm.localeCompare(b.strm));

  const sameDeptPlaced = (code: string) => [...placedAt.keys()].filter((o) => o !== code && sameDeptLowerFirst(o, code) !== null);
  /** Score of putting `code` in term `t` (higher is better): offering, mix, spread, pace, level order. */
  const score = (code: string, t: TermSlot, idx: number) => {
    const cat = catOf.get(code) ?? "flexible";
    const p = offering(code, t.strm).probability;
    const before = mixCounts(t);
    const after = { ...before, [cat]: before[cat] + 1 };
    let sc = 3 * p - 2 * (mixDistance(after, mix) - mixDistance(before, mix));
    if (t.kind === "summer") sc -= 1.5;
    if (cat !== "major" && t.kind !== "graduate") {
      // first-year writing and FY 101 have their own year, so they leave room for the rest of the category
      const sameYear = allTerms()
        .filter((u) => u.kind !== "graduate" && yearOf(u.strm) === yearOf(t.strm))
        .reduce((n, u) => n + u.items.filter((i) => i.credits > 0 && itemCat(i) === cat && !(i.code && earlyTimed(i.code))).length, 0);
      sc -= 0.75 * Math.max(0, sameYear + 1 - 2 * Math.max(1, mix[cat]));
    }
    sc -= idx * (0.1 + 0.5 * Math.min(height.get(code) ?? 0, 3));
    for (const o of sameDeptPlaced(code)) {
      const os = placedAt.get(o)!;
      if (sameDeptLowerFirst(o, code) && os >= t.strm) sc -= os === t.strm ? 0.5 : 1.5;
      if (sameDeptLowerFirst(code, o) && os <= t.strm) sc -= os === t.strm ? 0.5 : 1.5;
    }
    return sc;
  };

  const putIn = (t: TermSlot, code: string, reason: string, p: number) => {
    const w = chosen.get(code)!;
    t.items.push({ code, credits: w.credits, for: w.for, probability: p, reason });
    placedAt.set(code, t.strm);
  };
  const removeFrom = (code: string) => {
    const strm = placedAt.get(code);
    if (!strm) return;
    const t = termOf(strm)!;
    t.items = t.items.filter((i) => i.code !== code);
    placedAt.delete(code);
  };
  // one short sentence on why the course sits in this term ("Counts toward" already lists the requirements)
  const list = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, 2).join(", ")} and others`);
  const timingSay = (r: TimingRule): string => {
    switch (r.id) {
      case "first-year-writing": return "Writing seminars belong in your first year.";
      case "first-year-experience": return "This runs in your first fall.";
      case "second-year-writing": return "Follows your first-year writing seminar.";
      case "language-sequence": return "Keeps your language courses back to back.";
      case "capstone": return "Capstones come in your final year.";
      default: return r.minYear ? `The Bulletin places it in year ${r.minYear}.` : "Follows the Bulletin's timing.";
    }
  };
  const patternSay = (pred: OfferingPrediction, t: TermSlot): string => {
    const season = parseStrm(t.strm).season;
    if (pred.pattern === "fall_only" && season === "fall") return "BU offers it in the fall.";
    if (pred.pattern === "spring_only" && season === "spring") return "BU offers it in the spring.";
    if (pred.pattern === "summer_only" && season.startsWith("summer")) return "BU offers it in the summer.";
    return t.kind === "summer" ? "Fits well in a summer term." : "Fits well in this term.";
  };
  const describe = (code: string, t: TermSlot, pred: OfferingPrediction) => {
    const w = chosen.get(code)!;
    if (coreCodes.has(code)) return cgsCal && t.strm === cgsCal.summer ? "CGS students take a summer term after their first spring." : "Part of the CGS core.";
    const after = deps.get(code)!.filter((d) => placedAt.has(d)).sort();
    const picked = w.rank === 0 && !w.for.length ? "You picked this course. " : "";
    if (pred.probability < threshold) return `${picked}BU rarely runs it this term, so check the schedule before registering.`;
    const rs = rulesOf(code).filter((r) => !LEVEL_RULE_IDS.has(r.id));
    if (rs.length) return `${picked}${timingSay(rs[0])}`;
    if (after.length && w.leadsTo) return `${picked}Comes after ${list(after)} and leads into ${w.leadsTo}.`;
    if (after.length) return `${picked}Comes after ${list(after)}.`;
    if (w.leadsTo) return `${picked}Leads into ${w.leadsTo}.`;
    return picked ? picked.trim() : patternSay(pred, t);
  };

  // a locked course that needs `code` and would no longer have it in time
  const lockedDependent = (code: string, newStrm: Strm) =>
    [...lockedCodes].some((l) => coursesNamed(catalog.get(l)?.prerequisites).has(code) && placedAt.get(l)! <= newStrm);
  // re-place every course whose prerequisites broke after `code` moved, down the chain
  const reflow = (code: string, depth: number) => {
    for (const d of dependents(code)) {
      if (!placedAt.has(d) || lockedCodes.has(d) || prereqOk(d, placedAt.get(d)!)) continue;
      // courses that take d as a corequisite move with it
      const holders = coreqHolders(d).filter((x) => placedAt.has(x) && !lockedCodes.has(x));
      removeFrom(d);
      holders.forEach(removeFrom);
      place(d, depth + 1);
      reflow(d, depth + 1);
      for (const x of holders) place(x, depth + 1);
    }
  };

  const FAIR_CHANCE = 0.3;
  interface Tier {
    timing: boolean;
    cap: boolean;
    slack: boolean;
    threshold: boolean;
    /** a fair chance (30%) is enough */
    fair?: boolean;
  }
  const TIERS: Tier[] = [
    { timing: true, cap: true, slack: true, threshold: true },
    { timing: true, cap: true, slack: false, threshold: true },
    { timing: true, cap: false, slack: false, threshold: true },
    // keeping the year (a 500-level course from year 3) beats a surer offering in the wrong year
    { timing: true, cap: false, slack: false, threshold: true, fair: true },
    { timing: false, cap: false, slack: false, threshold: true },
    // a course that never clears the threshold still keeps its timing (a spring-only intro course stays early)
    { timing: true, cap: false, slack: false, threshold: false },
    { timing: false, cap: false, slack: false, threshold: false },
  ];
  // a corequisite already placed comes in the same term or earlier
  // and a course another placed course needs as a corequisite stays in that course's term or earlier
  const holderMemo = new Map<string, string[]>();
  const coreqHolders = (code: string) => {
    let out = holderMemo.get(code);
    if (!out) holderMemo.set(code, (out = codesChosen.filter((x) => x !== code && coreqOf(x).includes(code))));
    return out;
  };
  const coreqOk = (code: string, t: TermSlot) =>
    coreqOf(code).every((x) => !placedAt.has(x) || placedAt.get(x)! <= t.strm) &&
    coreqHolders(code).every((x) => !placedAt.has(x) || placedAt.get(x)! >= t.strm);
  // a course an abroad pick needs comes in a term before it (the last tier lets it go, and the plan runs again without the pick)
  const abroadByMemo = new Map<string, Strm | null>();
  const abroadBy = (code: string): Strm | null => {
    let by = abroadByMemo.get(code);
    if (by !== undefined) return by;
    by = null;
    for (const [a, s] of abroadFixed) {
      const named = new Set([...coursesNamed(coursePath(catalog.get(a)?.prerequisites)), ...coursesNamed(catalog.get(a)?.corequisites ?? null)]);
      if ((named.has(code) || [...named].some((n) => sameAs(n, code))) && (!by || s < by)) by = s;
    }
    abroadByMemo.set(code, by);
    return by;
  };
  // and a course that takes an abroad pick as its corequisite comes in that term or after it
  const abroadAfterMemo = new Map<string, Strm | null>();
  const abroadAfter = (code: string): Strm | null => {
    let after = abroadAfterMemo.get(code);
    if (after !== undefined) return after;
    after = null;
    const named = coursesNamed(catalog.get(code)?.corequisites ?? null);
    for (const [a, s] of abroadFixed) if ((named.has(a) || [...named].some((n) => sameAs(n, a))) && (!after || s > after)) after = s;
    abroadAfterMemo.set(code, after);
    return after;
  };
  const LAST_TIER = TIERS[TIERS.length - 1];
  const fits = (code: string, t: TermSlot, tier: Tier, group: string[], needRoom = true) =>
    termAllows(t, code) &&
    (tier === LAST_TIER || [code, ...group].every((g) => { const by = abroadBy(g), after = abroadAfter(g); return (!by || t.strm < by) && (!after || t.strm >= after); })) &&
    // summer holds courses that actually run in summer
    (t.kind !== "summer" || [code, ...group].every((g) => offering(g, t.strm).probability >= 0.2)) &&
    // a corequisite placed alongside needs its own prerequisites met too (ME 358 with ME 360)
    [code, ...group].every((g) => prereqOk(g, t.strm)) &&
    coreqOk(code, t) &&
    (!needRoom || hasRoom(t, group)) &&
    (!tier.timing || timingOk(code, t)) &&
    (!tier.cap || capOk(code, t)) &&
    (!tier.slack || slackOk(code, t)) &&
    (!tier.threshold || [code, ...group].every((g) => offering(g, t.strm).probability >= (tier.fair ? Math.min(threshold, FAIR_CHANCE) : threshold)));

  const place = (code: string, depth = 0): void => {
    if (placedAt.has(code) || depth > 20) return;
    const w = chosen.get(code)!;
    const group = [code, ...coreqOf(code).filter((x) => !placedAt.has(x) && x !== code)];
    const cands = candidateTerms(w);
    const finish = (t: TermSlot, extraReason = "") => {
      for (const g of group) {
        const pred = offering(g, t.strm);
        putIn(t, g, "", pred.probability);
        const it = t.items[t.items.length - 1];
        it.reason = describe(g, t, pred) + extraReason;
      }
      reflow(code, depth);
    };
    const best = (tier: Tier) => {
      const ok = cands.map((t, idx) => ({ t, idx })).filter(({ t }) => fits(code, t, tier, group));
      if (!ok.length) return null;
      ok.sort((a, b) => score(code, b.t, b.idx) - score(code, a.t, a.idx) || a.t.strm.localeCompare(b.t.strm));
      return ok[0].t;
    };

    const first = best(TIERS[0]);
    if (first) return finish(first);

    // swap: a term that meets every rule but is full; move out a course that has another good term
    for (const t of cands) {
      if (!fits(code, t, TIERS[1], group, false)) continue;
      // an intro course may also take the place of an upper-level course with nothing waiting on it
      const levelOf = (c: string) => parseCode(c)?.numeric ?? 0;
      const introSwap = (c: string) => levelOf(code) < 200 && levelOf(c) >= 300 && !(height.get(c) ?? 0) && !coreqHolders(c).length;
      // a course with a Bulletin timing rule ("in the final year") may take the place of one with none
      const timed = (c: string) => rulesOf(c).some((r) => !LEVEL_RULE_IDS.has(r.id));
      const timedSwap = (c: string) => timed(code) && !timed(c) && !coreqHolders(c).length;
      const movable = t.items
        // a corequisite of the course coming in stays beside it
        .filter((i) => i.code && !i.locked && chosen.has(i.code) && !coreCodes.has(i.code) && !coreqOf(i.code).length && !coreqOf(code).includes(i.code) &&
          (chosen.get(i.code)!.rank >= w.rank || introSwap(i.code) || timedSwap(i.code)))
        .sort((a, b) => (chosen.get(b.code!)!.rank - chosen.get(a.code!)!.rank) || a.code!.localeCompare(b.code!));
      for (const m of movable) {
        const mc = m.code!;
        const mw = chosen.get(mc)!;
        removeFrom(mc);
        const target2 = candidateTerms(mw).find(
          (u) => u.strm !== t.strm && fits(mc, u, TIERS[1], [mc]) && slackOk(mc, u) && !dependents(mc).includes(code) && !lockedDependent(mc, u.strm),
        );
        if (!target2 || !hasRoom(t, group)) {
          putIn(t, mc, m.reason, m.probability ?? 0);
          continue;
        }
        const pred = offering(mc, target2.strm);
        putIn(target2, mc, "", pred.probability);
        // a swap leaves the moved course's chain where it is: no knock-on moves down a prerequisite sequence
        if (dependents(mc).some((d) => placedAt.has(d) && !prereqOk(d, placedAt.get(d)!))) {
          removeFrom(mc);
          putIn(t, mc, m.reason, m.probability ?? 0);
          continue;
        }
        const it = target2.items[target2.items.length - 1];
        it.reason = describe(mc, target2, pred);
        finish(t);
        reflow(mc, depth);
        return;
      }
    }

    // relax the rules one tier at a time; past the standard load only once every tier is full
    const relaxed = (): { t: TermSlot; tier: Tier } | null => {
      for (let i = 1; i < TIERS.length; i++) {
        const t = best(TIERS[i]);
        if (t) return { t, tier: TIERS[i] };
      }
      return null;
    };
    let pick = relaxed();
    if (!pick && prefs.load === "overload") {
      stretch = true;
      const t = best(TIERS[0]);
      pick = t ? { t, tier: TIERS[0] } : relaxed();
      stretch = false;
    }
    if (pick) {
      const { t, tier } = pick;
      let extra = "";
      if (!tier.cap && !capOk(code, t)) {
        flags.push({ code: "MAJOR_CAP_RELAXED", courses: [code], strm: t.strm, reason: `${code} goes over ${majorCap} major courses in ${termLabel(t.strm)}: no other term works` });
      }
      // the level defaults only steer placement: missing one is not worth a flag
      if (!tier.timing && !timingOk(code, t, false)) {
        const rs = [...(cgsWaits(code, t) ? ["CGS students start their major in year 3"] : []), ...rulesOf(code).filter((r) => !LEVEL_RULE_IDS.has(r.id)).map((r) => r.text)].join("; ");
        flags.push({ code: "TIMING_RELAXED", courses: [code], strm: t.strm, reason: `${code} could not follow its timing rule (${rs}); placed in ${termLabel(t.strm)}` });
        extra += " Placed outside its usual timing to make room.";
      }
      if ((!tier.threshold || tier.fair) && offering(code, t.strm).probability < threshold) {
        const p = offering(code, t.strm);
        flags.push({
          code: "LOW_OFFERING_PROBABILITY",
          courses: [code],
          strm: t.strm,
          reason: `${code} has no term with at least ${Math.round(threshold * 100)}% chance of running; placed in ${termLabel(t.strm)}, the best open term (${Math.round(p.probability * 100)}%)`,
        });
      }
      return finish(t, extra);
    }

    // no room anywhere: open a term past the target
    if (!w.graduate) {
      const t = addExtraTerm();
      if (t) {
        flags.push({ code: "PAST_TARGET", courses: [code], strm: t.strm, reason: `No room for ${code} by ${termLabel(target)}; added ${termLabel(t.strm)}` });
        return place(code, depth + 1);
      }
    }
    flags.push({ code: "UNPLACED", courses: [code], reason: `Could not place ${code}: no term has room with its prerequisites met` });
  };

  // ROTC first: each course in the fall or spring of its year (the hundreds digit), whichever it runs in.
  // Its courses meet on campus, so a term abroad or a gap semester moves one to the next term at BU it runs in.
  const rotcHome = new Map<string, TermSlot>();
  {
    const study = terms.filter((t) => t.kind !== "summer").sort((a, b) => a.strm.localeCompare(b.strm));
    const odds = (code: string, t: TermSlot) => offering(code, t.strm).probability;
    // a season the course runs in most years
    const ROTC_RUNS = 0.5;
    for (const code of [...chosen.keys()].filter((c) => isRotc(c) && !placedAt.has(c)).sort((a, b) => (parseCode(a)?.numeric ?? 0) - (parseCode(b)?.numeric ?? 0) || a.localeCompare(b))) {
      const lvl = Math.floor((parseCode(code)?.numeric ?? 0) / 100);
      if (lvl < 1 || lvl > 4 || !study.length) continue;
      const want = Math.max(lvl, yearOf(study[0].strm));
      // after the ROTC courses it builds on (NS 404 after NS 203)
      const after = [...coursesNamed(catalog.get(code)?.prerequisites)].reduce((m, c) => (rotcHome.has(c) && rotcHome.get(c)!.strm > m ? rotcHome.get(c)!.strm : m), "");
      const open = study.filter((u) => u.kind !== "abroad" && u.strm > after);
      const byOdds = (x: TermSlot, y: TermSlot) => odds(code, y) - odds(code, x) || x.strm.localeCompare(y.strm);
      // its own year in a season it runs in; a term away moves it to the next term at BU it runs in
      const t =
        open.filter((u) => yearOf(u.strm) === want && odds(code, u) >= ROTC_RUNS).sort(byOdds)[0] ??
        open.find((u) => yearOf(u.strm) > want && odds(code, u) >= ROTC_RUNS) ??
        open.filter((u) => yearOf(u.strm) === want).sort(byOdds)[0] ??
        open.find((u) => yearOf(u.strm) >= want);
      if (!t) continue;
      const pred = offering(code, t.strm);
      putIn(t, code, describe(code, t, pred), pred.probability);
      lockedCodes.add(code);
      rotcHome.set(code, t);
      // the term holds its full load beside the ROTC course
      t.maxCredits += cr(code);
      if (yearOf(t.strm) !== want) {
        const away = terms.find((u) => yearOf(u.strm) === want && u.kind === "abroad" && odds(code, u) >= ROTC_RUNS);
        flags.push({
          code: "ROTC_MOVED",
          courses: [code],
          strm: t.strm,
          reason: away
            ? `ROTC courses meet at BU, so the term abroad in ${termLabel(away.strm)} moves ${code} to ${termLabel(t.strm)}. A summer abroad keeps the sequence in its years.`
            : `${code} comes in ${termLabel(t.strm)}, the next term it runs after your time away.`,
        });
      }
    }
  }
  // CGS core first, each in its term (the earliest open term of years 1 and 2 when its own term has passed)
  for (const k of core) {
    if (placedAt.has(k.code) || !chosen.has(k.code)) continue;
    const own = termOf(k.strm);
    const t =
      own && hasRoom(own, [k.code]) ? own
      : terms.find((u) => u.kind !== "abroad" && yearOf(u.strm) <= CGS_CORE_YEARS && (!isSummer(u.strm) || u.strm === cgsCal?.summer) && hasRoom(u, [k.code]) && prereqOk(k.code, u.strm));
    if (!t) continue;
    const pred = offering(k.code, t.strm);
    putIn(t, k.code, describe(k.code, t, pred), pred.probability);
  }
  for (const code of order) place(code);

  // settle: room that opened after a course was placed can hold it better: move a course to an open
  // term where it is clearly likelier to run or meets its timing, when nothing that follows it has to move
  for (let pass = 0; pass < 2; pass++)
    for (const code of order) {
      const at = placedAt.get(code);
      if (!at || lockedCodes.has(code) || coreCodes.has(code) || coreqOf(code).length) continue;
      const w = chosen.get(code)!;
      const cur = termOf(at)!;
      const pNow = offering(code, at).probability;
      const timedNow = timingOk(code, cur);
      let best: TermSlot | null = null;
      let bestP = pNow;
      for (const t of candidateTerms(w)) {
        if (t.strm === at || t.kind === "abroad" || !hasRoom(t, [code]) || !prereqOk(code, t.strm) || !capOk(code, t) || !coreqOk(code, t)) continue;
        if (!timingOk(code, t) || !slackOk(code, t)) continue;
        if (t.kind === "summer" && cur.kind !== "summer") continue;
        const p = offering(code, t.strm).probability;
        const gain = pNow < threshold ? 0.1 : 0.2;
        if ((timedNow ? p >= bestP + gain : p >= Math.min(bestP, threshold)) && (!best || p > bestP)) {
          best = t;
          bestP = p;
        }
      }
      if (!best) continue;
      const item = cur.items.find((i) => i.code === code)!;
      removeFrom(code);
      putIn(best, code, item.reason, bestP);
      if (dependents(code).some((d) => placedAt.has(d) && !prereqOk(d, placedAt.get(d)!)) || lockedDependent(code, best.strm)) {
        removeFrom(code);
        cur.items.push(item);
        placedAt.set(code, at);
        continue;
      }
      const it = best.items[best.items.length - 1];
      it.reason = describe(code, best, offering(code, best.strm));
    }

  // lower-level before upper-level in a department, against what is already placed
  const orderOk = (code: string, strm: Strm) =>
    sameDeptPlaced(code).every((o) => {
      const os = placedAt.get(o)!;
      return !((sameDeptLowerFirst(o, code) && os > strm) || (sameDeptLowerFirst(code, o) && os < strm));
    });

  // chains early: a course others build on moves to the earliest term its rules allow; when that term
  // is full it trades places with a course nothing waits on (a Hub or elective pick) that fits the later term
  for (let pass = 0; pass < 3; pass++) {
    let moved = 0;
    const chainCourses = [...placedAt.keys()]
      .filter((c) => ((height.get(c) ?? 0) > 0 || termOf(placedAt.get(c)!)?.kind === "extra") && chosen.has(c) && !lockedCodes.has(c) && !chosen.get(c)!.graduate)
      .sort((a, b) => (height.get(b) ?? 0) - (height.get(a) ?? 0) || placedAt.get(a)!.localeCompare(placedAt.get(b)!));
    for (const x of chainCourses) {
      const xs = placedAt.get(x)!;
      const xt = termOf(xs)!;
      if (xt.kind !== "regular" && xt.kind !== "extra") continue;
      const xi = xt.items.find((i) => i.code === x)!;
      const group = coreqOf(x).filter((y) => placedAt.get(y) === xs);
      if (group.length) continue;
      const earlier = terms.filter((u) => u.kind === "regular" && u.strm < xs).sort((a, b) => a.strm.localeCompare(b.strm));
      let done = false;
      for (const t of earlier) {
        if (done) break;
        removeFrom(x);
        // room and the major cap are checked again once a course makes way
        const ok = fits(x, t, { ...TIERS[0], cap: false }, [x], false) && orderOk(x, t.strm);
        if (ok && hasRoom(t, [x]) && capOk(x, t)) {
          putIn(t, x, "", offering(x, t.strm).probability);
          t.items[t.items.length - 1].reason = describe(x, t, offering(x, t.strm));
          done = true;
          break;
        }
        if (ok) {
          const ys = t.items
            .filter((i) => i.code && !i.locked && chosen.has(i.code) && !(height.get(i.code) ?? 0) && !coreqOf(i.code).length && !coreqHolders(i.code).length && !coreCodes.has(i.code) && !chosen.get(i.code)!.graduate)
            .sort((a, b) => chosen.get(b.code!)!.rank - chosen.get(a.code!)!.rank);
          for (const yi of ys) {
            const y = yi.code!;
            removeFrom(y);
            // the course making way goes to the term x leaves, or to another regular term with room
            const dest = hasRoom(t, [x]) && capOk(x, t)
              ? [...(xt.kind === "regular" ? [xt] : []), ...terms.filter((u) => u.kind === "regular" && u !== t && u !== xt)].find((u) => hasRoom(u, [y]) && fits(y, u, TIERS[0], [y], false) && orderOk(y, u.strm))
              : undefined;
            if (dest) {
              putIn(t, x, "", offering(x, t.strm).probability);
              putIn(dest, y, "", offering(y, dest.strm).probability);
              t.items[t.items.length - 1].reason = describe(x, t, offering(x, t.strm));
              dest.items[dest.items.length - 1].reason = describe(y, dest, offering(y, dest.strm));
              done = true;
              break;
            }
            t.items.push(yi);
            placedAt.set(y, t.strm);
          }
        }
        if (!done) {
          xt.items.push(xi);
          placedAt.set(x, xs);
        }
      }
      if (done) moved += 1;
    }
    if (!moved) break;
  }

  // department order: an upper-level course placed before a lower-level one in its department
  // trades terms with it when both still meet their rules there
  for (let pass = 0; pass < 3; pass++) {
    let swapped = 0;
    for (const hi of [...placedAt.keys()]) {
      for (const lo of sameDeptPlaced(hi)) {
        if (!sameDeptLowerFirst(lo, hi)) continue;
        const hs = placedAt.get(hi)!, ls = placedAt.get(lo)!;
        if (!(hs < ls) || lockedCodes.has(hi) || lockedCodes.has(lo) || coreCodes.has(hi) || coreCodes.has(lo)) continue;
        const ht = termOf(hs)!, lt = termOf(ls)!;
        if (![ht.kind, lt.kind].every((k) => k === "regular" || k === "extra")) continue;
        if (coreqOf(hi).length || coreqHolders(hi).length || coreqOf(lo).length || coreqHolders(lo).length) continue;
        const hiItem = ht.items.find((i) => i.code === hi)!, loItem = lt.items.find((i) => i.code === lo)!;
        removeFrom(hi);
        removeFrom(lo);
        const okLo = hasRoom(ht, [lo]) && fits(lo, ht, TIERS[1], [lo], false);
        if (okLo) putIn(ht, lo, "", offering(lo, ht.strm).probability);
        const hiRules = () => fits(hi, lt, TIERS[1], [hi], false) && !dependents(hi).some((d) => placedAt.has(d) && placedAt.get(d)! <= lt.strm);
        let okHi = okLo && hasRoom(lt, [hi]) && hiRules();
        // a full course for a short one (NS 203 for NS 103): a course with nothing after it
        // makes room by moving from the later term to the earlier one
        if (okLo && !okHi && hiRules()) {
          const movable = lt.items
            .filter((i) => i.code && !i.locked && chosen.has(i.code) && !chosen.get(i.code)!.graduate && !(height.get(i.code) ?? 0) &&
              !coreqOf(i.code).length && !coreqHolders(i.code).length && !coreCodes.has(i.code))
            .sort((a, b) => (chosen.get(b.code!)!.rank - chosen.get(a.code!)!.rank));
          for (const y of movable) {
            const yc = y.code!;
            removeFrom(yc);
            if (hasRoom(lt, [hi]) && hasRoom(ht, [yc]) && fits(yc, ht, TIERS[1], [yc], false) && orderOk(yc, ht.strm)) {
              putIn(ht, yc, "", offering(yc, ht.strm).probability);
              ht.items[ht.items.length - 1].reason = describe(yc, ht, offering(yc, ht.strm));
              okHi = true;
              break;
            }
            lt.items.push(y);
            placedAt.set(yc, ls);
          }
        }
        if (okLo && okHi) {
          putIn(lt, hi, "", offering(hi, lt.strm).probability);
          ht.items[ht.items.length - 1].reason = describe(lo, ht, offering(lo, ht.strm));
          lt.items[lt.items.length - 1].reason = describe(hi, lt, offering(hi, lt.strm));
          swapped += 1;
          break;
        }
        if (okLo) removeFrom(lo);
        ht.items.push(hiItem);
        placedAt.set(hi, hs);
        lt.items.push(loItem);
        placedAt.set(lo, ls);
      }
    }
    if (!swapped) break;
  }

  // intro courses early: a 100-level course left in year 3 or later trades places with an upper-level
  // course in an earlier year when both still meet their prerequisites, timing and offering odds there
  {
    const level = (c: string) => parseCode(c)?.numeric ?? 0;
    const okIn = (c: string, t: TermSlot) =>
      prereqOk(c, t.strm) && coreqOk(c, t) && timingOk(c, t, false) && offering(c, t.strm).probability >= threshold && orderOk(c, t.strm);
    const late = [...placedAt].filter(([c, strm]) => level(c) >= 100 && level(c) < 200 && yearOf(strm) >= 3 && !lockedCodes.has(c) && !coreCodes.has(c)).sort((a, b) => b[1].localeCompare(a[1]));
    for (const [x] of late) {
      const xs = placedAt.get(x)!;
      const xt = termOf(xs)!;
      if ((xt.kind !== "regular" && xt.kind !== "extra") || chosen.get(x)?.graduate) continue;
      if (dependents(x).some((d) => placedAt.has(d)) || coreqOf(x).length || coreqHolders(x).length) continue;
      let done = false;
      for (const t of terms.filter((u) => u.kind === "regular" && yearOf(u.strm) < yearOf(xs)).sort((a, b) => a.strm.localeCompare(b.strm))) {
        if (done) break;
        const ys = t.items
          .filter((i) => i.code && !i.locked && chosen.has(i.code) && !chosen.get(i.code)!.graduate && level(i.code) >= 300 && !(height.get(i.code) ?? 0) && !coreqOf(i.code).length && !coreqHolders(i.code).length && !coreCodes.has(i.code))
          .sort((a, b) => level(b.code!) - level(a.code!));
        for (const yi of ys) {
          const y = yi.code!;
          const xi = xt.items.find((i) => i.code === x)!;
          removeFrom(x);
          removeFrom(y);
          if (hasRoom(t, [x]) && hasRoom(xt, [y]) && okIn(x, t) && okIn(y, xt) && !dependents(y).some((d) => placedAt.has(d) && !prereqOk(d, placedAt.get(d)!))) {
            putIn(t, x, "", offering(x, t.strm).probability);
            putIn(xt, y, "", offering(y, xt.strm).probability);
            t.items[t.items.length - 1].reason = describe(x, t, offering(x, t.strm));
            xt.items[xt.items.length - 1].reason = describe(y, xt, offering(y, xt.strm));
            done = true;
            break;
          }
          t.items.push(yi);
          placedAt.set(y, t.strm);
          xt.items.push(xi);
          placedAt.set(x, xs);
        }
      }
    }
  }

  // moving courses between regular terms to make room, every term staying inside its rules
  const regular = () => terms.filter((t) => t.strm <= target && stretchable(t));
  const dependentsOk = (c: string) => dependents(c).every((d) => !placedAt.has(d) || prereqOk(d, placedAt.get(d)!));
  const movable = (c: string | null | undefined): c is string =>
    !!c && chosen.has(c) && !catalog.get(c)?.repeatable && !lockedCodes.has(c) && !chosen.get(c)!.graduate && !coreqOf(c).length && !coreqHolders(c).length && !coreCodes.has(c);
  const repaired = new Set<string>();
  // place `code` in a regular term, moving up to `depth` courses along a chain to make room
  let budget = 4000;
  const tryPlace = (code: string, depth: number, exclude: Set<TermSlot>, minProb = threshold): boolean => {
    const opts = regular().filter((t) => !exclude.has(t) && prereqOk(code, t.strm) && timingOk(code, t) && offering(code, t.strm).probability >= minProb);
    const direct = opts.find((t) => hasRoom(t, [code]));
    if (direct) {
      putIn(direct, code, describe(code, direct, offering(code, direct.strm)), offering(code, direct.strm).probability);
      return true;
    }
    if (depth <= 0) return false;
    for (const u of opts)
      for (const m of [...u.items]) {
        if (--budget < 0) return false;
        const mc = m.code;
        if (!movable(mc) || mc === code) continue;
        removeFrom(mc);
        if (hasRoom(u, [code]) && tryPlace(mc, depth - 1, new Set([...exclude, u]))) {
          if (dependentsOk(mc)) {
            putIn(u, code, describe(code, u, offering(code, u.strm)), offering(code, u.strm).probability);
            return true;
          }
          removeFrom(mc);
        }
        putIn(u, mc, m.reason, m.probability ?? 0);
      }
    return false;
  };

  // repeats: a requirement that lists one repeatable course for several terms ("Production (2 terms)")
  // takes a copy in each following regular term with room
  {
    const placedPool = (): Plan => ({ terms: allTerms().map((t) => ({ strm: t.strm, label: "", kind: t.kind, items: t.items.map((i) => ({ ...i })) })), flags: [], graduationStrm: null, targetGraduationStrm: target });
    const a = audit({ catalog, sets: student.programs, pool: buildPool(student.history, placedPool(), catalog, { useAP: prefs.useAP, gradStartStrm: gradStart }), accelerated: student.accelerated });
    for (const s of a.sets)
      for (const o of s.open) {
        if (o.unresolved || o.missingCourses <= 0) continue;
        const c = [...placedAt.keys()].find((x) => catalog.get(x)?.repeatable && o.accepts(x));
        if (!c) continue;
        // a list counted in credits ("3 units") takes as many copies as the credits need
        const byCredits = o.namedOptions.length === 1 && !o.filters.length;
        let need = byCredits ? Math.ceil(o.missingCredits / Math.max(1, cr(c))) : o.missingCourses;
        // later terms first; then earlier ones the prerequisites already allow
        const first = placedAt.get(c)!;
        const order = terms
          .filter(stretchable)
          .sort((x, y) => (x.strm > first) !== (y.strm > first) ? (x.strm > first ? -1 : 1) : x.strm > first ? x.strm.localeCompare(y.strm) : y.strm.localeCompare(x.strm));
        // a term with room comes first; a full one makes room by moving one of its courses to another term
        const roomFor = (t: TermSlot): boolean => {
          if (hasRoom(t, [c])) return true;
          if (t.kind !== "regular" || t.strm > target) return false;
          for (const m of [...t.items]) {
            const mc = m.code;
            if (!movable(mc) || catalog.get(mc)?.repeatable) continue;
            removeFrom(mc);
            budget = 600;
            if (hasRoom(t, [c]) && tryPlace(mc, 2, new Set([t])) && dependentsOk(mc)) return true;
            if (placedAt.has(mc)) removeFrom(mc);
            putIn(t, mc, m.reason, m.probability ?? 0);
          }
          return false;
        };
        const allowed = (t: TermSlot) => !t.items.some((i) => i.code === c) && (t.strm > first || (prereqOk(c, t.strm) && timingOk(c, t, false)));
        for (const pass of [false, true])
          for (const t of order) {
            if (need <= 0) break;
            if (!allowed(t) || !(pass ? roomFor(t) : hasRoom(t, [c]))) continue;
            const p = offering(c, t.strm).probability;
            t.items.push({ code: c, credits: cr(c), for: [{ setId: s.setId, path: o.path }], probability: p, reason: `Taken again: ${o.label}.` });
            need -= 1;
          }
        // a plan with no room left takes the rest in an added term, so the requirement is planned in full
        while (need > 0) {
          const t = terms.find((x) => x.kind === "extra" && !x.items.some((i) => i.code === c) && hasRoom(x, [c])) ?? addExtraTerm();
          if (!t) break;
          t.items.push({ code: c, credits: cr(c), for: [{ setId: s.setId, path: o.path }], probability: offering(c, t.strm).probability, reason: `Taken again: ${o.label}.` });
          need -= 1;
        }
      }
  }

  // added terms: a course past the target moves into a regular term, and when that term is full,
  // one of its courses moves to another regular term with room (every term stays inside its rules)
  {
    // the search shares one budget across the added terms: a plan far over its terms stops early
    let total = 12000;
    for (const lt of terms.filter((t) => t.kind === "extra").sort((a, b) => b.strm.localeCompare(a.strm)))
      for (const it of [...lt.items]) {
        if (!movable(it.code) || total <= 0) continue;
        removeFrom(it.code);
        budget = Math.min(4000, total);
        const ok = tryPlace(it.code, 4, new Set());
        total -= Math.min(4000, total) - Math.max(0, budget);
        if (ok) repaired.add(it.code);
        else putIn(lt, it.code, it.reason, it.probability ?? 0);
      }
    // a course outside its Bulletin timing ("in the final year", "in year 1") gets another try at a term that fits,
    // moving other courses along a chain to make room
    for (const t of [...terms])
      for (const it of [...t.items]) {
        const code = it.code;
        if (!movable(code) || timingOk(code, t) || !rulesOf(code).some((r) => !LEVEL_RULE_IDS.has(r.id))) continue;
        removeFrom(code);
        budget = 4000;
        // its timing matters more than a sure offering: a term in its window at a fair chance will do
        if (tryPlace(code, 4, new Set(), Math.min(threshold, FAIR_CHANCE))) {
          const at = termOf(placedAt.get(code)!);
          for (let i = flags.length - 1; i >= 0; i--) if (flags[i].code === "TIMING_RELAXED" && flags[i].courses.includes(code)) flags.splice(i, 1);
          if (at) repaired.add(code);
        } else putIn(t, code, it.reason, it.probability ?? 0);
      }
    // an added term left empty goes away, with the notes about it
    for (let i = terms.length - 1; i >= 0; i--)
      if (terms[i].kind === "extra" && !terms[i].items.length && !terms.slice(i + 1).some((t) => t.items.length)) terms.splice(i, 1);
    for (let i = flags.length - 1; i >= 0; i--) {
      const f = flags[i];
      if ((f.code === "PAST_TARGET" || f.code === "LOW_OFFERING_PROBABILITY") && f.courses.length && f.courses.every((c) => repaired.has(c))) flags.splice(i, 1);
    }
  }

  // a pick the audit of the placed plan counts nowhere, that no placed course needs, only adds a course: drop it
  {
    const placedPool = (): Plan => ({ terms: allTerms().map((t) => ({ strm: t.strm, label: "", kind: t.kind, items: t.items.map((i) => ({ ...i })) })), flags: [], graduationStrm: null, targetGraduationStrm: target });
    const a = audit({ catalog, sets: student.programs, pool: buildPool(student.history, placedPool(), catalog, { useAP: prefs.useAP, gradStartStrm: gradStart }), accelerated: student.accelerated });
    const used = new Set(a.assignments.map((x) => x.code));
    for (const t of terms)
      for (const it of [...t.items]) {
        const c = it.code;
        const w = c ? chosen.get(c) : undefined;
        if (!c || !w || used.has(c) || w.rank <= 0 || !w.for.length || w.graduate || lockedCodes.has(c) || coreCodes.has(c) || catalog.get(c)?.repeatable) continue;
        if (dependents(c).some((d) => placedAt.has(d)) || coreqHolders(c).length) continue;
        removeFrom(c);
        chosen.delete(c);
      }
    for (let i = terms.length - 1; i >= 0; i--)
      if (terms[i].kind === "extra" && !terms[i].items.length && !terms.slice(i + 1).some((t) => t.items.length)) terms.splice(i, 1);
  }

  // a first-year writing seminar pushed past year 1 (a first year of one term, filled before it was placed)
  // trades terms with a year-1 course that has no year of its own and can follow later
  for (const [c, at] of [...placedAt]) {
    const wr = rulesOf(c).some((r) => r.kind === "first_fall" || (r.kind === "year_window" && r.maxYear === 1));
    if (!wr || yearOf(at) <= 1 || lockedCodes.has(c)) continue;
    const late = termOf(at)!;
    const cItem = late.items.find((i) => i.code === c)!;
    let done = false;
    for (const u of allTerms().filter((x) => x.kind === "regular" && yearOf(x.strm) === 1 && x.strm < at)) {
      if (done) break;
      const cc = c;
      if (offering(c, u.strm).probability < threshold) continue;
      for (const x of [...u.items]) {
        const o = x.code;
        if (!o || x.credits !== cItem.credits || lockedCodes.has(o) || coreCodes.has(o) || earlyTimed(o) || coreqOf(o).length || coreqHolders(o).length || coreqOf(c).length) continue;
        if (!timingOk(o, late) || !prereqOk(cc, u.strm) || offering(o, at).probability < threshold) continue;
        removeFrom(o);
        removeFrom(c);
        putIn(u, cc, "", offering(cc, u.strm).probability);
        putIn(late, o, "", offering(o, at).probability);
        const okNow = prereqOk(o, at) && dependents(o).every((d) => !placedAt.has(d) || prereqOk(d, placedAt.get(d)!)) && !lockedDependent(o, at);
        if (!okNow) {
          removeFrom(o);
          removeFrom(cc);
          putIn(u, o, "", offering(o, u.strm).probability);
          putIn(late, c, "", offering(c, at).probability);
          Object.assign(u.items[u.items.length - 1], { for: x.for, reason: x.reason });
          Object.assign(late.items[late.items.length - 1], { for: cItem.for, reason: cItem.reason });
          continue;
        }
        Object.assign(u.items[u.items.length - 1], { for: cItem.for, reason: describe(cc, u, offering(cc, u.strm)) });
        Object.assign(late.items[late.items.length - 1], { for: x.for, reason: describe(o, late, offering(o, late.strm)) });
        for (let i = flags.length - 1; i >= 0; i--) if (flags[i].code === "TIMING_RELAXED" && flags[i].courses.includes(c)) flags.splice(i, 1);
        done = true;
        break;
      }
    }
  }

  // ------------------------------------------------------------ 3. fill
  const ugTerms = () => terms.slice().sort((a, b) => a.strm.localeCompare(b.strm));
  const ugCredits = () => historyCredits + ugTerms().reduce((s, t) => s + creditsIn(t), 0);
  const addPlaceholder = (t: TermSlot, label: string, credits: number, reason: string, forRef: { setId: string; path: string }[] = []) =>
    t.items.push({ code: null, placeholder: label, credits, for: forRef, reason });

  for (const ph of placeholders) {
    const pool = (ph.graduate ? gradTerms : ugTerms().filter((t) => t.kind !== "abroad")).filter((x) => x.kind !== "summer");
    let t = pool.find((x) => hasRoom(x, ["__"]));
    if (!t && prefs.load === "overload") {
      stretch = true;
      t = pool.find((x) => hasRoom(x, ["__"]));
      stretch = false;
    }
    // a requirement still to confirm never adds a term of its own: it waits in To place
    if (!t) {
      flags.push({ code: "UNRESOLVED_REQUIREMENT", courses: [], reason: ph.label });
      continue;
    }
    addPlaceholder(t, ph.label, ph.credits, "Your advisor can confirm the course.", [ph.for]);
    const added = t.items[t.items.length - 1];
    if (ph.note) added.note = ph.note;
    if (ph.sourceUrl) added.sourceUrl = ph.sourceUrl;
    flags.push({ code: "UNRESOLVED_REQUIREMENT", courses: [], strm: t.strm, reason: ph.label });
  }

  // a numbered pair in one level (EN 580 and EN 581, MA 401 and MA 402) runs part 1 before part 2:
  // a pair planned the other way round trades terms
  for (const a of [...placedAt.keys()]) {
    const pa = parseCode(a);
    if (!pa || lockedCodes.has(a)) continue;
    for (const b of [...placedAt.keys()]) {
      const pb = parseCode(b);
      if (!pb || b === a || lockedCodes.has(b) || pb.school !== pa.school || pb.dept !== pa.dept || pb.numeric !== pa.numeric + 1) continue;
      if (Math.floor(pa.numeric / 100) !== Math.floor(pb.numeric / 100) || placedAt.get(a)! <= placedAt.get(b)!) continue;
      const ta = termOf(placedAt.get(a)!), tb = termOf(placedAt.get(b)!);
      if (!ta || !tb || ta.kind !== "regular" || tb.kind !== "regular") continue;
      const ia = ta.items.findIndex((i) => i.code === a), ib = tb.items.findIndex((i) => i.code === b);
      if (ia < 0 || ib < 0 || ta.items[ia].credits !== tb.items[ib].credits) continue;
      const [xa, xb] = [ta.items[ia], tb.items[ib]];
      const swap = (x: typeof xa, y: typeof xb, sa: Strm, sb: Strm) => {
        ta.items[ia] = y;
        tb.items[ib] = x;
        placedAt.set(a, sa);
        placedAt.set(b, sb);
      };
      swap(xa, xb, tb.strm, ta.strm);
      const broken = [a, b].some((c) => !prereqOk(c, placedAt.get(c)!) || dependents(c).some((d) => placedAt.has(d) && !prereqOk(d, placedAt.get(d)!)));
      if (broken || coreqOf(a).length || coreqOf(b).length) {
        swap(xb, xa, ta.strm, tb.strm);
        continue;
      }
      xa.probability = offering(a, tb.strm).probability;
      xb.probability = offering(b, ta.strm).probability;
      xa.reason = describe(a, tb, offering(a, tb.strm));
      xb.reason = describe(b, ta, offering(b, ta.strm));
    }
  }

  // credits an abroad term still has: a program with a course list holds coursework slots, one with none
  // holds a course for each of its areas of study
  const programNames = student.programs.filter((p) => p.layer !== "hub" && p.layer !== "university").map((p) => p.name);
  for (const t of ugTerms()) {
    if (t.kind !== "abroad") continue;
    const left = t.maxCredits - creditsIn(t);
    if (left <= 0) continue;
    const p = t.abroad;
    if (p && !p.offeredCourses.length) {
      for (const ph of abroadPlaceholders(p, left, programNames)) addPlaceholder(t, ph.label, ph.credits, `A placeholder for one of your ${p.name} courses. ${p.name} publishes its course list itself, so this slot holds the credits until you choose a course there.`);
      continue;
    }
    for (let n = left; n > 0; n -= Math.min(cpc, n))
      addPlaceholder(t, `Placeholder: study abroad course${p?.name ? `, ${p.name}` : ""}`, Math.min(cpc, n), `A placeholder for a course you choose with the ${p?.name ?? "abroad"} program. It holds the credits until you pick one.`);
  }

  // free electives toward 128, spread across terms: each goes to the regular term
  // furthest below its elective-or-minor slot and its load, earliest on ties
  const regularUg = () => ugTerms().filter((t) => t.kind === "regular" || t.kind === "extra");
  for (;;) {
    if (ugCredits() >= BU_RULES.totalCredits) break;
    let open = regularUg().filter((t) => countIn(t) < stdCourses(t) && creditsIn(t) + cpc <= stdCredits(t));
    if (!open.length) open = regularUg().filter((t) => countIn(t) < t.maxCourses && creditsIn(t) + cpc <= t.maxCredits);
    if (!open.length) break;
    // terms up to the target first: a term past it holds only what could not go earlier
    open.sort(
      (x, y) =>
        Number(x.strm > target) - Number(y.strm > target) || mixCounts(x).flexible - mixCounts(y).flexible || countIn(x) - countIn(y) || x.strm.localeCompare(y.strm),
    );
    const t = open[0];
    addPlaceholder(t, "Free elective", cpc, `Counts toward the ${BU_RULES.totalCredits} credits you need.`);
  }
  // a few credits short with every term at its course load: one short course closes the gap
  {
    const short = BU_RULES.totalCredits - ugCredits();
    if (short > 0 && short < cpc) {
      const t = regularUg().find((u) => creditsIn(u) + short <= stdCredits(u));
      if (t) addPlaceholder(t, "Free elective", short, `A ${short}-credit course reaches the ${BU_RULES.totalCredits} credits you need.`);
    }
  }
  // summer terms hold required courses only: free electives stay in fall and spring
  while (ugCredits() < BU_RULES.totalCredits) {
    const t = addExtraTerm();
    if (!t) break;
    flags.push({ code: "PAST_TARGET", courses: [], strm: t.strm, reason: `Credits reach ${BU_RULES.totalCredits} only after ${termLabel(target)}` });
    while (ugCredits() < BU_RULES.totalCredits && countIn(t) < stdCourses(t))
      addPlaceholder(t, "Free elective", cpc, `Counts toward the ${BU_RULES.totalCredits} credits you need.`);
  }

  // an intro course left in the final years trades places with an earlier free elective,
  // which runs in any term
  {
    const lvl = (c: string) => parseCode(c)?.numeric ?? 0;
    const late = [...placedAt]
      .filter(([c, strm]) => lvl(c) >= 100 && lvl(c) < 200 && yearOf(strm) >= 3 && chosen.has(c) && !chosen.get(c)!.graduate && !lockedCodes.has(c) && !coreCodes.has(c) &&
        !(height.get(c) ?? 0) && !coreqOf(c).length && !coreqHolders(c).length)
      .sort((a, b) => b[1].localeCompare(a[1]));
    for (const [c, strm] of late) {
      const from = termOf(strm)!;
      const item = from.items.find((i) => i.code === c)!;
      const target = regularUg()
        // past the standard load the elective stays an elective: the intro course keeps its later term
        .filter((t) => t.strm < strm && yearOf(t.strm) < yearOf(strm) && t.items.filter((i) => i.code && i.credits >= FULL_SIZE).length < stdCourses(t))
        .find((t) => t.items.some((i) => !i.code && i.placeholder === "Free elective" && i.credits === item.credits) && fits(c, t, { ...TIERS[1], timing: false }, [c], false) && earlyEnough(c, t) && orderOk(c, t.strm));
      if (!target) continue;
      const slot = target.items.findIndex((i) => !i.code && i.placeholder === "Free elective" && i.credits === item.credits);
      const [ph] = target.items.splice(slot, 1);
      removeFrom(c);
      putIn(target, c, "", offering(c, target.strm).probability);
      target.items[target.items.length - 1].for = item.for;
      target.items[target.items.length - 1].reason = describe(c, target, offering(c, target.strm));
      from.items.push(ph);
    }
  }

  // a course that needs standing ("senior standing") has the credits for it by its term:
  // earlier terms with room take a free elective until it does
  const topUpStanding = () => {
  for (const t of ugTerms())
    for (const it of t.items) {
      const tree = it.code ? coursePath(catalog.get(it.code)?.prerequisites) : null;
      if (!tree || !JSON.stringify(tree).includes("standing")) continue;
      const met = () => {
        const before = history.filter((r) => !r.strm || r.strm < t.strm);
        const done = new Set([...before.map((r) => r.code), ...ugTerms().filter((u) => u.strm < t.strm).flatMap((u) => u.items.map((i) => i.code ?? ""))]);
        const credits = before.reduce((x, r) => x + creditsOf(r.code, catalog, r.credits), 0) + ugTerms().filter((u) => u.strm < t.strm).reduce((x, u) => x + creditsIn(u), 0);
        return evalPrereq(tree, { catalog, done, creditsEarned: credits }).met;
      };
      while (!met()) {
        // a full course where one fits, else a short one (a credit or two is often all that is missing)
        const pick = [cpc, 2, 1]
          .map((n) => ({ n, u: regularUg().find((x) => x.strm < t.strm && (n < FULL_SIZE || countIn(x) < stdCourses(x)) && creditsIn(x) + n <= (n < FULL_SIZE ? x.maxCredits : stdCredits(x))) }))
          .find((x) => x.u);
        if (!pick) break;
        addPlaceholder(pick.u!, "Free elective", pick.n, `Brings your credits to the standing ${it.code} needs.`);
      }
    }
  };
  topUpStanding();

  // CGS students continue into their degree school with 63 units: the core terms with room take a free elective until they do
  if (cgsCal) {
    const core = [cgsCal.spring1, cgsCal.summer, cgsCal.fall2, cgsCal.spring2];
    const coreUnits = () =>
      history.filter((r) => r.strm && r.strm <= cgsCal.spring2).reduce((x, r) => x + creditsOf(r.code, catalog, r.credits), 0) +
      ugTerms().filter((u) => core.includes(u.strm)).reduce((x, u) => x + creditsIn(u), 0);
    while (coreUnits() < CGS_CONTINUATION_UNITS) {
      // a short course when only a few units are missing
      const need = Math.min(cpc, CGS_CONTINUATION_UNITS - coreUnits());
      const u = ugTerms().find((x) => x.kind === "regular" && core.includes(x.strm) && x.strm >= input.startStrm && creditsIn(x) + need <= x.maxCredits && (need < FULL_SIZE || countIn(x) < x.maxCourses));
      if (!u) break;
      addPlaceholder(u, "Free elective", need, `Brings your CGS units to the ${CGS_CONTINUATION_UNITS} you need to continue.`);
    }
  }

  // graduation term: last bachelor's term with anything in it
  const lastUsed = () => {
    const used = ugTerms().filter((t) => t.items.length > 0);
    return used.length ? used[used.length - 1].strm : null;
  };
  // fall and spring terms before graduation carry the course load the student chose (3, 4 or 5 courses):
  // a light term first pulls a course forward from the latest term it fits from (up to 4 courses), then takes an elective
  {
    const full = (t: TermSlot) => Math.min(t.maxCredits, t.maxCourses * cpc);
    const movable = (c: string, from: TermSlot, t: TermSlot) => {
      const w = chosen.get(c);
      // a course taken more than once (lessons, ensembles) keeps each of its terms
      const times = allTerms().reduce((n, u) => n + u.items.filter((i) => i.code === c).length, 0);
      return !!w && times === 1 && !w.graduate && !lockedCodes.has(c) && !coreCodes.has(c) && from.kind !== "graduate" &&
        !coreqOf(c).length && !coreqHolders(c).length &&
        fits(c, t, { timing: true, cap: false, slack: false, threshold: true, fair: true }, [c], false) && earlyEnough(c, t) && orderOk(c, t.strm);
    };
    for (const t of ugTerms()) {
      const grad = lastUsed();
      if (!grad || t.strm >= grad || t.strm > target || !stretchable(t)) continue;
      for (let guard = 0; guard < 12 && creditsIn(t) + cpc <= full(t) && countIn(t) < t.maxCourses; guard++) {
        let moved = false;
        // a course comes forward only up to the standard load: past it a later term keeps its own course
        for (const from of countIn(t) < stdCourses(t) ? ugTerms().filter((u) => u.strm > t.strm).reverse() : []) {
          const it = from.items.find((i) => i.code && i.credits >= FULL_SIZE && creditsIn(t) + i.credits <= full(t) && movable(i.code, from, t));
          if (!it) continue;
          const c = it.code!;
          removeFrom(c);
          putIn(t, c, "", offering(c, t.strm).probability);
          const now = t.items[t.items.length - 1];
          now.for = it.for;
          now.reason = describe(c, t, offering(c, t.strm));
          moved = true;
          break;
        }
        if (!moved) addPlaceholder(t, "Free elective", cpc, `Keeps ${termLabel(t.strm)} at a full course load.`);
      }
    }
  }
  // a course past the target comes back inside it: in a term where its rules fit, a free elective gives
  // way, or a course there moves to a free elective's seat in another term where its own rules fit
  {
    const isFree = (i: PlanItem) => !i.code && i.placeholder === "Free elective";
    const okIn = (c: string, t: TermSlot) =>
      // the department's lower-level-first order gives way here: graduating on time matters more
      termAllows(t, c) && prereqOk(c, t.strm) && coreqOk(c, t) && timingOk(c, t, false) && offering(c, t.strm).probability >= threshold;
    // a course taken more than once (lessons, ensembles) keeps each of its terms
    const once = (c: string) => allTerms().reduce((n, u) => n + u.items.filter((i) => i.code === c).length, 0) === 1;
    const loose = (c: string) => chosen.has(c) && !lockedCodes.has(c) && !coreCodes.has(c) && !chosen.get(c)!.graduate && !coreqOf(c).length && !coreqHolders(c).length && once(c);
    // everything placed after a course still has what it needs
    const followersOk = (c: string) => dependents(c).every((d) => !placedAt.has(d) || prereqOk(d, placedAt.get(d)!));
    const inside = () => ugTerms().filter((t) => stretchable(t) && t.strm <= target);
    const seat = (t: TermSlot, credits: number) => t.items.findIndex((i) => isFree(i) && i.credits >= credits);
    for (let guard = 0; guard < 12; guard++) {
      const late = ugTerms()
        .filter((u) => u.strm > target && u.kind !== "summer")
        .flatMap((u) => u.items.filter((i) => i.code && loose(i.code)).map((i) => i.code!));
      let moved = false;
      for (const x of late) {
        const from = placedAt.get(x)!;
        const xItem = termOf(from)!.items.find((i) => i.code === x)!;
        removeFrom(x);
        let done = false;
        for (const t of inside()) {
          if (!okIn(x, t)) continue;
          // a free elective in the term gives way
          const f = seat(t, xItem.credits);
          if (f >= 0) {
            t.items.splice(f, 1);
            putIn(t, x, "", offering(x, t.strm).probability);
            done = true;
            break;
          }
          // or a course there moves to a free elective's seat elsewhere
          for (const yi of t.items.filter((i) => i.code && loose(i.code) && i.credits >= xItem.credits)) {
            const y = yi.code!;
            removeFrom(y);
            const v = inside().find((u) => u !== t && seat(u, yi.credits) >= 0 && okIn(y, u));
            if (v && okIn(x, t)) {
              v.items.splice(seat(v, yi.credits), 1);
              putIn(v, y, "", offering(y, v.strm).probability);
              putIn(t, x, "", offering(x, t.strm).probability);
              if (followersOk(y) && followersOk(x)) {
                Object.assign(v.items[v.items.length - 1], { for: yi.for, reason: describe(y, v, offering(y, v.strm)) });
                done = true;
                break;
              }
              removeFrom(x);
              removeFrom(y);
              addPlaceholder(v, "Free elective", yi.credits, `Counts toward the 128 credits you need, in ${termLabel(v.strm)}.`);
            } else removeFrom(y);
            t.items.push(yi);
            placedAt.set(y, t.strm);
          }
          if (done) break;
        }
        if (done) {
          const t = termOf(placedAt.get(x)!)!;
          Object.assign(t.items[t.items.length - 1], { for: xItem.for, reason: describe(x, t, offering(x, t.strm)) });
          moved = true;
        } else {
          termOf(from)!.items.push(xItem);
          placedAt.set(x, from);
        }
      }
      if (!moved) break;
    }
    // a term past the target left empty goes
    for (let i = terms.length - 1; i >= 0; i--) if (terms[i].kind === "extra" && !terms[i].items.length) terms.splice(i, 1);
  }

  // ROTC courses end in the terms they were given, whatever the passes after moved
  for (const [code, home] of rotcHome) {
    const at = placedAt.get(code);
    if (at === home.strm) continue;
    const item = at ? termOf(at)?.items.find((i) => i.code === code) : undefined;
    if (at) removeFrom(code);
    const pred = offering(code, home.strm);
    putIn(home, code, item?.reason || describe(code, home, pred), pred.probability);
  }

  // a term past the target that is not the last one fills from the terms after it, so the extra terms
  // before graduation stay full time (a fall-only course in the final spring moves to the fall before)
  for (let guard = 0; guard < 40; guard++) {
    const extras = ugTerms().filter((u) => u.strm > target && u.kind !== "summer" && u.items.length);
    const light = extras.slice(0, -1).find((u) => creditsIn(u) < BU_RULES.fullTimeCredits);
    if (!light) break;
    const mover = extras
      .filter((u) => u.strm > light.strm)
      .reverse()
      .flatMap((u) => u.items)
      .find((i) =>
        i.code
          ? !i.locked && !lockedCodes.has(i.code) && !catalog.get(i.code)?.repeatable && !coreqOf(i.code).length && !coreqHolders(i.code).length &&
            prereqOk(i.code, light.strm) && offering(i.code, light.strm).probability >= FAIR_CHANCE && hasRoom(light, [i.code])
          : countIn(light) < light.maxCourses && creditsIn(light) + i.credits <= light.maxCredits,
      );
    if (!mover) break;
    if (mover.code) {
      const c = mover.code;
      removeFrom(c);
      const pred = offering(c, light.strm);
      putIn(light, c, describe(c, light, pred), pred.probability);
    } else {
      const from = terms.find((u) => u.items.includes(mover))!;
      from.items.splice(from.items.indexOf(mover), 1);
      light.items.push(mover);
    }
  }
  // and a course that rarely runs in its term past the target moves to an earlier one past the target it runs in
  for (const u of ugTerms().filter((x) => x.strm > target && x.kind !== "summer"))
    for (const i of [...u.items]) {
      const c = i.code;
      if (!c || i.locked || lockedCodes.has(c) || catalog.get(c)?.repeatable || (i.probability ?? 1) >= FAIR_CHANCE || coreqOf(c).length || coreqHolders(c).length) continue;
      if (dependents(c).some((d) => placedAt.has(d) && placedAt.get(d)! <= u.strm)) continue;
      const to = ugTerms().find((x) => x.strm > target && x.strm < u.strm && x.kind !== "summer" && offering(c, x.strm).probability >= FAIR_CHANCE && prereqOk(c, x.strm) && hasRoom(x, [c]));
      if (!to) continue;
      removeFrom(c);
      const pred = offering(c, to.strm);
      putIn(to, c, describe(c, to, pred), pred.probability);
    }
  for (let i = terms.length - 1; i >= 0; i--) if (terms[i].kind === "extra" && !terms[i].items.length) terms.splice(i, 1);

  const gradStrm = lastUsed();
  // keep fall/spring terms before graduation full-time
  for (const t of ugTerms()) {
    // past the target too, all but the last term
    if (!gradStrm || t.strm > gradStrm || (t.strm > target && t.strm === gradStrm) || t.kind === "summer" || t.kind === "abroad") continue;
    while (creditsIn(t) < BU_RULES.fullTimeCredits && countIn(t) < t.maxCourses)
      addPlaceholder(t, "Free elective", cpc, `Keeps ${termLabel(t.strm)} full time.`);
  }

  // free electives even out the load: while one fall or spring through graduation holds two or more
  // courses more than another, one of its free electives moves to the lightest (a 3-course final term
  // beside 5-course terms gets the elective rather than a term going past its load)
  if (gradStrm) {
    const isFree = (i: PlanItem) => !i.code && i.placeholder === "Free elective";
    const span = () => ugTerms().filter((u) => (u.kind === "regular" || u.kind === "extra") && u.strm <= gradStrm && u.strm <= target && u.items.length > 0);
    for (let guard = 0; guard < 40; guard++) {
      const terms = span();
      const from = terms.filter((u) => u.items.some(isFree)).sort((x, y) => countIn(y) - countIn(x) || creditsIn(y) - creditsIn(x) || y.strm.localeCompare(x.strm))[0];
      if (!from) break;
      const at = from.items.findIndex(isFree);
      const item = from.items[at];
      const to = terms
        .filter((u) => u !== from && countIn(u) + 2 <= countIn(from) && countIn(u) < u.maxCourses && creditsIn(u) + item.credits <= u.maxCredits)
        .sort((x, y) => countIn(x) - countIn(y) || creditsIn(x) - creditsIn(y) || y.strm.localeCompare(x.strm))[0];
      if (!to || creditsIn(from) - item.credits < BU_RULES.fullTimeCredits) break;
      from.items.splice(at, 1);
      to.items.push({ ...item, reason: `Counts toward the ${BU_RULES.totalCredits} credits you need, in ${termLabel(to.strm)}, your lightest term.` });
    }
  }

  // a free elective is the first course to go from a term past the standard load, earliest term first:
  // it moves to a term through graduation under the standard load, or leaves when the degree reaches 128 without it
  if (gradStrm) {
    const isFree = (i: PlanItem) => !i.code && i.placeholder === "Free elective";
    const span = ugTerms().filter((u) => stretchable(u) && u.strm <= gradStrm && u.strm <= target);
    for (const from of span)
      while (countIn(from) > stdCourses(from) && from.items.some(isFree)) {
        const at = from.items.findIndex(isFree);
        const item = from.items[at];
        const to = span
          .filter((u) => u !== from && countIn(u) < stdCourses(u) && creditsIn(u) + item.credits <= stdCredits(u))
          .sort((x, y) => countIn(x) - countIn(y) || x.strm.localeCompare(y.strm))[0];
        if (!to && ugCredits() - item.credits < BU_RULES.totalCredits) break;
        from.items.splice(at, 1);
        if (to) to.items.push({ ...item, reason: `Counts toward the ${BU_RULES.totalCredits} credits you need, in ${termLabel(to.strm)}, a term with room.` });
      }
  }

  // the free electives that moved or left keep the standing a course needs
  topUpStanding();

  // a course a later pass moved back inside the target no longer runs past it
  for (let i = flags.length - 1; i >= 0; i--) {
    const f = flags[i];
    if (f.code === "PAST_TARGET" && f.courses.length && f.courses.every((c) => { const at = placedAt.get(c); return !!at && at <= target; })) flags.splice(i, 1);
    // and one a later pass moved into its years keeps its timing after all
    // and one that left its low-odds term for a likelier one
    else if (f.code === "LOW_OFFERING_PROBABILITY" && f.courses.length && f.courses.every((c) => { const at = placedAt.get(c); return !!at && at !== f.strm && offering(c, at).probability >= threshold; })) flags.splice(i, 1);
    else if (f.code === "TIMING_RELAXED" && f.courses.length && f.courses.every((c) => { const at = placedAt.get(c); const t = at ? termOf(at) : undefined; return !!t && at !== f.strm && timingOk(c, t); })) flags.splice(i, 1);
  }

  const outTerms: PlanTerm[] = [...ugTerms().filter((t) => !gradStrm || t.strm <= gradStrm), ...gradTerms]
    // the linked graduate year always shows both terms
    .filter((t) => t.items.length > 0 || t.kind === "graduate" || (gradStrm && t.strm <= gradStrm && t.kind !== "summer"))
    .map((t) => ({
      strm: t.strm,
      label: parseStrm(t.strm).label,
      kind: t.kind,
      abroadProgramId: t.abroad?.id,
      ...(t.abroad ? { abroadProgramName: t.abroad.name } : {}),
      items: t.items.slice().sort((a, b) => Number(!!b.locked) - Number(!!a.locked) || (a.code ?? "~").localeCompare(b.code ?? "~")),
    }));

  if (gradStrm && gradStrm > target)
    flags.push({ code: "GRADUATION_LATE", courses: [], strm: gradStrm, reason: `Graduation lands in ${termLabel(gradStrm)}, after the target ${termLabel(target)}` });

  const plan: Plan = { terms: outTerms, flags: dedupeFlags(flags), graduationStrm: gradStrm, targetGraduationStrm: target };
  const finalAudit = audit({
    catalog,
    sets: student.programs,
    pool: buildPool(student.history, plan, catalog, { useAP: prefs.useAP, gradStartStrm: gradStart }),
    accelerated: student.accelerated,
  });
  // a course placed for a prerequisite chain that the audit also counts (French 212 for the language requirement) says so
  const byCode = new Map<string, { setId: string; path: string }[]>();
  for (const x of finalAudit.assignments) if (x.key === x.code) byCode.set(x.code, [...(byCode.get(x.code) ?? []), { setId: x.setId, path: x.path }]);
  for (const t of plan.terms) for (const it of t.items) if (it.code && !it.for.length && byCode.has(it.code)) it.for = byCode.get(it.code)!;
  // an abroad pick whose prerequisites the plan could not place before it
  const coreqMet = (c: string, strm: Strm) => {
    const tree = catalog.get(c)?.corequisites;
    if (!tree) return true;
    const { done, credits } = doneBefore(strm);
    for (const i of termOf(strm)?.items ?? []) if (i.code) done.add(i.code);
    return evalPrereq(tree, { catalog, done, creditsEarned: credits }).met;
  };
  // and one whose corequisite, or a course that takes it as one, the plan could not line up
  const coreqBroken = (c: string, strm: Strm) =>
    !coreqMet(c, strm) || [...placedAt].some(([x, xs]) => xs < strm && coursesNamed(catalog.get(x)?.corequisites ?? null).has(c));
  const brokenAbroad = [...abroadFixed].filter(([c, strm]) => !prereqOk(c, strm) || coreqBroken(c, strm)).map(([c]) => c);
  // Hub picks past the target (a free choice another Hub course could take)
  const hubIds = new Set(student.programs.filter((p) => p.layer === "hub").map((p) => p.id));
  const lateHubPicks = plan.graduationStrm && plan.graduationStrm > target
    ? outTerms.filter((t) => t.strm > target).flatMap((t) => t.items.filter((i) => i.code && !i.locked && i.for.length && i.for.every((f) => hubIds.has(f.setId))).map((i) => i.code!))
    : [];
  return { plan, audit: finalAudit, brokenAbroad, lateHubPicks };
}

function dedupeFlags(flags: PlanFlag[]): PlanFlag[] {
  const seen = new Set<string>();
  return flags.filter((f) => {
    const k = `${f.code}|${f.courses.join()}|${f.strm ?? ""}|${f.reason}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
