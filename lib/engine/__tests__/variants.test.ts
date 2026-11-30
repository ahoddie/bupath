/** Lettered schedule codes (CAS CH 101S, CAS EC 322E) link to the home course they stand in for. */
import { describe, expect, it } from "vitest";
import { fillCatalogGaps } from "../adapters";
import { courseInfo } from "../course-info";
import { course } from "./fixtures";
import type { Course } from "../types";

describe("lettered schedule codes", () => {
  const make = () => new Map<string, Course>([
    ["CAS CH 101", course("CAS CH 101", { title: "General Chemistry 1" })],
    ["CAS CH 101S", course("CAS CH 101S", { title: "GEN CHEM 1" })],
    ["CAS EC 322", course("CAS EC 322", { title: "Political Economy of the Middle East" })],
    ["CAS EC 322E", course("CAS EC 322E", { title: "ECON OF MENA" })],
    ["CAS AA 307E", course("CAS AA 307E", { title: "Abroad only" })],
  ]);
  const sections = [
    { strm: "2275", course_code: "CAS CH 101S", section: "A1", campus_location: "Charles River", enrollment_total: 40 },
    { strm: "2276", course_code: "CAS CH 101S", section: "A1", campus_location: "Charles River", enrollment_total: 30 },
    { strm: "2271", course_code: "CAS EC 322E", section: "A1", campus_location: "London", enrollment_total: 12 },
  ];

  it("names the home course and the seasons each code ran", () => {
    const cat = make();
    fillCatalogGaps(cat, sections);
    fillCatalogGaps(cat, sections);
    expect(cat.get("CAS CH 101S")!.variantOf).toBe("CAS CH 101");
    expect(cat.get("CAS CH 101")!.variants).toEqual([{ code: "CAS CH 101S", seasons: ["summer"], abroad: false }]);
    expect(cat.get("CAS EC 322")!.variants).toEqual([{ code: "CAS EC 322E", seasons: ["spring"], abroad: true }]);
    expect(cat.get("CAS AA 307E")!.variantOf).toBeUndefined();
    expect(courseInfo(cat.get("CAS CH 101")!).variants?.[0].code).toBe("CAS CH 101S");
  });
});

describe("prerequisites the Bulletin words for others", () => {
  const make = () => new Map<string, Course>([
    ["WED SE 706", course("WED SE 706")],
    ["WED SE 515", course("WED SE 515", { prerequisites: { type: "course", course: "WED SE 706" }, prerequisitesRaw: "Graduate Prerequisites: (WEDSE 706)" })],
    ["SED ED 410", course("SED ED 410", { catalogYears: ["2022-2023", "2023-2024"] })],
    ["WED ED 410", course("WED ED 410", { catalogYears: ["2024-2025", "2026-2027"] })],
    ["WED ED 412", course("WED ED 412", { prerequisites: { type: "course", course: "SED ED 410" }, prerequisitesRaw: "Undergraduate Prerequisites: (SEDED410)" })],
  ]);

  it("leaves an undergraduate free of prerequisites listed only for graduate students", () => {
    const cat = make();
    fillCatalogGaps(cat, []);
    expect(cat.get("WED SE 515")!.prerequisites).toBeNull();
  });

  it("reads a prerequisite under a school's former code as the course under its current one", () => {
    const cat = make();
    fillCatalogGaps(cat, []);
    expect(cat.get("WED ED 412")!.prerequisites).toEqual({ type: "course", course: "WED ED 410" });
  });
});

describe("language courses past the fourth semester", () => {
  const fyw: Course["prerequisites"] = { type: "pattern", filter: { hub: "FYW" }, label: "First-Year Writing Seminar" };
  const make = () => new Map<string, Course>([
    ["CAS LF 212", course("CAS LF 212")],
    ["CAS LF 458", course("CAS LF 458", { title: "The Nonbinary Nineteenth Century", prerequisites: fyw })],
    ["CAS LY 212", course("CAS LY 212")],
    ["CAS LY 441", course("CAS LY 441", { title: "1001 Nights in the World Literary Imagination", prerequisites: fyw })],
    ["CAS LF 342E", course("CAS LF 342E", { title: "Paris Esthetique" })],
  ]);
  const sections = [
    { strm: "2228", course_code: "CAS LF 342E", section: "A1", campus_location: "Charles River", enrollment_total: 0 },
    { strm: "2231", course_code: "CAS LF 342E", section: "A1", campus_location: "Extension - USA", enrollment_total: 7 },
  ];

  it("follows the fourth semester when taught in the language, beside the writing seminar", () => {
    const cat = make();
    fillCatalogGaps(cat, sections);
    expect(cat.get("CAS LF 458")!.prerequisites).toEqual({ type: "all_of", children: [fyw, { type: "course", course: "CAS LF 212" }] });
    expect(cat.get("CAS LY 441")!.prerequisites).toEqual(fyw);
  });

  it("leaves a culture course taught in English free of the language sequence", () => {
    const cat = new Map<string, Course>([
      ["CAS LC 212", course("CAS LC 212")],
      ["CAS LC 261", course("CAS LC 261", { title: "Chinese Religion" })],
      ["CAS LC 480", course("CAS LC 480", { title: "Modern Chinese Literature & Film" })],
      ["CAS LJ 212", course("CAS LJ 212")],
      ["CAS LJ 306", course("CAS LJ 306", { title: "Japanese through Food Culture" })],
    ]);
    fillCatalogGaps(cat, []);
    expect(cat.get("CAS LC 261")!.prerequisites).toBeNull();
    expect(cat.get("CAS LC 480")!.prerequisites).toBeNull();
    expect(cat.get("CAS LJ 306")!.prerequisites).toEqual({ type: "course", course: "CAS LJ 212" });
  });

  it("reads an abroad code with only empty or Extension listings at home as abroad only", () => {
    const cat = make();
    fillCatalogGaps(cat, sections);
    expect(cat.get("CAS LF 342E")!.abroadOnly).toBe(true);
  });
});
