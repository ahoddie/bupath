import { describe, expect, it } from "vitest";
import { courseFromRow } from "../adapters";

const row = (code: string, prerequisites: unknown) =>
  ({ code, school_prefix: "SED", dept: "ED", number: "410", level: 400, title: "Social Context of Education", credits: 2, prerequisites }) as Parameters<typeof courseFromRow>[0];

describe("courseFromRow", () => {
  it("drops a course listed as its own prerequisite", () => {
    expect(courseFromRow(row("SED ED 410", { type: "course", course: "SED ED 410" })).prerequisites).toBeNull();
  });
  it("keeps the other prerequisites around a self-reference", () => {
    const c = courseFromRow(row("SED ED 410", { type: "all_of", children: [{ type: "course", course: "SED ED 410" }, { type: "course", course: "SED ED 100" }] }));
    expect(c.prerequisites).toEqual({ type: "course", course: "SED ED 100" });
  });
  it("takes a course's own pre-lab in the same term (CH 204P beside CH 204)", () => {
    const c = courseFromRow(row("CAS CH 204", { type: "all_of", children: [{ type: "course", course: "CAS CH 203" }, { type: "course", course: "CAS CH 204P" }] }));
    expect(c.prerequisites).toEqual({ type: "course", course: "CAS CH 203" });
    expect(c.corequisites).toEqual({ type: "course", course: "CAS CH 204P" });
  });
});
