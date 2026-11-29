import { describe, expect, it } from "vitest";
import { audit, buildPool } from "../audit";
import { planDegree, type OfferingLookup } from "../planner";
import { setsForTermsAway } from "../requirements";
import type { AbroadProgram, AbroadCourse, Course, CourseRecord, RequirementSet, RuleNode, Student } from "../types";
import { c, catalogOf, course, done, miniCatalog, miniHub, prefs } from "./fixtures";

const always: OfferingLookup = (code, strm) => {
  const p = strm.endsWith("5") || strm.endsWith("6") ? 0.2 : 0.9;
  return { course: code, strm, probability: p, rawProbability: p, confidence: "high", pattern: "irregular", reason: "test" };
};
const set = (id: string, layer: RequirementSet["layer"], tree: RuleNode): RequirementSet => ({ id, layer, name: id, policies: [], tree });
const filler = (n: number): CourseRecord[] => Array.from({ length: n }, (_, i) => done(`CAS XX ${100 + i}`, "2248"));
const student = (programs: RequirementSet[], history: CourseRecord[] = [], o: Partial<Student["prefs"]> = {}): Student => ({
  entryStrm: "2248",
  history: [done("CAS WR 120", "2248"), ...filler(20), ...history],
  prefs: prefs(o),
  programs,
});
const codesIn = (r: ReturnType<typeof planDegree>) => r.plan.terms.flatMap((t) => t.items.map((i) => i.code)).filter((x): x is string => !!x);
const withCourses = (...cs: Course[]) => {
  const cat = miniCatalog();
  for (const x of cs) cat.set(x.code, x);
  return cat;
};

describe("choosing courses", () => {
  it("keeps a student on the standard language track rather than the heritage speakers' one", () => {
    const cat = withCourses(
      course("CAS LC 111"),
      course("CAS LC 112", { prerequisites: c("CAS LC 111") }),
      course("CAS LC 211", { prerequisites: c("CAS LC 112") }),
      course("CAS LC 212", { prerequisites: c("CAS LC 211") }),
      course("CAS LC 116", { title: "Chinese Reading and Writing 1", description: "Intensive course covering first-year Chinese in one semester for students who speak Mandarin." }),
      course("CAS LC 216", { title: "Chinese Reading and Writing 2", prerequisites: c("CAS LC 116"), description: "Intensive course covering second-year Chinese in one semester for students who speak Mandarin." }),
    );
    const major = set("m", "major", { type: "all_of", children: [{ type: "one_of", label: "LC 212 or LC 216", children: [c("CAS LC 212"), c("CAS LC 216")] }] });
    const r = planDegree({ catalog: cat, student: student([major], [done("CAS LC 111", "2248"), done("CAS LC 112", "2251"), done("CAS LC 211", "2258")]), startStrm: "2268", offering: always });
    expect(codesIn(r)).toContain("CAS LC 212");
    expect(codesIn(r)).not.toContain("CAS LC 216");
    expect(codesIn(r)).not.toContain("CAS LC 116");
  });

  it("counts one course from a choice of two inside a list of courses", () => {
    const cat = withCourses(course("CAS LC 212"), course("CAS LC 216"), course("CAS LC 311"), course("CAS LC 313"));
    const tree: RuleNode = {
      type: "n_of",
      n: 2,
      label: "Two courses",
      children: [{ type: "one_of", label: "LC 212 or LC 216", children: [c("CAS LC 212"), c("CAS LC 216")] }, c("CAS LC 311"), c("CAS LC 313")],
    };
    const pool = buildPool([done("CAS LC 212"), done("CAS LC 216")], { terms: [], flags: [], graduationStrm: null, targetGraduationStrm: "2311" }, cat, { useAP: true });
    const a = audit({ catalog: cat, sets: [set("m", "major", tree)], pool });
    expect(a.sets[0].open.reduce((n, o) => n + o.missingCourses, 0)).toBe(1);
  });

  it("covers Hub units with the fewest courses once a pick's prerequisites count", () => {
    const cat = catalogOf([
      course("CAS BI 116", { prerequisites: c("CAS CH 101"), hubUnits: ["SI1", "QR1", "WIN"] }),
      course("CAS CH 101"),
      course("CAS PH 100", { hubUnits: ["SI1", "QR1"] }),
      course("CAS EN 120", { hubUnits: ["WIN"] }),
    ]);
    const hub = set("hub", "hub", {
      type: "all_of",
      children: [
        { type: "pattern", filter: { hub: "SI1" }, label: "SI1" },
        { type: "pattern", filter: { hub: "QR1" }, label: "QR1" },
        { type: "pattern", filter: { hub: "WIN" }, label: "WIN" },
      ],
    });
    const r = planDegree({ catalog: cat, student: student([hub]), startStrm: "2268", offering: always });
    expect(codesIn(r)).toEqual(expect.arrayContaining(["CAS PH 100", "CAS EN 120"]));
    expect(codesIn(r)).not.toContain("CAS BI 116");
    expect(codesIn(r)).not.toContain("CAS CH 101");
  });

  it("meets a prerequisite with the option the student's own program names", () => {
    const cat = withCourses(
      course("CAS MA 121"),
      course("CAS MA 123"),
      course("ENG EK 307", { prerequisites: { type: "one_of", children: [c("CAS MA 121"), c("CAS MA 123")] } }),
      course("CAS AR 100"),
    );
    const often: OfferingLookup = (code, strm) => {
      const base = always(code, strm);
      return code === "CAS MA 121" ? { ...base, probability: 0.99 } : code === "CAS MA 123" ? { ...base, probability: 0.6 } : base;
    };
    const major = set("m", "major", {
      type: "all_of",
      children: [c("ENG EK 307"), { type: "one_of", label: "An elective (CAS MA 123 recommended)", children: [c("CAS AR 100"), c("CAS MA 123")] }],
    });
    const r = planDegree({ catalog: cat, student: student([major]), startStrm: "2268", offering: often });
    expect(codesIn(r)).toContain("CAS MA 123");
    expect(codesIn(r)).not.toContain("CAS MA 121");
  });
});

