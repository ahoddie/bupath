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
import { CGS_CONTINUATION_UNITS, CGS_CORE_YEARS, cgsCalendar, cgsCore, cgsSummerCredits, cgsTermFor, degreeTarget, degreeTerms, isCgsCourse, isCgsSet, transferYears } from "./cgs";
import { coursesNamed, coursesToMeet, covers, creditsOf, evalPrereq, parseCode, sameCourse } from "./rules";
import { isSummer, nextTerm, parseStrm, termLabel } from "./terms";
import {
  DEFAULT_MIX,
  DEFAULT_TIMING,
  finalYear,
  finalYearOk,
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
/** A language course for heritage or native speakers. */
const HERITAGE = /\bfor (?:heritage|native)(?: and (?:heritage|native))? speakers\b|\bheritage (?:and native )?speakers\b|\bfor students who (?:already )?speak \w+/i;
/** A fair chance: a placement at these odds or better stands; a requirement short of likely courses picks from these next. */
const FAIR_CHANCE = 0.3;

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
 * Courses a prerequisite lists as options of one another, in one department at one level ("CAS CH 101 or CH 109 or
 * CH 111 or CH 171"): each is a way to the same next course.
 */
const newestMemo = new WeakMap<Catalog, string>();
function newestCatalogYear(catalog: Catalog): string {
  let y = newestMemo.get(catalog);
  if (y === undefined) {
    y = "";
    for (const c of catalog.values()) for (const x of c.catalogYears ?? []) if (x > y) y = x;
    newestMemo.set(catalog, y);
  }
  return y;
}

const alternativesMemo = new WeakMap<Catalog, Map<string, Set<string>>>();
function alternativesIn(catalog: Catalog): Map<string, Set<string>> {
  let m = alternativesMemo.get(catalog);
  if (m) return m;
  m = new Map();
  const walk = (n: RuleNode | null | undefined) => {
    if (!n || !("children" in n) || !Array.isArray(n.children)) return;
    if (n.type === "one_of") {
      const codes = n.children.flatMap((c) => (c.type === "course" ? [c.course] : []));
      const groups = new Map<string, string[]>();
      for (const x of codes) {
        const p = parseCode(x);
        if (!p) continue;
        const k = `${p.school} ${p.dept} ${Math.floor(p.numeric / 100)}`;
        groups.set(k, [...(groups.get(k) ?? []), x]);
      }
      // (two options where one leads to the other, "CH 101 or CH 102", stay apart)
      const leads = (x: string, y: string) => coursesNamed(catalog.get(y)?.prerequisites ?? null).has(x);
      // a short list ("CH 101, CH 109 or CH 111") names versions of one course; a long one ("one of LG 305, 307, 308,
      // 309, 310, 315 or 325") names different courses that each count on their own
      if (codes.length <= 4)
        for (const g of groups.values())
          if (g.length > 1 && g.length <= 3) for (const x of g) for (const y of g) if (x !== y && !leads(x, y) && !leads(y, x)) m!.set(x, (m!.get(x) ?? new Set()).add(y));
    }
    for (const c of n.children) walk(c);
  };
  for (const c of catalog.values()) walk(c.prerequisites);
  // and the course before each option, when it has one of the same department and level: CH 101 before CH 102 and
  // CH 109 before CH 110 are alternatives, and so is CH 101 beside CH 171, a one-term general chemistry
  const before = (x: string): string | null => {
    const pre = catalog.get(x)?.prerequisites;
    const p = parseCode(x);
    if (pre?.type !== "course" || !p) return null;
    const q = parseCode(pre.course);
    return q && q.school === p.school && q.dept === p.dept && Math.floor(q.numeric / 100) === Math.floor(p.numeric / 100) ? pre.course : null;
  };
  const pairs = [...m].flatMap(([x, ys]) => [...ys].map((y) => [x, y] as const));
  const link = (x: string, y: string) => {
    if (x === y || coursesNamed(catalog.get(x)?.prerequisites ?? null).has(y) || coursesNamed(catalog.get(y)?.prerequisites ?? null).has(x)) return;
    m!.set(x, (m!.get(x) ?? new Set()).add(y));
    m!.set(y, (m!.get(y) ?? new Set()).add(x));
  };
  for (const [x, y] of pairs) {
    const bx = before(x), by = before(y);
    if (bx && by) link(bx, by);
    else if (bx && !catalog.get(y)?.prerequisites) link(bx, y);
  }
  alternativesMemo.set(catalog, m);
  return m;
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

/** Courses a student arranges with a department: independent work, an honors thesis, directed study, an internship. */
const SELF_DIRECTED = /\b(independent (work|study|research)|directed (study|research)|honors (thesis|research|work)|senior thesis|thesis|internship)\b/i;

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
  const errors = (x: typeof r) => x.plan.flags.filter((f) => f.code === "UNPLACED").length + x.audit.sets.reduce((n, a) => n + a.open.filter((o) => !o.unresolved && o.missingCourses > 0).length, 0);
  for (let i = 0; i < 2 && r.lateHubPicks.length; i++) {
    for (const c of r.lateHubPicks) skipped.add(c);
    const next = planOnce(input, excluded, skipped);
    if (!next.plan.graduationStrm || !r.plan.graduationStrm || next.plan.graduationStrm >= r.plan.graduationStrm || errors(next) > errors(r)) break;
    r = next;
  }
  // a requirement pick placed at low odds (LC 313 in a spring, where it runs in the fall) gives way to another
  // course on its list, when that plan finishes no later, leaves nothing more open, and holds fewer such courses
  const late = (x: typeof r) => x.plan.graduationStrm ?? "9999";
  // how far a plan's courses sit below a fair chance, summed: LC 318 at 26% sits nearer than LC 486 at 7%
  const shortOdds = (x: typeof r) => x.plan.terms.reduce((n, t) => n + t.items.reduce((m, it) => m + Math.max(0, FAIR_CHANCE - (it.probability ?? 1)), 0), 0);
  // and how many courses sit off their timing rules (a CGS student's major course in year 2)
  const offTime = (x: typeof r) => x.plan.flags.filter((f) => f.code === "TIMING_RELAXED").length;
  const better = (next: typeof r) => {
    if (late(next) > late(r) || errors(next) > errors(r) || offTime(next) > offTime(r)) return false;
    const a = next.lowOddsPicks.length + offTime(next);
    const b = r.lowOddsPicks.length + offTime(r);
    // finishing earlier with no more such courses counts too (German through CGS on time once LG 463 gives way)
    return a < b || (a === b && (late(next) < late(r) || shortOdds(next) < shortOdds(r) - 0.05));
  };
  const crowded = new Set<Strm>();
  for (let i = 0; i < 3 && (r.lowOddsPicks.length || r.crowdPicks.length || r.latePicks.length); i++) {
    const tried = new Set([...skipped, ...r.lowOddsPicks]);
    const next = r.lowOddsPicks.length ? planOnce(input, excluded, tried, crowded) : null;
    if (next && better(next)) {
      for (const c of r.lowOddsPicks) skipped.add(c);
      r = next;
      continue;
    }
    // one at a time, when the list has no other course for one of them (a capstone list does; a French sequence does not)
    let moved = false;
    for (const c of [...r.lowOddsPicks.slice(0, 3), ...r.crowdPicks.slice(0, 4), ...r.blockPicks.filter((x) => !skipped.has(x)).slice(0, 3), ...r.latePicks.filter((x) => !skipped.has(x)).slice(0, 3)]) {
      let one = planOnce(input, excluded, new Set([...skipped, c]), crowded);
      // the course that took its place, when it lands at low odds too (LC 451 for LC 480), gives way as well
      const fresh = one.lowOddsPicks.filter((x) => !r.lowOddsPicks.includes(x));
      if (!better(one) && fresh.length) {
        const two = planOnce(input, excluded, new Set([...skipped, c, ...fresh]), crowded);
        if (better(two)) {
          for (const x of fresh) skipped.add(x);
          one = two;
        }
      }
      if (!better(one)) continue;
      skipped.add(c);
      r = one;
      moved = true;
      break;
    }
    // the picks crowding a term all at once, when each alone gives way to another course for the same term
    if (!moved && r.crowdPicks.length > 1) {
      const all = planOnce(input, excluded, new Set([...skipped, ...r.crowdPicks]), crowded);
      if (better(all)) {
        for (const c of r.crowdPicks) skipped.add(c);
        r = all;
        moved = true;
      }
    }
    // the choices steer clear of the full term: the lists pick courses that run in other terms
    const more = r.crowdTerms.filter((x) => !crowded.has(x));
    if (!moved && more.length) {
      const wider = new Set([...crowded, ...more]);
      const steered = planOnce(input, excluded, skipped, wider);
      if (better(steered)) {
        for (const x of more) crowded.add(x);
        r = steered;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return { plan: r.plan, audit: r.audit };
}

function planOnce(
  input: PlannerInput,
  excludedAbroad: ReadonlySet<string>,
  skippedPicks: ReadonlySet<string> = new Set(),
  crowdedTerms: ReadonlySet<Strm> = new Set(),
): PlannerResult & { brokenAbroad: string[]; lateHubPicks: string[]; lowOddsPicks: string[]; crowdPicks: string[]; crowdTerms: Strm[]; blockPicks: string[]; latePicks: string[] } {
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
  // and a course another prerequisite names as its alternative (CH 101, CH 109 and CH 171, each a first term of general
  // chemistry): a free pick takes one of them
  const alternatives = alternativesIn(catalog);
  // a course the newest course list leaves out (CH 111 and CH 112, last listed in 2023-24 and 2025-26) is one BU has
  // dropped, unless BU still runs it at a fair chance (OTP MS 501 and MS 502, which ran through 2026-27)
  const newestYear = newestCatalogYear(catalog);
  const retiredMemo = new Map<string, boolean>();
  const retired = (code: string) => {
    let v = retiredMemo.get(code);
    if (v === undefined) {
      const ys = catalog.get(code)?.catalogYears ?? [];
      v = !!newestYear && ys.length > 0 && !ys.includes(newestYear) && !historyCodes.has(code) && bestProb(code) < FAIR_CHANCE;
      retiredMemo.set(code, v);
    }
    return v;
  };
  const hasAlternative = (code: string) => {
    const alts = alternatives.get(code);
    return !!alts && [...historyCodes, ...chosen.keys(), ...lockedCodes].some((o) => o !== code && alts.has(o));
  };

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
      a = audit({ catalog, sets: student.programs, pool: poolNow(), accelerated: student.accelerated, options: { openCost, retired } });
      auditMemo.set(key, a);
    }
    return a;
  };

  const bestProb = (code: string) => {
    let best = 0;
    for (const t of allTerms()) best = Math.max(best, baseOffering(code, t.strm).probability);
    return best;
  };
  // between equal options of a choice, the audit takes the one whose courses run (CH 109 and CH 110 over CH 111 and
  // CH 112), and in many sections (a language requirement in French or Spanish over Wolof, which runs one section)
  const runsMemo = new Map<string, number>();
  const openCost = (code: string) => {
    let v = runsMemo.get(code);
    if (v === undefined) {
      // a pick an earlier plan could place only at low odds counts as rare (BI 513 in a senior spring gives way to BB 522)
      const skip = skippedPicks.has(code) || (catalog.get(code)?.crossListings ?? []).some((x) => skippedPicks.has(x));
      const rare = catalog.has(code) && !retired(code) && !skip ? Math.max(0, 1 - bestProb(code) / FAIR_CHANCE) : 1;
      const few = 1 - Math.min(4, Math.log2(1 + (input.typicalSections?.get(code) ?? 0))) / 4;
      runsMemo.set(code, (v = Math.min(1, rare + few / 2)));
    }
    return v;
  };
  // courses kept for students in a program: the Core Curriculum, Kilachand, CGS
  // and Metropolitan College (evening and part-time courses) for its own students
  const inKhc = student.programs.some((p) => p.id.startsWith("khc"));
  const inMet = student.programs.some((p) => p.id.startsWith("met-") || p.id === "school-met" || /^school-met\b/.test(p.id));
  // the Core Curriculum (its minor, or a Core section a program names) opens CAS CC courses
  const inCore = student.programs.some((p) => /core-curriculum/.test(p.id));
  // Questrom's Cross-Functional Core (QST SM 323, 16 credits) is the business school's own junior semester
  const inQst = student.programs.some((p) => p.id.startsWith("questrom-") || /^school-questrom\b/.test(p.id));
  // the Integrated Science Experience (BI 116, CH 116, NE 116 and their 218 sequels) takes students it accepts:
  // a student already in it has one of its courses on the record
  const ISE = /\bIntegrated Science Experience\b/i;
  const iseCourse = (code: string) => ISE.test(`${catalog.get(code)?.title ?? ""} ${catalog.get(code)?.prerequisitesRaw ?? ""}`);
  const inIse = [...historyCodes, ...prefs.mustTake, ...prefs.locked.map((l) => l.code)].some(iseCourse);
  const programOnly = (code: string) =>
    !historyCodes.has(code) && !prefs.mustTake.includes(code) && !lockedCodes.has(code) &&
    ((/^CAS CC /.test(code) && !inCore) || (/^KHC /.test(code) && !inKhc) || (/^CGS /.test(code) && !cgsCal) || (/^MET /.test(code) && !inMet) || (code === "QST SM 323" && !inQst) || (iseCourse(code) && !inIse));
  // between requisite options, a course that runs every term and in many sections (WR 120 over a one-section seminar)
  // and a course the student's own major, minor or college names (MA 123 for an engineer, where MA 121 also meets MA 124's prerequisite)
  const programNamed = new Set(
    student.programs
      .filter((p) => p.layer === "major" || p.layer === "minor" || p.layer === "college")
      .flatMap((p) => JSON.stringify(p.tree).match(/\b[A-Z]{3} [A-Z]{2} \d{3}[A-Z]?\b/g) ?? []),
  );
  // a language course for heritage or native speakers ("for students who speak Mandarin"): a student on the
  // standard track takes it only when it is their choice
  const heritageTrack = (code: string) => {
    const c = catalog.get(code);
    return !!c && LANGUAGE_DEPTS.includes(c.dept) && HERITAGE.test(`${c.title ?? ""} ${(c.description ?? "").slice(0, 400)}`);
  };
  const studiesCourse = (code: string) => historyCodes.has(code) || prefs.mustTake.includes(code) || lockedCodes.has(code);
  const avoidRank = (code: string) =>
    (heritageTrack(code) && !studiesCourse(code) ? 5 : 0) +
    (programOnly(code) ? 50 : 0) + 1 - bestProb(code) + 0.5 / (1 + (input.typicalSections?.get(code) ?? 0)) - (programNamed.has(code) ? 1 : 0);
  /** Courses a pick brings with it: its whole unmet prerequisite and corequisite chain (one with no plannable path counts as 4). */
  // the courses a course still needs before it (prerequisites and corequisites, each with its own chain);
  // unmet counts a tree the plan has no route through
  // the prerequisite chains of this round's picks, which come along later in the round: a second pick from the same
  // list costs nothing for them (LF 308 after LF 307, where the French sequence already leads up to both)
  const brought = new Set<string>();
  const prereqChain = (code: string) => {
    const done = new Set([...historyCodes, ...chosen.keys(), ...lockedCodes, ...brought]);
    const extra = new Set<string>();
    let unmet = 0;
    // prerequisites and corequisites both come along, each with its own chain
    const walk = (c: string, depth: number): number => {
      if (depth > 5) return 0;
      let n = 0;
      for (const tree of [coursePath(catalog.get(c)?.prerequisites), catalog.get(c)?.corequisites]) {
        if (!tree) continue;
        // the course the chain starts from counts as taken: a corequisite that names it back (CH 218 with BI 218) is met
        const need = coursesToMeet(tree, { catalog, done: new Set([...done, ...extra, code, c]), creditsEarned: 999 }, avoidRank);
        if (need === null) {
          n += 4;
          unmet++;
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
    const n = walk(code, 0);
    // the terms the chain takes before the course: a prerequisite adds a term, a corequisite shares one
    const termsMemo = new Map<string, number>();
    const termsBefore = (c: string, depth: number): number => {
      if (depth > 6) return 0;
      const m = termsMemo.get(c);
      if (m !== undefined) return m;
      let most = 0;
      for (const [tree, step] of [[coursePath(catalog.get(c)?.prerequisites), 1], [catalog.get(c)?.corequisites, 0]] as const) {
        if (!tree) continue;
        for (const x of coursesToMeet(tree, { catalog, done: new Set([...done, code, c]), creditsEarned: 999 }, avoidRank) ?? []) most = Math.max(most, step + termsBefore(x, depth + 1));
      }
      termsMemo.set(c, most);
      return most;
    };
    return { n, courses: [...extra], unmet, terms: termsBefore(code, 0) };
  };
  const prereqGap = (code: string) => prereqChain(code).n;

  for (const code of prefs.mustTake) {
    if (isTaken(code)) continue;
    chosen.set(code, { code, credits: cr(code), for: [], rank: 0, why: "You chose to take this course", graduate: false });
  }
  for (const k of core)
    if (!isTaken(k.code)) chosen.set(k.code, { code: k.code, credits: k.credits, for: [], rank: 1, why: "Part of the CGS core", graduate: false });
  // the courses a CGS pathway takes in place of its Natural Sciences core (CH 109 and CH 110 for chemistry) come
  // with the core years, so a major's own choice of options counts them first
  if (student.cgs) {
    const set = student.programs.find((p) => p.id === student.cgs!.programSetId);
    const walk = (n: RuleNode, path: string) => {
      if (n.type === "course") {
        if (!isCgsCourse(n.course) && catalog.has(n.course) && !isTaken(n.course) && !chosen.has(n.course))
          chosen.set(n.course, { code: n.course, credits: cr(n.course), for: [{ setId: set!.id, path }], rank: 1, why: "Part of your CGS pathway", graduate: false });
      } else if (n.type === "all_of") n.children.forEach((c, i) => walk(c, `${path}.${i}`));
    };
    if (set) walk(set.tree, "0");
  }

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
    // one cover takes one of a set of alternatives (CH 101 or CH 109 or CH 171)
    const clash = (code: string, picked: string[]) => picked.some((x) => alternatives.get(code)?.has(x));
    // a pick costs one course plus the courses its prerequisites bring (BI 116 carries four units, and CH 101 and CH 116)
    const cost = new Map([...covers.keys()].map((code) => [code, 1 + prereqGap(code)]));
    const costOf = (xs: string[]) => xs.reduce((t, c) => t + cost.get(c)!, 0);
    // greedy cover first: an upper bound for the search
    const greedy = (): string[] => {
      const left = [...need];
      const out: string[] = [];
      while (left.some((x) => x > 0)) {
        let best: string | null = null;
        for (const code of covers.keys())
          if (!out.includes(code) && !clash(code, out) && gain(code, left) > 0 && (!best || gain(code, left) / cost.get(code)! > gain(best, left) / cost.get(best)! || (gain(code, left) / cost.get(code)! === gain(best, left) / cost.get(best)! && pref.get(code)! > pref.get(best)!)))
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
        if (costOf(picked) < costOf(best) || (costOf(picked) === costOf(best) && score(picked) > score(best))) best = [...picked];
        return;
      }
      if (costOf(picked) + Math.ceil(remaining / widest) > costOf(best)) return;
      let at = -1;
      left.forEach((x, i) => {
        if (x > 0 && (at < 0 || byUnit[i].length < byUnit[at].length)) at = i;
      });
      const options = byUnit[at]
        .filter((c) => !picked.includes(c) && !clash(c, picked))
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
  const forOwnMajors = (code: string) =>
    rulesFor(code, timing, catalog, home).some((r) => !LEVEL_RULE_IDS.has(r.id) && !SHARED_RULE_IDS.has(r.id) && /\bfor (?:\w+ )?majors\b|\bmajors only\b/i.test(r.text));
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
  const lastYearOf = finalYear(student);
  const yearsBefore0 = transferYears(student);
  // a pick that gave way takes its cross-listings with it (CAS AA 297, HI 297 and WS 297 are one course)
  const skippedPick = (code: string) => skippedPicks.has(code) || (catalog.get(code)?.crossListings ?? []).some((x) => skippedPicks.has(x));
  const termProbMemo = new Map<string, number>();
  // the terms a course's prerequisite chain takes before it, from what the student has taken (LC 111 to LC 311 and
  // a second 300-level course before LC 420): a prerequisite adds a term, a corequisite shares one
  const chainMemo = new Map<string, number>();
  const chainTerms = (code: string, depth = 0): number => {
    const m = chainMemo.get(code);
    if (m !== undefined) return m;
    if (depth > 8) return 0;
    chainMemo.set(code, 0);
    const done = new Set([...historyCodes, ...lockedCodes]);
    let most = 0;
    for (const [tree, step] of [[coursePath(catalog.get(code)?.prerequisites), 1], [catalog.get(code)?.corequisites, 0]] as const) {
      if (!tree) continue;
      for (const x of coursesToMeet(tree, { catalog, done: new Set([...done, code]), creditsEarned: 999 }, avoidRank) ?? []) most = Math.max(most, step + chainTerms(x, depth + 1));
    }
    chainMemo.set(code, most);
    return most;
  };
  const termProb = (code: string) => {
    let p = termProbMemo.get(code);
    if (p !== undefined) return p;
    // the earliest year its timing rules allow (the final year, or "junior or senior year")
    const rs = rulesFor(code, timing, catalog, home).filter((r) => !LEVEL_RULE_IDS.has(r.id));
    const from = Math.max(0, ...rs.map((r) => (r.kind === "final_year" ? lastYearOf : r.kind === "year_window" ? (r.minYear ?? 0) : 0)));
    // and the earliest term its prerequisite chain reaches
    const steps = chainTerms(code);
    const best = (reach: boolean) => {
      let q = 0;
      let k = 0;
      for (const t of allTerms()) {
        const counts = t.kind !== "summer" || prefs.summer;
        const y = yearOfStudy(student.entryStrm, t.strm, !!student.cgs, yearsBefore0);
        // a term an earlier plan found full of courses that run only there (a fall of fall-only Chinese courses),
        // and a term abroad, which takes the program's courses (LF 478's spring in Arezzo)
        if ((!reach || k >= steps) && !crowdedTerms.has(t.strm) && t.kind !== "abroad" && (!from || (t.kind !== "summer" && y >= from)))
          q = Math.max(q, baseOffering(code, t.strm).probability);
        if (counts) k++;
      }
      return q;
    };
    p = best(true) || best(false);
    termProbMemo.set(code, p);
    return p;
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
        (named.includes(code) || !hasAlternative(code)) &&
        (slot.layer !== "hub" || !skippedPick(code)) &&
        // a schedule variant ("CAS BI 315S", a summer section) stands in for its home course only when the list names it
        (named.includes(code) || baseOf(code) === code || !catalog.has(baseOf(code))) &&
        // a CGS core course (103, 104, 201, 202) runs in its own core term: only the student's own core takes one
        !(cgsCal && cgsTermFor(code, cgsCal) && !coreCodes.has(code)),
    );
    // a course BU's course list lacks (an old code a program still lists) only when the listed ones run short
    const listed = fits.filter((code) => catalog.has(code) && !retired(code));
    if (listed.length >= Math.max(1, slot.missingCourses)) fits.splice(0, fits.length, ...listed);
    // an open requirement suggests regular courses: independent work, an honors thesis or an internship only when the requirement names it
    const regular = fits.filter((code) => named.includes(code) || !SELF_DIRECTED.test(catalog.get(code)?.title ?? ""));
    if (regular.length >= Math.max(1, slot.missingCourses)) fits.splice(0, fits.length, ...regular);
    // a heritage speakers' track (LC 116, 216 and 316 "for students who speak Mandarin") only when nothing else fits
    const standard = fits.filter((code) => !heritageTrack(code) || studiesCourse(code));
    if (standard.length >= Math.max(1, slot.missingCourses)) fits.splice(0, fits.length, ...standard);
    // a pick an earlier plan could place only at low odds gives way when the list has others
    const fresh = slot.layer === "hub" ? fits : fits.filter((code) => !skippedPick(code));
    if (fresh.length >= Math.max(1, slot.missingCourses)) fits.splice(0, fits.length, ...fresh);
    // a course the Bulletin sets for its own department's majors ("Required workshop for majors, normally taken in the
    // sophomore year") counts for another program only when that program names it
    const slotHome = homeDept(slot.setId);
    const setSchool = (() => {
      const x = slot.setId.split("@")[0].split("-")[0].toUpperCase();
      return ({ QUESTROM: "QST", WHEELOCK: "WED", SARGENT: "SAR" } as Record<string, string>)[x] ?? x;
    })();
    const ownMajor = (code: string) => code.slice(0, 6) === slotHome && code.startsWith(setSchool + " ");
    const opened = fits.filter((code) => named.includes(code) || ownMajor(code) || !forOwnMajors(code));
    if (opened.length >= Math.max(1, slot.missingCourses)) fits.splice(0, fits.length, ...opened);
    // a Hub unit or a free elective starts no new language: one the student already studies, or a course outside the languages
    // and takes no course the Bulletin times for its own majors ("a workshop for majors, sophomore year")
    const outsideLanguages = slot.layer === "hub" || slot.filters.some((f) => f.any_course) ? fits.filter((code) => named.includes(code) || ((!isLanguageCourse(code) || studiesLanguage(code)) && !majorsTimed(code))) : fits;
    const all = outsideLanguages.length >= Math.max(1, slot.missingCourses) ? outsideLanguages : fits;
    // a course picked for the student runs at least half the time; a slot with too few such courses keeps them all
    // (a course for the final year counts the final year's terms: a capstone that runs in sophomore springs only
    // gives way to one the senior year holds)
    const likely = all.filter((code) => termProb(code) >= AUTO_PICK_MIN);
    const fair = all.filter((code) => termProb(code) >= FAIR_CHANCE);
    const need = Math.max(1, slot.missingCourses);
    const cands = likely.length >= need ? likely : fair.length >= need ? fair : all;
    const score = (code: string) => {
      // a Hub unit counts half: Hub units overlap, and most courses a plan takes cover two or three of them on the way
      const others = allOpen.filter((o) => o !== slot && !o.unresolved && o.accepts(code)).reduce((t, o) => t + (o.layer === "hub" ? 0.5 : 1), 0);
      const variant = baseOf(code) !== code ? 2 : 0;
      // each course a pick brings along costs more than one other requirement it also covers
      // a short course (3 credits) leaves the degree a credit short later on
      const short = Math.max(0, cpc - cr(code));
      const widely = Math.min(3, Math.log2(1 + (input.typicalSections?.get(code) ?? 0))) * 0.5;
      // among a program's open electives, its own department's courses come first, as an advisor would suggest
      const home = slot.layer === "major" || slot.layer === "minor" ? homeDept(slot.setId) : null;
      const own = home && code.startsWith(home + " ") && !timedCodes.has(code) && (catalog.get(code)?.level ?? 100) < 500 ? 2 : 0;
      // a course the chain brings that one of the programs' own open requirements also takes (CH 101 and CH 102
      // before BI 203, where the major asks for a general chemistry sequence) costs little: the plan takes it anyway
      const chain = prereqChain(code);
      // (a requirement the pick fills itself, such as the lab science BI 218 meets, leaves no room for its prerequisites)
      const covered = (x: string) => allOpen.some((o) => o !== slot && !o.unresolved && o.layer !== "hub" && o.layer !== "university" && o.accepts(x) && !o.accepts(code));
      const gapCost = (chain.n - chain.courses.length) * 12 + chain.courses.reduce((t, x) => t + (covered(x) ? 3 : 12), 0);
      return others * 10 + termProb(code) * 5 - gapCost - short * 1.5 - (catalog.get(code)?.level ?? 100) / 200 - variant + widely + own;
    };
    // when too few run at least half the time, the ones that do still come first and the rest fill what is left
    // (LG 305, 307 and 309 before LG 308 at 16%, which counts toward a second list too)
    const tier = (code: string) => (cands === all && termProb(code) >= AUTO_PICK_MIN ? 1 : 0);
    const scored = cands.map((code) => ({ code, s: score(code), t: tier(code) }));
    scored.sort((a, b) => b.t - a.t || b.s - a.s || a.code.localeCompare(b.code));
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
        if (r.kind === "final_year") return finalYearOk(code, strm, y, lastYr, catalog);
        return true;
      });
    // the longest chain of the student's own program courses that follows a course, one term each (AR 242, then
    // the junior and senior painting studios AR 341, 342, 345 and 346)
    const followers = new Map<string, string[]>();
    for (const y of programNamed) for (const x of coursesNamed(catalog.get(y)?.prerequisites ?? null)) followers.set(x, [...(followers.get(x) ?? []), y]);
    const afterMemo = new Map<string, number>();
    const namedAfter = (code: string, seen = new Set<string>()): number => {
      const m = afterMemo.get(code);
      if (m !== undefined) return m;
      if (seen.has(code)) return 0;
      seen.add(code);
      const h = Math.max(0, ...(followers.get(code) ?? []).filter((y) => !isTaken(y)).map((y) => 1 + namedAfter(y, seen)));
      afterMemo.set(code, h);
      return h;
    };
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
        chain: (code) => {
          const c = prereqChain(code);
          return c.unmet ? null : { courses: c.courses, terms: c.terms };
        },
        termsBefore: terms.filter((x) => x.kind === "regular" && x.strm < t.strm && !(student.leaves ?? []).includes(x.strm)).length,
        season: parseStrm(t.strm).season,
        delays: (code) => namedAfter(code) > terms.filter((x) => x.kind === "regular" && x.strm > t.strm && x.strm <= target && !(student.leaves ?? []).includes(x.strm)).length,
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
  const repeatSlots = new Set<string>();
  const fillLayers = (sets: RequirementSet[], graduate: boolean) => {
    for (const group of LAYER_GROUPS) {
      const ids = new Set(sets.filter((s) => group.includes(s.layer)).map((s) => s.id));
      if (!ids.size) continue;
      for (let round = 0; round < 3; round++) {
        brought.clear();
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
          // its one repeating course is picked; the repeats take it again
          if (repeatSlots.has(`${slot.setId}|${slot.path}`)) continue;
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
          // credits from courses that each repeat (lessons on one instrument, an ensemble each term) take one
          // of them, and the repeats below take it again term after term
          const firstNew = ordered.find((c) => !isTaken(c) && !hasEquivalent(c));
          if (firstNew && slot.byCredits && needCredits > cr(firstNew) && ordered.every((c) => catalog.get(c)?.repeatable)) {
            repeatSlots.add(`${slot.setId}|${slot.path}`);
            ordered.splice(0, ordered.length, firstNew);
          }
          for (let k = 0; k < ordered.length; k++) {
            const code = ordered[k];
            if (needCourses <= 0 && needCredits <= 0) break;
            if (isTaken(code) || hasEquivalent(code) || (!slot.namedOptions.includes(code) && hasAlternative(code))) continue;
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
            // a list's language courses stay in one language ("two courses in a language": German 1 and German 2)
            if (isLanguageCourse(code) && (needCourses > 0 || needCredits > 0)) {
              const same = ordered.slice(k + 1).filter((x) => !isLanguageCourse(x) || x.slice(0, 6) === code.slice(0, 6));
              if (same.some((x) => isLanguageCourse(x))) ordered.splice(k + 1, ordered.length, ...same);
            }
            // the rest of the list ranks again with this pick's chain on its way
            const chain = prereqChain(code).courses;
            if ((needCourses > 0 || needCredits > 0) && chain.length && !repeatSlots.has(`${slot.setId}|${slot.path}`)) {
              for (const x of chain) brought.add(x);
              const rest = new Set(ordered.slice(k + 1));
              const again = candidatesFor(slot, allOpen).filter((c) => rest.has(c));
              ordered.splice(k + 1, ordered.length, ...again.filter((c) => !slot.capFor(c)), ...again.filter((c) => slot.capFor(c)));
            }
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
      // locked and abroad courses keep the prerequisites they need too
      for (const code of new Set([...chosen.keys(), ...lockedCodes]))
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
    const isNamed = (x: string, names: Set<string>) => names.has(x) || (/^CGS .*\dE$/.test(x) && names.has(x.slice(0, -1))) || [...names].some((n) => sameAs(n, x));
    const all = tree ? codesChosen.filter((x) => x !== code && isNamed(x, named)) : [];
    out = all;
    // one of several ("MA 123, MA 124 or MA 127"): the earliest option the plan takes is the corequisite
    if (tree?.type === "one_of" && all.length > 1) {
      const routes = tree.children
        .map((ch) => ({ names: coursesNamed(ch), picked: all.filter((x) => isNamed(x, coursesNamed(ch))) }))
        .filter((r) => r.names.size && r.picked.length >= r.names.size)
        .sort((a, b) => Math.max(...a.picked.map((x) => parseCode(x)?.numeric ?? 0)) - Math.max(...b.picked.map((x) => parseCode(x)?.numeric ?? 0)));
      if (routes.length) out = routes[0].picked;
    }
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
  const courseShare = (credits: number) => Math.min(1, credits / cpc);
  const mixCounts = (t: TermSlot): Record<MixCategory, number> => {
    const c = { major: 0, requirement: 0, flexible: 0 };
    // first-year writing and FY 101 keep their own year: they leave the term's mix to everything else;
    // a short course (a 1-credit ensemble or lab) counts for its share of a full one
    for (const i of t.items) if (i.credits > 0 && !(i.code && earlyTimed(i.code))) c[itemCat(i)] += courseShare(i.credits);
    return c;
  };

  // ---- timing rules
  // a course's own year rule (writing, capstone, a program's timing) wins over the level defaults
  const rulesMemo = new Map<string, TimingRule[]>();
  const stepMemo = new Map<string, boolean>();
  const sequenceStep = (code: string, depth = 0): boolean => {
    const hit = stepMemo.get(code);
    if (hit !== undefined) return hit;
    let v = false;
    const pre = catalog.get(code)?.prerequisites;
    if (!pre) v = (height.get(code) ?? 0) >= 2;
    else if (depth < 8) {
      const p = parseCode(code);
      v = !!p && [...coursesNamed(pre)].some((x) => {
        const q = parseCode(x);
        return !!q && q.school === p.school && q.dept === p.dept && q.numeric === p.numeric - 1 && sequenceStep(x, depth + 1);
      });
    }
    stepMemo.set(code, v);
    return v;
  };
  const rulesOf = (code: string) => {
    let out = rulesMemo.get(code);
    if (out) return out;
    const rs = rulesFor(code, timing, catalog, home);
    const own = rs.some((r) => !LEVEL_RULE_IDS.has(r.id) && (r.kind === "year_window" || r.kind === "final_year" || r.kind === "first_fall"));
    out = own ? rs.filter((r) => !LEVEL_RULE_IDS.has(r.id)) : rs;
    // a course that starts a sequence of its own, with nothing before it, may come in year 1 whatever its number,
    // and so may each next course of the sequence (American Sign Language 1 to 4 are WED DE 381 to 384)
    if (sequenceStep(code)) out = out.filter((r) => r.id !== "upper-level-later");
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
  // student teaching keeps its year even when the plan runs short of room: finishing later beats a practicum in year 1
  const HARD_TIMING = new Set(["student-teaching", "pre-practicum"]);
  // and a 500-level or graduate course waits past year 1
  const hardTimingOk = (code: string, t: TermSlot): boolean => {
    const y = yearOf(t.strm);
    // graduate-numbered courses after year 1, except ROTC and the lessons and ensembles music students repeat from year 1
    if ((parseCode(code)?.numeric ?? 0) >= 500 && y < 2 && yearOf(input.startStrm) < 2 && !/^OTP /.test(code) && !catalog.get(code)?.repeatable) return false;
    for (const r of rulesOf(code)) {
      if (!HARD_TIMING.has(r.id)) continue;
      if (r.kind === "year_window" && r.minYear != null && y < r.minYear) return false;
      if (r.kind === "final_year" && !finalYearOk(code, t.strm, y, lastYear, catalog)) return false;
    }
    return true;
  };

  const timingOk = (code: string, t: TermSlot, levels = true): boolean => {
    if (cgsWaits(code, t) || !hardTimingOk(code, t)) return false;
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
      if (r.kind === "final_year" && !finalYearOk(code, t.strm, y, lastYear, catalog)) return false;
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
      if (r.kind === "final_year" && !finalYearOk(code, t.strm, y, lastYear, catalog)) return false;
      if (r.kind === "consecutive_sequence") {
        const prev = seqPrev(code, r);
        if (prev?.strm && nextRegularTerm(prev.strm) >= input.startStrm && t.strm !== nextRegularTerm(prev.strm)) return false;
      }
    }
    return true;
  };

  // ---- chain slack: a course with h dependents in a chain needs h regular terms after it
  const regularStrms = terms.filter((t) => t.kind !== "summer" && t.strm <= target).map((t) => t.strm);
  // and each course after it waits for a term it runs: a spring-only course two links on may need a year
  const LATE: Strm = "9999";
  const endMemo = new Map<string, Strm>();
  const chainEnd = (code: string, strm: Strm, depth = 0): Strm => {
    const k = `${code}|${strm}`;
    const hit = endMemo.get(k);
    if (hit) return hit;
    let end = strm;
    if (depth < 12)
      for (const d of dependents(code)) {
        if (lockedCodes.has(d)) continue;
        const next = regularStrms.find((x) => x > strm && baseOffering(d, x).probability >= threshold) ?? regularStrms.find((x) => x > strm);
        const e = next ? chainEnd(d, next, depth + 1) : LATE;
        if (e > end) end = e;
        if (end === LATE) break;
      }
    endMemo.set(k, end);
    return end;
  };
  const slackOk = (code: string, t: TermSlot) => {
    if (t.strm > target) return true;
    const after = regularStrms.filter((s) => s > t.strm).length;
    if (after < Math.min(height.get(code) ?? 0, regularStrms.length - 1)) return false;
    // a chain that ends past the target from here, but inside it from an earlier term, starts earlier
    if ((height.get(code) ?? 0) > 0 && chainEnd(code, t.strm) > target) return !regularStrms.some((x) => x < t.strm && chainEnd(code, x) <= target);
    return true;
  };
  const capOk = (code: string, t: TermSlot) =>
    catOf.get(code) !== "major" || t.kind === "summer" || mixCounts(t).major + courseShare(cr(code)) <= majorCap;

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
  // the place, among the terms in order, a course must come before: the term abroad that needs it, or one term
  // before a course that needs it and is due itself (Infinity when nothing abroad waits on it)
  const termIndex = new Map(allTerms().map((t) => t.strm).sort().map((x, i) => [x, i]));
  const dueMemo = new Map<string, number>();
  const dueBy = (code: string, seen = new Set<string>()): number => {
    const m = dueMemo.get(code);
    if (m !== undefined) return m;
    if (seen.has(code)) return Infinity;
    seen.add(code);
    const a = abroadBy(code);
    let v = a ? termIndex.get(a) ?? Infinity : Infinity;
    for (const d of dependents(code)) v = Math.min(v, dueBy(d, seen) - 1);
    dueMemo.set(code, v);
    return v;
  };
  // parts of one course share a title, less a closing part number (History and Literature of Music 1 and 2):
  // part 1 comes in an earlier term than part 2
  const partStem = (c: string) => (catalog.get(c)?.title ?? "").replace(/\s+(\d+|[IVX]+)$/i, "").trim().toLowerCase();
  const partMemo = new Map<string, boolean>();
  const partOf = (a: string, b: string) => {
    const k = a + "|" + b;
    let v = partMemo.get(k);
    if (v !== undefined) return v;
    const pa = parseCode(a), pb = parseCode(b);
    v = !!pa && !!pb && pa.school === pb.school && pa.dept === pb.dept && pb.numeric === pa.numeric + 1 &&
      Math.floor(pa.numeric / 100) === Math.floor(pb.numeric / 100) && !!partStem(a) && partStem(a) === partStem(b) && catalog.get(a)?.title !== catalog.get(b)?.title;
    partMemo.set(k, v);
    return v;
  };
  // parts of one course share a school and department ("CAS LF 211" and "CAS LF 212"), so other courses skip the check
  const partsOk = (code: string, strm: Strm) => {
    const dept = code.slice(0, code.lastIndexOf(" ") + 1);
    for (const [o, os] of placedAt) {
      if (o === code || !o.startsWith(dept)) continue;
      if ((partOf(code, o) && os <= strm) || (partOf(o, code) && os >= strm)) return false;
    }
    return true;
  };
  // topological order with priority: must-take, chains (longest first), then layer, lower level first
  const order: string[] = [];
  const indeg = new Map(codesChosen.map((x) => [x, deps.get(x)!.length]));
  // part 2 of a course waits for part 1, so part 1 takes its term first
  const partNext = new Map<string, string>();
  for (const a of codesChosen) for (const b of codesChosen) if (partOf(a, b)) partNext.set(a, b);
  for (const b of partNext.values()) indeg.set(b, indeg.get(b)! + 1);
  const key = (x: string) => {
    const w = chosen.get(x)!;
    // a Hub or elective pick with a prerequisite waits for the major's chains unless one of them needs it
    const inChain = height.get(x)! > 0 || (deps.get(x)!.length > 0 && w.rank <= 2);
    // a course a term abroad needs before it (PY 212 before Electric Circuits in Madrid), and its own prerequisites,
    // go ahead of the Hub picks, the one due soonest first
    const by = dueBy(x);
    const firstYear = earlyTimed(x) || by < Infinity;
    const group = w.rank === 0 ? 0 : firstYear ? 0.5 : inChain ? 1 : w.rank + 1;
    return [group, by, -height.get(x)!, parseCode(x)?.numeric ?? 0, x] as const;
  };
  const cmp = (a: string, b: string) => {
    const ka = key(a);
    const kb = key(b);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2] || ka[3] - kb[3] || ka[4].localeCompare(kb[4]);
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
    for (const d of [...dependents(x), ...(partNext.has(x) ? [partNext.get(x)!] : [])]) {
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
    const after = { ...before, [cat]: before[cat] + courseShare(cr(code)) };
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
      case "student-teaching": return "Student teaching comes in your final year.";
      case "pre-practicum": return "Practica start in your third year.";
      default:
        return r.kind === "final_year" ? "The Bulletin places it in your final year."
          : r.minYear && r.minYear === r.maxYear ? `The Bulletin places it in year ${r.minYear}.`
          : r.minYear ? `The Bulletin places it from year ${r.minYear}.`
          : r.maxYear ? `The Bulletin places it by the end of year ${r.maxYear}.`
          : "Follows the Bulletin's timing.";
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
  // part 1 of a course leaves a later term where part 2 runs (Capstone Project 1 in spring, 2 the next fall)
  const nextPartRoom = (code: string, strm: Strm) => {
    const b = partNext.get(code);
    if (!b || placedAt.has(b)) return true;
    return terms.some((u) => u.strm > strm && termAllows(u, b) && offering(b, u.strm).probability >= Math.min(threshold, FAIR_CHANCE) && timingOk(b, u, false));
  };
  const fits = (code: string, t: TermSlot, tier: Tier, group: string[], needRoom = true) =>
    termAllows(t, code) &&
    (tier === LAST_TIER || [code, ...group].every((g) => { const by = abroadBy(g), after = abroadAfter(g); return (!by || t.strm < by) && (!after || t.strm >= after); })) &&
    // summer holds courses that actually run in summer
    (t.kind !== "summer" || [code, ...group].every((g) => offering(g, t.strm).probability >= 0.2)) &&
    // a corequisite placed alongside needs its own prerequisites met too (ME 358 with ME 360)
    [code, ...group].every((g) => prereqOk(g, t.strm)) &&
    coreqOk(code, t) &&
    (!needRoom || hasRoom(t, group)) &&
    (tier.timing ? timingOk(code, t) : hardTimingOk(code, t)) &&
    (tier === LAST_TIER || (partsOk(code, t.strm) && nextPartRoom(code, t.strm))) &&
    (!tier.cap || capOk(code, t)) &&
    (!tier.slack || slackOk(code, t)) &&
    (!tier.threshold || [code, ...group].every((g) => offering(g, t.strm).probability >= (tier.fair ? Math.min(threshold, FAIR_CHANCE) : threshold)));

  const place = (code: string, depth = 0): void => {
    if (placedAt.has(code) || depth > 20) return;
    const w = chosen.get(code)!;
    const group = [code, ...coreqOf(code).filter((x) => !placedAt.has(x) && x !== code)];
    // a corequisite placed alongside has its own prerequisites placed first (PY 211 before PY 212 beside EK 307)
    for (const g of group.slice(1))
      for (const p of coursesNamed(catalog.get(g)?.prerequisites ?? null)) if (p !== code && chosen.has(p) && !placedAt.has(p) && !group.includes(p)) place(p, depth + 1);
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
    // (a term with room that comes no later, where only the slack rule fails, takes it as it is)
    const roomy = best(TIERS[1]);
    for (const t of cands) {
      if (roomy && roomy.strm <= t.strm) break;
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
        if (t.strm === at || t.kind === "abroad" || !hasRoom(t, [code]) || !prereqOk(code, t.strm) || !capOk(code, t) || !coreqOk(code, t) || !partsOk(code, t.strm)) continue;
        // better odds in a term past the target would cost a later graduation (WED SE 251 at 26% in an added fall)
        if (t.strm > target && at <= target) continue;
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
    partsOk(code, strm) &&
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
        // the department order is a preference: a course other placed courses wait on may go ahead of it
        const ok = fits(x, t, { ...TIERS[0], cap: false }, [x], false) && (orderOk(x, t.strm) || dependents(x).some((d) => placedAt.has(d)));
        if (ok && hasRoom(t, [x]) && capOk(x, t)) {
          putIn(t, x, "", offering(x, t.strm).probability);
          t.items[t.items.length - 1].reason = describe(x, t, offering(x, t.strm));
          done = true;
          break;
        }
        if (ok) {
          // a course with a corequisite may make way when its corequisites still line up in the term it goes to
          const ys = t.items
            .filter((i) => i.code && !i.locked && chosen.has(i.code) && !(height.get(i.code) ?? 0) && !coreCodes.has(i.code) && !chosen.get(i.code)!.graduate)
            .sort((a, b) => chosen.get(b.code!)!.rank - chosen.get(a.code!)!.rank);
          for (const yi of ys) {
            const y = yi.code!;
            removeFrom(y);
            // the course making way goes to the term x leaves, or to another regular term with room
            const dest = hasRoom(t, [x]) && capOk(x, t)
              ? [...(xt.kind === "regular" ? [xt] : []), ...terms.filter((u) => u.kind === "regular" && u !== t && u !== xt)].find((u) => hasRoom(u, [y]) && fits(y, u, TIERS[0], [y], false) && orderOk(y, u.strm) && coreqOk(y, u))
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
        // the order is a preference: a trade that leaves the two courses less likely to run stays undone
        if (offering(lo, hs).probability + offering(hi, ls).probability < offering(hi, hs).probability + offering(lo, ls).probability - 0.05) continue;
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

  // odds: two courses in different terms trade places when both meet their rules in the other's term and
  // their chances of running rise together (LI 283 to the spring it usually runs, LI 314 to its fall)
  for (let pass = 0; pass < 3; pass++) {
    let swapped = 0;
    const free = (c: string | null | undefined): c is string =>
      !!c && chosen.has(c) && !lockedCodes.has(c) && !coreCodes.has(c) && !chosen.get(c)!.graduate && !catalog.get(c)?.repeatable &&
      !coreqOf(c).length && !coreqHolders(c).length && offering(c, placedAt.get(c)!).probability < threshold;
    for (const a of [...placedAt.keys()].filter(free)) {
      const as = placedAt.get(a)!;
      const at = termOf(as)!;
      if (at.kind !== "regular" && at.kind !== "extra") continue;
      // a course inside the target stays inside it: better odds in an added term would cost a later graduation
      for (const bt of allTerms().filter((u) => u.strm !== as && (u.kind === "regular" || (u.kind === "extra" && at.kind === "extra")))) {
        const gainA = offering(a, bt.strm).probability - offering(a, as).probability;
        if (gainA <= 0) continue;
        const b = bt.items
          .map((i) => i.code)
          .filter((c): c is string => !!c && c !== a && chosen.has(c) && !lockedCodes.has(c) && !coreCodes.has(c) && !chosen.get(c)!.graduate && !catalog.get(c)?.repeatable && !coreqOf(c).length && !coreqHolders(c).length && cr(c) === cr(a))
          .map((c) => ({ c, gain: gainA + offering(c, as).probability - offering(c, bt.strm).probability }))
          .filter((x) => x.gain > 0.15)
          .sort((x, y) => y.gain - x.gain || x.c.localeCompare(y.c));
        // the likeliest trade first, then the next when the first breaks a rule (HI 175 to the fall it runs,
        // trading with HI 152 when WR 120 has to stay)
        let moved = false;
        for (const { c: bc } of b) {
          const aItem = at.items.find((i) => i.code === a)!, bItem = bt.items.find((i) => i.code === bc)!;
          removeFrom(a);
          removeFrom(bc);
          // a trade within one category leaves each term's mix as it was
          const sameMix = catOf.get(a) === catOf.get(bc);
          const rulesOk = (c: string, t: TermSlot) => prereqOk(c, t.strm) && timingOk(c, t, false) && (sameMix || capOk(c, t)) && !dependents(c).some((d) => placedAt.has(d) && placedAt.get(d)! <= t.strm);
          if (hasRoom(bt, [a]) && hasRoom(at, [bc]) && rulesOk(a, bt) && rulesOk(bc, at)) {
            const pa = offering(a, bt.strm), pb = offering(bc, at.strm);
            putIn(bt, a, describe(a, bt, pa), pa.probability);
            putIn(at, bc, describe(bc, at, pb), pb.probability);
            // each one's prerequisites still come before it once both have moved
            if (prereqOk(a, bt.strm) && prereqOk(bc, at.strm)) {
              moved = true;
              break;
            }
            removeFrom(a);
            removeFrom(bc);
          }
          at.items.push(aItem);
          placedAt.set(a, as);
          bt.items.push(bItem);
          placedAt.set(bc, bt.strm);
        }
        if (moved) {
          swapped += 1;
          break;
        }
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
    const opts = regular().filter((t) => !exclude.has(t) && prereqOk(code, t.strm) && coreqOk(code, t) && timingOk(code, t) && partsOk(code, t.strm) && offering(code, t.strm).probability >= minProb);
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
        // a course moved aside goes to a term at least about as likely as its own (HI 152 at 6% where it ran once)
        const keep = Math.min(threshold, Math.max(0.01, (m.probability ?? offering(mc, u.strm).probability) - 0.02));
        if (hasRoom(u, [code]) && tryPlace(mc, depth - 1, new Set([...exclude, u]), keep)) {
          if (dependentsOk(mc)) {
            putIn(u, code, describe(code, u, offering(code, u.strm)), offering(code, u.strm).probability);
            return true;
          }
          removeFrom(mc);
        }
        // a large course (an 8-credit practicum) can need two courses to make room
        if (!hasRoom(u, [code]) && cr(code) > cr(mc))
          for (const m2 of [...u.items]) {
            if (--budget < 0) break;
            const mc2 = m2.code;
            if (!movable(mc2) || mc2 === code || m2 === m) continue;
            removeFrom(mc2);
            const keep2 = Math.min(threshold, Math.max(0.01, (m2.probability ?? offering(mc2, u.strm).probability) - 0.02));
            if (hasRoom(u, [code]) && tryPlace(mc, depth - 1, new Set([...exclude, u]), keep)) {
              if (tryPlace(mc2, depth - 1, new Set([...exclude, u]), keep2) && dependentsOk(mc) && dependentsOk(mc2)) {
                putIn(u, code, describe(code, u, offering(code, u.strm)), offering(code, u.strm).probability);
                return true;
              }
              if (placedAt.has(mc2)) removeFrom(mc2);
              removeFrom(mc);
            }
            putIn(u, mc2, m2.reason, m2.probability ?? 0);
          }
        putIn(u, mc, m.reason, m.probability ?? 0);
      }
    return false;
  };

  // repeats: a requirement that lists one repeatable course for several terms ("Production (2 terms)")
  // takes a copy in each following regular term with room
  {
    const placedPool = (): Plan => ({ terms: allTerms().map((t) => ({ strm: t.strm, label: "", kind: t.kind, items: t.items.map((i) => ({ ...i })) })), flags: [], graduationStrm: null, targetGraduationStrm: target });
    const runRepeatAudit = () => audit({ catalog, sets: student.programs, pool: buildPool(student.history, placedPool(), catalog, { useAP: prefs.useAP, gradStartStrm: gradStart }), accelerated: student.accelerated });
    // one requirement at a time, auditing again after each: copies one requirement takes may count for another
    // (Music Organization in the Bachelor of Music and in its Program of Study)
    const doneSlots = new Set<string>();
    for (let round = 0; round < 40; round++) {
      const a = runRepeatAudit();
      let next: { s: (typeof a.sets)[number]; o: (typeof a.sets)[number]["open"][number]; c: string } | null = null;
      for (const s of a.sets) {
        for (const o of s.open) {
          if (o.unresolved || o.missingCourses <= 0 || doneSlots.has(`${s.setId}|${o.path}`)) continue;
          const c = [...placedAt.keys()].find((x) => catalog.get(x)?.repeatable && o.accepts(x));
          if (c) { next = { s, o, c }; break; }
        }
        if (next) break;
      }
      if (!next) break;
      const { s, o, c } = next;
      doneSlots.add(`${s.setId}|${o.path}`);
      {
        // a list counted in credits ("3 units") takes as many copies as the credits need
        // (MP 408 and MP 409 for 6 units of chamber music) that take turns, one a term
        const byCredits = (o.byCredits && repeatSlots.has(`${s.setId}|${o.path}`)) || (o.namedOptions.length > 0 && !o.filters.length && o.namedOptions.every((x) => catalog.get(x)?.repeatable));
        let need = byCredits ? Math.ceil(o.missingCredits / Math.max(1, cr(c))) : o.missingCourses;
        // numbered parts of one course take turns (Chamber Music 1 and 2); other options stay with the one chosen
        const stem = (x: string) => (catalog.get(x)?.title ?? x).replace(/\s+(\d+|[IVX]+)$/, "");
        const opts = byCredits ? [c, ...o.namedOptions.filter((x) => x !== c && o.accepts(x) && cr(x) === cr(c) && stem(x) === stem(c) && catalog.get(x)?.repeatable)] : [c];
        const copies = (x: string) => allTerms().reduce((n, u) => n + u.items.filter((i) => i.code === x).length, 0);
        const pick = () => [...opts].sort((x, y) => copies(x) - copies(y) || x.localeCompare(y))[0] ?? c;
        // later terms first; then earlier ones the prerequisites already allow
        const first = placedAt.get(c)!;
        // a program that gives music majors their lessons and ensembles holds that term's copy (the Royal College of Music)
        const lessonsHere = (t: TermSlot) => t.kind === "abroad" && !!t.abroad?.musicLessons && /^CFA (ML|MP) /.test(c);
        const order = terms
          .filter((t) => stretchable(t) || lessonsHere(t))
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
        const allowed = (t: TermSlot) => !t.items.some((i) => i.code === c || opts.includes(i.code ?? "")) && (t.strm > first || (prereqOk(c, t.strm) && timingOk(c, t, false)));
        for (const pass of [false, true])
          for (const t of order) {
            if (need <= 0) break;
            if (!allowed(t) || !(pass ? roomFor(t) : hasRoom(t, [c]))) continue;
            const x = pick();
            t.items.push({ code: x, credits: cr(x), for: [{ setId: s.setId, path: o.path }], probability: offering(x, t.strm).probability, reason: `Taken again: ${o.label}.` });
            need -= 1;
          }
        // a plan with no room left takes the rest in an added term, so the requirement is planned in full
        while (need > 0) {
          const t = terms.find((x) => x.kind === "extra" && !x.items.some((i) => i.code === c || opts.includes(i.code ?? "")) && hasRoom(x, [c])) ?? addExtraTerm();
          if (!t) break;
          const x = pick();
          t.items.push({ code: x, credits: cr(x), for: [{ setId: s.setId, path: o.path }], probability: offering(x, t.strm).probability, reason: `Taken again: ${o.label}.` });
          need -= 1;
        }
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
        // a course with corequisites comes back too, to a term where they still come with it or before it
        // (a student-teaching practicum beside its methods course)
        const back = (c: string | null | undefined): c is string =>
          !!c && chosen.has(c) && !catalog.get(c)?.repeatable && !lockedCodes.has(c) && !chosen.get(c)!.graduate && !coreCodes.has(c);
        if (!back(it.code) || total <= 0) continue;
        // a course that rarely runs anywhere (a practicum at 5%) comes back to a term about as likely as this one
        const here = offering(it.code!, lt.strm).probability;
        removeFrom(it.code);
        budget = Math.min(4000, total);
        const ok = tryPlace(it.code, 4, new Set(), Math.min(threshold, Math.max(0.01, here - 0.05)));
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
    const a = audit({ catalog, sets: student.programs, pool: buildPool(student.history, placedPool(), catalog, { useAP: prefs.useAP, gradStartStrm: gradStart }), accelerated: student.accelerated, options: { openCost, retired } });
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
      if (Math.floor(pa.numeric / 100) !== Math.floor(pb.numeric / 100)) continue;
      // parts of one course share a title, less a closing part number (Workshop 1 and 2); two surveys that
      // only sit side by side in the numbering (AH 111 and AH 112) keep the seasons they run
      const stem = (c: string) => (catalog.get(c)?.title ?? "").replace(/\s+(\d+|[IVX]+)$/i, "").trim().toLowerCase();
      if (!stem(a) || stem(a) !== stem(b)) continue;
      // a pair under one title (Sculpture Major Studios, AR 325 and AR 326) takes two terms: part 2 moves to the next term with room
      if (placedAt.get(a) === placedAt.get(b) && catalog.get(a)?.title && catalog.get(a)?.title === catalog.get(b)?.title) {
        const at = placedAt.get(a)!;
        const next = ugTerms().find((u) => u.strm > at && u.kind === "regular" && u.strm <= target && hasRoom(u, [b]) && prereqOk(b, u.strm));
        if (next && !coreqOf(b).length && !dependents(b).some((d) => placedAt.has(d) && placedAt.get(d)! <= next.strm)) {
          const item = termOf(at)!.items.find((i) => i.code === b)!;
          removeFrom(b);
          const pred = offering(b, next.strm);
          putIn(next, b, describe(b, next, pred), pred.probability);
          Object.assign(next.items[next.items.length - 1], { for: item.for });
        }
        continue;
      }
      if (placedAt.get(a)! <= placedAt.get(b)!) continue;
      const ta = termOf(placedAt.get(a)!), tb = termOf(placedAt.get(b)!);
      if (!ta || !tb || ta.kind !== "regular" || tb.kind !== "regular") continue;
      // each part keeps its own timing in the other's term (a practicum from year 3 trades with no seminar in year 2)
      if (!timingOk(a, tb, false) || !timingOk(b, ta, false)) {
        // part 2 follows instead: into part 1's term or the next one with room
        const at = placedAt.get(a)!;
        const dest = ugTerms().find((u) => u.strm >= at && u.kind === "regular" && u.strm <= target && hasRoom(u, [b]) && prereqOk(b, u.strm) && timingOk(b, u, false) && capOk(b, u));
        if (dest && !coreqOf(b).length && !dependents(b).some((d) => placedAt.has(d) && placedAt.get(d)! <= dest.strm)) {
          const item = tb.items.find((i) => i.code === b)!;
          removeFrom(b);
          const pred = offering(b, dest.strm);
          putIn(dest, b, describe(b, dest, pred), pred.probability);
          Object.assign(dest.items[dest.items.length - 1], { for: item.for });
        }
        continue;
      }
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
    // a course at low odds trades seats with a free elective in a term of the plan that runs it
    // (a senior seminar in the fall the plan already holds for its last credits)
    const grad = lastUsed();
    // a fair chance will do here: far better than the term it leaves
    const fairIn = (c: string, t: TermSlot) => termAllows(t, c) && prereqOk(c, t.strm) && coreqOk(c, t) && timingOk(c, t, false) && offering(c, t.strm).probability >= Math.min(threshold, FAIR_CHANCE);
    for (const t0 of grad ? ugTerms().filter((u) => stretchable(u) && u.strm <= grad) : [])
      for (const it of [...t0.items]) {
        const x = it.code;
        if (!x || !loose(x) || (it.probability ?? 1) >= threshold) continue;
        const here = offering(x, t0.strm).probability;
        removeFrom(x);
        const better = ugTerms()
          .filter((u) => u !== t0 && stretchable(u) && u.strm <= grad! && fairIn(x, u) && orderOk(x, u.strm) && offering(x, u.strm).probability > here + 0.3)
          .sort((a, b) => Number(b.strm <= target) - Number(a.strm <= target) || offering(x, b.strm).probability - offering(x, a.strm).probability || a.strm.localeCompare(b.strm));
        const best = better.find((u) => u.items.some((i) => isFree(i) && i.credits === it.credits));
        // a full term makes room: one of its courses takes a free elective's seat in another term where its own rules fit
        if (!best && t0.kind === "regular") {
          let made = false;
          for (const u of better) {
            for (const yi of u.items.filter((i) => i.code && i.credits === it.credits && loose(i.code) && (i.probability ?? 1) >= threshold)) {
              const y = yi.code!;
              removeFrom(y);
              const v = ugTerms().find((w) => w !== u && stretchable(w) && w.strm <= grad! && (w.strm <= target || u.strm > target) && (w === t0 || w.items.some((i) => isFree(i) && i.credits === yi.credits)) && okIn(y, w) && orderOk(y, w.strm));
              if (v) {
                const f = v === t0 ? -1 : v.items.findIndex((i) => isFree(i) && i.credits === yi.credits);
                const ph = f >= 0 ? v.items.splice(f, 1)[0] : null;
                putIn(v, y, "", offering(y, v.strm).probability);
                putIn(u, x, "", offering(x, u.strm).probability);
                if (followersOk(x) && followersOk(y) && prereqOk(x, u.strm) && prereqOk(y, v.strm)) {
                  Object.assign(v.items[v.items.length - 1], { for: yi.for, reason: describe(y, v, offering(y, v.strm)) });
                  Object.assign(u.items[u.items.length - 1], { for: it.for, reason: describe(x, u, offering(x, u.strm)) });
                  if (ph) t0.items.push(ph);
                  made = true;
                  break;
                }
                removeFrom(x);
                removeFrom(y);
                if (ph) v.items.push(ph);
              }
              u.items.push(yi);
              placedAt.set(y, u.strm);
            }
            if (made) break;
          }
          if (made) continue;
        }
        if (best) {
          const f = best.items.findIndex((i) => isFree(i) && i.credits === it.credits);
          const [ph] = best.items.splice(f, 1);
          putIn(best, x, "", offering(x, best.strm).probability);
          if (followersOk(x)) {
            Object.assign(best.items[best.items.length - 1], { for: it.for, reason: describe(x, best, offering(x, best.strm)) });
            t0.items.push(ph);
            continue;
          }
          removeFrom(x);
          best.items.push(ph);
        }
        t0.items.push(it);
        placedAt.set(x, t0.strm);
      }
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
  // a last term holding only copies of a repeating course and free electives (the eighth ensemble after a gap semester)
  // trades: a course from an earlier term without that copy moves to an added term with room, or takes a free
  // elective's seat there, and the copy takes its place
  const freeSeat = (i: PlanItem) => !i.code && i.placeholder === "Free elective";
  for (let guard = 0; guard < 16; guard++) {
    const extras = ugTerms().filter((u) => u.strm > target && u.kind !== "summer" && u.items.length);
    const last = extras[extras.length - 1];
    if (!last || extras.length < 2) break;
    // a last term left with free electives alone goes when the degree reaches its credits without it
    if (last.items.every(freeSeat)) {
      if (ugCredits() - creditsIn(last) >= BU_RULES.totalCredits) {
        terms.splice(terms.indexOf(last), 1);
        continue;
      }
      break;
    }
    if (!last.items.every((i) => freeSeat(i) || (i.code && catalog.get(i.code)?.repeatable && !lockedCodes.has(i.code)))) break;
    let moved = false;
    for (const copy of [...last.items]) {
      if (!copy.code) continue;
      const x = copy.code;
      for (const r of ugTerms().filter((u) => u.kind === "regular" && !u.items.some((i) => i.code === x) && offering(x, u.strm).probability >= FAIR_CHANCE && prereqOk(x, u.strm))) {
        // a Hub course or an elective moves first; a degree course moves only into a term the plan adds anyway
        const movers = r.items
          .filter((i) => {
            if (!i.code || /^OTP /.test(i.code) || earlyTimed(i.code) || i.locked || lockedCodes.has(i.code) || catalog.get(i.code)?.repeatable || coreqOf(i.code).length || coreqHolders(i.code).length) return false;
            return !dependents(i.code).some((d) => placedAt.has(d));
          })
          .sort((a, b) => (chosen.get(b.code!)?.rank ?? 0) - (chosen.get(a.code!)?.rank ?? 0));
        let m: PlanItem | undefined;
        let e: TermSlot | undefined;
        let seat: PlanItem | undefined;
        for (const cand of movers) {
          const c = cand.code!;
          const fits = (u: TermSlot) => u.strm > r.strm && prereqOk(c, u.strm) && timingOk(c, u, false) && offering(c, u.strm).probability >= FAIR_CHANCE;
          const pool = extras.slice(0, -1);
          e = pool.find((u) => fits(u) && hasRoom(u, [c]));
          seat = undefined;
          if (!e) {
            e = pool.find((u) => fits(u) && u.items.some((i) => freeSeat(i) && i.credits >= cr(c)));
            seat = e?.items.find((i) => freeSeat(i) && i.credits >= cr(c));
          }
          if (e) {
            m = cand;
            break;
          }
        }
        if (!m || !e) continue;
        const mc = m.code!;
        if (seat) e.items.splice(e.items.indexOf(seat), 1);
        removeFrom(mc);
        const pred = offering(mc, e.strm);
        putIn(e, mc, describe(mc, e, pred), pred.probability);
        if (!hasRoom(r, [x])) {
          removeFrom(mc);
          putIn(r, mc, m.reason, m.probability ?? 0);
          if (seat) e.items.push(seat);
          continue;
        }
        last.items.splice(last.items.indexOf(copy), 1);
        r.items.push({ ...copy, probability: offering(x, r.strm).probability });
        moved = true;
        break;
      }
    }
    if (!moved) break;
    if (!last.items.length) terms.splice(terms.indexOf(last), 1);
  }
  // and a course that rarely runs in its term past the target moves to an earlier one past the target it runs in
  for (const u of ugTerms().filter((x) => x.strm > target && x.kind !== "summer"))
    for (const i of [...u.items]) {
      const c = i.code;
      if (!c || i.locked || lockedCodes.has(c) || catalog.get(c)?.repeatable || (i.probability ?? 1) >= FAIR_CHANCE || coreqOf(c).length || coreqHolders(c).length) continue;
      if (dependents(c).some((d) => placedAt.has(d) && placedAt.get(d)! <= u.strm)) continue;
      // a term with a fair chance, or one about as likely as this one (a whole term saved for a few points)
      const here = offering(c, u.strm).probability;
      const to = ugTerms().find((x) => x.strm > target && x.strm < u.strm && x.kind !== "summer" && offering(c, x.strm).probability >= Math.min(FAIR_CHANCE, here - 0.05) && prereqOk(c, x.strm) && timingOk(c, x, false) && hasRoom(x, [c]));
      if (!to) continue;
      removeFrom(c);
      const pred = offering(c, to.strm);
      putIn(to, c, describe(c, to, pred), pred.probability);
    }
  // a language course abroad follows the one before it in the term right before: the courses leading up to it
  // move as late as they can, from the nearest back (LI 211 the fall before a spring in Padua, LI 112 the spring before that)
  for (const [code, at] of abroadFixed) {
    const rule = rulesOf(code).find((r) => r.kind === "consecutive_sequence");
    if (!rule) continue;
    let cur = code;
    let curStrm = at;
    for (let step = 0; step < 6; step++) {
      const prev = seqPrev(cur, rule);
      // a course the student already took, or one fixed in its term, stays where it is
      if (!prev?.strm || placedAt.get(prev.code) !== prev.strm || lockedCodes.has(prev.code) || abroadFixed.has(prev.code)) break;
      const w = ugTerms().filter((u) => u.kind !== "summer" && u.kind !== "abroad" && u.strm < curStrm && nextRegularTerm(u.strm) === curStrm)[0];
      if (!w || prev.strm >= w.strm) break;
      const pc = prev.code;
      const from = termOf(prev.strm)!;
      const item = from.items.find((i) => i.code === pc)!;
      if (offering(pc, w.strm).probability < threshold) break;
      if (dependents(pc).some((d) => d !== cur && placedAt.has(d) && placedAt.get(d)! <= w.strm)) break;
      removeFrom(pc);
      // a free elective there trades seats with it
      const seat = hasRoom(w, [pc]) ? undefined : w.items.find((i) => freeSeat(i) && i.credits >= cr(pc));
      if (seat) w.items.splice(w.items.indexOf(seat), 1);
      if (!hasRoom(w, [pc]) || !prereqOk(pc, w.strm)) {
        if (seat) w.items.push(seat);
        putIn(from, pc, item.reason, item.probability ?? 0);
        break;
      }
      const pred = offering(pc, w.strm);
      putIn(w, pc, describe(pc, w, pred), pred.probability);
      if (seat) from.items.push(seat);
      cur = pc;
      curStrm = w.strm;
    }
  }
  // a language course a term past the one before it trades places with a course in the term right after that
  // one, when that course runs about as well a term later (LS 212 into fall 2030 after LS 211, BI 203 to spring
  // 2031); or the course before it moves up to the term right before it, trading with a course that can come
  // sooner (LS 111 to fall 2029 beside LS 112's spring, CS 103 back to fall 2028)
  const trade = (it: PlanItem, from: TermSlot, to: TermSlot): boolean => {
    const c = it.code!;
    if (offering(c, to.strm).probability < threshold || !prereqOk(c, to.strm) || !coreqOk(c, to)) return false;
    if (dependents(c).some((e) => placedAt.has(e) && placedAt.get(e)! <= to.strm)) return false;
    for (const x of [...to.items]) {
      const d = x.code;
      if (d) {
        if (x.locked || lockedCodes.has(d) || abroadFixed.has(d) || coreCodes.has(d)) continue;
        const there = offering(d, from.strm).probability;
        if (there < threshold || there < offering(d, to.strm).probability - 0.1) continue;
        if (dependents(d).some((e) => placedAt.has(e) && placedAt.get(e)! <= from.strm)) continue;
      } else if (!freeSeat(x)) continue;
      if (creditsIn(to) - x.credits + it.credits > capCredits(to) || creditsIn(from) - it.credits + x.credits > capCredits(from)) continue;
      removeFrom(c);
      if (d) removeFrom(d);
      else to.items.splice(to.items.indexOf(x), 1);
      if (!timingOk(c, to, false) || (d && (!prereqOk(d, from.strm) || !timingOk(d, from, false) || !coreqOk(d, from)))) {
        if (d) putIn(to, d, x.reason, x.probability ?? 0);
        else to.items.push(x);
        putIn(from, c, it.reason, it.probability ?? 0);
        continue;
      }
      const pc = offering(c, to.strm);
      putIn(to, c, describe(c, to, pc), pc.probability);
      if (d) {
        const pd = offering(d, from.strm);
        putIn(from, d, describe(d, from, pd), pd.probability);
      } else from.items.push(x);
      return true;
    }
    return false;
  };
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const u of ugTerms()) {
      if (u.kind === "summer" || u.kind === "abroad") continue;
      for (const it of [...u.items]) {
        const c = it.code;
        if (!c || !u.items.includes(it) || it.locked || lockedCodes.has(c) || abroadFixed.has(c) || coreCodes.has(c)) continue;
        const rule = rulesOf(c).find((r) => r.kind === "consecutive_sequence");
        const prev = rule && seqPrev(c, rule);
        if (!prev?.strm) continue;
        const want = nextRegularTerm(prev.strm);
        const w = termOf(want);
        if (!w || want >= u.strm || want < input.startStrm || w.kind === "summer" || w.kind === "abroad") continue;
        if (trade(it, u, w)) {
          moved = true;
          continue;
        }
        // the course before it, when the plan placed it
        const from = placedAt.get(prev.code) === prev.strm ? termOf(prev.strm) : undefined;
        const pItem = from?.items.find((i) => i.code === prev.code);
        const v = ugTerms().find((x) => x.kind !== "summer" && x.kind !== "abroad" && x.strm < u.strm && nextRegularTerm(x.strm) === u.strm);
        if (!from || !pItem || !v || v.strm <= from.strm || pItem.locked || lockedCodes.has(prev.code) || abroadFixed.has(prev.code) || coreCodes.has(prev.code)) continue;
        if (trade(pItem, from, v)) moved = true;
      }
    }
    if (!moved) break;
  }
  // a course off its Bulletin timing (a senior thesis in year 3) moves to a term the plan already has where its
  // timing holds, the added final term included, taking room there or a free elective's seat
  {
    const end = lastUsed();
    for (const t of ugTerms())
      for (const it of [...t.items]) {
        const c = it.code;
        if (!c || !end || it.locked || lockedCodes.has(c) || abroadFixed.has(c) || coreCodes.has(c) || !chosen.has(c) || catalog.get(c)?.repeatable) continue;
        if (timingOk(c, t) || !rulesOf(c).some((r) => !LEVEL_RULE_IDS.has(r.id))) continue;
        const to = ugTerms().find(
          (u) =>
            u !== t && u.strm <= end && u.kind !== "summer" && u.kind !== "abroad" && timingOk(c, u) && prereqOk(c, u.strm) && coreqOk(c, u) &&
            offering(c, u.strm).probability >= Math.min(threshold, FAIR_CHANCE) &&
            !dependents(c).some((d) => placedAt.has(d) && placedAt.get(d)! <= u.strm) &&
            (creditsIn(u) + it.credits <= capCredits(u) || u.items.some((x) => freeSeat(x) && x.credits >= it.credits)),
        );
        if (!to) continue;
        removeFrom(c);
        if (creditsIn(to) + it.credits > capCredits(to)) {
          const seat = to.items.find((x) => freeSeat(x) && x.credits >= it.credits)!;
          to.items.splice(to.items.indexOf(seat), 1);
          t.items.push(seat);
        }
        const pred = offering(c, to.strm);
        putIn(to, c, describe(c, to, pred), pred.probability);
        for (let i = flags.length - 1; i >= 0; i--) if (flags[i].code === "TIMING_RELAXED" && flags[i].courses.includes(c)) flags.splice(i, 1);
      }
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

  // a course off its timing rule (Senior Design I a year early), or in a term that rarely runs it, trades
  // places with a free elective or one or two courses in a term where it fits, when they fit the term
  // they take just as well; a prerequisite in the way moves a term earlier first (EC 224 before EC 405)
  {
    const once = (c: string) => allTerms().reduce((n, u) => n + u.items.filter((i) => i.code === c).length, 0) === 1;
    // (a course with a corequisite moves too, where the corequisite still comes in that term or before it: CH 225,
    // which CH 351 takes beside it, trades with CH 550 for a fall it runs in more often)
    const loose = (c: string) => chosen.has(c) && !lockedCodes.has(c) && !coreCodes.has(c) && once(c) && !rotcHome.has(c);
    const coreqsHold = (cs: string[]) => cs.every((c) => { const at = placedAt.get(c); const t = at ? termOf(at) : undefined; return !t || coreqOk(c, t); });
    // a course rescued from a term that rarely runs it (CH 550 from a fall at 2% to a spring at 87%) may come before
    // a lower course of its department; every other move keeps lower courses first
    const fitsIn = (c: string, t: TermSlot, p: number, rescue = false) =>
      termAllows(t, c) && prereqOk(c, t.strm) && coreqOk(c, t) && timingOk(c, t, false) && partsOk(c, t.strm) && (rescue || orderOk(c, t.strm)) && offering(c, t.strm).probability >= Math.min(threshold, p);
    const rescued = (c: string, from: TermSlot, to: TermSlot) => offering(c, from.strm).probability < FAIR_CHANCE && offering(c, to.strm).probability >= threshold;
    const after = (c: string) => dependents(c).every((d) => !placedAt.has(d) || prereqOk(d, placedAt.get(d)!));
    const free = (i: PlanItem) => !i.code && i.placeholder === "Free elective";
    // the terms the plan already runs to: graduation stays where it is
    const grad = lastUsed() ?? target;
    const reachable = (u: TermSlot, from: TermSlot) => u !== from && u.kind !== "summer" && u.kind !== "abroad" && u.strm <= grad && (u.strm <= target || from.strm > target || grad > target);
    // x leaves `from` for `to`; what it displaces there (a free elective, or one or two courses) takes its seat
    const trade = (it: PlanItem, from: TermSlot, to: TermSlot, want: number): (() => void) | null => {
      const x = it.code!;
      const groups: PlanItem[][] = [];
      const seat = to.items.find((i) => free(i) && i.credits === it.credits);
      if (seat) groups.push([seat]);
      const others = to.items.filter((i) => i.code && loose(i.code));
      for (const y of others) if (y.credits === it.credits) groups.push([y]);
      for (let i = 0; i < others.length; i++) for (let j = i + 1; j < others.length; j++) if (others[i].credits + others[j].credits === it.credits) groups.push([others[i], others[j]]);
      for (const g of groups) {
        removeFrom(x);
        for (const y of g) if (y.code) removeFrom(y.code); else to.items.splice(to.items.indexOf(y), 1);
        const ok = fitsIn(x, to, want, rescued(x, from, to)) && g.every((y) => !y.code || fitsIn(y.code, from, y.probability ?? 1));
        if (ok) {
          putIn(to, x, "", offering(x, to.strm).probability);
          for (const y of g) if (y.code) putIn(from, y.code, "", offering(y.code, from.strm).probability); else from.items.push(y);
          if (after(x) && g.every((y) => !y.code || (after(y.code) && prereqOk(y.code, from.strm))) && coreqsHold([x, ...g.flatMap((y) => (y.code ? [y.code] : []))])) {
            Object.assign(to.items.find((i) => i.code === x)!, { for: it.for, reason: describe(x, to, offering(x, to.strm)) });
            for (const y of g) if (y.code) Object.assign(from.items.find((i) => i.code === y.code)!, { for: y.for, reason: describe(y.code, from, offering(y.code, from.strm)) });
            return () => {
              removeFrom(x);
              for (const y of g) if (y.code) removeFrom(y.code); else from.items.splice(from.items.indexOf(y), 1);
              from.items.push(it);
              placedAt.set(x, from.strm);
              for (const y of g) { to.items.push(y); if (y.code) placedAt.set(y.code, to.strm); }
            };
          }
          removeFrom(x);
          for (const y of g) if (y.code) removeFrom(y.code); else from.items.splice(from.items.indexOf(y), 1);
        }
        from.items.push(it);
        placedAt.set(x, from.strm);
        for (const y of g) { to.items.push(y); if (y.code) placedAt.set(y.code, to.strm); }
      }
      return null;
    };
    // x takes the seat of a course in `to` that moves on to a free elective's seat in a third term, and that free
    // elective comes to `from` (XL 479 into a fall of fall-only courses, where LC 480 can go a year earlier)
    const relay = (it: PlanItem, from: TermSlot, to: TermSlot, want: number): (() => void) | null => {
      const x = it.code!;
      for (const y of to.items.filter((i) => i.code && loose(i.code) && i.credits === it.credits)) {
        const yc = y.code!;
        const yWant = Math.min(threshold, y.probability ?? 1);
        for (const w of ugTerms().filter((u) => u !== from && u !== to && reachable(u, to))) {
          const seat = w.items.find((i) => free(i) && i.credits === y.credits);
          if (!seat) continue;
          removeFrom(x);
          removeFrom(yc);
          w.items.splice(w.items.indexOf(seat), 1);
          if (fitsIn(x, to, want, rescued(x, from, to)) && fitsIn(yc, w, yWant)) {
            putIn(to, x, "", offering(x, to.strm).probability);
            putIn(w, yc, "", offering(yc, w.strm).probability);
            from.items.push(seat);
            if (after(x) && after(yc) && coreqsHold([x, yc])) {
              Object.assign(to.items.find((i) => i.code === x)!, { for: it.for, reason: describe(x, to, offering(x, to.strm)) });
              Object.assign(w.items.find((i) => i.code === yc)!, { for: y.for, reason: describe(yc, w, offering(yc, w.strm)) });
              return () => {
                removeFrom(x);
                removeFrom(yc);
                from.items.splice(from.items.indexOf(seat), 1);
                from.items.push(it);
                placedAt.set(x, from.strm);
                to.items.push(y);
                placedAt.set(yc, to.strm);
                w.items.push(seat);
              };
            }
            removeFrom(x);
            removeFrom(yc);
            from.items.splice(from.items.indexOf(seat), 1);
          }
          from.items.push(it);
          placedAt.set(x, from.strm);
          to.items.push(y);
          placedAt.set(yc, to.strm);
          w.items.push(seat);
        }
      }
      return null;
    };
    // the trade, after moving the prerequisites in the way to earlier terms (two steps down the chain at most)
    const moveTo = (it: PlanItem, from: TermSlot, to: TermSlot, want: number, depth: number): (() => void) | null => {
      const direct = trade(it, from, to, want) ?? relay(it, from, to, want);
      if (direct || depth <= 0 || prereqOk(it.code!, to.strm)) return direct;
      const named = coursesNamed(catalog.get(it.code!)?.prerequisites ?? null);
      for (const [q, qs] of [...placedAt]) {
        if (!named.has(q) || qs < to.strm || !loose(q)) continue;
        const qt = termOf(qs)!;
        const qi = qt.items.find((i) => i.code === q)!;
        const qWant = Math.min(threshold, qi.probability ?? 1);
        for (const v of ugTerms().filter((v) => reachable(v, qt) && v.strm < to.strm && offering(q, v.strm).probability >= qWant)) {
          const undoQ = moveTo(qi, qt, v, qWant, depth - 1);
          if (!undoQ) continue;
          const undo = trade(it, from, to, want);
          if (undo) return () => { undo(); undoQ(); };
          undoQ();
        }
      }
      return null;
    };
    for (const t0 of ugTerms().filter((u) => u.kind !== "summer"))
      for (const it of [...t0.items]) {
        const x = it.code;
        if (!x || !loose(x) || !t0.items.includes(it)) continue;
        const here = offering(x, t0.strm).probability;
        const timed = timingOk(x, t0, false);
        if (timed && here >= threshold) continue;
        // a term that runs it: a fair chance, and far better than the term it leaves
        const want = timed ? Math.max(Math.min(threshold, FAIR_CHANCE), here + 0.3) : Math.min(threshold, here);
        const options = ugTerms()
          .filter((u) => reachable(u, t0) && offering(x, u.strm).probability >= want)
          .sort((a, b) => Number(b.strm <= target) - Number(a.strm <= target) || offering(x, b.strm).probability - offering(x, a.strm).probability);
        let done = false;
        for (const u of options) if (moveTo(it, t0, u, want, 2)) { done = true; break; }
        if (done) for (let i = flags.length - 1; i >= 0; i--) if ((flags[i].code === "TIMING_RELAXED" || flags[i].code === "LOW_OFFERING_PROBABILITY") && flags[i].courses.includes(x)) flags.splice(i, 1);
      }
  }

  // a term over the major cap passes one of its major courses to a free elective's seat in another term
  // where its rules fit and the cap holds (a capstone that had to share its spring with four major courses)
  {
    const free = (i: PlanItem) => !i.code && i.placeholder === "Free elective";
    const grad = lastUsed();
    const once = (c: string) => allTerms().reduce((n, u) => n + u.items.filter((i) => i.code === c).length, 0) === 1;
    for (const f of flags.filter((x) => x.code === "MAJOR_CAP_RELAXED" && x.strm)) {
      const t = termOf(f.strm!);
      if (!t || !grad || mixCounts(t).major <= majorCap) continue;
      const movable = t.items.filter((i) => i.code && catOf.get(i.code) === "major" && chosen.has(i.code) && !lockedCodes.has(i.code) && !coreCodes.has(i.code) && !coreqOf(i.code).length && !coreqHolders(i.code).length && once(i.code));
      let done = false;
      for (const yi of movable) {
        const y = yi.code!;
        removeFrom(y);
        const w = ugTerms().find(
          (u) => u !== t && stretchable(u) && u.strm <= grad && (u.strm <= target || t.strm > target) && u.items.some((i) => free(i) && i.credits === yi.credits) &&
            termAllows(u, y) && prereqOk(y, u.strm) && coreqOk(y, u) && timingOk(y, u, false) && orderOk(y, u.strm) && capOk(y, u) &&
            offering(y, u.strm).probability >= Math.min(threshold, (yi.probability ?? 1) + 0.001),
        );
        if (w) {
          const [ph] = w.items.splice(w.items.findIndex((i) => free(i) && i.credits === yi.credits), 1);
          putIn(w, y, "", offering(y, w.strm).probability);
          if (dependents(y).every((d) => !placedAt.has(d) || prereqOk(d, placedAt.get(d)!))) {
            Object.assign(w.items[w.items.length - 1], { for: yi.for, reason: describe(y, w, offering(y, w.strm)) });
            t.items.push(ph);
            done = true;
            break;
          }
          removeFrom(y);
          w.items.push(ph);
        }
        // or it trades places with a course outside the major, which takes the free elective's seat
        if (!done)
          for (const u of ugTerms().filter((u) => u !== t && stretchable(u) && u.strm <= grad && (u.strm <= target || t.strm > target) && capOk(y, u))) {
            if (!(termAllows(u, y) && prereqOk(y, u.strm) && coreqOk(y, u) && timingOk(y, u, false) && orderOk(y, u.strm) && offering(y, u.strm).probability >= Math.min(threshold, (yi.probability ?? 1) + 0.001))) continue;
            for (const zi of u.items.filter((i) => i.code && i.credits === yi.credits && catOf.get(i.code) !== "major" && chosen.has(i.code) && !lockedCodes.has(i.code) && !coreCodes.has(i.code) && !coreqOf(i.code).length && !coreqHolders(i.code).length && once(i.code))) {
              const z = zi.code!;
              removeFrom(z);
              const v = ugTerms().find(
                (x) => x !== u && stretchable(x) && x.strm <= grad && (x.strm <= target || u.strm > target) && (x === t || x.items.some((i) => free(i) && i.credits === zi.credits)) &&
                  termAllows(x, z) && prereqOk(z, x.strm) && coreqOk(z, x) && timingOk(z, x, false) && orderOk(z, x.strm) &&
                  offering(z, x.strm).probability >= Math.min(threshold, (zi.probability ?? 1) + 0.001),
              );
              if (v) {
                const at = v === t ? -1 : v.items.findIndex((i) => free(i) && i.credits === zi.credits);
                const ph = at >= 0 ? v.items.splice(at, 1)[0] : null;
                putIn(v, z, "", offering(z, v.strm).probability);
                putIn(u, y, "", offering(y, u.strm).probability);
                const after = (c: string) => dependents(c).every((d) => !placedAt.has(d) || prereqOk(d, placedAt.get(d)!));
                if (after(y) && after(z) && prereqOk(y, u.strm) && prereqOk(z, v.strm)) {
                  Object.assign(v.items[v.items.length - 1], { for: zi.for, reason: describe(z, v, offering(z, v.strm)) });
                  Object.assign(u.items[u.items.length - 1], { for: yi.for, reason: describe(y, u, offering(y, u.strm)) });
                  if (ph) t.items.push(ph);
                  done = true;
                  break;
                }
                removeFrom(y);
                removeFrom(z);
                if (ph) v.items.push(ph);
              }
              u.items.push(zi);
              placedAt.set(z, u.strm);
            }
            if (done) break;
          }
        if (done) break;
        t.items.push(yi);
        placedAt.set(y, t.strm);
      }
    }
  }

  // a course a later pass moved back inside the target no longer runs past it
  for (let i = flags.length - 1; i >= 0; i--) {
    const f = flags[i];
    if (f.code === "MAJOR_CAP_RELAXED" && f.strm) {
      const t = termOf(f.strm);
      if (!t || mixCounts(t).major <= majorCap || f.courses.some((c) => placedAt.get(c) !== f.strm)) flags.splice(i, 1);
      continue;
    }
    if (f.code === "PAST_TARGET" && f.courses.length && f.courses.every((c) => { const at = placedAt.get(c); return !!at && at <= target; })) flags.splice(i, 1);
    // and one a later pass moved into its years keeps its timing after all
    // and one that left its low-odds term for a likelier one
    else if (f.code === "LOW_OFFERING_PROBABILITY" && f.courses.length && f.courses.every((c) => { const at = placedAt.get(c); return !!at && at !== f.strm && offering(c, at).probability >= threshold; })) flags.splice(i, 1);
    else if (f.code === "TIMING_RELAXED" && f.courses.length && f.courses.every((c) => { const at = placedAt.get(c); const t = at ? termOf(at) : undefined; return !!t && at !== f.strm && timingOk(c, t); })) flags.splice(i, 1);
  }

  // a pass after the fill that left the degree short of 128 credits: the lightest term through graduation tops it up
  for (let guard = 0; gradStrm && guard < 8 && ugCredits() < BU_RULES.totalCredits; guard++) {
    const short = BU_RULES.totalCredits - ugCredits();
    const t = ugTerms()
      .filter((u) => (u.kind === "regular" || u.kind === "extra") && u.strm <= gradStrm && countIn(u) < u.maxCourses && creditsIn(u) + Math.min(cpc, short) <= u.maxCredits)
      .sort((x, y) => creditsIn(x) - creditsIn(y) || x.strm.localeCompare(y.strm))[0];
    if (!t) break;
    const credits = short >= cpc || creditsIn(t) + cpc <= stdCredits(t) ? cpc : short;
    addPlaceholder(t, "Free elective", credits, credits < cpc ? `A ${credits}-credit course reaches the ${BU_RULES.totalCredits} credits you need.` : `Counts toward the ${BU_RULES.totalCredits} credits you need.`);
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
  // and what each course counts toward follows the audit: a course an earlier pick meant for a capped list
  // (BI 315 as a third Restricted List elective beside two from Grenoble) says where it counts now
  for (const t of plan.terms) for (const it of t.items) if (it.code && byCode.has(it.code)) it.for = byCode.get(it.code)!;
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
  // requirement picks that run in their term at less than a fair chance (another course on the list may run there)
  const lowOddsPicks = outTerms.flatMap((t) =>
    t.items
      .filter((i) => i.code && !i.locked && (i.probability ?? 1) < FAIR_CHANCE && (chosen.get(i.code)?.rank ?? 0) > 0 && (chosen.get(i.code)?.rank ?? 0) < 5 && !coreCodes.has(i.code))
      .map((i) => i.code!),
  );
  // picks that fill the one term a low-odds course runs in (four fall-only Chinese courses in the fall the
  // fall-only capstone XL 479 needs): another course on their list may run in a term with room
  const pick = (c: string) => !lockedCodes.has(c) && (chosen.get(c)?.rank ?? 0) > 0 && (chosen.get(c)?.rank ?? 0) < 5 && !coreCodes.has(c);
  // and a pick placed against its timing rule, where another course on its list may keep to it
  const crowdPicks: string[] = flags.filter((f) => f.code === "TIMING_RELAXED").flatMap((f) => f.courses).filter((c, i, a) => pick(c) && a.indexOf(c) === i);
  const crowdTerms: Strm[] = [];
  // the term a course off its timing rule would keep to it in, had it room (LC 480 in a full senior fall)
  for (const c of crowdPicks) {
    const fit = ugTerms().find((u) => u.kind !== "summer" && u.kind !== "abroad" && (!gradStrm || u.strm <= gradStrm) && offering(c, u.strm).probability >= threshold && prereqOk(c, u.strm) && timingOk(c, u, false));
    if (fit && !crowdTerms.includes(fit.strm)) crowdTerms.push(fit.strm);
  }
  for (const t of outTerms)
    for (const i of t.items) {
      if (!i.code || i.locked || (i.probability ?? 1) >= FAIR_CHANCE) continue;
      const home = ugTerms()
        .filter((u) => u.kind !== "summer" && u.kind !== "abroad" && u.strm !== t.strm && (!gradStrm || u.strm <= gradStrm) && offering(i.code!, u.strm).probability >= threshold && prereqOk(i.code!, u.strm) && timingOk(i.code!, u, false))
        .sort((a, b) => offering(i.code!, b.strm).probability - offering(i.code!, a.strm).probability)[0];
      if (home && !crowdTerms.includes(home.strm)) crowdTerms.push(home.strm);
      for (const y of home?.items ?? []) if (y.code && pick(y.code) && !lowOddsPicks.includes(y.code) && !crowdPicks.includes(y.code)) crowdPicks.push(y.code);
    }
  // picks that meet a low-odds course's prerequisite too late for the term it runs well in (LG 307 in the fall
  // before LG 350's spring at 7%, where LG 308 a year earlier lets LG 350 run in the spring it runs at 59%)
  const blockPicks: string[] = [];
  for (const t of outTerms)
    for (const i of t.items) {
      if (!i.code || i.locked || lockedCodes.has(i.code) || (i.probability ?? 1) >= FAIR_CHANCE) continue;
      const x = i.code;
      const named = coursesNamed(catalog.get(x)?.prerequisites ?? null);
      const u = ugTerms().find((v) => v.kind !== "summer" && v.kind !== "abroad" && v.strm < t.strm && offering(x, v.strm).probability >= FAIR_CHANCE && !prereqOk(x, v.strm));
      if (!u) continue;
      for (const [c, at] of placedAt)
        if (at >= u.strm && pick(c) && [...named].some((n) => sameCourse(n, c, catalog)) && !blockPicks.includes(c)) blockPicks.push(c);
    }
  // requirement picks that found no room by the target (PY 452 after the senior spring's PY 451), where another
  // option on the list may fit the terms the plan has
  // a plan full of credits finishes late whatever its options, so a pick counts here when its prerequisite sits in
  // or after the last term by the target that runs it well (SAR HS 375, a fall course, after BI 315 in the senior fall)
  const pastTarget = new Set(flags.filter((f) => f.code === "PAST_TARGET").flatMap((f) => f.courses));
  const chainLate = (c: string) => {
    const lastRun = outTerms.filter((t) => t.strm <= target && t.kind !== "summer" && offering(c, t.strm).probability >= threshold).map((t) => t.strm).sort().pop();
    return !lastRun || [...coursesNamed(catalog.get(c)?.prerequisites ?? null)].some((x) => (placedAt.get(x) ?? "") >= lastRun);
  };
  // and another option takes a term by the target with room for it (a free elective's seat counts as room)
  const roomBy = (c: string) =>
    outTerms.some((t) => t.strm <= target && t.kind === "regular" && t.items.reduce((n, i) => n + (!i.code || /^OTP /.test(i.code) ? 0 : i.credits), 0) + cr(c) <= BU_RULES.overloadLine);
  const latePicks = plan.graduationStrm && plan.graduationStrm > target
    ? outTerms.filter((t) => t.strm > target).flatMap((t) => t.items.filter((i) => i.code && pastTarget.has(i.code) && pick(i.code) && chainLate(i.code) && roomBy(i.code) && !i.for.every((f) => hubIds.has(f.setId))).map((i) => i.code!))
    : [];
  return { plan, audit: finalAudit, brokenAbroad, lateHubPicks, lowOddsPicks, crowdPicks, crowdTerms, blockPicks, latePicks };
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
