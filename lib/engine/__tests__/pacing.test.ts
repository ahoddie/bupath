import { describe, expect, it } from "vitest";
import { planDegree, type OfferingLookup } from "../planner";
import { nextTerm, parseStrm } from "../terms";
import { finalYear, firstFall, rulesFor, timingFromBulletin, yearFromText, yearOfStudy, DEFAULT_TIMING } from "../timing";
import type { Course, Plan, PlanItem, PlanTerm, RequirementSet, Student } from "../types";
import { validatePlan, type IssueCode } from "../validate";
import { c, catalogOf, course, prefs } from "./fixtures";

/** A first-year student's world: writing, FY 101, French, a CS major with a capstone, a minor, the HUB. */
function pacingCatalog(): Map<string, Course> {
  const pre = (x: string) => c(x);
  return catalogOf([
    course("CAS WR 120", { hubUnits: ["FYW", "CRT"], title: "First-Year Writing Seminar" }),
    course("CAS WR 150", { prerequisites: pre("CAS WR 120"), hubUnits: ["WRI", "RIL"], title: "Writing, Research, and Inquiry" }),
    course("CAS FY 101", { credits: 2, title: "First-Year Experience" }),
    course("CAS LF 111", { title: "First-Semester French" }),
    course("CAS LF 112", { prerequisites: pre("CAS LF 111"), title: "Second-Semester French" }),
    course("CAS LF 211", { prerequisites: pre("CAS LF 112"), title: "Third-Semester French" }),
    course("CAS LF 212", { prerequisites: pre("CAS LF 211"), hubUnits: ["GCI"], title: "Fourth-Semester French" }),
    course("CAS CS 111", { hubUnits: ["QR2"] }),
    course("CAS CS 112", { prerequisites: pre("CAS CS 111") }),
    course("CAS CS 131"),
    course("CAS CS 210", { prerequisites: pre("CAS CS 112") }),
    course("CAS CS 237", { prerequisites: pre("CAS CS 131") }),
    course("CAS CS 330", { prerequisites: { type: "all_of", children: [c("CAS CS 210"), c("CAS CS 237")] } }),
    course("CAS CS 320", { prerequisites: pre("CAS CS 112") }),
    course("CAS CS 350", { prerequisites: pre("CAS CS 210") }),
    course("CAS CS 411", { prerequisites: pre("CAS CS 112") }),
    course("CAS CS 460", { prerequisites: pre("CAS CS 112") }),
    course("CAS CS 495", { prerequisites: pre("CAS CS 330"), title: "Senior Capstone Seminar" }),
    course("CAS PH 100", { hubUnits: ["PLM", "ETR"] }),
    course("CAS PH 150", { hubUnits: ["PLM"] }),
    course("CAS PH 250", {}),
    course("CAS PH 251", {}),
    course("CAS AR 100", { hubUnits: ["AEX"] }),
    course("CAS HI 101", { hubUnits: ["HCO"] }),
    course("CAS EC 101", { hubUnits: ["SO1"] }),
  ]);
}

const cat = pacingCatalog();

const major: RequirementSet = {
  id: "cas-ba-cs@test",
  layer: "major",
  name: "BA in Computer Science (test)",
  policies: [],
  tree: {
    type: "all_of",
    children: [
      { type: "all_of", label: "Core", children: ["CAS CS 111", "CAS CS 112", "CAS CS 131", "CAS CS 210", "CAS CS 237", "CAS CS 330"].map(c) },
      { type: "n_of", n: 4, label: "Electives", children: ["CAS CS 320", "CAS CS 350", "CAS CS 411", "CAS CS 460"].map(c) },
      { type: "all_of", label: "Capstone", children: [c("CAS CS 495")] },
    ],
  },
};
const college: RequirementSet = {
  id: "school-cas@test",
  layer: "college",
  name: "CAS",
  policies: [],
  tree: { type: "all_of", children: [{ type: "all_of", label: "Language", children: ["CAS LF 111", "CAS LF 112", "CAS LF 211", "CAS LF 212"].map(c) }] },
};
const hub: RequirementSet = {
  id: "hub@test",
  layer: "hub",
  name: "Hub",
  policies: [],
  tree: { type: "all_of", children: ["FYW", "WRI", "AEX", "HCO"].map((h) => ({ type: "pattern" as const, filter: { hub: h }, label: h })) },
};
const minor: RequirementSet = {
  id: "cas-minor-ph@test",
  layer: "minor",
  name: "Philosophy minor (test)",
  policies: [],
  tree: { type: "all_of", children: ["CAS PH 150", "CAS PH 250", "CAS PH 251", "CAS EC 101"].map(c) },
};

