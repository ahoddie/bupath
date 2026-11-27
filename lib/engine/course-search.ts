/**
 * Course search: a ranked, typo-tolerant lookup over the catalog. Plain
 * counting and edit distance, no learned model.
 *
 * Build: every title and description is split into words (lowercased,
 * accents folded, light plural stemming, roman numerals as digits). Words map
 * to the courses that hold them, a sorted word list answers prefixes, and a
 * trigram map over title words finds typo candidates. Built once per catalog
 * object and kept in a WeakMap.
 *
 * Query: the words are read left to right for code forms ("cas ec 101",
 * "econ 101", "cs111"), BU Hub names ("qr2", "writing intensive") and
 * department names ("comp sci"). Each remaining word is matched against title
 * words exactly, as a prefix, through the synonym table, or within a
 * length-scaled Damerau-Levenshtein distance, and against description words
 * at a lower weight. A course scores per query word by its best match, then
 * ranks by tier: exact code, whole title, title phrase, every word in the
 * title, every word somewhere, then partial matches. Ties go to courses in
 * the current Bulletin, offered recently, with more sections, at a lower level.
 */
import {
  DEPT_ALIASES,
  HUB_ALIASES,
  HUB_FAMILIES,
  INTRO_WORDS,
  QUERY_FILLER,
  SCHOOL_ALIASES,
  STOPWORDS,
  SYNONYMS,
} from "./course-search-terms";
import { parseStrm } from "./terms";
import { matchesFilter } from "./rules";
import type { Catalog, Course, OfferingHistory, PatternFilter } from "./types";

// ---------------------------------------------------------------- words

