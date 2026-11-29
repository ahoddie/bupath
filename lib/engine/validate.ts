/**
 * Schedule checks: every issue in a plan, each with a code, a severity, the
 * courses involved and a reason. The validator never changes the plan.
 */
import { audit, buildPool, type AuditResult } from "./audit";
import { CGS_CONTINUATION_UNITS, CGS_CORE_YEARS, cgsCalendar, cgsTermFor, isCgsCourse, transferYears } from "./cgs";
import { childrenOf, coursesNamed, creditsOf, evalPrereq, matchesFilter, nodeName, parseCode, sameCourse } from "./rules";
import { isSummer, termLabel } from "./terms";
import {
  DEFAULT_TIMING,
  finalYear,
  finalYearOk,
  firstFall,
  homeSchoolOf,
  LEVEL_ORDER_RULE,
  LEVEL_RULE_IDS,
  nextRegularTerm,
  rulesFor,
  sameDeptLowerFirst,
  timingFromBulletin,
  maxYearFor,
  yearOfStudy,
  type MixTable,
  type TimingRule,
} from "./timing";
import { abroadLoad } from "./abroad";
import type { AbroadProgram, Catalog, OfferingPrediction, Plan, RequirementSet, RuleNode, Strm, Student } from "./types";
import { BU_RULES } from "./types";

export type Severity = "error" | "warning" | "info";

export type IssueCode =
  | "PREREQ_ORDER"
  | "PREREQ_UNMET"
  | "PREREQ_NEEDS_CHECK"
  | "COREQ_TERM"
  | "COREQ_UNMET"
  | "DUPLICATE_COURSE"
  | "TERM_UNDER_FULL_TIME"
  | "TERM_OVERLOAD"
  | "UNLIKELY_OFFERED"
  | "ABROAD_NOT_OFFERED"
  | "MAX_FROM_EXCEEDED"
  | "EXCLUSION_VIOLATION"
  | "FORBIDDEN_PAIRING"
  | "GRADUATION_LATE"
  | "SHARED_CREDITS_EXCEEDED"
  | "TOTAL_CREDITS_UNDER"
  | "REQUIREMENT_UNPLANNED"
  | "REQUIREMENT_NEEDS_REVIEW"
  // pacing and term composition
  | "FIRST_YEAR_WRITING_LATE"
  | "FIRST_YEAR_EXPERIENCE_NOT_FIRST_FALL"
  | "SECOND_YEAR_WRITING_OFF_YEAR"
  | "LANGUAGE_SEQUENCE_GAP"
  | "CAPSTONE_BEFORE_FINAL_YEAR"
  | "BULLETIN_TIMING"
  | "LEVEL_ORDER"
  // College of General Studies
  | "CGS_CORE_ORDER"
  | "CGS_CORE_LATE"
  | "CGS_CONTINUATION_UNITS"
  /** issue codes of custom timing-table rows */
  | (string & {});

export interface Issue {
  code: IssueCode;
  severity: Severity;
  courses: string[];
  strm?: Strm;
  setId?: string;
  path?: string;
  reason: string;
}

export interface ValidateInput {
  catalog: Catalog;
  student: Student;
  plan: Plan;
  offering?: (code: string, strm: Strm) => OfferingPrediction;
  abroadPrograms?: ReadonlyMap<string, AbroadProgram>;
  /** Default: prefs.offeringThreshold ?? 0.5 */
  threshold?: number;
  auditResult?: AuditResult;
  /** Timing table (default: DEFAULT_TIMING plus rows read from the Bulletin). */
  timing?: TimingRule[];
  /** Term mix table (default: DEFAULT_MIX). */
  mix?: MixTable;
}

function leafMatches(node: RuleNode, code: string, catalog: Catalog): boolean {
  if (node.type === "course") return sameCourse(node.course, code, catalog);
  if (node.type === "pattern") return matchesFilter(code, node.filter, catalog);
  return childrenOf(node).some((c) => leafMatches(c, code, catalog));
}

