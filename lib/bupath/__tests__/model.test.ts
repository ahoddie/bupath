import { describe, expect, it } from "vitest";
import { blankSetup, entersAsTransfer, fromEngine, honorsOffered, toStudent, type HistoryEntry } from "../model";
import { termLabel } from "@/lib/engine/terms";

describe("fromEngine", () => {
  it("puts each course an open requirement still needs in To place", () => {
    const open = { setId: "cas-ba-history@2026-2027", layer: "major", path: "0.2.0", label: "American history", namedOptions: [], filters: [], missingCourses: 2, missingCredits: 8, unresolved: false };
    const r = {
      requirements: { sources: [], totalCredits: 128 },
      plan: { terms: [], flags: [], graduationStrm: null, targetGraduationStrm: "2311" },
      audit: { sets: [{ setId: open.setId, open: [open] }], assignments: [] },
      issues: [{ code: "REQUIREMENT_UNPLANNED", severity: "error", courses: [], setId: open.setId, path: "0.2.0", reason: "BA in History: American history still needs 2 courses (8 credits)" }],
    } as unknown as Parameters<typeof fromEngine>[0];
    const s = fromEngine(r, {} as Parameters<typeof fromEngine>[1]);
    expect(s.rail).toHaveLength(2);
    expect(s.rail[0]).toMatchObject({ code: null, placeholder: "American history", credits: 4, for: [{ setId: open.setId, path: "0.2.0" }] });
  });
});

describe("honorsOffered", () => {
  const econ = { kind: "honors", school: "cas", forPrograms: ["cas-ba-economics"] };
  it("offers honors in the major once its major is chosen", () => {
    expect(honorsOffered(econ, ["cas-ba-economics"], "cas")).toBe(true);
    expect(honorsOffered(econ, ["cas-ba-history"], "cas")).toBe(false);
    expect(honorsOffered(econ, ["cas-ba-history", "cas-ba-economics"], "cas")).toBe(true);
  });
  it("offers a school's own honors program to its college and leaves Kilachand to its own checkbox", () => {
    expect(honorsOffered({ kind: "honors", school: "questrom" }, ["questrom-bsba"], "questrom")).toBe(true);
    expect(honorsOffered({ kind: "honors", school: "questrom" }, ["cas-ba-economics"], "cas")).toBe(false);
    expect(honorsOffered({ kind: "honors", school: "khc" }, ["cas-ba-economics"], "cas")).toBe(false);
    expect(honorsOffered({ kind: "major", school: "cas" }, [], "cas")).toBe(false);
  });
});

describe("a new student's first term", () => {
  const first = (iso: string) => termLabel(blankSetup(new Date(iso)).entryStrm);
  it("is the next semester, moving forward as each one starts", () => {
    expect(first("2026-11-26T12:00:00")).toBe("Spring 2027");
    expect(first("2027-01-20T12:00:00")).toBe("Fall 2027");
    expect(first("2027-06-15T12:00:00")).toBe("Fall 2027");
    expect(first("2027-09-05T12:00:00")).toBe("Spring 2028");
  });
});

describe("starting at BU as a first-year or transfer student", () => {
  const credit = (n: number): HistoryEntry[] => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, code: `CAS HI 1${i}0`, title: "History", credits: 4, source: "transfer", status: "completed" }));
  const base = { ...blankSetup(new Date(2026, 10, 30)), entryStrm: "2271" };
  it("follows the student's answer, whatever their transfer credit", () => {
    expect(toStudent({ ...base, transfer: true }).transferStudent).toBe(true);
    expect(toStudent({ ...base, history: credit(10), transfer: false }).transferStudent).toBe(false);
  });
  it("reads 32 or more transfer credits as a transfer until the student answers", () => {
    expect(entersAsTransfer({ ...base, history: credit(8) })).toBe(true);
    expect(entersAsTransfer({ ...base, history: credit(3) })).toBe(false);
  });
  it("starts a College of General Studies student as a first-year", () => {
    expect(toStudent({ ...base, cgs: true, transfer: true }).transferStudent).toBe(false);
  });
});
