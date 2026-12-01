/**
 * The engine's request surface: one function per operation, plain JSON in and
 * out. Each takes the process-wide `EngineData` (catalog, requirement files,
 * offering table) and does only the work the student's own data needs.
 * `app/api/engine/[op]/route.ts` exposes these over HTTP; Server Components
 * can call them through `lib/engine/server`.
 */
import { cgsCalendar, transferYears } from "./cgs";
import { audit, buildPool, type AuditResult } from "./audit";
import { creditCheck, type CapacityResult } from "./capacity";
import { courseInfos, type CourseInfo } from "./course-info";
import type { EngineData } from "./node/engine-data";
import { planDegree, type PlannerOptions } from "./planner";
import { buildRequirements, honorsFor, setsForEntry, setsForTermsAway, termUnits, type BuiltRequirements, type ProgramSelection } from "./requirements";
import { DEFAULT_TIMING, timingFromBulletin } from "./timing";
import { nextTerm, strmOf, termAt } from "./terms";
import { matchCourseLines, readTranscript, type MatchedCourseLine, type TranscriptResult } from "./transcript";
import { coursesNamed, creditsOf, evalPrereq, nodeName, sameCourse } from "./rules";
import { withImplied } from "./implied";
import { AP_COURSES } from "./advanced-credit";
import { abroadEntries } from "./abroad";
import { codesMatching } from "./catalog-index";
import type { Catalog, CourseRecord, OfferingPrediction, PatternFilter, Plan, Preferences, RuleNode, Strm, Student } from "./types";
import { validatePlan, type Issue } from "./validate";
import { validateInput, type InputIssue } from "./validate-input";

// ---------------------------------------------------------------- request shapes

/** What the app keeps for a student; everything else comes from the catalog. */
export interface StudentInput {
  entryStrm: Strm;
  history: CourseRecord[];
  prefs: Preferences;
  selection: ProgramSelection;
  /** Fall or spring terms on leave. */
  leaves?: Strm[];
  transferStudent?: boolean;
}

export interface StudentRequest {
  student: StudentInput;
  /** The current term (default: today's). */
  now?: Strm;
}

export class RequestError extends Error {}

// ---------------------------------------------------------------- shared steps

const builtCache = new Map<string, BuiltRequirements>();

/** Requirement sets for a selection, memoized per selection (the catalog does not change while the process runs). */
export function requirementsFor(data: EngineData, sel: ProgramSelection): BuiltRequirements {
  const key = `${data.fingerprint}|${JSON.stringify(sel)}`;
  const hit = builtCache.get(key);
  if (hit) {
    builtCache.delete(key);
    builtCache.set(key, hit);
    return hit;
  }
  const built = buildRequirements(sel, data.library);
  builtCache.set(key, built);
  if (builtCache.size > 500) builtCache.delete(builtCache.keys().next().value!);
  return built;
}

function check(req: StudentRequest | undefined): StudentInput {
  const s = req?.student;
  if (!s || typeof s !== "object") throw new RequestError("student is required");
  if (typeof s.entryStrm !== "string") throw new RequestError("student.entryStrm is required");
  if (!Array.isArray(s.history)) throw new RequestError("student.history must be a list");
  if (!s.prefs || typeof s.prefs !== "object") throw new RequestError("student.prefs is required");
  const sel = s.selection;
  if (!sel || typeof sel.catalogYear !== "string" || typeof sel.college !== "string" || !Array.isArray(sel.majors) || !Array.isArray(sel.minors))
    throw new RequestError("student.selection needs catalogYear, college, majors and minors");
  return s;
}

const isTransfer = (s: StudentInput): boolean =>
  s.transferStudent ?? s.selection.transfer ?? (!s.selection.cgs && transferYears({ entryStrm: s.entryStrm, history: s.history }) > 0);

function studentOf(data: EngineData, s: StudentInput): { student: Student; built: BuiltRequirements; data: EngineData } {
  // a student with transfer standing (32 or more transfer credits from before BU) entered as a transfer
  const transfer = isTransfer(s);
  const built = requirementsFor(data, { ...s.selection, transfer: s.selection.transfer ?? (transfer || s.selection.college.toUpperCase() === "MET") });
  const prefs: Preferences = { ...s.prefs, abroadTerms: s.prefs.abroadTerms ?? [], mustTake: s.prefs.mustTake ?? [], locked: s.prefs.locked ?? [] };
  // CGS begins in January: a student who enters in the fall starts classes with the January term
  const entryStrm = built.cgs ? cgsCalendar(s.entryStrm).spring1 : s.entryStrm;
  // a fall or spring abroad is a term away from BU, except where the program gives music majors their lessons and ensembles
  const away = prefs.abroadTerms.filter((a) => /[18]$/.test(a.strm) && !data.abroadPrograms?.get(a.programId)?.musicLessons).length;
  const programs = setsForTermsAway(setsForEntry(built.sets, entryStrm, { transfer, college: s.selection.college }), away);
  // applied lessons carry the units the student's own program gives one term
  const units = termUnits(programs, data.catalog);
  const scoped = units.size ? { ...data, catalog: withUnits(data.catalog, units) } : data;
  // a course on the record brings the earlier courses it builds on (Spanish 1 to 3 for Spanish 4), at 0 credits
  const named = new Set(programs.flatMap((p) => [...coursesNamed(p.tree)]));
  const history = withImplied(s.history, scoped.catalog, named);
  return { student: { entryStrm, history, prefs, programs, accelerated: built.accelerated, cgs: built.cgs, leaves: s.leaves ?? [] }, built, data: scoped };
}

