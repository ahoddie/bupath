/* What BUPath keeps in this browser, and how it maps to the engine's request and plan shapes.
   Requirement logic stays in the engine: this file only reshapes and edits data. */
import { transferYears } from "../engine/standing";
import { academicYear, isSummer, nextTerm, parseStrm, strmOf, targetGraduationStrm, termAt, termLabel } from "../engine/terms";
import type { CourseSource, CourseStatus, Load, PlanFlag, PlanItem, PlanTerm, Strm, TermKind } from "../engine/types";
import { HUB_GROUPS, shortProgramName } from "./labels";
import type { AuditResult, Issue, Plan, ProgramSummary, RequirementsSummary, StudentInput, TranscriptResponse } from "./api";

export { termLabel, termAt, isSummer, nextTerm, parseStrm };

/* ---------- setup ---------- */

/** Honors a student can add: their college's own honors program, or honors in a major they chose (Kilachand has its own checkbox). */
export function honorsOffered(p: Pick<ProgramSummary, "kind" | "school" | "forPrograms"> | undefined, majors: string[], college: string): boolean {
  if (!p || p.kind !== "honors" || p.school === "khc") return false;
  return p.forPrograms?.length ? p.forPrograms.some((id) => majors.includes(id)) : p.school === college;
}

/** One course from the transcript or added by hand. `code` is empty while a transfer line waits for its BU match. */
export type HistoryEntry = {
  id: string;
  code: string;
  title: string;
  credits: number;
  source: CourseSource;
  status: CourseStatus;
  /** Term taken; AP, IB and transfer credit leave it out. */
  strm?: Strm;
  /** For a transfer line without a BU code: the line as the transcript printed it. */
  printed?: string;
};

export type Years = 4 | 3.5 | 3;

export type Setup = {
  entryStrm: Strm;
  years: Years;
  catalogYear: string;
  /** The degree school. For a CGS student, the school they continue into after the two-year core. */
  college: string;
  /** Starts at the College of General Studies. Optional in stored setups from before it existed. */
  cgs?: boolean;
  majors: string[];
  /** Later majors from a school other than the first major's: each is a second degree (Dual Degree Program). Optional in stored setups from before it existed. */
  dualDegree?: string[];
  minors: string[];
  special: string[];
  /** Bachelor's-to-master's program (BA/MA, BS/MS, BA/MD). Optional in stored setups from before it existed. */
  accelerated?: string;
  load: Load;
  summer: boolean;
  useAP: boolean;
  /** Terms abroad. `terms` holds each one; setups saved before it keep a single term in `strm` and `programId`. */
  abroad: { on: boolean; strm: Strm | ""; programId: string; terms?: { strm: Strm; programId: string }[] };
  /** Fall or spring terms off from BU (gap semesters). Optional in stored setups from before it existed. */
  gap?: { on: boolean; terms: Strm[] };
  history: HistoryEntry[];
  transcriptFile: string | null;
  transcriptSeen: boolean;
  /** Program names the transcript lists, to suggest in the chooser. */
  suggested: string[];
};

let seq = 0;
export const newId = (p = "h") => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function blankSetup(now: Date): Setup {
  const cur = termAt(now);
  const t = parseStrm(cur);
  // a fresh start begins with the next semester; the one underway is already running
  const entry = t.season === "spring" || t.season === "fall" ? nextTerm(cur, false) : strmOf("fall", t.year);
  return {
    entryStrm: entry, years: 4, catalogYear: catalogYearFor(entry), college: "cas", majors: [], minors: [], special: [],
    load: 4, summer: false, useAP: true, abroad: { on: false, strm: "", programId: "" }, gap: { on: false, terms: [] },
    history: [], transcriptFile: null, transcriptSeen: false, suggested: [],
  };
}

/** "2268" -> "2026-2027", the Bulletin year a term starts in. */
export const catalogYearFor = (strm: Strm) => academicYear(strm);

/** Entry terms to offer: fall and spring, four years back through next year. */
export function entryOptions(now: Date): Strm[] {
  const y = now.getFullYear(), out: Strm[] = [];
  for (let k = y - 5; k <= y + 1; k++) out.push(strmOf("spring", k), strmOf("fall", k));
  // past starts for a transcript, and incoming students through the fall after next
  return out.filter((s) => s <= strmOf("fall", y + 1));
}

