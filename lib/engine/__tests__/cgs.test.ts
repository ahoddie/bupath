/** College of General Studies: requirement sets, core placement, the summer term, year-3 start and graduation. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProgramFile } from "../adapters";
import { creditCheck } from "../capacity";
import { cgsCalendar, cgsPathwayTo, degreeTarget, withCgsWriting, withPathwayScience } from "../cgs";
import { DEFAULT_DATA_DIR, loadRequirementLibrary } from "../node/load-bupath-data";
import { planDegree, type OfferingLookup } from "../planner";
import { buildRequirements, type LayerSetFile, type ProgramSelection, type RequirementLibrary } from "../requirements";
import { parseStrm } from "../terms";
import { coursesNamed } from "../rules";
import type { Plan, RuleNode, Student } from "../types";
import { validateInput } from "../validate-input";
import { validatePlan } from "../validate";
import { yearOfStudy } from "../timing";
import { c, catalogOf, course, prefs } from "./fixtures";

// ---------------------------------------------------------------- library, shaped like the scrape's CGS files

const YEAR = "2026-2027";
const layer = (type: LayerSetFile["owner_type"], owner: string, tree: RuleNode): LayerSetFile => ({
  id: `${owner}@${YEAR}`,
  owner_type: type,
  owner_id: owner,
  catalog_year: YEAR,
  name: `${owner} requirements`,
  rule_tree: tree,
  policies: [],
});
const program = (id: string, name: string, kind: string, school: string, tree: RuleNode): ProgramFile => ({
  program_id: id,
  school_id: school,
  name,
  kind,
  degree: kind === "major" ? "BA" : null,
  catalog_year: YEAR,
  bulletin_url: `https://www.bu.edu/academics/${school}/programs/${id}/`,
  rule_tree: tree,
  policies: [],
});

const cgsProgramTree: RuleNode = {
  type: "all_of",
  label: "College of General Studies Program of Study",
  children: [
    { type: "all_of", label: "Rhetoric (required)", children: [c("CGS RH 103"), c("CGS RH 104")] },
    {
      type: "all_of",
      label: "Humanities",
      children: [c("CGS HU 104"), { type: "pattern", filter: { school: "CGS", dept: "HU", exclude: ["CGS HU 104"] }, label: "At least two other CGS HU courses", count: 2 }],
    },
    {
      type: "all_of",
      label: "Social Sciences",
      children: [c("CGS SS 104"), { type: "pattern", filter: { school: "CGS", dept: "SS", exclude: ["CGS SS 104"] }, label: "At least two other CGS SS courses", count: 2 }],
    },
    { type: "all_of", label: "Natural Sciences (required)", children: [c("CGS NS 201"), c("CGS NS 202")] },
    { type: "pattern", filter: { any_course: true, exclude_schools: ["CGS"] }, label: "Electives outside CGS", credits: 20 },
  ],
};

const cgsSchoolTree = {
  type: "all_of",
  label: "College of General Studies requirements for continuation into a degree program",
  children: [
    { type: "pattern", filter: { program_id: "cgs-program-of-study" }, label: "completed all CGS course requirements" },
    { type: "credits_from", credits: 63, label: "have earned a minimum of 63 units", children: [{ type: "pattern", filter: { any_course: true } }] },
    { type: "pattern", filter: { requirement_set: "university" }, label: "University Policy" },
  ],
} as unknown as RuleNode;

const lib: RequirementLibrary = {
  layers: [
    layer("university", "university", { type: "all_of", children: [] }),
    layer("hub", "hub", {
      type: "all_of",
      children: ["FYW", "AEX", "SO1", "SI1", "QR1"].map((hub): RuleNode => ({ type: "pattern", filter: { hub }, label: hub })),
    }),
    layer("school", "cas", { type: "all_of", children: [c("CAS PH 100")] }),
    layer("school", "questrom", { type: "all_of", children: [c("CAS MA 120")] }),
    layer("school", "cgs", cgsSchoolTree),
  ],
  programs: [
    program("cgs-program-of-study", "Program of Study", "major", "cgs", cgsProgramTree),
    program("cas-ba-economics", "BA in Economics", "major", "cas", {
      type: "all_of",
      children: [
        c("CAS EC 101"),
        c("CAS EC 102"),
        c("CAS EC 201"),
        c("CAS EC 202"),
        { type: "pattern", filter: { school: "CAS", dept: "EC", min_number: 300 }, count: 4, label: "Economics electives" },
      ],
    }),
    program("questrom-bsba-business-administration", "BSBA in Business Administration", "major", "questrom", {
      type: "all_of",
      children: ["QST AC 221", "QST FE 101", "QST SM 131", "QST AC 222", "QST FE 323", "QST MK 323", "QST OM 323", "QST SM 323", "QST SI 422"].map(c),
    }),
  ],
};

// ---------------------------------------------------------------- catalog and offerings

const pre = (...xs: string[]): RuleNode => (xs.length === 1 ? c(xs[0]) : { type: "all_of", children: xs.map(c) });
const catalog = catalogOf([
  course("CGS RH 103", { hubUnits: ["OSC", "WRI"] }),
  course("CGS RH 104E", { hubUnits: ["FYW", "CRT"] }),
  course("CGS HU 103", { credits: 5, hubUnits: ["AEX"] }),
  course("CGS HU 104E", { credits: 5, hubUnits: ["AEX"] }),
  course("CGS HU 201"),
  course("CGS HU 202"),
  course("CGS HU 450"),
  course("CGS SS 103", { credits: 5, hubUnits: ["SO1"] }),
  course("CGS SS 104E", { credits: 5 }),
  course("CGS SS 201"),
  course("CGS SS 202"),
  course("CGS NS 201", { hubUnits: ["SI1", "QR1"] }),
  course("CGS NS 202"),
  course("CAS PH 100"),
  course("CAS MA 120"),
  course("CAS EC 101"),
  course("CAS EC 102"),
  course("CAS EC 201", { prerequisites: pre("CAS EC 101", "CAS EC 102") }),
  course("CAS EC 202", { prerequisites: pre("CAS EC 101", "CAS EC 102") }),
  ...["320", "330", "340", "350", "360"].map((n) => course(`CAS EC ${n}`, { prerequisites: pre("CAS EC 201", "CAS EC 202") })),
  course("QST AC 221"),
  course("QST FE 101"),
  course("QST SM 131"),
  course("QST AC 222", { prerequisites: pre("QST AC 221") }),
  course("QST FE 323", { prerequisites: pre("QST FE 101", "QST AC 221") }),
  course("QST MK 323", { prerequisites: pre("QST SM 131") }),
  course("QST OM 323", { prerequisites: pre("QST SM 131") }),
  course("QST SM 323", { prerequisites: pre("QST SM 131") }),
  course("QST SI 422", { prerequisites: pre("QST FE 323", "QST MK 323") }),
]);

const offering: OfferingLookup = (code, strm) => {
  const summer = parseStrm(strm).season.startsWith("summer");
  // the London sections run only in the summer, like the schedule shows
  const p = code.endsWith("104E") ? (summer ? 0.9 : 0.05) : summer ? 0.2 : 0.9;
  return { course: code, strm, probability: p, rawProbability: p, confidence: "high", pattern: "irregular", reason: "test table" };
};

const ENTRY = "2271"; // Spring 2027
const studentFor = (sel: ProgramSelection, o: Partial<Student> = {}): Student => {
  const built = buildRequirements(sel, lib);
  return { entryStrm: ENTRY, history: [], prefs: prefs(), programs: built.sets, accelerated: built.accelerated, cgs: built.cgs, ...o };
};
const econ: ProgramSelection = { catalogYear: YEAR, college: "cas", majors: [{ programId: "cas-ba-economics" }], minors: [], cgs: true };
const questrom: ProgramSelection = { catalogYear: YEAR, college: "questrom", majors: [{ programId: "questrom-bsba-business-administration" }], minors: [], cgs: true };

const items = (plan: Plan) => plan.terms.flatMap((t) => t.items.filter((i) => i.code).map((i) => ({ code: i.code!, strm: t.strm, reason: i.reason })));
const termOf = (plan: Plan, code: string) => items(plan).find((i) => i.code === code)?.strm;

// ---------------------------------------------------------------- requirement builder

describe("CGS requirement sets", () => {
  it("adds the CGS program and continuation rules beside the continuing school, the major, HUB and university", () => {
    const b = buildRequirements(econ, lib);
    expect(b.sets.map((s) => [s.id, s.layer])).toEqual([
      ["cas-ba-economics@2026-2027", "major"],
      ["cas@2026-2027", "college"],
      ["cgs-program-of-study@2026-2027", "college"],
      ["cgs@2026-2027", "college"],
      ["hub@2026-2027", "hub"],
      ["university@2026-2027", "university"],
    ]);
    expect(b.cgs).toEqual({ programSetId: "cgs-program-of-study@2026-2027", schoolSetId: "cgs@2026-2027" });
    expect(b.issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("uses the continuing school's college set for a Questrom student", () => {
    const b = buildRequirements(questrom, lib);
    expect(b.sets.map((s) => s.id)).toContain("questrom@2026-2027");
    expect(b.sets.map((s) => s.id)).not.toContain("cas@2026-2027");
    expect(b.sources.find((s) => s.setId === "questrom@2026-2027")?.reason).toBe("the school after CGS (QUESTROM)");
  });

  it("accepts the London sections for the 104 courses and drops cross-references from the CGS school set", () => {
    const b = buildRequirements(econ, lib);
    const prog = JSON.stringify(b.sets.find((s) => s.id === b.cgs!.programSetId)!.tree);
    expect(prog).toContain("CGS RH 104E");
    expect(b.sets.find((s) => s.id === "cgs@2026-2027")!.tree).toMatchObject({ children: [] });
  });

  it("asks for the continuing school when the college is CGS itself", () => {
    const b = buildRequirements({ ...econ, college: "cgs" }, lib);
    expect(b.issues.map((i) => [i.code, i.severity])).toContainEqual(["CGS_CONTINUING_SCHOOL_MISSING", "error"]);
  });

  it("takes the science courses a pathway names in place of NS 201 and NS 202", () => {
    const ns = { type: "all_of", label: "Natural Sciences (required)", children: [c("CGS NS 201"), c("CGS NS 202")] } as RuleNode;
    const tree = { type: "all_of", children: [ns] } as RuleNode;
    const named = (id: string) => [...coursesNamed(withPathwayScience(tree, id))].sort();
    expect(named("eng-bs-mechanical-engineering")).toEqual(["CAS PY 211", "CAS PY 212"]);
    expect(named("cas-ba-biology")).toEqual(["CAS BI 108", "CGS NS 201"]);
    expect(named("sar-bs-nutrition")).toEqual(["CAS BI 107", "CAS BI 108"]);
    expect(named("cas-ba-chemistry")).toEqual(["CAS CH 109", "CAS CH 110"]);
    expect(named("cas-ba-economics")).toEqual(["CGS NS 201", "CGS NS 202"]);
  });

  it("lets CGS rhetoric meet a degree school's writing courses", () => {
    const tree = { type: "all_of", children: [c("CAS WR 120"), { type: "one_of", children: [c("CAS WR 151"), c("CAS WR 152"), c("CAS WR 153")] }] } as RuleNode;
    expect([...coursesNamed(withCgsWriting(tree))].sort()).toEqual(["CAS WR 120", "CAS WR 151", "CAS WR 152", "CAS WR 153", "CGS RH 103", "CGS RH 104", "CGS RH 104E"]);
  });

  it("notes a major that no CGS Academic Pathway leads into", () => {
    const codes = (sel: ProgramSelection) => buildRequirements(sel, lib).issues.map((i) => i.code);
    expect(codes(econ)).not.toContain("CGS_NO_PATHWAY");
    expect(codes(questrom)).not.toContain("CGS_NO_PATHWAY");
    expect(codes({ ...econ, college: "cfa", majors: [{ programId: "cfa-bfa-theatre-arts-performance" }] })).toContain("CGS_NO_PATHWAY");
    expect(cgsPathwayTo("wheelock", "wheelock-bs-education-and-human-development")).toBe(true);
    expect(cgsPathwayTo("wheelock", "wheelock-bs-social-studies-education")).toBe(false);
  });
});

// ---------------------------------------------------------------- planner

describe.each([
  ["CAS Economics", econ, ["CAS EC 320", "CAS EC 330", "CAS EC 340", "CAS EC 350"], "CAS PH 100"],
  ["Questrom", questrom, ["QST AC 222", "QST OM 323", "QST SM 323", "QST SI 422"], "CAS MA 120"],
])("CGS plan continuing into %s", (_name, sel, majorTerminal, schoolCourse) => {
  const student = studentFor(sel);
  const r = planDegree({ catalog, student, startStrm: ENTRY, offering });
  const cal = cgsCalendar(ENTRY);

  it("places the CGS core: spring, the summer, then fall and spring of year 2", () => {
    expect(cal).toEqual({ spring1: "2271", summer: "2275", fall2: "2278", spring2: "2281" });
    for (const code of ["CGS RH 103", "CGS HU 103", "CGS SS 103"]) expect(termOf(r.plan, code)).toBe("2271");
    for (const code of ["CGS RH 104E", "CGS HU 104E", "CGS SS 104E"]) expect(termOf(r.plan, code)).toBe("2275");
    expect(termOf(r.plan, "CGS NS 201")).toBe("2278");
    expect(termOf(r.plan, "CGS NS 202")).toBe("2281");
    // the two other HU and SS courses: the first-year course, then one second-year course each, one per term
    expect([termOf(r.plan, "CGS HU 201"), termOf(r.plan, "CGS SS 202")]).toEqual(["2278", "2281"]);
    expect(termOf(r.plan, "CGS HU 450")).toBeUndefined();
  });

  it("keeps the required summer term even with summers off, holding only the core", () => {
    expect(student.prefs.summer).toBe(false);
    const summer = r.plan.terms.find((t) => t.strm === "2275")!;
    expect(summer.kind).toBe("summer");
    expect(summer.items.map((i) => i.code)).toEqual(["CGS HU 104E", "CGS RH 104E", "CGS SS 104E"]);
    expect(summer.items.every((i) => i.reason === "CGS students take a summer term after their first spring.")).toBe(true);
    expect(items(r.plan).find((i) => i.code === "CGS NS 201")!.reason).toBe("Part of the CGS core.");
    expect(r.plan.terms.filter((t) => t.kind === "summer").map((t) => t.strm)).toEqual(["2275"]);
  });

  it("starts major and continuing-school courses in year 3", () => {
    const placed = [...majorTerminal, schoolCourse].filter((code) => termOf(r.plan, code));
    expect(placed.length).toBeGreaterThanOrEqual(majorTerminal.length);
    for (const code of placed) {
      const strm = termOf(r.plan, code);
      expect(yearOfStudy(ENTRY, strm!, true), code).toBeGreaterThanOrEqual(3);
    }
  });

  it("targets graduation in the spring that ends year 4 and meets every requirement", () => {
    expect(r.plan.targetGraduationStrm).toBe("2301");
    expect(degreeTarget(student)).toBe("2301");
    expect(r.plan.graduationStrm).toBe("2301");
    expect(r.audit.credits.total).toBeGreaterThanOrEqual(128);
    expect(r.audit.sets.filter((s) => s.missingCredits > 0).map((s) => s.setId)).toEqual([]);
    const issues = validatePlan({ catalog, student, plan: r.plan, offering, auditResult: r.audit });
    expect(issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(issues.filter((i) => i.code.startsWith("CGS_"))).toEqual([]);
  });

  it("counts the summer term in the credit check", () => {
    const cap = creditCheck({ catalog, student, startStrm: ENTRY });
    const summer = cap.terms.find((t) => t.strm === "2275")!;
    expect(summer).toMatchObject({ kind: "summer", credits: 14 });
    expect(cap.terms.filter((t) => t.kind === "regular")).toHaveLength(7);
    expect(cap.status).toBe("fits");
  });
});

describe("Economics prerequisites in the CGS years", () => {
  it("can go in year 1 or 2 where the core leaves room", () => {
    const r = planDegree({ catalog, student: studentFor(econ), startStrm: ENTRY, offering });
    const early = items(r.plan).filter((i) => i.code.startsWith("CAS EC") && yearOfStudy(ENTRY, i.strm, true) <= 2).map((i) => i.code);
    expect(early.length).toBeGreaterThan(0);
    for (const code of early) expect(["CAS EC 101", "CAS EC 102", "CAS EC 201", "CAS EC 202"]).toContain(code);
  });
});

// ---------------------------------------------------------------- checks

describe("CGS checks", () => {
  const student = studentFor(econ);
  const r = planDegree({ catalog, student, startStrm: ENTRY, offering });
  const move = (code: string, to: string): Plan => {
    const plan: Plan = structuredClone(r.plan);
    const from = plan.terms.find((t) => t.items.some((i) => i.code === code))!;
    const it = from.items.find((i) => i.code === code)!;
    from.items = from.items.filter((i) => i !== it);
    plan.terms.find((t) => t.strm === to)!.items.push(it);
    return plan;
  };

  it("flags a core course after year 2", () => {
    const issues = validatePlan({ catalog, student, plan: move("CGS NS 202", "2288"), offering });
    expect(issues.find((i) => i.code === "CGS_CORE_LATE")).toMatchObject({ severity: "error", courses: ["CGS NS 202"], strm: "2288" });
  });

  it("flags core courses out of order", () => {
    const issues = validatePlan({ catalog, student, plan: move("CGS RH 103", "2278"), offering });
    expect(issues.find((i) => i.code === "CGS_CORE_ORDER")).toMatchObject({ severity: "warning", courses: ["CGS RH 103", "CGS RH 104E"] });
  });

  it("warns when years 1 and 2 reach fewer than 63 units", () => {
    const plan: Plan = structuredClone(r.plan);
    for (const t of plan.terms) if (yearOfStudy(ENTRY, t.strm, true) <= 2) t.items = t.items.filter((i) => i.code?.startsWith("CGS"));
    const issues = validatePlan({ catalog, student, plan, offering });
    expect(issues.find((i) => i.code === "CGS_CONTINUATION_UNITS")?.severity).toBe("warning");
  });

  it("warns, rather than stops, on a fall entry", () => {
    const fall = studentFor(econ, { entryStrm: "2268" });
    const issues = validateInput({ catalog, student: fall, now: "2268" });
    expect(issues.find((i) => i.code === "CGS_FALL_ENTRY")).toMatchObject({ severity: "warning", strm: "2268" });
    expect(validateInput({ catalog, student, now: ENTRY }).find((i) => i.code === "CGS_FALL_ENTRY")).toBeUndefined();
  });
});

// ---------------------------------------------------------------- real catalog files

const hasData = existsSync(join(DEFAULT_DATA_DIR, "catalog", YEAR, "programs", "cgs-program-of-study.json"));
describe.skipIf(!hasData)("CGS with the scraped Bulletin files", () => {
  const real = hasData ? loadRequirementLibrary() : { layers: [], programs: [] };
  it.each([
    ["cas", "cas-ba-economics"],
    ["questrom", "questrom-bsba-business-administration"],
  ])("builds the %s path", (college, programId) => {
    const b = buildRequirements({ catalogYear: YEAR, college, majors: [{ programId }], minors: [], cgs: true }, real);
    expect(b.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(b.cgs).toEqual({ programSetId: "cgs-program-of-study@2026-2027", schoolSetId: "cgs@2026-2027" });
    expect(b.sets.map((s) => s.id)).toEqual(expect.arrayContaining([`${programId}@2026-2027`, `${college}@2026-2027`, "hub@2026-2027", "university@2026-2027"]));
  });
});
