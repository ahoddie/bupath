import type { Season, Strm, Term } from "./types";

const DIGIT: Record<Season, string> = { spring: "1", summer1: "5", summer2: "6", fall: "8" };
const SEASON_OF: Record<string, Season> = { "1": "spring", "5": "summer1", "6": "summer2", "8": "fall" };
const LABEL: Record<Season, string> = { spring: "Spring", summer1: "Summer 1", summer2: "Summer 2", fall: "Fall" };

/** Order of seasons within a calendar year. */
export const SEASON_ORDER: Season[] = ["spring", "summer1", "summer2", "fall"];

export function strmOf(season: Season, year: number): Strm {
  return `2${String(year % 100).padStart(2, "0")}${DIGIT[season]}`;
}

export function parseStrm(strm: Strm): Term {
  const year = 2000 + Number(strm.slice(1, 3));
  const season = SEASON_OF[strm[3]];
  if (!season || strm.length !== 4) throw new Error(`Not a term code: ${strm}`);
  return { strm, season, year, label: `${LABEL[season]} ${year}` };
}

export function termLabel(strm: Strm): string {
  return parseStrm(strm).label;
}

export function isSummer(strm: Strm): boolean {
  const s = parseStrm(strm).season;
  return s === "summer1" || s === "summer2";
}

/** The next term, optionally skipping summer sessions. */
export function nextTerm(strm: Strm, includeSummer = true): Strm {
  const t = parseStrm(strm);
  let i = SEASON_ORDER.indexOf(t.season);
  let year = t.year;
  for (;;) {
    i += 1;
    if (i === SEASON_ORDER.length) {
      i = 0;
      year += 1;
    }
    const s = SEASON_ORDER[i];
    if (includeSummer || (s !== "summer1" && s !== "summer2")) return strmOf(s, year);
  }
}

/** Terms from `from` to `to` inclusive. */
export function termRange(from: Strm, to: Strm, includeSummer = true): Strm[] {
  const out: Strm[] = [];
  let t = from;
  if (!includeSummer && isSummer(t)) t = nextTerm(t, false);
  while (t <= to) {
    out.push(t);
    t = nextTerm(t, includeSummer);
  }
  return out;
}

/**
 * The academic year a term belongs to, as "2025-2026": fall starts the year,
 * spring and both summer sessions finish it.
 */
export function academicYear(strm: Strm): string {
  const t = parseStrm(strm);
  const start = t.season === "fall" ? t.year : t.year - 1;
  return `${start}-${start + 1}`;
}

/**
 * The last fall/spring term of a degree started in `entry` that lasts `years`
 * (4 years = 8 fall/spring terms, 3.5 = 7, 3 = 6).
 */
export function targetGraduationStrm(entry: Strm, years: number): Strm {
  let n = Math.round(years * 2);
  let t = isSummer(entry) ? nextTerm(entry, false) : entry;
  while (n > 1) {
    t = nextTerm(t, false);
    n -= 1;
  }
  return t;
}

export function compareStrm(a: Strm, b: Strm): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The term a date falls in: January–April spring, May–June Summer 1,
 * July–August Summer 2, September–December fall.
 */
export function termAt(date: Date): Strm {
  const m = date.getMonth() + 1;
  const season: Season = m <= 4 ? "spring" : m <= 6 ? "summer1" : m <= 8 ? "summer2" : "fall";
  return strmOf(season, date.getFullYear());
}
