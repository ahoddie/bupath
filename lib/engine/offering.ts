/**
 * Offering prediction: the probability that a course runs in a future term,
 * from its section history since Fall 2022. A plain statistical model, no
 * machine learning:
 *
 * 1. Season-specific evidence. For the target season (fall, spring, summer 1,
 *    summer 2), each observed past term of that season is a trial: ran or not.
 *    Trials are weighted by recency, w = decay^age, age 0 for last year's term.
 * 2. Beta prior pooled by department and level. Sparse courses borrow the
 *    weighted rate of courses in the same department and level in that season
 *    (falling back to department, then level, then all courses), with prior
 *    strength κ. Posterior mean = (κ·m + Σw·ran) / (κ + Σw).
 * 3. Patterns. Alternate-year courses are scored on same-parity years only;
 *    courses absent from the current Bulletin are cut to a tenth; every-fall,
 *    spring-only, summer-only and similar patterns are named in the reason.
 * 4. Calibration. An isotonic (pool-adjacent-violators) map fitted on a held-out
 *    year turns model probabilities into calibrated ones; the planner uses those.
 */
import { renamedCode } from "./rules";
import { academicYear, parseStrm, strmOf } from "./terms";
import type {
  Calibration,
  Catalog,
  Confidence,
  ObservedTerm,
  OfferingHistory,
  OfferingPattern,
  OfferingPrediction,
  Season,
  Strm,
} from "./types";

export interface OfferingParams {
  /** Weight per year of age (default 0.75). */
  decay: number;
  /** Prior strength κ in pseudo-terms (default 1). */
  priorStrength: number;
  /** Multiplier for courses missing from the current Bulletin (default 0.1). */
  notInBulletinFactor: number;
}

/** Bump when the model changes, so cached offering tables are rebuilt. */
export const OFFERING_MODEL_VERSION = 10;

export const DEFAULT_PARAMS: OfferingParams = { decay: 0.75, priorStrength: 1, notInBulletinFactor: 0.1 };

const SEASON_WORD: Record<Season, [string, string]> = {
  fall: ["fall", "falls"],
  spring: ["spring", "springs"],
  summer1: ["Summer 1", "Summer 1 sessions"],
  summer2: ["Summer 2", "Summer 2 sessions"],
};

interface Trial {
  year: number;
  ran: boolean;
}

export interface OfferingModel {
  predict(course: string, strm: Strm): OfferingPrediction;
  /** Terms used as evidence (complete, before the cutoff). */
  evidenceTerms: ObservedTerm[];
  params: OfferingParams;
  calibration: Calibration | null;
}

export interface FitOptions {
  /** Use only observed terms strictly before this term. Default: all observed terms. */
  before?: Strm;
  catalog?: Catalog;
  params?: Partial<OfferingParams>;
  calibration?: Calibration | null;
  /** Courses the current Bulletin's program pages name: part of that Bulletin even where its course pages miss them. */
  programNamed?: ReadonlySet<string>;
}

function deptKey(code: string): string {
  const parts = code.split(" ");
  return parts.length >= 2 ? `${parts[0]} ${parts[1]}` : code;
}

function levelOf(code: string): number {
  const m = /(\d)\d\d/.exec(code.split(" ")[2] ?? "");
  return m ? Number(m[1]) * 100 : 0;
}

/** First calendar year a course could have run, from its earliest Bulletin year. */
function firstYearListed(code: string, catalog?: Catalog): number | null {
  const ys = catalog?.get(code)?.catalogYears;
  if (!ys?.length) return null;
  const first = [...ys].sort()[0];
  return Number(first.slice(0, 4));
}

