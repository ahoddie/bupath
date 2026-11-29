/**
 * Everything the engine reads, loaded once per server process and kept in
 * module scope: the catalog (with its indexes), requirement files, abroad
 * programs, schedule history and the precomputed offering table.
 *
 * Source: local Supabase when it is reachable and a key is set
 * (BUPATH_SUPABASE_URL, BUPATH_SUPABASE_KEY), otherwise the scrape's JSON
 * folder (BUPATH_DATA, default ~/Desktop/bupath-data/data), read-only. The
 * offering table is also written to `.next/cache/bupath/` keyed by the data's
 * fingerprint, so a restart reads it back instead of recomputing.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  abroadProgramFromRow,
  addAbroadCourses,
  courseFromRow,
  offeringHistoryFromSections,
  abroadOnlyCourses,
  fillCatalogGaps,
  type AbroadRow,
  type CourseRow,
  type ProgramFile,
  type SectionRow,
  type TermRow,
} from "../adapters";
import { catalogIndex } from "../catalog-index";
import { backtestOfferings, fitOfferingModel, OFFERING_MODEL_VERSION, type OfferingModel } from "../offering";
import { buildOfferingTable, horizon, offeringLookup, type OfferingTable } from "../offering-table";
import type { OfferingLookup } from "../planner";
import type { LayerSetFile, RequirementLibrary } from "../requirements";
import type { ProgramListRow } from "../service";
import { coursesNamed, parseCode } from "../rules";
import { academicYear, termAt } from "../terms";
import type { AbroadProgram, Catalog, Course, OfferingHistory, RuleNode, Strm } from "../types";
import { DEFAULT_DATA_DIR } from "./load-bupath-data";

const ABROAD_ENROLLMENT = /\benrol\w* in (?:the )?BU.s Study Abroad\b/i;

export interface EngineData {
  source: "supabase" | "json";
  /**
   * Where course records came from: the Bulletin course list, or (while the
   * course scrape is missing) titles and units read from schedule sections
   * and requirement trees.
   */
  catalogSource: "bulletin" | "schedule" | "requirements";
  catalog: Catalog;
  library: RequirementLibrary;
  abroadPrograms: ReadonlyMap<string, AbroadProgram>;
  history: OfferingHistory | null;
  offeringTable: OfferingTable | null;
  offering: OfferingLookup;
  /** Catalog year the newest Bulletin covers. */
  currentCatalogYear: string;
  fingerprint: string;
  /** Milliseconds each load step took. */
  timings: Record<string, number>;
}

interface RawData {
  source: EngineData["source"];
  courses: CourseRow[];
  sections: SectionRow[];
  /** Precomputed offering records (Supabase view), used instead of sections when given. */
  offerings?: { course_code: string; strm: string; section_count: number; total_capacity: number | null; total_enrollment: number | null }[];
  terms: TermRow[];
  library: RequirementLibrary;
  abroad: AbroadRow[];
  fingerprint: string;
}

const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;
const YEAR_DIR = /^\d{4}-\d{4}$/;

// ---------------------------------------------------------------- JSON folder

function fingerprintOf(paths: string[]): string {
  let h = 0;
  for (const p of paths.sort()) {
    const s = statSync(p);
    for (const ch of `${p}:${s.size}:${s.mtimeMs}`) h = (h * 31 + ch.charCodeAt(0)) | 0;
  }
  return (h >>> 0).toString(36);
}

