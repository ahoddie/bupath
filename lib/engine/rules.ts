/**
 * Rule-tree helpers shared by the audit, the planner and the validator:
 * course matching, pattern filters, and plain boolean evaluation of
 * prerequisite and corequisite trees.
 */
import type { Catalog, Course, PatternFilter, RuleNode } from "./types";
import { BU_RULES } from "./types";

export interface ParsedCode {
  school: string;
  dept: string;
  number: string;
  numeric: number;
}

const parsedMemo = new Map<string, Readonly<ParsedCode> | null>();
export function parseCode(code: string): Readonly<ParsedCode> | null {
  let p = parsedMemo.get(code);
  if (p !== undefined) return p;
  const m = /^([A-Z]{2,4})\s+([A-Z]{2})\s+(\d{3})([A-Z]?)$/.exec(code.trim());
  p = m ? Object.freeze({ school: m[1], dept: m[2], number: m[3] + m[4], numeric: Number(m[3]) }) : null;
  parsedMemo.set(code, p);
  return p;
}

/** Credits for a course, falling back to the standard 4 when the catalog does not know it. */
export function creditsOf(code: string, catalog: Catalog, override?: number): number {
  if (override != null) return override;
  return catalog.get(code)?.credits ?? BU_RULES.creditsPerCourse;
}

/** True when `taken` counts as `wanted`: same code, or cross-listed either way. */
/** School prefixes BU renamed: Wheelock courses moved from SED to WED in 2024, with the same department and number. */
const RENAMED: Record<string, string> = { SED: "WED", WED: "SED" };

/** The same course under the school's other prefix (SED ED 410 for WED ED 410), if the school was renamed. */
export function renamedCode(code: string): string | null {
  if (code[3] !== " ") return null;
  const to = RENAMED[code.slice(0, 3)];
  return to ? `${to}${code.slice(3)}` : null;
}

export function sameCourse(wanted: string, taken: string, catalog: Catalog): boolean {
  if (wanted === taken || renamedCode(wanted) === taken) return true;
  const a = catalog.get(wanted);
  if (a?.crossListings.includes(taken)) return true;
  const b = catalog.get(taken);
  return !!b?.crossListings.includes(wanted);
}

/** True when the filter cannot be evaluated by the engine (free text from an unparsed Bulletin line). */
export function isUnresolvedFilter(f: PatternFilter): boolean {
  return f.free_text != null && f.free_text !== "";
}

/** Does the course match the pattern filter? Unresolved (free-text) filters match nothing. */
export function matchesFilter(code: string, f: PatternFilter, catalog: Catalog): boolean {
  if (isUnresolvedFilter(f)) return false;
  const p = parseCode(code);
  if (!p) return false;
  const c: Course | undefined = catalog.get(code);
  if (f.exclude?.some((x) => sameCourse(x, code, catalog))) return false;
  if (f.school && f.school !== p.school) return false;
  if (f.exclude_schools?.includes(p.school)) return false;
  if (f.schools?.length && !f.schools.includes(p.school)) return false;
  if (f.dept && f.dept !== p.dept) return false;
  if (f.depts && !f.depts.includes(p.dept)) return false;
  if (f.min_number != null && p.numeric < f.min_number) return false;
  if (f.max_number != null && p.numeric > f.max_number) return false;
  if (f.hub && !(c?.hubUnits ?? []).includes(f.hub)) return false;
  if (f.in_language && c && !taughtInLanguage(c)) return false;
  if (f.attribute) {
    const [type, value] = f.attribute.split(":");
    const attrs = c?.attributes ?? [];
    const ok = attrs.some(
      (a) => a.type === type && (value === undefined || String(a.value).toLowerCase() === value.toLowerCase()),
    );
    if (!ok) return false;
  }
  return true;
}

/**
 * Whether a language department's course is taught in the language: its title says nothing of English or
 * translation, and it builds on the language (a prerequisite in the same department, a level, placement or
 * proficiency), or names the language skill in its title. A literature course whose only prerequisite is a
 * writing seminar (CAS LF 459) is taught in English; directed study needs the department's consent.
 */
export function taughtInLanguage(c: Course): boolean {
  if (/\b(in (english )?translation|taught in english|in english)\b/i.test(c.title)) return false;
  if (/\b(language|translation|speakers)\b/i.test(c.title)) return true;
  const sameDept = [...coursesNamedIn(c.prerequisites)].some((x) => parseCode(x)?.dept === c.dept && parseCode(x)?.school === c.schoolPrefix);
  if (sameDept) return true;
  const raw = c.prerequisitesRaw ?? "";
  if (!raw.trim() && !c.prerequisites) return true;
  return new RegExp(`\\b(${c.schoolPrefix}\\s?)?${c.dept}\\b|${c.schoolPrefix}${c.dept}\\d|\\d00-level|semester|placement|proficien|equivalent|native|heritage`, "i").test(raw);
}

