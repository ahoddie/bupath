/**
 * Credit math and degree audit.
 *
 * Every requirement tree is compiled into slots (the leaves that take courses)
 * joined by `all` and `choice` nodes. Courses are assigned to slots with a
 * min-cost flow per requirement set: each unit of flow is one course filling
 * one slot, rewarded by its credits, so the solver returns the assignment that
 * covers the most credits (fewest unmet). Within that, completed courses are
 * preferred over in-progress over planned ones. Choices between structured
 * branches (one_of / n_of over sequences) are enumerated and the alternative
 * with the fewest unmet credits wins.
 *
 * Caps:
 * - `max_from` becomes a gate of capacity `max` between its courses and the
 *   slots of the enclosing requirement.
 * - `exclusion` removes its courses from every slot of the enclosing requirement.
 * - `double_count_cap` policies cap how many courses one consuming set may share
 *   with another; consuming sets are solved in the order given (majors first),
 *   and a set steers away from courses a later capped set could also use.
 * - `shared_credits` (4+1) caps undergraduate-term courses counted toward the
 *   graduate set; courses at or after the graduate start term are graduate-only.
 */
import { FlowGraph } from "./flow";
import {
  creditsOf,
  describeFilter,
  isUnresolvedFilter,
  matchesFilter,
  nodeName,
  renamedCode,
} from "./rules";
import type {
  Catalog,
  CourseRecord,
  CourseSource,
  LayerKind,
  PatternFilter,
  Plan,
  ProgramPolicy,
  RequirementSet,
  RuleNode,
  Strm,
} from "./types";
import { BU_RULES } from "./types";

// ---------------------------------------------------------------- course pool

export type PoolStatus = "completed" | "in_progress" | "planned";

export interface PoolCourse {
  /** Unique key: the code, or "code#2" for a repeat of a repeatable course. */
  key: string;
  code: string;
  credits: number;
  status: PoolStatus;
  source: CourseSource | "plan";
  strm?: Strm;
  /** "setId|path" of requirements the student confirmed this course meets (ones the audit cannot check). */
  confirmedFor?: string[];
  /** Planned in a term abroad: the program's list holds it there, so it fills a requirement before a course planned at BU. */
  abroad?: boolean;
}

export interface PoolOptions {
  useAP: boolean;
  /** Courses at or after this term are graduate-only (4+1). */
  gradStartStrm?: Strm;
}

const STATUS_RANK: Record<PoolStatus, number> = { completed: 0, in_progress: 1, planned: 2 };

/**
 * The courses that count: completed and in-progress history (AP/IB only when the
 * student allows it; failed and withdrawn never), plus planned items. A
 * non-repeatable course counts once, at its best status.
 */
export function buildPool(
  history: CourseRecord[],
  plan: Plan | null | undefined,
  catalog: Catalog,
  opts: PoolOptions,
): PoolCourse[] {
  const raw: Omit<PoolCourse, "key">[] = [];
  for (const r of history) {
    if (r.status === "failed" || r.status === "withdrawn" || r.grade === "fail") continue;
    if ((r.source === "AP" || r.source === "IB") && !opts.useAP) continue;
    raw.push({
      code: r.code,
      credits: creditsOf(r.code, catalog, r.credits),
      status: r.status === "completed" ? "completed" : "in_progress",
      source: r.source,
      strm: r.strm,
    });
  }
  const placeholders: PoolCourse[] = [];
  for (const t of plan?.terms ?? []) {
    t.items.forEach((it, i) => {
      if (it.code)
        raw.push({
          code: it.code, credits: it.credits, status: "planned", source: "plan", strm: t.strm,
          ...(t.kind === "abroad" ? { abroad: true } : {}),
          ...(it.confirmed && it.for.length ? { confirmedFor: it.for.map((f) => `${f.setId}|${f.path}`) } : {}),
        });
      // placeholders (free electives, abroad coursework) count toward the total but match no requirement
      else placeholders.push({ key: `placeholder:${t.strm}:${i}`, code: `placeholder:${it.placeholder ?? ""}`, credits: it.credits, status: "planned", source: "plan", strm: t.strm });
    });
  }
  raw.sort(
    (a, b) =>
      a.code.localeCompare(b.code) ||
      STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
      (a.strm ?? "").localeCompare(b.strm ?? ""),
  );
  const out: PoolCourse[] = [];
  const seen = new Map<string, number>();
  for (const r of raw) {
    const n = seen.get(r.code) ?? 0;
    // a code the catalog lacks (transfer or exam credit with no BU equivalent) is its own line each time
    const repeatable = catalog.get(r.code)?.repeatable ?? !catalog.has(r.code);
    if (n > 0 && !repeatable) continue;
    seen.set(r.code, n + 1);
    out.push({ ...r, key: n === 0 ? r.code : `${r.code}#${n + 1}` });
  }
  return [...out, ...placeholders];
}

/** Courses that count toward the bachelor's degree (drops graduate-only terms in a 4+1). */
export function undergradPool(pool: PoolCourse[], gradStartStrm?: Strm): PoolCourse[] {
  if (!gradStartStrm) return pool;
  return pool.filter((c) => !c.strm || c.strm < gradStartStrm);
}

// ---------------------------------------------------------------- results

export type NodeStatus =
  | "satisfied"
  | "in_progress"
  | "in_plan"
  | "missing"
  | "unresolved"
  | "not_chosen"
  | "info";

export interface NodeResult {
  /** "0", "0.2", "0.2.1": child indexes from the root. */
  path: string;
  type: RuleNode["type"];
  label: string;
  status: NodeStatus;
  neededCredits: number;
  neededCourses: number;
  appliedCourses: string[];
  appliedCredits: number;
  missingCredits: number;
  missingCourses: number;
  overCredits: number;
  /** Estimated credits behind requirements the engine cannot read (free-text Bulletin lines). */
  unresolvedCredits: number;
  reason: string;
  children?: NodeResult[];
}

/** A requirement leaf that still needs courses; the planner fills these. */
export interface OpenSlot {
  setId: string;
  layer: LayerKind;
  path: string;
  label: string;
  /** Specific courses named by the requirement. */
  namedOptions: string[];
  /** Pattern filters that also qualify. */
  filters: PatternFilter[];
  /** Nearest labelled requirement above this leaf, e.g. "Core". */
  group?: string;
  missingCourses: number;
  missingCredits: number;
  /** Counted in credits ("6 units"), not courses. */
  byCredits?: boolean;
  unresolved: boolean;
  /** BU's own wording for the requirement and the page it comes from, when the rule carries them. */
  note?: string;
  sourceUrl?: string;
  /** A condition on courses counted elsewhere in the set ("three of these at the 300 level"), not extra courses. */
  overlap: boolean;
  /** Whether a course qualifies for this slot (applies exclusions). */
  accepts: (code: string) => boolean;
  /** The cap ("at most one from outside MO") a course would count under, with the room left in it. */
  capFor: (code: string) => { id: string; room: number } | null;
}