export function validatePlan(input: ValidateInput): Issue[] {
  const { catalog, student, plan } = input;
  const prefs = student.prefs;
  const threshold = input.threshold ?? prefs.offeringThreshold ?? 0.5;
  const issues: Issue[] = [];
  const gradStart = student.accelerated?.gradStartStrm;
  const gradId = student.accelerated?.gradSetId;

  const history = student.history.filter(
    (r) => r.status !== "failed" && r.status !== "withdrawn" && r.grade !== "fail" && (prefs.useAP || (r.source !== "AP" && r.source !== "IB")),
  );
  const terms = [...plan.terms].sort((a, b) => a.strm.localeCompare(b.strm));
  const planned: { code: string; strm: Strm; credits: number; for: { setId: string; path: string }[] }[] = [];
  for (const t of terms) for (const i of t.items) if (i.code) planned.push({ code: i.code, strm: t.strm, credits: i.credits, for: i.for });
  const placedTerms = (code: string) => planned.filter((p) => sameCourse(code, p.code, catalog)).map((p) => p.strm);

  const doneBefore = (strm: Strm, includeSame = false) => {
    const done = new Set<string>();
    let credits = 0;
    for (const r of history)
      if (!r.strm || r.strm < strm || (includeSame && r.strm === strm)) {
        done.add(r.code);
        credits += creditsOf(r.code, catalog, r.credits);
      }
    for (const p of planned)
      if (p.strm < strm || (includeSame && p.strm === strm)) {
        done.add(p.code);
        if (p.strm < strm) credits += p.credits;
      }
    // free electives and other open slots earn credits toward standing too
    for (const t of terms) if (t.strm < strm) for (const i of t.items) if (!i.code) credits += i.credits;
    return { done, credits };
  };

  // ---- prerequisites and corequisites
  for (const p of planned) {
    const c = catalog.get(p.code);
    if (!c) continue;
    if (c.prerequisites) {
      const { done, credits } = doneBefore(p.strm);
      const r = evalPrereq(c.prerequisites, { catalog, done, creditsEarned: credits });
      if (!r.met) {
        const late = [...coursesNamed(c.prerequisites)].filter((x) => placedTerms(x).some((s) => s >= p.strm));
        if (late.length)
          issues.push({
            code: "PREREQ_ORDER",
            severity: "error",
            courses: [p.code, ...late],
            strm: p.strm,
            reason: `${p.code} in ${termLabel(p.strm)} needs ${late.map((x) => `${x} (planned ${termLabel(placedTerms(x)[0])})`).join(", ")} first`,
          });
        else
          issues.push({
            code: "PREREQ_UNMET",
            severity: "error",
            courses: [p.code],
            strm: p.strm,
            reason: `${p.code} in ${termLabel(p.strm)}: prerequisite not met (${r.missing.join("; ")})`,
          });
      } else if (r.assumed.length)
        issues.push({
          code: "PREREQ_NEEDS_CHECK",
          severity: "info",
          courses: [p.code],
          strm: p.strm,
          reason: `${p.code} also lists conditions BUPath cannot check: ${r.assumed.join("; ")}`,
        });
    }
    if (c.corequisites) {
      const { done, credits } = doneBefore(p.strm, true);
      const r = evalPrereq(c.corequisites, { catalog, done, creditsEarned: credits });
      if (!r.met) {
        const elsewhere = [...coursesNamed(c.corequisites)].filter((x) => placedTerms(x).some((s) => s > p.strm));
        issues.push(
          elsewhere.length
            ? {
                code: "COREQ_TERM",
                severity: "error",
                courses: [p.code, ...elsewhere],
                strm: p.strm,
                reason: `Move ${p.code} to ${termLabel(placedTerms(elsewhere[0]).find((s) => s > p.strm)!)} to take it alongside ${elsewhere.join(", ")}, its corequisite`,
              }
            : {
                code: "COREQ_UNMET",
                severity: "warning",
                courses: [p.code],
                strm: p.strm,
                reason: `${p.code} has a corequisite not in the plan: ${r.missing.join("; ")}`,
              },
        );
      }
    }
  }

  // ---- duplicates
  const seen: { code: string; strm?: Strm; where: string }[] = history.map((r) => ({ code: r.code, strm: r.strm, where: "already taken" }));
  for (const p of planned) {
    const repeat = catalog.get(p.code)?.repeatable;
    const dup = seen.find((s) => sameCourse(s.code, p.code, catalog));
    if (dup && !repeat)
      issues.push({
        code: "DUPLICATE_COURSE",
        severity: "error",
        courses: dup.code === p.code ? [p.code] : [p.code, dup.code],
        strm: p.strm,
        reason:
          dup.where === "already taken"
            ? `${p.code} is ${dup.code === p.code ? "already" : `cross-listed with ${dup.code}, already`} on your record and is not repeatable`
            : `${p.code} is planned twice (${termLabel(dup.strm!)} and ${termLabel(p.strm)}) and is not repeatable`,
      });
    seen.push({ code: p.code, strm: p.strm, where: "planned" });
  }

  // ---- term loads
  for (const t of terms) {
    const credits = t.items.reduce((s, i) => s + i.credits, 0);
    if (credits === 0) continue;
    if (!isSummer(t.strm) && credits < BU_RULES.fullTimeCredits)
      issues.push({
        code: "TERM_UNDER_FULL_TIME",
        severity: "warning",
        courses: [],
        strm: t.strm,
        reason: `${t.label} has ${credits} credits, under full time (${BU_RULES.fullTimeCredits})`,
      });
    // a program abroad sets its own load (London Music: 20 credits)
    const abroadProg = t.kind === "abroad" ? input.abroadPrograms?.get(t.abroadProgramId ?? prefs.abroadTerms.find((a) => a.strm === t.strm)?.programId ?? "") : undefined;
    const ownLine = abroadProg ? Math.max(BU_RULES.overloadLine, abroadLoad(abroadProg)) : BU_RULES.overloadLine;
    // ROTC's courses meet on top of a full load
    const rotc = t.items.reduce((s, i) => s + (i.code && /^OTP (MS|NS|AS) /.test(i.code) ? i.credits : 0), 0);
    if (credits > ownLine && credits - rotc <= ownLine)
      issues.push({
        code: "TERM_OVERLOAD",
        severity: "info",
        courses: t.items.filter((i) => i.code && /^OTP /.test(i.code)).map((i) => i.code!),
        strm: t.strm,
        reason: `${t.label} has ${credits} credits with ROTC beside a full load. Check with your advisor how BU counts the credits past ${BU_RULES.overloadLine}.`,
      });
    else if (credits > ownLine)
      issues.push({
        code: "TERM_OVERLOAD",
        severity: prefs.load === "overload" ? "warning" : "error",
        courses: [],
        strm: t.strm,
        reason: `${t.label} has ${credits} credits, past the ${BU_RULES.overloadLine}-credit line${prefs.load === "overload" ? " (overload allowed)" : " and overload is off"}`,
      });
  }

  // ---- offering likelihood and abroad
  const cgsCal = student.cgs ? cgsCalendar(student.entryStrm) : null;
  for (const t of terms) {
    for (const i of t.items) {
      if (!i.code) continue;
      // the CGS core runs for each entering class in its own term
      const cgsCoreTerm = !!cgsCal && cgsTermFor(i.code, cgsCal) === t.strm;
      // a course on an abroad program's list runs there in its term
      const abroadPid = t.kind === "abroad" ? (t.abroadProgramId ?? prefs.abroadTerms.find((a) => a.strm === t.strm)?.programId) : undefined;
      const onAbroadList = !!abroadPid && !!input.abroadPrograms?.get(abroadPid)?.offeredCourses.includes(i.code);
      if (input.offering && !cgsCoreTerm && !onAbroadList) {
        const pred = input.offering(i.code, t.strm);
        if (pred.probability < threshold)
          issues.push({
            code: "UNLIKELY_OFFERED",
            severity: "warning",
            courses: [i.code],
            strm: t.strm,
            reason: `${i.code} in ${t.label}: ${pred.reason}`,
          });
      }
      if (t.kind === "abroad") {
        const pid = t.abroadProgramId ?? prefs.abroadTerms.find((a) => a.strm === t.strm)?.programId;
        const prog = pid ? input.abroadPrograms?.get(pid) : undefined;
        // a program that gives music majors their lessons and ensembles holds the term's lesson and ensemble
        const lesson = !!prog?.musicLessons && /^CFA (ML|MP) /.test(i.code);
        if (!prog?.offeredCourses.includes(i.code) && !lesson)
          issues.push({
            code: "ABROAD_NOT_OFFERED",
            severity: prog && prog.offeredCourses.length ? "error" : "warning",
            courses: [i.code],
            strm: t.strm,
            reason: prog?.offeredCourses.length
              ? `${prog.name} does not offer ${i.code}`
              : `${pid ?? "This abroad program"} has no course list on record, so ${i.code} cannot be confirmed there`,
          });
      }
    }
  }

  // ---- audit-based checks
  const a =
    input.auditResult ??
    audit({
      catalog,
      sets: student.programs,
      pool: buildPool(student.history, plan, catalog, { useAP: prefs.useAP, gradStartStrm: gradStart }),
      accelerated: student.accelerated,
    });

  // max_from and exclusion against what the plan meant each course for
  for (const set of student.programs) {
    const intended = [
      ...planned.flatMap((p) => p.for.filter((f) => f.setId === set.id).map((f) => ({ code: p.code, path: f.path, strm: p.strm as Strm | undefined }))),
      ...a.assignments.filter((x) => x.setId === set.id).map((x) => ({ code: x.code, path: x.path, strm: undefined as Strm | undefined })),
    ];
    const uniq = new Map<string, { code: string; path: string; strm?: Strm }>();
    for (const x of intended) if (!uniq.has(`${x.code}|${x.path}`)) uniq.set(`${x.code}|${x.path}`, x);
    checkCaps(set, set.tree, "0", [...uniq.values()], catalog, issues);
  }

  // forbidden pairings
  for (const set of student.programs)
    for (const p of set.policies.filter((x) => x.kind === "forbidden_pairing")) {
      const other = String(p.value.other ?? "");
      const hit = student.programs.find((s) => s.id !== set.id && (s.id === other || s.id.startsWith(`${other}@`) || s.name === other));
      if (hit)
        issues.push({ code: "FORBIDDEN_PAIRING", severity: "error", courses: [], setId: set.id, reason: `${set.name} cannot be combined with ${hit.name}: "${p.text}"` });
    }

  if (student.cgs) checkCgs(input, planned, history, issues);

  // graduation
  const lastUg = terms.filter((t) => t.kind !== "graduate" && t.items.length).map((t) => t.strm).pop() ?? null;
  if (lastUg && lastUg > plan.targetGraduationStrm)
    issues.push({
      code: "GRADUATION_LATE",
      severity: "warning",
      courses: [],
      strm: lastUg,
      reason: `Graduation lands in ${termLabel(lastUg)}, after the target ${termLabel(plan.targetGraduationStrm)}`,
    });

  // 4+1 shared credits
  if (gradId && gradStart) {
    const set = student.programs.find((s) => s.id === gradId);
    const pol = set?.policies.find((x) => x.kind === "shared_credits" && typeof x.value.max === "number");
    if (pol) {
      const maxCredits = pol.value.unit === "course" ? (pol.value.max as number) * BU_RULES.creditsPerCourse : (pol.value.max as number);
      const shared = new Map<string, number>();
      for (const p of planned) if (p.strm < gradStart && p.for.some((f) => f.setId === gradId)) shared.set(p.code, p.credits);
      for (const x of a.assignments.filter((y) => y.setId === gradId)) {
        const rec = history.find((h) => h.code === x.code);
        if (rec && (!rec.strm || rec.strm < gradStart)) shared.set(x.code, x.credits);
      }
      const total = [...shared.values()].reduce((s, v) => s + v, 0);
      if (total > maxCredits)
        issues.push({
          code: "SHARED_CREDITS_EXCEEDED",
          severity: "error",
          courses: [...shared.keys()].sort(),
          setId: gradId,
          reason: `${total} undergraduate credits are planned toward ${set!.name}; at most ${maxCredits} may be shared ("${pol.text}")`,
        });
    }
  }

  if (a.credits.total < BU_RULES.totalCredits)
    issues.push({
      code: "TOTAL_CREDITS_UNDER",
      severity: "error",
      courses: [],
      reason: `The plan reaches ${a.credits.total} credits; the degree needs ${BU_RULES.totalCredits}`,
    });

  for (const s of a.sets)
    for (const o of s.open)
      issues.push(
        o.unresolved
          ? {
              code: "REQUIREMENT_NEEDS_REVIEW",
              severity: "info",
              courses: [],
              setId: s.setId,
              path: o.path,
              reason: `${s.name}: "${o.label}" cannot be checked automatically yet`,
            }
          : {
              code: "REQUIREMENT_UNPLANNED",
              severity: "error",
              courses: o.namedOptions.slice(0, 8),
              setId: s.setId,
              path: o.path,
              reason: `${s.name}: ${o.label} still needs ${o.missingCourses} course${o.missingCourses === 1 ? "" : "s"} (${o.missingCredits} credits)`,
            },
      );

  checkPacing(input, a, planned, history, issues);

  const rank: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  return issues.sort(
    (x, y) => rank[x.severity] - rank[y.severity] || (x.strm ?? "").localeCompare(y.strm ?? "") || x.code.localeCompare(y.code) || x.reason.localeCompare(y.reason),
  );
}

