/** Course search on a small made-up catalog: matching rules, ranking tiers, highlights. */
import { describe, expect, it } from "vitest";
import { courseSearchIndex, editDistance, searchCourses, stem, typoLimit, words } from "../course-search";
import type { OfferingHistory } from "../types";
import { catalogOf, course } from "./fixtures";

const cat = catalogOf([
  course("CAS EC 101", { title: "Introductory Microeconomic Analysis", hubUnits: ["SO1", "CRT"], description: "Supply, demand and markets." }),
  course("CAS EC 102", { title: "Introductory Macroeconomic Analysis", hubUnits: ["SO1"] }),
  course("CAS EC 201", { title: "Intermediate Microeconomic Analysis" }),
  course("CAS BI 116", { title: "Introduction to Microbiology", description: "Bacteria and viruses." }),
  course("CAS CS 111", { title: "Introduction to Computer Science 1", hubUnits: ["QR2"] }),
  course("CAS CS 210", { title: "Computer Systems", hubUnits: ["QR2"] }),
  course("CAS CS 552", { title: "Computer Systems Security" }),
  course("CAS MA 123", { title: "Calculus 1", hubUnits: ["QR2"] }),
  course("CAS MA 124", { title: "Calculus II", hubUnits: ["QR2"] }),
  course("CAS MA 115", { title: "Statistics 1", hubUnits: ["QR2"] }),
  course("CAS CH 203", { title: "Organic Chemistry 1" }),
  course("CAS PS 101", { title: "General Psychology" }),
  course("CAS WR 120", { title: "First-Year Writing Seminar", hubUnits: ["FYW"] }),
  course("CAS EN 220", { title: "Readings in Poetry", hubUnits: ["WIN"], description: "Close reading of the sonnet." }),
  course("CAS LS 111", { title: "First-Semester Spanish" }),
  course("CAS LO 101", { title: "Introductory Microeconomic Analysis", abroadOnly: true }),
  course("CAS LO 150", { title: "London Theatre Today", abroadOnly: true }),
]);
const history: OfferingHistory = {
  terms: [{ strm: "2268", complete: true } as OfferingHistory["terms"][number]],
  byCourse: new Map([["CAS EC 101", [{ course: "CAS EC 101", strm: "2268", sectionCount: 20 }]]]),
  currentCatalogYear: "2026-2027",
};
const idx = courseSearchIndex(cat, { currentCatalogYear: "2026-2027", history });
const top = (q: string, o = {}) => searchCourses(idx, q, { limit: 5, ...o }).hits.map((h) => h.code);

describe("words and distances", () => {
  it("folds case, accents, plurals and roman numerals", () => {
    expect(words("Café Économiques II").map((w) => w.stem)).toEqual(["cafe", "economique", "2"]);
    expect(stem("studies")).toBe("study");
    expect(stem("analysis")).toBe("analysis");
  });
  it("counts a transposition as one edit and measures prefixes", () => {
    expect(editDistance("intor", "intro", 2).full).toBe(1);
    expect(editDistance("vomputer", "computer", 2).full).toBe(1);
    expect(editDistance("intor", "introductory", 1).prefix).toBe(1);
    expect(editDistance("abc", "xyz", 1).full).toBe(2);
  });
  it("allows more typos in longer words", () => {
    expect([3, 5, 8, 12].map(typoLimit)).toEqual([0, 1, 2, 3]);
  });
});

