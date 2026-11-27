import { describe, expect, it } from "vitest";
import { audit, buildPool } from "../audit";
import { degreeTarget, transferYears } from "../cgs";
import { appliesForEntry } from "../requirements";
import { maxYearFor, studentYear } from "../timing";
import type { CourseRecord, Student } from "../types";
import { done, miniCatalog, miniHub, prefs } from "./fixtures";

const xfer = (credits: number, o: Partial<CourseRecord> = {}): CourseRecord[] =>
  Array.from({ length: Math.ceil(credits / 4) }, (_, i) => ({ code: `Transfer: Course ${i}`, source: "transfer", status: "completed", credits: Math.min(4, credits - 4 * i), ...o }));
const student = (history: CourseRecord[], o: Partial<Student> = {}): Student => ({ entryStrm: "2278", history, prefs: prefs(), programs: [], ...o });

describe("transfer standing", () => {
  it("counts a year per 32 transfer credits from before BU, up to junior standing", () => {
    expect(transferYears(student(xfer(28)))).toBe(0);
    expect(transferYears(student(xfer(32)))).toBe(1);
    expect(transferYears(student(xfer(64)))).toBe(2);
    expect(transferYears(student(xfer(90)))).toBe(2);
  });

  it("leaves AP, IB and credit earned elsewhere after starting at BU out of standing", () => {
    expect(transferYears(student([...xfer(32, { source: "AP" })]))).toBe(0);
    expect(transferYears(student(xfer(64, { strm: "2285" })))).toBe(0);
    expect(transferYears(student(xfer(64), { cgs: { programSetId: "cgs" } }))).toBe(0);
  });

  it("gives a junior transfer two years at BU and starts them in year 3", () => {
    const s = student(xfer(64));
    expect(degreeTarget(s)).toBe("2291");
    expect(studentYear(s, "2278")).toBe(3);
    expect(studentYear(s, "2291")).toBe(4);
    expect(degreeTarget(student(xfer(32)))).toBe("2301");
    expect(degreeTarget(student([]))).toBe("2311");
  });

  it("moves a first-year course into the first BU year", () => {
    const r = { id: "wr", kind: "year_window" as const, maxYear: 1, match: {} };
    expect(maxYearFor(r as never, "CAS WR 120", false)).toBe(1);
    expect(maxYearFor(r as never, "CAS WR 120", false, 3)).toBe(3);
  });
});

describe("entry conditions", () => {
  it("picks the first-year or transfer version", () => {
    const fy = { transfer: false, college: "CAS" };
    const tr = { transfer: true, college: "CAS" };
    const met = { transfer: false, college: "MET" };
    expect(appliesForEntry("entered as first-year student", "2278", fy)).toBe(true);
    expect(appliesForEntry("entered as first-year student", "2278", tr)).toBe(false);
    expect(appliesForEntry("entered as transfer student or MET student", "2278", tr)).toBe(true);
    expect(appliesForEntry("entered as transfer student or MET student", "2278", met)).toBe(true);
    expect(appliesForEntry("entered as transfer student or MET student", "2278", fy)).toBe(false);
    expect(appliesForEntry("incoming first-year students", "2278", tr)).toBe(false);
    expect(appliesForEntry("entered as first-year fall 2018 or later; transfer fall 2020 or later", "2198", tr)).toBe(false);
    expect(appliesForEntry("entered as first-year fall 2018 or later; transfer fall 2020 or later", "2198", fy)).toBe(true);
  });
});

describe("transfer and exam credit in the audit", () => {
  const cat = miniCatalog();
  it("counts each transfer line with no BU equivalent", () => {
    const pool = buildPool(xfer(8).map((r) => ({ ...r, code: "Transfer: Elective" })), null, cat, { useAP: true });
    expect(pool.reduce((s, c) => s + c.credits, 0)).toBe(8);
  });

  it("keeps transfer courses out of the Hub and lets AP count", () => {
    const hubCourse = { code: "CAS MA 123" };
    const area = (src: CourseRecord["source"]) => {
      const r = audit({ catalog: cat, sets: [miniHub()], pool: buildPool([done(hubCourse.code, undefined, { source: src, strm: undefined })], null, cat, { useAP: true }) });
      return r.sets[0].root.children!.filter((n) => n.status === "satisfied").length;
    };
    expect(area("transfer")).toBe(0);
    expect(area("AP")).toBeGreaterThan(0);
  });
});
