/**
 * Credit check: do the chosen programs fit in the terms left?
 *
 * needed   = the most of: credits short of 128, and the credits the programs
 *            still need after allowed double counting (consuming sets plus the
 *            college layer; HUB units ride on those courses, so the HUB counts
 *            only when it alone needs more). Unreadable requirements are added
 *            at their estimated size so the check errs toward "over".
 * capacity = sum over remaining terms of per-term credits: load × 4 for fall
 *            and spring (3 → 12, 4 → 16, overload → 20), the abroad program's
 *            load for abroad terms, and summer sessions only when allowed.
 */
import { audit, buildPool, type AuditResult } from "./audit";
import { cgsCalendar, cgsCore, cgsSummerCredits, degreeTerms } from "./cgs";
import { nextTerm, parseStrm } from "./terms";
import { abroadLoad } from "./abroad";
import type { AbroadProgram, Catalog, Load, Preferences, Strm, Student, TermKind } from "./types";
import { BU_RULES } from "./types";

export interface TermCapacity {
  strm: Strm;
  label: string;
  kind: TermKind;
  credits: number;
  reason: string;
}

export interface CapacityAlternative {
  change: string;
  capacityCredits: number;
  fits: boolean;
}

export interface CapacityResult {
  status: "fits" | "over_capacity";
  neededCredits: number;
  earnedCredits: number;
  /** Missing requirement credits after double counting. */
  requirementCredits: number;
  unresolvedCredits: number;
  creditsTo128: number;
  capacityCredits: number;
  terms: TermCapacity[];
  /** neededCredits − capacityCredits when positive, else 0. */
  gapCredits: number;
  /** Extra fall/spring terms at the chosen load that would close the gap. */
  extraTerms: number;
  /** Settings that would make it fit, for setup to offer. */
  alternatives: CapacityAlternative[];
  graduate?: { neededCredits: number; capacityCredits: number; fits: boolean };
  reason: string;
}

export interface CapacityInput {
  catalog: Catalog;
  student: Student;
  /** First term still open for planning. */
  startStrm: Strm;
  abroadPrograms?: ReadonlyMap<string, AbroadProgram>;
  /** A history-only audit, if already computed. */
  auditResult?: AuditResult;
}

export function coursesPerTerm(load: Load): number {
  return load === "overload" ? 5 : load;
}

export function regularTermCredits(load: Load): number {
  return coursesPerTerm(load) * BU_RULES.creditsPerCourse;
}

export function remainingTerms(student: Student, startStrm: Strm, prefs: Preferences = student.prefs): Strm[] {
  return degreeTerms(student, startStrm, prefs);
}

export function termCapacity(
  strm: Strm,
  prefs: Preferences,
  abroadPrograms?: ReadonlyMap<string, AbroadProgram>,
): TermCapacity {
  const t = parseStrm(strm);
  const abroad = prefs.abroadTerms.find((a) => a.strm === strm);
  if (abroad) {
    const p = abroadPrograms?.get(abroad.programId);
    const credits = abroadLoad(p);
    return { strm, label: t.label, kind: "abroad", credits, reason: `abroad (${p?.name ?? abroad.programId}): ${credits} credits` };
  }
  if (t.season === "summer1" || t.season === "summer2") {
    const credits = BU_RULES.summerCoursesPerSession * BU_RULES.creditsPerCourse;
    return { strm, label: t.label, kind: "summer", credits, reason: `summer session: up to ${BU_RULES.summerCoursesPerSession} courses` };
  }
  const n = coursesPerTerm(prefs.load);
  return {
    strm,
    label: t.label,
    kind: "regular",
    credits: n * BU_RULES.creditsPerCourse,
    reason: `${n} courses × ${BU_RULES.creditsPerCourse} credits${prefs.load === "overload" ? " (overload)" : ""}`,
  };
}

