import { describe, expect, it } from "vitest";
import { coursesToMeet, evalPrereq } from "../rules";
import { c, catalogOf, course } from "./fixtures";

describe("evalPrereq", () => {
  const catalog = catalogOf([course("CAS CH 102"), course("CAS CH 110"), course("CAS CH 112"), course("CAS BI 203")]);
  it("takes the advanced or intensive general chemistry for the standard one", () => {
    for (const taken of ["CAS CH 110", "CAS CH 112"]) expect(evalPrereq(c("CAS CH 102"), { catalog, done: new Set([taken]), creditsEarned: 8 }).met).toBe(true);
  });
  it("still asks for a course nothing covers", () => {
    expect(evalPrereq(c("CAS CH 110"), { catalog, done: new Set(["CAS CH 102"]), creditsEarned: 8 }).met).toBe(false);
  });
});

describe("coursesToMeet", () => {
  it("meets a list inside a list with a course BU still lists, past one it no longer does", () => {
    // LF 350: one of LF 303 (no longer listed), 307 or 308, and the writing seminar
    const catalog = catalogOf([course("CAS LF 307"), course("CAS LF 308"), course("CAS WR 120")]);
    const tree = { type: "all_of" as const, children: [{ type: "one_of" as const, children: [c("CAS LF 303"), c("CAS LF 307"), c("CAS LF 308")] }, c("CAS WR 120")] };
    const ctx = { catalog, done: new Set(["CAS WR 120"]), creditsEarned: 999 };
    expect(evalPrereq(tree, ctx).met).toBe(false);
    expect(coursesToMeet(tree, ctx)).toEqual(["CAS LF 307"]);
  });
});
