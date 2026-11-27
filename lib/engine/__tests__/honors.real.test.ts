/**
 * Departmental honors on the scraped catalog: every honors-in-the-major program
 * loads, goes with its own major, and plans its thesis and seminar courses in
 * the years the Bulletin gives, for a new first-year student and for a junior
 * with half the major done.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { honorsFor } from "../requirements";
import { listPrograms, runPlan, type StudentRequest } from "../service";
import { studentYear } from "../timing";
import type { CourseRecord, RuleNode, Strm } from "../types";

const YEAR = "2026-2027";

const request = (college: string, major: string, honors: string | null, opts: { entry?: Strm; now?: Strm; history?: CourseRecord[] } = {}): StudentRequest => ({
  now: opts.now ?? "2268",
  student: {
    entryStrm: opts.entry ?? "2278",
    history: opts.history ?? [],
    prefs: { load: 4, summer: false, useAP: true, abroadTerms: [], graduationTargetYears: 4, mustTake: [], locked: [] },
    selection: { catalogYear: YEAR, college, majors: [{ programId: major }], minors: [], special: honors ? [honors] : [] },
  },
});

/** Course codes under a node that carries a `timing` entry, and the entry. */
function timed(node: RuleNode, out: { codes: string[]; final: boolean; min?: number; max?: number }[] = []) {
  const leaves = (n: RuleNode, acc: string[] = []): string[] => {
    if (n.type === "course") acc.push(n.course);
    if ("children" in n) n.children.forEach((c) => leaves(c, acc));
    return acc;
  };
  if (node.timing) out.push({ codes: leaves(node), final: !!node.timing.final_year, min: node.timing.min_year, max: node.timing.max_year });
  else if ("children" in node) node.children.forEach((c) => timed(c, out));
  return out;
}

