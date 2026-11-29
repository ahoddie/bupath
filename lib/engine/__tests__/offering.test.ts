import { describe, expect, it } from "vitest";
import { applyCalibration, backtestOfferings, brierScore, fitCalibration, fitOfferingModel, formatBacktest } from "../offering";
import { syntheticHistory } from "./synthetic-history";
import { catalogOf, course } from "./fixtures";
import { abroadOnlyCourses, offeringHistoryFromSections } from "../adapters";

const termsSince2022 = ["2228", "2231", "2238", "2241", "2248", "2251", "2258", "2261"];

function history(ran: Record<string, string[]>, terms = termsSince2022) {
  const sections = Object.entries(ran).flatMap(([code, strms]) => strms.map((strm) => ({ strm, course_code: code, section: "A1", class_capacity: 30 })));
  return offeringHistoryFromSections(sections, terms.map((strm) => ({ strm, complete: true })), "2026-2027");
}

describe("offering prediction", () => {
  const h = history({
    "CAS CS 111": termsSince2022,
    "CAS CS 330": ["2228", "2238", "2248", "2258"],
    "CAS CS 591": ["2231", "2251"],
    "CAS CS 440": ["2228", "2248"],
    "CAS CS 999": ["2228"],
    "CAS CS 112": termsSince2022,
    "CAS CS 210": termsSince2022,
  });
  const cat = catalogOf([
    course("CAS CS 111"),
    course("CAS CS 330"),
    course("CAS CS 440"),
    course("CAS CS 591"),
    course("CAS CS 999", { catalogYears: ["2022-2023"] }),
    course("CAS CS 350"),
  ]);
  const m = fitOfferingModel(h, { catalog: cat });

  it("gives every-fall courses a high fall probability with the count in the reason", () => {
    const p = m.predict("CAS CS 330", "2268");
    expect(p.probability).toBeGreaterThan(0.85);
    expect(p.reason).toMatch(/ran 4 of the last 4 falls/);
    expect(p.pattern).toBe("fall_only");
    expect(p.confidence).toBe("high");
  });

  it("gives fall-only courses a low spring probability", () => {
    const p = m.predict("CAS CS 330", "2271");
    expect(p.probability).toBeLessThan(0.2);
    expect(p.reason).toMatch(/ran 0 of the last 4 springs/);
  });

  it("detects every-term courses", () => {
    expect(m.predict("CAS CS 111", "2271").pattern).toBe("every_term");
  });

  it("detects alternate years and scores on- and off-years", () => {
    const on = m.predict("CAS CS 440", "2268");
    const off = m.predict("CAS CS 440", "2278");
    expect(on.pattern).toBe("alternate_years");
    expect(on.reason).toMatch(/on year/);
    expect(off.reason).toMatch(/off year/);
    expect(on.probability).toBeGreaterThan(0.6);
    expect(off.probability).toBeLessThan(0.3);
  });

  it("cuts courses no longer in the current Bulletin", () => {
    const p = m.predict("CAS CS 999", "2268");
    expect(p.pattern).toBe("not_in_bulletin");
    expect(p.probability).toBeLessThan(0.05);
    expect(p.reason).toMatch(/not listed in the 2026-2027 Bulletin/);
  });

  it("uses the department-and-level prior for unseen courses", () => {
    const p = m.predict("CAS CS 350", "2268");
    expect(p.pattern).toBe("new_or_unseen");
    expect(p.confidence).toBe("low");
    expect(p.reason).toMatch(/no sections in the last 1 fall \(2025\); based on CAS CS courses/);
    expect(p.probability).toBeGreaterThan(0.3);
  });

  it("weights recent years more", () => {
    const recent = history({ "CAS AA 100": ["2248", "2258"], "CAS AA 200": ["2228", "2238"] });
    const mm = fitOfferingModel(recent);
    expect(mm.predict("CAS AA 100", "2268").probability).toBeGreaterThan(mm.predict("CAS AA 200", "2268").probability);
  });

  it("is deterministic", () => {
    const a = fitOfferingModel(h, { catalog: cat }).predict("CAS CS 591", "2271");
    const b = fitOfferingModel(h, { catalog: cat }).predict("CAS CS 591", "2271");
    expect(a).toEqual(b);
  });
});

describe("calibration", () => {
  it("fits a monotone step map and never returns 0 or 1", () => {
    const pairs = [
      ...Array.from({ length: 20 }, () => ({ p: 0.9, y: 1 as const })),
      ...Array.from({ length: 10 }, (_, i) => ({ p: 0.6, y: (i < 4 ? 1 : 0) as 0 | 1 })),
      ...Array.from({ length: 20 }, () => ({ p: 0.1, y: 0 as const })),
    ];
    const cal = fitCalibration(pairs);
    const vals = [0.05, 0.3, 0.6, 0.8, 0.95].map((p) => applyCalibration(cal, p));
    for (let i = 1; i < vals.length; i++) expect(vals[i]).toBeGreaterThanOrEqual(vals[i - 1]);
    expect(applyCalibration(cal, 0.6)).toBeCloseTo(5 / 12, 5);
    expect(vals[0]).toBeGreaterThan(0);
    expect(vals[4]).toBeLessThan(1);
  });

  it("computes Brier score and a reliability table", () => {
    const s = brierScore([
      { p: 1, y: 1 },
      { p: 0, y: 1 },
    ]);
    expect(s.brier).toBe(0.5);
    expect(s.reliability.map((b) => b.count)).toEqual([1, 1]);
  });
});

describe("backtest on synthetic history", () => {
  it("fits through 2024-25, tests on 2025-26, and beats the two-year baseline", () => {
    const { history: h, catalog } = syntheticHistory();
    const r = backtestOfferings(h, { fitThrough: "2024-2025", testYear: "2025-2026", catalog, note: "synthetic history" });
    expect(r.testTerms).toEqual(["2258", "2261", "2265", "2266"]);
    expect(r.calibrationYear).toBe("2024-2025");
    expect(r.population).toBeGreaterThan(100);
    expect(r.calibrated.brier).toBeLessThan(r.baseline.brier);
    expect(r.calibrated.reliability.length).toBeGreaterThan(2);
    expect(formatBacktest(r)).toMatch(/Brier/);
  });
});

describe("abroadOnlyCourses", () => {
  it("counts a term the schedule scrape thinned when the course has a section there", () => {
    // ten LF courses run every fall until Fall 2025, when only LF 351 shows up
    const many = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`CAS LF ${300 + i}`, ["2228", "2238", "2248"]]));
    const thin = history({ ...many, "CAS LF 351": ["2258"] }, ["2228", "2238", "2248", "2258"]);
    const p = fitOfferingModel(thin).predict("CAS LF 351", "2268");
    expect(p.reason).toMatch(/ran 1 of the last 4 falls/);
    expect(fitOfferingModel(thin).predict("CAS LF 300", "2268").reason).toMatch(/of the last 3 falls/);
  });

  it("marks courses that run only at sites abroad", () => {
    const row = (course_code: string, campus_location: string, enrollment_total = 0) => ({ strm: "2268", course_code, section: "A1", campus_location, enrollment_total });
    const set = abroadOnlyCourses([
      row("CAS EC 361E", "France"),
      row("CAS EC 361E", "Charles River", 0),
      row("CAS CS 411", "Charles River", 120),
      row("CAS HI 200", "London"),
      row("CAS HI 200", "Charles River", 40),
    ]);
    expect([...set]).toEqual(["CAS EC 361E"]);
  });
});
