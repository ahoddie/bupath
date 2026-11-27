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