function coursesNamedIn(t: RuleNode | null, out = new Set<string>()): Set<string> {
  if (!t) return out;
  if (t.type === "course") out.add(t.course);
  if ("children" in t && Array.isArray(t.children)) for (const k of t.children) coursesNamedIn(k, out);
  return out;
}

/** Plain-language description of a filter, for reasons. */
export function describeFilter(f: PatternFilter): string {
  if (isUnresolvedFilter(f)) return f.free_text!;
  const parts: string[] = [];
  const dept = f.dept ?? (f.depts ? f.depts.join("/") : "");
  const school = f.school ?? (f.schools?.length ? f.schools.join("/") : "");
  if (school || dept) parts.push(`${school} ${dept}`.trim());
  if (f.min_number != null && f.max_number != null) parts.push(`numbered ${f.min_number}–${f.max_number}`);
  else if (f.min_number != null) parts.push(`at the ${f.min_number} level or above`);
  else if (f.max_number != null) parts.push(`numbered up to ${f.max_number}`);
  if (f.hub) parts.push(`carrying HUB ${f.hub}`);
  if (f.attribute) parts.push(`with attribute ${f.attribute}`);
  if (f.in_language) parts.push("taught in the language");
  if (f.exclude_schools?.length) parts.push(`outside ${f.exclude_schools.join(", ")}`);
  if (f.exclude?.length) parts.push(`except ${f.exclude.join(", ")}`);
  return parts.length ? `any course ${parts.join(", ")}` : "any course";
}

/** Short name for a node, for reasons. */
export function nodeName(node: RuleNode): string {
  if (node.label) return node.label;
  switch (node.type) {
    case "course":
      return node.course;
    case "pattern":
      return describeFilter(node.filter);
    case "credits_from":
      return `${node.credits} credits`;
    case "n_of":
      return `${node.n ?? node.children.length} of ${node.children.length}`;
    case "one_of":
      return `one of ${node.children.length}`;
    case "max_from":
      return `at most ${node.max}`;
    case "condition":
      return `${node.condition}${node.value != null ? `: ${String(node.value)}` : ""}`;
    default:
      return node.type;
  }
}

export function childrenOf(node: RuleNode): RuleNode[] {
  return "children" in node && Array.isArray(node.children) ? node.children : [];
}

/** Every course code named anywhere in a tree. */
export function coursesNamed(node: RuleNode | null | undefined, out = new Set<string>()): Set<string> {
  if (!node) return out;
  if (node.type === "course") out.add(node.course);
  for (const ch of childrenOf(node)) coursesNamed(ch, out);
  return out;
}

// ---------------------------------------------------------------- boolean evaluation

/** Class standing by credits earned (BU: sophomore 32, junior 64, senior 96). */
export function standingFromCredits(credits: number): "freshman" | "sophomore" | "junior" | "senior" {
  if (credits >= 96) return "senior";
  if (credits >= 64) return "junior";
  if (credits >= 32) return "sophomore";
  return "freshman";
}

const STANDING_RANK = { freshman: 0, sophomore: 1, junior: 2, senior: 3 } as const;

export interface PrereqContext {
  catalog: Catalog;
  /** Courses that count as done before the term in question. */
  done: ReadonlySet<string>;
  /** Credits earned before the term, for standing conditions. */
  creditsEarned: number;
}

export interface PrereqResult {
  met: boolean;
  /** Conditions the engine cannot check (consent, placement, unparsed text): assumed met and listed here. */
  assumed: string[];
  /** Plain-language list of what is missing. */
  missing: string[];
}

function standingWanted(value: unknown): keyof typeof STANDING_RANK | null {
  const s = String(value ?? "").toLowerCase();
  // "junior or senior standing": the lowest listed standing is enough
  if (/first-year|freshman/.test(s)) return "freshman";
  for (const k of ["sophomore", "junior", "senior"] as const) if (s.includes(k)) return k;
  return null;
}

/**
 * BU's advanced and intensive general chemistry sequences cover the standard one, and for CGS students
 * CGS RH 104 is the first-year writing seminar and CGS RH 103 the writing and research seminar (the CGS pathway pages).
 * Economics' theory sequence covers its analysis sequence (EC 405: "EC 201 (or EC 221), EC 202 (or EC 222),
 * and EC 204 (or EC 224)"), and honors linear algebra covers linear algebra.
 */
