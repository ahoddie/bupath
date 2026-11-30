/**
 * Speed on the real scrape: a CAS double major plus a minor, one year in.
 * Data loads once (as in a server process); each operation is timed over
 * several runs and the median is compared with its target.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { checkInput, checkPlan, runAudit, runCreditCheck, runPlan, type StudentRequest } from "../service";
import type { CourseRecord } from "../types";

const TARGET_MS = { checkInput: 50, audit: 100, creditCheck: 150, plan: 500, checkPlan: 150 };
const RUNS = 5;

function median(fn: () => unknown): number {
  const ts: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    fn();
    ts.push(performance.now() - t0);
  }
  return ts.sort((a, b) => a - b)[Math.floor(RUNS / 2)];
}

const done = (code: string, strm: string): CourseRecord => ({ code, source: "BU", status: "completed", strm });

describe.skipIf(!existsSync(join(DEFAULT_DATA_DIR, "catalog")))("engine speed on the scraped catalog", () => {
  let data: EngineData;
  let req: StudentRequest;
  beforeAll(async () => {
    data = await loadEngineData({ now: "2268" });
    console.log("load ms", data.timings, `(${data.catalog.size} courses, source ${data.source}/${data.catalogSource})`);
    req = {
      now: "2268",
      student: {
        entryStrm: "2258",
        history: [
          ...["CAS EC 101", "CAS MA 123", "CAS WR 120", "CAS PH 100"].map((c) => done(c, "2258")),
          ...["CAS EC 102", "CAS MA 124", "CAS CS 111", "CAS HI 101"].map((c) => done(c, "2261")),
        ],
        prefs: { load: 4, summer: false, useAP: true, abroadTerms: [], graduationTargetYears: 4, mustTake: [], locked: [] },
        selection: { catalogYear: "2026-2027", college: "cas", majors: [{ programId: "cas-ba-economics" }, { programId: "cas-ba-mathematics" }], minors: ["cas-minor-philosophy"] },
      },
    };
  }, 300_000);

  it("meets the per-request targets", () => {
    const first = performance.now();
    const planned = runPlan(data, req);
    const coldPlan = performance.now() - first;
    const ms = {
      checkInput: median(() => checkInput(data, req)),
      audit: median(() => runAudit(data, req)),
      creditCheck: median(() => runCreditCheck(data, req)),
      plan: median(() => runPlan(data, req)),
      checkPlan: median(() => checkPlan(data, { ...req, plan: planned.plan })),
    };
    console.log("request ms (median of 5)", Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, Math.round(v * 10) / 10])), "first plan", Math.round(coldPlan));
    expect(planned.requirements.sources.map((s) => s.layer)).toEqual(["major", "major", "college", "minor", "hub", "university"]);
    expect(planned.plan.terms.length).toBeGreaterThan(0);
    for (const [k, v] of Object.entries(ms)) expect(v, k).toBeLessThan(TARGET_MS[k as keyof typeof TARGET_MS]);
  }, 120_000);
});