export interface Assignment {
  key: string;
  code: string;
  setId: string;
  path: string;
  credits: number;
}

export interface SetAudit {
  setId: string;
  name: string;
  layer: LayerKind;
  status: NodeStatus;
  root: NodeResult;
  appliedCredits: number;
  missingCredits: number;
  missingCourses: number;
  unresolvedCredits: number;
  overCredits: number;
  open: OpenSlot[];
  /** Pool keys used by this set. */
  used: string[];
}

export interface AuditResult {
  sets: SetAudit[];
  assignments: Assignment[];
  credits: {
    completed: number;
    inProgress: number;
    planned: number;
    /** All counted credits toward the bachelor's degree. */
    total: number;
  };
  under: {
    byLayer: Partial<Record<LayerKind, { credits: number; courses: number; unresolvedCredits: number }>>;
    bySet: { setId: string; credits: number; courses: number; unresolvedCredits: number }[];
    /** Missing credits across consuming sets and the college layer (the HUB overlays them). */
    requirementCredits: number;
    requirementCourses: number;
    /** Credits short of the 128 total. */
    creditsTo128: number;
  };
  over: {
    byRequirement: { setId: string; path: string; label: string; credits: number }[];
    creditsPast128: number;
  };
  freeElectives: {
    /** Room for free electives in the degree: 128 minus credits the requirements take. */
    available: number;
    /** Counted credits that fill no requirement. */
    used: number;
    remaining: number;
  };
  /** Pool keys that count toward nothing but the total. */
  unassigned: string[];
}

export interface AuditOptions {
  /** Courses two consuming sets may share when no policy says (default: no limit). */
  defaultShareCap?: number;
  /** Most alternatives evaluated per set before choices are pruned (default 256). */
  maxAlternatives?: number;
  /**
   * How unlikely a course is to run, 0 (it runs, in many sections) to 1 (it rarely does): between equal options still
   * open, one whose courses run comes first (General Chemistry with CH 109 and CH 110 over CH 111 and CH 112, which
   * have not run lately; a language requirement in Spanish over Wolof).
   */
  openCost?: (code: string) => number;
  /**
   * Whether a course is one BU has retired. By default, a course missing from the newest course list that the
   * student has not taken; the planner also keeps one BU still runs at a fair chance (OTP MS 501, which the
   * 2026-27 list leaves out).
   */
  retired?: (code: string) => boolean;
  totalCredits?: number;
  creditsPerCourse?: number;
}

export interface AuditInput {
  catalog: Catalog;
  sets: RequirementSet[];
  pool: PoolCourse[];
  /** 4+1: the graduate set and its first term. */
  accelerated?: { gradSetId: string; gradStartStrm: Strm };
  options?: AuditOptions;
}

// ---------------------------------------------------------------- compile

type Leaf = { kind: "course"; code: string } | { kind: "pattern"; filter: PatternFilter };

interface Gate {
  id: string;
  path: string;
  label: string;
  maxCourses: number;
  leaves: Leaf[];
}

interface Slot {
  id: number;
  path: string;
  node: RuleNode;
  label: string;
  leaves: Leaf[];
  excluded: Leaf[];
  /** demand in courses */
  units: number;
  /** demand in credits, for credit-based slots */
  credits: number | null;
  /** true for a single-course leaf */
  single: boolean;
  unresolved: boolean;
  hasUnresolvedOption: boolean;
  gates: Gate[];
  group?: string;
  /** Checks courses the set already counts (and takes its own only when none qualify). */
  overlap: boolean;
}

/** "At least one of the eight must be a seminar", "three of which must be 300+": a condition on courses counted elsewhere. */
const OVERLAP_LABEL =
  /^(at least|no fewer than)\b|\b(of which|of these|of those|of the [\w-]+( [\w-]+)? (courses|electives))\b.*\bmust\b|^the remaining .*\bmust\b|\bmust (be|have|include) (a|an|at|in|numbered)\b/i;
export function isOverlapNode(node: RuleNode, path: string): boolean {
  const flag = node.overlap ?? node.overlay;
  if (flag !== undefined) return flag;
  if (path === "0" || node.type === "course") return false;
  return OVERLAP_LABEL.test(node.label ?? "");
}

/** Tie-break between slots a course fits equally: a named list beats a pattern, a pattern beats "any course". */
const narrowness = (s: Slot): number =>
  // a slot with fewer named courses first: a required course goes to its own line before a list that also names it
  s.leaves.every((l) => l.kind === "course") ? 0.5 + 0.2 / Math.max(1, s.leaves.length) : s.leaves.some((l) => l.kind === "pattern" && l.filter.any_course) ? 0 : 0.25;

type Tpl =
  | { kind: "slot"; slot: Slot }
  | { kind: "all"; node: RuleNode; path: string; children: Tpl[] }
  | { kind: "choice"; node: RuleNode; path: string; need: number; children: Tpl[] }
  | { kind: "info"; node: RuleNode; path: string };

interface Compiled {
  root: Tpl;
  slots: Slot[];
  gates: Gate[];
}

function leavesOf(node: RuleNode, out: Leaf[] = []): Leaf[] {
  if (node.type === "course") out.push({ kind: "course", code: node.course });
  else if (node.type === "pattern") out.push({ kind: "pattern", filter: node.filter });
  else if (node.type !== "exclusion" && "children" in node) for (const ch of node.children) leavesOf(ch, out);
  return out;
}

function isSimpleLeaf(n: RuleNode): boolean {
  return n.type === "course" || (n.type === "pattern" && (n.count ?? 1) === 1 && n.credits == null);
}