describe.skipIf(!existsSync(join(DEFAULT_DATA_DIR, "catalog")))("departmental honors", () => {
  let data: EngineData;
  let honors: { id: string; school: string; major: string; tree: RuleNode }[];
  beforeAll(async () => {
    data = await loadEngineData({ now: "2268" });
    honors = data.library.programs
      .filter((p) => p.kind === "honors" && p.catalog_year === YEAR && honorsFor(p).length)
      .map((p) => ({ id: p.program_id, school: p.school_id, major: honorsFor(p)[0], tree: p.rule_tree! }));
  });

  it("offers honors in the major for many 2026-27 majors, each tied to a major in the catalog", () => {
    expect(honors.length).toBeGreaterThanOrEqual(70);
    const ids = new Set(data.library.programs.map((p) => p.program_id));
    for (const h of honors) expect(ids.has(h.major), h.id).toBe(true);
    const listed = listPrograms(data).programs.find((p) => p.id === "cas-honors-ba-economics");
    expect(listed?.forPrograms).toEqual(["cas-ba-economics"]);
  });

  it("lists programs from the full-time colleges and leaves out Metropolitan College", () => {
    const listed = listPrograms(data).programs;
    expect(data.library.programs.some((p) => p.school_id === "met")).toBe(true);
    expect(listed.filter((p) => p.school === "met")).toEqual([]);
    expect(listed.some((p) => p.id === "cas-ba-economics")).toBe(true);
  });

  it("plans a numbered two-part sequence in order: English EN 580 then EN 581, Mathematics MA 401 then MA 402", () => {
    for (const [major, hon, a, b] of [
      ["cas-ba-english", "cas-honors-ba-english", "CAS EN 580", "CAS EN 581"],
      ["cas-ba-mathematics", "cas-honors-ba-mathematics", "CAS MA 401", "CAS MA 402"],
    ]) {
      const r = runPlan(data, request("cas", major, hon));
      const at = (code: string) => r.plan.terms.find((t) => t.items.some((i) => i.code === code))?.strm;
      expect(at(a), `${hon} ${a}`).toBeDefined();
      expect(at(a)! < at(b)!, `${hon}: ${a} in ${at(a)}, ${b} in ${at(b)}`).toBe(true);
    }
  });

  it("asks for the honors program's own major", () => {
    const r = runPlan(data, request("cas", "cas-ba-history", "cas-honors-ba-economics"));
    expect(r.requirements.issues.map((i) => i.code)).toContain("HONORS_MAJOR_MISSING");
    const ok = runPlan(data, request("cas", "cas-ba-economics", "cas-honors-ba-economics"));
    expect(ok.requirements.issues.map((i) => i.code)).not.toContain("HONORS_MAJOR_MISSING");
  });

  it("plans the Economics honors thesis in the senior fall and spring, counted toward the major's electives too", () => {
    const r = runPlan(data, request("cas", "cas-ba-economics", "cas-honors-ba-economics"));
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    const at = (code: string) => r.plan.terms.find((t) => t.items.some((i) => i.code === code))?.strm;
    expect(at("CAS EC 401")).toBe("2308");
    expect(at("CAS EC 402")).toBe("2311");
    const sets = (code: string) => new Set(r.audit.assignments.filter((a) => a.code === code).map((a) => a.setId.split("@")[0]));
    expect(sets("CAS EC 401").has("cas-honors-ba-economics")).toBe(true);
  });

  it("plans Sociology's research practicum in the junior year before the senior thesis", () => {
    const r = runPlan(data, request("cas", "cas-ba-sociology", "cas-honors-ba-sociology"));
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    const at = (code: string) => r.plan.terms.find((t) => t.items.some((i) => i.code === code))?.strm;
    expect(at("CAS SO 400")! >= "2298" && at("CAS SO 400")! <= "2301").toBe(true);
    expect(at("CAS SO 402")).toBe("2311");
  });

  it("keeps courses beyond the major out of the major's own count", () => {
    const r = runPlan(data, request("cas", "cas-ba-religion", "cas-honors-ba-religion"));
    const shared = r.audit.assignments.filter((a) => a.setId.startsWith("cas-honors-ba-religion")).map((a) => a.code)
      .filter((code) => r.audit.assignments.some((a) => a.code === code && a.setId.startsWith("cas-ba-religion")));
    expect(shared).toEqual([]);
  });

  /** Every honors program with its major: errors, timed honors courses outside their years, and plans past the target. */
  const sweep = (junior: boolean) => {
    const out: { id: string; errors: string[]; timing: string[]; late: boolean; lateAlone: boolean }[] = [];
    for (const h of honors) {
      let req = request(h.school, h.major, h.id);
      if (junior) {
        // a junior: the first two years of a plan for the major alone, plus more of its major courses until half are done
        const base = runPlan(data, { ...request(h.school, h.major, null, { entry: "2248", now: "2248" }), startStrm: "2248" });
        // a free elective in those years stands as a general elective credit
        const planned = base.plan.terms.flatMap((t) => t.items.map((i, k) => ({ code: i.code ?? `CAS XX ${t.strm}${k}`, strm: t.strm, credits: i.credits })));
        const done = planned.filter((p) => p.strm < "2268");
        const major = [...new Set(base.audit.assignments.filter((a) => a.setId.startsWith(`${h.major}@`)).map((a) => a.code))];
        const later = planned.filter((p) => p.strm >= "2268" && major.includes(p.code));
        const doneMajor = () => done.filter((p) => major.includes(p.code)).length;
        while (doneMajor() < Math.ceil(major.length / 2) && later.length) done.push({ ...later.shift()!, strm: "2261" });
        const history: CourseRecord[] = done.map((p) => ({ code: p.code, source: "BU", status: "completed", strm: p.strm, credits: p.credits }));
        req = request(h.school, h.major, h.id, { entry: "2248", now: "2261", history });
      }
      const r = runPlan(data, req);
      const alone = runPlan(data, { ...req, student: { ...req.student, selection: { ...req.student.selection, special: [] } } });
      const errors = r.issues.filter((i) => i.severity === "error").map((i) => `${i.code}: ${i.reason}`);
      const student = req.student as never;
      const lastYear = studentYear(student, r.plan.targetGraduationStrm);
      const timing: string[] = [];
      for (const t of timed(h.tree))
        for (const code of t.codes) {
          const strm = r.plan.terms.find((x) => x.items.some((i) => i.code === code))?.strm;
          if (!strm) continue;
          const y = studentYear(student, strm);
          // a plan that already runs past its target (Mathematics & Mathematics Education's student-teaching senior year) has no room to keep
          if (!r.late && ((t.final && y < lastYear) || (t.min && y < t.min) || (t.max && y > t.max))) timing.push(`${code} in ${strm} (year ${y}, final year ${lastYear})`);
        }
      out.push({ id: h.id, errors, timing, late: !!r.late, lateAlone: !!alone.late });
    }
    return out;
  };
  const report = (name: string, res: ReturnType<typeof sweep>) => {
    const bad = res.filter((r) => r.errors.length || r.timing.length);
    const late = res.filter((r) => r.late && !r.lateAlone).map((r) => r.id);
    const lateAlone = res.filter((r) => r.lateAlone).length;
    process.stdout.write(`${name}: ${res.length} honors programs, ${bad.length} with errors or off-year honors courses; ${late.length} finish past the target only with honors (${late.join(", ")}), ${lateAlone} major plans run past it without honors too\n`);
    for (const b of bad) process.stdout.write(`  ${b.id}\n    ${[...b.errors, ...b.timing].join("\n    ")}\n`);
    return bad;
  };

  it("plans every honors program beside its major for a new first-year student with no errors", () => {
    expect(report("first-year sweep", sweep(false))).toEqual([]);
  }, 600_000);

  it("plans every honors program beside its major for a junior with half the major done with no errors", () => {
    expect(report("junior sweep", sweep(true))).toEqual([]);
  }, 600_000);
});
