/**
 * Requirement builder: from a student's program choices to the ordered list of
 * requirement sets the audit and planner take, using the catalog scrape's
 * layer files (university, HUB, school) and program files.
 *
 * Order: majors, home college, other colleges (dual degree), minors, special
 * programs and 4+1, HUB, university — the priority order `Student.programs`
 * expects. Every set says which Bulletin year it came from, and combinations
 * the Bulletin rules out come back as issues.
 */
import { policiesFrom, layerForProgramKind, type ProgramFile } from "./adapters";
import { cgsPathwayTo, CGS_PROGRAM_ID, withCgsWriting, withLondonSections, withPathwayScience } from "./cgs";
import { BU_RULES, type Catalog, type CgsPath, type RequirementSet, type RuleNode, type Strm } from "./types";

// ---------------------------------------------------------------- inputs

/** A layer file as in `data/catalog/<year>/requirement_sets/<name>.json`. */
export interface LayerSetFile {
  id: string;
  owner_type: "university" | "hub" | "school";
  owner_id: string;
  catalog_year: string;
  name: string;
  source_url?: string | null;
  status?: string;
  rule_tree: RuleNode | null;
  policies?: ProgramFile["policies"];
}

/** Everything the builder reads, across catalog years. */
export interface RequirementLibrary {
  layers: LayerSetFile[];
  programs: ProgramFile[];
}

export type MajorMode = "double_major" | "dual_degree";

export interface ProgramSelection {
  /** Bulletin year the student follows, e.g. "2026-2027". */
  catalogYear: string;
  /** Home school id as in the scrape ("cas", "questrom", "wheelock"). */
  college: string;
  /** Program ids. The first is the primary major; later ones say whether they are a double major or a dual degree (default double major). */
  majors: { programId: string; mode?: MajorMode }[];
  minors: string[];
  /** Honors programs and other special programs. */
  special?: string[];
  /** Bachelor's-to-master's program and the first term of the graduate year. */
  accelerated?: { programId: string; gradStartStrm: Strm };
  /** Starts in the College of General Studies; `college` is then the school the student continues into, and the majors and minors are that school's. */
  cgs?: boolean;
  /** Entered BU as a transfer student: the Hub's transfer path applies instead of the first-year one. */
  transfer?: boolean;
}

// ---------------------------------------------------------------- outputs

export type BuildIssueCode =
  | "PROGRAM_NOT_FOUND"
  | "PROGRAM_NO_RULES"
  | "CATALOG_YEAR_FALLBACK"
  | "LAYER_NOT_FOUND"
  | "FORBIDDEN_PAIRING"
  | "MAJOR_MINOR_SAME_FIELD"
  | "SPECIALIZATION_WITH_ITS_MAJOR"
  | "DUPLICATE_PROGRAM"
  | "WRONG_PROGRAM_KIND"
  | "MAJOR_OUTSIDE_COLLEGE"
  | "SECOND_COLLEGE_LAYER_ADDED"
  | "SECOND_COLLEGE_LAYER_SKIPPED"
  | "ACCELERATED_MAJOR_MISSING"
  | "HONORS_MAJOR_MISSING"
  | "CGS_CONTINUING_SCHOOL_MISSING"
  | "CGS_NO_PATHWAY";

export interface BuildIssue {
  code: BuildIssueCode;
  severity: "error" | "warning" | "info";
  programs: string[];
  reason: string;
}

export interface SetSource {
  setId: string;
  name: string;
  layer: RequirementSet["layer"];
  /** The Bulletin year the student asked for. */
  requestedYear: string;
  /** The Bulletin year the rules came from. */
  catalogYear: string;
  sourceUrl?: string;
  /** Why the set is in the list. */
  reason: string;
}

export interface BuiltRequirements {
  /** In audit priority order. */
  sets: RequirementSet[];
  sources: SetSource[];
  issues: BuildIssue[];
  /** 128, or 160 for a dual degree. */
  totalCredits: number;
  /** For `Student.accelerated`. */
  accelerated?: { gradSetId: string; gradStartStrm: Strm };
  /** For `Student.cgs`: the CGS program of study and CGS school set ids. */
  cgs?: CgsPath;
}