const offering: OfferingLookup = (code, strm) => {
  const p = parseStrm(strm).season.startsWith("summer") ? 0.1 : 0.9;
  return { course: code, strm, probability: p, rawProbability: p, confidence: "high", pattern: "every_term", reason: `ran 4 of the last 4 (test) → ${p * 100}%` };
};

function firstYear(o: Partial<Student["prefs"]> = {}): Student {
  return { entryStrm: "2268", history: [], prefs: prefs({ mustTake: ["CAS FY 101"], ...o }), programs: [major, college, minor, hub] };
}

const r = planDegree({ catalog: cat, student: firstYear(), startStrm: "2268", offering });
const placed = r.plan.terms.flatMap((t) => t.items.filter((i) => i.code).map((i) => ({ ...i, strm: t.strm, code: i.code! })));
const at = (code: string) => placed.find((p) => p.code === code);
const year = (strm: string) => yearOfStudy("2268", strm);

describe("timing helpers", () => {
  it("counts years of study from entry, summer closing the year", () => {
    expect([year("2268"), year("2271"), year("2275"), year("2278"), year("2301")]).toEqual([1, 1, 1, 2, 4]);
    expect(firstFall("2271")).toBe("2278");
    expect(finalYear(firstYear())).toBe(4);
    expect(finalYear(firstYear({ graduationTargetYears: 3 }))).toBe(3);
  });

  it("reads year wording from the Bulletin", () => {
    expect(yearFromText("Normally taken in the senior year.")).toBe(4);
    expect(yearFromText("One multidisciplinary capstone course, usually taken in the senior year.")).toBe(4);
    expect(yearFromText("Typically taken in the first year")).toBe(1);
    expect(yearFromText("Recommended in year two")).toBe(2);
    expect(yearFromText("Senior Seminar")).toBeNull();
  });

  it("turns requirement notes and course descriptions into timing rows", () => {
    const set: RequirementSet = {
      id: "s",
      layer: "major",
      name: "s",
      sourceUrl: "https://www.bu.edu/academics/x",
      policies: [],
      tree: { type: "all_of", children: [{ type: "one_of", note: "Normally taken in the senior year.", children: [c("CAS PH 250"), c("CAS PH 251")] }] },
    };
    const cat2 = catalogOf([course("CAS PH 150", { description: "Typically taken in the first year by majors." })]);
    const rows = timingFromBulletin([set], cat2);
    expect(rows.map((x) => [x.match.codes, x.minYear])).toEqual([
      [["CAS PH 250", "CAS PH 251"], 4],
      [["CAS PH 150"], 1],
    ]);
  });
});

