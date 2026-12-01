/**
 * Students whose record starts partway through a sequence, on the scraped catalog: the plan counts the earlier
 * courses as done and plans what comes next.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { checkInput, runPlan, type StudentRequest } from "../service";
import type { CourseRecord } from "../types";

const hasData = existsSync(join(DEFAULT_DATA_DIR, "catalog", "2026-2027", "programs"));
// a first-year in their first term at BU
const done = (code: string): CourseRecord => ({ code, source: "BU", status: "in_progress", strm: "2268" });

const request = (programId: string, history: CourseRecord[]): StudentRequest => ({
  now: "2268",
  student: {
    entryStrm: "2268",
    history,
    prefs: { load: 4, summer: false, useAP: true, abroadTerms: [], graduationTargetYears: 4, mustTake: [], locked: [] },
    selection: { catalogYear: "2026-2027", college: "cas", majors: [{ programId }], minors: [] },
  },
});

describe.skipIf(!hasData)("students who start partway through a sequence", () => {
  let data: EngineData;
  beforeAll(async () => {
    data = await loadEngineData({ now: "2268", supabase: null });
  }, 600000);

  const planned = (r: ReturnType<typeof runPlan>) => r.plan.terms.flatMap((t) => t.items.map((i) => i.code)).filter((x): x is string => !!x);
  const first = [done("CAS WR 120"), done("CAS PH 100"), done("CAS SO 100")];

  it("counts the language requirement as met for a History major whose record starts above fourth-semester Spanish", () => {
    const r = runPlan(data, request("cas-ba-history", [...first, done("CAS LS 307")]));
    expect(planned(r).filter((c) => /^CAS LS [12]\d\d$/.test(c))).toEqual([]);
    expect(r.plan.flags.filter((f) => f.code === "REQUIREMENT_UNPLANNED")).toEqual([]);
    expect(r.plan.graduationStrm).toBe(r.plan.targetGraduationStrm);
  }, 600000);

  it("plans Mathematics from Calculus III for a student whose record starts at MA 225", () => {
    const r = runPlan(data, request("cas-ba-mathematics", [...first, done("CAS MA 225")]));
    for (const c of ["CAS MA 121", "CAS MA 123", "CAS MA 124"]) expect(planned(r)).not.toContain(c);
    expect(r.plan.flags.filter((f) => f.code === "REQUIREMENT_UNPLANNED")).toEqual([]);
    expect(r.plan.graduationStrm).toBe(r.plan.targetGraduationStrm);
  }, 600000);

  it("notes the earlier courses it counts as done", () => {
    const { issues } = checkInput(data, request("cas-ba-mathematics", [{ code: "CAS MA 225", source: "BU", status: "completed", strm: "2268" }]));
    const note = issues.find((i) => i.code === "PREREQ_MISSING_FROM_HISTORY");
    expect(note?.severity).toBe("info");
    expect(note?.reason).toMatch(/CAS MA 225 .*builds on CAS MA 124.*counts it as done/);
  }, 600000);
});
