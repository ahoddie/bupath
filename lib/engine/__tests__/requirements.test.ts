import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProgramFile } from "../adapters";
import { DEFAULT_DATA_DIR, loadRequirementLibrary } from "../node/load-bupath-data";
import { buildRequirements, degreeTotalOf, fieldOf, type LayerSetFile, type ProgramSelection, type RequirementLibrary } from "../requirements";
import type { RuleNode } from "../types";

const c = (course: string): RuleNode => ({ type: "course", course });

const layer = (type: LayerSetFile["owner_type"], owner: string, year: string, tree: RuleNode): LayerSetFile => ({
  id: `${owner}@${year}`,
  owner_type: type,
  owner_id: owner,
  catalog_year: year,
  name: `${owner} requirements`,
  source_url: `https://www.bu.edu/academics/${owner}/`,
  rule_tree: tree,
  policies: [],
});

const program = (id: string, name: string, kind: string, school: string, year: string, o: Partial<ProgramFile> = {}): ProgramFile => ({
  program_id: id,
  school_id: school,
  name,
  kind,
  degree: kind === "minor" ? null : "BA",
  catalog_year: year,
  bulletin_url: `https://www.bu.edu/academics/${school}/programs/${id}/`,
  rule_tree: { type: "all_of", children: [c("CAS XX 101")] },
  policies: [],
  ...o,
});

const university: RuleNode = {
  type: "all_of",
  children: [
    { type: "credits_from", credits: 128, children: [{ type: "pattern", filter: { free_text: "any course counting toward the degree" } }] },
    { type: "pattern", filter: { free_text: "BU Hub requirements (see hub layer)" } },
    {
      type: "exclusion",
      children: [{ type: "pattern", filter: { school: "MET" }, applies_to: "students enrolled in a full-time on-campus school/college (not in a MET degree program)" } as RuleNode],
    },
  ],
};

const lib: RequirementLibrary = {
  layers: [
    layer("university", "university", "2025-2026", university),
    layer("university", "university", "2026-2027", university),
    layer("hub", "hub", "2026-2027", { type: "all_of", children: [{ type: "pattern", filter: { hub: "FYW" } }] }),
    layer("school", "cas", "2025-2026", { type: "all_of", children: [c("CAS LF 111")] }),
    layer("school", "cas", "2026-2027", { type: "all_of", children: [c("CAS LF 212")] }),
    layer("school", "com", "2026-2027", { type: "all_of", children: [c("COM CO 101")] }),
    layer("school", "met", "2026-2027", { type: "all_of", children: [] }),
  ],
  programs: [
    program("cas-ba-philosophy", "BA in Philosophy", "major", "cas", "2026-2027"),
    program("cas-ba-philosophy", "BA in Philosophy", "major", "cas", "2025-2026", { rule_tree: { type: "all_of", children: [c("CAS PH 100")] } }),
    program("cas-ba-religion", "BA in Religion", "major", "cas", "2026-2027"),
    program("cas-ba-anthropology-and-religion", "BA in Anthropology & Religion", "major", "cas", "2026-2027", {
      policies: [{ kind: "forbidden_pairing", text: "Candidates for the BA with this joint major may not pursue a second major in religion or anthropology.", value: { other: "BA in Religion" } }],
    }),
    program("cas-ba-biology", "BA in Biology", "major", "cas", "2026-2027"),
    program("cas-ba-biology-neurobiology-specialization", "BA in Biology—Neurobiology Specialization", "specialization", "cas", "2026-2027"),
    program("com-bs-journalism", "BS in Journalism", "major", "com", "2026-2027"),
    program("cas-minor-philosophy", "Minor in Philosophy", "minor", "cas", "2026-2027"),
    program("cas-minor-public-health", "Minor in Public Health", "minor", "cas", "2026-2027"),
    program("cas-minor-draft", "Minor in Something New", "minor", "cas", "2026-2027", { rule_tree: null }),
    program("met-bs-it", "BS in Information Technology", "major", "met", "2026-2027"),
    program("cas-ba-mph", "BA to Master of Public Health", "accelerated", "cas", "2026-2027", {
      rule_tree: {
        type: "all_of",
        children: [
          { type: "pattern", label: "Undergraduate degree requirements", filter: { free_text: "Complete the BA in Philosophy" } },
          { type: "all_of", label: "Graduate requirements", children: [c("SPH PH 700")] },
        ],
      },
      policies: [
        { kind: "shared_credits", text: "Up to 8 units count toward both.", value: { max: 8, unit: "unit" } },
        { kind: "forbidden_pairing", text: "Students pursuing an undergraduate minor in public health must drop that minor.", value: { other: "Public Health minor" } },
      ],
    }),
  ],
};

const sel = (o: Partial<ProgramSelection> = {}): ProgramSelection => ({ catalogYear: "2026-2027", college: "cas", majors: [{ programId: "cas-ba-philosophy" }], minors: [], ...o });
const codes = (r: ReturnType<typeof buildRequirements>) => r.issues.map((i) => i.code);

