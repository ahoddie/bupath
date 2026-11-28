import { describe, expect, it } from "vitest";
import { planDegree, type OfferingLookup } from "../planner";
import { validatePlan } from "../validate";
import { parseStrm } from "../terms";
import type { AbroadProgram, CourseRecord, RequirementSet, Student } from "../types";
import { c, catalogOf, course, done, miniCatalog, miniHub, miniMajor, prefs } from "./fixtures";

const cat = miniCatalog();

function filler(n: number): CourseRecord[] {
  return Array.from({ length: n }, (_, i) => done(`CAS XX ${100 + i}`, "2248"));
}

/** CS 330 runs only in fall, CS 440 only in spring, everything else is likely every fall and spring. */
const offering: OfferingLookup = (code, strm) => {
  const s = parseStrm(strm).season;
  let p = s.startsWith("summer") ? 0.2 : 0.9;
  if (code === "CAS CS 330") p = s === "fall" ? 0.95 : 0.05;
  if (code === "CAS CS 440") p = s === "spring" ? 0.9 : 0.05;
  if (code === "CAS CS 411") p = 0.2;
  return { course: code, strm, probability: p, rawProbability: p, confidence: "high", pattern: "irregular", reason: `test table: ${Math.round(p * 100)}%` };
};

function student(o: Partial<Student["prefs"]> = {}, extra: Partial<Student> = {}): Student {
  return {
    entryStrm: "2248",
    history: [done("CAS CS 111", "2248"), done("CAS WR 120", "2248"), ...filler(14)],
    prefs: prefs(o),
    programs: [miniMajor(), miniHub()],
    ...extra,
  };
}

const planned = (r: ReturnType<typeof planDegree>) =>
  r.plan.terms.flatMap((t) => t.items.filter((i) => i.code).map((i) => ({ code: i.code!, strm: t.strm })));
const termOf = (r: ReturnType<typeof planDegree>, code: string) => planned(r).find((p) => p.code === code)?.strm;