function checkCaps(
  set: RequirementSet,
  node: RuleNode,
  path: string,
  intended: { code: string; path: string; strm?: Strm }[],
  catalog: Catalog,
  issues: Issue[],
) {
  const kids = childrenOf(node);
  const inScope = intended.filter((x) => x.path === path || x.path.startsWith(`${path}.`));
  // a course listed under two caps ("other advanced language" and "second literature course")
  // counts under whichever has room: report a cap only when no split of the courses fits
  const caps = kids.map((ch, i) => ({ ch, i })).filter((k) => k.ch.type === "max_from");
  const free = (code: string) => kids.some((ch) => ch.type !== "max_from" && ch.type !== "exclusion" && leafMatches(ch, code, catalog));
  const needCap = [...new Set(inScope.map((x) => x.code))].filter((c) => !free(c) && caps.some((k) => leafMatches(k.ch, c, catalog))).sort();
  const weight = (k: { ch: RuleNode }, c: string) => (k.ch.type === "max_from" && k.ch.unit === "credit" ? creditsOf(c, catalog) : 1);
  const fits = (idx: number, used: number[]): boolean => {
    if (idx === needCap.length) return true;
    const c = needCap[idx];
    return caps.some((k, j) => {
      if (!leafMatches(k.ch, c, catalog) || k.ch.type !== "max_from" || used[j] + weight(k, c) > k.ch.max) return false;
      used[j] += weight(k, c);
      const ok = fits(idx + 1, used);
      used[j] -= weight(k, c);
      return ok;
    });
  };
  const splitFits = caps.length > 1 && needCap.length <= 12 && fits(0, caps.map(() => 0));
  kids.forEach((ch, i) => {
    const childPath = `${path}.${i}`;
    if (ch.type === "exclusion") {
      for (const x of inScope)
        if (leafMatches(ch, x.code, catalog))
          issues.push({
            code: "EXCLUSION_VIOLATION",
            severity: "error",
            courses: [x.code],
            strm: x.strm,
            setId: set.id,
            path: x.path,
            reason: `${x.code} cannot count toward ${nodeName(node)} in ${set.name}`,
          });
    }
    if (ch.type === "max_from") {
      // a course the list names on its own counts directly, outside the cap
      const listed = new Set(kids.filter((k) => k.type !== "max_from" && k.type !== "exclusion").flatMap((k) => [...coursesNamed(k)]));
      const own = coursesNamed(ch);
      const capped = [...new Set(inScope.filter((x) => leafMatches(ch, x.code, catalog) && (own.has(x.code) || !listed.has(x.code))).map((x) => x.code))].sort();
      const value = ch.unit === "credit" ? capped.reduce((s, c) => s + creditsOf(c, catalog), 0) : capped.length;
      if (value > ch.max && !splitFits)
        issues.push({
          code: "MAX_FROM_EXCEEDED",
          severity: "error",
          courses: capped,
          setId: set.id,
          path: childPath,
          reason: `${set.name}: at most ${ch.max}${ch.unit === "credit" ? " credits" : ""} from "${nodeName(ch)}" may count toward ${nodeName(node)}; the plan uses ${value}`,
        });
    }
    checkCaps(set, ch, childPath, intended, catalog, issues);
  });
}