/** May for a spring finish, December for a fall finish. */
export function finishLabel(strm: Strm): string {
  const t = parseStrm(strm);
  return `${t.season === "spring" ? "May" : "December"} ${t.year}`;
}
/** The target term: the years count the whole degree, so transfer standing shortens the time at BU (a junior transfer has 2 years). */
type FinishInput = Pick<Setup, "entryStrm" | "years"> & Partial<Pick<Setup, "history" | "cgs">>;
/** Years of the degree done before BU, from transfer credit (a junior transfer has 2). */
export const yearsBefore = (s: FinishInput) => transferYears({ entryStrm: s.entryStrm, cgs: s.cgs, history: s.history });
/** Years at BU: the target counts the whole degree. */
export const yearsAtBU = (s: FinishInput) => Math.max(1, s.years - yearsBefore(s));
export const finishStrm = (s: FinishInput) => targetGraduationStrm(s.entryStrm, yearsAtBU(s));

/** The earliest BU term on the transcript, so the plan starts where the student did. */
export function entryFromHistory(history: HistoryEntry[], fallback: Strm): Strm {
  let first = fallback;
  for (const e of history) {
    if (e.source !== "BU" || !e.strm) continue;
    const t = parseStrm(e.strm);
    const regular = t.season === "summer1" || t.season === "summer2" ? strmOf("fall", t.year) : e.strm;
    if (regular < first) first = regular;
  }
  return first;
}

/** Transcript lines become history entries; lines with no BU code stay for the student to match. */
export function historyFromTranscript(t: TranscriptResponse): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  const used = new Set<number>();
  for (const h of t.history) {
    const i = t.lines.findIndex((l, k) => !used.has(k) && lineCode(l) === h.code && (h.strm ? strmLabel(h.strm) === l.term : true));
    if (i >= 0) used.add(i);
    const l = i >= 0 ? t.lines[i] : undefined;
    const title = l ? (l.match.status === "matched" ? l.match.course.title : l.test ? `${l.test.name} ${l.test.subject}` : l.title) : h.code;
    out.push({ id: newId(), code: h.code, title, credits: h.credits ?? 4, source: h.source, status: h.status, strm: h.strm });
  }
  t.lines.forEach((l, k) => {
    if (used.has(k) || l.match.status === "matched") return;
    // a BU course the catalog has yet to list still counts toward the degree at its transcript credits
    if (l.match.reason === "not-in-catalog" && l.source === "BU" && l.school && l.dept && l.number) {
      const strm = strmFromLabel(l.term);
      out.push({
        id: newId(), code: `${l.school} ${l.dept} ${l.number}`, title: l.title, credits: l.units, source: "BU", strm,
        status: l.status === "completed" ? "completed" : l.status === "not_completed" ? "failed" : "in_progress",
      });
      return;
    }
    if (l.source !== "transfer" || !l.flags.includes("no-bu-code") || l.status === "not_completed") return;
    out.push({ id: newId(), code: "", title: l.title, credits: l.units, source: "transfer", status: "completed", printed: l.institution ? `${l.title} · ${l.institution}` : l.title });
  });
  return out;
}

const SEASON_WORD: Record<string, "spring" | "summer1" | "summer2" | "fall"> = { spring: "spring", fall: "fall", "summer 1": "summer1", "summer 2": "summer2", summer: "summer1" };
/** "Fall 2025" -> "2258" */
export function strmFromLabel(label: string | null | undefined): Strm | undefined {
  const m = /^(spring|fall|summer(?: [12])?)\s+(\d{4})$/i.exec(label?.trim() ?? "");
  return m ? strmOf(SEASON_WORD[m[1].toLowerCase()], Number(m[2])) : undefined;
}
const lineCode = (l: TranscriptResponse["lines"][number]) =>
  l.match.status === "matched" ? l.match.course.code : l.school && l.dept && l.number ? `${l.school} ${l.dept} ${l.number}` : `${l.test?.name ?? "AP"} ${l.test?.subject ?? l.title}`;
const strmLabel = (s: Strm) => termLabel(s);