function compile(tree: RuleNode, cpc: number, listed: (code: string) => boolean = () => true, current: (code: string) => boolean = listed): Compiled {
  const slots: Slot[] = [];
  const gates: Gate[] = [];

  const mkSlot = (
    node: RuleNode,
    path: string,
    leaves: Leaf[],
    excluded: Leaf[],
    units: number,
    credits: number | null,
    scopeGates: Gate[],
    group?: string,
    inOverlap = false,
  ): Tpl => {
    // a requirement naming only courses BU's course list leaves out (CAS LI 350 or 351) is one to confirm
    // with an advisor, in BU's own words, rather than a course the plan cannot register for
    const unlisted = leaves.length > 0 && leaves.every((l) => l.kind === "course" && !listed(l.code));
    const resolved = unlisted ? [] : leaves.filter((l) => l.kind === "course" || !isUnresolvedFilter(l.filter));
    const single = node.type === "course";
    const slot: Slot = {
      id: slots.length,
      path,
      node,
      label: nodeName(node),
      leaves,
      excluded,
      units: Math.max(0, units),
      credits,
      single,
      // free-text options stay unresolved even under a cap like "at most three below 200"
      unresolved: resolved.length === 0 && (leaves.length > 0 || scopeGates.length === 0),
      hasUnresolvedOption: resolved.length < leaves.length,
      gates: single ? [] : scopeGates,
      group,
      // a condition ("at least one must…") reaches the options inside it
      overlap: inOverlap || isOverlapNode(node, path),
    };
    slots.push(slot);
    return { kind: "slot", slot };
  };

  const go = (node: RuleNode, path: string, excluded: Leaf[], scopeGates: Gate[], group?: string, inOverlap = false): Tpl => {
    const here = node.label ?? group;
    const ov = inOverlap || isOverlapNode(node, path);
    const children = "children" in node && Array.isArray(node.children) ? node.children : [];
    // exclusions and max_from among the children apply to the whole subtree
    let ex = excluded;
    let sg = scopeGates;
    children.forEach((ch, i) => {
      if (ch.type === "exclusion") ex = [...ex, ...leavesOf({ type: "all_of", children: ch.children })];
      if (ch.type === "max_from") {
        const unitCredit = ch.unit === "credit";
        const g: Gate = {
          id: `${path}.${i}`,
          path: `${path}.${i}`,
          label: nodeName(ch),
          maxCourses: unitCredit ? Math.floor(ch.max / cpc) : ch.max,
          leaves: leavesOf({ type: "all_of", children: ch.children }),
        };
        gates.push(g);
        sg = [...sg, g];
      }
    });
    const active = children
      .map((ch, i) => ({ ch, i }))
      .filter(({ ch }) => ch.type !== "exclusion" && ch.type !== "max_from" && ch.type !== "condition");

    switch (node.type) {
      case "course":
        return mkSlot(node, path, [{ kind: "course", code: node.course }], ex, 1, null, sg, group, ov);
      case "pattern":
        if (node.credits != null)
          return mkSlot(node, path, [{ kind: "pattern", filter: node.filter }], ex, Math.ceil(node.credits / cpc), node.credits, sg, group, ov);
        return mkSlot(node, path, [{ kind: "pattern", filter: node.filter }], ex, node.count ?? 1, null, sg, group, ov);
      case "credits_from":
        return mkSlot(node, path, leavesOf(node), ex, Math.ceil(node.credits / cpc), node.credits, sg, group, ov);
      case "one_of":
      case "n_of": {
        const n0 = node.type === "one_of" ? 1 : node.n ?? active.length;
        // a choice keeps to the courses BU lists: an option naming only courses missing from the course list
        // (CAS MA 127 beside CAS MA 123 and MA 124), or a sequence with a course the newest course list drops
        // (CH 109 with CH 112, beside CH 109 with CH 110), steps aside while enough listed options remain
        const gone = (c: RuleNode): boolean =>
          c.type === "course" ? !listed(c.course) : (c.type === "all_of" || c.type === "one_of") && c.children.length > 0 && c.children.every(gone);
        const stale = (c: RuleNode): boolean =>
          c.type === "course"
            ? !current(c.course)
            : c.type === "all_of"
              ? c.children.some(stale)
              : c.type === "one_of" && c.children.length > 0 && c.children.every(stale);
        for (const out of [gone, stale]) {
          const kept = active.filter(({ ch }) => !out(ch));
          if (kept.length < active.length && kept.length >= n0) active.splice(0, active.length, ...kept);
        }
        const n = node.type === "one_of" ? 1 : node.n ?? active.length;
        // over simple leaves, n_of reads as "n courses from these" (gated max_from courses included)
        if (active.every(({ ch }) => isSimpleLeaf(ch)))
          return mkSlot(node, path, active.flatMap(({ ch }) => leavesOf(ch)), ex, n, null, sg, group, ov);
        // and an option that is itself a choice of single courses ("CAS LC 212 or CAS LC 216") counts one of them:
        // the list stays one slot, so the plan picks the courses likeliest to run rather than the first ones listed
        const pairs = active.filter(({ ch }) => ch.type === "one_of" && ch.children.length > 1 && ch.children.every((x) => x.type === "course"));
        // (only where the single courses alone can fill the count: "two from different groups" stays a choice)
        const singles = active.filter(({ ch }) => isSimpleLeaf(ch)).length;
        // one course from a list whose options are single courses or cross-listed groups of them ("CAS EN 495, CAS
        // HI 434, or CAS LI 459/JS 369/XL 459") is one slot over all of them, so the likeliest course to run fills it
        if (node.type === "one_of" && pairs.length && active.every(({ ch }) => isSimpleLeaf(ch) || pairs.some((x) => x.ch === ch)))
          return mkSlot(node, path, active.flatMap(({ ch }) => leavesOf(ch)), ex, 1, null, sg, group, ov);
        if (node.type === "n_of" && pairs.length && singles >= n && active.every(({ ch }) => isSimpleLeaf(ch) || pairs.some((x) => x.ch === ch))) {
          const pairGates = pairs.map(({ ch, i }) => {
            const g: Gate = { id: `${path}.${i}`, path: `${path}.${i}`, label: nodeName(ch), maxCourses: 1, leaves: leavesOf(ch) };
            gates.push(g);
            return g;
          });
          return mkSlot(node, path, active.flatMap(({ ch }) => leavesOf(ch)), ex, n, null, [...sg, ...pairGates], group, ov);
        }
        const need = Math.min(n, active.length);
        return {
          kind: "choice",
          node,
          path,
          need,
          children: active.map(({ ch, i }) => go(ch, `${path}.${i}`, ex, sg, here, ov)),
        };
      }
      case "all_of": {
        // an all_of whose only content is gated courses (max_from alone) is a capped union
        if (active.length === 0 && sg.length > scopeGates.length) {
          const g = sg[sg.length - 1];
          return mkSlot(node, path, [], ex, g.maxCourses, null, [g], group, ov);
        }
        return {
          kind: "all",
          node,
          path,
          children: children.map((ch, i) =>
            active.some((a) => a.i === i) ? go(ch, `${path}.${i}`, ex, sg, here, ov) : ({ kind: "info", node: ch, path: `${path}.${i}` } as Tpl),
          ),
        };
      }
      default:
        return { kind: "info", node, path };
    }
  };

  return { root: go(tree, "0", [], []), slots, gates };
}

// ---------------------------------------------------------------- alternatives

interface Alternative {
  slots: Slot[];
  /** choice path -> chosen child indexes (positions in Tpl.children) */
  chosen: Map<string, number[]>;
}

/** n choose k, stopping once it passes `cap`. */
function binomCapped(n: number, k: number, cap: number): number {
  let r = 1;
  for (let i = 1; i <= k; i++) {
    r = (r * (n - k + i)) / i;
    if (r > cap) return Infinity;
  }
  return Math.round(r);
}