function readJsonSource(dir: string): RawData {
  const files: string[] = [];
  const cat = join(dir, "catalog");
  const years = existsSync(cat) ? readdirSync(cat).filter((y) => YEAR_DIR.test(y)).sort() : [];

  let courses: CourseRow[] = [];
  const all = join(cat, "courses_all.json");
  if (existsSync(all)) {
    files.push(all);
    courses = readJson<CourseRow[]>(all);
  } else {
    // per-year lists, newest year last so its record wins
    const byCode = new Map<string, CourseRow>();
    for (const y of years) {
      const p = join(cat, y, "courses.json");
      if (!existsSync(p)) continue;
      files.push(p);
      for (const r of readJson<CourseRow[]>(p)) {
        const prev = byCode.get(r.code);
        byCode.set(r.code, { ...r, catalog_years: [...new Set([...(prev?.catalog_years ?? []), ...(r.catalog_years ?? [y])])].sort() });
      }
    }
    courses = [...byCode.values()];
  }

  const library: RequirementLibrary = { layers: [], programs: [] };
  for (const y of years) {
    const sets = join(cat, y, "requirement_sets");
    if (existsSync(sets))
      for (const f of readdirSync(sets).filter((x) => x.endsWith(".json")).sort()) {
        files.push(join(sets, f));
        library.layers.push(readJson<LayerSetFile>(join(sets, f)));
      }
    const progs = join(cat, y, "programs");
    if (existsSync(progs)) {
      // one file per program: a stray copy ("x 2.json") loses to the file named for its id,
      // and a hand-drafted tree beats an automatic draft
      const best = new Map<string, { p: ProgramFile; rank: number }>();
      for (const f of readdirSync(progs).filter((x) => x.endsWith(".json")).sort()) {
        files.push(join(progs, f));
        const p = readJson<ProgramFile>(join(progs, f));
        const id = p.program_id ?? f.slice(0, -5);
        const rank = (f === `${id}.json` ? 2 : 0) + (String(p.requirement_status ?? "").startsWith("hand") ? 1 : 0);
        if ((best.get(id)?.rank ?? -1) < rank) best.set(id, { p, rank });
      }
      for (const { p } of best.values()) library.programs.push({ ...p, catalog_year: p.catalog_year ?? y });
    }
  }

  const sched = join(dir, "schedule");
  let terms: TermRow[] = [];
  const sections: SectionRow[] = [];
  if (existsSync(join(sched, "terms.json"))) {
    files.push(join(sched, "terms.json"));
    terms = readJson<TermRow[]>(join(sched, "terms.json"));
    for (const f of readdirSync(sched).filter((x) => /^\d{4}\.json$/.test(x)).sort()) {
      files.push(join(sched, f));
      for (const s of readJson<SectionRow[]>(join(sched, f))) sections.push(s);
    }
  }
  // a term file that is still empty is not evidence yet
  const withSections = new Set(sections.map((s) => s.strm));
  terms = terms.map((t) => ({ ...t, complete: (t.complete ?? true) && withSections.has(t.strm) }));

  const abroadPath = join(cat, "abroad_programs.json");
  const abroad = existsSync(abroadPath) ? (files.push(abroadPath), readJson<AbroadRow[]>(abroadPath)) : [];

  return { source: "json", courses, sections, terms, library, abroad, fingerprint: `json-${fingerprintOf(files)}` };
}

// ---------------------------------------------------------------- local Supabase (PostgREST, no client library)

/** Reads PostgREST tables: whole tables in 1000-row pages, every request sharing one small pool. */
function supabaseReader(url: string, key: string) {
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  const page = 1000; // PostgREST's row cap per request on Supabase
  // every request shares one pool, so Supabase sees a handful at a time
  let slots = 10;
  const waiting: (() => void)[] = [];
  const pooled = async <R>(job: () => Promise<R>): Promise<R> => {
    if (slots > 0) slots--;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await job();
    } finally {
      const go = waiting.shift();
      if (go) go();
      else slots++;
    }
  };
  const fetchPage = <T>(path: string, from: number, count = false) =>
    pooled(async () => {
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(`${url}/rest/v1/${path}`, {
          headers: { ...headers, Range: `${from}-${from + page - 1}`, "Range-Unit": "items", ...(count ? { Prefer: "count=exact" } : {}) },
        });
        // a busy moment: wait a little longer each time, then ask again
        // (a build's workers all read at once, so the waits run to about 25 seconds in all)
        if (res.status >= 500 && attempt < 6) {
          await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
          continue;
        }
        if (!res.ok) throw new Error(`Supabase ${path}: ${res.status}`);
        const total = Number(res.headers.get("content-range")?.split("/")[1]);
        return { rows: (await res.json()) as T[], total };
      }
    });
  // the first page brings the row count; the rest come in parallel, kept in order
  const all = async <T>(path: string): Promise<T[]> => {
    const first = await fetchPage<T>(path, 0, true);
    if (!Number.isFinite(first.total)) {
      // no count: read on one page at a time until a short page
      const out = [...first.rows];
      for (let from = page, rows = first.rows; rows.length === page; from += page) out.push(...(rows = (await fetchPage<T>(path, from)).rows));
      return out;
    }
    const starts: number[] = [];
    for (let from = page; from < first.total; from += page) starts.push(from);
    const pages = await Promise.all(starts.map((from) => fetchPage<T>(path, from).then((r) => r.rows)));
    return first.rows.concat(...pages);
  };
  return all;
}