describe("buildRequirements", () => {
  it("lists the layers in audit priority order, each with its Bulletin year", () => {
    const r = buildRequirements(sel({ minors: ["cas-minor-public-health"] }), lib);
    expect(r.sets.map((s) => [s.id, s.layer])).toEqual([
      ["cas-ba-philosophy@2026-2027", "major"],
      ["cas@2026-2027", "college"],
      ["cas-minor-public-health@2026-2027", "minor"],
      ["hub@2026-2027", "hub"],
      ["university@2026-2027", "university"],
    ]);
    expect(r.sources.every((s) => s.catalogYear === "2026-2027" && s.requestedYear === "2026-2027")).toBe(true);
    expect(r.sources[1].reason).toBe("home college (CAS)");
    expect(r.totalCredits).toBe(128);
    expect(r.issues).toEqual([]);
  });

  it("uses the requested Bulletin year when it is there, and says when it falls back", () => {
    const r = buildRequirements(sel({ catalogYear: "2025-2026", minors: ["cas-minor-philosophy"] }), lib);
    expect(r.sets[0].tree).toEqual({ type: "all_of", children: [c("CAS PH 100")] });
    expect(r.sources.find((s) => s.setId === "cas@2025-2026")!.catalogYear).toBe("2025-2026");
    const fb = r.issues.filter((i) => i.code === "CATALOG_YEAR_FALLBACK");
    expect(fb.map((i) => i.programs[0])).toEqual(["cas-minor-philosophy", "hub@2026-2027"]);
    expect(fb[0].reason).toMatch(/2026-2027 Bulletin for Minor in Philosophy, not 2025-2026/);
  });

  it("prefers the nearest year, the newer one on a tie", () => {
    const r = buildRequirements(sel({ catalogYear: "2024-2025" }), lib);
    expect(r.sources.find((s) => s.layer === "college")!.catalogYear).toBe("2025-2026");
  });

  it("reports programs it cannot find or has no rules for", () => {
    const r = buildRequirements(sel({ minors: ["cas-minor-nope", "cas-minor-draft"] }), lib);
    expect(r.issues.map((i) => [i.code, i.severity])).toEqual([
      ["PROGRAM_NOT_FOUND", "error"],
      ["PROGRAM_NO_RULES", "error"],
    ]);
    expect(r.sets.some((s) => s.id.startsWith("cas-minor-draft"))).toBe(false);
  });

  it("drops cross-references the list itself covers and rules meant for other schools", () => {
    const cas = buildRequirements(sel(), lib).sets.find((s) => s.layer === "university")!;
    expect(cas.tree).toEqual({ type: "all_of", children: [university.type === "all_of" ? university.children[2] : university] });
    const met = buildRequirements(sel({ college: "met", majors: [{ programId: "met-bs-it" }] }), lib).sets.find((s) => s.layer === "university")!;
    expect(met.tree).toEqual({ type: "all_of", children: [{ type: "exclusion", children: [] }] });
  });

  it("keeps a double major in the home degree and adds the other college for a dual degree", () => {
    const dbl = buildRequirements(sel({ majors: [{ programId: "cas-ba-philosophy" }, { programId: "com-bs-journalism" }] }), lib);
    expect(dbl.sets.filter((s) => s.layer === "college").map((s) => s.id)).toEqual(["cas@2026-2027"]);
    expect(dbl.issues.find((i) => i.code === "SECOND_COLLEGE_LAYER_SKIPPED")!.reason).toMatch(/COM's college requirements stay out/);
    expect(dbl.totalCredits).toBe(128);

    const dual = buildRequirements(sel({ majors: [{ programId: "cas-ba-philosophy" }, { programId: "com-bs-journalism", mode: "dual_degree" }] }), lib);
    expect(dual.sets.filter((s) => s.layer === "college").map((s) => s.id)).toEqual(["cas@2026-2027", "com@2026-2027"]);
    expect(dual.sources.find((s) => s.setId === "com@2026-2027")!.reason).toBe("dual degree in COM");
    expect(dual.totalCredits).toBe(160);
  });

  it("applies the Bulletin's forbidden pairings", () => {
    const r = buildRequirements(sel({ majors: [{ programId: "cas-ba-anthropology-and-religion" }, { programId: "cas-ba-religion" }] }), lib);
    const f = r.issues.find((i) => i.code === "FORBIDDEN_PAIRING")!;
    expect(f.programs).toEqual(["cas-ba-anthropology-and-religion", "cas-ba-religion"]);
    expect(f.reason).toMatch(/may not pursue a second major in religion/);
  });

  it("flags a major and minor in the same field, and a specialization chosen with its major", () => {
    const r = buildRequirements(sel({ majors: [{ programId: "cas-ba-philosophy" }, { programId: "cas-ba-biology" }, { programId: "cas-ba-biology-neurobiology-specialization" }], minors: ["cas-minor-philosophy"] }), lib);
    expect(codes(r)).toContain("MAJOR_MINOR_SAME_FIELD");
    expect(codes(r)).toContain("SPECIALIZATION_WITH_ITS_MAJOR");
  });

  it("flags the same program twice and a primary major outside the home college", () => {
    const r = buildRequirements(sel({ college: "cas", majors: [{ programId: "com-bs-journalism" }], minors: ["cas-minor-philosophy", "cas-minor-philosophy"] }), lib);
    expect(codes(r)).toEqual(expect.arrayContaining(["DUPLICATE_PROGRAM", "MAJOR_OUTSIDE_COLLEGE"]));
  });

  it("links the 4+1 graduate set to its major and graduate year", () => {
    const r = buildRequirements(sel({ accelerated: { programId: "cas-ba-mph", gradStartStrm: "2308" } }), lib);
    const g = r.sets.find((s) => s.id === "cas-ba-mph@2026-2027")!;
    expect(g.graduateStartStrm).toBe("2308");
    expect(g.tree).toEqual({ type: "all_of", children: [{ type: "all_of", label: "Graduate requirements", children: [c("SPH PH 700")] }] });
    expect(g.policies.map((p) => p.kind)).toContain("shared_credits");
    expect(r.accelerated).toEqual({ gradSetId: "cas-ba-mph@2026-2027", gradStartStrm: "2308" });
    expect(r.issues).toEqual([]);

    const wrong = buildRequirements(sel({ majors: [{ programId: "cas-ba-religion" }], minors: ["cas-minor-public-health"], accelerated: { programId: "cas-ba-mph", gradStartStrm: "2308" } }), lib);
    expect(codes(wrong)).toEqual(expect.arrayContaining(["ACCELERATED_MAJOR_MISSING", "FORBIDDEN_PAIRING"]));
  });

  it("reads names the same way the Bulletin writes them", () => {
    expect(fieldOf("BA in Biology—Neurobiology Specialization")).toBe("biology");
    expect(fieldOf("Minor in Anthropology")).toBe("anthropology");
    expect(fieldOf("BA in Anthropology & Religion")).toBe("anthropology and religion");
  });
});

const realDir = join(DEFAULT_DATA_DIR, "catalog");
describe("degreeTotalOf", () => {
  const any = (f: Record<string, unknown> = {}): RuleNode => ({ type: "pattern", filter: { any_course: true, ...f } }) as RuleNode;
  it("reads a degree total over any course, sized courses, a small-course cap or major courses", () => {
    expect(degreeTotalOf({ type: "credits_from", credits: 128, children: [any()] } as RuleNode)).toBe(128);
    expect(
      degreeTotalOf({ type: "credits_from", credits: 128, children: [{ type: "max_from", children: [any({ max_course_credits: 1 })] }, any({ min_course_credits: 2 })] } as RuleNode),
    ).toBe(128);
    expect(degreeTotalOf({ type: "credits_from", credits: 131, children: [{ type: "pattern", filter: { program_kind: "major" } }] } as unknown as RuleNode)).toBe(131);
  });
  it("leaves blocks of coursework alone", () => {
    expect(degreeTotalOf({ type: "credits_from", credits: 128, children: [{ type: "pattern", filter: { dept: "CM" } }] } as RuleNode)).toBeNull();
    expect(degreeTotalOf({ type: "credits_from", credits: 16, children: [any()] } as RuleNode)).toBeNull();
  });
});

describe.skipIf(!existsSync(realDir))("buildRequirements on the scraped catalog", () => {
  it("builds every major with the HUB, its college and the university layer", () => {
    const real = loadRequirementLibrary();
    const majors = [...new Set(real.programs.filter((p) => p.kind === "major").map((p) => p.program_id))];
    expect(majors.length).toBeGreaterThan(100);
    for (const id of majors) {
      const p = real.programs.find((x) => x.program_id === id)!;
      const r = buildRequirements({ catalogYear: "2026-2027", college: p.school_id, majors: [{ programId: id }], minors: [] }, real);
      expect(r.sets.map((s) => s.layer)).toEqual(["major", "college", "hub", "university"]);
      expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    }
  });

  it("reads each college's restated degree total as the total, not as coursework of its own", () => {
    const real = loadRequirementLibrary();
    const holds128 = (n: RuleNode): boolean =>
      (n.type === "credits_from" && (n.credits ?? 0) >= 96) || ("children" in n && Array.isArray(n.children) && n.children.some(holds128));
    for (const [college, major, total] of [["com", "com-bs-media-science", 128], ["cas", "cas-ba-economics", 128], ["eng", null, 131]] as const) {
      const id = major ?? real.programs.find((p) => p.school_id === college && p.kind === "major")!.program_id;
      const r = buildRequirements({ catalogYear: "2026-2027", college, majors: [{ programId: id }], minors: [] }, real);
      const set = r.sets.find((s) => s.layer === "college")!;
      expect(holds128(set.tree)).toBe(false);
      expect(r.totalCredits).toBe(total);
    }
  });
});