export function fitOfferingModel(history: OfferingHistory, opts: FitOptions = {}): OfferingModel {
  const params = { ...DEFAULT_PARAMS, ...opts.params };
  const cal = opts.calibration ?? null;
  const evidence = history.terms
    .filter((t) => t.complete && (!opts.before || t.strm < opts.before))
    .sort((a, b) => a.strm.localeCompare(b.strm));
  const evidenceSet = new Set(evidence.map((t) => t.strm));
  // departments the current Bulletin lists at all: a department missing whole is a gap in
  // the Bulletin scrape, not a sign that each of its courses was dropped
  // (or listed at under half its size the year before, by undergraduate and graduate level)
  const listedDepts = new Set<string>();
  if (opts.catalog && history.currentCatalogYear) {
    const cur = history.currentCatalogYear;
    const prev = `${Number(cur.slice(0, 4)) - 1}-${cur.slice(0, 4)}`;
    const now = new Map<string, number>(), before = new Map<string, number>();
    const band = (code: string, level: number) => `${deptKey(code)}|${level >= 500 ? "g" : "u"}`;
    for (const [code, c] of opts.catalog) {
      const k = band(code, c.level);
      if (c.catalogYears.includes(cur)) now.set(k, (now.get(k) ?? 0) + 1);
      if (c.catalogYears.includes(prev)) before.set(k, (before.get(k) ?? 0) + 1);
    }
    for (const [k, n] of now) if (n >= 0.5 * (before.get(k) ?? 0)) listedDepts.add(k);
  }
  const deptListed = (code: string) => listedDepts.has(`${deptKey(code)}|${(opts.catalog?.get(code)?.level ?? 0) >= 500 ? "g" : "u"}`);
  const ranIn = new Map<string, Set<Strm>>();
  for (const [code, recs] of history.byCourse) {
    const s = new Set(recs.filter((r) => evidenceSet.has(r.strm) && r.sectionCount > 0).map((r) => r.strm));
    if (s.size) ranIn.set(code, s);
  }
  // a course under its school's former prefix (SED ED 412 before WED ED 412) shares one history
  for (const code of [...ranIn.keys()]) {
    const other = renamedCode(code);
    if (!other) continue;
    const both = new Set([...(ranIn.get(code) ?? []), ...(ranIn.get(other) ?? [])]);
    ranIn.set(code, both);
    ranIn.set(other, both);
  }
  const termsBySeason = new Map<Season, ObservedTerm[]>();
  for (const t of evidence) termsBySeason.set(t.season, [...(termsBySeason.get(t.season) ?? []), t]);

  const deptGap = deptGaps(history);
  const courseGap = courseGaps(history);

  const trialsFor = (code: string, season: Season): Trial[] => {
    const ran = ranIn.get(code) ?? new Set<Strm>();
    const first = firstYearListed(code, opts.catalog);
    const firstRun = [...ran].sort()[0];
    // a course listed later than Fall 2022 is not penalised for terms before it existed
    const startYear = Math.min(first ?? -Infinity, firstRun ? parseStrm(firstRun).year : Infinity);
    const d = deptKey(code);
    return (termsBySeason.get(season) ?? [])
      // a thin term still counts where the course has a section on record (CAS LF 351 in Fall 2025)
      .filter((t) => ran.has(t.strm) || (!deptGap.has(`${d}|${t.strm}`) && !courseGap.has(`${code}|${t.strm}`)))
      .filter((t) => startYear === -Infinity || startYear === Infinity || t.year >= startYear)
      .map((t) => ({ year: t.year, ran: ran.has(t.strm) }));
  };

  // pooled priors: weighted ran / weighted trials over courses with any evidence
  const pools = new Map<string, { k: number; n: number }>();
  const lastYear = (season: Season) => {
    const ts = termsBySeason.get(season) ?? [];
    return ts.length ? ts[ts.length - 1].year : 0;
  };
  const addPool = (key: string, k: number, n: number) => {
    const p = pools.get(key) ?? { k: 0, n: 0 };
    p.k += k;
    p.n += n;
    pools.set(key, p);
  };
  for (const code of [...ranIn.keys()].sort()) {
    for (const season of termsBySeason.keys()) {
      const ly = lastYear(season);
      let k = 0;
      let n = 0;
      for (const t of trialsFor(code, season)) {
        const w = Math.pow(params.decay, ly - t.year);
        n += w;
        if (t.ran) k += w;
      }
      const d = deptKey(code);
      const l = levelOf(code);
      addPool(`${season}|${d}|${l}`, k, n);
      addPool(`${season}|${d}`, k, n);
      addPool(`${season}||${l}`, k, n);
      addPool(`${season}`, k, n);
    }
  }
  const prior = (code: string, season: Season): { m: number; from: string } => {
    const d = deptKey(code);
    const l = levelOf(code);
    const tries: [string, string][] = [
      [`${season}|${d}|${l}`, `${d} ${l}-level courses`],
      [`${season}|${d}`, `${d} courses`],
      [`${season}||${l}`, `${l}-level courses`],
      [`${season}`, "all courses"],
    ];
    for (const [key, from] of tries) {
      const p = pools.get(key);
      if (p && p.n >= 3) return { m: p.k / p.n, from };
    }
    return { m: 0.5, from: "no comparable courses" };
  };

  const predict = (code: string, strm: Strm): OfferingPrediction => {
    const target = parseStrm(strm);
    const season = target.season;
    const [one, many] = SEASON_WORD[season];
    const trials = trialsFor(code, season);
    const ran = ranIn.get(code) ?? new Set<Strm>();
    const { m, from } = prior(code, season);
    const kappa = params.priorStrength;

    const posterior = (ts: Trial[], priorMean = m) => {
      let k = 0;
      let n = 0;
      for (const t of ts) {
        const age = Math.max(0, target.year - t.year - 1);
        const w = Math.pow(params.decay, age);
        n += w;
        if (t.ran) k += w;
      }
      return { p: (kappa * priorMean + k) / (kappa + n), n };
    };

    const k = trials.filter((t) => t.ran).length;
    const n = trials.length;
    const y0 = trials[0]?.year;
    const y1 = trials[trials.length - 1]?.year;
    const span = !n ? "" : y0 === y1 ? `${y0}` : `${y0}–${y1}`;
    let pattern: OfferingPattern;
    let { p, n: effN } = posterior(trials);
    let reason: string;

    // alternate years: ran only in years of one parity, every one of them, with at least 3 trials
    const ranYears = trials.filter((t) => t.ran).map((t) => t.year);
    const parity = ranYears.length ? ranYears[0] % 2 : -1;
    const alternating =
      n >= 3 && k >= 1 && k < n && trials.every((t) => t.ran === (t.year % 2 === parity));

    const ranSeasons = new Set([...ran].map((s) => parseStrm(s).season));
    const ranFall = ranSeasons.has("fall");
    const ranSpring = ranSeasons.has("spring");
    const ranSummer = ranSeasons.has("summer1") || ranSeasons.has("summer2");
    const allRan = (s: Season) => {
      const ts = trialsFor(code, s);
      return ts.length >= 2 && ts.every((t) => t.ran);
    };

    if (n === 0 || ran.size === 0) {
      pattern = "new_or_unseen";
      reason = n === 0 ? `no ${one} terms on record` : `no sections in the last ${n} ${n === 1 ? one : many} (${span})`;
      reason += `; based on ${from} (${Math.round(m * 100)}% of ${many})`;
    } else if (alternating) {
      pattern = "alternate_years";
      const same = trials.filter((t) => t.year % 2 === target.year % 2);
      // once the pattern is clear the department rate says little; use a neutral prior
      ({ p, n: effN } = posterior(same, 0.5));
      const yrs = ranYears.join(", ");
      reason = `ran in ${one} ${yrs}: alternate years, and ${one} ${target.year} is an ${target.year % 2 === parity ? "on" : "off"} year`;
    } else {
      if (!ranFall && !ranSpring) pattern = "summer_only";
      else if (ranFall && !ranSpring) pattern = "fall_only";
      else if (ranSpring && !ranFall) pattern = "spring_only";
      else if (allRan("fall") && allRan("spring")) pattern = "every_term";
      else if (season === "fall" && allRan("fall")) pattern = "every_fall";
      else if (season === "spring" && allRan("spring")) pattern = "every_spring";
      else pattern = "irregular";
      reason = `ran ${k} of the last ${n} ${n === 1 ? one : many} (${span})`;
      if (pattern === "fall_only") reason += `; fall only${ranSummer ? " (plus summer)" : ""}`;
      if (pattern === "spring_only") reason += `; spring only${ranSummer ? " (plus summer)" : ""}`;
      if (pattern === "summer_only") reason += "; summer only";
      if (pattern === "every_term") reason += "; every fall and spring";
    }

    const course = opts.catalog?.get(code);
    if (course && history.currentCatalogYear && course.catalogYears.length && !course.catalogYears.includes(history.currentCatalogYear) && deptListed(code) && !opts.programNamed?.has(code)) {
      pattern = "not_in_bulletin";
      p *= params.notInBulletinFactor;
      reason = `not listed in the ${history.currentCatalogYear} Bulletin; ${reason}`;
    }

    let confidence: Confidence = effN >= 2.5 && (p >= 0.85 || p <= 0.15) && pattern !== "irregular" ? "high" : effN >= 1.2 ? "medium" : "low";
    if (pattern === "not_in_bulletin") confidence = confidence === "low" ? "medium" : confidence;
    const lastEvidence = evidence[evidence.length - 1];
    if (lastEvidence && target.year - lastEvidence.year > 2) confidence = confidence === "high" ? "medium" : "low";

    const raw = clamp(p);
    const calibrated = cal ? applyCalibration(cal, raw) : raw;
    return {
      course: code,
      strm,
      probability: calibrated,
      rawProbability: raw,
      confidence,
      pattern,
      reason: `${reason} → ${Math.round(calibrated * 100)}%`,
    };
  };

  return { predict, evidenceTerms: evidence, params, calibration: cal };
}

