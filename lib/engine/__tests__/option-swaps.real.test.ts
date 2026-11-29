/**
 * Requirement options on the scraped catalog, for students in Army ROTC with a gap semester and students who start at
 * CGS: an option that would land past the target, or in a term that rarely runs it, gives way to another on its list.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { runPlan, type StudentRequest } from "../service";

const hasData = existsSync(join(DEFAULT_DATA_DIR, "catalog", "2026-2027", "programs"));

const request = (college: string, programId: string, cgs = false): StudentRequest => ({
  now: "2268",
  student: {
    entryStrm: "2278",
    history: [],
    leaves: cgs ? [] : ["2291"],
    prefs: { load: 4, summer: false, useAP: true, abroadTerms: [], graduationTargetYears: 4, mustTake: [], locked: [] },
    selection: { catalogYear: "2026-2027", college, majors: [{ programId }], minors: [], ...(cgs ? { cgs: true } : { special: ["rotc-army"] }) },
  },
});

describe.skipIf(!hasData)("requirement options that give way", () => {
  let data: EngineData;
  beforeAll(async () => {
    data = await loadEngineData({ now: "2268", supabase: null });
  }, 600000);

  const codes = (r: ReturnType<typeof runPlan>) => r.plan.terms.flatMap((t) => t.items.map((i) => i.code)).filter((x): x is string => !!x);

  it("finishes Physics on time with an advanced track that fits the terms left, with Army ROTC and a gap semester", () => {
    const r = runPlan(data, request("cas", "cas-ba-physics"));
    expect(r.plan.graduationStrm).toBe(r.plan.targetGraduationStrm);
  }, 600000);

  it("finishes Physics through CGS on time, taking a free elective's seat for the other track", () => {
    const r = runPlan(data, request("cas", "cas-ba-physics", true));
    expect(r.plan.graduationStrm).toBe(r.plan.targetGraduationStrm);
  }, 600000);

  it("finishes Human Physiology on time with a pathophysiology course the senior fall has room for", () => {
    const r = runPlan(data, request("sar", "sar-bs-human-physiology"));
    expect(r.plan.graduationStrm).toBe(r.plan.targetGraduationStrm);
  }, 600000);

  it("takes a spring lab for Biochemistry when BI 513 runs only in the fall", () => {
    const r = runPlan(data, request("cas", "cas-ba-biochemistry-and-molecular-biology"));
    expect(codes(r)).not.toContain("CAS BI 513");
    const low = r.plan.terms.flatMap((t) => t.items).filter((i) => i.code && (i.probability ?? 1) < 0.3);
    expect(low.map((i) => i.code)).toEqual([]);
  }, 600000);
});
