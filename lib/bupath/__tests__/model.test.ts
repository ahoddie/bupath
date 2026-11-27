import { describe, expect, it } from "vitest";
import { fromEngine, honorsOffered } from "../model";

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