/** The student as the engine takes it. */
export function toStudent(s: Setup): StudentInput {
  return {
    entryStrm: s.entryStrm,
    // a transfer course with no BU equivalent yet still counts as elective credit
    history: s.history
      .filter((e) => e.code || e.source === "transfer")
      .map((e) => ({ code: historyCode(e), source: e.source, status: e.status, strm: e.strm, credits: e.credits })),
    prefs: {
      load: s.load, summer: s.summer, useAP: s.useAP, graduationTargetYears: s.years, mustTake: [], locked: [],
      abroadTerms: s.abroad.on ? abroadTermsOf(s).filter((t) => t.programId) : [],
    },
    leaves: s.gap?.on ? [...s.gap.terms].sort() : [],
    selection: {
      catalogYear: s.catalogYear, college: s.college, ...(s.cgs ? { cgs: true } : {}),
      majors: s.majors.map((programId, i) => (i ? { programId, mode: s.dualDegree?.includes(programId) ? ("dual_degree" as const) : ("double_major" as const) } : { programId })),
      minors: s.minors, special: s.special,
      // the graduate year starts the term after the last undergraduate semester
      ...(s.accelerated ? { accelerated: { programId: s.accelerated, gradStartStrm: nextTerm(finishStrm(s), false) } } : {}),
    },
  };
}

/* ---------- plan ---------- */

export type UiItem = PlanItem & { id: string; movedFrom?: Strm | "rail"; addedByStudent?: boolean; noPrediction?: boolean };
export type UiTerm = Omit<PlanTerm, "items"> & { items: UiItem[] };

export type PlanState = {
  terms: UiTerm[];
  /** Courses taken out of every term, waiting to be placed again. */
  rail: UiItem[];
  flags: PlanFlag[];
  targetGraduationStrm: Strm;
  requirements: RequirementsSummary;
  /** Bumped on every edit. */
  rev: number;
  issues: Issue[];
  audit: AuditResult | null;
  /** `checkKey` of the plan and student the issues and audit were computed for. */
  checkedKey: string;
  builtAt: string;
};

/** Changes whenever the plan is edited or the student's setup changes. */
/** Bumped when the engine's checks change, so stored plans are checked again. */
const CHECK_VERSION = 4;
export const checkKey = (p: Pick<PlanState, "rev">, student: StudentInput) => `v${CHECK_VERSION}|${p.rev}|${JSON.stringify(student)}`;

const withIds = (items: PlanItem[]): UiItem[] => items.map((it) => ({ ...it, id: newId("p") }));

export function fromEngine(r: { requirements: RequirementsSummary; plan: Plan; audit: AuditResult; issues: Issue[] }, student: StudentInput): PlanState {
  return {
    terms: r.plan.terms.map((t) => ({ ...t, items: withIds(t.items) })),
    rail: unfitted(r, new Set(r.plan.terms.flatMap((t) => t.items.map((i) => i.code).filter((c): c is string => !!c)))), flags: r.plan.flags, targetGraduationStrm: r.plan.targetGraduationStrm, requirements: r.requirements,
    rev: 0, issues: r.issues, audit: r.audit, checkedKey: checkKey({ rev: 0 }, student), builtAt: new Date().toISOString(),
  };
}

/** One open card per course a requirement still needs, waiting in "To place" for a term. */
function unfitted(r: { audit: AuditResult; issues: Issue[] }, planned: ReadonlySet<string> = new Set()): UiItem[] {
  const slots = new Map(r.audit.sets.flatMap((s) => s.open.map((o) => [`${o.setId}|${o.path}`, o] as const)));
  const out: UiItem[] = [];
  for (const i of r.issues) {
    const review = i.code === "REQUIREMENT_NEEDS_REVIEW";
    if ((i.code !== "REQUIREMENT_UNPLANNED" && !review) || !i.setId || i.path === undefined) continue;
    const o = slots.get(`${i.setId}|${i.path}`);
    if (!o || o.missingCourses <= 0) continue;
    // a slot that names one course already in a term is a counting question, not a course to place
    if (o.namedOptions.length === 1 && !o.filters.length && planned.has(o.namedOptions[0])) continue;
    const each = Math.max(1, Math.round(o.missingCredits / o.missingCourses));
    const label = review ? `To confirm with an advisor: ${o.label}` : o.label;
    for (let n = 0; n < o.missingCourses; n++)
      out.push({ id: newId("p"), code: null, placeholder: label, credits: each, for: [{ setId: o.setId, path: o.path }], reason: i.reason });
  }
  return out;
}

/** Last bachelor's term with anything in it. */
export function graduationOf(p: Pick<PlanState, "terms">): Strm | null {
  let last: Strm | null = null;
  for (const t of p.terms) if (t.kind !== "graduate" && t.items.length && (!last || t.strm > last)) last = t.strm;
  return last;
}