describe("courses a prerequisite chain reaches", () => {
  it("picks the course that runs in a term its prerequisites reach before the target", () => {
    // each capstone needs three courses before it, one a term: only the last spring before the target is left,
    // where XA 400 (a fall course) rarely runs and XB 400 (a spring course) runs every year
    const chain = (d: string) => [
      course(`CAS ${d} 100`),
      course(`CAS ${d} 200`, { prerequisites: c(`CAS ${d} 100`) }),
      course(`CAS ${d} 300`, { prerequisites: c(`CAS ${d} 200`) }),
      course(`CAS ${d} 400`, { prerequisites: c(`CAS ${d} 300`) }),
    ];
    const cat = withCourses(...chain("XA"), ...chain("XB"));
    const seasons: OfferingLookup = (code, strm) => {
      const base = always(code, strm);
      if (code === "CAS XA 400") return { ...base, probability: strm.endsWith("8") ? 0.9 : 0.35 };
      if (code === "CAS XB 400") return { ...base, probability: strm.endsWith("1") ? 0.9 : 0.35 };
      return base;
    };
    const major = set("m", "major", { type: "all_of", children: [{ type: "one_of", label: "Capstone", children: [c("CAS XA 400"), c("CAS XB 400")] }] });
    const r = planDegree({ catalog: cat, student: student([major]), startStrm: "2268", offering: seasons });
    expect(codesIn(r)).toContain("CAS XB 400");
    expect(codesIn(r)).not.toContain("CAS XA 400");
    expect(r.plan.terms.find((t) => t.items.some((i) => i.code === "CAS XB 400"))!.strm).toBe("2281");
  });
});

