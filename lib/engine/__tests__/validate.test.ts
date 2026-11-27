import { describe, expect, it } from "vitest";
import { validatePlan, type IssueCode } from "../validate";
import { parseStrm } from "../terms";
import type { AbroadProgram, Plan, PlanItem, PlanTerm, RequirementSet, Student } from "../types";
import { c, done, miniCatalog, miniMajor, prefs } from "./fixtures";

const cat = miniCatalog();
const offering = (code: string, strm: string) => {
  const p = code === "CAS CS 330" && parseStrm(strm).season === "spring" ? 0.05 : 0.9;
  return { course: code, strm, probability: p, rawProbability: p, confidence: "high" as const, pattern: "fall_only" as const, reason: `ran 0 of the last 4 springs → ${Math.round(p * 100)}%` };
};

const item = (code: string, o: Partial<PlanItem> = {}): PlanItem => ({ code, credits: cat.get(code)?.credits ?? 4, for: [], reason: "test", ...o });
const elective = (n: number): PlanItem[] => Array.from({ length: n }, () => ({ code: null, placeholder: "Free elective", credits: 4, for: [], reason: "test" }));
const term = (strm: string, items: PlanItem[], o: Partial<PlanTerm> = {}): PlanTerm => ({ strm, label: parseStrm(strm).label, kind: "regular", items, ...o });
const plan = (terms: PlanTerm[], target = "2281"): Plan => ({ terms, flags: [], graduationStrm: terms[terms.length - 1].strm, targetGraduationStrm: target });

function student(o: Partial<Student> = {}): Student {
  return {
    entryStrm: "2248",
    history: [done("CAS CS 111", "2248"), ...Array.from({ length: 15 }, (_, i) => done(`CAS XX ${100 + i}`, "2248"))],
    prefs: prefs(),
    programs: [miniMajor()],
    ...o,
  };
}

const codes = (issues: { code: IssueCode }[]) => [...new Set(issues.map((i) => i.code))].sort();