// ---------------------------------------------------------------- pacing and composition

function checkPacing(
  input: ValidateInput,
  a: AuditResult,
  planned: { code: string; strm: Strm; credits: number; for: { setId: string; path: string }[] }[],
  history: Student["history"],
  issues: Issue[],
) {
  const { catalog, student } = input;
  const home = homeSchoolOf(student);
  const timing = input.timing ?? [...DEFAULT_TIMING, ...timingFromBulletin(student.programs, catalog)];
  const entry = student.entryStrm;
  const yearsBefore = transferYears(student);
  const yearOf = (strm: Strm) => yearOfStudy(student.entryStrm, strm, !!student.cgs, yearsBefore);
  const lastYear = finalYear(student);
  const fall1 = firstFall(entry);
  const gradStart = student.accelerated?.gradStartStrm;
  const ug = planned.filter((p) => !gradStart || p.strm < gradStart);

  // a plan that runs past its target keeps senior-year courses in its own last year
  const planLast = ug.reduce((m, p) => Math.max(m, yearOf(p.strm)), lastYear);
  // year windows, first fall, final year
  for (const p of ug) {
    for (const r of rulesFor(p.code, timing, catalog, home)) {
      if (LEVEL_RULE_IDS.has(r.id)) continue; // level defaults steer placement only
      const y = yearOf(p.strm);
      let broken = false;
      let why = "";
      const maxYear = maxYearFor(r, p.code, !!student.cgs, yearsBefore + 1);
      const seniorLate = maxYear != null && maxYear >= lastYear && y <= planLast;
      if (r.kind === "year_window" && ((r.minYear != null && y < r.minYear) || (maxYear != null && y > maxYear && !seniorLate))) {
        broken = true;
        why = `planned in year ${y}`;
      }
      if (r.kind === "first_fall" && p.strm !== fall1) {
        broken = true;
        why = `planned in ${termLabel(p.strm)}, not ${termLabel(fall1)}`;
      }
      if (r.kind === "final_year" && !finalYearOk(p.code, p.strm, y, lastYear, catalog)) {
        broken = true;
        why = `planned in year ${y}; the final year is year ${lastYear}`;
      }
      if (broken)
        issues.push({ code: r.issueCode, severity: r.severity, courses: [p.code], strm: p.strm, reason: `${p.code}: ${why}. Rule: ${r.text}` });
    }
  }

  // consecutive sequences (languages): each next course in the regular term right after the previous
  for (const r of timing.filter((x) => x.kind === "consecutive_sequence")) {
    const byDept = new Map<string, { code: string; strm?: Strm; n: number }[]>();
    const add = (code: string, strm?: Strm) => {
      const pc = parseCode(code);
      if (!pc || !rulesFor(code, [r], catalog, home).length) return;
      const k = `${pc.school} ${pc.dept}`;
      byDept.set(k, [...(byDept.get(k) ?? []), { code, strm, n: pc.numeric }]);
    };
    history.forEach((h) => add(h.code, h.strm));
    ug.forEach((p) => add(p.code, p.strm));
    for (const seq of byDept.values()) {
      seq.sort((x, y) => x.n - y.n);
      for (let i = 1; i < seq.length; i++) {
        const cur = seq[i];
        // the course right before it is the one its prerequisites name: a culture course follows none
        const named = [...coursesNamed(catalog.get(cur.code)?.prerequisites ?? null)];
        const linked = seq.slice(0, i).reverse().find((x) => named.some((n) => sameCourse(n, x.code, catalog)));
        if (!linked) continue;
        const prev = linked;
        if (!prev.strm || !cur.strm || prev.n === cur.n) continue;
        const want = nextRegularTerm(prev.strm);
        if (cur.strm !== want)
          issues.push({
            code: r.issueCode,
            severity: r.severity,
            courses: [prev.code, cur.code],
            strm: cur.strm,
            reason: `${cur.code} is in ${termLabel(cur.strm)}, but right after ${prev.code} (${termLabel(prev.strm)}) would be ${termLabel(want)}. Rule: ${r.text}`,
          });
      }
    }
  }

  // lower level before upper level in the same department
  const all = [...history.filter((h) => h.strm).map((h) => ({ code: h.code, strm: h.strm! })), ...ug];
  for (const hi of ug)
    for (const lo of all) {
      if (sameDeptLowerFirst(lo.code, hi.code) !== true) continue;
      if (lo.strm > hi.strm)
        issues.push({
          code: LEVEL_ORDER_RULE.issueCode,
          severity: LEVEL_ORDER_RULE.severity,
          courses: [hi.code, lo.code],
          strm: hi.strm,
          reason: `${hi.code} (${termLabel(hi.strm)}) comes before the lower-level ${lo.code} (${termLabel(lo.strm)}). Rule: ${LEVEL_ORDER_RULE.text}`,
        });
    }

}