function clamp(p: number): number {
  return Math.min(0.995, Math.max(0.005, p));
}

/**
 * (department|term) pairs where the schedule scrape is thin: a department with under 40%
 * of its usual sections for that season. Its courses count as unobserved there, not as not running,
 * apart from the ones with a section on record there.
 */
export function deptGaps(history: OfferingHistory): Set<string> {
  const complete = history.terms.filter((t) => t.complete);
  const known = new Set(complete.map((t) => t.strm));
  const bySeason = new Map<Season, ObservedTerm[]>();
  for (const t of complete) bySeason.set(t.season, [...(bySeason.get(t.season) ?? []), t]);
  const deptSections = new Map<string, Map<Strm, number>>();
  for (const [code, recs] of history.byCourse)
    for (const r of recs) {
      if (!known.has(r.strm) || r.sectionCount <= 0) continue;
      const m = deptSections.get(deptKey(code)) ?? new Map<Strm, number>();
      m.set(r.strm, (m.get(r.strm) ?? 0) + r.sectionCount);
      deptSections.set(deptKey(code), m);
    }
  const gap = new Set<string>();
  for (const [d, byTerm] of deptSections)
    for (const ts of bySeason.values()) {
      const counts = ts.map((t) => byTerm.get(t.strm) ?? 0).sort((x, y) => x - y);
      const median = counts[Math.floor(counts.length / 2)] ?? 0;
      if (median < 5) continue;
      for (const t of ts) if ((byTerm.get(t.strm) ?? 0) < 0.4 * median) gap.add(`${d}|${t.strm}`);
    }
  return gap;
}