/**
 * The program list alone, straight from Supabase: three small reads (about 2,000 rows) in place of the
 * whole catalog, so the program picker opens while the rest loads. Null when Supabase is not configured
 * or does not answer.
 */
export async function readSupabaseProgramList(): Promise<{ rows: ProgramListRow[]; currentCatalogYear: string } | null> {
  const url = process.env.BUPATH_SUPABASE_URL, key = process.env.BUPATH_SUPABASE_KEY;
  if (!url || !key) return null;
  try {
    const all = supabaseReader(url, key);
    const [programs, sets, honors] = await Promise.all([
      all<{ id: string; school_id: string; kind: string; degree: string | null; name: string }>("programs?select=id,school_id,kind,degree,name&order=id"),
      all<{ owner_type: string; owner_id: string; catalog_year: string; root_rule_id: number | null }>("requirement_sets?select=owner_type,owner_id,catalog_year,root_rule_id&order=id"),
      all<{ scope: string; catalog_year: string; honors_for: unknown }>("program_policies?select=scope,catalog_year,honors_for:value->honors_for&value->honors_for=not.is.null"),
    ]);
    const honorsOf = new Map<string, string[]>();
    for (const h of honors) {
      const k = `${h.scope}@${h.catalog_year}`;
      const ids = Array.isArray(h.honors_for) ? h.honors_for.filter((x): x is string => typeof x === "string") : [];
      honorsOf.set(k, [...new Set([...(honorsOf.get(k) ?? []), ...ids])]);
    }
    const byId = new Map(programs.map((p) => [p.id, p]));
    const rows: ProgramListRow[] = sets
      .filter((x) => x.owner_type === "program")
      .map((x) => {
        const p = byId.get(x.owner_id);
        return {
          program_id: x.owner_id, catalog_year: x.catalog_year, name: p?.name ?? x.owner_id, kind: p?.kind ?? "major",
          school_id: p?.school_id ?? x.owner_id.split("-")[0], degree: p?.degree ?? null, hasRules: x.root_rule_id != null,
          honorsFor: honorsOf.get(`${x.owner_id}@${x.catalog_year}`) ?? [],
        };
      });
    const years = [...new Set(sets.map((x) => x.catalog_year))].sort();
    return { rows, currentCatalogYear: years[years.length - 1] ?? academicYear(termAt(new Date())) };
  } catch {
    return null;
  }
}

