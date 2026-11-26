import {
  CATALOG, CREDITS_TO_GRADUATE, HUB, PRE, RAIL, programById, termIndex,
  type Course, type Program, type Requirement, type Term,
} from "./catalog";

export { RAIL, PRE };
export type Status = "done" | "prog" | "plan" | "left";

/** Everything about one student's plan. It lives only in this browser. */
export type PlanState = {
  rows: Record<string, string[]>;
  done: string[];
  summers: string[];
  honors: string[];
  terms: Term[];
  current: string | null;
  graduation: string;
  college: string;
  programs: string[];
  custom: Record<string, Course>;
};

export const isOpen = (k: string) => k.startsWith("ph:");
export const openArea = (k: string) => k.slice(3).split("#")[0];
export const isFreeElective = (k: string) => openArea(k) === "Free elective";
let seq = 0;
export const openSlot = (area: string) => `ph:${area}#${Date.now().toString(36)}${(seq++).toString(36)}`;

export const courseOf = (s: PlanState, code: string): Course | undefined => CATALOG[code] ?? s.custom[code];
export const termOrder = (s: PlanState) => [...s.terms.map((t) => t.name), RAIL];
export const programsIn = (s: PlanState): Program[] => s.programs.map(programById).filter((p): p is Program => !!p);
export const termInfo = (s: PlanState, name: string) => s.terms.find((t) => t.name === name);

export function termOf(s: PlanState, code: string): string | undefined {
  return termOrder(s).find((t) => s.rows[t]?.includes(code));
}

export function plannedCodes(s: PlanState): string[] {
  return termOrder(s).flatMap((t) => s.rows[t] ?? []).filter((k) => !isOpen(k));
}

export function termStatus(s: PlanState, name: string): "done" | "prog" | "plan" {
  if (termInfo(s, name)?.pre) return "done";
  if (name === RAIL || !s.current) return "plan";
  const a = termIndex(name), c = termIndex(s.current);
  return a < c ? "done" : a === c ? "prog" : "plan";
}

export function status(s: PlanState, code: string): Status {
  if (isOpen(code)) return "left";
  if (s.done.includes(code)) return "done";
  const t = termOf(s, code);
  if (!t || t === RAIL) return "left";
  return termStatus(s, t) === "prog" ? "prog" : "plan";
}

export const credits = (s: PlanState, codes: string[]) => codes.reduce((a, k) => a + (isOpen(k) ? 4 : courseOf(s, k)?.credits ?? 0), 0);

export type Load = "heavy" | "light" | null;
export function termLoad(s: PlanState, name: string, codes: string[]): Load {
  const t = termInfo(s, name);
  if (!t || t.pre || t.summer) return null;
  const n = credits(s, codes);
  return n > 18 ? "heavy" : n < 16 ? "light" : null;
}

export function lockedBy(s: PlanState, code: string): string | null {
  const c = courseOf(s, code);
  if (!c?.prereq || s.done.includes(code)) return null;
  const pt = termOf(s, c.prereq), mt = termOf(s, code), order = termOrder(s);
  if (!mt || mt === RAIL) return null;
  if (!pt || pt === RAIL) return c.prereq;
  return order.indexOf(pt) >= order.indexOf(mt) ? c.prereq : null;
}

/** Which requirements a course fills, in this student's programs. */
export function countsOf(s: PlanState, code: string): [program: string, requirement: string][] {
  const out: [string, string][] = [];
  programsIn(s).forEach((P) => P.items.forEach((it) => { if (it.options.includes(code)) out.push([P.name, it.name]); }));
  return out;
}
export const programsOf = (s: PlanState, code: string) => [...new Set(countsOf(s, code).map(([p]) => p))];
export const kindOf = (s: PlanState, program: string) => programsIn(s).find((p) => p.name === program)?.kind;

export function stats(s: PlanState) {
  let d = 0, p = 0, pl = 0, o = 0;
  s.terms.forEach((t) => (s.rows[t.name] ?? []).forEach((k) => {
    if (isOpen(k)) { o += 4; return; }
    const st = status(s, k), cr = courseOf(s, k)?.credits ?? 0;
    if (st === "done") d += cr; else if (st === "prog") p += cr; else pl += cr;
  }));
  return { d, p, pl, o, goal: CREDITS_TO_GRADUATE };
}