const withUnits = (catalog: Catalog, units: ReadonlyMap<string, number>): Catalog => {
  const out = new Map(catalog);
  for (const [code, credits] of units) out.set(code, { ...catalog.get(code)!, credits });
  return out;
};

const nowOf = (req: { now?: Strm }) => req.now ?? termAt(new Date());

/** First term BUPath fills: the one after now, or after the last term the transcript already has courses in. */
const firstOpenTerm = (req: { now?: Strm }, student: Student): Strm =>
  student.history.reduce((s, r) => (r.strm && r.strm >= s && r.status !== "withdrawn" ? nextTerm(r.strm, student.prefs.summer) : s), nextTerm(nowOf(req), student.prefs.summer));

/** Timing rows: the defaults plus Bulletin wording (course descriptions are read once per catalog). */
const timingOf = (data: EngineData, student: Student) => [...DEFAULT_TIMING, ...timingFromBulletin(student.programs, data.catalog)];

const requirementsSummary = (b: BuiltRequirements) => ({ sources: b.sources, issues: b.issues, totalCredits: b.totalCredits, accelerated: b.accelerated, cgs: b.cgs });

// ---------------------------------------------------------------- operations

export interface ProgramSummary {
  id: string;
  name: string;
  kind: string;
  school: string;
  degree: string | null;
  catalogYears: string[];
  hasRules: boolean;
  /** For honors in the major: the majors it goes with. */
  forPrograms?: string[];
}

/** Schools whose degrees BUPath plans for: every full-time undergraduate college. Metropolitan College serves part-time and evening students, so its programs stay off the list. */
const PLANNED_SCHOOL = (school: string) => school !== "met";

/** One program in one Bulletin year: all the program list needs. */
export interface ProgramListRow {
  program_id: string;
  catalog_year: string;
  name: string;
  kind: string;
  school_id: string;
  degree: string | null;
  hasRules: boolean;
  honorsFor: string[];
}

/** Programs students can choose, newest Bulletin first per program. */
export function summarizePrograms(rows: ProgramListRow[], currentCatalogYear: string): { programs: ProgramSummary[]; currentCatalogYear: string } {
  const by = new Map<string, ProgramSummary>();
  for (const p of [...rows].sort((a, b) => b.catalog_year.localeCompare(a.catalog_year))) {
    if (!PLANNED_SCHOOL(p.school_id)) continue;
    const s = by.get(p.program_id);
    if (s) s.catalogYears.push(p.catalog_year);
    else
      by.set(p.program_id, {
        id: p.program_id, name: p.name, kind: p.kind, school: p.school_id, degree: p.degree, catalogYears: [p.catalog_year], hasRules: p.hasRules,
        ...(p.honorsFor.length ? { forPrograms: p.honorsFor } : {}),
      });
  }
  return { programs: [...by.values()].sort((a, b) => a.name.localeCompare(b.name)), currentCatalogYear };
}

export function listPrograms(data: EngineData): { programs: ProgramSummary[]; currentCatalogYear: string } {
  const rows = data.library.programs.map((p) => ({
    program_id: p.program_id, catalog_year: p.catalog_year, name: p.name, kind: p.kind, school_id: p.school_id, degree: p.degree ?? null,
    hasRules: !!p.rule_tree, honorsFor: honorsFor(p),
  }));
  return summarizePrograms(rows, data.currentCatalogYear);
}

export interface TranscriptRequest {
  /** Pasted text, saved HTML, or a PDF as base64. */
  text?: string;
  html?: string;
  pdfBase64?: string;
}

export interface TranscriptResponse extends Omit<TranscriptResult, "lines"> {
  lines: MatchedCourseLine<{ code: string; title: string; credits: number }>[];
  /** Matched lines, level credit and test credit as history records, ready for the student to review. */
  history: CourseRecord[];
}

const SEASON_WORD: Record<string, "spring" | "summer1" | "summer2" | "fall"> = { spring: "spring", fall: "fall", "summer 1": "summer1", "summer 2": "summer2", summer: "summer1" };

/** "Fall 2025" -> "2258" */
export function strmFromLabel(label: string | null): Strm | undefined {
  const m = /^(spring|fall|summer(?: [12])?)\s+(\d{4})$/i.exec(label?.trim() ?? "");
  return m ? strmOf(SEASON_WORD[m[1].toLowerCase()], Number(m[2])) : undefined;
}

