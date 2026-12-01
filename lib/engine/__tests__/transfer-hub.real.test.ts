/**
 * The Hub path follows how a student entered BU, as they say in setup: BU's 10 requirements for a transfer student and
 * 26 for a first-year, whatever transfer credit the record holds.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { runAudit, type StudentRequest } from "../service";
import type { CourseRecord } from "../types";

const hasData = existsSync(join(DEFAULT_DATA_DIR, "catalog", "2026-2027", "programs"));
const credit = (n: number): CourseRecord[] => ["CAS HI 101", "CAS PS 101", "CAS EC 101", "CAS SO 100", "CAS PH 100", "CAS AN 101", "CAS RN 100", "CAS PY 105", "CAS BI 107", "CAS LS 111"]
  .slice(0, n).map((code) => ({ code, source: "transfer", status: "completed", credits: 4 }));
const request = (history: CourseRecord[], transferStudent?: boolean): StudentRequest => ({
  now: "2268",
  student: {
    entryStrm: "2271", history, ...(transferStudent === undefined ? {} : { transferStudent }),
    prefs: { load: 4, summer: false, useAP: true, abroadTerms: [], graduationTargetYears: 4, mustTake: [], locked: [] },
    selection: { catalogYear: "2026-2027", college: "cas", majors: [{ programId: "cas-ba-history" }], minors: [] },
  },
});

describe.skipIf(!hasData)("the Hub path for how a student entered BU", () => {
  let data: EngineData;
  beforeAll(async () => {
    data = await loadEngineData({ now: "2268", supabase: null });
  }, 600000);
  const hub = (req: StudentRequest) => runAudit(data, req).audit.sets.find((s) => s.layer === "hub")!.root.label ?? "";

  it("gives a transfer student with 12 transfer credits the transfer path", () => {
    expect(hub(request(credit(3), true))).toMatch(/transfer/i);
  });

  it("gives a first-year with 40 dual-enrollment credits the first-year path", () => {
    expect(hub(request(credit(10), false))).toMatch(/first-year/i);
  });

  it("reads 32 or more transfer credits as a transfer when the request leaves it out", () => {
    expect(hub(request(credit(10)))).toMatch(/transfer/i);
    expect(hub(request(credit(3)))).toMatch(/first-year/i);
  });
});