describe("course search", () => {
  it("finds a course from shortened words", () => {
    expect(top("intro micro")[0]).toBe("CAS EC 101");
    expect(top("intro macro")[0]).toBe("CAS EC 102");
    expect(top("calc")[0]).toMatch(/CAS MA 12[34]/);
  });
  it("tolerates typos", () => {
    expect(top("vomputer systems")[0]).toBe("CAS CS 210");
    expect(top("calculsu")[0]).toMatch(/CAS MA 12[34]/);
    expect(top("psycholgy")[0]).toBe("CAS PS 101");
  });
  it("puts the whole title ahead of a longer title", () => {
    expect(top("computer systems").slice(0, 2)).toEqual(["CAS CS 210", "CAS CS 552"]);
  });
  it("reads code forms", () => {
    for (const q of ["ec101", "EC 101", "cas ec 101", "econ 101", "economics 101"]) expect(top(q)[0]).toBe("CAS EC 101");
    expect(top("cs111")[0]).toBe("CAS CS 111");
    expect(top("comp sci 111")[0]).toBe("CAS CS 111");
    expect(searchCourses(idx, "ec 101").hits[0].codeMatch).toBe(true);
  });
  it("uses the synonym table", () => {
    expect(top("orgo")[0]).toBe("CAS CH 203");
    expect(top("stats")[0]).toBe("CAS MA 115");
    expect(top("calc 2")[0]).toBe("CAS MA 124");
    expect(top("spanish 1")[0]).toBe("CAS LS 111");
  });
  it("matches BU Hub names and codes", () => {
    const qr = top("qr2", { limit: 10 });
    expect(qr.length).toBe(5);
    expect(qr.every((c) => cat.get(c)!.hubUnits.includes("QR2"))).toBe(true);
    expect(top("writing intensive")[0]).toBe("CAS EN 220");
    expect(top("qr2 calculus").slice(0, 2).sort()).toEqual(["CAS MA 123", "CAS MA 124"]);
  });
  it("ranks description matches below title matches", () => {
    expect(top("microbiology bacteria")[0]).toBe("CAS BI 116");
    expect(top("sonnet")).toEqual(["CAS EN 220"]);
    expect(top("micro")[0]).toBe("CAS EC 101");
  });
  it("leaves out an abroad copy of a home course, and keeps abroad-only courses", () => {
    expect(top("introductory microeconomic analysis")).not.toContain("CAS LO 101");
    expect(top("london theatre")[0]).toBe("CAS LO 150");
    expect(top("cas lo 101")[0]).toBe("CAS LO 101");
  });
  it("applies the hub and department filters", () => {
    expect(top("", { hub: "SO1" }).sort()).toEqual(["CAS EC 101", "CAS EC 102"]);
    expect(top("analysis", { dept: "CAS EC" }).length).toBe(3);
    expect(top("")).toEqual([]);
  });
  it("marks the matched part of each title word", () => {
    const p = searchCourses(idx, "introduct").hits.find((x) => x.code === "CAS EC 101")!;
    expect(p.titleMatches.map(([a, b]) => cat.get(p.code)!.title.slice(a, b))).toEqual(["Introduct"]);
    const h = searchCourses(idx, "intro micro").hits[0];
    const t = cat.get(h.code)!.title;
    expect(h.titleMatches.map(([a, b]) => t.slice(a, b))).toEqual(["Intro", "Microeconomic"]);
    const typo = searchCourses(idx, "vomputer").hits[0];
    expect(typo.titleMatches.map(([a, b]) => cat.get(typo.code)!.title.slice(a, b))).toEqual(["Computer"]);
  });
});

describe("lettered schedule codes", () => {
  const vcat = catalogOf([
    course("CAS CH 101", { title: "General Chemistry 1" }),
    course("CAS CH 101S", { title: "GEN CHEM 1", variantOf: "CAS CH 101" }),
    course("CAS CH 102", { title: "General Chemistry 2" }),
  ]);
  const vhist: OfferingHistory = {
    terms: [{ strm: "2268", complete: true }, { strm: "2275", complete: true }] as OfferingHistory["terms"],
    byCourse: new Map([
      ["CAS CH 101", [{ course: "CAS CH 101", strm: "2268", sectionCount: 4 }]],
      ["CAS CH 101S", [{ course: "CAS CH 101S", strm: "2275", sectionCount: 2 }]],
    ]),
    currentCatalogYear: "2026-2027",
  };
  const vidx = courseSearchIndex(vcat, { history: vhist });
  const codes = (q: string, o = {}) => searchCourses(vidx, q, { limit: 10, ...o }).hits.map((h) => h.code);

  it("lists a summer code under its home course", () => {
    expect(codes("general chemistry")).toEqual(["CAS CH 101", "CAS CH 102"]);
    expect(codes("ch 101")[0]).toBe("CAS CH 101");
    expect(codes("ch 101")).not.toContain("CAS CH 101S");
    expect(codes("", { dept: "CAS CH" })).toEqual(["CAS CH 101", "CAS CH 102"]);
  });
  it("gives the home course the summers its lettered code ran", () => {
    expect(codes("", { season: "summer" })).toEqual(["CAS CH 101"]);
  });
  it("finds the lettered code by its exact code or where a list names it", () => {
    expect(codes("ch 101s")[0]).toBe("CAS CH 101S");
    expect(codes("CAS CH 101S")[0]).toBe("CAS CH 101S");
    expect(codes("", { only: ["CAS CH 101S"] })).toEqual(["CAS CH 101S"]);
  });
});