/** CGS: the core in its order inside years 1 and 2, and the units to continue into a degree school. */
function checkCgs(
  input: ValidateInput,
  planned: { code: string; strm: Strm; credits: number }[],
  history: Student["history"],
  issues: Issue[],
) {
  const { catalog, student } = input;
  const entry = student.entryStrm;
  const cal = cgsCalendar(entry);
  const step = [cal.spring1, cal.summer, cal.fall2, cal.spring2];
  const core = planned.filter((p) => isCgsCourse(p.code) && cgsTermFor(p.code, cal));
  for (const p of core)
    if (yearOfStudy(entry, p.strm, true) > CGS_CORE_YEARS)
      issues.push({
        code: "CGS_CORE_LATE",
        severity: "error",
        courses: [p.code],
        strm: p.strm,
        reason: `${p.code} is in ${termLabel(p.strm)}; the CGS core finishes by ${termLabel(cal.spring2)}, before the move into a degree school`,
      });
  const rank = (code: string) => step.indexOf(cgsTermFor(code, cal)!);
  for (const a of core)
    for (const b of core)
      if (rank(a.code) < rank(b.code) && a.strm > b.strm && sameDeptLowerFirst(a.code, b.code) !== null)
        issues.push({
          code: "CGS_CORE_ORDER",
          severity: "warning",
          courses: [a.code, b.code],
          strm: a.strm,
          reason: `${a.code} (${termLabel(a.strm)}) comes before ${b.code} (${termLabel(b.strm)}) in the CGS core`,
        });
  // units by the end of year 2
  const inCore = (strm?: Strm) => !strm || yearOfStudy(entry, strm, true) <= CGS_CORE_YEARS;
  const units =
    history.filter((r) => inCore(r.strm)).reduce((s, r) => s + creditsOf(r.code, catalog, r.credits), 0) +
    input.plan.terms.filter((t) => t.kind !== "graduate" && inCore(t.strm)).reduce((s, t) => s + t.items.reduce((x, i) => x + i.credits, 0), 0);
  const end = cal.spring2;
  if (units < CGS_CONTINUATION_UNITS)
    issues.push({
      code: "CGS_CONTINUATION_UNITS",
      severity: "warning",
      courses: [],
      strm: end,
      reason: `The plan reaches ${units} units by ${termLabel(end)}; CGS students continue into a degree school with at least ${CGS_CONTINUATION_UNITS}`,
    });
}