const ROMAN: Record<string, string> = { i: "1", ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10" };
const WORD = /\p{L}+|\p{N}+/gu;

export const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Light plural stemming, applied the same way to titles and queries. */
export function stem(w: string): string {
  if (ROMAN[w]) return ROMAN[w];
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

export interface Word { raw: string; stem: string; start: number; end: number }

/** Words of a string with their offsets in it. Apostrophes join ("life's" -> "lifes"). */
export function words(s: string): Word[] {
  const out: Word[] = [];
  const src = s.replace(/['’]/g, "\u0000");
  for (const m of src.matchAll(WORD)) {
    const raw = fold(m[0]);
    out.push({ raw, stem: stem(raw), start: m.index!, end: m.index! + m[0].length });
  }
  // rejoin "life" "s" split by an apostrophe
  for (let i = out.length - 1; i > 0; i--)
    if (out[i].start === out[i - 1].end + 1 && src[out[i - 1].end] === "\u0000" && /^\p{L}+$/u.test(out[i].raw)) {
      const raw = out[i - 1].raw + out[i].raw;
      out.splice(i - 1, 2, { raw, stem: stem(raw), start: out[i - 1].start, end: out[i].end });
    }
  return out;
}

/** Description words: a faster pass with no offsets, letters only, three or more. */
function descWords(s: string): string[] {
  const f = /^[\x00-\x7f]*$/.test(s) ? s.toLowerCase() : fold(s);
  const out: string[] = [];
  for (const w of f.replace(/'/g, "").match(/[a-z]{3,}/g) ?? []) if (!STOPWORDS.has(w)) out.push(stem(w));
  return out;
}

const content = (ws: Word[]) => ws.filter((w) => !STOPWORDS.has(w.raw));
const phrase = (s: string) => content(words(s)).map((w) => w.stem);

/**
 * Optimal string alignment distance (Damerau-Levenshtein with adjacent
 * transpositions) of `a` against `b` and against the closest prefix of `b`.
 * Gives up past `max` and returns max + 1.
 */
export function editDistance(a: string, b: string, max: number): { full: number; prefix: number } {
  const n = a.length;
  const m = Math.min(b.length, n + max);
  let prev2 = new Array<number>(m + 1).fill(0);
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  let cur = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    let rowMin = i;
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return { full: max + 1, prefix: max + 1 };
    [prev2, prev, cur] = [prev, cur, prev2];
  }
  let prefix = max + 1;
  for (let j = 0; j <= m; j++) prefix = Math.min(prefix, prev[j]);
  const full = b.length <= n + max ? prev[b.length] : max + 1;
  return { full: Math.min(full, max + 1), prefix };
}

/** Edits allowed for a query word of this length. */
export const typoLimit = (n: number) => (n < 4 ? 0 : n <= 6 ? 1 : n <= 10 ? 2 : 3);

function trigrams(w: string): string[] {
  const p = `^^${w}$`;
  const out: string[] = [];
  for (let i = 0; i + 3 <= p.length; i++) out.push(p.slice(i, i + 3));
  return out;
}

// ---------------------------------------------------------------- index

/** An abroad copy stays out of lists; a lettered schedule code shows only where its home course is filtered out. */
const shown = (doc: Doc, allowed: Uint8Array | null) =>
  !doc.hidden && (doc.home === undefined || (!!allowed && !allowed[doc.home]));


interface Doc {
  course: Course;
  /** "CAS EC" */
  dept: string;
  /** "101" lowercase */
  num: string;
  /** Title content words, stemmed, in order */
  seq: number[];
  /** Distinct title word ids */
  titleTerms: Set<number>;
  /** Ranking nudge from Bulletin, schedule and level (about 0 to 50) */
  boost: number;
  /** Abroad-only copy of a course that also runs at home */
  hidden: boolean;
  /** A lettered schedule code's home course (CAS CH 101S -> CAS CH 101) */
  home?: number;
}

interface Alias { toks: string[]; docs: Int32Array; weight: number; code?: boolean }

export interface CourseSearchIndex {
  docs: Doc[];
  byCode: Map<string, number>;
  termId: Map<string, number>;
  terms: string[];
  titlePost: number[][];
  descPost: number[][];
  /** Term ids sorted by term text, for prefix ranges */
  sorted: number[];
  tri: Map<string, number[]>;
  depts: Map<string, number[]>;
  deptOnly: Map<string, number[]>;
  schools: Map<string, number[]>;
  hubs: Map<string, number[]>;
  /** Level bucket ("100" to "400", "500" for graduate courses) -> courses */
  levels: Map<string, number[]>;
  /** "fall", "spring", "summer" -> courses the schedule shows running in that season */
  seasons: Map<string, number[]>;
  /** Courses with no prerequisites listed */
  open: number[];
  intro: Int32Array;
  deptAliases: Alias[];
  hubAliases: Alias[];
  schoolAlias: Map<string, string>;
  synonyms: Map<string, string[][]>;
  buildMs: number;
}

export interface SearchSignals {
  /** Catalog year of the newest Bulletin, e.g. "2026-2027". */
  currentCatalogYear?: string;
  /** Schedule history: courses that ran lately rank a little higher. */
  history?: OfferingHistory | null;
}

const cache = new WeakMap<Catalog, CourseSearchIndex>();

function push(m: Map<string, number[]>, k: string, v: number) {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
}

/** Section counts over the last six captured terms, per course. */
function recentSections(history: OfferingHistory | null | undefined): Map<string, number> | null {
  if (!history) return null;
  const recent = new Set(history.terms.filter((t) => t.complete).map((t) => t.strm).sort().slice(-6));
  const out = new Map<string, number>();
  for (const [code, recs] of history.byCourse) {
    let n = 0;
    for (const r of recs) if (recent.has(r.strm)) n += Math.max(1, r.sectionCount);
    if (n) out.set(code, n);
  }
  return out;
}

export function courseSearchIndex(catalog: Catalog, signals: SearchSignals = {}): CourseSearchIndex {
  const hit = cache.get(catalog);
  if (hit) return hit;
  const t0 = performance.now();
  const termId = new Map<string, number>();
  const terms: string[] = [];
  const titlePost: number[][] = [];
  const descPost: number[][] = [];
  const id = (t: string) => {
    let k = termId.get(t);
    if (k === undefined) {
      k = terms.length;
      termId.set(t, k);
      terms.push(t);
      titlePost.push([]);
      descPost.push([]);
    }
    return k;
  };
  const sections = recentSections(signals.history);
  const docs: Doc[] = [];
  const byCode = new Map<string, number>();
  const depts = new Map<string, number[]>();
  const deptOnly = new Map<string, number[]>();
  const schools = new Map<string, number[]>();
  const hubs = new Map<string, number[]>();
  const intro: number[] = [];
  const levels = new Map<string, number[]>();
  const seasons = new Map<string, number[]>();
  const open: number[] = [];
  const ranIn = new Map<string, Set<string>>();
  if (signals.history) for (const [code, recs] of signals.history.byCourse) {
    const set = new Set<string>();
    for (const r of recs) { const s = parseStrm(r.strm).season; set.add(s.startsWith("summer") ? "summer" : s); }
    ranIn.set(code, set);
  }

  for (const c of [...catalog.values()].sort((a, b) => a.code.localeCompare(b.code))) {
    const d = docs.length;
    const seq = phrase(c.title).map(id);
    const titleTerms = new Set(seq);
    for (const t of titleTerms) titlePost[t].push(d);
    if (c.description) {
      const seen = new Set<number>();
      for (const w of descWords(c.description)) {
        const t = id(w);
        if (!titleTerms.has(t) && !seen.has(t)) {
          seen.add(t);
          descPost[t].push(d);
        }
      }
    }
    const current = !!signals.currentCatalogYear && c.catalogYears.includes(signals.currentCatalogYear);
    const secs = sections?.get(c.code) ?? 0;
    const level = c.level || Math.floor(Number.parseInt(c.number, 10) / 100) * 100 || 0;
    const boost =
      (current ? 12 : c.catalogYears.length ? 6 : 0) +
      (secs ? 8 + Math.min(14, 3 * Math.log2(1 + secs)) : 0) +
      (level < 500 ? 8 : 0) -
      Math.min(9, level / 100) * 1.5 +
      (c.description ? 2 : 0) -
      (/[a-z]$/i.test(c.number) ? 6 : 0);
    docs.push({ course: c, dept: `${c.schoolPrefix} ${c.dept}`, num: c.number.toLowerCase(), seq, titleTerms, boost, hidden: false });
    byCode.set(c.code, d);
    push(depts, `${c.schoolPrefix} ${c.dept}`, d);
    push(deptOnly, c.dept, d);
    push(schools, c.schoolPrefix, d);
    for (const h of c.hubUnits) push(hubs, h, d);
    if (level > 0 && level <= 100) intro.push(d);
    if (level > 0) push(levels, String(Math.min(500, level)), d);
    for (const s of ranIn.get(c.code) ?? []) push(seasons, s, d);
    if (!c.prerequisites && !c.prerequisitesRaw?.trim()) open.push(d);
  }

  // abroad-only copies of a home course: the same department's number or title, or a specific
  // title (held by at most three home courses, so "International Course" stays) anywhere
  const base = (d: Doc) => `${d.dept} #${d.num.replace(/[a-z]+$/, "")}`;
  const named = (d: Doc) => `${d.dept} ${d.seq.join(" ")}`;
  const homeDocs = docs.filter((d) => !d.course.abroadOnly);
  const home = new Set(homeDocs.flatMap((d) => [base(d), named(d)]));
  const titleCount = new Map<string, number>();
  for (const d of homeDocs) titleCount.set(d.seq.join(" "), (titleCount.get(d.seq.join(" ")) ?? 0) + 1);
  for (const d of docs) {
    if (!d.course.abroadOnly) continue;
    const same = titleCount.get(d.seq.join(" ")) ?? 0;
    if (home.has(base(d)) || home.has(named(d)) || (same > 0 && same <= 3 && d.seq.length >= 2)) d.hidden = true;
  }

  // a lettered schedule code (CAS CH 101S) lists under its home course, which picks up the seasons it ran
  for (let d = 0; d < docs.length; d++) {
    const v = docs[d].course.variantOf;
    const h = v === undefined ? undefined : byCode.get(v);
    if (h === undefined) continue;
    docs[d].home = h;
    const own = ranIn.get(v!) ?? new Set<string>();
    ranIn.set(v!, own);
    for (const s of ranIn.get(docs[d].course.code) ?? []) if (!own.has(s)) { own.add(s); push(seasons, s, h); }
  }

  const sorted = terms.map((_, i) => i).sort((a, b) => (terms[a] < terms[b] ? -1 : terms[a] > terms[b] ? 1 : 0));
  const tri = new Map<string, number[]>();
  for (let t = 0; t < terms.length; t++) if (titlePost[t].length && terms[t].length >= 3) for (const g of new Set(trigrams(terms[t]))) push(tri, g, t);

  const docsOf = (codes: string[]) => {
    const set = new Set<number>();
    for (const code of codes) {
      const parts = code.split(" ");
      const list = parts.length === 2 ? depts.get(code) : (schools.get(code) ?? deptOnly.get(code));
      for (const d of list ?? []) set.add(d);
    }
    return Int32Array.from([...set].sort((a, b) => a - b));
  };
  const deptAliases: Alias[] = Object.entries(DEPT_ALIASES).map(([name, codes]) => ({ toks: phrase(name), docs: docsOf(codes), weight: 0.7 }));
  const hubAliases: Alias[] = [];
  const hubDocs = (units: string[]) => Int32Array.from([...new Set(units.flatMap((u) => hubs.get(u) ?? []))].sort((a, b) => a - b));
  for (const [unit, names] of Object.entries(HUB_ALIASES))
    for (const n of [unit, ...names]) hubAliases.push({ toks: phrase(n), docs: hubDocs([unit]), weight: 1, code: n === unit });
  for (const [name, units] of Object.entries(HUB_FAMILIES)) hubAliases.push({ toks: phrase(name), docs: hubDocs(units), weight: 0.95, code: !name.includes(" ") });
  const schoolAlias = new Map<string, string>(Object.entries(SCHOOL_ALIASES).map(([k, v]) => [phrase(k).join(" "), v]));
  for (const s of schools.keys()) schoolAlias.set(s.toLowerCase(), s);
  const synonyms = new Map<string, string[][]>(Object.entries(SYNONYMS).map(([k, v]) => [phrase(k).join(" "), v.map(phrase)]));

  const idx: CourseSearchIndex = {
    docs, byCode, termId, terms, titlePost, descPost, sorted, tri, depts, deptOnly, schools, hubs, levels, seasons, open,
    intro: Int32Array.from(intro), deptAliases, hubAliases, schoolAlias, synonyms, buildMs: 0,
  };
  idx.buildMs = Math.round(performance.now() - t0);
  cache.set(catalog, idx);
  return idx;
}

// ---------------------------------------------------------------- query

export interface SearchOptions {
  /** Only courses of these school prefixes ("CAS", or "SED,WED"). */
  school?: string | null;
  /** Only courses at this level ("100" to "400", "500" for graduate). */
  level?: string | null;
  /** Only courses the schedule shows running in this season ("fall", "spring", "summer"). */
  season?: string | null;
  /** Only courses with no prerequisites listed. */
  open?: boolean;
  /** Only these course codes. */
  only?: string[] | null;
  /** Only courses a requirement accepts: the codes it names or any course matching one of its filters. */
  need?: { codes?: string[]; filters?: PatternFilter[] } | null;
  /** Only courses carrying this BU Hub unit. */
  hub?: string | null;
  /** Only courses in this department, "CAS EC". */
  dept?: string | null;
  limit?: number;
  offset?: number;
}

export interface SearchHit {
  code: string;
  score: number;
  /** [start, end) character ranges of the title the query matched. */
  titleMatches: [number, number][];
  /** The code itself matched (code form or course number). */
  codeMatch: boolean;
}

export interface SearchResult {
  hits: SearchHit[];
  total: number;
  ms: number;
}

/** How a title word was reached: 0 marks the whole word, n > 0 its first n letters. */
type Highlight = Map<number, number>;

interface Unit {
  /** Query word indexes this unit covers */
  span: number[];
  docs: ArrayLike<number>;
  weight: number;
  code?: { num: string; school: string | null };
}

const W = { exact: 1, synonym: 0.95, prefix4: 0.85, prefix3: 0.75, prefix2: 0.55, back: 0.6, typo: 0.72, typoPrefix: 0.62, number: 0.8, intro: 0.8, descExact: 0.35, descPrefix: 0.28 };

function prefixRange(idx: CourseSearchIndex, p: string): number[] {
  const { sorted, terms } = idx;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (terms[sorted[mid]] < p) lo = mid + 1;
    else hi = mid;
  }
  const out: number[] = [];
  for (let i = lo; i < sorted.length && terms[sorted[i]].startsWith(p); i++) out.push(sorted[i]);
  return out;
}

/** Same word, allowing one typo for longer words. */
function sameWord(q: string, a: string): boolean {
  if (q === a) return true;
  if (q.length < 6 || a.length < 6) return false;
  return editDistance(q, a, 1).full <= 1;
}

/** Longest alias starting at word i. */
function aliasAt(list: Alias[], qs: string[], i: number): Alias | null {
  let best: Alias | null = null;
  for (const a of list) {
    if (!a.toks.length || i + a.toks.length > qs.length || (best && a.toks.length <= best.toks.length)) continue;
    if (a.toks.every((t, k) => sameWord(qs[i + k], t))) best = a;
  }
  return best;
}

const isNum = (s: string) => /^\d+$/.test(s);

const catalogOf = new WeakMap<CourseSearchIndex, Catalog>();

export function searchCourses(idx: CourseSearchIndex, query: string, o: SearchOptions = {}): SearchResult {
  const t0 = performance.now();
  const limit = Math.max(1, o.limit ?? 20);
  const offset = Math.max(0, o.offset ?? 0);
  const N = idx.docs.length;

  // the pool the filters leave
  let allowed: Uint8Array | null = null;
  const restrict = (list: ArrayLike<number> | undefined) => {
    const next = new Uint8Array(N);
    for (let k = 0; k < (list?.length ?? 0); k++) if (!allowed || allowed[list![k]]) next[list![k]] = 1;
    allowed = next;
  };
  if (o.hub) restrict(idx.hubs.get(o.hub));
  if (o.dept) restrict(idx.depts.get(o.dept) ?? idx.deptOnly.get(o.dept));
  if (o.school) restrict(o.school.split(",").flatMap((s) => idx.schools.get(s) ?? []));
  if (o.level) restrict(idx.levels.get(o.level));
  if (o.season) restrict(idx.seasons.get(o.season));
  if (o.open) restrict(idx.open);
  if (o.need) {
    const named = new Set(o.need.codes ?? []);
    const fs = o.need.filters ?? [];
    let catalog = catalogOf.get(idx);
    if (!catalog) catalogOf.set(idx, (catalog = new Map(idx.docs.map((d) => [d.course.code, d.course]))));
    const ok: number[] = [];
    for (let d = 0; d < N; d++) {
      const code = idx.docs[d].course.code;
      if (named.has(code) || fs.some((f) => matchesFilter(code, f, catalog))) ok.push(d);
    }
    restrict(ok);
  }
  if (o.only) restrict(o.only.flatMap((c) => { const d = idx.byCode.get(c); return d === undefined ? [] : [d]; }));

  // a lettered course number ("ch 101s", "ec 322e") reads as one code
  const lettered = new Map<string, string>();
  const plain = query.replace(/(\d{3})([a-z])(?![\p{L}\p{N}])/giu, (_, num: string, letter: string) => {
    lettered.set(num, num + letter.toLowerCase());
    return num;
  });
  let qw = content(words(plain)).filter((w) => !QUERY_FILLER.has(w.raw));
  if (!qw.length) qw = words(plain).filter((w) => !QUERY_FILLER.has(w.raw));
  qw = qw.slice(0, 8);
  const qs = qw.map((w) => w.stem);
  const n = qs.length;

  if (!n) {
    if (!allowed) return { hits: [], total: 0, ms: 0 };
    const pool: number[] = [];
    for (let d = 0; d < N; d++) if (allowed[d] && shown(idx.docs[d], allowed)) pool.push(d);
    // with nothing typed there is nothing to rank by, so the list reads like the Bulletin: school, department, then course number
    pool.sort((a, b) => {
      const x = idx.docs[a], y = idx.docs[b];
      return x.dept.localeCompare(y.dept) || x.num.localeCompare(y.num, "en", { numeric: true }) || x.course.code.localeCompare(y.course.code);
    });
    return {
      hits: pool.slice(offset, offset + limit).map((d) => ({ code: idx.docs[d].course.code, score: idx.docs[d].boost, titleMatches: [], codeMatch: false })),
      total: pool.length,
      ms: performance.now() - t0,
    };
  }

  // ---- structure: code forms, Hub names, department names
  const units: Unit[] = [];
  /** Words that only name a Hub unit by code ("qr", "2"): they skip title matching. */
  const structural = new Set<number>();
  /** Words of a Hub name ("writing intensive"): title matches count for less than the Hub itself. */
  const hubWords = new Set<number>();
  const deptCodeDocs = (code: string) => idx.deptOnly.get(code.toUpperCase());
  for (let i = 0; i < n; ) {
    // [school] dept number
    let j = i;
    let school: string | null = null;
    const sch = idx.schoolAlias.get(qs[j]) ?? (j + 1 < n ? idx.schoolAlias.get(`${qs[j]} ${qs[j + 1]}`) : undefined);
    if (sch) {
      const used = idx.schoolAlias.has(qs[j]) ? 1 : 2;
      const after = j + used;
      if (after < n && (deptCodeDocs(qw[after].raw) || aliasAt(idx.deptAliases, qs, after))) {
        school = sch;
        j = after;
      }
    }
    let deptDocs: ArrayLike<number> | undefined;
    let deptLen = 0;
    const raw = qw[j]?.raw ?? "";
    const named = j < n ? aliasAt(idx.deptAliases, qs, j) : null;
    const coded = j < n && /^[a-z]{2,3}$/.test(raw) ? deptCodeDocs(raw) : undefined;
    if (coded && j + 1 < n && isNum(qs[j + 1]) && qs[j + 1].length === 3) [deptDocs, deptLen] = [coded, 1];
    else if (named) [deptDocs, deptLen] = [named.docs, named.toks.length];
    else if (coded && n === 1) [deptDocs, deptLen] = [coded, 1];
    if (deptDocs && school) deptDocs = Array.from(deptDocs).filter((d) => idx.docs[d].course.schoolPrefix === school);
    const withNumber = !!deptDocs && j + deptLen < n && isNum(qs[j + deptLen]) && qs[j + deptLen].length === 3;
    const hub = aliasAt(idx.hubAliases, qs, i);
    if (hub && !withNumber && !school && hub.toks.length >= deptLen) {
      units.push({ span: hub.toks.map((_, k) => i + k), docs: hub.docs, weight: hub.weight });
      for (let k = 0; k < hub.toks.length; k++) (hub.code ? structural : hubWords).add(i + k);
      i += hub.toks.length;
      continue;
    }
    if (deptDocs) {
      const span = Array.from({ length: j + deptLen - i }, (_, k) => i + k);
      const k = j + deptLen;
      if (k < n && isNum(qs[k]) && qs[k].length === 3) {
        units.push({ span: [...span, k], docs: deptDocs, weight: 1, code: { num: lettered.get(qw[k].raw) ?? qw[k].raw, school } });
        for (let m = i; m <= k; m++) structural.add(m);
        i = k + 1;
      } else {
        units.push({ span, docs: deptDocs, weight: deptLen === 1 && coded && !named ? 0.85 : 0.7 });
        i = k;
      }
      continue;
    }
    i++;
  }

  // ---- per-word scores: main (title, code, department, Hub) and description
  const main = qs.map(() => new Float32Array(N));
  const desc = qs.map(() => new Float32Array(N));
  const touched = new Uint8Array(N);
  const cand: number[] = [];
  const mark = (d: number) => {
    if (touched[d]) return;
    touched[d] = 1;
    cand.push(d);
  };
  const hl: Highlight = new Map();
  const light = (t: number, len: number) => {
    const prev = hl.get(t);
    if (prev === undefined || (prev !== 0 && (len === 0 || len > prev))) hl.set(t, len);
  };
  const exactCode = new Uint8Array(N);
  const codeHit = new Uint8Array(N);

  const inHub = new Uint8Array(N);
  for (const u of units) {
    const hubUnit = !u.code && u.span.some((s) => hubWords.has(s));
    for (let k = 0; k < u.docs.length; k++) {
      const d = u.docs[k];
      let w = u.weight;
      if (u.code) {
        const num = idx.docs[d].num;
        const stripped = num.replace(/[a-z]+$/, "") === u.code.num;
        if (num === u.code.num || (stripped && idx.docs[d].home === undefined)) {
          exactCode[d] = 1;
          w = 1;
        }
        else if (stripped) w = 1;
        else if (num.startsWith(u.code.num)) w = 0.9;
        else w = 0;
        if (w) codeHit[d] = 1;
        else {
          // the department words still count
          for (const s of u.span.slice(0, -1)) if (main[s][d] < 0.7) main[s][d] = 0.7;
          mark(d);
          continue;
        }
      }
      for (const s of u.span) if (main[s][d] < w) main[s][d] = w;
      if (hubUnit) inHub[d] = 1;
      mark(d);
    }
  }

  const addTitle = (s: number, t: number, w: number, len: number) => {
    const post = idx.titlePost[t];
    if (!post.length) return false;
    if (hubWords.has(s)) w *= 0.5;
    for (const d of post) {
      if (main[s][d] < w) main[s][d] = w;
      mark(d);
    }
    light(t, len);
    return true;
  };
  const addDesc = (s: number, t: number, w: number) => {
    if (hubWords.has(s)) return;
    for (const d of idx.descPost[t]) {
      if (desc[s][d] < w) desc[s][d] = w;
      mark(d);
    }
  };

  const codeWords = new Set(units.filter((u) => u.code).flatMap((u) => u.span));
  const triCount = new Uint8Array(idx.terms.length);
  for (let s = 0; s < n; s++) {
    if (structural.has(s)) continue;
    const { raw, stem: st } = qw[s];
    const len = raw.length;
    let strong = false;
    // exact
    for (const form of new Set([st, raw])) {
      const t = idx.termId.get(form);
      if (t === undefined) continue;
      if (addTitle(s, t, W.exact, 0)) strong = true;
      addDesc(s, t, W.descExact);
    }
    // numbers: a course number anywhere, or a title number
    if (isNum(raw)) {
      if (raw.length === 3 && !codeWords.has(s))
        for (let d = 0; d < N; d++) {
          const num = idx.docs[d].num;
          if (num === raw || num.replace(/[a-z]+$/, "") === raw) {
            if (main[s][d] < W.number) main[s][d] = W.number;
            codeHit[d] = 1;
            mark(d);
          }
        }
    }
    // prefix
    if (len >= 2 && !isNum(raw)) {
      const range = prefixRange(idx, raw);
      const w = len >= 4 ? W.prefix4 : len === 3 ? W.prefix3 : W.prefix2;
      for (const t of range.slice(0, 4000)) {
        if (idx.terms[t] === raw || idx.terms[t] === st) continue;
        if (addTitle(s, t, w, len) && len >= 3) strong = true;
      }
      if (len >= 5) for (const t of range.slice(0, 40)) if (idx.terms[t] !== st) addDesc(s, t, W.descPrefix);
    }
    // a shortened title word ("intro" for "introduction")
    for (let k = len - 1; k >= 4 && !isNum(raw); k--) {
      const t = idx.termId.get(raw.slice(0, k));
      if (t !== undefined && addTitle(s, t, W.back, 0)) break;
    }
    // synonyms, one word or two
    const keys = [st, raw];
    if (s + 1 < n) keys.push(`${qs[s]} ${qs[s + 1]}`);
    for (const key of keys) {
      const alts = idx.synonyms.get(key);
      if (!alts) continue;
      const span = key.includes(" ") ? [s, s + 1] : [s];
      for (const alt of alts) {
        const ids = alt.map((a) => idx.termId.get(a));
        if (ids.some((x) => x === undefined || !idx.titlePost[x].length)) continue;
        const lists = ids.map((x) => idx.titlePost[x!]).sort((a, b) => a.length - b.length);
        const rest = lists.slice(1).map((l) => new Set(l));
        for (const d of lists[0]) {
          if (!rest.every((r) => r.has(d))) continue;
          for (const sp of span) if (main[sp][d] < W.synonym) main[sp][d] = W.synonym;
          mark(d);
        }
        for (const x of ids) light(x!, 0);
        strong = true;
      }
    }
    // a first course
    if (INTRO_WORDS.includes(raw))
      for (const d of idx.intro) {
        if (main[s][d] < W.intro) main[s][d] = W.intro;
        mark(d);
      }
    // typos
    const max = typoLimit(len);
    if (!strong && max > 0 && !isNum(raw)) {
      const grams = trigrams(raw);
      const need = Math.max(1, grams.length - 3 * max);
      const seen: number[] = [];
      for (const g of grams)
        for (const t of idx.tri.get(g) ?? []) {
          if (!triCount[t]) seen.push(t);
          if (triCount[t] < 255) triCount[t]++;
        }
      for (const t of seen) {
        const shared = triCount[t];
        triCount[t] = 0;
        if (shared < need) continue;
        const term = idx.terms[t];
        if (Math.abs(term.length - len) > max && term.length < len) continue;
        const dist = editDistance(raw, term, max);
        if (dist.full <= max) addTitle(s, t, W.typo - 0.1 * (dist.full - 1), 0);
        else if (len >= 5 && dist.prefix <= max && term.length > len) addTitle(s, t, W.typoPrefix - 0.1 * (dist.prefix - 1), 0);
      }
    }
  }

  // ---- rank
  const qIds = qs.map((s) => idx.termId.get(s));
  const scored: { d: number; score: number }[] = [];
  for (const d of cand) {
    const doc = idx.docs[d];
    if (allowed && !allowed[d]) continue;
    if (!exactCode[d] && !shown(doc, allowed)) continue;
    let covered = 0;
    let coveredAny = 0;
    let quality = 0;
    for (let s = 0; s < n; s++) {
      const m = main[s][d];
      const x = desc[s][d];
      if (m > 0) covered++;
      if (m > 0 || x > 0) coveredAny++;
      quality += Math.max(m, x);
    }
    if (coveredAny < n && (n < 2 || coveredAny * 2 < n)) continue;
    let tier = coveredAny === n ? (covered === n ? 3 : 2) : 1;
    if (exactCode[d]) tier = 6;
    else if (hubWords.size && !inHub[d]) tier = Math.min(tier, 2);
    else if (qIds.every((x) => x !== undefined) && doc.seq.length) {
      const q = qIds as number[];
      if (q.length === doc.seq.length && q.every((x, k) => x === doc.seq[k])) tier = 5;
      else if (q.length >= 2)
        for (let k = 0; k + q.length <= doc.seq.length; k++)
          if (q.every((x, m) => x === doc.seq[k + m])) {
            tier = 4;
            break;
          }
    }
    let lit = 0;
    for (const t of doc.titleTerms) if (hl.has(t)) lit++;
    const coverage = doc.titleTerms.size ? lit / doc.titleTerms.size : 0;
    scored.push({ d, score: tier * 1000 + quality * 150 + coverage * 40 + doc.boost });
  }
  scored.sort((a, b) => b.score - a.score || idx.docs[a.d].course.code.localeCompare(idx.docs[b.d].course.code));

  const hits = scored.slice(offset, offset + limit).map(({ d, score }) => ({
    code: idx.docs[d].course.code,
    score: Math.round(score * 10) / 10,
    titleMatches: titleRanges(idx, idx.docs[d].course.title, hl),
    codeMatch: !!codeHit[d],
  }));
  return { hits, total: scored.length, ms: performance.now() - t0 };
}

function titleRanges(idx: CourseSearchIndex, title: string, hl: Highlight): [number, number][] {
  const out: [number, number][] = [];
  for (const w of words(title)) {
    const t = idx.termId.get(w.stem);
    const len = t === undefined ? undefined : hl.get(t);
    if (len === undefined || STOPWORDS.has(w.raw)) continue;
    out.push([w.start, len === 0 ? w.end : Math.min(w.end, w.start + len)]);
  }
  return out;
}