async function readSupabaseSource(url: string, key: string): Promise<RawData> {
  const all = supabaseReader(url, key);
  type OfferingRow = NonNullable<RawData["offerings"]>[number];
  // course_offering_totals holds the sums; a project loaded before it existed has only the view, which
  // sums every section on each read, so the view is read a term at a time to keep each page quick
  const offeringsByTerm = async (): Promise<OfferingRow[]> => {
    const strms = (await all<{ strm: string }>("terms?select=strm&order=strm")).map((t) => t.strm);
    const perTerm = await Promise.all(
      strms.map((strm) => all<OfferingRow>(`course_offerings?select=course_code,strm,section_count,total_capacity,total_enrollment&strm=eq.${strm}&order=course_code`)),
    );
    return perTerm.flat().sort((a, b) => (a.course_code < b.course_code ? -1 : a.course_code > b.course_code ? 1 : a.strm < b.strm ? -1 : a.strm > b.strm ? 1 : 0));
  };
  type SetRow = { id: string; owner_type: string; owner_id: string; catalog_year: string; name: string; source_url: string; status: string; root_rule_id: number | null };
  type PolicyRow = { catalog_year: string; scope: string; kind: string; value: Record<string, unknown>; text: string };
  type ProgramRow = { id: string; school_id: string; kind: string; degree: string | null; name: string };
  const [courses, offerings, terms, sets, rules, policies, programs, abroad] = await Promise.all([
    all<CourseRow>("courses?select=*&order=code"),
    all<OfferingRow>("course_offering_totals?select=course_code,strm,section_count,total_capacity,total_enrollment&order=course_code,strm").catch(() => offeringsByTerm()),
    all<TermRow>("terms?select=*&order=strm"),
    all<SetRow>("requirement_sets?select=id,owner_type,owner_id,catalog_year,name,source_url,status,root_rule_id&order=id"),
    all<{ id: number; tree: RuleNode }>("rules?select=id,tree&order=id"),
    all<PolicyRow>("program_policies?select=catalog_year,scope,kind,value,text&order=id"),
    all<ProgramRow>("programs?select=id,school_id,kind,degree,name&order=id"),
    all<AbroadRow>("abroad_programs?select=*&order=id"),
  ]);
  const treeOf = new Map(rules.map((r) => [r.id, r.tree]));
  const policiesFor = (scope: string, year: string) => policies.filter((p) => p.scope === scope && p.catalog_year === year).map((p) => ({ kind: p.kind, text: p.text, value: p.value }));
  const programById = new Map(programs.map((p) => [p.id, p]));
  const library: RequirementLibrary = { layers: [], programs: [] };
  for (const s of sets) {
    const tree = s.root_rule_id != null ? (treeOf.get(s.root_rule_id) ?? null) : null;
    if (s.owner_type === "program") {
      const p = programById.get(s.owner_id);
      library.programs.push({
        program_id: s.owner_id,
        school_id: p?.school_id ?? s.owner_id.split("-")[0],
        name: p?.name ?? s.name,
        kind: p?.kind ?? "major",
        degree: p?.degree ?? null,
        catalog_year: s.catalog_year,
        bulletin_url: s.source_url,
        requirement_status: s.status,
        rule_tree: tree,
        policies: policiesFor(s.owner_id, s.catalog_year),
      });
    } else
      library.layers.push({
        id: s.id,
        owner_type: s.owner_type as LayerSetFile["owner_type"],
        owner_id: s.owner_id,
        catalog_year: s.catalog_year,
        name: s.name,
        source_url: s.source_url,
        status: s.status,
        rule_tree: tree,
        policies: policiesFor(s.owner_id, s.catalog_year),
      });
  }
  const ran = new Set(offerings.map((o) => o.strm));
  return {
    source: "supabase",
    courses,
    sections: [],
    offerings,
    terms: terms.map((t) => ({ ...t, complete: (t.sections_captured ?? 0) > 0 && ran.has(t.strm) })),
    library,
    abroad,
    fingerprint: `supabase-${courses.length}-${offerings.length}-${sets.length}`,
  };
}

