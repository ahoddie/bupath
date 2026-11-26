import { describe, expect, it } from "vitest";
import { parseStrm } from "../terms";
import type { AbroadProgram, CourseRecord, OfferingHistory, Plan, Preferences, Student } from "../types";
import { validateInput, type InputCheckInput, type InputIssueCode } from "../validate-input";
import { c, catalogOf, course, done, prefs } from "./fixtures";

const cat = catalogOf([
  course("CAS CS 111"),
  course("CAS CS 112", { prerequisites: c("CAS CS 111") }),
  course("CAS CS 210", { prerequisites: c("CAS CS 112") }),
  course("CAS WR 120"),
  course("CAS MA 123"),
  course("CAS PH 100"),
  course("CAS EC 101"),
  course("CAS EC 102"),
  course("CAS HI 101"),
  course("CAS AR 100"),
  course("CAS MU 101", { repeatable: true, credits: 2 }),
  course("CAS DS 210", { crossListings: ["CAS CS 210X"] }),
  course("CAS CS 210X", { crossListings: ["CAS DS 210"] }),
  course("CAS XX 401", { credits: 4, creditsMin: 2, creditsMax: 4 }),
  course("CAS OL 100", { catalogYears: ["2023-2024", "2026-2027"] }),
]);

/** Entered Fall 2024; now Fall 2026 (the start of year 3). */
const fourTerms: CourseRecord[] = [
  ...["CAS CS 111", "CAS WR 120", "CAS MA 123", "CAS PH 100"].map((x) => done(x, "2248")),
  ...["CAS CS 112", "CAS EC 101", "CAS HI 101", "CAS AR 100"].map((x) => done(x, "2251")),
  ...["CAS CS 210", "CAS EC 102", "CAS DS 210", "CAS XX 401"].map((x) => done(x, "2258")),
  ...["CAS OL 100", "CAS MU 101"].map((x) => done(x, "2261")),
  ...["CAS ZZ 1", "CAS ZZ 2"].map((x) => done(x, "2261", { source: "BU", credits: 4 })).map((r) => ({ ...r, code: r.code === "CAS ZZ 1" ? "CAS EC 101X" : "CAS HI 101X" })),
];

const student = (history: CourseRecord[] = fourTerms, p: Partial<Preferences> = {}): Student => ({ entryStrm: "2248", history, prefs: prefs(p), programs: [] });
const run = (o: Partial<InputCheckInput> = {}) => validateInput({ catalog: cat, student: student(), now: "2268", ...o });
const codesOf = (o: Partial<InputCheckInput> = {}) => run(o).map((i) => i.code);
const only = (code: InputIssueCode, o: Partial<InputCheckInput> = {}) => run(o).filter((i) => i.code === code);