describe("terms abroad", () => {
  const entry = (code: string, o: Partial<AbroadCourse> = {}): AbroadCourse => ({ code, codes: [code], title: code, credits: 4, hub: [], prerequisites: null, required: false, group: null, ...o });
  const madrid: AbroadProgram = {
    id: "madrid",
    name: "Madrid Engineering",
    terms: ["spring"],
    termCredits: 20,
    offeredCourses: ["CAS LS 111", "CAS LS 112", "CAS LS 241", "CAS MA 226", "ENG EK 307", "ENG ME 304", "ENG BE 209"],
    hubOffered: [],
    courses: [
      entry("CAS LS 111", { required: true, group: "Required Language Courses (one required)" }),
      entry("CAS LS 112", { required: true, group: "Required Language Courses (one required)" }),
      entry("CAS LS 241", { required: true, group: "Other Required Courses" }),
      entry("CAS MA 226", { required: true, group: "Other Required Courses" }),
      entry("ENG EK 307", { required: true, group: "Other Required Courses" }),
      entry("ENG ME 304", { group: "Elective Courses" }),
      entry("ENG BE 209", { group: "Elective Courses" }),
    ],
  };
  const cat = withCourses(
    course("CAS LS 111"),
    course("CAS LS 112", { prerequisites: c("CAS LS 111") }),
    course("CAS LS 241"),
    course("CAS MA 226"),
    course("ENG EK 307"),
    course("ENG ME 304"),
    course("ENG BE 209"),
  );
  const major = set("me", "major", { type: "all_of", children: [c("CAS MA 226"), c("ENG EK 307"), c("ENG ME 304")] });
  const r = planDegree({
    catalog: cat,
    student: student([major, miniHub()], [], { abroadTerms: [{ strm: "2271", programId: "madrid" }] }),
    startStrm: "2268",
    offering: always,
    abroadPrograms: new Map([["madrid", madrid]]),
  });
  const abroad = r.plan.terms.find((t) => t.strm === "2271")!.items.map((i) => i.code);

  it("takes each course of a required list that mixes subjects, beside the one language course", () => {
    expect(abroad).toEqual(expect.arrayContaining(["CAS LS 111", "CAS LS 241", "CAS MA 226", "ENG EK 307"]));
    expect(abroad).not.toContain("CAS LS 112");
  });

  it("fills the rest of the program's load with a course the major counts", () => {
    expect(abroad).toContain("ENG ME 304");
    expect(r.plan.terms.find((t) => t.strm === "2271")!.items.reduce((n, i) => n + i.credits, 0)).toBe(20);
  });
});

describe("terms in residence", () => {
  const music = set("bm", "major", {
    type: "all_of",
    children: [
      { type: "pattern", label: "Music Organization", count: 8, each_term: 1, filter: { school: "CFA", dept: "MP", min_number: 600, max_number: 610 } },
      { type: "credits_from", label: "Applied Music", credits: 24, each_term: 3, children: [c("CFA ML 517")] },
      { type: "credits_from", label: "Chamber Music", credits: 6, children: [c("CFA MP 408"), c("CFA MP 409")] },
    ],
  });
  const kids = (sets: RequirementSet[]) => (sets[0].tree as { children: RuleNode[] }).children as { count?: number; credits?: number }[];

  it("takes one term's share of lessons and ensembles off for each term abroad", () => {
    const [org, lessons, chamber] = kids(setsForTermsAway([music], 1));
    expect(org.count).toBe(7);
    expect(lessons.credits).toBe(21);
    expect(chamber.credits).toBe(6);
  });

  it("keeps the eight-term totals for a student at BU every term", () => {
    expect(setsForTermsAway([music], 0)[0]).toBe(music);
  });
});

describe("parts of one course", () => {
  it("plans part 1 in a term before part 2, each in the season it runs", () => {
    const cat = withCourses(
      course("CFA MH 211", { title: "History and Literature of Music 1" }),
      course("CFA MH 212", { title: "History and Literature of Music 2" }),
      ...Array.from({ length: 12 }, (_, i) => course(`CAS XY ${301 + i}`)),
    );
    const seasons: OfferingLookup = (code, strm) => {
      const base = always(code, strm);
      if (code === "CFA MH 211") return { ...base, probability: strm.endsWith("8") ? 0.87 : 0.05 };
      if (code === "CFA MH 212") return { ...base, probability: strm.endsWith("1") ? 0.87 : 0.05 };
      return base;
    };
    const major = set("m", "major", { type: "all_of", children: [c("CFA MH 211"), c("CFA MH 212"), ...Array.from({ length: 12 }, (_, i) => c(`CAS XY ${301 + i}`))] });
    const r = planDegree({ catalog: cat, student: student([major]), startStrm: "2268", offering: seasons });
    const at = (code: string) => r.plan.terms.find((t) => t.items.some((i) => i.code === code))!.strm;
    expect(at("CFA MH 211") < at("CFA MH 212")).toBe(true);
    expect(at("CFA MH 211").endsWith("8")).toBe(true);
    expect(at("CFA MH 212").endsWith("1")).toBe(true);
  });
});

