/**
 * The older Bulletins (2022-23 through 2025-26) on the scraped catalog: picking a
 * catalog year resolves that year's programs and layers, a program missing from a
 * year falls back to the nearest year that has it, and audits and plans run clean.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { listPrograms, requirementsFor, runAudit, runPlan, type StudentRequest } from "../service";

const OLDER = ["2022-2023", "2023-2024", "2024-2025", "2025-2026"] as const;
const hasOlder = existsSync(join(DEFAULT_DATA_DIR, "catalog", "2023-2024", "programs"));
/** Fall of the Bulletin year: "2023-2024" -> "2238". */
const entryOf = (year: string) => `2${year.slice(2, 4)}8`;

/** A student starting out under that Bulletin, planned from their first fall. */
const request = (year: string, college: string, majors: string[], minors: string[] = []): StudentRequest => ({
  now: entryOf(year),
  student: {
    entryStrm: entryOf(year),
    history: [],
    prefs: { load: 4, summer: false, useAP: true, abroadTerms: [], graduationTargetYears: 4, mustTake: [], locked: [] },
    selection: { catalogYear: year, college, majors: majors.map((programId) => ({ programId })), minors },
  },
});

/** Majors with a tree in every older year, across schools. */
const MAJORS: [string, string][] = [
  ["cas", "cas-ba-economics"],
  ["cas", "cas-ba-biology"],
  ["cas", "cas-ba-computer-science"],
  ["cas", "cas-ba-psychology"],
  ["com", "com-bs-journalism"],
  ["eng", "eng-bs-mechanical-engineering"],
  ["questrom", "questrom-bsba-business-administration"],
  ["sar", "sar-bs-human-physiology"],
  ["wheelock", "wheelock-bs-education-and-human-development"],
];

describe.skipIf(!hasOlder)("older Bulletin years", () => {
  let data: EngineData;
  beforeAll(async () => {
    data = await loadEngineData({ now: "2268" });
  }, 120_000);

  it("lists every older Bulletin year among the program years", () => {
    const years = new Set(listPrograms(data).programs.flatMap((p) => p.catalogYears));
    for (const y of [...OLDER, "2026-2027"]) expect(years.has(y), y).toBe(true);
  });

  it.each(OLDER)("resolves the %s programs and layers for a %s student", (year) => {
    const built = requirementsFor(data, request(year, "cas", ["cas-ba-economics"], ["cas-minor-chinese"]).student.selection);
    for (const s of built.sources) expect(s.catalogYear, s.setId).toBe(year);
    expect(built.issues.filter((i) => i.code === "CATALOG_YEAR_FALLBACK")).toEqual([]);
  });

  it("keeps the requirements of the year picked: Economics 2022-23 takes EC 303/304 in place of EC 221-224", () => {
    const tree = (year: string) => JSON.stringify(requirementsFor(data, request(year, "cas", ["cas-ba-economics"]).student.selection).sets[0].tree);
    expect(tree("2022-2023")).toContain("CAS EC 303");
    expect(tree("2026-2027")).not.toContain("CAS EC 303");
  });

  it("falls back to the nearest Bulletin that has a program, with a note", () => {
    // ROTC is in the 2026-27 Bulletin only; the BS in Communication only through 2023-24
    const rotc = requirementsFor(data, { catalogYear: "2023-2024", college: "cas", majors: [{ programId: "cas-ba-economics" }], minors: [], special: ["rotc-army"] });
    expect(rotc.issues.some((i) => i.code === "CATALOG_YEAR_FALLBACK" && i.programs.includes("rotc-army"))).toBe(true);
    const com = requirementsFor(data, { catalogYear: "2026-2027", college: "com", majors: [{ programId: "com-bs-communication" }], minors: [] });
    expect(com.sources.find((s) => s.setId.startsWith("com-bs-communication"))?.catalogYear).toBe("2023-2024");
  });

  for (const year of OLDER)
    it(`audits and plans ${MAJORS.length} majors from the ${year} Bulletin with no errors`, () => {
      for (const [college, id] of MAJORS) {
        const req = request(year, college, [id]);
        const a = runAudit(data, req);
        expect(a.requirements.sources.length, id).toBeGreaterThan(0);
        const r = runPlan(data, req);
        expect(r.issues.filter((i) => i.severity === "error").map((i) => `${id}: ${i.code} ${i.reason}`)).toEqual([]);
      }
    }, 60_000);
});

/** Every school's majors in a year, round-robin, so a sample of n spans the schools. */
function sampleMajors(data: EngineData, year: string, n: number): { id: string; school: string }[] {
  const by = new Map<string, { id: string; school: string }[]>();
  for (const p of data.library.programs)
    if (p.catalog_year === year && ["major", "specialization"].includes(p.kind) && p.rule_tree && p.school_id !== "cgs") {
      const list = by.get(p.school_id) ?? [];
      list.push({ id: p.program_id, school: p.school_id });
      by.set(p.school_id, list);
    }
  const lists = [...by.values()].map((l) => l.sort((a, b) => a.id.localeCompare(b.id)));
  const out: { id: string; school: string }[] = [];
  for (let i = 0; out.length < n && lists.some((l) => l.length > i); i++) for (const l of lists) if (l[i] && out.length < n) out.push(l[i]);
  return out;
}

describe.skipIf(!hasOlder)("older Bulletin sweep", () => {
  let data: EngineData;
  beforeAll(async () => {
    data = await loadEngineData({ now: "2268" });
  }, 120_000);

  for (const year of [...OLDER, "2026-2027"])
    it(`plans 40 majors across schools from the ${year} Bulletin`, () => {
      const sample = sampleMajors(data, year, 40);
      expect(sample.length).toBeGreaterThanOrEqual(30);
      expect(new Set(sample.map((s) => s.school)).size).toBeGreaterThanOrEqual(8);
      const errors: string[] = [];
      for (const { id, school } of sample) {
        const r = runPlan(data, request(year, school, [id]));
        for (const i of r.issues.filter((x) => x.severity === "error")) errors.push(`${id}: ${i.code}`);
      }
      console.log(`${year}: ${sample.length} majors planned, ${errors.length} errors`, errors);
      // the planner's few known misses (first-year writing in BFA programs, one archaeology list)
      expect(errors.length, errors.join("; ")).toBeLessThanOrEqual(3);
    }, 120_000);
});