export async function importTranscript(data: EngineData, req: TranscriptRequest | Uint8Array): Promise<TranscriptResponse> {
  const input =
    req instanceof Uint8Array ? req
    : req.pdfBase64 ? { kind: "pdf" as const, bytes: Uint8Array.from(Buffer.from(req.pdfBase64, "base64")) }
    : req.html ? { kind: "html" as const, html: req.html }
    : typeof req.text === "string" ? { kind: "text" as const, text: req.text }
    : null;
  if (!input) throw new RequestError("send text, html or pdfBase64, or upload a file");
  const t = await readTranscript(input);
  const lines = matchCourseLines(t.lines, (k) => {
    const c = data.catalog.get(k.code);
    return c ? { code: c.code, title: c.title, credits: c.credits } : null;
  });
  const history: CourseRecord[] = [];
  for (const l of lines) {
    // exam credit (AP, IB, A-level and other tests) is test credit; a course taken elsewhere is transfer credit
    const isTest = !!l.test || l.source === "AP";
    const source: CourseRecord["source"] = isTest ? (/^IB\b/i.test(l.test?.name ?? "") ? "IB" : "AP") : l.source === "transfer" ? "transfer" : "BU";
    // level credit ("CAS AH 1TR") still counts toward 128 credits; transfer lines with no BU code wait for the student
    const generic = l.flags.includes("generic-level-credit") && l.school && l.dept && l.number;
    if (l.match.status !== "matched" && !generic && !isTest) continue;
    const code =
      l.match.status === "matched" ? l.match.course.code
      : generic ? `${l.school} ${l.dept} ${l.number}`
      : `${l.test?.name ?? "AP"} ${l.test?.subject ?? l.title}`;
    history.push({
      code,
      source,
      status: l.status === "completed" ? "completed" : l.status === "not_completed" ? "failed" : "in_progress",
      strm: source === "BU" ? strmFromLabel(l.term) : undefined,
      credits: l.units,
    });
  }
  return { ...t, lines, history };
}

export function checkInput(data: EngineData, req: StudentRequest & { plan?: Plan }): { issues: InputIssue[] } {
  const s = check(req);
  const { student, data: scoped } = studentOf(data, s);
  data = scoped;
  return {
    issues: validateInput({
      catalog: data.catalog,
      // the record as the student entered it, so the check can name the courses BUPath counts as done
      student: { ...student, history: s.history },
      now: nowOf(req),
      leaves: s.leaves,
      offeringHistory: data.history ?? undefined,
      abroadPrograms: data.abroadPrograms,
      plan: req.plan,
      transferStudent: isTransfer(s),
    }),
  };
}

export function runAudit(data: EngineData, req: StudentRequest & { plan?: Plan }): { requirements: ReturnType<typeof requirementsSummary>; audit: AuditResult } {
  const s = check(req);
  const { student, built, data: scoped } = studentOf(data, s);
  data = scoped;
  const pool = buildPool(student.history, req.plan ?? null, data.catalog, { useAP: student.prefs.useAP, gradStartStrm: built.accelerated?.gradStartStrm });
  const a = audit({ catalog: data.catalog, sets: student.programs, pool, accelerated: built.accelerated, options: { totalCredits: built.totalCredits } });
  return { requirements: requirementsSummary(built), audit: a };
}

export function runCreditCheck(data: EngineData, req: StudentRequest): CapacityResult {
  const s = check(req);
  const { student, data: scoped } = studentOf(data, s);
  data = scoped;
  return creditCheck({ catalog: data.catalog, student, startStrm: firstOpenTerm(req, student), abroadPrograms: data.abroadPrograms });
}

export function runPlan(
  data: EngineData,
  req: StudentRequest & { startStrm?: Strm; options?: Omit<PlannerOptions, "timing"> },
): { requirements: ReturnType<typeof requirementsSummary>; plan: Plan; audit: AuditResult; issues: Issue[]; courses: CourseInfo[]; late?: LatePlan } {
  const s = check(req);
  const { student, built, data: scoped } = studentOf(data, s);
  data = scoped;
  const timing = timingOf(data, student);
  const r = planDegree({ catalog: data.catalog, student, startStrm: req.startStrm ?? firstOpenTerm(req, student), offering: data.offering, abroadPrograms: data.abroadPrograms, typicalSections: typicalSections(data), options: { ...req.options, timing } });
  const issues = validatePlan({ catalog: data.catalog, student, plan: r.plan, offering: data.offering, abroadPrograms: data.abroadPrograms, auditResult: r.audit, timing });
  // titles and Hub units for every course the plan page shows, so it paints them on arrival
  const courses = courseInfos(data.catalog, [...r.plan.terms.flatMap((t) => t.items.map((i) => i.code)), ...student.history.map((h) => h.code), ...r.plan.flags.flatMap((f) => f.courses)]);
  return { requirements: requirementsSummary(built), plan: r.plan, audit: r.audit, issues, courses, late: latePlan(r.plan) };
}