describe("lists for one season", () => {
  const entry = (code: string, o: Partial<AbroadCourse> = {}): AbroadCourse => ({ code, codes: [code], title: code, credits: 4, hub: [], prerequisites: null, required: false, group: null, ...o });
  const geneva: AbroadProgram = {
    id: "geneva",
    name: "Geneva Study Abroad",
    terms: ["fall", "spring"],
    termCredits: 16,
    offeredCourses: ["CAS IR 350", "CAS IR 360", "CAS IR 370", "CAS IR 380", "CAS IR 390"],
    hubOffered: [],
    courses: [
      entry("CAS IR 350", { group: "Spring Only Courses" }),
      entry("CAS IR 360", { group: "Elective Courses" }),
      entry("CAS IR 370", { group: "Elective Courses" }),
      entry("CAS IR 380", { group: "Elective Courses" }),
      entry("CAS IR 390", { group: "Elective Courses" }),
    ],
  };
  const cat = withCourses(...geneva.offeredCourses.map((x) => course(x)));
  const major = set("ir", "major", { type: "all_of", children: geneva.offeredCourses.map((x) => c(x)) });
  const r = planDegree({
    catalog: cat,
    student: student([major, miniHub()], [], { abroadTerms: [{ strm: "2278", programId: "geneva" }] }),
    startStrm: "2268",
    offering: always,
    abroadPrograms: new Map([["geneva", geneva]]),
  });
  const fall = r.plan.terms.find((t) => t.strm === "2278")!.items.map((i) => i.code);

  it("leaves a spring-only list out of a fall abroad, taking the course at BU", () => {
    expect(fall).not.toContain("CAS IR 350");
    expect(fall).toEqual(expect.arrayContaining(["CAS IR 360", "CAS IR 370", "CAS IR 380", "CAS IR 390"]));
    expect(codesIn(r)).toContain("CAS IR 350");
  });
});

describe("lessons abroad", () => {
  const entry = (code: string): AbroadCourse => ({ code, codes: [code], title: code, credits: 4, hub: [], prerequisites: null, required: false, group: null });
  const london: AbroadProgram = {
    id: "london-music",
    name: "London Music",
    terms: ["fall", "spring"],
    termCredits: 16,
    offeredCourses: ["CFA MH 340", "CFA MH 341", "CFA MH 342"],
    hubOffered: [],
    courses: ["CFA MH 340", "CFA MH 341", "CFA MH 342"].map(entry),
    musicLessons: true,
  };
  const cat = withCourses(course("CFA ML 517", { title: "Applied Flute", repeatable: true }), ...london.offeredCourses.map((x) => course(x)));
  const major = set("bm", "major", { type: "all_of", children: [{ type: "credits_from", label: "Applied Music", credits: 16, children: [c("CFA ML 517")] }, ...london.offeredCourses.map((x) => c(x))] });
  const r = planDegree({
    catalog: cat,
    student: student([major], [], { abroadTerms: [{ strm: "2271", programId: "london-music" }] }),
    startStrm: "2268",
    offering: always,
    abroadPrograms: new Map([["london-music", london]]),
  });

  it("takes the term's lessons with the program that gives them", () => {
    expect(r.plan.terms.find((t) => t.strm === "2271")!.items.map((i) => i.code)).toContain("CFA ML 517");
    expect(r.plan.terms.filter((t) => t.items.some((i) => i.code === "CFA ML 517")).length).toBe(4);
    expect(r.plan.terms.some((t) => t.kind === "extra" && t.items.length)).toBe(false);
  });
});


