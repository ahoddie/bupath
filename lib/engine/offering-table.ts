/**
 * Offering table: every course's offering prediction for every term of a
 * planning horizon, computed once from the schedule history. Requests read
 * from the table instead of re-fitting or re-predicting. The table is plain
 * JSON, so it can be written to disk and read back on the next start.
 */
import type { OfferingModel } from "./offering";
import type { OfferingLookup } from "./planner";
import { nextTerm } from "./terms";
import type { Calibration, Confidence, OfferingPattern, OfferingPrediction, Strm } from "./types";

/** [probability, raw probability, confidence, pattern, reason] */
export type OfferingCell = [number, number, Confidence, OfferingPattern, string];

export interface OfferingTable {
  /** Terms covered, in order. */
  terms: Strm[];
  /** course code -> one cell per term in `terms` */
  courses: Record<string, OfferingCell[]>;
  /** What the table was built from, for cache checks. */
  fingerprint: string;
  /** Calibration the cells were built with, so lookups outside the table match. */
  calibration?: Calibration | null;
}

/** Every term (summers included) from `from` for `years` years. */
export function horizon(from: Strm, years = 6): Strm[] {
  const out: Strm[] = [];
  let t = from;
  for (let i = 0; i < years * 4; i++) {
    out.push(t);
    t = nextTerm(t, true);
  }
  return out;
}

export function buildOfferingTable(model: OfferingModel, codes: Iterable<string>, terms: Strm[], fingerprint = ""): OfferingTable {
  const courses: Record<string, OfferingCell[]> = {};
  for (const code of [...new Set(codes)].sort())
    courses[code] = terms.map((t) => {
      const p = model.predict(code, t);
      return [round(p.probability), round(p.rawProbability), p.confidence, p.pattern, p.reason];
    });
  return { terms, courses, fingerprint, calibration: model.calibration };
}

const round = (x: number) => Math.round(x * 1e4) / 1e4;

/** Used when no schedule history has been loaded at all. */
export const NO_HISTORY_PROBABILITY = 0.75;

/**
 * A lookup that reads the table and falls back to the model (fitted on first
 * need when given as a function, then memoized per course and term) for
 * courses or terms outside it. With neither, every course gets a neutral
 * prediction that says no schedule data is loaded.
 */
export function offeringLookup(table: OfferingTable | null, model?: OfferingModel | (() => OfferingModel) | null): OfferingLookup {
  let fitted: OfferingModel | null = typeof model === "function" ? null : (model ?? null);
  const getModel = () => (fitted ??= typeof model === "function" ? model() : null);
  const col = new Map((table?.terms ?? []).map((t, i) => [t, i]));
  const memo = new Map<string, OfferingPrediction>();
  return (course, strm) => {
    const i = col.get(strm);
    const cell = i === undefined ? undefined : table!.courses[course]?.[i];
    if (cell) return { course, strm, probability: cell[0], rawProbability: cell[1], confidence: cell[2], pattern: cell[3], reason: cell[4] };
    const key = `${course}|${strm}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const m = model ? getModel() : null;
    const p: OfferingPrediction = m
      ? m.predict(course, strm)
      : {
          course,
          strm,
          probability: NO_HISTORY_PROBABILITY,
          rawProbability: NO_HISTORY_PROBABILITY,
          confidence: "low",
          pattern: "new_or_unseen",
          reason: `no schedule history loaded yet → ${NO_HISTORY_PROBABILITY * 100}%`,
        };
    if (memo.size > 200_000) memo.clear();
    memo.set(key, p);
    return p;
  };
}