function firstN(k: number): number[] {
  return Array.from({ length: k }, (_, i) => i);
}

function combinations(n: number, k: number): number[][] {
  const out: number[][] = [];
  const rec = (start: number, acc: number[]) => {
    if (acc.length === k) {
      out.push([...acc]);
      return;
    }
    for (let i = start; i < n; i++) rec(i + 1, [...acc, i]);
  };
  rec(0, []);
  return out;
}

/**
 * Every way to take one alternative from each list, up to `limit`. Past the limit each later option still joins the
 * first way so far, so every option of every part stays in reach (General Chemistry's CH 109 with CH 110 beside the
 * many ways to take the labs before it).
 */
function product(lists: Alternative[][], limit: number): Alternative[] {
  let acc: Alternative[] = [{ slots: [], chosen: new Map() }];
  for (const l of lists) {
    if (!l.length) return [];
    const next: Alternative[] = [];
    for (let j = 0; j < l.length; j++)
      for (let i = 0; i < acc.length; i++) {
        if (i > 0 && next.length >= limit) break;
        const a = acc[i];
        const b = l[j];
        next.push({ slots: [...a.slots, ...b.slots], chosen: new Map([...a.chosen, ...b.chosen]) });
      }
    acc = next;
  }
  return acc;
}

/** All ways to satisfy the template; `prune` keeps the best branches when there are too many. */
function expand(t: Tpl, limit: number, prune: (t: Tpl & { kind: "choice" }) => number[]): Alternative[] {
  switch (t.kind) {
    case "slot":
      return [{ slots: [t.slot], chosen: new Map() }];
    case "info":
      return [{ slots: [], chosen: new Map() }];
    case "all": {
      return product(t.children.map((c) => expand(c, limit, prune)), limit);
    }
    case "choice": {
      // never list more combinations than the limit: past it, keep the best branches
      const options =
        binomCapped(t.children.length, t.need, limit) > limit ? [prune(t)] : combinations(t.children.length, t.need);
      const out: Alternative[] = [];
      for (const combo of options) {
        const parts = product(combo.map((i) => expand(t.children[i], limit, prune)), limit);
        for (const p of parts) {
          p.chosen.set(t.path, combo);
          out.push(p);
          if (out.length >= limit) return out;
        }
      }
      return out;
    }
  }
}

// ---------------------------------------------------------------- solving one set

interface SlotFill {
  keys: string[];
  credits: number;
}

interface SetSolution {
  alt: Alternative;
  fills: Map<number, SlotFill>;
  missingCredits: number;
  unresolvedCredits: number;
  missingCourses: number;
  cost: number;
}

interface SolveContext {
  catalog: Catalog;
  cpc: number;
  pool: PoolCourse[];
  /** pool key -> gate id on the source side (cross-set cap / shared credits) and capacity */
  sourceGates: Map<string, { id: string; cap: number }>;
  /** extra cost per pool key (contention with later capped sets) */
  penalty: Map<string, number>;
  reuse: boolean;
  setId?: string;
  openCost?: (code: string) => number;
}

/** A leaf list's named courses as sets, built once per list: a long elective list is checked by lookup, not by scanning. */
interface LeafIndex {
  catalog: Catalog;
  /** The codes the list names. */
  named: Set<string>;
  /** The named codes, their renamed codes and their cross-listings: what `sameCourse(named, taken)` accepts by the named side. */
  accepted: Set<string>;
  patterns: PatternFilter[];
}
const leafIndexes = new WeakMap<Leaf[], LeafIndex>();

function leafIndex(leaves: Leaf[], catalog: Catalog): LeafIndex {
  const hit = leafIndexes.get(leaves);
  if (hit && hit.catalog === catalog) return hit;
  const named = new Set<string>(), accepted = new Set<string>(), patterns: PatternFilter[] = [];
  for (const l of leaves) {
    if (l.kind !== "course") { patterns.push(l.filter); continue; }
    named.add(l.code);
    accepted.add(l.code);
    const r = renamedCode(l.code);
    if (r) accepted.add(r);
    for (const x of catalog.get(l.code)?.crossListings ?? []) accepted.add(x);
  }
  const idx = { catalog, named, accepted, patterns };
  leafIndexes.set(leaves, idx);
  return idx;
}

function leafMatch(code: string, leaves: Leaf[], catalog: Catalog): boolean {
  const idx = leafIndex(leaves, catalog);
  if (idx.accepted.has(code)) return true;
  // cross-listed the other way: the taken course lists the named one
  if (idx.named.size && catalog.get(code)?.crossListings.some((x) => idx.named.has(x))) return true;
  return idx.patterns.some((f) => matchesFilter(code, f, catalog));
}

function slotAccepts(slot: Slot, code: string, catalog: Catalog): "direct" | Gate | null {
  if (slot.excluded.length && leafMatch(code, slot.excluded, catalog)) return null;
  // a course the list names counts directly; the cap ("one may be any RN course") holds the rest
  if (leafIndex(slot.leaves, catalog).named.has(code) && !slot.gates.some((g) => leafIndex(g.leaves, catalog).named.has(code))) return "direct";
  for (const g of slot.gates) if (leafMatch(code, g.leaves, catalog)) return g;
  return leafMatch(code, slot.leaves, catalog) ? "direct" : null;
}

function slotMissing(slot: Slot, fill: SlotFill, cpc: number, catalog: Catalog): { credits: number; courses: number } {
  if (slot.credits != null) {
    const credits = Math.max(0, slot.credits - fill.credits);
    return { credits, courses: Math.ceil(credits / cpc) };
  }
  const courses = Math.max(0, slot.units - fill.keys.length);
  const per = slot.single ? creditsOf((slot.node as { course: string }).course, catalog) : cpc;
  return { credits: courses * per, courses };
}

const openMemo = new WeakMap<Catalog, Map<string, number>>();
/** The share of a slot's regular courses (not schedule variants like EC 201S) that wait on a prerequisite. */
function prereqShare(leaves: Leaf[], catalog: Catalog): number {
  if (!leaves.some((l) => l.kind === "pattern")) return 0;
  let memo = openMemo.get(catalog);
  if (!memo) openMemo.set(catalog, (memo = new Map()));
  const key = JSON.stringify(leaves);
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  let n = 0;
  let gated = 0;
  for (const c of catalog.values()) {
    if (!/\d$/.test(c.code) || !leafMatch(c.code, leaves, catalog)) continue;
    n += 1;
    if (c.prerequisites) gated += 1;
  }
  const share = n ? gated / n : 0;
  memo.set(key, share);
  return share;
}