describe("validateInput", () => {
  it("passes a tidy record", () => {
    const clean = fourTerms.filter((r) => !/X$/.test(r.code) && r.code !== "CAS OL 100");
    // 50 credits after two years: summers make 128 by Spring 2028 reachable
    expect(validateInput({ catalog: cat, student: student(clean, { summer: true }), now: "2268" })).toEqual([]);
  });

  describe("terms", () => {
    it("flags a missing fall or spring with no leave noted", () => {
      const gap = fourTerms.filter((r) => r.strm !== "2251");
      const g = only("TERM_GAP", { student: student(gap) });
      expect(g.map((i) => i.strm)).toEqual(["2251"]);
      expect(g[0].reason).toBe("No courses are entered for Spring 2025 and no leave is noted for it");
      expect(only("TERM_GAP", { student: student(gap), leaves: ["2251"] })).toEqual([]);
      expect(only("TERM_GAP", { student: student(gap, { abroadTerms: [{ strm: "2251", programId: "x" }] }) })).toEqual([]);
    });

    it("flags terms before entry, future terms marked completed, and past terms still in progress", () => {
      const h = [done("CAS CS 111", "2241"), done("CAS EC 101", "2271"), done("CAS PH 100", "2268"), done("CAS HI 101", "2261", { status: "in_progress" })];
      const issues = run({ student: student(h) });
      const of = (code: InputIssueCode) => issues.filter((i) => i.code === code).map((i) => [i.severity, i.strm]);
      expect(of("TERM_BEFORE_ENTRY")).toEqual([["error", "2241"]]);
      expect(of("FUTURE_TERM_COMPLETED")).toEqual([["error", "2271"], ["warning", "2268"]]);
      expect(of("PAST_TERM_IN_PROGRESS")).toEqual([["warning", "2261"]]);
    });

    it("flags bad term codes and history listed out of order", () => {
      const h = [done("CAS CS 112", "2251"), done("CAS CS 111", "2248"), done("CAS PH 100", "2253")];
      expect(codesOf({ student: student(h) })).toEqual(expect.arrayContaining(["INVALID_TERM", "TERMS_OUT_OF_ORDER"]));
    });

    it("flags plan terms out of order", () => {
      const plan: Plan = { terms: ["2271", "2268"].map((strm) => ({ strm, label: parseStrm(strm).label, kind: "regular" as const, items: [] })), flags: [], graduationStrm: null, targetGraduationStrm: "2281" };
      expect(only("TERMS_OUT_OF_ORDER", { plan })[0]).toMatchObject({ severity: "error" });
    });
  });

  describe("credits", () => {
    it("flags credits that differ from the Bulletin, unless inside a variable range", () => {
      const h = [done("CAS CS 111", "2248", { credits: 3 }), done("CAS XX 401", "2248", { credits: 2 })];
      const d = only("CREDITS_DIFFER_FROM_CATALOG", { student: student(h) });
      expect(d.map((i) => i.courses[0])).toEqual(["CAS CS 111"]);
      expect(d[0].reason).toMatch(/entered as 3 credits; the Bulletin lists 4/);
    });

    it("flags negative or non-numeric credits", () => {
      const h = [done("CAS CS 111", "2248", { credits: -4 }), done("CAS PH 100", "2248", { credits: "four" as unknown as number })];
      expect(only("CREDITS_INVALID", { student: student(h) })).toHaveLength(2);
    });

    it("flags impossible term totals", () => {
      const big = ["CAS CS 111", "CAS WR 120", "CAS MA 123", "CAS PH 100", "CAS EC 101", "CAS EC 102", "CAS HI 101"].map((x) => done(x, "2248"));
      expect(only("TERM_CREDITS_IMPOSSIBLE", { student: student(big) })[0].reason).toMatch(/Fall 2024 adds up to 28 credits; a term holds at most 24/);
      const zero = [done("CAS CS 111", "2248", { credits: 0 })];
      expect(only("TERM_CREDITS_IMPOSSIBLE", { student: student(zero) })[0].severity).toBe("warning");
    });

    it("flags implausible totals and more external credit than BU applies", () => {
      const ap = Array.from({ length: 16 }, (_, i): CourseRecord => ({ code: `AP X${i}`, source: "AP", status: "completed", credits: 4 }));
      const e = only("EXTERNAL_CREDIT_OVER_LIMIT", { student: student(ap) });
      expect(e[0].reason).toMatch(/add up to 64; BU applies at most 60 external units/);
      expect(only("EXTERNAL_CREDIT_OVER_LIMIT", { student: student(ap), transferStudent: true })).toEqual([]);
      const many = Array.from({ length: 55 }, (_, i): CourseRecord => ({ code: `TR X${i}`, source: "transfer", status: "completed", credits: 4 }));
      expect(codesOf({ student: student(many) })).toContain("TOTAL_CREDITS_IMPLAUSIBLE");
    });
  });

  describe("duplicates", () => {
    it("flags a course entered twice and both halves of a cross-listing", () => {
      const h = [done("CAS CS 111", "2248"), done("CAS CS 111", "2251"), done("CAS PH 100", "2248"), done("CAS PH 100", "2248"), done("CAS DS 210", "2251"), done("CAS CS 210X", "2258")];
      const issues = run({ student: student(h) });
      expect(issues.filter((i) => i.code === "DUPLICATE_ENTRY").map((i) => [i.courses[0], i.severity])).toEqual([
        ["CAS PH 100", "error"],
        ["CAS CS 111", "warning"],
      ]);
      expect(issues.find((i) => i.code === "CROSS_LISTED_TWICE")!.courses).toEqual(["CAS DS 210", "CAS CS 210X"]);
    });

    it("lets repeatable courses and retakes after a failure through", () => {
      const h = [done("CAS MU 101", "2248"), done("CAS MU 101", "2251"), done("CAS CS 111", "2248", { status: "failed" }), done("CAS CS 111", "2251")];
      expect(codesOf({ student: student(h) }).filter((x) => x.startsWith("DUPLICATE"))).toEqual([]);
    });
  });

  describe("catalog and offerings", () => {
    it("flags courses BUPath's catalog does not have, or not in that year's Bulletin", () => {
      const h = [done("CAS ZZ 999", "2248"), done("CAS OL 100", "2248")];
      const issues = run({ student: student(h) });
      expect(issues.find((i) => i.code === "COURSE_NOT_IN_CATALOG")!.courses).toEqual(["CAS ZZ 999"]);
      expect(issues.find((i) => i.code === "COURSE_NOT_IN_CATALOG_YEAR")!.reason).toMatch(/not in the 2024-2025 Bulletin \(it is listed in 2023-2024, 2026-2027\)/);
    });

    it("flags a course that did not run that term", () => {
      const terms = ["2238", "2241", "2248", "2251", "2258", "2261"].map((strm) => ({ ...parseStrm(strm), complete: true }));
      const oh: OfferingHistory = {
        terms,
        byCourse: new Map([["CAS CS 111", terms.map((t) => ({ course: "CAS CS 111", strm: t.strm, sectionCount: 2 }))], ["CAS CS 112", [{ course: "CAS CS 112", strm: "2241", sectionCount: 1 }, { course: "CAS CS 112", strm: "2251", sectionCount: 1 }]]]),
        currentCatalogYear: "2026-2027",
      };
      const h = [done("CAS CS 111", "2248"), done("CAS CS 112", "2258")];
      const n = only("NOT_OFFERED_THAT_TERM", { student: student(h), offeringHistory: oh });
      expect(n[0]).toMatchObject({ severity: "warning", strm: "2258" });
      expect(n[0].reason).toBe("The Fall 2025 schedule has no section of CAS CS 112");
      // a term the schedule does not cover falls back to the season pattern
      const later = [done("CAS CS 111", "2248"), done("CAS CS 112", "2268", { status: "in_progress" })];
      expect(only("NOT_OFFERED_THAT_TERM", { student: student(later), offeringHistory: oh, now: "2268" })[0].severity).toBe("info");
    });
  });

  it("flags a completed course whose prerequisite is not in the history", () => {
    const h = [done("CAS CS 112", "2248"), done("CAS CS 210", "2251")];
    const p = only("PREREQ_MISSING_FROM_HISTORY", { student: student(h) });
    expect(p.map((i) => i.courses[0])).toEqual(["CAS CS 112"]);
    expect(p[0].reason).toMatch(/its prerequisite \(CAS CS 111\) is not in the history before it/);
    // AP credit with no term counts as before everything
    expect(only("PREREQ_MISSING_FROM_HISTORY", { student: student([{ code: "CAS CS 111", source: "AP", status: "completed" }, ...h]) })).toEqual([]);
  });

  describe("graduation target", () => {
    it("flags a target already past or not one BUPath plans for", () => {
      expect(only("GRADUATION_TARGET_PAST", { student: student([], { graduationTargetYears: 3 }), now: "2278" })[0].reason).toMatch(/3-year target from Fall 2024 ends in Spring 2027/);
      expect(codesOf({ student: student([], { graduationTargetYears: 2 as 3 }) })).toContain("GRADUATION_TARGET_INVALID");
    });

    it("flags a target the remaining terms cannot hold", () => {
      // 8 courses done, 96 credits to go in 4 terms: overload with summers holds 112, the 4-course load 64
      const eight = fourTerms.slice(0, 8);
      const warn = only("GRADUATION_TARGET_UNREACHABLE", { student: student(eight) });
      expect(warn[0]).toMatchObject({ severity: "warning" });
      expect(warn[0].reason).toBe("96 credits are still needed by Spring 2028; 4 courses a term holds 64");
      // at 3.5 years only 3 terms are left, and even overload with summers holds 92
      expect(only("GRADUATION_TARGET_UNREACHABLE", { student: student(eight, { graduationTargetYears: 3.5 }) })[0].severity).toBe("error");
      const err = only("GRADUATION_TARGET_UNREACHABLE", { student: student([], { graduationTargetYears: 3 }) });
      expect(err[0].severity).toBe("error");
    });
  });

  describe("abroad terms", () => {
    const programs = new Map<string, AbroadProgram>([["madrid", { id: "madrid", name: "Madrid Internship", terms: ["fall"], offeredCourses: [], hubOffered: [] }]]);
    it("flags overlapping, past, unknown and off-season abroad terms", () => {
      const abroadTerms = [
        { strm: "2271", programId: "madrid" },
        { strm: "2271", programId: "london" },
        { strm: "2258", programId: "madrid" },
      ];
      const issues = run({ student: student(fourTerms.slice(0, 8), { abroadTerms }), abroadPrograms: programs });
      const codes = issues.map((i) => i.code);
      expect(codes).toEqual(expect.arrayContaining(["ABROAD_TERMS_OVERLAP", "ABROAD_TERM_PAST", "ABROAD_PROGRAM_UNKNOWN", "ABROAD_SEASON_MISMATCH"]));
      expect(issues.find((i) => i.code === "ABROAD_SEASON_MISMATCH")!.reason).toBe("Madrid Internship runs in fall, not spring");
    });
  });

  describe("load", () => {
    it("flags locked courses past the load, in summer with summers off, or in the past", () => {
      const locked = [
        ...["CAS EC 101", "CAS EC 102", "CAS HI 101", "CAS AR 100"].map((code) => ({ code, strm: "2271" })),
        { code: "CAS PH 100", strm: "2275" },
        { code: "CAS MA 123", strm: "2261" },
      ];
      const issues = run({ student: student(fourTerms, { load: 3, locked }) });
      const lc = issues.filter((i) => i.code === "LOAD_CONFLICT").map((i) => i.reason);
      expect(lc).toEqual(expect.arrayContaining([
        "4 courses are locked into Spring 2027, more than the 3-course load",
        "CAS PH 100 is locked into Summer 1 2027, but summer terms are turned off",
      ]));
      expect(issues.find((i) => i.code === "LOCKED_IN_PAST")!.courses).toEqual(["CAS MA 123"]);
    });

    it("flags plan terms that disagree with the load settings", () => {
      const item = (code: string) => ({ code, credits: 4, for: [], reason: "" });
      const plan: Plan = {
        terms: [
          { strm: "2268", label: "Fall 2026", kind: "regular", items: ["A", "B", "C", "D", "E"].map((x) => item(`CAS EC ${x}`)) },
          { strm: "2275", label: "Summer 1 2027", kind: "summer", items: [item("CAS PH 100")] },
        ],
        flags: [],
        graduationStrm: null,
        targetGraduationStrm: "2281",
      };
      const lc = only("LOAD_CONFLICT", { plan }).map((i) => i.reason);
      expect(lc).toEqual(["Summer terms are turned off, but the plan has summer courses", "Fall 2026 has 5 courses, more than the 4-course load"]);
      const four: Plan = { ...plan, terms: [{ ...plan.terms[0], items: plan.terms[0].items.slice(0, 4) }] };
      expect(only("LOAD_CONFLICT", { plan: four, student: student(fourTerms, { load: "overload" }) })[0].reason).toMatch(/Overload is on, but no planned term goes past 18 credits/);
      expect(codesOf({ student: student(fourTerms, { load: 6 as 4 }) })).toContain("LOAD_INVALID");
    });
  });
});