/** A change that brings graduation earlier, with the term it lands in. */
export interface LateOption {
  id: "summer" | "load4" | "overload" | "no-gap" | "summer-overload" | "use-ap" | "ap";
  label: string;
  /** `ap`: AP credit to add, before BU, for courses the plan would otherwise take. */
  patch: { summer?: boolean; load?: Preferences["load"]; leaves?: Strm[]; useAP?: boolean; ap?: { code: string; title: string; credits: number }[] };
  graduationStrm: Strm;
  onTime: boolean;
}

/** A plan past its target and the terms it adds. */
export interface LatePlan {
  targetStrm: Strm;
  graduationStrm: Strm;
  extraTerms: number;
}

function latePlan(plan: Plan): LatePlan | undefined {
  const target = plan.targetGraduationStrm;
  const grad = plan.graduationStrm;
  if (!grad || grad <= target) return undefined;
  const extraTerms = plan.terms.filter((t) => t.strm > target && (t.kind === "regular" || t.kind === "extra") && t.items.length).length;
  return { targetStrm: target, graduationStrm: grad, extraTerms };
}

const AP_EXAM_COURSES = new Set(AP_COURSES);

/** For a plan past its target: the setting changes that finish sooner, each planned through. */
export function lateOptions(data: EngineData, req: StudentRequest): { late: LatePlan | null; options: LateOption[] } {
  const s = check(req);
  const { student, data: scoped } = studentOf(data, s);
  data = scoped;
  const timing = timingOf(data, student);
  const planFor = (st: Student) =>
    planDegree({ catalog: data.catalog, student: st, startStrm: firstOpenTerm(req, st), offering: data.offering, abroadPrograms: data.abroadPrograms, typicalSections: typicalSections(data), options: { timing } });
  const plan = planFor(student).plan;
  const late = latePlan(plan) ?? null;
  if (!late) return { late, options: [] };
  const target = late.targetStrm;
  const grad = late.graduationStrm;
  const p = student.prefs;
  const tries: Omit<LateOption, "graduationStrm" | "onTime">[] = [];
  if (!p.summer) tries.push({ id: "summer", label: "Add summer sessions", patch: { summer: true } });
  if (p.load === 3) tries.push({ id: "load4", label: "Take 4 courses a term", patch: { load: 4 } });
  if (p.load !== "overload") tries.push({ id: "overload", label: "Take 5 courses a term", patch: { load: "overload" } });
  if (student.leaves?.length) tries.push({ id: "no-gap", label: student.leaves.length === 1 ? "Stay at BU through the gap semester" : "Stay at BU through the gap semesters", patch: { leaves: [] } });
  const options: LateOption[] = [];
  for (const t of tries) {
    const st: Student = { ...student, prefs: { ...p, ...(t.patch.summer !== undefined ? { summer: t.patch.summer } : {}), ...(t.patch.load !== undefined ? { load: t.patch.load } : {}) }, leaves: t.patch.leaves ?? student.leaves };
    const g = planFor(st).plan.graduationStrm;
    if (g && g < grad) options.push({ ...t, graduationStrm: g, onTime: g <= target });
  }
  // AP credit: the student's own, when the plan leaves it out, then exams BU's Advanced Credit Guide
  // lists for courses the plan takes, the fewest that bring it in soonest
  const withAP = (codes: string[]): Student => ({
    ...student,
    prefs: { ...p, useAP: true },
    history: [...student.history, ...codes.map((code): CourseRecord => ({ code, source: "AP", status: "completed", credits: creditsOf(code, data.catalog) }))],
  });
  if (!p.useAP && student.history.some((r) => r.source === "AP" || r.source === "IB")) {
    const g = planFor(withAP([])).plan.graduationStrm;
    if (g && g < grad) options.push({ id: "use-ap", label: "Count my AP and IB credit", patch: { useAP: true }, graduationStrm: g, onTime: g <= target });
  }
  const had = new Set(student.history.map((r) => r.code));
  const apCodes = [...new Set(plan.terms.flatMap((t) => t.items.map((i) => i.code)).filter((c): c is string => !!c && AP_EXAM_COURSES.has(c) && !had.has(c)))].slice(0, 6);
  if (apCodes.length) {
    const gradWith = (codes: string[]) => planFor(withAP(codes)).plan.graduationStrm;
    const all = gradWith(apCodes);
    if (all && all < grad) {
      // one exam that does it alone, else drop each exam the date holds without
      const single = apCodes.length > 1 ? apCodes.find((c) => { const g1 = gradWith([c]); return !!g1 && g1 <= all; }) : undefined;
      let pick = single ? [single] : [...apCodes];
      for (const c of [...apCodes].reverse()) {
        if (pick.length === 1) break;
        const rest = pick.filter((x) => x !== c);
        const g2 = gradWith(rest);
        if (g2 && g2 <= all) pick = rest;
      }
      pick.sort();
      const g = all;
      const names = pick.length === 1 ? pick[0] : `${pick.slice(0, -1).join(", ")} and ${pick[pick.length - 1]}`;
      options.push({
        id: "ap",
        label: `Count AP credit for ${names}`,
        patch: { useAP: true, ap: pick.map((code) => ({ code, title: data.catalog.get(code)?.title ?? code, credits: creditsOf(code, data.catalog) })) },
        graduationStrm: g,
        onTime: g <= target,
      });
    }
  }
  // a plan that neither summers nor a fifth course brings in on time may need both
  if (!options.some((o) => o.onTime) && (!p.summer || p.load !== "overload")) {
    const st: Student = { ...student, prefs: { ...p, summer: true, load: "overload" }, leaves: [] };
    const g = planFor(st).plan.graduationStrm;
    const best = Math.min(...options.map((o) => Number(o.graduationStrm)), Number(grad));
    if (g && Number(g) < best)
      options.push({ id: "summer-overload", label: student.leaves?.length ? "Add summer sessions, take 5 courses a term and stay through the gap" : "Add summer sessions and take 5 courses a term", patch: { summer: true, load: "overload", ...(student.leaves?.length ? { leaves: [] } : {}) }, graduationStrm: g, onTime: g <= target });
  }
  return { late, options };
}