export function creditCheck(input: CapacityInput): CapacityResult {
  const { catalog, student, startStrm } = input;
  const prefs = student.prefs;
  const pool = buildPool(student.history, null, catalog, { useAP: prefs.useAP, gradStartStrm: student.accelerated?.gradStartStrm });
  const a =
    input.auditResult ??
    audit({ catalog, sets: student.programs, pool, accelerated: student.accelerated });

  const gradId = student.accelerated?.gradSetId;
  const ug = a.sets.filter((s) => s.setId !== gradId);
  const hub = ug.filter((s) => s.layer === "hub").reduce((x, s) => x + s.missingCredits, 0);
  const unresolved = ug.filter((s) => s.layer !== "hub").reduce((x, s) => x + s.unresolvedCredits, 0);
  const earned = a.credits.completed + a.credits.inProgress;
  const requirement = a.under.requirementCredits;
  const needed = Math.max(a.under.creditsTo128, requirement + unresolved, hub);

  // CGS: the required summer term holds its core courses, whether or not summers are on
  // and a core term holds its core courses at their own credits (several carry 5) beside the other courses
  const cgsSummer = student.cgs ? cgsCalendar(student.entryStrm).summer : null;
  const core = student.cgs ? cgsCore(student, catalog, (code) => pool.some((x) => x.code === code)) : [];
  const summerCredits = cgsSummer ? cgsSummerCredits(core, cgsSummer) : 0;
  const capFor = (p: Preferences, who: Student = student) =>
    remainingTerms(who, startStrm, p).map((s) => {
      if (s === cgsSummer)
        return { strm: s, label: parseStrm(s).label, kind: "summer" as const, credits: summerCredits, reason: `required CGS summer term: ${summerCredits} credits` };
      const t = termCapacity(s, p, input.abroadPrograms);
      const here = core.filter((k) => k.strm === s);
      if (t.kind !== "regular" || !here.length) return t;
      const n = coursesPerTerm(p.load);
      const coreCredits = here.reduce((x, k) => x + k.credits, 0);
      const credits = Math.max(t.credits, Math.min(BU_RULES.overloadLine, coreCredits + Math.max(0, n - here.length) * BU_RULES.creditsPerCourse));
      return { ...t, credits, reason: `${here.length} CGS core course${here.length === 1 ? "" : "s"} (${coreCredits} credits) and ${Math.max(0, n - here.length)} more` };
    });
  const terms = capFor(prefs);
  const capacity = terms.reduce((s, t) => s + t.credits, 0);
  const gap = Math.max(0, needed - capacity);
  const perTerm = regularTermCredits(prefs.load);
  const extraTerms = Math.ceil(gap / perTerm);

  const alternatives: CapacityAlternative[] = [];
  if (gap > 0) {
    const tryAlt = (change: string, p: Preferences) => {
      const cap = capFor(p).reduce((s, t) => s + t.credits, 0);
      alternatives.push({ change, capacityCredits: cap, fits: cap >= needed });
    };
    if (prefs.load === 3) tryAlt("take 4 courses a term", { ...prefs, load: 4 });
    if (!prefs.summer) tryAlt("add summer sessions", { ...prefs, summer: true });
    if (prefs.load !== "overload") tryAlt("take 5 courses a term (overload, past 18 credits)", { ...prefs, load: "overload" });
    if (student.leaves?.length) {
      const cap = capFor(prefs, { ...student, leaves: [] }).reduce((s, t) => s + t.credits, 0);
      alternatives.push({ change: student.leaves.length === 1 ? "stay at BU through the gap semester" : "stay at BU through the gap semesters", capacityCredits: cap, fits: cap >= needed });
    }
    if (prefs.graduationTargetYears < 4) {
      const years = prefs.graduationTargetYears === 3 ? 3.5 : 4;
      tryAlt(`graduate in ${years} years`, { ...prefs, graduationTargetYears: years as 3.5 | 4 });
    }
  }

  let graduate: CapacityResult["graduate"];
  if (student.accelerated) {
    const g = a.sets.find((s) => s.setId === gradId);
    const gNeed = (g?.missingCredits ?? 0) + (g?.unresolvedCredits ?? 0);
    const first = student.accelerated.gradStartStrm;
    const gradTerms = [first, nextTerm(first, false)];
    const gCap = gradTerms.length * perTerm;
    graduate = { neededCredits: gNeed, capacityCredits: gCap, fits: gCap >= gNeed };
  }

  const status = gap > 0 ? "over_capacity" : "fits";
  const reason =
    status === "fits"
      ? `Needs ${needed} more credits; ${terms.length} terms left hold ${capacity}.`
      : `Needs ${needed} more credits but ${terms.length} terms left hold ${capacity}: ${gap} credits short, about ${extraTerms} more term${extraTerms === 1 ? "" : "s"} at this load.`;

  return {
    status,
    neededCredits: needed,
    earnedCredits: earned,
    requirementCredits: requirement,
    unresolvedCredits: unresolved,
    creditsTo128: a.under.creditsTo128,
    capacityCredits: capacity,
    terms,
    gapCredits: gap,
    extraTerms,
    alternatives,
    graduate,
    reason,
  };
}
