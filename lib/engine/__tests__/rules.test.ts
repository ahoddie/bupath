import { describe, expect, it } from "vitest";
import { evalPrereq } from "../rules";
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