const FYW_CGS = ["CGS RH 104", "CGS RH 104E"];
const STRONGER: Record<string, string[]> = {
  "CAS CH 101": ["CAS CH 109", "CAS CH 111"],
  "CAS CH 102": ["CAS CH 110", "CAS CH 112"],
  "CAS EC 201": ["CAS EC 221"],
  "CAS EC 202": ["CAS EC 222"],
  "CAS EC 203": ["CAS EC 223"],
  "CAS EC 204": ["CAS EC 224"],
  "CAS MA 242": ["CAS MA 442"],
  "CAS WR 100": FYW_CGS,
  "CAS WR 120": FYW_CGS,
  "CAS WR 150": ["CGS RH 103"],
  "CAS WR 151": ["CGS RH 103"],
  "CAS WR 152": ["CGS RH 103"],
  "CAS WR 153": ["CGS RH 103"],
};

/** Whether `code` meets a prerequisite of `named` by being the stronger course (CH 109 for CH 101). */
export const covers = (code: string, named: string): boolean => (STRONGER[named] ?? []).includes(code);

/**
 * The requisite without the courses BU's course list lacks (an old code, a course since dropped):
 * "X or Y" with X gone asks for Y, and a requisite of gone courses only is met.
 */
const listedMemo = new WeakMap<object, WeakMap<object, RuleNode | null>>();
export function listedOnly(node: RuleNode | null | undefined, catalog: Catalog): RuleNode | null {
  if (!node) return null;
  let memo = listedMemo.get(catalog);
  if (!memo) listedMemo.set(catalog, (memo = new WeakMap()));
  if (memo.has(node)) return memo.get(node)!;
  const known = (code: string) => catalog.has(code) || (!!renamedCode(code) && catalog.has(renamedCode(code)!)) || code.startsWith("CGS ");
  const go = (n: RuleNode): RuleNode | null => {
    if (n.type === "course") return known(n.course) ? n : null;
    if (!("children" in n) || !Array.isArray(n.children)) return n;
    const kids = n.children.map(go).filter((c): c is RuleNode => c !== null);
    // a child that lost an unlisted course comes back as a new node, so the parent changes with it
    if (kids.length === n.children.length && kids.every((c, i) => c === n.children[i])) return n;
    if (!kids.length) return null;
    if (n.type === "all_of" || n.type === "one_of") return kids.length === 1 ? kids[0] : { ...n, children: kids };
    if (n.type === "n_of") return { ...n, n: Math.min(n.n ?? kids.length, kids.length), children: kids } as RuleNode;
    return { ...n, children: kids } as RuleNode;
  };
  // a catalog with no courses yet (a test, a first load) keeps every requisite
  const out = catalog.size ? go(node) : node;
  memo.set(node, out);
  return out;
}

/** For each code, the courses whose cross-listings name it (rebuilt when the catalog grows, as a test's does). */
const listedAsMemo = new WeakMap<Catalog, { size: number; by: Map<string, string[]> }>();
function listedAs(catalog: Catalog): Map<string, string[]> {
  const hit = listedAsMemo.get(catalog);
  if (hit && hit.size === catalog.size) return hit.by;
  const by = new Map<string, string[]>();
  for (const [code, c] of catalog) for (const x of c.crossListings) by.set(x, [...(by.get(x) ?? []), code]);
  listedAsMemo.set(catalog, { size: catalog.size, by });
  return by;
}