describe("planner", () => {
  const r = planDegree({ catalog: cat, student: student(), startStrm: "2268", offering });

  it("plans every requirement and reaches 128 credits", () => {
    expect(r.audit.sets.map((s) => s.status)).toEqual(["in_plan", "in_plan"]);
    expect(r.audit.credits.total).toBeGreaterThanOrEqual(128);
  });

  it("puts prerequisites before the courses that need them", () => {
    expect(termOf(r, "CAS CS 112")! < termOf(r, "CAS CS 210")!).toBe(true);
    const issues = validatePlan({ catalog: cat, student: student(), plan: r.plan, offering, auditResult: r.audit });
    expect(issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("places courses in terms where they are likely to run", () => {
    for (const p of planned(r)) expect(offering(p.code, p.strm).probability).toBeGreaterThanOrEqual(0.5);
  });

  it("gives every placement a reason", () => {
    for (const t of r.plan.terms) for (const i of t.items) expect(i.reason.length).toBeGreaterThan(5);
    const t210 = r.plan.terms.flatMap((t) => t.items).find((i) => i.code === "CAS CS 210")!;
    expect(t210.reason).toBe("Comes after CAS CS 112.");
  });

  it("is deterministic", () => {
    const again = planDegree({ catalog: cat, student: student(), startStrm: "2268", offering });
    expect(JSON.stringify(again.plan)).toBe(JSON.stringify(r.plan));
  });

  it("prefers courses that fill several open requirements (major elective that also covers a HUB gap)", () => {
    const hubGap: RequirementSet = {
      id: "hub2",
      layer: "hub",
      name: "Hub",
      policies: [],
      tree: { type: "all_of", children: [{ type: "pattern", filter: { hub: "QR1" }, label: "QR1" }] },
    };
    const major: RequirementSet = {
      id: "m",
      layer: "major",
      name: "m",
      policies: [],
      tree: { type: "one_of", label: "Math", children: [c("CAS MA 242"), c("CAS MA 123")] },
    };
    const rr = planDegree({ catalog: cat, student: student({}, { programs: [major, hubGap] }), startStrm: "2268", offering });
    expect(planned(rr).map((p) => p.code)).toContain("CAS MA 123");
    expect(planned(rr).map((p) => p.code)).not.toContain("CAS MA 242");
  });

  it("keeps locked courses where the student put them and plans must-take courses", () => {
    const s = student({ locked: [{ code: "CAS CS 112", strm: "2271" }], mustTake: ["CAS PH 100"] });
    const rr = planDegree({ catalog: cat, student: s, startStrm: "2268", offering });
    expect(termOf(rr, "CAS CS 112")).toBe("2271");
    expect(rr.plan.terms.find((t) => t.strm === "2271")!.items.find((i) => i.code === "CAS CS 112")!.locked).toBe(true);
    expect(termOf(rr, "CAS PH 100")).toBeDefined();
    expect(termOf(rr, "CAS CS 210")! > "2271").toBe(true);
  });

  it("flags a course with no likely term instead of dropping it", () => {
    const s = student({ mustTake: ["CAS CS 411"] });
    const rr = planDegree({ catalog: cat, student: s, startStrm: "2268", offering });
    expect(termOf(rr, "CAS CS 411")).toBeDefined();
    expect(rr.plan.flags.some((f) => f.code === "LOW_OFFERING_PROBABILITY" && f.courses.includes("CAS CS 411"))).toBe(true);
  });

  it("respects the load and the 18-credit line", () => {
    const rr = planDegree({ catalog: cat, student: student({ load: 3 }), startStrm: "2268", offering });
    for (const t of rr.plan.terms) expect(t.items.filter((i) => i.credits > 0).length).toBeLessThanOrEqual(t.kind === "summer" ? 2 : 3);
    for (const t of r.plan.terms) expect(t.items.reduce((s, i) => s + i.credits, 0)).toBeLessThanOrEqual(18);
  });

  it("adds terms past the target when the work does not fit, and flags late graduation", () => {
    const s = student({ load: 3, graduationTargetYears: 3 });
    const rr = planDegree({ catalog: cat, student: s, startStrm: "2268", offering });
    expect(rr.plan.targetGraduationStrm).toBe("2271");
    expect(rr.plan.graduationStrm! > "2271").toBe(true);
    expect(rr.plan.flags.some((f) => f.code === "GRADUATION_LATE")).toBe(true);
  });

  it("uses summer only when allowed", () => {
    expect(r.plan.terms.some((t) => t.kind === "summer")).toBe(false);
  });

  it("only puts courses the abroad program offers in an abroad term", () => {
    const abroad = new Map<string, AbroadProgram>([
      ["london", { id: "london", name: "London", terms: ["spring"], creditsMax: 16, offeredCourses: ["CAS HI 101"], hubOffered: [] }],
    ]);
    const s = student({ abroadTerms: [{ strm: "2271", programId: "london" }], mustTake: ["CAS HI 101"] });
    const rr = planDegree({ catalog: cat, student: s, startStrm: "2268", offering, abroadPrograms: abroad });
    const t = rr.plan.terms.find((x) => x.strm === "2271")!;
    expect(t.kind).toBe("abroad");
    expect(t.items.filter((i) => i.code).every((i) => i.code === "CAS HI 101")).toBe(true);
    expect(t.items.some((i) => i.placeholder?.startsWith("Placeholder: study abroad course"))).toBe(true);
  });

  it("plans a 4+1 graduate year after the bachelor's", () => {
    const grad: RequirementSet = {
      id: "ms",
      layer: "special",
      name: "MS (test)",
      policies: [{ kind: "shared_credits", text: "up to 8 units", value: { max: 8, unit: "unit" } }],
      tree: { type: "all_of", children: [c("CAS EC 101"), c("CAS HI 101")] },
    };
    const s = student({}, { programs: [miniMajor(), miniHub(), grad], accelerated: { gradSetId: "ms", gradStartStrm: "2288" } });
    const rr = planDegree({ catalog: cat, student: s, startStrm: "2268", offering });
    expect(termOf(rr, "CAS EC 101")! >= "2288").toBe(true);
    expect(termOf(rr, "CAS HI 101")! >= "2288").toBe(true);
    expect(rr.audit.sets[2].status).toBe("in_plan");
    // graduate-year courses do not count toward the bachelor's 128
    expect(rr.audit.credits.total).toBeGreaterThanOrEqual(128);
    expect(rr.plan.graduationStrm! < "2288").toBe(true);
    expect(rr.plan.terms.filter((t) => t.kind === "graduate").map((t) => t.strm)).toEqual(["2288", "2291"]);
  });

  it("swaps to make room for a course that runs only once, and re-flows the chain it moved", () => {
    // Fall 2026 is the only likely term for PH 100, AR 100 and EC 101; CS 112 can move, and CS 320 (needs 112) follows it
    const only2268 = new Set(["CAS PH 100", "CAS AR 100", "CAS EC 101"]);
    const off: OfferingLookup = (code, strm) => {
      const p = only2268.has(code) ? (strm === "2268" ? 0.9 : 0.05) : 0.9;
      return { course: code, strm, probability: p, rawProbability: p, confidence: "high", pattern: "irregular", reason: `test ${p}` };
    };
    const s = student({ load: 3, mustTake: ["CAS CS 112", "CAS CS 320", "CAS AR 100", "CAS EC 101", "CAS PH 100"] }, { programs: [] });
    const rr = planDegree({ catalog: cat, student: s, startStrm: "2268", offering: off });
    expect(termOf(rr, "CAS PH 100")).toBe("2268");
    expect(termOf(rr, "CAS AR 100")).toBe("2268");
    expect(termOf(rr, "CAS EC 101")).toBe("2268");
    expect(termOf(rr, "CAS CS 112")).toBe("2271");
    expect(termOf(rr, "CAS CS 320")).toBe("2278");
    const items = rr.plan.terms.flatMap((t) => t.items);
    expect(items.find((i) => i.code === "CAS CS 112")!.reason).toBe("You picked this course.");
    expect(items.find((i) => i.code === "CAS CS 320")!.reason).toBe("You picked this course. Comes after CAS CS 112.");
    expect(rr.plan.flags.filter((f) => f.code === "LOW_OFFERING_PROBABILITY")).toEqual([]);
  });

  it("auto-picks only courses that run at least half the time", () => {
    // CS 411 runs 20% of the time in the test table, and other CS 300+ courses can fill the electives
    expect(termOf(r, "CAS CS 411")).toBeUndefined();
  });

  it("plans a course once, not again under a lettered code with the same title", () => {
    const base = miniCatalog();
    const cat2 = catalogOf([
      ...[...base.values()].map((x) => (x.code === "CAS CS 411" ? { ...x, title: "Software Engineering" } : x)),
      course("CAS CS 411E", { title: "Software Engineering", prerequisites: c("CAS CS 112") }),
    ]);
    const off: OfferingLookup = (code, strm) => offering(code === "CAS CS 411" || code === "CAS CS 411E" ? "CAS CS 210" : code, strm);
    const rr = planDegree({ catalog: cat2, student: student({ mustTake: ["CAS CS 411"] }), startStrm: "2268", offering: off });
    expect(termOf(rr, "CAS CS 411")).toBeDefined();
    expect(termOf(rr, "CAS CS 411E")).toBeUndefined();
  });

  it("leaves abroad-only courses out of auto-picks", () => {
    const base = miniCatalog();
    const cat2 = catalogOf([...base.values(), course("CAS CS 361E", { abroadOnly: true })]);
    const rr = planDegree({ catalog: cat2, student: student(), startStrm: "2268", offering });
    expect(termOf(rr, "CAS CS 361E")).toBeUndefined();
  });
});

describe("planner load balancing", () => {
  const counts = (r: ReturnType<typeof planDegree>) =>
    r.plan.terms.filter((t) => !parseStrm(t.strm).season.startsWith("summer")).map((t) => t.items.filter((i) => i.credits > 0).length);

  it("keeps a free elective out of a fifth course slot when five are allowed, unless the degree needs it for 128 credits", () => {
    const r = planDegree({ catalog: cat, student: student({ load: "overload" }), startStrm: "2268", offering });
    const regular = r.plan.terms.filter((t) => t.kind === "regular");
    const total = r.audit.credits.total;
    for (const t of regular) {
      const five = t.items.filter((i) => i.credits >= 3).length > 4;
      const free = t.items.find((i) => !i.code && i.placeholder === "Free elective");
      if (five && free) expect(total - free.credits, t.label).toBeLessThan(128);
    }
    expect(total).toBeGreaterThanOrEqual(128);
  });

  it("places required courses before free electives at the five-course load", () => {
    const r = planDegree({ catalog: cat, student: student({ load: "overload" }), startStrm: "2268", offering });
    for (const t of r.plan.terms) expect(t.items.filter((i) => i.credits >= 3).length).toBeLessThanOrEqual(5);
  });
});

describe("class standing lists", () => {
  it("reads 'sophomore, junior, or senior standing' as sophomore standing", async () => {
    const { evalPrereq } = await import("../rules");
    const tree = { type: "condition", condition: "standing", value: "sophomore, junior, or senior" } as const;
    expect(evalPrereq(tree, { catalog: cat, done: new Set(), creditsEarned: 40 }).met).toBe(true);
    expect(evalPrereq(tree, { catalog: cat, done: new Set(), creditsEarned: 20 }).met).toBe(false);
  });
});