/**
 * (course|term) pairs where a large multi-section course is missing: one that ran in three or more
 * terms of a season with a typical three or more sections. BU's public class search hides some of
 * these (CAS CS 111, first-year languages), so the term counts as unobserved for that course.
 */
export function courseGaps(history: OfferingHistory): Set<string> {
  const complete = history.terms.filter((t) => t.complete);
  const bySeason = new Map<Season, ObservedTerm[]>();
  for (const t of complete) bySeason.set(t.season, [...(bySeason.get(t.season) ?? []), t]);
  const gap = new Set<string>();
  for (const [code, recs] of history.byCourse) {
    const sections = new Map(recs.map((r) => [r.strm, r.sectionCount]));
    for (const ts of bySeason.values()) {
      const ran = ts.map((t) => sections.get(t.strm) ?? 0).filter((n) => n > 0).sort((x, y) => x - y);
      if (ran.length < 3 || ran[Math.floor(ran.length / 2)] < 3) continue;
      for (const t of ts) if (!(sections.get(t.strm) ?? 0)) gap.add(`${code}|${t.strm}`);
    }
  }
  return gap;
}

// ---------------------------------------------------------------- calibration

/** Isotonic regression by pool-adjacent-violators. Ties in p are pooled first. */
export function fitCalibration(pairs: { p: number; y: 0 | 1 }[], label?: string): Calibration {
  const sorted = [...pairs].sort((a, b) => a.p - b.p);
  type Block = { lo: number; hi: number; sum: number; n: number };
  const blocks: Block[] = [];
  for (const { p, y } of sorted) {
    const last = blocks[blocks.length - 1];
    if (last && last.hi === p) {
      last.sum += y;
      last.n += 1;
    } else blocks.push({ lo: p, hi: p, sum: y, n: 1 });
    while (blocks.length >= 2) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (a.sum / a.n <= b.sum / b.n) break;
      blocks.splice(blocks.length - 2, 2, { lo: a.lo, hi: b.hi, sum: a.sum + b.sum, n: a.n + b.n });
    }
  }
  // shrink each block toward its mean with a Beta(1,1) pseudo-count so tiny blocks never say 0 or 1
  const steps = blocks.map((b, i) => ({
    upTo: i === blocks.length - 1 ? 1 : (b.hi + blocks[i + 1].lo) / 2,
    value: (b.sum + 1) / (b.n + 2),
  }));
  return { steps, fittedOn: label };
}