describe("Bulletin notes and Wheelock practica", () => {
  it("times only the courses a note's sentence names, sentence by sentence", () => {
    const set: RequirementSet = {
      id: "s",
      layer: "major",
      name: "s",
      policies: [],
      tree: {
        type: "all_of",
        children: [
          { type: "all_of", note: "WED ME 506 is taken in the first term of senior year and WED ME 508 in the second.", children: [c("WED ME 506"), c("WED ME 508"), c("WED ME 559")] },
          { type: "one_of", note: "See the core section for first-year guidelines. Recommended: CFA TH 353.", children: [c("CFA TH 174"), c("CFA TH 353")] },
        ],
      },
    };
    const rows = timingFromBulletin([set], catalogOf([]));
    expect(rows.map((x) => [x.match.codes, x.minYear])).toEqual([[["WED ME 506", "WED ME 508"], 4]]);
  });

  it("keeps student teaching in the final year and other practica from year 3", () => {
    const cat3 = catalogOf([
      course("WED TL 586", { title: "Practicum I MFL 5\u201312" }),
      course("WED WL 548", { title: "Practicum in Spanish as a World Language, PK-6" }),
      course("WED ED 415", { title: "Practicum 1: Educational Design" }),
      course("WED CT 375", { title: "Pre-Practicum" }),
      course("WED ED 246", { title: "Practicum in Peer Leadership and Mentoring" }),
      course("CAS PO 314", { title: "Election Campaign Practicum" }),
    ]);
    const ids = (code: string) => rulesFor(code, DEFAULT_TIMING, cat3).map((r) => r.id).filter((id) => id === "student-teaching" || id === "pre-practicum");
    expect(ids("WED TL 586")).toEqual(["student-teaching", "pre-practicum"]);
    expect(ids("WED WL 548")).toEqual(["student-teaching", "pre-practicum"]);
    expect(ids("WED ED 415")).toEqual(["pre-practicum"]);
    expect(ids("WED CT 375")).toEqual(["pre-practicum"]);
    expect(ids("WED ED 246")).toEqual([]);
    expect(ids("CAS PO 314")).toEqual([]);
  });
});

