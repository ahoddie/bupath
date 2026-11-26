/**
 * Synthetic section history for testing the offering model when the real
 * schedule scrape is not available. Generated from a seeded PRNG, so it is the
 * same on every run. Course behaviours mimic what a schedule shows: every fall,
 * every spring, both, alternate years, summer only, irregular, discontinued, new.
 */
import { offeringHistoryFromSections, type SectionRow } from "../adapters";
import type { Course, OfferingHistory } from "../types";
import { course } from "./fixtures";
import { parseStrm } from "../terms";

export const SYNTHETIC_TERMS = [
  "2228", "2231", "2235", "2236", "2238", "2241", "2245", "2246", "2248",
  "2251", "2255", "2256", "2258", "2261", "2265", "2266",
];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Kind = "fall" | "spring" | "both" | "alternate" | "summer" | "irregular" | "discontinued" | "new";
const KINDS: [Kind, number][] = [
  ["fall", 0.22],
  ["spring", 0.2],
  ["both", 0.25],
  ["alternate", 0.08],
  ["summer", 0.07],
  ["irregular", 0.1],
  ["discontinued", 0.04],
  ["new", 0.04],
];

export function syntheticHistory(seed = 20261125, n = 400): { history: OfferingHistory; catalog: Map<string, Course> } {
  const rnd = mulberry32(seed);
  const depts = ["CAS CS", "CAS MA", "CAS EC", "CAS HI", "CAS BI", "CAS PY", "ENG EK", "QST FE"];
  const sections: SectionRow[] = [];
  const catalog = new Map<string, Course>();
  for (let i = 0; i < n; i++) {
    const dept = depts[i % depts.length];
    const num = 100 + ((i * 37) % 500);
    const code = `${dept} ${num}`;
    if (catalog.has(code)) continue;
    let r = rnd();
    let kind: Kind = "irregular";
    for (const [k, w] of KINDS) {
      if (r < w) {
        kind = k;
        break;
      }
      r -= w;
    }
    const parity = rnd() < 0.5 ? 0 : 1;
    const altSeason = rnd() < 0.5 ? "fall" : "spring";
    const irregularRate = 0.3 + rnd() * 0.4;
    const years = kind === "discontinued" ? ["2022-2023", "2023-2024"] : kind === "new" ? ["2024-2025", "2025-2026", "2026-2027"] : ["2022-2023", "2023-2024", "2024-2025", "2025-2026", "2026-2027"];
    catalog.set(code, course(code, { catalogYears: years }));
    for (const strm of SYNTHETIC_TERMS) {
      const t = parseStrm(strm);
      const summer = t.season === "summer1" || t.season === "summer2";
      let p = 0;
      switch (kind) {
        case "fall":
          p = t.season === "fall" ? 0.95 : summer ? 0.05 : 0.04;
          break;
        case "spring":
          p = t.season === "spring" ? 0.95 : summer ? 0.05 : 0.04;
          break;
        case "both":
          p = summer ? 0.25 : 0.93;
          break;
        case "alternate":
          p = t.season === altSeason && t.year % 2 === parity ? 0.92 : 0.03;
          break;
        case "summer":
          p = t.season === "summer1" ? 0.85 : t.season === "summer2" ? 0.4 : 0.03;
          break;
        case "irregular":
          p = summer ? irregularRate / 4 : irregularRate;
          break;
        case "discontinued":
          p = t.year <= 2023 && !summer ? 0.9 : 0;
          break;
        case "new":
          p = t.year >= 2024 && t.strm >= "2248" && !summer ? 0.9 : 0;
          break;
      }
      if (rnd() < p) sections.push({ strm, course_code: code, section: "A1", class_capacity: 25 + Math.floor(rnd() * 100) });
    }
  }
  const history = offeringHistoryFromSections(
    sections,
    SYNTHETIC_TERMS.map((strm) => ({ strm, complete: true })),
    "2026-2027",
  );
  return { history, catalog };
}