export const DUAL_DEGREE_CREDITS = 160;

// ---------------------------------------------------------------- helpers

/** The Bulletin year a program's requirements come from: the year asked for, else the nearest it has. */
export function bulletinYearFor(years: string[], year: string): string | undefined {
  return pickYear(years.map((catalog_year) => ({ catalog_year })), year)?.catalog_year;
}

const startYear = (y: string) => Number(y.slice(0, 4));

/** The file for the requested year, else the nearest year (a newer Bulletin wins a tie). */
function pickYear<T extends { catalog_year: string }>(rows: T[], year: string): T | undefined {
  const exact = rows.find((r) => r.catalog_year === year);
  if (exact) return exact;
  return [...rows].sort((a, b) => {
    const da = Math.abs(startYear(a.catalog_year) - startYear(year));
    const db = Math.abs(startYear(b.catalog_year) - startYear(year));
    return da - db || startYear(b.catalog_year) - startYear(a.catalog_year);
  })[0];
}

/** "BA in Biology—Neurobiology Specialization" -> "biology"; "Minor in Public Health" -> "public health". */
export function fieldOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[—–].*$/, "")
    .replace(/\b(specialization|concentration) in .*$/, "")
    .replace(/^(ba|bs|bfa|bm|bsba|bas|bls|bsed|bsbme|bse|bsce|bsee|bsme|minor|major)\s+(in|of)\s+/, "")
    .replace(/^bachelor of [a-z ]+ in /, "")
    .replace(/\s+(minor|major)$/, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const norm = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();

/** Does a forbidden-pairing `other` name this program? */
function names(other: string, p: ProgramFile): boolean {
  const o = norm(other);
  if (!o) return false;
  if (o === norm(p.program_id) || o === norm(p.name)) return true;
  // "Public Health minor" vs "Minor in Public Health"
  const kindWord = /\b(minor|major)\b/.exec(o)?.[1];
  if (kindWord && (kindWord === "minor") !== (p.kind === "minor")) return false;
  return fieldOf(other.replace(/\b(minor|major)\b/i, "").trim()) === fieldOf(p.name) && fieldOf(p.name) !== "";
}

/** Cross-references to other layers ("see hub layer") that the list itself supplies. */
const LAYER_REFERENCE = /\b(see (the )?\w+ layer|(school|program|hub) layers?\b|any course counting toward the degree|degree program requirements)/i;

function stripReferences(node: RuleNode, test: (n: RuleNode) => boolean): RuleNode | null {
  if (test(node)) return null;
  if ("children" in node && Array.isArray(node.children)) {
    const children = node.children.map((c) => stripReferences(c, test)).filter((c): c is RuleNode => c !== null);
    if (!children.length && node.type !== "exclusion") return null;
    return { ...node, children } as RuleNode;
  }
  return node;
}

/** "Any later CAS LF course in the language sequence": only courses taught in the language count. */
function languageSequences(node: RuleNode): RuleNode {
  if (node.type === "pattern" && /\blanguage sequence\b/i.test(node.label ?? "")) return { ...node, filter: { ...node.filter, in_language: true } };
  if ("children" in node && Array.isArray(node.children)) {
    const children = node.children.map(languageSequences);
    return children.every((c, i) => c === node.children[i]) ? node : ({ ...node, children } as RuleNode);
  }
  return node;
}

const TRANSFER_PATH = /transfer/i;
const FIRST_YEAR_PATH = /first[- ]year|freshm/i;
/** The Hub lists a first-year path and a transfer path as options; a student follows only the one for how they entered BU. */
function hubPath(node: RuleNode, transfer: boolean): RuleNode {
  if (node.type !== "one_of" && node.type !== "n_of") {
    if ("children" in node && Array.isArray(node.children)) return { ...node, children: node.children.map((c) => hubPath(c, transfer)) } as RuleNode;
    return node;
  }
  const label = (c: RuleNode) => ("label" in c && typeof c.label === "string" ? c.label : "");
  const tr = node.children.filter((c) => TRANSFER_PATH.test(label(c)));
  const fy = node.children.filter((c) => FIRST_YEAR_PATH.test(label(c)) && !TRANSFER_PATH.test(label(c)));
  if (!tr.length || !fy.length) return node;
  const keep = transfer ? tr : fy;
  return keep.length === 1 ? keep[0] : { ...node, children: keep };
}

/** "Any course", with nothing to narrow it. */
const isAnyCourse = (n: RuleNode) => {
  if (n.type !== "pattern" || !n.filter.any_course) return false;
  const { any_course: _a, ...rest } = n.filter as Record<string, unknown>;
  return Object.values(rest).every((v) => v == null);
};

/** Filter keys that only narrow a degree total by course size or school, not by subject. */
const TOTAL_KEYS = new Set(["any_course", "min_course_credits", "max_course_credits", "exclude_schools"]);
/** A child of a degree-total node: any course (perhaps sized), a cap over such courses, or "courses in the degree program". */
const isTotalChild = (n: RuleNode): boolean => {
  if (n.type === "max_from") return n.children.length > 0 && n.children.every(isTotalChild);
  if (n.type !== "pattern") return false;
  const f = n.filter as Record<string, unknown>;
  const keys = Object.keys(f).filter((k) => f[k] != null);
  if (f.any_course) return keys.every((k) => TOTAL_KEYS.has(k));
  return keys.length === 1 && keys[0] === "program_kind";
};
/** Smallest unit count read as a whole-degree total rather than a block of coursework. */
const DEGREE_TOTAL_MIN = 96;
/** The units of a degree-total node ("a minimum of 128 term units", ENG's "131 to 135 units"), else null. */
export const degreeTotalOf = (n: RuleNode): number | null =>
  n.type === "credits_from" && (n.credits ?? 0) >= DEGREE_TOTAL_MIN && n.children.length > 0 && n.children.every(isTotalChild) ? n.credits! : null;

/** "Proper electives" and similar: free electives, which the planner adds toward the degree total anyway. */
const FREE_ELECTIVES = /^\s*(have\s+)?(proper|free|general|open)\s+electives?\s*\.?\s*$/i;

const isLayerRef = (n: RuleNode) =>
  (n.type === "pattern" && !!n.filter.free_text && FREE_ELECTIVES.test(n.filter.free_text)) ||
  // a whole-degree total: the audit counts it against every course, so it is no block of the college's own
  degreeTotalOf(n) !== null ||
  (n.type === "pattern" && !!n.filter.free_text && LAYER_REFERENCE.test(n.filter.free_text)) ||
  // structured references to another set in the list ("completed all CGS course requirements", "University Policy")
  (n.type === "pattern" && ("program_id" in n.filter || "requirement_set" in n.filter)) ||
  // "Major Requirement": the major itself, which is its own set
  (n.type === "pattern" && "program_kind" in n.filter && Object.keys(n.filter).filter((k) => (n.filter as Record<string, unknown>)[k] != null).length === 1) ||
  // a unit total over any course: the audit counts the degree total itself (CGS's 63 units by year 2 is a plan check)
  (n.type === "credits_from" && n.children.length > 0 && n.children.every(isAnyCourse)) ||
  // the 128-unit total is counted by the audit itself
  (n.type === "credits_from" && n.children.every((c) => c.type === "pattern" && !!c.filter.free_text && LAYER_REFERENCE.test(c.filter.free_text)));

/** Nodes limited by `applies_to` to students outside the home school (e.g. "not in a MET degree program"). */
function dropNotApplicable(node: RuleNode, college: string): RuleNode | null {
  const applies = (node as { applies_to?: string }).applies_to;
  if (applies && new RegExp(`\\bnot in a ${college}\\b`, "i").test(applies)) return null;
  if ("children" in node && Array.isArray(node.children)) {
    const children = node.children.map((c) => dropNotApplicable(c, college)).filter((c): c is RuleNode => c !== null);
    return { ...node, children } as RuleNode;
  }
  return node;
}

const SEASON_DIGIT: Record<string, string> = { spring: "1", summer: "5", fall: "8" };
const termCode = (season: string, year: string) => `2${year.slice(2)}${SEASON_DIGIT[season.toLowerCase()]}`;

/** How a student came to BU: as a first-year, or as a transfer (transfer standing from credits earned elsewhere). */
export interface EntryType {
  transfer: boolean;
  /** Home college code ("MET", "CAS"); MET students take the transfer Hub. */
  college?: string;
}

/**
 * Whether a node's `applies_to` entry condition holds for a student who entered in `entryStrm`:
 * "entered before Fall 2025", "prior to Fall 2018", "entered Fall 2025 or later", "After Fall 2025",
 * and, with `who`, first-year or transfer entry ("entered as transfer student or MET student",
 * "incoming first-year students", "entered as first-year fall 2018 or later; transfer fall 2020 or later").
 * Other conditions are not about entry and always hold here.
 */
export function appliesForEntry(appliesTo: string | undefined, entryStrm: string, who?: EntryType): boolean {
  if (!appliesTo) return true;
  let text = appliesTo;
  if (who) {
    const met = who.college?.toUpperCase() === "MET";
    const asTransfer = who.transfer || met;
    // "first-year ...; transfer ...": keep the part for this student
    const parts = text.split(/;\s*/);
    if (parts.length > 1) text = parts.find((x) => (asTransfer ? /\btransfer\b/i : /\bfirst-year\b/i).test(x)) ?? text;
    else {
      const forTransfer = /\b(entered as|incoming) transfer\b/i.test(text);
      const forMet = /\bMET student/i.test(text);
      const forFirstYear = /\b(entered as|incoming) first-year\b/i.test(text);
      if (forTransfer || forMet) {
        if (!((forTransfer && who.transfer) || (forMet && met))) return false;
      } else if (forFirstYear && asTransfer) return false;
    }
  }
  const before = /\b(?:before|prior to)\s+(Fall|Spring|Summer)\s+(\d{4})\b/i.exec(text);
  if (before) return entryStrm < termCode(before[1], before[2]);
  const after = /\b(Fall|Spring|Summer)\s+(\d{4})\s+or later\b/i.exec(text) ?? /^\s*after\s+(Fall|Spring|Summer)\s+(\d{4})\b/i.exec(text);
  if (after) return entryStrm >= termCode(after[1], after[2]);
  return true;
}

/** The sets with every version written for another entry term, or another kind of entry, left out. */
export function setsForEntry(sets: RequirementSet[], entryStrm: string, who?: EntryType): RequirementSet[] {
  const prune = (node: RuleNode): RuleNode => {
    if (!("children" in node) || !Array.isArray(node.children)) return node;
    const children = node.children.filter((c) => appliesForEntry((c as { applies_to?: string }).applies_to, entryStrm, who)).map(prune);
    return children.length === node.children.length && children.every((c, i) => c === node.children[i]) ? node : ({ ...node, children } as RuleNode);
  };
  return sets.map((set) => {
    const tree = prune(set.tree);
    return tree === set.tree ? set : { ...set, tree };
  });
}

/**
 * Requirements taken every term in residence ("a music organization every term in residence, up to eight terms")
 * hold one term's share less for each term the student spends away from BU.
 */
export function setsForTermsAway(sets: RequirementSet[], away: number): RequirementSet[] {
  if (away <= 0) return sets;
  const less = (node: RuleNode): RuleNode => {
    const each = node.each_term ?? 0;
    let out = node;
    if (each > 0) {
      const off = each * away;
      if (node.type === "pattern" && node.count != null) out = { ...node, count: Math.max(0, node.count - off) };
      else if (node.type === "pattern" && node.credits != null) out = { ...node, credits: Math.max(0, node.credits - off) };
      else if (node.type === "credits_from") out = { ...node, credits: Math.max(0, node.credits - off) };
      else if (node.type === "n_of" && node.n != null) out = { ...node, n: Math.max(0, node.n - off) };
    }
    if (!("children" in out) || !Array.isArray(out.children)) return out;
    const children = out.children.map(less);
    return children.every((c, i) => c === (out as { children: RuleNode[] }).children[i]) ? out : ({ ...out, children } as RuleNode);
  };
  return sets.map((set) => {
    const tree = less(set.tree);
    return tree === set.tree ? set : { ...set, tree };
  });
}

/**
 * Units a variable-credit course carries for this student: applied lessons are "Var" in the Bulletin, and the
 * program's own outline gives one term's units (3 a term in Performance, 2 in Composition and Theory).
 */
export function termUnits(sets: RequirementSet[], catalog: Catalog): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (node: RuleNode) => {
    if (node.type === "credits_from" && (node.each_term ?? 0) > 0)
      for (const k of node.children)
        if (k.type === "course" && catalog.get(k.course)?.variableCredits && !out.has(k.course)) out.set(k.course, node.each_term!);
    if ("children" in node && Array.isArray(node.children)) node.children.forEach(walk);
  };
  for (const s of sets) walk(s.tree);
  return out;
}

