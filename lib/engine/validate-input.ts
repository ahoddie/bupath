/**
 * Input checks: what a student entered (history, preferences, abroad terms,
 * locked courses), checked before the audit or planner runs. Each issue has a
 * code, a severity and a reason, like the schedule checks in validate.ts.
 */
import { regularTermCredits, termCapacity } from "./capacity";
import { creditsOf, evalPrereq, sameCourse } from "./rules";
import { cgsCalendar, degreeTarget, degreeTerms } from "./cgs";
import { academicYear, isSummer, parseStrm, termLabel, termRange } from "./terms";
import { BU_RULES, type AbroadProgram, type Catalog, type CourseRecord, type OfferingHistory, type Plan, type Preferences, type Strm, type Student } from "./types";

export type InputIssueCode =
  | "INVALID_TERM"
  | "TERM_BEFORE_ENTRY"
  | "TERM_GAP"
  | "TERMS_OUT_OF_ORDER"
  | "FUTURE_TERM_COMPLETED"
  | "PAST_TERM_IN_PROGRESS"
  | "CREDITS_INVALID"
  | "CREDITS_DIFFER_FROM_CATALOG"
  | "TERM_CREDITS_IMPOSSIBLE"
  | "TOTAL_CREDITS_IMPLAUSIBLE"
  | "EXTERNAL_CREDIT_OVER_LIMIT"
  | "DUPLICATE_ENTRY"
  | "CROSS_LISTED_TWICE"
  | "COURSE_NOT_IN_CATALOG"
  | "COURSE_NOT_IN_CATALOG_YEAR"
  | "NOT_OFFERED_THAT_TERM"
  | "PREREQ_MISSING_FROM_HISTORY"
  | "GRADUATION_TARGET_INVALID"
  | "GRADUATION_TARGET_PAST"
  | "GRADUATION_TARGET_UNREACHABLE"
  | "ABROAD_TERMS_OVERLAP"
  | "ABROAD_TERM_PAST"
  | "ABROAD_SEASON_MISMATCH"
  | "ABROAD_PROGRAM_UNKNOWN"
  | "LOAD_INVALID"
  | "LOAD_CONFLICT"
  | "LOCKED_IN_PAST"
  | "CGS_FALL_ENTRY";

export interface InputIssue {
  code: InputIssueCode;
  severity: "error" | "warning" | "info";
  courses: string[];
  strm?: Strm;
  reason: string;
}

export interface InputCheckInput {
  catalog: Catalog;
  student: Student;
  /** The current term. Records before it are history; after it, the future. */
  now: Strm;
  /** Fall or spring terms the student was on leave, so no BU courses are expected. */
  leaves?: Strm[];
  /** Offering history, for "not offered that term" checks. */
  offeringHistory?: OfferingHistory;
  abroadPrograms?: ReadonlyMap<string, AbroadProgram>;
  /** The planned terms, for load checks. */
  plan?: Plan;
  /** Transfer students may bring 68 external units instead of 60. */
  transferStudent?: boolean;
}

/** Most credits in one fall or spring term BUPath treats as possible. */
export const MAX_REGULAR_TERM_CREDITS = 24;
/** Most credits in one summer session. */
export const MAX_SUMMER_SESSION_CREDITS = 12;
/** A transcript total above this is far past a bachelor's degree. */
export const MAX_PLAUSIBLE_TOTAL_CREDITS = 200;
/** University limits on external units (AP, IB, transfer, dual enrollment). */
export const EXTERNAL_CREDIT_LIMIT = { firstYear: 60, transfer: 68 };

const STRM = /^2\d{2}[1568]$/;
const EXTERNAL = new Set(["AP", "IB", "transfer"]);
const counts = (r: CourseRecord) => r.status === "completed" || r.status === "in_progress";
const desc = (r: CourseRecord) => `${r.code}${r.strm && STRM.test(r.strm) ? ` (${termLabel(r.strm)})` : ""}`;

