import { describe, expect, it } from "vitest";
import { fromEngine } from "../model";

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