function solveAlternative(alt: Alternative, ctx: SolveContext): SetSolution {
  const { catalog, cpc, pool } = ctx;
  const g = new FlowGraph();
  const source = g.addNode();
  const sink = g.addNode();
  const slotNode = new Map<number, number>();
  for (const s of alt.slots) {
    const v = g.addNode();
    slotNode.set(s.id, v);
    if (!s.unresolved && s.units > 0 && !s.overlap) g.addEdge(v, sink, s.units, 0);
  }
  const counted = alt.slots.filter((s) => !s.overlap);
  const checks = alt.slots.filter((s) => s.overlap && !s.unresolved);
  const gateIn = new Map<string, number>();
  const gateOut = new Map<string, number>();
  const gateSlotEdges: { gate: string; slot: number; h: [number, number] }[] = [];
  const srcGate = new Map<string, number>();
  const direct: { key: string; slot: number; h: [number, number] }[] = [];
  const viaGate: { key: string; gate: string; h: [number, number] }[] = [];

  const ensureGate = (gate: Gate) => {
    if (gateIn.has(gate.id)) return;
    const a = g.addNode();
    const b = g.addNode();
    g.addEdge(a, b, gate.maxCourses, 0);
    gateIn.set(gate.id, a);
    gateOut.set(gate.id, b);
    for (const s of alt.slots) {
      if (s.gates.some((x) => x.id === gate.id)) {
        gateSlotEdges.push({ gate: gate.id, slot: s.id, h: g.addEdge(b, slotNode.get(s.id)!, Infinity, 0) });
      }
    }
  };

  for (const c of pool) {
    const targets = counted
      .map((s) => ({ s, how: slotAccepts(s, c.code, catalog) }))
      .filter((x) => x.how !== null);
    if (!targets.length) continue;
    const v = g.addNode();
    // between two planned courses, the one taken abroad fills the slot (the course at BU can still move or go)
    const prefCost = STATUS_RANK[c.status] + (ctx.penalty.get(c.key) ?? 0) - (c.abroad ? 0.5 : 0);
    const cap = ctx.reuse ? targets.length : 1;
    const sg = ctx.sourceGates.get(c.key);
    if (sg) {
      let gv = srcGate.get(sg.id);
      if (gv === undefined) {
        gv = g.addNode();
        srcGate.set(sg.id, gv);
        g.addEdge(source, gv, sg.cap, 0);
      }
      g.addEdge(gv, v, cap, prefCost);
    } else {
      g.addEdge(source, v, cap, prefCost);
    }
    // every course earns a base reward so zero-credit labs still fill their slots;
    // one that also meets an "at least N must…" condition earns a little more
    const reward = -(1000 * c.credits + 100) - 10 * checks.filter((s) => slotAccepts(s, c.code, catalog) === "direct").length;
    const gatesUsed = new Set<string>();
    for (const { s, how } of targets) {
      // a slot that names the course comes first, then other patterns, and "any course" electives last,
      // so a broader slot it also fits stays open for another course
      // within one slot, the course it names outranks a course that only fits its pattern (French 212 before a later French course)
      const named = how === "direct" && leafIndex(s.leaves, catalog).accepted.has(c.code) ? 0.05 : 0;
      if (how === "direct") direct.push({ key: c.key, slot: s.id, h: g.addEdge(v, slotNode.get(s.id)!, 1, reward - narrowness(s) - named) });
      else if (how && !gatesUsed.has(how.id)) {
        gatesUsed.add(how.id);
        ensureGate(how);
        viaGate.push({ key: c.key, gate: how.id, h: g.addEdge(v, gateIn.get(how.id)!, 1, reward) });
      }
    }
  }
  const { cost } = g.solve(source, sink);

  const fills = new Map<number, SlotFill>();
  for (const s of alt.slots) fills.set(s.id, { keys: [], credits: 0 });
  const byKey = new Map(pool.map((c) => [c.key, c]));
  const used = new Map<string, number>();
  const add = (slot: number, key: string) => {
    const f = fills.get(slot)!;
    f.keys.push(key);
    f.credits += byKey.get(key)!.credits;
    used.set(key, (used.get(key) ?? 0) + 1);
  };
  for (const d of direct) if (g.flowOn(d.h) > 0) add(d.slot, d.key);
  // gated flow: pair gated courses with the gate's slot flows in order (every gated course fits every scoped slot)
  const gateIds = [...new Set(viaGate.map((x) => x.gate))];
  for (const gid of gateIds) {
    const keys = viaGate.filter((x) => x.gate === gid && g.flowOn(x.h) > 0).map((x) => x.key);
    const outs: number[] = [];
    for (const e of gateSlotEdges) if (e.gate === gid) for (let k = 0; k < g.flowOn(e.h); k++) outs.push(e.slot);
    keys.forEach((key, i) => add(outs[i], key));
  }

  // credit slots: top up with unused eligible courses when small courses left a credit gap
  for (const s of alt.slots) {
    if (s.credits == null) continue;
    const f = fills.get(s.id)!;
    for (const c of pool) {
      if (f.credits >= s.credits) break;
      if (!ctx.reuse && used.has(c.key)) continue;
      if (f.keys.includes(c.key)) continue;
      const how = slotAccepts(s, c.code, catalog);
      if (how !== "direct") continue;
      if (ctx.sourceGates.has(c.key)) continue;
      add(s.id, c.key);
    }
  }

  // requirements the audit cannot check: courses the student confirmed for them fill them
  if (ctx.setId)
    for (const s of alt.slots) {
      if (!s.unresolved && !s.hasUnresolvedOption) continue;
      const f = fills.get(s.id)!;
      for (const c of pool) {
        if (slotMissing(s, f, cpc, catalog).courses === 0) break;
        if (!c.confirmedFor?.includes(`${ctx.setId}|${s.path}`) || f.keys.includes(c.key)) continue;
        if (!ctx.reuse && used.has(c.key)) continue;
        add(s.id, c.key);
      }
    }

  // conditions: courses this set already counts first, then a course of their own
  for (const s of checks) {
    const f = fills.get(s.id)!;
    for (const pass of [true, false])
      for (const c of pool) {
        if (f.keys.length >= s.units) break;
        if (used.has(c.key) !== pass || f.keys.includes(c.key)) continue;
        if (slotAccepts(s, c.code, catalog) !== "direct") continue;
        f.keys.push(c.key);
        f.credits += c.credits;
        if (!pass) used.set(c.key, 1);
      }
  }

  let missingCredits = 0;
  let missingCourses = 0;
  let unresolvedCredits = 0;
  // an open slot naming only a course this set already uses elsewhere has nothing left to take:
  // between equal options, one that names a fresh course comes first
  const inPool = new Set(pool.map((c) => c.code));
  let stuck = 0;
  for (const s of alt.slots) {
    const m = slotMissing(s, fills.get(s.id)!, cpc, catalog);
    if (m.courses > 0 && s.leaves.length > 0 && s.leaves.every((l) => l.kind === "course" && inPool.has(l.code))) stuck += 50;
    // and between equal options still open, one whose courses mostly start without a prerequisite
    // (12 units in English over 12 in economics, which waits on EC 101 and 102)
    if (m.courses > 0) stuck += 0.01 * m.courses * prereqShare(s.leaves, catalog);
    // and one whose courses run, judged by the slot's likeliest course
    // for as many of its courses as it needs (four Latin courses past the 100 level, where only three run often);
    // a slot naming no course, such as an exam score, sits between: a course that runs well comes first
    if (m.courses > 0 && ctx.openCost) {
      const costs = s.leaves.flatMap((l) => (l.kind === "course" ? [ctx.openCost!(l.code)] : [])).sort((x, y) => x - y);
      const k = Math.min(costs.length, Math.max(1, s.units));
      stuck += 0.1 * m.courses * (k ? costs.slice(0, k).reduce((t, x) => t + x, 0) / k : 0.3);
    }
    if ((s.unresolved && m.courses > 0) || (m.courses > 0 && s.hasUnresolvedOption)) {
      unresolvedCredits += m.credits;
    } else {
      missingCredits += m.credits;
      missingCourses += m.courses;
    }
  }
  return { alt, fills, missingCredits, unresolvedCredits, missingCourses, cost: cost + stuck };
}

