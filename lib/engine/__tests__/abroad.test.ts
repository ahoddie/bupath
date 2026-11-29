import { describe, expect, it } from "vitest";
import { abroadLoad, abroadPlaceholders } from "../abroad";
import { abroadProgramFromRow, addAbroadCourses } from "../adapters";
import { planDegree, type OfferingLookup } from "../planner";
import { sameCourse } from "../rules";
import { validatePlan } from "../validate";
import type { AbroadCourse, AbroadProgram, CourseRecord, Student } from "../types";
import { c, course, done, miniCatalog, miniHub, miniMajor, prefs } from "./fixtures";

const cat = miniCatalog();
cat.set("CAS LI 111", course("CAS LI 111", { hubUnits: ["GCI"] }));
cat.set("CAS LI 112", course("CAS LI 112", { prerequisites: c("CAS LI 111") }));

const offering: OfferingLookup = (code, strm) => {
  const p = strm.endsWith("5") || strm.endsWith("6") ? 0.2 : 0.9;
  return { course: code, strm, probability: p, rawProbability: p, confidence: "high", pattern: "irregular", reason: "test" };
};

const entry = (code: string, o: Partial<AbroadCourse> = {}): AbroadCourse => ({ code, codes: [code], title: code, credits: 4, hub: [], prerequisites: null, required: false, group: null, ...o });

const rome: AbroadProgram = {
  id: "rome",
  name: "Rome Study Abroad",
  terms: ["spring"],
  termCredits: 16,
  offeredCourses: ["CAS LI 111", "CAS LI 112", "CAS CS 320", "CAS AR 100", "CAS PH 100", "CAS EC 101"],
  hubOffered: [],
  courses: [
    entry("CAS LI 111", { required: true, group: "Required Language Course" }),
    entry("CAS LI 112", { required: true, group: "Required Language Course" }),
    entry("CAS CS 320"),
    entry("CAS AR 100"),
    entry("CAS PH 100"),
    entry("CAS EC 101"),
  ],
};
const auckland: AbroadProgram = { id: "auckland", name: "Auckland Study Abroad", terms: ["fall", "spring"], termCredits: 16, offeredCourses: [], hubOffered: [], courses: [], areas: ["Economics", "Computer Science", "History"] };
const programs = new Map([["rome", rome], ["auckland", auckland]]);

function student(abroad: Student["prefs"]["abroadTerms"], history: CourseRecord[] = []): Student {
  const filler = Array.from({ length: 14 }, (_, i) => done(`CAS XX ${100 + i}`, "2248"));
  return { entryStrm: "2248", history: [done("CAS CS 111", "2248"), done("CAS WR 120", "2248"), ...filler, ...history], prefs: prefs({ abroadTerms: abroad }), programs: [miniMajor(), miniHub()] };
}
const plan = (s: Student) => planDegree({ catalog: cat, student: s, startStrm: "2268", offering, abroadPrograms: programs });