export function checkPlan(data: EngineData, req: StudentRequest & { plan: Plan }): { issues: Issue[] } {
  const s = check(req);
  if (!req.plan || !Array.isArray(req.plan.terms)) throw new RequestError("plan is required");
  const { student, data: scoped } = studentOf(data, s);
  data = scoped;
  return { issues: validatePlan({ catalog: data.catalog, student, plan: req.plan, offering: data.offering, abroadPrograms: data.abroadPrograms, timing: timingOf(data, student) }) };
}

export interface HubAlternative {
  code: string;
  title: string;
  credits: number;
  /** The Hub units it shares with the course it would replace. */
  units: string[];
  probability: number;
}

/**
 * For a course that counts only toward the BU Hub: other courses carrying the same Hub units
 * that BU is likely to run in that term and whose prerequisites the plan already meets by then.
 * Courses carrying every unit come first, then the likeliest to run.
 */
export function hubAlternatives(data: EngineData, req: StudentRequest & { plan: Plan; code: string; strm: Strm; limit?: number }): { units: string[]; alternatives: HubAlternative[] } {
  const s = check(req);
  if (!req.plan || !Array.isArray(req.plan.terms)) throw new RequestError("plan is required");
  if (typeof req.code !== "string" || typeof req.strm !== "string") throw new RequestError("code and strm are required");
  const { student, built, data: scoped } = studentOf(data, s);
  data = scoped;
  const pool = buildPool(student.history, req.plan, data.catalog, { useAP: student.prefs.useAP, gradStartStrm: built.accelerated?.gradStartStrm });
  const a = audit({ catalog: data.catalog, sets: student.programs, pool, accelerated: built.accelerated, options: { totalCredits: built.totalCredits } });
  const layerOf = new Map(student.programs.map((x) => [x.id, x.layer]));
  const mine = a.assignments.filter((x) => x.code === req.code && layerOf.get(x.setId) !== "university");
  const none = { units: [], alternatives: [] };
  if (!mine.length || mine.some((x) => layerOf.get(x.setId) !== "hub")) return none;
  // the Hub units the course counts toward, read from the rule nodes it fills
  const units = new Set<string>();
  const hubUnitsUnder = (n: RuleNode | undefined) => {
    if (!n) return;
    if (n.type === "pattern" && n.filter.hub) units.add(n.filter.hub);
    if ("children" in n && Array.isArray(n.children)) n.children.forEach(hubUnitsUnder);
  };
  for (const x of mine) {
    let n: RuleNode | undefined = student.programs.find((p) => p.id === x.setId)?.tree;
    for (const i of x.path.split(".").slice(1).map(Number)) n = n && "children" in n && Array.isArray(n.children) ? n.children[i] : undefined;
    hubUnitsUnder(n);
  }
  const own = data.catalog.get(req.code)?.hubUnits ?? [];
  const want = [...units].filter((u) => own.includes(u));
  if (!want.length) return none;
  const taken = new Set([...student.history.map((h) => h.code), ...req.plan.terms.flatMap((t) => t.items.map((i) => i.code).filter((c): c is string => !!c))]);
  const before = pool.filter((p) => !p.strm || p.strm < req.strm);
  const done = new Set(before.map((p) => p.code));
  const creditsEarned = before.reduce((n, p) => n + p.credits, 0);
  const ids = student.programs.map((p) => p.id);
  const inSchool = (prefix: string) => ids.some((id) => id.startsWith(prefix));
  // courses open to this student: program-only prefixes (Core, Kilachand, CGS, MET, Questrom, ROTC) need that program
  const closed = (code: string) =>
    /^OTP /.test(code) || (/^CAS CC /.test(code) && !inSchool("cas-minor-the-core-curriculum")) || (/^KHC /.test(code) && !inSchool("khc")) || (/^CGS /.test(code) && !student.cgs) ||
    (/^MET /.test(code) && !inSchool("met")) || (/^QST /.test(code) && !inSchool("questrom"));
  // the level fits the year: 100–200 in year 1, up to 300 in year 2, anything below graduate level after
  const ay = (t: Strm) => Number(t.slice(1, 3)) - (t.endsWith("8") ? 0 : 1);
  const year = ay(req.strm) - ay(student.entryStrm) + 1;
  const maxLevel = year <= 1 ? 200 : year === 2 ? 300 : 400;
  const ownCredits = data.catalog.get(req.code)?.credits ?? 4;
  const out: (HubAlternative & { shares: number; sections: number })[] = [];
  for (const c of data.catalog.values()) {
    if (taken.has(c.code) || c.abroadOnly || c.level > maxLevel || c.code === req.code || closed(c.code) || c.credits < ownCredits) continue;
    if (c.crossListings.some((x) => taken.has(x))) continue;
    const shared = want.filter((u) => c.hubUnits.includes(u));
    if (!shared.length) continue;
    const probability = data.offering(c.code, req.strm).probability;
    if (probability < 0.5) continue;
    if (!evalPrereq(c.prerequisites, { catalog: data.catalog, done, creditsEarned }).met) continue;
    out.push({ code: c.code, title: c.title, credits: c.credits, units: shared, probability, shares: shared.length, sections: typicalSections(data)?.get(c.code) ?? 0 });
  }
  out.sort((x, y) => y.shares - x.shares || y.probability - x.probability || y.sections - x.sections || x.code.localeCompare(y.code));
  return { units: want, alternatives: out.slice(0, Math.min(12, req.limit ?? 6)).map(({ shares: _s, sections: _n, ...r }) => r) };
}

