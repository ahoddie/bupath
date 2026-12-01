/**
 * Students whose record starts partway through a sequence, on the scraped catalog: the plan counts the earlier
 * courses as done and plans what comes next, in every department.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { withImplied } from "../implied";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { checkInput, listPrograms, requirementsFor, runPlan, type StudentRequest } from "../service";
import { coursesNamed } from "../rules";
import type { CourseRecord } from "../types";

const hasData = existsSync(join(DEFAULT_DATA_DIR, "catalog", "2026-2027", "programs"));
// a first-year in their first term at BU
const taking = (code: string): CourseRecord => ({ code, source: "BU", status: "in_progress", strm: "2268" });
// the rest of a full first term
const term = [taking("CAS WR 120"), taking("CAS PH 100"), taking("CAS SO 100")];

const request = (college: string, programId: string, history: CourseRecord[]): StudentRequest => ({
  now: "2268",
  student: {
    entryStrm: "2268",
    history,
    prefs: { load: 4, summer: false, useAP: true, abroadTerms: [], graduationTargetYears: 4, mustTake: [], locked: [] },
    selection: { catalogYear: "2026-2027", college, majors: [{ programId }], minors: [] },
  },
});

describe.skipIf(!hasData)("students who start partway through a sequence", () => {
  let data: EngineData;
  beforeAll(async () => {
    data = await loadEngineData({ now: "2268", supabase: null });
  }, 600000);

  const planned = (r: ReturnType<typeof runPlan>) => r.plan.terms.flatMap((t) => t.items.map((i) => i.code)).filter((x): x is string => !!x);

  it("takes a tester's record as it stands: Spanish through translation, geometric algorithms and web development", () => {
    const history: CourseRecord[] = [
      { code: "CAS LS 306", source: "BU", status: "completed", strm: "2258" },
      { code: "CAS CS 132", source: "BU", status: "completed", strm: "2261" },
      { code: "CAS CS 303", source: "BU", status: "in_progress", strm: "2268" },
    ];
    const req = { ...request("cas", "cas-ba-computer-science", history), student: { ...request("cas", "cas-ba-computer-science", history).student, entryStrm: "2258" } };
    const { issues } = checkInput(data, req);
    expect(issues.filter((i) => i.courses.some((c) => history.some((h) => h.code === c)))).toEqual([]);
    const p = planned(runPlan(data, req));
    for (const c of ["CAS LS 111", "CAS LS 112", "CAS LS 211", "CAS LS 212", "CAS MA 123", "CAS CS 111"]) expect(p).not.toContain(c);
  }, 600000);

  it("counts the language requirement as met for a History major whose record starts above fourth-semester Spanish", () => {
    const r = runPlan(data, request("cas", "cas-ba-history", [...term, taking("CAS LS 307")]));
    expect(planned(r).filter((c) => /^CAS LS [12]\d\d$/.test(c))).toEqual([]);
    expect(r.plan.graduationStrm).toBe(r.plan.targetGraduationStrm);
  }, 600000);

  it("plans Mathematics from Calculus III for a student whose record starts at MA 225", () => {
    const r = runPlan(data, request("cas", "cas-ba-mathematics", [...term, taking("CAS MA 225")]));
    for (const c of ["CAS MA 121", "CAS MA 123", "CAS MA 124"]) expect(planned(r)).not.toContain(c);
    expect(r.plan.graduationStrm).toBe(r.plan.targetGraduationStrm);
  }, 600000);

  // every major across BU's colleges, with a record that starts at the course its requirements name with the
  // longest chain before it: none of that chain is planned again, and the course itself is not planned twice
  it("plans no earlier course again for a record that starts deep in any major", () => {
    const majors = listPrograms(data).programs.filter((p) => p.kind === "major" && p.hasRules && p.catalogYears.includes("2026-2027"));
    const problems: string[] = [];
    let checked = 0;
    for (const m of majors) {
      const built = requirementsFor(data, { catalogYear: "2026-2027", college: m.school, majors: [{ programId: m.id }], minors: [] });
      const named = new Set(built.sets.flatMap((s) => [...coursesNamed(s.tree)]));
      let best: { code: string; chain: string[] } | null = null;
      for (const code of named) {
        const c = data.catalog.get(code);
        if (!c?.prerequisites || c.repeatable || c.abroadOnly) continue;
        const chain = withImplied([taking(code)], data.catalog, named).slice(1).map((r) => r.code);
        if (chain.length && (!best || chain.length > best.chain.length || (chain.length === best.chain.length && code < best.code))) best = { code, chain };
      }
      if (!best) continue;
      checked++;
      const p = planned(runPlan(data, request(m.school, m.id, [taking(best.code)])));
      const again = [best.code, ...best.chain].filter((c) => p.includes(c) && !data.catalog.get(c)?.repeatable);
      if (again.length) problems.push(`${m.id} from ${best.code}: plans ${again.join(", ")}`);
    }
    expect(checked).toBeGreaterThan(100);
    expect(problems).toEqual([]);
  }, 600000);
});