async function supabaseReachable(url: string, key: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/rest/v1/catalog_years?select=year&limit=1`, { headers: { apikey: key }, signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- assembly

/** Course records from schedule sections and requirement trees, for when the Bulletin course list is missing. */
function provisionalCourses(raw: RawData): { courses: Course[]; from: EngineData["catalogSource"] } {
  const rows = new Map<string, CourseRow>();
  // Bulletin years stay empty: a schedule term says a course ran, not which Bulletins list it
  const add = (code: string, title: string, units: number | null, hub: string[]) => {
    const p = parseCode(code);
    if (!p) return;
    const prev = rows.get(code);
    rows.set(code, {
      code,
      school_prefix: p.school,
      dept: p.dept,
      number: p.number,
      level: Math.floor(p.numeric / 100) * 100,
      title: prev?.title && prev.title !== code ? prev.title : title,
      credits: prev?.credits ?? units,
      hub_units: [...new Set([...(prev?.hub_units ?? []), ...hub])].sort(),
    });
  };
  for (const s of raw.sections as (SectionRow & { title?: string; units?: string; hub_units?: string[]; career?: string })[]) {
    if (s.career && s.career !== "UGRD" && s.career !== "GRAD") continue;
    const u = Number(s.units);
    add(s.course_code, s.title ?? s.course_code, Number.isFinite(u) && u > 0 ? u : null, s.hub_units ?? []);
  }
  const fromSchedule = rows.size > 0;
  for (const p of raw.library.programs) if (p.rule_tree) for (const code of coursesNamed(p.rule_tree)) if (!rows.has(code)) add(code, code, null, []);
  for (const l of raw.library.layers) if (l.rule_tree) for (const code of coursesNamed(l.rule_tree)) if (!rows.has(code)) add(code, code, null, []);
  return { courses: [...rows.values()].map(courseFromRow), from: fromSchedule ? "schedule" : "requirements" };
}

function cachePath(fingerprint: string): string {
  return join(process.cwd(), ".next", "cache", "bupath", `offering-${fingerprint}.json`);
}

function readCachedTable(fingerprint: string): OfferingTable | null {
  try {
    const t = readJson<OfferingTable>(cachePath(fingerprint));
    return t.fingerprint === fingerprint ? t : null;
  } catch {
    return null;
  }
}

function writeCachedTable(t: OfferingTable) {
  try {
    const p = cachePath(t.fingerprint);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, JSON.stringify(t));
  } catch {
    // a read-only disk only costs the next start a recompute
  }
}

export interface LoadOptions {
  dataDir?: string;
  /** The term "now" falls in (default: today's). The offering table starts here. */
  now?: Strm;
  /** Years of terms the offering table covers (default 6). */
  horizonYears?: number;
  /** Skip the on-disk offering table cache. */
  noDiskCache?: boolean;
  supabase?: { url: string; key: string } | null;
}

export async function loadEngineData(o: LoadOptions = {}): Promise<EngineData> {
  const timings: Record<string, number> = {};
  const lap = (name: string, t0: number) => (timings[name] = Math.round(performance.now() - t0));
  let t0 = performance.now();

  const sb =
    o.supabase === undefined
      ? process.env.BUPATH_SUPABASE_URL && process.env.BUPATH_SUPABASE_KEY
        ? { url: process.env.BUPATH_SUPABASE_URL, key: process.env.BUPATH_SUPABASE_KEY }
        : null
      : o.supabase;
  const raw = sb && (await supabaseReachable(sb.url, sb.key)) ? await readSupabaseSource(sb.url, sb.key) : readJsonSource(o.dataDir ?? DEFAULT_DATA_DIR);
  lap("read", t0);

  t0 = performance.now();
  let courses: Course[];
  let catalogSource: EngineData["catalogSource"] = "bulletin";
  if (raw.courses.length) courses = raw.courses.map(courseFromRow);
  else ({ courses, from: catalogSource } = provisionalCourses(raw));
  const catalog = new Map(courses.map((c) => [c.code, c]));
  for (const code of abroadOnlyCourses(raw.sections)) {
    const c = catalog.get(code);
    if (c) c.abroadOnly = true;
  }
  // a course for students on a BU Study Abroad program ("Enrollment in BU's Study Abroad Shanghai Programs")
  // runs there only
  for (const c of catalog.values()) if (ABROAD_ENROLLMENT.test(c.prerequisitesRaw ?? "")) c.abroadOnly = true;
  fillCatalogGaps(catalog, raw.sections, raw.library.programs.map((p) => p.rule_tree));
  const abroadPrograms = new Map(raw.abroad.map((r) => [r.id, abroadProgramFromRow(r)]));
  // courses only an abroad program lists join the catalog before it is indexed
  addAbroadCourses(catalog, abroadPrograms.values());
  catalogIndex(catalog);
  const years = [...new Set(raw.library.programs.map((p) => p.catalog_year).concat(raw.library.layers.map((l) => l.catalog_year)))].sort();
  const currentCatalogYear = years[years.length - 1] ?? academicYear(termAt(new Date()));
  lap("index", t0);

  t0 = performance.now();
  let history: OfferingHistory | null = null;
  if (raw.offerings) {
    const byCourse = new Map<string, { course: string; strm: string; sectionCount: number; totalCapacity: number | null; totalEnrollment: number | null }[]>();
    for (const r of raw.offerings) {
      const list = byCourse.get(r.course_code) ?? [];
      list.push({ course: r.course_code, strm: r.strm, sectionCount: r.section_count, totalCapacity: r.total_capacity, totalEnrollment: r.total_enrollment });
      byCourse.set(r.course_code, list);
    }
    const obs = offeringHistoryFromSections([], raw.terms, currentCatalogYear);
    history = { ...obs, byCourse };
  } else if (raw.terms.length) history = offeringHistoryFromSections(raw.sections, raw.terms, currentCatalogYear);
  if (history && !history.terms.some((t) => t.complete)) history = null;
  lap("history", t0);

  t0 = performance.now();
  const now = o.now ?? termAt(new Date());
  const terms = horizon(now, o.horizonYears ?? 6);
  const fingerprint = `${raw.fingerprint}-${now}-${terms.length}-m${OFFERING_MODEL_VERSION}`;
  // a course a current program page requires ("WED CH 555 Student Teaching Practicum") is in that Bulletin
  const programNamed = new Set(raw.library.programs.filter((p) => p.catalog_year === currentCatalogYear && p.rule_tree).flatMap((p) => [...coursesNamed(p.rule_tree as RuleNode)]));
  let model: OfferingModel | (() => OfferingModel) | null = null;
  let offeringTable: OfferingTable | null = null;
  if (history) {
    offeringTable = o.noDiskCache ? null : readCachedTable(fingerprint);
    if (!offeringTable) {
      // calibrate on the newest complete academic year that has a year before it
      const ays = [...new Set(history.terms.filter((t) => t.complete).map((t) => academicYear(t.strm)))].sort();
      const calYear = [...ays].reverse().find((y) => ays.includes(`${Number(y.slice(0, 4)) - 1}-${y.slice(0, 4)}`));
      const calibration = calYear ? backtestOfferings(history, { fitThrough: calYear, testYear: calYear, catalog }).calibration : null;
      model = fitOfferingModel(history, { catalog, calibration, programNamed });
      offeringTable = buildOfferingTable(model, [...catalog.keys(), ...history.byCourse.keys()], terms, fingerprint);
      if (!o.noDiskCache) writeCachedTable(offeringTable);
    } else {
      const h = history;
      const cal = offeringTable.calibration ?? null;
      model = () => fitOfferingModel(h, { catalog, calibration: cal, programNamed });
    }
  }
  lap("offerings", t0);

  return {
    source: raw.source,
    catalogSource,
    catalog,
    library: raw.library,
    abroadPrograms,
    history,
    offeringTable,
    offering: offeringLookup(offeringTable, model),
    currentCatalogYear,
    fingerprint,
    timings,
  };
}

const KEY = Symbol.for("bupath.engineData");
type Holder = { [KEY]?: Promise<EngineData> };

/** The process-wide data, loaded on first use (kept across hot reloads in development). */
export function engineData(o: LoadOptions = {}): Promise<EngineData> {
  const g = globalThis as Holder;
  if (!g[KEY]) {
    g[KEY] = loadEngineData(o);
    g[KEY].catch(() => delete g[KEY]);
  }
  return g[KEY]!;
}

/** Use this data for the rest of the process (tests, or data built elsewhere). */
export function setEngineData(data: EngineData) {
  (globalThis as Holder)[KEY] = Promise.resolve(data);
}