function better(a: SetSolution, b: SetSolution): boolean {
  if (a.missingCredits !== b.missingCredits) return a.missingCredits < b.missingCredits;
  if (a.unresolvedCredits !== b.unresolvedCredits) return a.unresolvedCredits < b.unresolvedCredits;
  if (a.missingCourses !== b.missingCourses) return a.missingCourses < b.missingCourses;
  return a.cost < b.cost - 1e-9;
}

function solveSet(compiled: Compiled, ctx: SolveContext, limit: number): SetSolution {
  // prune: score each branch of an oversized choice alone, keep the `need` best
  const prune = (t: Tpl & { kind: "choice" }): number[] => {
    const scored = t.children.map((ch, i) => {
      const alts = expand(ch, limit, (inner) => firstN(inner.need));
      let best: SetSolution | null = null;
      for (const a of alts.slice(0, 8)) {
        const s = solveAlternative(a, ctx);
        if (!best || better(s, best)) best = s;
      }
      return { i, s: best! };
    });
    scored.sort((x, y) => (better(x.s, y.s) ? -1 : better(y.s, x.s) ? 1 : x.i - y.i));
    return scored
      .slice(0, t.need)
      .map((x) => x.i)
      .sort((a, b) => a - b);
  };
  const alts = expand(compiled.root, limit, prune);
  let best: SetSolution | null = null;
  for (const a of alts) {
    const s = solveAlternative(a, ctx);
    if (!best || better(s, best)) best = s;
  }
  return best!;
}

// ---------------------------------------------------------------- results tree

const WORST: NodeStatus[] = ["missing", "unresolved", "in_plan", "in_progress", "satisfied"];

function worst(statuses: NodeStatus[]): NodeStatus {
  for (const s of WORST) if (statuses.includes(s)) return s;
  return "satisfied";
}

function statusWord(s: PoolStatus): string {
  return s === "completed" ? "completed" : s === "in_progress" ? "in progress" : "in plan";
}

function buildResult(
  t: Tpl,
  sol: SetSolution,
  byKey: Map<string, PoolCourse>,
  cpc: number,
  catalog: Catalog,
  active: boolean,
): NodeResult {
  const base = (node: RuleNode, path: string) => ({ path, type: node.type, label: nodeName(node) });
  const empty = {
    neededCredits: 0,
    neededCourses: 0,
    appliedCourses: [] as string[],
    appliedCredits: 0,
    missingCredits: 0,
    missingCourses: 0,
    overCredits: 0,
    unresolvedCredits: 0,
  };
  switch (t.kind) {
    case "info": {
      const why =
        t.node.type === "exclusion"
          ? `Does not count here: ${leavesOf({ type: "all_of", children: t.node.children })
              .map((l) => (l.kind === "course" ? l.code : describeFilter(l.filter)))
              .join(", ")}`
          : t.node.type === "max_from"
            ? `At most ${t.node.max}${t.node.unit === "credit" ? " credits" : ""} of these count`
            : "Not a course requirement";
      return { ...base(t.node, t.path), ...empty, status: "info", reason: why };
    }
    case "slot": {
      const s = t.slot;
      const fill = active ? sol.fills.get(s.id) : undefined;
      const needCourses = s.credits != null ? Math.ceil(s.credits / cpc) : s.units;
      const needCredits =
        s.credits ?? (s.single ? creditsOf((s.node as { course: string }).course, catalog) : s.units * cpc);
      if (!fill) {
        return {
          ...base(s.node, s.path),
          ...empty,
          neededCredits: needCredits,
          neededCourses: needCourses,
          status: "not_chosen",
          reason: "Another option is used for this requirement",
        };
      }
      const courses = fill.keys.map((k) => byKey.get(k)!);
      const m = slotMissing(s, fill, cpc, catalog);
      const over = Math.max(0, fill.credits - needCredits);
      const list = courses.map((c) => `${c.code} (${statusWord(c.status)})`).join(", ");
      let status: NodeStatus;
      let reason: string;
      let unresolvedCredits = 0;
      let missingCredits = m.credits;
      let missingCourses = m.courses;
      if (s.unresolved && courses.length && !m.courses && !m.credits) {
        status = worst(courses.map((c) => (c.status === "completed" ? "satisfied" : c.status === "in_progress" ? "in_progress" : "in_plan")));
        reason = `Confirmed with an advisor: ${list}`;
      } else if (s.unresolved) {
        status = "unresolved";
        unresolvedCredits = m.credits;
        missingCredits = 0;
        missingCourses = 0;
        reason = `The engine cannot read this Bulletin line yet: "${s.label}". Check it with an advisor.`;
      } else if (m.courses > 0 || m.credits > 0) {
        if (s.hasUnresolvedOption) {
          status = "unresolved";
          unresolvedCredits = m.credits;
          missingCredits = 0;
          missingCourses = 0;
        } else status = "missing";
        const what = s.credits != null ? `${m.credits} more credits` : `${m.courses} more course${m.courses === 1 ? "" : "s"}`;
        reason = `Needs ${what} from ${s.label}${courses.length ? `; counted so far: ${list}` : ""}`;
      } else {
        status = worst(courses.map((c) => (c.status === "completed" ? "satisfied" : c.status === "in_progress" ? "in_progress" : "in_plan")));
        reason = `Met by ${list}`;
      }
      return {
        ...base(s.node, s.path),
        status,
        neededCredits: needCredits,
        neededCourses: needCourses,
        appliedCourses: courses.map((c) => c.code),
        appliedCredits: fill.credits,
        missingCredits,
        missingCourses,
        overCredits: over,
        unresolvedCredits,
        reason,
      };
    }
    case "all":
    case "choice": {
      const chosen = t.kind === "choice" ? sol.alt.chosen.get(t.path) : undefined;
      const kids = t.children.map((c, i) =>
        buildResult(c, sol, byKey, cpc, catalog, active && (t.kind === "all" || !!chosen?.includes(i))),
      );
      const counted = kids.filter((k, i) => k.status !== "info" && (t.kind === "all" || chosen?.includes(i)));
      const sum = (f: (k: NodeResult) => number) => counted.reduce((s, k) => s + f(k), 0);
      const status: NodeStatus = !active ? "not_chosen" : counted.length ? worst(counted.map((k) => k.status)) : "satisfied";
      const met = counted.filter((k) => k.status === "satisfied" || k.status === "in_progress" || k.status === "in_plan").length;
      let reason: string;
      if (!active) reason = "Another option is used for this requirement";
      else if (t.kind === "choice") {
        const names = (chosen ?? []).map((i) => kids[i].label).join("; ");
        reason = `Using ${names}: the option${t.need > 1 ? "s" : ""} leaving the fewest credits unmet (${met} of ${t.need} met)`;
      } else reason = `${met} of ${counted.length} parts met`;
      return {
        ...base(t.node, t.path),
        status,
        neededCredits: sum((k) => k.neededCredits),
        neededCourses: sum((k) => k.neededCourses),
        appliedCourses: [...new Set(counted.flatMap((k) => k.appliedCourses))],
        appliedCredits: sum((k) => k.appliedCredits),
        missingCredits: sum((k) => k.missingCredits),
        missingCourses: sum((k) => k.missingCourses),
        overCredits: sum((k) => k.overCredits),
        unresolvedCredits: sum((k) => k.unresolvedCredits),
        reason,
        children: kids,
      };
    }
  }
}