export function applyCalibration(cal: Calibration, p: number): number {
  if (!cal.steps.length) return p;
  for (const s of cal.steps) if (p <= s.upTo) return s.value;
  return cal.steps[cal.steps.length - 1].value;
}

// ---------------------------------------------------------------- backtest

export interface ReliabilityBin {
  lo: number;
  hi: number;
  count: number;
  meanPredicted: number;
  observedRate: number;
}

export interface ScoreSet {
  brier: number;
  n: number;
  reliability: ReliabilityBin[];
}

export interface BacktestReport {
  fitThrough: string;
  testYear: string;
  calibrationYear: string | null;
  testTerms: Strm[];
  population: number;
  model: ScoreSet;
  calibrated: ScoreSet;
  /** "Offered the same season in each of the last two years" → 1, else 0. */
  baseline: ScoreSet;
  /** Brier skill of the calibrated model over the baseline: 1 − brier / baselineBrier. */
  skillVsBaseline: number;
  bySeason: { season: Season; n: number; calibratedBrier: number; baselineBrier: number }[];
  calibration: Calibration | null;
  /** Set when the history is synthetic or partial. */
  note?: string;
}

export function brierScore(pairs: { p: number; y: 0 | 1 }[], bins = 10): ScoreSet {
  const n = pairs.length;
  const brier = n ? pairs.reduce((s, x) => s + (x.p - x.y) ** 2, 0) / n : NaN;
  const reliability: ReliabilityBin[] = [];
  for (let i = 0; i < bins; i++) {
    const lo = i / bins;
    const hi = (i + 1) / bins;
    const inBin = pairs.filter((x) => (i === bins - 1 ? x.p >= lo && x.p <= hi : x.p >= lo && x.p < hi));
    if (!inBin.length) continue;
    reliability.push({
      lo,
      hi,
      count: inBin.length,
      meanPredicted: inBin.reduce((s, x) => s + x.p, 0) / inBin.length,
      observedRate: inBin.reduce((s, x) => s + x.y, 0) / inBin.length,
    });
  }
  return { brier, n, reliability };
}

function termsOfYear(history: OfferingHistory, year: string): ObservedTerm[] {
  return history.terms.filter((t) => t.complete && academicYear(t.strm) === year).sort((a, b) => a.strm.localeCompare(b.strm));
}

function firstStrmOfYear(year: string): Strm {
  return strmOf("fall", Number(year.slice(0, 4)));
}

function prevYear(year: string): string {
  const a = Number(year.slice(0, 4)) - 1;
  return `${a}-${a + 1}`;
}

/** Predictions vs outcomes for every course with evidence before `year`, in each observed term of `year`. */
function scoreYear(history: OfferingHistory, year: string, opts: FitOptions) {
  const before = firstStrmOfYear(year);
  // judge "still in the Bulletin" by that year's Bulletin, not a later one
  const model = fitOfferingModel({ ...history, currentCatalogYear: year }, { ...opts, before });
  const evidence = new Set(model.evidenceTerms.map((t) => t.strm));
  const population = [...history.byCourse.entries()]
    .filter(([code, recs]) => !history.abroadOnly?.has(code) && recs.some((r) => evidence.has(r.strm) && r.sectionCount > 0))
    .map(([code]) => code)
    .sort();
  const terms = termsOfYear(history, year);
  const gap = deptGaps(history);
  const cgap = courseGaps(history);
  const rows: { code: string; strm: Strm; season: Season; raw: number; cal: number; base: 0 | 1; y: 0 | 1 }[] = [];
  for (const t of terms) {
    for (const code of population) {
      if (gap.has(`${deptKey(code)}|${t.strm}`) || cgap.has(`${code}|${t.strm}`)) continue;
      const recs = history.byCourse.get(code) ?? [];
      const ran = new Set(recs.filter((r) => r.sectionCount > 0).map((r) => r.strm));
      const pred = model.predict(code, t.strm);
      const last1 = strmOf(t.season, t.year - 1);
      const last2 = strmOf(t.season, t.year - 2);
      const base = ran.has(last1) && ran.has(last2) && evidence.has(last1) && evidence.has(last2) ? 1 : 0;
      rows.push({ code, strm: t.strm, season: t.season, raw: pred.rawProbability, cal: pred.probability, base, y: ran.has(t.strm) ? 1 : 0 });
    }
  }
  return { rows, population: population.length, terms: terms.map((t) => t.strm) };
}