export interface ElectiveAlternative {
  code: string;
  title: string;
  credits: number;
  probability: number;
  /** Whether the BU Hub units the plan counts stay covered after the swap. */
  keepsHub: boolean;
}

/**
 * A course chosen for an elective ("two economics electives", "any four courses"): the other courses the
 * same requirement accepts that BU likely runs that term (at least 50%) and whose prerequisites are met by then.
 * A specific required course has no alternatives. Each one is checked by auditing the plan with it swapped in.
 */
export function electiveAlternatives(
  data: EngineData,
  req: StudentRequest & { plan: Plan; code: string; strm: Strm; limit?: number },
): { requirement: string; program: string; alternatives: ElectiveAlternative[] } {
  const s = check(req);
  if (!req.plan || !Array.isArray(req.plan.terms)) throw new RequestError("plan is required");
  if (typeof req.code !== "string" || typeof req.strm !== "string") throw new RequestError("code and strm are required");
  const { student, built, data: scoped } = studentOf(data, s);
  data = scoped;
  const none = { requirement: "", program: "", alternatives: [] };
  const auditOf = (plan: Plan) =>
    audit({ catalog: data.catalog, sets: student.programs, pool: buildPool(student.history, plan, data.catalog, { useAP: student.prefs.useAP, gradStartStrm: built.accelerated?.gradStartStrm }), accelerated: built.accelerated, options: { totalCredits: built.totalCredits } });
  const a = auditOf(req.plan);
  const setOf = new Map(student.programs.map((x) => [x.id, x]));
  const nodeAt = (setId: string, path: string): RuleNode | undefined => {
    let n: RuleNode | undefined = setOf.get(setId)?.tree;
    for (const i of path.split(".").slice(1).map(Number)) n = n && "children" in n && Array.isArray(n.children) ? n.children[i] : undefined;
    return n;
  };
  // the requirement the course fills that offers a choice: a list or a pattern, never one named course
  const pick = a.assignments
    .filter((x) => x.code === req.code && ["major", "minor", "special", "college"].includes(setOf.get(x.setId)?.layer ?? ""))
    .map((x) => ({ x, node: nodeAt(x.setId, x.path) }))
    .find(({ node }) => node && node.type !== "course");
  if (!pick?.node) return none;
  const courses = new Set<string>();
  const filters: PatternFilter[] = [];
  const walk = (n: RuleNode) => {
    if (n.type === "course") courses.add(n.course);
    else if (n.type === "pattern") {
      if (!n.filter.free_text && !(n.filter as { requirement_set?: string }).requirement_set) filters.push(n.filter);
    } else if (n.type !== "exclusion" && "children" in n && Array.isArray(n.children)) n.children.forEach(walk);
  };
  walk(pick.node);
  const options = new Set([...courses, ...filters.flatMap((f) => codesMatching(f, data.catalog))]);
  options.delete(req.code);
  if (!options.size) return none;

  const taken = new Set([...student.history.map((h) => h.code), ...req.plan.terms.flatMap((t) => t.items.map((i) => i.code).filter((c): c is string => !!c))]);
  const pool = buildPool(student.history, req.plan, data.catalog, { useAP: student.prefs.useAP, gradStartStrm: built.accelerated?.gradStartStrm });
  const before = pool.filter((p) => !p.strm || p.strm < req.strm);
  const done = new Set(before.map((p) => p.code));
  const creditsEarned = before.reduce((n, p) => n + p.credits, 0);
  const ids = student.programs.map((p) => p.id);
  const inSchool = (prefix: string) => ids.some((id) => id.startsWith(prefix));
  const closed = (code: string) =>
    /^OTP /.test(code) || (/^CAS CC /.test(code) && !inSchool("cas-minor-the-core-curriculum")) || (/^KHC /.test(code) && !inSchool("khc")) || (/^CGS /.test(code) && !student.cgs) ||
    (/^MET /.test(code) && !inSchool("met")) || (/^QST /.test(code) && !inSchool("questrom"));
  // graduate courses only when the requirement asks for them by number
  const gradOk = filters.some((f) => (f.min_number ?? 0) >= 600) || [...courses].some((c) => (data.catalog.get(c)?.level ?? 0) >= 600);
  const own = data.catalog.get(req.code);
  const ownCredits = own?.credits ?? 4;
  const sections = typicalSections(data);
  const found: (Omit<ElectiveAlternative, "keepsHub"> & { named: number; sameDept: number; sections: number; gap: number })[] = [];
  for (const code of options) {
    const c = data.catalog.get(code);
    if (!c || taken.has(code) || c.abroadOnly || closed(code) || c.credits < ownCredits || (!gradOk && c.level >= 600)) continue;
    if (c.crossListings.some((x) => taken.has(x))) continue;
    const probability = data.offering(code, req.strm).probability;
    if (probability < 0.5) continue;
    if (!evalPrereq(c.prerequisites, { catalog: data.catalog, done, creditsEarned }).met) continue;
    found.push({ code, title: c.title, credits: c.credits, probability, named: courses.has(code) ? 1 : 0, sameDept: code.slice(0, 6) === req.code.slice(0, 6) ? 1 : 0, sections: sections?.get(code) ?? 0, gap: Math.abs(c.level - (own?.level ?? c.level)) });
  }
  found.sort((x, y) => y.named - x.named || x.gap - y.gap || y.sameDept - x.sameDept || y.probability - x.probability || y.sections - x.sections || x.code.localeCompare(y.code));

  // a swap keeps every requirement as met as it was: exclusions and caps ("at most one from outside the department") hold
  // a Hub unit the course also carried may move to another course: the swap says so
  const openOf = (r: AuditResult, hub: boolean) =>
    r.sets.filter((x) => (setOf.get(x.setId)?.layer === "hub") === hub).reduce((n, x) => n + x.open.reduce((m, o) => m + (o.unresolved ? 0 : o.missingCourses), 0), 0);
  const baseline = openOf(a, false);
  const hubBaseline = openOf(a, true);
  const limit = Math.min(12, req.limit ?? 6);
  const checked: ElectiveAlternative[] = [];
  for (const f of found.slice(0, limit * 4)) {
    if (checked.filter((x) => x.keepsHub).length >= limit) break;
    const swapped: Plan = { ...req.plan, terms: req.plan.terms.map((t) => ({ ...t, items: t.items.map((i) => (i.code === req.code ? { ...i, code: f.code, credits: f.credits } : i)) })) };
    const r = auditOf(swapped);
    if (openOf(r, false) > baseline) continue;
    checked.push({ code: f.code, title: f.title, credits: f.credits, probability: f.probability, keepsHub: openOf(r, true) <= hubBaseline });
  }
  const alternatives = [...checked.filter((x) => x.keepsHub), ...checked.filter((x) => !x.keepsHub)].slice(0, limit);
  return { requirement: nodeName(pick.node), program: setOf.get(pick.x.setId)?.name ?? "", alternatives };
}