/** Evaluate a prerequisite or corequisite tree against a set of finished courses. */
export function evalPrereq(node: RuleNode | null | undefined, ctx: PrereqContext): PrereqResult {
  node = listedOnly(node, ctx.catalog);
  if (!node) return { met: true, assumed: [], missing: [] };
  const has = (code: string) => {
    if (ctx.done.has(code)) return true;
    // a CGS London section (CGS RH 104E) meets a requisite that names the Boston code
    if (code.startsWith("CGS ") && ctx.done.has(`${code}E`)) return true;
    // the same course renamed or cross-listed either way (sameCourse), looked up rather than walked
    const re = renamedCode(code);
    if (re && ctx.done.has(re)) return true;
    if (ctx.catalog.get(code)?.crossListings.some((x) => ctx.done.has(x))) return true;
    if (listedAs(ctx.catalog).get(code)?.some((x) => ctx.done.has(x))) return true;
    // the advanced or intensive version of a course ("CH 102 or equivalent": CH 110 or CH 112)
    return (STRONGER[code] ?? []).some((x) => ctx.done.has(x));
  };
  const go = (n: RuleNode): PrereqResult => {
    switch (n.type) {
      case "course":
        return has(n.course) ? ok() : fail(n.course);
      case "condition": {
        if (n.condition === "standing") {
          const want = standingWanted(n.value);
          if (want) {
            const have = standingFromCredits(ctx.creditsEarned);
            return STANDING_RANK[have] >= STANDING_RANK[want] ? ok() : fail(`${want} standing`);
          }
        }
        return { met: true, assumed: [nodeName(n)], missing: [] };
      }
      case "pattern": {
        if (isUnresolvedFilter(n.filter)) return { met: true, assumed: [n.filter.free_text!], missing: [] };
        const matches = [...ctx.done].filter((d) => matchesFilter(d, n.filter, ctx.catalog));
        if (n.credits != null) {
          const cr = matches.reduce((s, d) => s + creditsOf(d, ctx.catalog), 0);
          return cr >= n.credits ? ok() : fail(`${n.credits} credits of ${describeFilter(n.filter)}`);
        }
        return matches.length >= (n.count ?? 1) ? ok() : fail(describeFilter(n.filter));
      }
      case "all_of":
      case "exclusion":
      case "max_from": {
        if (n.type !== "all_of") return ok();
        return combine(n.children.map(go), n.children.length);
      }
      case "one_of":
        return combine(n.children.map(go), Math.min(1, n.children.length));
      case "n_of":
        return combine(n.children.map(go), n.n ?? n.children.length);
      case "credits_from": {
        const named = [...coursesNamed(n)];
        const cr = [...ctx.done]
          .filter((d) => named.some((c) => sameCourse(c, d, ctx.catalog)) || n.children.some((ch) => ch.type === "pattern" && matchesFilter(d, ch.filter, ctx.catalog)))
          .reduce((s, d) => s + creditsOf(d, ctx.catalog), 0);
        return cr >= n.credits ? ok() : fail(`${n.credits} credits from ${nodeName(n)}`);
      }
    }
  };
  return go(node);
}

function ok(): PrereqResult {
  return { met: true, assumed: [], missing: [] };
}
function fail(what: string): PrereqResult {
  return { met: false, assumed: [], missing: [what] };
}
function combine(results: PrereqResult[], need: number): PrereqResult {
  const met = results.filter((r) => r.met);
  const assumed = met.flatMap((r) => r.assumed);
  if (met.length >= need) return { met: true, assumed, missing: [] };
  const missing = results.filter((r) => !r.met).flatMap((r) => r.missing);
  return {
    met: false,
    assumed,
    missing: need === 1 && results.length > 1 ? [`one of: ${missing.join(" / ")}`] : missing,
  };
}

/**
 * The smallest list of courses to add so the tree is met, chosen deterministically:
 * for a choice, the option needing the fewest new courses, ties broken by the
 * `rank` function (lower is better) and then by code. Returns null when no list of
 * named courses can meet it (an unresolved pattern, say); conditions are ignored.
 */
export function coursesToMeet(
  node: RuleNode | null | undefined,
  ctx: PrereqContext,
  rank: (code: string) => number = () => 0,
): string[] | null {
  if (!node) return [];
  if (evalPrereq(node, ctx).met) return [];
  const cost = (list: string[]) => list.length * 1e6 + list.reduce((s, c) => s + rank(c), 0);
  const pickBest = (options: (string[] | null)[], need: number): string[] | null => {
    const valid = options.filter((o): o is string[] => o !== null);
    if (valid.length < need) return null;
    const sorted = [...valid].sort((a, b) => cost(a) - cost(b) || a.join().localeCompare(b.join()));
    return uniq(sorted.slice(0, need).flat());
  };
  const go = (n: RuleNode): string[] | null => {
    if (evalPrereq(n, ctx).met) return [];
    switch (n.type) {
      case "course":
        return [n.course];
      case "condition":
        return [];
      case "pattern":
        return null;
      case "all_of": {
        const parts = n.children.map(go);
        return parts.some((p) => p === null) ? null : uniq((parts as string[][]).flat());
      }
      case "one_of":
        return pickBest(n.children.map(go), 1);
      case "n_of":
        return pickBest(n.children.map(go), n.n ?? n.children.length);
      case "credits_from": {
        const named = [...coursesNamed(n)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
        const out: string[] = [];
        let cr = [...ctx.done].filter((d) => named.includes(d)).reduce((s, d) => s + creditsOf(d, ctx.catalog), 0);
        for (const c of named) {
          if (cr >= n.credits) break;
          if (ctx.done.has(c)) continue;
          out.push(c);
          cr += creditsOf(c, ctx.catalog);
        }
        return cr >= n.credits ? out : null;
      }
      default:
        return [];
    }
  };
  const listed = listedOnly(node, ctx.catalog);
  return listed ? go(listed) : [];
}

function uniq(xs: string[]): string[] {
  return [...new Set(xs)];
}