/**
 * Time-split backtest. Calibration is fitted on `fitThrough`'s own year
 * (predicted from the years before it), then the model fitted on everything
 * through `fitThrough` predicts `testYear` and is scored against what ran.
 */
export function backtestOfferings(
  history: OfferingHistory,
  o: { fitThrough: string; testYear: string; catalog?: Catalog; params?: Partial<OfferingParams>; note?: string },
): BacktestReport {
  const calYear = o.fitThrough;
  const calTrain = termsOfYear(history, prevYear(calYear));
  let calibration: Calibration | null = null;
  if (calTrain.length && termsOfYear(history, calYear).length) {
    const cal = scoreYear(history, calYear, { catalog: o.catalog, params: o.params });
    if (cal.rows.length) calibration = fitCalibration(cal.rows.map((r) => ({ p: r.raw, y: r.y })), calYear);
  }
  const test = scoreYear(history, o.testYear, { catalog: o.catalog, params: o.params, calibration });
  const model = brierScore(test.rows.map((r) => ({ p: r.raw, y: r.y })));
  const calibrated = brierScore(test.rows.map((r) => ({ p: r.cal, y: r.y })));
  const baseline = brierScore(test.rows.map((r) => ({ p: r.base, y: r.y })));
  const seasons = [...new Set(test.rows.map((r) => r.season))];
  return {
    fitThrough: o.fitThrough,
    testYear: o.testYear,
    calibrationYear: calibration ? calYear : null,
    testTerms: test.terms,
    population: test.population,
    model,
    calibrated,
    baseline,
    skillVsBaseline: baseline.brier > 0 ? 1 - calibrated.brier / baseline.brier : NaN,
    bySeason: seasons.map((season) => {
      const rs = test.rows.filter((r) => r.season === season);
      return {
        season,
        n: rs.length,
        calibratedBrier: brierScore(rs.map((r) => ({ p: r.cal, y: r.y }))).brier,
        baselineBrier: brierScore(rs.map((r) => ({ p: r.base, y: r.y }))).brier,
      };
    }),
    calibration,
    note: o.note,
  };
}

/** Markdown summary of a backtest, for the README or a log. */
export function formatBacktest(r: BacktestReport): string {
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(4) : "n/a");
  const lines = [
    `Offering backtest: fit through ${r.fitThrough}, test ${r.testYear} (${r.testTerms.join(", ")})${r.note ? ` — ${r.note}` : ""}`,
    `Courses: ${r.population}; course-terms scored: ${r.calibrated.n}; calibration fitted on ${r.calibrationYear ?? "none"}`,
    "",
    "| Predictor | Brier |",
    "|---|---|",
    `| Model (raw) | ${f(r.model.brier)} |`,
    `| Model (calibrated, used by planner) | ${f(r.calibrated.brier)} |`,
    `| Baseline: same season both of the last two years | ${f(r.baseline.brier)} |`,
    "",
    `Skill vs baseline: ${(r.skillVsBaseline * 100).toFixed(1)}%`,
    "",
    "| Season | n | Calibrated | Baseline |",
    "|---|---|---|---|",
    ...r.bySeason.map((s) => `| ${s.season} | ${s.n} | ${f(s.calibratedBrier)} | ${f(s.baselineBrier)} |`),
    "",
    "Reliability (calibrated):",
    "",
    "| Predicted | n | Mean predicted | Observed |",
    "|---|---|---|---|",
    ...r.calibrated.reliability.map(
      (b) => `| ${b.lo.toFixed(1)}–${b.hi.toFixed(1)} | ${b.count} | ${b.meanPredicted.toFixed(3)} | ${b.observedRate.toFixed(3)} |`,
    ),
  ];
  return lines.join("\n");
}
