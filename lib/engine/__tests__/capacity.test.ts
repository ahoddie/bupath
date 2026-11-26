import { describe, expect, it } from "vitest";
import { creditCheck } from "../capacity";
import type { CourseRecord, Student } from "../types";
import { done, miniCatalog, miniMajor, prefs } from "./fixtures";

/** n fake 4-credit completed courses (unknown to the catalog, so 4 credits each). */
function filler(n: number): CourseRecord[] {
  return Array.from({ length: n }, (_, i) => done(`CAS XX ${100 + i}`, "2248"));
}

const cat = miniCatalog();

function student(o: Partial<Student["prefs"]> = {}, history = filler(16)): Student {
  return { entryStrm: "2248", history, prefs: prefs(o), programs: [miniMajor()] };
}

describe("credit check", () => {
  it("fits when remaining terms × load × 4 covers what is needed", () => {
    // Fall 2026 – Spring 2028: 4 terms × 16 = 64; 64 earned, 64 to go
    const r = creditCheck({ catalog: cat, student: student(), startStrm: "2268" });
    expect(r).toMatchObject({ status: "fits", neededCredits: 64, capacityCredits: 64, gapCredits: 0, extraTerms: 0, earnedCredits: 64 });
    expect(r.terms.map((t) => t.credits)).toEqual([16, 16, 16, 16]);
  });

  it("reports the gap, extra terms and settings that would fit", () => {
    const r = creditCheck({ catalog: cat, student: student({ load: 3 }), startStrm: "2268" });
    expect(r).toMatchObject({ status: "over_capacity", capacityCredits: 48, gapCredits: 16, extraTerms: 2 });
    expect(r.alternatives).toEqual([
      { change: "take 4 courses a term", capacityCredits: 64, fits: true },
      { change: "add summer sessions", capacityCredits: 64, fits: true },
      { change: "take 5 courses a term (overload, past 18 credits)", capacityCredits: 80, fits: true },
    ]);
    expect(r.reason).toMatch(/16 credits short/);
  });

  it("needs the programs' remaining credits when they exceed the 128 gap", () => {
    // 30 courses earned (120 credits), none toward the major: major still needs 32
    const r = creditCheck({ catalog: cat, student: student({}, filler(30)), startStrm: "2281" });
    expect(r.creditsTo128).toBe(8);
    expect(r.requirementCredits).toBe(32);
    expect(r.neededCredits).toBe(32);
    expect(r.status).toBe("over_capacity");
  });

  it("counts summer only when allowed, and abroad terms at the program's load", () => {
    const abroad = new Map([["paris", { id: "paris", name: "Paris", terms: ["fall"], creditsMax: 12, offeredCourses: [], hubOffered: [] }]]);
    const r = creditCheck({
      catalog: cat,
      student: student({ summer: true, abroadTerms: [{ strm: "2278", programId: "paris" }] }),
      startStrm: "2268",
      abroadPrograms: abroad,
    });
    expect(r.terms.map((t) => `${t.strm}:${t.kind}:${t.credits}`)).toEqual([
      "2268:regular:16",
      "2271:regular:16",
      "2275:summer:8",
      "2276:summer:8",
      "2278:abroad:12",
      "2281:regular:16",
    ]);
  });

  it("ignores AP credit unless the student allows it", () => {
    const ap = [...filler(15), done("CAS MA 123", undefined, { source: "AP", strm: undefined })];
    expect(creditCheck({ catalog: cat, student: student({ useAP: false }, ap), startStrm: "2268" }).earnedCredits).toBe(60);
    expect(creditCheck({ catalog: cat, student: student({ useAP: true }, ap), startStrm: "2268" }).earnedCredits).toBe(64);
  });
});