const RANK: Record<Status, number> = { done: 0, prog: 1, plan: 2, left: 3 };
export function slotsFor(s: PlanState, it: Requirement) {
  const chosen = it.options.filter((c) => { const t = termOf(s, c); return t && t !== RAIL; }).sort((a, b) => RANK[status(s, a)] - RANK[status(s, b)]);
  const slots: Status[] = Array.from({ length: it.need }, (_, i) => (chosen[i] ? status(s, chosen[i]) : "left"));
  return { chosen, slots };
}
export function reqStatus(slots: Status[]): Status {
  if (slots.every((x) => x === "done")) return "done";
  if (slots.includes("left")) return "left";
  if (slots.some((x) => x === "prog" || x === "done")) return "prog";
  return "plan";
}

export function programProgress(s: PlanState) {
  return programsIn(s).map((P) => {
    let need = 0, done = 0;
    P.items.forEach((it) => { need += it.need; done += slotsFor(s, it).slots.filter((x) => x === "done").length; });
    return { program: P, need, done };
  });
}

/** Requirement slots that nothing in the plan fills yet. */
export function stillToFit(s: PlanState): string[] {
  const out: string[] = [];
  programsIn(s).forEach((P) => P.items.forEach((it) => {
    const n = slotsFor(s, it).slots.filter((x) => x === "left").length;
    if (n) out.push(`${n} ${P.name} ${it.name.toLowerCase()}`);
  }));
  return out;
}

export function hubAreaCourses(s: PlanState, area: string) {
  return plannedCodes(s).filter((k) => termOf(s, k) !== RAIL && courseOf(s, k)?.hub.includes(area)).sort((a, b) => RANK[status(s, a)] - RANK[status(s, b)]);
}
export function hubProgress(s: PlanState) {
  let done = 0, total = 0;
  HUB.forEach(([, areas]) => areas.forEach(([a, n]) => {
    total += n;
    done += Math.min(n, hubAreaCourses(s, a).filter((k) => status(s, k) === "done").length);
  }));
  return { done, total };
}

export function sharedCourses(s: PlanState) {
  return plannedCodes(s).filter((k) => programsOf(s, k).length > 1);
}

/** Where a course sits inside its semester: major, then minor, then BU Hub and college, then electives. */
function groupOf(s: PlanState, code: string): number {
  if (isOpen(code)) return isFreeElective(code) ? 3 : 2;
  const kinds = programsOf(s, code).map((p) => kindOf(s, p));
  if (kinds.includes("Major")) return 0;
  if (kinds.includes("Minor")) return 1;
  return courseOf(s, code)?.hub.length ? 2 : 3;
}
const labelOf = (code: string) => (isOpen(code) ? `~${openArea(code)}` : code);

/** The fixed order of courses inside one semester, alphabetical within each group. */
export function sortTerm(s: PlanState, codes: string[]): string[] {
  return [...codes].sort((a, b) => groupOf(s, a) - groupOf(s, b) || labelOf(a).localeCompare(labelOf(b)));
}

/** Move a course to a term, before the code `before` (or at the end). */
export function moveCourse(s: PlanState, code: string, to: string, before?: string): PlanState {
  const rows: Record<string, string[]> = {};
  for (const t of Object.keys(s.rows)) rows[t] = s.rows[t].filter((k) => k !== code);
  const list = rows[to] ?? (rows[to] = []);
  const i = before ? list.indexOf(before) : -1;
  if (i >= 0) list.splice(i, 0, code); else list.push(code);
  return { ...s, rows };
}

export function addCourse(s: PlanState, code: string, to: string, replace?: string): PlanState {
  const rows: Record<string, string[]> = {};
  for (const t of Object.keys(s.rows)) rows[t] = s.rows[t].filter((k) => k !== code);
  const list = rows[to] ?? (rows[to] = []);
  const i = replace ? list.indexOf(replace) : -1;
  if (i >= 0) list.splice(i, 1, code); else list.push(code);
  return { ...s, rows, done: termStatus(s, to) === "done" ? [...new Set([...s.done, code])] : s.done };
}

export function removeCourse(s: PlanState, code: string): PlanState {
  const rows: Record<string, string[]> = {};
  for (const t of Object.keys(s.rows)) rows[t] = s.rows[t].filter((k) => k !== code);
  return { ...s, rows, done: s.done.filter((k) => k !== code) };
}