describe("planner pacing", () => {
  it("puts the first-year writing seminar in year 1 and FY 101 in the first fall", () => {
    expect(year(at("CAS WR 120")!.strm)).toBe(1);
    expect(at("CAS FY 101")!.strm).toBe("2268");
    expect(at("CAS WR 120")!.reason).toMatch(/^Writing seminars belong in your first year\.$/);
    expect(at("CAS FY 101")!.reason).toMatch(/This runs in your first fall\.$/);
  });

  it("puts WR 15x after WR 120, by the end of year 2", () => {
    expect(at("CAS WR 150")!.strm > at("CAS WR 120")!.strm).toBe(true);
    expect(year(at("CAS WR 150")!.strm)).toBeLessThanOrEqual(2);
    expect(at("CAS WR 150")!.reason).toMatch(/^Follows your first-year writing seminar\.$/);
  });

  it("runs the language sequence in consecutive terms", () => {
    const terms = ["CAS LF 111", "CAS LF 112", "CAS LF 211", "CAS LF 212"].map((x) => at(x)!.strm);
    // back to back in fall and spring, starting in year 1
    expect(year(terms[0])).toBe(1);
    for (let i = 1; i < terms.length; i++) expect(terms[i]).toBe(nextTerm(terms[i - 1], false));
    expect(at("CAS LF 211")!.reason).toMatch(/^Keeps your language courses back to back\.$/);
  });

  it("puts the capstone in the final year", () => {
    expect(year(at("CAS CS 495")!.strm)).toBe(4);
    expect(at("CAS CS 495")!.reason).toMatch(/^Capstones come in your final year\.$/);
  });

  it("keeps lower-level courses before upper-level ones in the same department", () => {
    for (const hi of placed)
      for (const lo of placed) {
        const a = hi.code.split(" ");
        const b = lo.code.split(" ");
        if (a[1] === b[1] && Number(b[2].slice(0, 1)) < Number(a[2].slice(0, 1))) expect(lo.strm <= hi.strm).toBe(true);
      }
  });

  it("spreads major courses: at most 3 a term, none front-loaded", () => {
    const regular = r.plan.terms.filter((t) => t.kind === "regular");
    const majors = regular.map((t) => t.items.filter((i) => i.code && i.for.some((f) => f.setId === major.id)).length);
    expect(Math.max(...majors)).toBeLessThanOrEqual(3);
    // 11 major courses over 8 terms: no term empty of major work until the capstone year, and the first year is not packed
    expect(majors[0] + majors[1]).toBeLessThanOrEqual(4);
    expect(majors.slice(0, 6).every((n) => n >= 1)).toBe(true);
  });

  it("spreads minor courses across years", () => {
    const years = new Set(["CAS PH 150", "CAS PH 250", "CAS PH 251", "CAS EC 101"].map((x) => year(at(x)!.strm)));
    expect(years.size).toBeGreaterThanOrEqual(2);
  });

  it("explains every placement in one or two short sentences", () => {
    for (const t of r.plan.terms.filter((x) => x.kind === "regular"))
      for (const i of t.items) {
        expect(i.reason).toMatch(/^[A-Z].*\.$/);
        expect(i.reason).not.toMatch(/;|term mix|timing:/);
        expect(i.reason.length).toBeLessThanOrEqual(90);
      }
  });

  it("passes its own pacing checks", () => {
    const issues = validatePlan({ catalog: cat, student: firstYear(), plan: r.plan, offering, auditResult: r.audit });
    const pacing: IssueCode[] = ["FIRST_YEAR_WRITING_LATE", "FIRST_YEAR_EXPERIENCE_NOT_FIRST_FALL", "SECOND_YEAR_WRITING_OFF_YEAR", "LANGUAGE_SEQUENCE_GAP", "CAPSTONE_BEFORE_FINAL_YEAR", "LEVEL_ORDER"];
    expect(issues.filter((i) => pacing.includes(i.code))).toEqual([]);
    expect(issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("is deterministic", () => {
    const again = planDegree({ catalog: cat, student: firstYear(), startStrm: "2268", offering });
    expect(JSON.stringify(again.plan)).toBe(JSON.stringify(r.plan));
  });

  it("relaxes a timing rule only when no term that meets it works, and flags it", () => {
    // WR 120 never runs in year 1
    const off: OfferingLookup = (code, strm) => {
      const base = offering(code, strm);
      if (code === "CAS WR 120" && year(strm) === 1) return { ...base, probability: 0.05, rawProbability: 0.05 };
      return base;
    };
    const rr = planDegree({ catalog: cat, student: firstYear(), startStrm: "2268", offering: off });
    const strm = rr.plan.terms.find((t) => t.items.some((i) => i.code === "CAS WR 120"))!.strm;
    expect(year(strm)).toBe(2);
    expect(rr.plan.flags.some((f) => f.code === "TIMING_RELAXED" && f.courses.includes("CAS WR 120"))).toBe(true);
  });

  it("uses a custom timing table and mix when given", () => {
    const rr = planDegree({
      catalog: cat,
      student: firstYear(),
      startStrm: "2268",
      offering,
      options: {
        timing: [...DEFAULT_TIMING, { id: "ph-late", kind: "year_window", match: { codes: ["CAS PH 150"] }, minYear: 3, issueCode: "PH_LATE", severity: "warning", text: "PH 150 from year 3" }],
        mix: { default: { 3: { major: 2, requirement: 1, flexible: 0, maxMajor: 2 }, 4: { major: 2, requirement: 1, flexible: 1, maxMajor: 2 }, 5: { major: 3, requirement: 1, flexible: 1, maxMajor: 3 } }, bySchool: {} },
      },
    });
    const pl = rr.plan.terms.flatMap((t) => t.items.filter((i) => i.code).map((i) => ({ code: i.code!, strm: t.strm, for: i.for })));
    expect(year(pl.find((p) => p.code === "CAS PH 150")!.strm)).toBeGreaterThanOrEqual(3);
    for (const t of rr.plan.terms.filter((x) => x.kind === "regular"))
      expect(t.items.filter((i) => i.for.some((f) => f.setId === major.id)).length).toBeLessThanOrEqual(2);
  });
});

describe("validator pacing checks", () => {
  const item = (code: string, o: Partial<PlanItem> = {}): PlanItem => ({ code, credits: cat.get(code)?.credits ?? 4, for: [], reason: "test", ...o });
  const el = (n: number): PlanItem[] => Array.from({ length: n }, () => ({ code: null, placeholder: "Free elective", credits: 4, for: [], reason: "test" }));
  const term = (strm: string, items: PlanItem[]): PlanTerm => ({ strm, label: parseStrm(strm).label, kind: "regular", items });
  const plan = (terms: PlanTerm[]): Plan => ({ terms, flags: [], graduationStrm: terms[terms.length - 1].strm, targetGraduationStrm: "2301" });
  const forMajor = [{ setId: major.id, path: "0" }];
  const run = (p: Plan) => validatePlan({ catalog: cat, student: firstYear(), plan: p });
  const codesOf = (p: Plan) => new Set(run(p).map((i) => i.code));

  it("flags the writing seminar outside year 1, FY 101 outside the first fall, and WR 15x outside year 2", () => {
    const issues = run(plan([term("2268", [item("CAS CS 111"), ...el(3)]), term("2271", [item("CAS FY 101"), ...el(3)]), term("2278", [item("CAS WR 120"), ...el(3)]), term("2298", [item("CAS WR 150"), ...el(3)])]));
    const by = (code: string) => issues.find((i) => i.code === code)!;
    expect(by("FIRST_YEAR_WRITING_LATE")).toMatchObject({ severity: "error", courses: ["CAS WR 120"] });
    expect(by("FIRST_YEAR_WRITING_LATE").reason).toMatch(/planned in year 2. Rule: first-year writing seminar in year 1/);
    expect(by("FIRST_YEAR_EXPERIENCE_NOT_FIRST_FALL").reason).toMatch(/not Fall 2026/);
    expect(by("SECOND_YEAR_WRITING_OFF_YEAR").severity).toBe("warning");
  });

  it("flags a gap in a language sequence", () => {
    const g = run(plan([term("2268", [item("CAS LF 111"), ...el(3)]), term("2271", el(4)), term("2278", [item("CAS LF 112"), ...el(3)])])).find((i) => i.code === "LANGUAGE_SEQUENCE_GAP")!;
    expect(g.courses).toEqual(["CAS LF 111", "CAS LF 112"]);
    expect(g.reason).toMatch(/right after CAS LF 111 \(Fall 2026\) would be Spring 2027/);
  });

  it("flags a capstone before the final year", () => {
    expect(codesOf(plan([term("2288", [item("CAS CS 495"), ...el(3)])]))).toContain("CAPSTONE_BEFORE_FINAL_YEAR");
  });

  it("flags an upper-level course before a lower-level one in the same department", () => {
    const l = run(plan([term("2268", [item("CAS PH 250"), ...el(3)]), term("2271", [item("CAS PH 150"), ...el(3)])])).find((i) => i.code === "LEVEL_ORDER")!;
    expect(l).toMatchObject({ severity: "info", courses: ["CAS PH 250", "CAS PH 150"] });
  });

  it("leaves term mix to the planner and raises no issue for it", () => {
    const p = plan([term("2268", ["CAS CS 111", "CAS CS 131", "CAS CS 320", "CAS CS 411"].map((x) => item(x, { for: forMajor })))]);
    const issues = run(p);
    expect(issues.map((i) => i.code as string)).not.toContain("MAJOR_CAP_EXCEEDED");
    expect(issues.map((i) => i.code as string)).not.toContain("TERM_MIX_OFF");
  });

  it("flags courses outside a year the Bulletin states", () => {
    const set: RequirementSet = { ...minor, tree: { type: "all_of", children: [{ type: "all_of", note: "Normally taken in the senior year.", children: [c("CAS PH 251")] }] } };
    const s = { ...firstYear(), programs: [major, set] };
    const issues = validatePlan({ catalog: cat, student: s, plan: plan([term("2278", [item("CAS PH 251"), ...el(3)])]) });
    expect(issues.find((i) => i.code === "BULLETIN_TIMING")!.reason).toMatch(/the Bulletin says year 4/);
  });
});