describe("courses BU has retired", () => {
  const older = { catalogYears: ["2024-2025", "2025-2026"] };
  const chem = (): RuleNode => ({
    type: "one_of",
    label: "General Chemistry",
    children: [
      { type: "all_of", label: "CAS CH 109, CH 112", children: [c("CAS CH 109"), c("CAS CH 112")] },
      { type: "all_of", label: "CAS CH 109, CH 110", children: [c("CAS CH 109"), c("CAS CH 110")] },
    ],
  });
  const cat = () => withCourses(course("CAS CH 109"), course("CAS CH 110", { prerequisites: c("CAS CH 109") }), course("CAS CH 112", { ...older, prerequisites: c("CAS CH 109") }));

  it("takes the pair BU teaches today when an option names a course the newest course list drops", () => {
    const pool = buildPool([done("CAS CH 109")], { terms: [], flags: [], graduationStrm: null, targetGraduationStrm: "2311" }, cat(), { useAP: true });
    const a = audit({ catalog: cat(), sets: [set("m", "major", chem())], pool });
    expect(a.sets[0].open.flatMap((o) => o.namedOptions)).toEqual(["CAS CH 110"]);
    // BU last ran CH 112 in 2025-26
    const offering: OfferingLookup = (code, strm) => (code === "CAS CH 112" ? { ...always(code, strm), probability: 0.05, rawProbability: 0.05 } : always(code, strm));
    const r = planDegree({ catalog: cat(), student: student([set("m", "major", { type: "all_of", children: [chem()] })], [done("CAS CH 109", "2258")]), startStrm: "2268", offering });
    expect(codesIn(r)).toContain("CAS CH 110");
    expect(codesIn(r)).not.toContain("CAS CH 112");
  });

  it("keeps a course the newest list leaves out while BU still runs it (OTP MS 501)", () => {
    const pool = buildPool([done("CAS CH 109")], { terms: [], flags: [], graduationStrm: null, targetGraduationStrm: "2311" }, cat(), { useAP: true });
    const a = audit({ catalog: cat(), sets: [set("m", "major", chem())], pool, options: { retired: () => false } });
    expect(a.sets[0].open.flatMap((o) => o.namedOptions)).toEqual(["CAS CH 112"]);
  });

  it("counts the retired course for a student who took it", () => {
    const pool = buildPool([done("CAS CH 109"), done("CAS CH 112")], { terms: [], flags: [], graduationStrm: null, targetGraduationStrm: "2311" }, cat(), { useAP: true });
    const a = audit({ catalog: cat(), sets: [set("m", "major", chem())], pool });
    expect(a.sets[0].open.reduce((n, o) => n + o.missingCourses, 0)).toBe(0);
  });
});

describe("one course of a pair", () => {
  it("leaves the other option of a prerequisite out once the student has one (CH 116 beside CH 102)", () => {
    const cat = withCourses(
      course("CAS CH 101"),
      course("CAS CH 102", { prerequisites: c("CAS CH 101") }),
      course("CAS CH 116", { prerequisites: c("CAS CH 101"), hubUnits: ["SI1"] }),
      course("CAS CH 201", { prerequisites: { type: "one_of", children: [c("CAS CH 102"), c("CAS CH 116")] } }),
      course("CAS PH 100", { hubUnits: ["SI1"] }),
    );
    const hub = set("hub", "hub", { type: "all_of", children: [{ type: "pattern", filter: { hub: "SI1" }, label: "SI1" }] });
    const r = planDegree({ catalog: cat, student: student([hub], [done("CAS CH 101", "2248"), done("CAS CH 102", "2251")]), startStrm: "2268", offering: always });
    expect(codesIn(r)).not.toContain("CAS CH 116");
    expect(codesIn(r)).toContain("CAS PH 100");
  });
});