// ---------------------------------------------------------------- audit

const DEFAULT_CONSUMES: Record<LayerKind, boolean> = {
  university: false,
  hub: false,
  college: false,
  major: true,
  minor: true,
  special: true,
};

export function consumes(set: RequirementSet): boolean {
  return set.consumes ?? DEFAULT_CONSUMES[set.layer];
}

function capPolicies(set: RequirementSet): ProgramPolicy[] {
  return set.policies.filter((p) => p.kind === "double_count_cap" && typeof p.value.max === "number");
}

/** Courses set `a` may share with consuming set `b` (lowest applicable cap). */
export function shareCap(a: RequirementSet, b: RequirementSet, cpc: number, fallback: number): number {
  let cap = fallback;
  for (const [owner, other] of [
    [a, b],
    [b, a],
  ] as const) {
    for (const p of capPolicies(owner)) {
      const w = (p.value.with as string | undefined) ?? "any";
      if (w === "any" || w === other.layer || w === other.id) {
        const max = p.value.max as number;
        cap = Math.min(cap, p.value.unit === "credit" || p.value.unit === "unit" ? Math.floor(max / cpc) : max);
      }
    }
  }
  return cap;
}

function sharedCreditsCap(set: RequirementSet, cpc: number): number | null {
  const p = set.policies.find((x) => x.kind === "shared_credits" && typeof x.value.max === "number");
  if (!p) return null;
  const max = p.value.max as number;
  return p.value.unit === "course" ? max : Math.floor(max / cpc);
}

const newestMemo = new WeakMap<object, string | null>();
function newestYear(catalog: AuditInput["catalog"]): string | null {
  if (newestMemo.has(catalog)) return newestMemo.get(catalog)!;
  let best: string | null = null;
  for (const c of catalog.values()) for (const y of c.catalogYears ?? []) if (!best || y > best) best = y;
  newestMemo.set(catalog, best);
  return best;
}