export interface AbroadAlternative {
  code: string;
  title: string;
  credits: number;
  hubUnits: string[];
  /** The program lists it as required. */
  required: boolean;
  /** Requirements it counts toward with the swap made: set id, layer and the requirement's name. */
  counts: { setId: string; layer: string; requirement: string }[];
  /** Whether every requirement the plan meets stays met after the swap. */
  keeps: boolean;
}

/**
 * For a course or open slot in a term abroad: the program's other courses the student can take there
 * (not already planned, prerequisites met by then). Each is audited with the swap made and says what it
 * counts toward; ones that keep every requirement met come first, then the ones that count toward more.
 */
export function abroadAlternatives(
  data: EngineData,
  req: StudentRequest & { plan: Plan; strm: Strm; code?: string | null; limit?: number },
): { program: string; programId: string; alternatives: AbroadAlternative[] } {
  const s = check(req);
  if (!req.plan || !Array.isArray(req.plan.terms)) throw new RequestError("plan is required");
  if (typeof req.strm !== "string") throw new RequestError("strm is required");
  const { student, built, data: scoped } = studentOf(data, s);
  data = scoped;
  const term = req.plan.terms.find((t) => t.strm === req.strm);
  const pid = term?.abroadProgramId ?? student.prefs.abroadTerms.find((a) => a.strm === req.strm)?.programId;
  const program = pid ? data.abroadPrograms.get(pid) : undefined;
  if (!term || !program) return { program: "", programId: pid ?? "", alternatives: [] };
  const auditOf = (plan: Plan) =>
    audit({ catalog: data.catalog, sets: student.programs, pool: buildPool(student.history, plan, data.catalog, { useAP: student.prefs.useAP, gradStartStrm: built.accelerated?.gradStartStrm }), accelerated: built.accelerated, options: { totalCredits: built.totalCredits } });
  const base = auditOf(req.plan);
  const missing = (r: AuditResult) => r.sets.reduce((n, x) => n + x.open.reduce((m, o) => m + (o.unresolved ? 0 : o.missingCourses), 0), 0);
  const baseMissing = missing(base);
  const taken = [...student.history.map((h) => h.code), ...req.plan.terms.flatMap((t) => t.items.map((i) => i.code).filter((c): c is string => !!c))].filter((c) => c !== req.code);
  const has = (code: string) => taken.some((t) => sameCourse(code, t, data.catalog));
  const pool = buildPool(student.history, req.plan, data.catalog, { useAP: student.prefs.useAP, gradStartStrm: built.accelerated?.gradStartStrm });
  const before = pool.filter((p) => !p.strm || p.strm < req.strm);
  const done = new Set(before.map((p) => p.code));
  const creditsEarned = before.reduce((n, p) => n + p.credits, 0);
  const setOf = new Map(student.programs.map((x) => [x.id, x]));
  const nodeAt = (setId: string, path: string): RuleNode | undefined => {
    let n: RuleNode | undefined = setOf.get(setId)?.tree;
    for (const i of path.split(".").slice(1).map(Number)) n = n && "children" in n && Array.isArray(n.children) ? n.children[i] : undefined;
    return n;
  };
  // the item the swap replaces: the course, else one open slot in the term
  const at = req.code ? term.items.findIndex((i) => i.code === req.code) : term.items.findIndex((i) => !i.code);
  const found: (AbroadAlternative & { n: number })[] = [];
  for (const e of abroadEntries(program, data.catalog)) {
    const code = e.codes.find((c) => data.catalog.has(c) && !has(c) && c !== req.code);
    if (!code || e.codes.some((c) => c === req.code || has(c))) continue;
    const c = data.catalog.get(code)!;
    if (c.level >= 600 || !evalPrereq(c.prerequisites, { catalog: data.catalog, done, creditsEarned }).met) continue;
    const swapped: Plan = {
      ...req.plan,
      terms: req.plan.terms.map((t) => {
        if (t.strm !== req.strm) return t;
        const items = t.items.slice();
        const item = { code, credits: c.credits, for: [], reason: "", probability: 1 };
        if (at >= 0) items[at] = item;
        else items.push(item);
        return { ...t, items };
      }),
    };
    const r = auditOf(swapped);
    const counts = r.assignments
      .filter((x) => x.code === code && setOf.get(x.setId)?.layer !== "university")
      .map((x) => {
        const node = nodeAt(x.setId, x.path);
        return { setId: x.setId, layer: setOf.get(x.setId)?.layer ?? "", requirement: node ? nodeName(node) : "" };
      });
    found.push({ code, title: c.title, credits: c.credits, hubUnits: c.hubUnits, required: e.required, counts, keeps: missing(r) <= baseMissing, n: found.length });
  }
  found.sort((x, y) => Number(y.keeps) - Number(x.keeps) || y.counts.length - x.counts.length || Number(y.required) - Number(x.required) || x.code.localeCompare(y.code));
  return { program: program.name, programId: program.id, alternatives: found.slice(0, Math.min(24, req.limit ?? 12)).map(({ n: _n, ...a }) => a) };
}

