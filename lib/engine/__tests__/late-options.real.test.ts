/**
 * A plan past its target on the scraped catalog: the changes that finish sooner,
 * AP credit among them, each planned through.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { lateOptions, type StudentRequest } from "../service";

const hasData = existsSync(join(DEFAULT_DATA_DIR, "catalog", "2026-2027", "programs"));

const request = (college: string, programId: string): StudentRequest => ({
  now: "2268",
  student: {
    entryStrm: "2278",
    history: [],
    prefs: { load: 4, summer: false, useAP: true, abroadTerms: [], graduationTargetYears: 4, mustTake: [], locked: [] },
    selection: { catalogYear: "2026-2027", college, majors: [{ programId }], minors: [] },
  },
});

describe.skipIf(!hasData)("late plan options", () => {
  let data: EngineData;
  beforeAll(async () => {
    data = await loadEngineData({ now: "2268", supabase: null });
  }, 600000);

  it("finds the AP exam that brings Mathematics & Physics in on time", () => {
    const r = lateOptions(data, request("cas", "cas-ba-mathematics-and-physics"));
    expect(r.late).not.toBeNull();
    const ap = r.options.find((o) => o.id === "ap");
    expect(ap?.onTime).toBe(true);
    expect(ap?.patch.ap?.map((c) => c.code)).toEqual(["CAS MA 123"]);
    expect(ap?.patch.ap?.[0].credits).toBe(4);
  });

  it("counts AP credit the student left out", () => {
    const req = request("cas", "cas-ba-mathematics-and-physics");
    const st = req.student as { history: unknown[]; prefs: { useAP: boolean } };
    st.history = [{ code: "CAS MA 123", source: "AP", status: "completed", credits: 4 }];
    st.prefs.useAP = false;
    const r = lateOptions(data, req);
    expect(r.options.find((o) => o.id === "use-ap")).toMatchObject({ onTime: true, patch: { useAP: true } });
  });
});