export function audit(input: AuditInput): AuditResult {
  const { catalog, sets } = input;
  const o = input.options ?? {};
  const cpc = o.creditsPerCourse ?? BU_RULES.creditsPerCourse;
  const total = o.totalCredits ?? BU_RULES.totalCredits;
  const limit = o.maxAlternatives ?? 256;
  const fallbackCap = o.defaultShareCap ?? Infinity;
  const gradId = input.accelerated?.gradSetId;
  const gradStart = input.accelerated?.gradStartStrm;
  const ugPool = undergradPool(input.pool, gradStart);
  const byKey = new Map(input.pool.map((c) => [c.key, c]));

  const have = new Set(input.pool.map((c) => c.code));
  // a course BU lists for its campuses (one listed only by a program abroad does not count)
  const onCampus = (code: string) => !!catalog.get(code) && !catalog.get(code)!.abroadOnly;
  const listed = (code: string) => !catalog.size || onCampus(code) || have.has(code) || (!!renamedCode(code) && onCampus(renamedCode(code)!));
  // a course the newest course list drops (CAS CH 112 after 2025-26) is retired unless the student has it
  const newest = newestYear(catalog);
  const current = (code: string) => {
    if (!listed(code)) return false;
    if (have.has(code)) return true;
    if (o.retired) return !o.retired(code);
    const ys = catalog.get(code)?.catalogYears ?? [];
    return !newest || !ys.length || ys.includes(newest);
  };
  const compiled = new Map(sets.map((s) => [s.id, compile(s.tree, cpc, listed, current)]));
  const usedBy = new Map<string, string[]>();
  const results: SetAudit[] = [];
  const assignments: Assignment[] = [];

  sets.forEach((set, idx) => {
    const isGrad = set.id === gradId;
    // the Bulletin: transfer courses never fulfill Hub requirements, even with a BU equivalent (AP and IB exams do)
    const pool = (isGrad ? input.pool : ugPool).filter((c) => set.layer !== "hub" || c.source !== "transfer");
    const cons = consumes(set);
    const sourceGates = new Map<string, { id: string; cap: number }>();
    const penalty = new Map<string, number>();
    if (cons) {
      // cross-set caps against consuming sets already solved
      for (const c of pool) {
        for (const otherId of usedBy.get(c.key) ?? []) {
          const other = sets.find((s) => s.id === otherId)!;
          if (!consumes(other)) continue;
          const cap = shareCap(set, other, cpc, fallbackCap);
          if (cap === Infinity) continue;
          if (!sourceGates.has(c.key)) sourceGates.set(c.key, { id: `share:${otherId}`, cap });
        }
      }
      // steer away from courses a later capped set could also use
      for (const later of sets.slice(idx + 1)) {
        if (!consumes(later)) continue;
        const cap = shareCap(set, later, cpc, fallbackCap);
        if (cap === Infinity) continue;
        const comp = compiled.get(later.id)!;
        const own = compiled.get(set.id)!;
        for (const c of pool) {
          const fits = comp.slots.filter((s) => slotAccepts(s, c.code, catalog) !== null);
          if (!fits.length) continue;
          penalty.set(c.key, (penalty.get(c.key) ?? 0) + 5);
          // a course the later set names and may not share (an honors thesis beyond the major) is its own:
          // here it would only fill a broad slot ("one LX course at the 400 level") that another course can fill
          if (cap === 0 && fits.some((s) => leafIndex(s.leaves, catalog).named.has(c.code)) && !own.slots.some((s) => leafIndex(s.leaves, catalog).named.has(c.code)))
            sourceGates.set(c.key, { id: `kept-for:${later.id}`, cap: 0 });
        }
      }
    }
    if (isGrad && gradStart) {
      const cap = sharedCreditsCap(set, cpc);
      if (cap !== null)
        for (const c of pool) if (!c.strm || c.strm < gradStart) sourceGates.set(c.key, { id: "shared_credits", cap });
    }
    const comp = compiled.get(set.id)!;
    const sol = solveSet(comp, { catalog, cpc, pool, sourceGates, penalty, reuse: set.reuseWithinSet ?? set.layer === "hub", setId: set.id, openCost: o.openCost }, limit);
    const root = buildResult(comp.root, sol, byKey, cpc, catalog, true);

    const used = new Set<string>();
    const activeSlots = new Set(sol.alt.slots.map((s) => s.id));
    for (const s of comp.slots) {
      if (!activeSlots.has(s.id)) continue;
      for (const key of sol.fills.get(s.id)!.keys) {
        used.add(key);
        const c = byKey.get(key)!;
        assignments.push({ key, code: c.code, setId: set.id, path: s.path, credits: c.credits });
      }
    }
    for (const k of used) usedBy.set(k, [...(usedBy.get(k) ?? []), set.id]);

    const open: OpenSlot[] = [];
    for (const s of sol.alt.slots) {
      const m = slotMissing(s, sol.fills.get(s.id)!, cpc, catalog);
      if (m.courses === 0 && m.credits === 0) continue;
      open.push({
        setId: set.id,
        layer: set.layer,
        path: s.path,
        label: s.label,
        group: s.group,
        namedOptions: [
          ...s.leaves.filter((l) => l.kind === "course").map((l) => (l as { code: string }).code),
          ...s.gates.flatMap((g) => g.leaves.filter((l) => l.kind === "course").map((l) => (l as { code: string }).code)),
        ],
        filters: s.leaves.filter((l) => l.kind === "pattern" && !isUnresolvedFilter(l.filter)).map((l) => (l as { filter: PatternFilter }).filter),
        missingCourses: m.courses,
        missingCredits: m.credits,
        byCredits: s.credits != null,
        unresolved: s.unresolved,
        ...(s.node.note ? { note: s.node.note } : {}),
        ...(s.node.source_url ? { sourceUrl: s.node.source_url } : {}),
        overlap: !!s.overlap,
        accepts: (code) => slotAccepts(s, code, catalog) !== null,
        capFor: (code) => {
          const g = slotAccepts(s, code, catalog);
          if (!g || g === "direct") return null;
          let used = 0;
          for (const f of sol.fills.values()) for (const key of f.keys) if (leafMatch(byKey.get(key)!.code, g.leaves, catalog)) used += 1;
          return { id: g.id, room: Math.max(0, g.maxCourses - used) };
        },
      });
    }

    results.push({
      setId: set.id,
      name: set.name,
      layer: set.layer,
      status: root.status,
      root,
      appliedCredits: root.appliedCredits,
      missingCredits: root.missingCredits,
      missingCourses: root.missingCourses,
      unresolvedCredits: root.unresolvedCredits,
      overCredits: root.overCredits,
      open,
      used: [...used].sort(),
    });
  });

  // ---- credit totals (bachelor's only)
  const sumBy = (st: PoolStatus) => ugPool.filter((c) => c.status === st).reduce((s, c) => s + c.credits, 0);
  const credits = {
    completed: sumBy("completed"),
    inProgress: sumBy("in_progress"),
    planned: sumBy("planned"),
    total: ugPool.reduce((s, c) => s + c.credits, 0),
  };

  const byLayer: AuditResult["under"]["byLayer"] = {};
  const bySet: AuditResult["under"]["bySet"] = [];
  let requirementCredits = 0;
  let requirementCourses = 0;
  for (const r of results) {
    if (r.setId === gradId) {
      bySet.push({ setId: r.setId, credits: r.missingCredits, courses: r.missingCourses, unresolvedCredits: r.unresolvedCredits });
      continue;
    }
    const l = (byLayer[r.layer] ??= { credits: 0, courses: 0, unresolvedCredits: 0 });
    l.credits += r.missingCredits;
    l.courses += r.missingCourses;
    l.unresolvedCredits += r.unresolvedCredits;
    bySet.push({ setId: r.setId, credits: r.missingCredits, courses: r.missingCourses, unresolvedCredits: r.unresolvedCredits });
    const set = sets.find((s) => s.id === r.setId)!;
    if (consumes(set) || set.layer === "college") {
      requirementCredits += r.missingCredits;
      requirementCourses += r.missingCourses;
    }
  }

  const overList: AuditResult["over"]["byRequirement"] = [];
  const walk = (setId: string, n: NodeResult) => {
    if (!n.children && n.overCredits > 0) overList.push({ setId, path: n.path, label: n.label, credits: n.overCredits });
    n.children?.forEach((c) => walk(setId, c));
  };
  results.forEach((r) => walk(r.setId, r.root));

  // free electives: counted credits not applied to any consuming or college requirement
  const reqKeys = new Set(
    assignments
      .filter((a) => {
        const s = sets.find((x) => x.id === a.setId)!;
        return a.setId !== gradId && (consumes(s) || s.layer === "college");
      })
      .map((a) => a.key),
  );
  const appliedReq = ugPool.filter((c) => reqKeys.has(c.key)).reduce((s, c) => s + c.credits, 0);
  const freeUsed = credits.total - appliedReq;
  const available = Math.max(0, total - appliedReq - requirementCredits);
  const anyKeys = new Set(assignments.map((a) => a.key));

  return {
    sets: results,
    assignments,
    credits,
    under: {
      byLayer,
      bySet,
      requirementCredits,
      requirementCourses,
      creditsTo128: Math.max(0, total - credits.total),
    },
    over: { byRequirement: overList, creditsPast128: Math.max(0, credits.total - total) },
    freeElectives: { available, used: freeUsed, remaining: Math.max(0, available - freeUsed) },
    unassigned: input.pool.filter((c) => !anyKeys.has(c.key)).map((c) => c.key),
  };
}