describe("study abroad terms", () => {
  const s = student([{ strm: "2271", programId: "rome" }]);
  const r = plan(s);
  const term = r.plan.terms.find((t) => t.strm === "2271")!;
  const codes = term.items.map((i) => i.code);

  it("fills the term at the program's credit load with courses from its list", () => {
    expect(term.kind).toBe("abroad");
    expect(term.abroadProgramId).toBe("rome");
    expect(term.items.reduce((n, i) => n + i.credits, 0)).toBe(16);
    for (const code of codes) expect(rome.offeredCourses).toContain(code);
  });

  it("takes one course from a required language list, at the first level", () => {
    expect(codes).toContain("CAS LI 111");
    expect(codes).not.toContain("CAS LI 112");
    expect(term.items.find((i) => i.code === "CAS LI 111")!.reason).toBe("Rome Study Abroad asks for one Italian course at your level.");
  });

  it("chooses courses that fill open requirements, and the plan at BU works around them", () => {
    // CS 320 fills a major elective, AR 100 the Aesthetic Exploration unit
    expect(codes).toEqual(expect.arrayContaining(["CAS CS 320", "CAS AR 100"]));
    const counted = (code: string) => r.audit.assignments.filter((a) => a.code === code).map((a) => a.setId);
    expect(counted("CAS CS 320")).toContain("cas-ba-cs@test");
    expect(counted("CAS AR 100")).toContain("hub@test");
    const home = r.plan.terms.filter((t) => t.strm !== "2271").flatMap((t) => t.items.map((i) => i.code));
    expect(home).not.toContain("CAS AR 100");
    expect(r.audit.sets.map((x) => x.status)).toEqual(["in_plan", "in_plan"]);
  });

  it("puts the prerequisites of an abroad course in an earlier term", () => {
    const at = (code: string) => r.plan.terms.find((t) => t.items.some((i) => i.code === code))?.strm;
    expect(at("CAS CS 112")! < "2271").toBe(true);
    const issues = validatePlan({ catalog: cat, student: s, plan: r.plan, offering, abroadPrograms: programs, auditResult: r.audit });
    expect(issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(issues.filter((i) => i.code === "UNLIKELY_OFFERED" && i.strm === "2271")).toEqual([]);
  });

  it("plans each course once", () => {
    const all = r.plan.terms.flatMap((t) => t.items.map((i) => i.code).filter((x): x is string => !!x));
    for (let a = 0; a < all.length; a++) for (let b = a + 1; b < all.length; b++) expect(sameCourse(all[a], all[b], cat)).toBe(false);
  });

  it("continues a language the student started instead of starting over", () => {
    const rr = plan(student([{ strm: "2271", programId: "rome" }], [done("CAS LI 111", "2251")]));
    const t = rr.plan.terms.find((x) => x.strm === "2271")!;
    expect(t.items.map((i) => i.code)).toContain("CAS LI 112");
  });

  it("takes the language at the level a major's sequence reaches, with the courses before it in the terms right before", () => {
    const itCat = new Map(cat);
    itCat.set("CAS LI 211", course("CAS LI 211", { prerequisites: c("CAS LI 112") }));
    itCat.set("CAS LI 212", course("CAS LI 212", { prerequisites: c("CAS LI 211") }));
    // the program lists its first level as required and the rest as language courses, as BU's Padua page does
    const padua: AbroadProgram = {
      ...rome,
      id: "padua",
      name: "Padua Study Abroad",
      offeredCourses: ["CAS LI 111", "CAS LI 112", "CAS LI 211", "CAS LI 212", "CAS AR 100", "CAS PH 100", "CAS EC 101"],
      courses: [
        entry("CAS LI 111", { required: true, group: "Required Course" }),
        ...["CAS LI 112", "CAS LI 211", "CAS LI 212"].map((x) => entry(x, { group: "Language Courses" })),
        ...["CAS AR 100", "CAS PH 100", "CAS EC 101"].map((x) => entry(x)),
      ],
    };
    const italian = {
      id: "cas-ba-it@test",
      layer: "major" as const,
      name: "BA in Italian (test)",
      policies: [],
      tree: { type: "all_of" as const, label: "Requirements", children: [c("CAS LI 212"), { type: "pattern" as const, filter: { school: "CAS", dept: "LI" }, count: 2, label: "Two CAS LI courses" }] },
    };
    const st = { ...student([{ strm: "2281", programId: "padua" }]), programs: [italian, miniHub()] } as Student;
    const rr = planDegree({ catalog: itCat, student: st, startStrm: "2268", offering, abroadPrograms: new Map([["padua", padua]]) });
    const at = (code: string) => rr.plan.terms.find((t) => t.items.some((i) => i.code === code))?.strm;
    // three terms at BU before a spring abroad: LI 111, 112 and 211 there, then LI 212 in Padua
    expect(at("CAS LI 212")).toBe("2281");
    expect(at("CAS LI 211")).toBe("2278");
    expect(at("CAS LI 112")).toBe("2271");
    expect(at("CAS LI 111")).toBe("2268");
    expect(rr.plan.graduationStrm).toBe("2281");
    expect(rr.plan.terms.find((t) => t.strm === "2281")!.items.find((i) => i.code === "CAS LI 212")!.reason).toBe("Padua Study Abroad asks for one Italian course at your level.");
  });

  it("holds placeholders named for the areas of study when a program lists no BU courses", () => {
    const rr = plan(student([{ strm: "2271", programId: "auckland" }]));
    const t = rr.plan.terms.find((x) => x.strm === "2271")!;
    expect(t.items.every((i) => !i.code)).toBe(true);
    expect(t.items.reduce((n, i) => n + i.credits, 0)).toBe(16);
    // the student's own major comes first
    expect(t.items[0].placeholder).toBe("Placeholder: Computer Science course abroad");
    expect(abroadPlaceholders(auckland, 10, []).map((p) => p.credits)).toEqual([4, 4, 2]);
  });

  it("plans a summer abroad for a student who takes no summer classes at BU", () => {
    const summer: AbroadProgram = { ...rome, id: "rome-summer", name: "Rome Summer", terms: ["summer"], termCredits: 8 };
    const rr = planDegree({ catalog: cat, student: student([{ strm: "2275", programId: "rome-summer" }]), startStrm: "2268", offering, abroadPrograms: new Map([["rome-summer", summer]]) });
    const t = rr.plan.terms.find((x) => x.strm === "2275")!;
    expect(t.kind).toBe("abroad");
    expect(t.items.reduce((n, i) => n + i.credits, 0)).toBe(8);
    expect(rr.plan.terms.filter((x) => x.kind === "summer")).toEqual([]);
  });

  it("reads the credit load: the stated term credits, else 16", () => {
    expect(abroadLoad(rome)).toBe(16);
    expect(abroadLoad({ creditsMin: 12, creditsMax: 18 })).toBe(18);
    expect(abroadLoad(null)).toBe(16);
  });
});

describe("abroad program rows", () => {
  it("adds courses only a program lists to the catalog, cross-listed with the codes beside them", () => {
    const p = abroadProgramFromRow({
      id: "arezzo",
      name: "Arezzo",
      terms: ["Spring"],
      term_credits: 15,
      courses: [{ code: "CAS IT 113", codes: ["CAS IT 113", "CAS IT 114"], title: "Beginning Italian Language I/II", credits: 3, hub: ["GCI"], required: true, group: "Required Courses" }],
    });
    expect(p.offeredCourses).toEqual(["CAS IT 113", "CAS IT 114"]);
    expect(p.termCredits).toBe(15);
    const catalog = new Map(cat);
    expect(addAbroadCourses(catalog, [p])).toBe(2);
    const it113 = catalog.get("CAS IT 113")!;
    expect(it113).toMatchObject({ title: "Beginning Italian Language I/II", credits: 3, level: 100, abroadOnly: true, hubUnits: ["GCI"], crossListings: ["CAS IT 114"] });
    expect(sameCourse("CAS IT 114", "CAS IT 113", catalog)).toBe(true);
  });
});