/** The plan as the engine reads it (the "To place" list is left out, as it is not in any term). */
export function toEnginePlan(p: PlanState): Plan {
  return {
    terms: p.terms.map(({ items, ...t }) => ({ ...t, items: items.map(({ id: _id, movedFrom: _m, addedByStudent: _a, noPrediction: _n, ...it }) => it) })),
    flags: p.flags, graduationStrm: graduationOf(p), targetGraduationStrm: p.targetGraduationStrm,
  };
}

export type Where = Strm | "rail";

export function findItem(p: PlanState, id: string): { item: UiItem; where: Where } | null {
  for (const t of p.terms) { const item = t.items.find((x) => x.id === id); if (item) return { item, where: t.strm }; }
  const item = p.rail.find((x) => x.id === id);
  return item ? { item, where: "rail" } : null;
}

function without(p: PlanState, id: string): PlanState {
  return { ...p, terms: p.terms.map((t) => ({ ...t, items: t.items.filter((x) => x.id !== id) })), rail: p.rail.filter((x) => x.id !== id) };
}
function put(p: PlanState, item: UiItem, to: Where, at?: number): PlanState {
  if (to === "rail") return { ...p, rail: [...p.rail, item] };
  return {
    ...p,
    terms: p.terms.map((t) => {
      if (t.strm !== to) return t;
      const items = [...t.items];
      if (at === undefined || at < 0) items.push(item); else items.splice(at, 0, item);
      return { ...t, items };
    }),
  };
}
const bump = (p: PlanState): PlanState => ({ ...p, rev: p.rev + 1 });

export function moveItem(p: PlanState, id: string, to: Where): PlanState {
  const f = findItem(p, id);
  if (!f || f.where === to) return p;
  const moved: UiItem = { ...f.item, movedFrom: f.item.movedFrom ?? f.where, probability: undefined, noPrediction: false };
  return bump(put(without(p, id), moved, to));
}

export function removeItem(p: PlanState, id: string): PlanState {
  return bump(without(p, id));
}

/** Put a catalog course in a term, in place of `replace` (an open slot) when given. */
export function addCourse(p: PlanState, c: { code: string; credits: number; title?: string }, to: Where, replace?: string): PlanState {
  const existing = plannedItems(p).find((x) => x.item.code === c.code);
  let next = existing ? without(p, existing.item.id) : p;
  let at: number | undefined;
  let forReq: UiItem["for"] = existing?.item.for ?? [];
  let confirmed = existing?.item.confirmed;
  if (replace) {
    const f = findItem(next, replace);
    if (f && f.where !== "rail") at = next.terms.find((t) => t.strm === f.where)!.items.findIndex((x) => x.id === replace);
    if (f && !existing) forReq = f.item.for;
    // a course chosen for a requirement to confirm with an advisor counts toward it
    if (f && ADVISOR.test(f.item.placeholder ?? "")) { forReq = f.item.for; confirmed = true; }
    next = without(next, replace);
  }
  const item: UiItem = {
    id: existing?.item.id ?? newId("p"), code: c.code, credits: c.credits, for: forReq, ...(confirmed ? { confirmed } : {}),
    reason: existing?.item.reason ?? (replace ? `You chose ${c.code} for this slot` : `You added ${c.code}`),
    addedByStudent: !existing || existing.item.addedByStudent, movedFrom: existing ? existing.item.movedFrom ?? existing.where : undefined,
  };
  return bump(put(next, item, to, at));
}

const ADVISOR = /^To confirm with an advisor: /;

/** The student marks (or unmarks) a course as confirmed with an advisor for the requirements it is placed for. */
export function setConfirmed(p: PlanState, id: string, confirmed: boolean): PlanState {
  const f = findItem(p, id);
  if (!f || !f.item.code) return p;
  const item: UiItem = { ...f.item, confirmed };
  if (!confirmed) delete item.confirmed;
  const swap = (xs: UiItem[]) => xs.map((x) => (x.id === id ? item : x));
  return bump({ ...p, terms: p.terms.map((t) => ({ ...t, items: swap(t.items) })), rail: swap(p.rail) });
}