export function validateInput(input: InputCheckInput): InputIssue[] {
  const { catalog, student, now } = input;
  const prefs = student.prefs;
  const issues: InputIssue[] = [];
  const push = (i: InputIssue) => issues.push(i);
  const entry = student.entryStrm;
  const history = student.history;

  // ---------------------------------------------------------------- terms
  if (!STRM.test(entry)) push({ code: "INVALID_TERM", severity: "error", courses: [], strm: entry, reason: `The entry term ${entry} is not a BU term code` });
  if (!STRM.test(now)) push({ code: "INVALID_TERM", severity: "error", courses: [], strm: now, reason: `The current term ${now} is not a BU term code` });
  const valid = STRM.test(entry) && STRM.test(now);

  const recs = history.filter((r) => {
    if (r.strm === undefined) return true;
    if (STRM.test(r.strm)) return true;
    push({ code: "INVALID_TERM", severity: "error", courses: [r.code], strm: r.strm, reason: `${r.code} has term ${r.strm}, which is not a BU term code` });
    return false;
  });
  const dated = recs.filter((r): r is CourseRecord & { strm: Strm } => r.strm !== undefined);
  const atBU = (r: CourseRecord) => r.source === "BU" || r.source === "abroad";

  if (valid) {
    for (const r of dated.filter(atBU)) {
      if (r.strm < entry)
        push({ code: "TERM_BEFORE_ENTRY", severity: "error", courses: [r.code], strm: r.strm, reason: `${desc(r)} is before the entry term, ${termLabel(entry)}` });
      if (r.status === "completed" && r.strm > now)
        push({ code: "FUTURE_TERM_COMPLETED", severity: "error", courses: [r.code], strm: r.strm, reason: `${desc(r)} is marked completed, but ${termLabel(r.strm)} has not happened yet` });
      else if (r.status === "completed" && r.strm === now)
        push({ code: "FUTURE_TERM_COMPLETED", severity: "warning", courses: [r.code], strm: r.strm, reason: `${desc(r)} is marked completed while ${termLabel(now)} is still under way` });
      if (r.status === "in_progress" && r.strm < now)
        push({ code: "PAST_TERM_IN_PROGRESS", severity: "warning", courses: [r.code], strm: r.strm, reason: `${desc(r)} is still marked in progress, though ${termLabel(r.strm)} is over` });
    }

    // missing fall/spring terms between entry and now
    const leaves = new Set(input.leaves ?? []);
    const abroad = new Set(prefs.abroadTerms.map((a) => a.strm));
    const taken = new Set(dated.filter(atBU).map((r) => r.strm));
    if (entry < now)
      for (const t of termRange(entry, now, false)) {
        if (t >= now || taken.has(t) || leaves.has(t) || abroad.has(t)) continue;
        push({ code: "TERM_GAP", severity: "warning", courses: [], strm: t, reason: `No courses are entered for ${termLabel(t)} and no leave is noted for it` });
      }

    // records listed out of order
    for (let i = 1; i < dated.length; i++)
      if (dated[i].strm < dated[i - 1].strm) {
        push({ code: "TERMS_OUT_OF_ORDER", severity: "info", courses: [dated[i - 1].code, dated[i].code], strm: dated[i].strm, reason: `${desc(dated[i])} is listed after ${desc(dated[i - 1])}; BUPath sorts history by term` });
        break;
      }
    if (input.plan) {
      const ts = input.plan.terms.map((t) => t.strm);
      for (let i = 1; i < ts.length; i++)
        if (ts[i] <= ts[i - 1]) {
          push({ code: "TERMS_OUT_OF_ORDER", severity: "error", courses: [], strm: ts[i], reason: `The plan lists ${termLabel(ts[i])} after ${termLabel(ts[i - 1])}` });
          break;
        }
    }
  }

  // ---------------------------------------------------------------- credits
  for (const r of recs) {
    if (r.credits === undefined) continue;
    if (typeof r.credits !== "number" || !Number.isFinite(r.credits) || r.credits < 0) {
      push({ code: "CREDITS_INVALID", severity: "error", courses: [r.code], strm: r.strm, reason: `${desc(r)} has credits "${String(r.credits)}"; credits are a number of 0 or more` });
      continue;
    }
    const c = catalog.get(r.code);
    if (c && atBU(r) && r.credits !== c.credits) {
      const lo = c.creditsMin ?? c.credits;
      const hi = c.creditsMax ?? c.credits;
      if (r.credits < lo || r.credits > hi)
        push({
          code: "CREDITS_DIFFER_FROM_CATALOG",
          severity: "warning",
          courses: [r.code],
          strm: r.strm,
          reason: `${desc(r)} is entered as ${r.credits} credits; the Bulletin lists ${lo === hi ? lo : `${lo}–${hi}`}`,
        });
    }
  }
  const credit = (r: CourseRecord) => (typeof r.credits === "number" && Number.isFinite(r.credits) && r.credits >= 0 ? r.credits : creditsOf(r.code, catalog));

  const byTerm = new Map<Strm, CourseRecord[]>();
  for (const r of dated.filter((x) => atBU(x) && counts(x))) byTerm.set(r.strm, [...(byTerm.get(r.strm) ?? []), r]);
  for (const [t, rs] of [...byTerm].sort()) {
    const total = rs.reduce((s, r) => s + credit(r), 0);
    const max = isSummer(t) ? MAX_SUMMER_SESSION_CREDITS : MAX_REGULAR_TERM_CREDITS;
    if (total > max)
      push({ code: "TERM_CREDITS_IMPOSSIBLE", severity: "error", courses: rs.map((r) => r.code), strm: t, reason: `${termLabel(t)} adds up to ${total} credits; a ${isSummer(t) ? "summer session" : "term"} holds at most ${max}` });
    else if (total === 0 && !isSummer(t))
      push({ code: "TERM_CREDITS_IMPOSSIBLE", severity: "warning", courses: rs.map((r) => r.code), strm: t, reason: `${termLabel(t)} has courses entered but adds up to 0 credits` });
  }

  const counted = recs.filter((r) => counts(r) && r.grade !== "fail" && (prefs.useAP || (r.source !== "AP" && r.source !== "IB")));
  const total = counted.reduce((s, r) => s + credit(r), 0);
  if (total > MAX_PLAUSIBLE_TOTAL_CREDITS)
    push({ code: "TOTAL_CREDITS_IMPLAUSIBLE", severity: "warning", courses: [], reason: `History adds up to ${total} credits, far past the ${BU_RULES.totalCredits} a bachelor's degree needs` });
  const external = recs.filter((r) => EXTERNAL.has(r.source) && counts(r) && r.grade !== "fail");
  const extCredits = external.reduce((s, r) => s + credit(r), 0);
  const extLimit = input.transferStudent ? EXTERNAL_CREDIT_LIMIT.transfer : EXTERNAL_CREDIT_LIMIT.firstYear;
  if (extCredits > extLimit)
    push({
      code: "EXTERNAL_CREDIT_OVER_LIMIT",
      severity: "warning",
      courses: external.map((r) => r.code),
      reason: `AP, IB and transfer credit add up to ${extCredits}; BU applies at most ${extLimit} external units toward the degree${input.transferStudent ? " for transfer students" : " for students entering as first-years"}`,
    });

  // ---------------------------------------------------------------- duplicates
  const live = recs.filter(counts);
  for (let i = 0; i < live.length; i++)
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i];
      const b = live[j];
      if (!sameCourse(a.code, b.code, catalog)) continue;
      const sameTerm = a.strm !== undefined && a.strm === b.strm;
      if (!sameTerm && catalog.get(a.code)?.repeatable) continue;
      if (a.code === b.code)
        push({
          code: "DUPLICATE_ENTRY",
          severity: sameTerm ? "error" : "warning",
          courses: [a.code],
          strm: b.strm,
          reason: sameTerm ? `${desc(a)} is entered twice in the same term` : `${a.code} is entered twice (${a.strm ? termLabel(a.strm) : a.source} and ${b.strm ? termLabel(b.strm) : b.source}) and is not repeatable for credit`,
        });
      else
        push({ code: "CROSS_LISTED_TWICE", severity: "warning", courses: [a.code, b.code], strm: b.strm, reason: `${a.code} and ${b.code} are the same cross-listed course, so only one counts` });
    }

  // ---------------------------------------------------------------- catalog and offerings
  const oh = input.offeringHistory;
  for (const r of dated.filter((x) => x.source === "BU" && counts(x))) {
    const c = catalog.get(r.code);
    if (!c) {
      push({ code: "COURSE_NOT_IN_CATALOG", severity: "warning", courses: [r.code], strm: r.strm, reason: `${r.code} is not in the BU Bulletin catalog BUPath has` });
      continue;
    }
    const ay = academicYear(r.strm);
    // a year before the first listed one may just be a Bulletin BUPath has not read
    if (c.catalogYears.length && !c.catalogYears.includes(ay) && [...c.catalogYears].sort()[0] < ay)
      push({ code: "COURSE_NOT_IN_CATALOG_YEAR", severity: "info", courses: [r.code], strm: r.strm, reason: `${r.code} is not in the ${ay} Bulletin (it is listed in ${c.catalogYears.join(", ")})` });
    if (oh) {
      const term = oh.terms.find((t) => t.strm === r.strm && t.complete);
      const ran = (oh.byCourse.get(r.code) ?? []).concat(...c.crossListings.map((x) => oh.byCourse.get(x) ?? []));
      if (term && !ran.some((x) => x.strm === r.strm))
        push({ code: "NOT_OFFERED_THAT_TERM", severity: "warning", courses: [r.code], strm: r.strm, reason: `The ${termLabel(r.strm)} schedule has no section of ${r.code}` });
      else if (!term) {
        const season = parseStrm(r.strm).season;
        const seen = oh.terms.filter((t) => t.complete && t.season === season);
        if (seen.length >= 3 && ran.length >= 2 && !ran.some((x) => parseStrm(x.strm).season === season))
          push({ code: "NOT_OFFERED_THAT_TERM", severity: "info", courses: [r.code], strm: r.strm, reason: `${r.code} has not run in a ${season} term in the ${seen.length} ${season} schedules BUPath has` });
      }
    }
  }

  // ---------------------------------------------------------------- prerequisites
  const undated = recs.filter((r) => r.strm === undefined && counts(r)).map((r) => r.code);
  for (const r of dated.filter((x) => atBU(x) && x.status === "completed")) {
    const c = catalog.get(r.code);
    if (!c?.prerequisites) continue;
    const before = dated.filter((x) => counts(x) && x.strm < r.strm);
    const done = new Set([...undated, ...before.map((x) => x.code)]);
    const earned = recs.filter((x) => counts(x) && (x.strm === undefined || x.strm < r.strm)).reduce((s, x) => s + credit(x), 0);
    const res = evalPrereq(c.prerequisites, { catalog, done, creditsEarned: earned });
    if (!res.met)
      push({
        code: "PREREQ_MISSING_FROM_HISTORY",
        severity: "warning",
        courses: [r.code],
        strm: r.strm,
        reason: `${desc(r)} is completed, but its prerequisite (${res.missing.join(", ")}) is not in the history before it; it may be AP, placement or transfer credit still to enter`,
      });
  }

  // ---------------------------------------------------------------- CGS entry
  if (student.cgs && valid && parseStrm(entry).season !== "spring")
    push({
      code: "CGS_FALL_ENTRY",
      severity: "warning",
      courses: [],
      strm: entry,
      reason: `The College of General Studies starts in January, so BUPath begins the CGS core in ${termLabel(cgsCalendar(entry).spring1)}`,
    });

  // ---------------------------------------------------------------- graduation target
  const years = prefs.graduationTargetYears as number;
  if (![3, 3.5, 4].includes(years))
    push({ code: "GRADUATION_TARGET_INVALID", severity: "error", courses: [], reason: `A graduation target of ${years} years is not one BUPath plans for (3, 3.5 or 4 years)` });
  else if (valid) {
    const target = degreeTarget(student);
    if (target < now)
      push({ code: "GRADUATION_TARGET_PAST", severity: "error", courses: [], strm: target, reason: `A ${years}-year target from ${termLabel(entry)} ends in ${termLabel(target)}, which is already past` });
    else {
      const need = Math.max(0, BU_RULES.totalCredits - total);
      const capacity = (p: Preferences) => degreeTerms(student, now, p).reduce((s, t) => s + termCapacity(t, p, input.abroadPrograms).credits, 0);
      const mine = capacity(prefs);
      const most = capacity({ ...prefs, load: "overload", summer: true });
      if (need > most)
        push({
          code: "GRADUATION_TARGET_UNREACHABLE",
          severity: "error",
          courses: [],
          strm: target,
          reason: `${need} credits are still needed by ${termLabel(target)}, and even 5 courses a term with summers holds ${most}`,
        });
      else if (need > mine)
        push({
          code: "GRADUATION_TARGET_UNREACHABLE",
          severity: "warning",
          courses: [],
          strm: target,
          reason: `${need} credits are still needed by ${termLabel(target)}; ${regularTermCredits(prefs.load) / BU_RULES.creditsPerCourse} courses a term${prefs.summer ? " with summers" : ""} holds ${mine}`,
        });
    }
  }

  // ---------------------------------------------------------------- abroad
  const seenAbroad = new Map<Strm, string>();
  for (const a of prefs.abroadTerms) {
    if (!STRM.test(a.strm)) {
      push({ code: "INVALID_TERM", severity: "error", courses: [], strm: a.strm, reason: `The abroad term ${a.strm} is not a BU term code` });
      continue;
    }
    const prev = seenAbroad.get(a.strm);
    if (prev !== undefined)
      push({ code: "ABROAD_TERMS_OVERLAP", severity: "error", courses: [], strm: a.strm, reason: `${termLabel(a.strm)} has two abroad programs (${prev} and ${a.programId})` });
    seenAbroad.set(a.strm, a.programId);
    if (valid && a.strm < now)
      push({ code: "ABROAD_TERM_PAST", severity: "warning", courses: [], strm: a.strm, reason: `The abroad term ${termLabel(a.strm)} is already past; courses from it belong in history` });
    if (input.abroadPrograms) {
      const p = input.abroadPrograms.get(a.programId);
      if (!p) push({ code: "ABROAD_PROGRAM_UNKNOWN", severity: "warning", courses: [], strm: a.strm, reason: `BUPath does not have the abroad program ${a.programId}` });
      else {
        const season = parseStrm(a.strm).season.replace(/\d$/, "");
        if (p.terms.length && !p.terms.includes(season))
          push({ code: "ABROAD_SEASON_MISMATCH", severity: "warning", courses: [], strm: a.strm, reason: `${p.name} runs in ${p.terms.join(" and ")}, not ${season}` });
      }
    }
  }

  // ---------------------------------------------------------------- load and locked courses
  if (![3, 4, "overload"].includes(prefs.load as never))
    push({ code: "LOAD_INVALID", severity: "error", courses: [], reason: `A load of "${String(prefs.load)}" is not 3, 4 or overload` });
  else {
    const perTerm = regularTermCredits(prefs.load) / BU_RULES.creditsPerCourse;
    const lockedBy = new Map<Strm, string[]>();
    for (const l of prefs.locked) {
      lockedBy.set(l.strm, [...(lockedBy.get(l.strm) ?? []), l.code]);
      if (valid && l.strm < now)
        push({ code: "LOCKED_IN_PAST", severity: "warning", courses: [l.code], strm: l.strm, reason: `${l.code} is locked into ${termLabel(l.strm)}, which is already past` });
      if (isSummer(l.strm) && !prefs.summer)
        push({ code: "LOAD_CONFLICT", severity: "warning", courses: [l.code], strm: l.strm, reason: `${l.code} is locked into ${termLabel(l.strm)}, but summer terms are turned off` });
    }
    for (const [t, codes] of [...lockedBy].sort())
      if (!isSummer(t) && codes.length > perTerm)
        push({ code: "LOAD_CONFLICT", severity: "warning", courses: codes, strm: t, reason: `${codes.length} courses are locked into ${termLabel(t)}, more than the ${perTerm}-course load` });
    if (input.plan) {
      let overloaded = false;
      for (const t of input.plan.terms.filter((x) => x.kind === "regular")) {
        const n = t.items.length;
        const cr = t.items.reduce((s, i) => s + i.credits, 0);
        if (cr > BU_RULES.overloadLine) overloaded = true;
        if (n > perTerm && (lockedBy.get(t.strm)?.length ?? 0) <= perTerm)
          push({ code: "LOAD_CONFLICT", severity: "warning", courses: [], strm: t.strm, reason: `${termLabel(t.strm)} has ${n} courses, more than the ${perTerm}-course load` });
      }
      if (prefs.load === "overload" && input.plan.terms.length && !overloaded)
        push({ code: "LOAD_CONFLICT", severity: "info", courses: [], reason: `Overload is on, but no planned term goes past ${BU_RULES.overloadLine} credits` });
      if (!prefs.summer && input.plan.terms.some((t) => t.kind === "summer" && t.items.length))
        push({ code: "LOAD_CONFLICT", severity: "warning", courses: [], reason: "Summer terms are turned off, but the plan has summer courses" });
    }
  }

  const rank = { error: 0, warning: 1, info: 2 };
  return issues.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.strm ?? "").localeCompare(b.strm ?? ""));
}