/**
 * The majors a departmental honors program belongs to ("Honors in Economics" goes with the BA in Economics),
 * from its `honors_for` policy; empty for a program that sits beside any major (Kilachand, Questrom Honors).
 */
export function honorsFor(p: Pick<ProgramFile, "policies">): string[] {
  const ids = (p.policies ?? []).flatMap((x) => (Array.isArray(x.value?.honors_for) ? (x.value.honors_for as unknown[]) : []));
  return [...new Set(ids.filter((x): x is string => typeof x === "string"))];
}

const SCHOOL_ALIASES: Record<string, string> = { qst: "questrom", wed: "wheelock", sar: "sar" };
const schoolKey = (s: string) => SCHOOL_ALIASES[s.toLowerCase()] ?? s.toLowerCase();

// ---------------------------------------------------------------- builder

export function buildRequirements(sel: ProgramSelection, lib: RequirementLibrary): BuiltRequirements {
  const issues: BuildIssue[] = [];
  const sources: SetSource[] = [];
  const year = sel.catalogYear;
  const college = schoolKey(sel.college);
  if (sel.cgs && college === "cgs")
    issues.push({
      code: "CGS_CONTINUING_SCHOOL_MISSING",
      severity: "error",
      programs: [CGS_PROGRAM_ID],
      reason: "CGS students finish their degree in another school, so the college here is the school they continue into (CAS, COM, Questrom and others)",
    });
  else if (sel.cgs && !cgsPathwayTo(college, sel.majors[0]?.programId))
    issues.push({
      code: "CGS_NO_PATHWAY",
      severity: "warning",
      programs: [CGS_PROGRAM_ID, ...(sel.majors[0] ? [sel.majors[0].programId] : [])],
      reason: `CGS Academic Pathways lead into CAS majors and into chosen majors in COM, ENG, CDS, Sargent, Hospitality, Questrom and Wheelock; a CGS advisor plans a move into this one${college === "cfa" ? ", along with an audition or portfolio" : ""}`,
    });

  const programRows = (id: string) => lib.programs.filter((p) => p.program_id === id);
  const layerRows = (type: LayerSetFile["owner_type"], owner?: string) =>
    lib.layers.filter((l) => l.owner_type === type && (owner === undefined || schoolKey(l.owner_id) === owner));

  const fallbackNote = (name: string, got: string, ids: string[]) => {
    if (got === year) return;
    issues.push({
      code: "CATALOG_YEAR_FALLBACK",
      severity: "warning",
      programs: ids,
      reason: `BUPath has the ${got} Bulletin for ${name}, not ${year}, so its ${got} requirements are used`,
    });
  };

  // ---- programs
  type Chosen = { file: ProgramFile; role: "major" | "minor" | "special" | "accelerated"; mode?: MajorMode };
  const chosen: Chosen[] = [];
  const seenIds = new Set<string>();
  const take = (id: string, role: Chosen["role"], mode?: MajorMode) => {
    if (seenIds.has(id)) {
      issues.push({ code: "DUPLICATE_PROGRAM", severity: "error", programs: [id], reason: `${id} is selected more than once` });
      return;
    }
    seenIds.add(id);
    const file = pickYear(programRows(id), year);
    if (!file) {
      issues.push({ code: "PROGRAM_NOT_FOUND", severity: "error", programs: [id], reason: `No Bulletin year in BUPath's catalog lists ${id}` });
      return;
    }
    fallbackNote(file.name, file.catalog_year, [id]);
    if (!file.rule_tree) {
      issues.push({
        code: "PROGRAM_NO_RULES",
        severity: "error",
        programs: [id],
        reason: `${file.name} (${file.catalog_year}) has no requirement list in BUPath yet, so it is left out of the audit`,
      });
      return;
    }
    const kindOk =
      role === "major" ? ["major", "concentration", "specialization"].includes(file.kind)
      : role === "minor" ? file.kind === "minor"
      : role === "accelerated" ? file.kind === "accelerated"
      : true;
    if (!kindOk)
      issues.push({ code: "WRONG_PROGRAM_KIND", severity: "warning", programs: [id], reason: `${file.name} is a ${file.kind}, chosen as a ${role}` });
    chosen.push({ file, role, mode });
  };
  sel.majors.forEach((m, i) => take(m.programId, "major", i === 0 ? undefined : (m.mode ?? "double_major")));
  sel.minors.forEach((m) => take(m, "minor"));
  (sel.special ?? []).forEach((m) => take(m, "special"));
  if (sel.accelerated) take(sel.accelerated.programId, "accelerated");

  const majors = chosen.filter((c) => c.role === "major");
  const primary = majors[0];
  if (primary && schoolKey(primary.file.school_id) !== college)
    issues.push({
      code: "MAJOR_OUTSIDE_COLLEGE",
      severity: "warning",
      programs: [primary.file.program_id],
      reason: `${primary.file.name} is offered by ${primary.file.school_id.toUpperCase()}, not the home college ${college.toUpperCase()}`,
    });

  // ---- combination rules
  for (const a of chosen)
    for (const p of a.file.policies ?? []) {
      if (p.kind !== "forbidden_pairing" || typeof p.value?.other !== "string") continue;
      for (const b of chosen)
        if (b !== a && names(p.value.other as string, b.file))
          issues.push({
            code: "FORBIDDEN_PAIRING",
            severity: "error",
            programs: [a.file.program_id, b.file.program_id],
            reason: `${a.file.name} and ${b.file.name} cannot be combined. Bulletin: "${p.text}"`,
          });
    }
  for (const m of majors)
    for (const n of chosen.filter((c) => c.role === "minor"))
      if (fieldOf(m.file.name) && fieldOf(m.file.name) === fieldOf(n.file.name))
        issues.push({
          code: "MAJOR_MINOR_SAME_FIELD",
          severity: "warning",
          programs: [m.file.program_id, n.file.program_id],
          reason: `${m.file.name} and ${n.file.name} are in the same field; BU minors are meant to sit outside the major, and the university needs 12 units unique to each minor`,
        });
  for (const h of chosen.filter((c) => c.role === "special")) {
    const homes = honorsFor(h.file);
    if (homes.length && !majors.some((m) => homes.includes(m.file.program_id)))
      issues.push({
        code: "HONORS_MAJOR_MISSING",
        severity: "error",
        programs: [h.file.program_id],
        reason: `${h.file.name} is honors in the major, so it goes with ${homes.map((id) => programRows(id)[0]?.name ?? id).join(" or ")}`,
      });
  }
  for (const s of majors.filter((c) => c.file.kind === "specialization" || c.file.kind === "concentration"))
    for (const m of majors)
      if (m !== s && m.file.kind === "major" && m.file.school_id === s.file.school_id && fieldOf(m.file.name) === fieldOf(s.file.name) && m.file.degree === s.file.degree)
        issues.push({
          code: "SPECIALIZATION_WITH_ITS_MAJOR",
          severity: "error",
          programs: [m.file.program_id, s.file.program_id],
          reason: `${s.file.name} already includes the requirements of ${m.file.name}; choose one of them`,
        });

  // ---- sets
  const sets: RequirementSet[] = [];
  // the largest whole-degree total a layer states (ENG: 131); 128 unless a layer says more
  let layerTotal = 0;
  const totalIn = (n: RuleNode): number =>
    Math.max(degreeTotalOf(n) ?? 0, ...("children" in n && Array.isArray(n.children) ? n.children.map(totalIn) : [0]));
  const add = (set: RequirementSet, catalogYear: string, reason: string) => {
    sets.push(set);
    sources.push({ setId: set.id, name: set.name, layer: set.layer, requestedYear: year, catalogYear, sourceUrl: set.sourceUrl, reason });
  };
  // a program's "Hub elective" or "University Policy" row points at a layer the student already has:
  // that layer plans those courses, so the program keeps only its own requirements
  const isSetRef = (n: RuleNode) => n.type === "pattern" && ("requirement_set" in n.filter || "program_id" in n.filter);
  const fromProgram = (f: ProgramFile, layer: RequirementSet["layer"]): RequirementSet => ({
    id: `${f.program_id}@${f.catalog_year}`,
    layer,
    name: f.name,
    tree: stripReferences(f.rule_tree!, isSetRef) ?? { type: "all_of", children: [] },
    policies: policiesFrom(f.policies, f.bulletin_url),
    sourceUrl: f.bulletin_url ?? undefined,
  });
  const layerSet = (l: LayerSetFile, layer: RequirementSet["layer"]): RequirementSet | null => {
    let tree: RuleNode | null = l.rule_tree;
    if (tree) layerTotal = Math.max(layerTotal, totalIn(tree));
    if (tree) tree = stripReferences(tree, isLayerRef);
    if (tree) tree = dropNotApplicable(tree, college);
    return {
      id: l.id,
      layer,
      name: l.name,
      tree: tree ?? { type: "all_of", children: [] },
      policies: policiesFrom(l.policies, l.source_url),
      sourceUrl: l.source_url ?? undefined,
    };
  };
  const addLayer = (type: LayerSetFile["owner_type"], owner: string | undefined, layer: RequirementSet["layer"], label: string, reason: string) => {
    const l = pickYear(layerRows(type, owner), year);
    if (!l) {
      issues.push({ code: "LAYER_NOT_FOUND", severity: "warning", programs: [owner ?? type], reason: `BUPath has no ${label} requirements for any Bulletin year` });
      return;
    }
    fallbackNote(label, l.catalog_year, [l.id]);
    add(layerSet(l, layer)!, l.catalog_year, reason);
  };

  for (const m of majors)
    add(
      fromProgram(m.file, layerForProgramKind(m.file.kind)),
      m.file.catalog_year,
      m === primary ? "primary major" : m.mode === "dual_degree" ? "second degree's major" : "second major",
    );

  if (!(sel.cgs && college === "cgs"))
    addLayer("school", college, "college", `${college.toUpperCase()} college`, sel.cgs ? `the school after CGS (${college.toUpperCase()})` : `home college (${college.toUpperCase()})`);

  // ---- College of General Studies: its program of study and continuation rules, for years 1 and 2
  let cgs: CgsPath | undefined;
  if (sel.cgs) {
    const file = pickYear(programRows(CGS_PROGRAM_ID), year);
    if (!file?.rule_tree) {
      issues.push({ code: "PROGRAM_NOT_FOUND", severity: "error", programs: [CGS_PROGRAM_ID], reason: "BUPath's catalog has no CGS Program of Study for any Bulletin year" });
    } else {
      fallbackNote(file.name, file.catalog_year, [CGS_PROGRAM_ID]);
      // CGS is a school layer: its core overlays the HUB and the continuing school's sets
      const set = fromProgram(file, "college");
      set.name = `College of General Studies ${file.name}`;
      set.tree = withLondonSections(withPathwayScience(set.tree, sel.majors[0]?.programId));
      add(set, file.catalog_year, "College of General Studies core, years 1 and 2");
      cgs = { programSetId: set.id };
    }
    const before = sets.length;
    addLayer("school", "cgs", "college", "CGS college", "CGS rules for continuing into a degree school");
    if (cgs && sets.length > before) cgs.schoolSetId = sets[sets.length - 1].id;
  }

  let totalCredits = Math.max(BU_RULES.totalCredits, layerTotal);
  const otherSchools = new Set<string>();
  for (const m of majors.slice(1)) {
    const school = schoolKey(m.file.school_id);
    if (school === college || otherSchools.has(school)) continue;
    const policySays = (m.file.policies ?? []).some((p) => p.kind === "second_major_college_layer");
    if (m.mode === "dual_degree" || policySays) {
      otherSchools.add(school);
      addLayer("school", school, "college", `${school.toUpperCase()} college`, m.mode === "dual_degree" ? `dual degree in ${school.toUpperCase()}` : `the Bulletin applies ${school.toUpperCase()}'s college requirements to this second major`);
      issues.push({
        code: "SECOND_COLLEGE_LAYER_ADDED",
        severity: "info",
        programs: [m.file.program_id],
        reason:
          m.mode === "dual_degree"
            ? `A dual degree with ${m.file.name} adds ${school.toUpperCase()}'s college requirements and raises the total to ${DUAL_DEGREE_CREDITS} units`
            : `${m.file.name} brings ${school.toUpperCase()}'s college requirements with it`,
      });
      if (m.mode === "dual_degree") totalCredits = DUAL_DEGREE_CREDITS;
    } else {
      issues.push({
        code: "SECOND_COLLEGE_LAYER_SKIPPED",
        severity: "info",
        programs: [m.file.program_id],
        reason: `As a double major, ${m.file.name} counts toward the ${college.toUpperCase()} degree, so ${school.toUpperCase()}'s college requirements stay out; a dual degree would add them and 160 units`,
      });
    }
  }

  for (const n of chosen.filter((c) => c.role === "minor")) add(fromProgram(n.file, "minor"), n.file.catalog_year, "minor");
  for (const s of chosen.filter((c) => c.role === "special")) add(fromProgram(s.file, "special"), s.file.catalog_year, "special program");

  let accelerated: BuiltRequirements["accelerated"];
  const acc = chosen.find((c) => c.role === "accelerated");
  if (acc && sel.accelerated) {
    // The undergraduate half ("Complete the BA in Economics") is the major already in the list.
    const ugRef = (n: RuleNode) => n.type === "pattern" && !!n.filter.free_text && /^complete the (ba|bs|bachelor)/i.test(n.filter.free_text);
    const refs: string[] = [];
    const collect = (n: RuleNode) => {
      if (ugRef(n) && n.type === "pattern") refs.push(n.filter.free_text!.replace(/^complete the /i, ""));
      if ("children" in n && Array.isArray(n.children)) n.children.forEach(collect);
    };
    collect(acc.file.rule_tree!);
    for (const ref of refs)
      if (!majors.some((m) => norm(m.file.name).startsWith(norm(ref)) || norm(ref).startsWith(norm(m.file.name))))
        issues.push({
          code: "ACCELERATED_MAJOR_MISSING",
          severity: "error",
          programs: [acc.file.program_id],
          reason: `${acc.file.name} builds on the ${ref}, which is not among the chosen majors`,
        });
    const set = fromProgram(acc.file, "special");
    set.tree = stripReferences(set.tree, ugRef) ?? { type: "all_of", children: [] };
    set.graduateStartStrm = sel.accelerated.gradStartStrm;
    add(set, acc.file.catalog_year, "bachelor's-to-master's graduate requirements");
    accelerated = { gradSetId: set.id, gradStartStrm: sel.accelerated.gradStartStrm };
  }

  addLayer("hub", undefined, "hub", "BU Hub", "BU Hub, required of every bachelor's student");
  const hub = sets.find((x) => x.layer === "hub");
  if (hub) hub.tree = hubPath(hub.tree, !!sel.transfer);
  addLayer("university", undefined, "university", "university-wide", "university-wide bachelor's rules");
  for (const s of sets) s.tree = languageSequences(s.tree);

  // the degree school's writing courses take the CGS rhetoric courses that stand in for them
  if (cgs) for (const set of sets) if (set.id !== cgs.programSetId && set.id !== cgs.schoolSetId) set.tree = withCgsWriting(set.tree);
  return { sets, sources, issues, totalCredits, accelerated, cgs };
}