/** Requirements in `for` that the audit cannot check on its own. */
export function advisorSlots(p: PlanState, item: UiItem): UiItem["for"] {
  const nodes = new Map<string, boolean>();
  const walk = (setId: string, n: { path: string; status: string; children?: unknown[] }) => {
    nodes.set(`${setId}|${n.path}`, n.status === "unresolved" || /^Confirmed with an advisor/.test((n as { reason?: string }).reason ?? ""));
    (n.children as typeof n[] | undefined)?.forEach((c) => walk(setId, c));
  };
  for (const s of p.audit?.sets ?? []) walk(s.setId, s.root as never);
  return item.for.filter((f) => nodes.get(`${f.setId}|${f.path}`));
}

export function addOpenSlot(p: PlanState, to: Strm, placeholder = "Free elective"): PlanState {
  return bump(put(p, { id: newId("p"), code: null, placeholder, credits: 4, for: [], reason: "Room for a course of your choice", addedByStudent: true }, to));
}

/** Adds an empty summer or extra term so courses can be dragged into it. */
export function addTerm(p: PlanState, strm: Strm): PlanState {
  if (p.terms.some((t) => t.strm === strm)) return p;
  const kind: TermKind = isSummer(strm) ? "summer" : "extra";
  const terms = [...p.terms, { strm, label: termLabel(strm), kind, items: [] as UiItem[] }].sort((a, b) => a.strm.localeCompare(b.strm));
  return bump({ ...p, terms });
}

export function plannedItems(p: PlanState): { item: UiItem; where: Where }[] {
  return [...p.terms.flatMap((t) => t.items.map((item) => ({ item, where: t.strm as Where }))), ...p.rail.map((item) => ({ item, where: "rail" as Where }))];
}

/** Fill in offering probabilities the engine returned for moved or added courses. */
export function withProbabilities(p: PlanState, preds: { course: string; strm: Strm; probability: number }[]): PlanState {
  if (!preds.length) return p;
  const key = (c: string, s: Strm) => `${c}|${s}`;
  const m = new Map(preds.map((x) => [key(x.course, x.strm), x.probability]));
  return {
    ...p,
    terms: p.terms.map((t) => ({ ...t, items: t.items.map((it) => (it.code && it.probability == null && m.has(key(it.code, t.strm)) ? { ...it, probability: m.get(key(it.code, t.strm)) } : it)) })),
  };
}

/* ---------- view helpers ---------- */

export type Status = "done" | "prog" | "plan" | "left" | "miss";

export type ViewTerm = {
  strm: Strm;
  label: string;
  kind: TermKind | "history";
  /** Year of study, 1 = the entry year. Summer closes the year. */
  year: number;
  history: HistoryEntry[];
  plan?: UiTerm;
};

/** Year of study; `before` is the years transfer credit stands for, so a junior transfer starts in year 3. */
export function yearOfStudy(entry: Strm, strm: Strm, before = 0): number {
  return Number(academicYear(strm).slice(0, 4)) - Number(academicYear(entry).slice(0, 4)) + 1 + before;
}

export function yearSpan(entry: Strm, year: number, before = 0): string {
  const y0 = Number(academicYear(entry).slice(0, 4)) + year - 1 - before;
  return `${y0}–${String((y0 + 1) % 100).padStart(2, "0")}`;
}

/** History terms and planned terms together, in order. */
export function viewTerms(setup: Setup, plan: PlanState): ViewTerm[] {
  const by = new Map<Strm, ViewTerm>();
  const get = (strm: Strm) => {
    let t = by.get(strm);
    if (!t) by.set(strm, (t = { strm, label: termLabel(strm), kind: "history", year: yearOfStudy(setup.entryStrm, strm, yearsBefore(setup)), history: [] }));
    return t;
  };
  for (const e of setup.history) if (e.strm && e.code) get(e.strm).history.push(e);
  for (const pt of plan.terms) { const t = get(pt.strm); t.plan = pt; t.kind = pt.kind; }
  return [...by.values()].sort((a, b) => a.strm.localeCompare(b.strm));
}

/** Counts toward the degree: a course with a code, or a transfer course still waiting for its BU match (elective credit). */
export const creditCounts = (e: HistoryEntry) => (!!e.code || e.source === "transfer") && e.status !== "failed" && e.status !== "withdrawn";

/** Every term abroad in a setup, in order, whichever way it was saved. */
export const abroadTermsOf = (s: Pick<Setup, "abroad">): { strm: Strm; programId: string }[] =>
  [...(s.abroad.terms ?? (s.abroad.strm ? [{ strm: s.abroad.strm, programId: s.abroad.programId }] : []))].sort((a, b) => a.strm.localeCompare(b.strm));