describe("validatePlan", () => {
  it("accepts a clean plan", () => {
    const p = plan([
      term("2268", [item("CAS CS 112"), item("CAS CS 131"), item("CAS MA 123"), ...elective(1)]),
      term("2271", [item("CAS CS 210"), item("CAS CS 237"), item("CAS CS 320"), ...elective(1)]),
      term("2278", [item("CAS CS 330"), item("CAS CS 350"), ...elective(2)]),
      term("2281", elective(4)),
    ]);
    const issues = validatePlan({ catalog: cat, student: student(), plan: p, offering });
    expect(issues.filter((i) => i.severity !== "info")).toEqual([]);
  });

  it("finds a prerequisite placed after the course that needs it, and one not met at all", () => {
    const p = plan([term("2268", [item("CAS CS 210"), item("CAS MA 242"), ...elective(2)]), term("2271", [item("CAS CS 112"), ...elective(3)])]);
    const issues = validatePlan({ catalog: cat, student: student(), plan: p });
    const order = issues.find((i) => i.code === "PREREQ_ORDER")!;
    expect(order.courses).toEqual(["CAS CS 210", "CAS CS 112"]);
    expect(order.reason).toMatch(/needs CAS CS 112 \(planned Spring 2027\) first/);
    expect(issues.find((i) => i.code === "PREREQ_UNMET")!.courses).toEqual(["CAS MA 242"]);
  });

  it("finds a corequisite in a later term", () => {
    const p = plan([term("2268", [item("CAS BI 108"), ...elective(3)]), term("2271", [item("CAS BI 108L"), ...elective(3)])]);
    expect(codes(validatePlan({ catalog: cat, student: student(), plan: p }))).toContain("COREQ_TERM");
  });

  it("finds duplicates but allows repeatable courses", () => {
    const p = plan([term("2268", [item("CAS CS 111"), item("CAS MU 101"), ...elective(2)]), term("2271", [item("CAS MU 101"), ...elective(3)])]);
    const dups = validatePlan({ catalog: cat, student: student(), plan: p }).filter((i) => i.code === "DUPLICATE_COURSE");
    expect(dups.map((d) => d.courses)).toEqual([["CAS CS 111"]]);
  });

  it("flags terms under full time and past 18 credits (error unless overload is on)", () => {
    const p = plan([term("2268", [item("CAS CS 112"), ...elective(1)]), term("2271", elective(5))]);
    const issues = validatePlan({ catalog: cat, student: student(), plan: p });
    expect(issues.find((i) => i.code === "TERM_UNDER_FULL_TIME")!.strm).toBe("2268");
    expect(issues.find((i) => i.code === "TERM_OVERLOAD")!.severity).toBe("error");
    const ok = validatePlan({ catalog: cat, student: student({ prefs: prefs({ load: "overload" }) }), plan: p });
    expect(ok.find((i) => i.code === "TERM_OVERLOAD")!.severity).toBe("warning");
  });

  it("flags a course in a term it is unlikely to run, with the model's reason", () => {
    const p = plan([term("2271", [item("CAS CS 330"), ...elective(3)])]);
    const u = validatePlan({ catalog: cat, student: student(), plan: p, offering }).find((i) => i.code === "UNLIKELY_OFFERED")!;
    expect(u.reason).toMatch(/ran 0 of the last 4 springs/);
  });

  it("flags courses the abroad program does not offer", () => {
    const abroad = new Map<string, AbroadProgram>([["rome", { id: "rome", name: "Rome", terms: ["fall"], offeredCourses: ["CAS AR 100"], hubOffered: [] }]]);
    const p = plan([term("2268", [item("CAS AR 100"), item("CAS CS 112"), ...elective(2)], { kind: "abroad", abroadProgramId: "rome" })]);
    const a = validatePlan({ catalog: cat, student: student(), plan: p, abroadPrograms: abroad }).filter((i) => i.code === "ABROAD_NOT_OFFERED");
    expect(a.map((x) => x.courses)).toEqual([["CAS CS 112"]]);
    expect(a[0].reason).toBe("Rome does not offer CAS CS 112");
  });

  it("flags max_from and exclusion violations against what the plan meant each course for", () => {
    const set: RequirementSet = {
      id: "m",
      layer: "major",
      name: "Major",
      policies: [],
      tree: {
        type: "n_of",
        n: 3,
        label: "Electives",
        children: [
          { type: "pattern", filter: { school: "CAS", dept: "CS", min_number: 300 } },
          { type: "max_from", max: 1, label: "math", children: [c("CAS MA 124"), c("CAS MA 242")] },
          { type: "exclusion", children: [c("CAS CS 350")] },
        ],
      },
    };
    const forM = [{ setId: "m", path: "0" }];
    const p = plan([term("2268", [item("CAS MA 123"), item("CAS MA 124", { for: forM }), item("CAS CS 350", { for: forM }), ...elective(1)]), term("2271", [item("CAS MA 242", { for: forM }), ...elective(3)])]);
    const issues = validatePlan({ catalog: cat, student: student({ programs: [set] }), plan: p });
    expect(issues.find((i) => i.code === "MAX_FROM_EXCEEDED")!.courses).toEqual(["CAS MA 124", "CAS MA 242"]);
    expect(issues.find((i) => i.code === "EXCLUSION_VIOLATION")!.courses).toEqual(["CAS CS 350"]);
  });

  it("leaves a course the list names out of the cap on the rest of its department", () => {
    const set: RequirementSet = {
      id: "m",
      layer: "minor",
      name: "Minor",
      policies: [],
      tree: {
        type: "credits_from",
        credits: 12,
        label: "Three courses",
        children: [c("CAS CS 210"), c("CAS CS 330"), { type: "max_from", max: 1, label: "any CS", children: [{ type: "pattern", filter: { school: "CAS", dept: "CS" } }] }],
      },
    };
    const forM = [{ setId: "m", path: "0" }];
    const p = plan([term("2268", [item("CAS CS 210", { for: forM }), item("CAS CS 330", { for: forM }), item("CAS CS 440", { for: forM }), ...elective(1)])]);
    const issues = validatePlan({ catalog: cat, student: student({ programs: [set], history: [] }), plan: p });
    expect(issues.filter((i) => i.code === "MAX_FROM_EXCEEDED")).toEqual([]);
  });

  it("flags graduation past the target, total under 128, and requirements left unplanned", () => {
    const p = plan([term("2268", elective(4)), term("2288", elective(4), { kind: "extra" })], "2281");
    const c2 = codes(validatePlan({ catalog: cat, student: student(), plan: p }));
    expect(c2).toEqual(expect.arrayContaining(["GRADUATION_LATE", "TOTAL_CREDITS_UNDER", "REQUIREMENT_UNPLANNED"]));
  });

  it("flags 4+1 shared credits past the limit", () => {
    const grad: RequirementSet = {
      id: "ms",
      layer: "special",
      name: "MS",
      policies: [{ kind: "shared_credits", text: "a maximum of 8 units", value: { max: 8, unit: "unit" } }],
      tree: { type: "all_of", children: [c("CAS CS 411"), c("CAS CS 460"), c("CAS PH 100")] },
    };
    const forG = [{ setId: "ms", path: "0" }];
    const p = plan([term("2278", [item("CAS CS 411", { for: forG }), item("CAS CS 460", { for: forG }), item("CAS PH 100", { for: forG }), ...elective(1)])]);
    const s = student({ programs: [miniMajor(), grad], accelerated: { gradSetId: "ms", gradStartStrm: "2288" } });
    const issue = validatePlan({ catalog: cat, student: s, plan: p }).find((i) => i.code === "SHARED_CREDITS_EXCEEDED")!;
    expect(issue.reason).toMatch(/12 undergraduate credits.*at most 8/);
  });

  it("flags forbidden program pairings", () => {
    const minor: RequirementSet = { id: "cs-minor@x", layer: "minor", name: "CS minor", tree: { type: "all_of", children: [] }, policies: [{ kind: "forbidden_pairing", text: "Not open to CS majors", value: { other: "cas-ba-cs@test" } }] };
    const p = plan([term("2268", elective(4))]);
    expect(codes(validatePlan({ catalog: cat, student: student({ programs: [miniMajor(), minor] }), plan: p }))).toContain("FORBIDDEN_PAIRING");
  });
});