describe("numbered language sequences", () => {
  it("takes a sequence numbered in the 300s one course a term from the first year (ASL 1 to 6)", () => {
    const de = [381, 382, 383, 384, 385, 386].map((n, i) => course(`WED DE ${n}`, i ? { prerequisites: c(`WED DE ${n - 1}`) } : {}));
    const cat = withCourses(...de);
    const major = set("m", "major", { type: "all_of", children: de.map((x) => c(x.code)) });
    const s: Student = { entryStrm: "2268", history: [], prefs: prefs({}), programs: [major] };
    const r = planDegree({ catalog: cat, student: s, startStrm: "2268", offering: always });
    const at = (code: string) => r.plan.terms.find((t) => t.items.some((i) => i.code === code))?.strm;
    expect(at("WED DE 381")).toBe("2268");
    const regular = r.plan.terms.filter((t) => t.kind === "regular").map((t) => t.strm);
    expect(de.map((x) => regular.indexOf(at(x.code)!))).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe("options of a requirement at low odds", () => {
  it("takes another option when the one a plan picks could land only in a term that rarely runs it (BB 522 over BI 513)", () => {
    // BI 513 runs in the fall and follows BI 206, which comes in the plan's last fall; BB 522 runs in the spring
    const cat = withCourses(course("CAS BI 206"), course("CAS BI 513", { prerequisites: c("CAS BI 206") }), course("CAS BB 522"), course("CAS BB 401"), course("CAS BB 402"));
    const season = (fall: boolean, strm: string) => (strm.endsWith("8") === fall ? 0.9 : 0.05);
    const offering: OfferingLookup = (code, strm) => {
      const p = code === "CAS BI 206" ? (strm === "2278" ? 0.9 : 0) : code === "CAS BI 513" ? season(true, strm) : code === "CAS BB 522" ? season(false, strm) : always(code, strm).probability;
      return { ...always(code, strm), probability: p, rawProbability: p };
    };
    const major = set("m", "major", { type: "all_of", children: [c("CAS BI 206"), { type: "one_of", label: "Advanced Lab", children: [c("CAS BI 513"), c("CAS BB 522"), { type: "all_of", label: "BB 401 and BB 402", children: [c("CAS BB 401"), c("CAS BB 402")] }] }] });
    // BI 513 runs in more sections, so the first plan takes it
    const r = planDegree({ catalog: cat, student: student([major], Array.from({ length: 6 }, (_, i) => done(`CAS YY ${100 + i}`, "2251"))), startStrm: "2278", offering, typicalSections: new Map([["CAS BI 513", 6], ["CAS BB 522", 1]]) });
    expect(codesIn(r)).toContain("CAS BB 522");
    expect(codesIn(r)).not.toContain("CAS BI 513");
  });

  it("takes another option when the one a plan picks would add a term past the target (PY 452 after PY 451)", () => {
    // PY 451 runs only in the last spring, so PY 452 after it would need a term past the target; PY 405 and PY 406
    // fit the terms the plan has
    const cat = withCourses(course("CAS PY 451"), course("CAS PY 452", { prerequisites: c("CAS PY 451") }), course("CAS PY 405"), course("CAS PY 406"));
    const offering: OfferingLookup = (code, strm) => {
      const p = code === "CAS PY 451" ? (strm === "2281" ? 0.9 : 0) : always(code, strm).probability;
      return { ...always(code, strm), probability: p, rawProbability: p };
    };
    const track = (a: string, b: string): RuleNode => ({ type: "all_of", label: `${a} and ${b}`, children: [c(`CAS PY ${a}`), c(`CAS PY ${b}`)] });
    const major = set("m", "major", { type: "all_of", children: [{ type: "one_of", label: "Advanced Physics", children: [track("451", "452"), track("405", "406")] }] });
    // PY 451 and PY 452 run in more sections, so the first plan takes them
    const sections = new Map([["CAS PY 451", 6], ["CAS PY 452", 6], ["CAS PY 405", 1], ["CAS PY 406", 1]]);
    const r = planDegree({ catalog: cat, student: student([major], Array.from({ length: 6 }, (_, i) => done(`CAS YY ${100 + i}`, "2251"))), startStrm: "2278", offering, typicalSections: sections });
    expect(codesIn(r)).toContain("CAS PY 406");
    expect(r.plan.graduationStrm).toBe("2281");
  });
});