/** Where credit from before BU came from. */
export const BEFORE_SOURCES: { value: CourseSource; label: string }[] = [
  { value: "AP", label: "AP exam" },
  { value: "IB", label: "IB exam" },
  { value: "transfer", label: "Transfer course" },
];

/** BU courses an AP exam can stand for, from BU's Advanced Credit Guide 2026-2027. */
export const AP_COURSES: readonly string[] = [
  "CAS BI 105", "CAS BI 107", "CAS BI 108", "CAS CH 131", "CAS CL 212", "CAS CS 101", "CAS CS 111",
  "CAS EC 101", "CAS EC 102", "CAS EE 100", "CAS EN 100", "CAS LC 212", "CAS LC 311", "CAS LF 212",
  "CAS LG 212", "CAS LI 212", "CAS LJ 212", "CAS LJ 303", "CAS LS 212", "CAS LS 307", "CAS MA 115",
  "CAS MA 123", "CAS MA 124", "CAS MT 105", "CAS PO 111", "CAS PO 151", "CAS PS 101", "CAS PY 105",
  "CAS PY 106", "CAS PY 211", "CAS PY 212", "CAS PY 251", "CAS PY 252", "CDS DS 100",
];

/** BU courses an IB exam can stand for, from BU's International Baccalaureate Guide 2024-2025. */
export const IB_COURSES: readonly string[] = [
  "CAS AH 111", "CAS AH 112", "CAS AN 101", "CAS BI 105", "CAS BI 107", "CAS BI 108", "CAS CH 101",
  "CAS CH 102", "CAS CL 211", "CAS CL 212", "CAS CL 261", "CAS CL 262", "CAS CS 111", "CAS CS 112",
  "CAS EC 101", "CAS EC 102", "CAS EE 101", "CAS EE 201", "CAS EN 121", "CAS HI 152", "CAS HI 176",
  "CAS HI 217", "CAS HI 218", "CAS LC 211", "CAS LC 212", "CAS LF 211", "CAS LF 212", "CAS LG 211",
  "CAS LG 212", "CAS LI 211", "CAS LI 212", "CAS LJ 211", "CAS LJ 212", "CAS LK 211", "CAS LK 212",
  "CAS LP 211", "CAS LP 212", "CAS LR 211", "CAS LR 212", "CAS LS 211", "CAS LS 212", "CAS LY 211",
  "CAS LY 212", "CAS MA 115", "CAS MA 123", "CAS MA 124", "CAS PH 100", "CAS PO 171", "CAS PS 101",
  "CAS PY 105", "CAS PY 106", "CGS HU 103", "CGS HU 201", "CGS NS 201", "CGS NS 202",
];


export const beforeBU = (setup: Setup) => setup.history.filter((e) => !e.strm && (e.code || e.source === "transfer"));

/** The code the engine knows an entry by: a transfer course with no BU match yet counts as elective credit under its printed name. */
export const historyCode = (e: Pick<HistoryEntry, "code" | "printed" | "title">) => e.code || `Transfer: ${e.printed ?? e.title}`;

export function historyStatus(e: HistoryEntry): Status {
  return e.status === "completed" ? "done" : e.status === "in_progress" ? "prog" : "miss";
}

export function historyStatusText(e: HistoryEntry, now: Strm): string {
  if (e.status === "completed") return e.source === "BU" || e.source === "abroad" ? "Taken" : e.source === "transfer" ? "Transfer credit" : `${e.source} credit`;
  if (e.status === "in_progress") return e.strm && e.strm > now ? "Registered" : "In progress";
  return e.status === "withdrawn" ? "Withdrawn" : "Not completed";
}

export const itemCredits = (items: { credits: number }[]) => items.reduce((a, x) => a + (x.credits || 0), 0);
export const historyCredits = (h: HistoryEntry[]) => h.filter((e) => e.status === "completed" || e.status === "in_progress").reduce((a, e) => a + e.credits, 0);

/* ---------- issues ---------- */

export type Severity = "error" | "warning" | "info";
export const SEVERITY_RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** Issues for one term: those with its strm. */
export const termIssues = (issues: Issue[], strm: Strm) => issues.filter((i) => i.strm === strm);

/** Issues naming a course in a term (or anywhere, when the issue has no term). */
export const courseIssues = (issues: Issue[], code: string, strm?: Strm) =>
  issues.filter((i) => i.courses.includes(code) && (!i.strm || !strm || i.strm === strm));