export const MAX_OFFERING_LOOKUPS = 2000;

export function lookupOfferings(data: EngineData, req: { courses: string[]; terms?: Strm[] }): { predictions: OfferingPrediction[] } {
  if (!Array.isArray(req?.courses)) throw new RequestError("courses must be a list of course codes");
  const terms = req.terms?.length ? req.terms : (data.offeringTable?.terms.slice(0, 8) ?? []);
  if (req.courses.length * terms.length > MAX_OFFERING_LOOKUPS) throw new RequestError(`at most ${MAX_OFFERING_LOOKUPS} course-term pairs per request`);
  return { predictions: req.courses.flatMap((c) => terms.map((t) => data.offering(c, t))) };
}

/** Median sections a course runs in the fall and spring terms it ran, from the schedule history. */
const sectionsCache = new WeakMap<object, ReadonlyMap<string, number>>();
function typicalSections(data: EngineData): ReadonlyMap<string, number> | undefined {
  const h = data.history;
  if (!h) return undefined;
  let m = sectionsCache.get(h);
  if (m) return m;
  const out = new Map<string, number>();
  for (const [code, recs] of h.byCourse) {
    const n = recs.filter((r) => r.sectionCount > 0 && (r.strm.endsWith("8") || r.strm.endsWith("1"))).map((r) => r.sectionCount).sort((a, b) => a - b);
    if (n.length) out.set(code, n[Math.floor(n.length / 2)]);
  }
  sectionsCache.set(h, (m = out));
  return m;
}
