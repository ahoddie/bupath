import { describe, expect, it } from "vitest";
import { withImplied } from "../implied";
import type { CourseRecord, RuleNode } from "../types";
import { c, catalogOf, course, done } from "./fixtures";

const one = (...codes: string[]): RuleNode => ({ type: "one_of", children: codes.map(c) });
const cat = catalogOf([
  course("CAS LS 111"),
  course("CAS LS 112", { prerequisites: c("CAS LS 111") }),
  course("CAS LS 211", { prerequisites: c("CAS LS 112") }),
  course("CAS LS 212", { prerequisites: c("CAS LS 211") }),
  course("CAS MA 121"),
  course("CAS MA 123"),
  course("CAS MA 124", { prerequisites: one("CAS MA 121", "CAS MA 123") }),
  course("CAS MA 129"),
  course("CAS MA 225", { prerequisites: one("CAS MA 124", "CAS MA 129") }),
  course("CAS PY 211", { prerequisites: { type: "all_of", children: [c("CAS MA 123"), c("CAS PY 105")] } }),
  course("CAS PY 105"),
]);
const added = (h: CourseRecord[], named?: Set<string>) => withImplied(h, cat, named).slice(h.length);

describe("courses a student's record implies", () => {
  it("counts Spanish 1 to 3 as done for a student in fourth-semester Spanish, at 0 credits", () => {
    const a = added([done("CAS LS 212")]);
    expect(a.map((r) => r.code).sort()).toEqual(["CAS LS 111", "CAS LS 112", "CAS LS 211"]);
    expect(a.every((r) => r.credits === 0 && r.status === "completed" && r.strm === undefined)).toBe(true);
  });

  it("counts Calculus I and II as done for a student in Calculus III, through the course the program names", () => {
    expect(added([done("CAS MA 225")]).map((r) => r.code)).toEqual(["CAS MA 124", "CAS MA 121"]);
    expect(added([done("CAS MA 225")], new Set(["CAS MA 123"])).map((r) => r.code)).toEqual(["CAS MA 124", "CAS MA 123"]);
  });

  it("adds only what the record lacks, and every part of a prerequisite that asks for several", () => {
    expect(added([done("CAS MA 129"), done("CAS MA 225", "2258")])).toEqual([]);
    expect(added([done("CAS PY 105"), done("CAS PY 211", "2258")]).map((r) => r.code)).toEqual(["CAS MA 123"]);
  });

  it("follows an in-progress course and passes over a failed or withdrawn one", () => {
    expect(added([done("CAS LS 112", "2268", { status: "in_progress" })]).map((r) => r.code)).toEqual(["CAS LS 111"]);
    expect(added([done("CAS LS 112", "2268", { status: "failed" })])).toEqual([]);
    expect(added([done("CAS LS 112", "2268", { status: "withdrawn" })])).toEqual([]);
  });

  it("gives an implied course the source of the course that implies it, so AP-only credit follows the AP setting", () => {
    expect(added([{ code: "CAS LS 112", source: "AP", status: "completed" }]).map((r) => r.source)).toEqual(["AP"]);
  });
});