export function worst(issues: { severity: Severity }[]): Severity | null {
  let w: Severity | null = null;
  for (const i of issues) if (!w || SEVERITY_RANK[i.severity] < SEVERITY_RANK[w]) w = i.severity;
  return w;
}

/* ---------- audit lookups ---------- */

type NodeResult = AuditResult["sets"][number]["root"];

export function setName(plan: PlanState | null, setId: string): string {
  return plan?.requirements.sources.find((s) => s.setId === setId)?.name ?? plan?.audit?.sets.find((s) => s.setId === setId)?.name ?? setId.split("@")[0];
}

export function findNode(root: NodeResult, path: string): NodeResult | null {
  if (root.path === path) return root;
  for (const c of root.children ?? []) {
    if (path === c.path || path.startsWith(c.path + ".")) return findNode(c, path);
  }
  return null;
}

/** The labelled requirement a path sits in, nearest first: "Principal Courses", not a bare course code. */
export function requirementLabel(audit: AuditResult | null, setId: string, path: string): string | null {
  const set = audit?.sets.find((s) => s.setId === setId);
  if (!set) return null;
  const chain: NodeResult[] = [];
  let n: NodeResult | undefined = set.root;
  while (n) {
    chain.push(n);
    n = (n.children ?? []).find((c) => path === c.path || path.startsWith(c.path + "."));
  }
  const leaf = chain[chain.length - 1];
  if (set.layer === "hub" || chain.length <= 2) return leaf?.label ?? null;
  return chain[chain.length - 2].label;
}

/** Where the audit counts a course: set and requirement for each assignment. */
export function countsToward(audit: AuditResult | null, code: string): { setId: string; layer: string; set: string; requirement: string | null }[] {
  if (!audit) return [];
  return audit.assignments
    .filter((a) => a.code === code)
    .map((a) => {
      const s = audit.sets.find((x) => x.setId === a.setId);
      return { setId: a.setId, layer: s?.layer ?? "", set: s?.name ?? a.setId, requirement: requirementLabel(audit, a.setId, a.path) };
    });
}

/** Consuming programs (majors, minors, honors) a course counts toward: for the "counts twice" link. */
export function programsCounting(audit: AuditResult | null, code: string): string[] {
  return [...new Set(countsToward(audit, code).filter((c) => c.layer === "major" || c.layer === "minor" || c.layer === "special").map((c) => c.setId))];
}

export const pct = (p: number | undefined) => (p == null ? null : `${Math.round(p * 100)}%`);

/**
 * A link to the Courses page filtered to what a missing requirement accepts:
 * its BU Hub area, its department and level, or the courses it names.
 */
export function coursesLinkFor(audit: AuditResult | null, issue: { setId?: string; path?: string }): string | null {
  const set = audit?.sets.find((s) => s.setId === issue.setId);
  const slot = set?.open.find((o) => o.path === issue.path);
  if (!set || !slot || slot.unresolved) return null;
  const p = new URLSearchParams();
  p.set("for", set.layer === "hub" ? slot.label : `${set.layer === "college" ? set.name.split(":")[0] : shortProgramName(set.name)}: ${requirementLabel(audit, set.setId, slot.path) ?? slot.label}`);
  const fs = slot.filters;
  const only = fs.length === 1 && !slot.namedOptions.length ? fs[0] : null;
  const keys = only ? Object.keys(only).filter((k) => (only as Record<string, unknown>)[k] != null) : [];
  const lo = only?.min_number, hi = only?.max_number;
  const bucket = lo ? (hi ? (Math.floor(lo / 100) === Math.floor(hi / 100) ? lo : null) : lo >= 500 ? 500 : null) : undefined;
  if (only && keys.every((k) => ["hub", "school", "dept", "min_number", "max_number"].includes(k)) && bucket !== null && (only.hub || only.school)) {
    /* filters the Courses page shows as its own menus */
    if (only.hub) p.set("hub", only.hub);
    if (only.school && only.dept) p.set("dept", `${only.school} ${only.dept}`);
    else if (only.school) p.set("school", only.school);
    if (bucket) p.set("level", String(Math.min(500, Math.floor(bucket / 100) * 100)));
  } else if (slot.namedOptions.length || fs.length) {
    p.set("need", JSON.stringify({ codes: slot.namedOptions.slice(0, 200), filters: fs }));
  } else return null;
  return `/courses?${p.toString()}`;
}
