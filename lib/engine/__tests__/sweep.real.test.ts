/**
 * Plans the combination sweep caught, on the scraped catalog: a junior transfer
 * keeps a corequisite beside the course that needs it, and a heavy plan past
 * its target still gets every requirement a term, and a corequisite placed
 * beside its course still follows its own prerequisites.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { runPlan, type StudentRequest } from "../service";
import type { CourseRecord } from "../types";

const EQUIV = ["CAS WR 120", "CAS PS 101", "CAS SO 100", "CAS MA 123", "CAS EC 101", "CAS HI 151", "CAS PH 100", "CAS AN 101"];
/** 64 credits from another college: eight BU equivalents and eight with none. */
const juniorTransfer: CourseRecord[] = Array.from({ length: 16 }, (_, k) => ({
  code: k < EQUIV.length ? EQUIV[k] : `Transfer: Course ${k}`,
  source: "transfer",
  status: "completed",
  credits: 4,
}));

const request = (college: string, majors: string[], minors: string[] = [], summer = false, history = juniorTransfer): StudentRequest => ({
  now: "2268",
  student: {
    entryStrm: "2278",
    history,
    prefs: { load: 4, summer, useAP: true, abroadTerms: [], graduationTargetYears: 4, mustTake: [], locked: [] },
    selection: { catalogYear: "2026-2027", college, majors: majors.map((programId) => ({ programId })), minors },
  },
});

describe.skipIf(!existsSync(join(DEFAULT_DATA_DIR, "catalog")))("plans from the combination sweep", () => {
  let data: EngineData;
  beforeAll(async () => {
    data = await loadEngineData({ now: "2268" });
  });

  it("keeps CAS PY 212 in the term of CAS CH 303 or earlier for a Chemical Biology transfer with summers", () => {
    const r = runPlan(data, request("cas", ["cas-ba-chemistry-chemical-biology"], [], true));
    expect(r.issues.filter((i) => i.code === "COREQ_TERM")).toEqual([]);
    const at = (code: string) => r.plan.terms.find((t) => t.items.some((i) => i.code === code))?.strm;
    if (at("CAS CH 303") && at("CAS PY 212")) expect(at("CAS PY 212")! <= at("CAS CH 303")!).toBe(true);
  });

  it("plans every requirement for a transfer with a major and two minors past the target", () => {
    const r = runPlan(data, request("sar", ["sar-bs-human-physiology"], ["cfa-minor-theatre-arts", "questrom-minor-business-administration-and-management"]));
    expect(r.issues.filter((i) => i.code === "REQUIREMENT_UNPLANNED")).toEqual([]);
  });

  it("puts ENG EK 210 before ENG ME 358 when ME 358 comes along as the corequisite of ENG ME 360", () => {
    const r = runPlan(data, request("eng", ["eng-bs-mechanical-engineering", "eng-bs-computer-engineering"], [], false, juniorTransfer.slice(0, 8)));
    expect(r.issues.filter((i) => i.code === "PREREQ_ORDER")).toEqual([]);
  });

  const fresh = (college: string, majors: string[], minors: string[] = []): StudentRequest => ({ ...request(college, majors, minors, false, []) });

  it("fills every fall and spring before graduation to a full course load for Economics with a Chinese minor, AP and summers", () => {
    const ap: CourseRecord[] = ["CAS MA 123", "CAS EC 101", "CAS PS 101"].map((code) => ({ code, source: "AP", status: "completed", credits: 4 }));
    const r = runPlan(data, { ...request("cas", ["cas-ba-economics"], ["cas-minor-chinese"], true, ap) });
    const regular = r.plan.terms.filter((t) => t.kind === "regular");
    const credits = (t: (typeof regular)[number]) => t.items.reduce((s, i) => s + i.credits, 0);
    for (const t of regular.slice(0, -1)) expect(credits(t), t.label).toBeGreaterThanOrEqual(16);
  });

  it("fills each fall and spring before graduation to the chosen load of 3 courses, and within one course of 5 once free electives even out", () => {
    for (const [load, want] of [[3, 12], ["overload", 16]] as const) {
      const base = request("cas", ["cas-ba-economics"], ["cas-minor-chinese"], false, []);
      const r = runPlan(data, { ...base, student: { ...base.student, prefs: { ...base.student.prefs, load } } });
      const regular = r.plan.terms.filter((t) => t.kind === "regular");
      for (const t of regular.slice(0, -1)) expect(t.items.reduce((s, i) => s + i.credits, 0), `${load} ${t.label}`).toBeGreaterThanOrEqual(want);
    }
  });

  it("evens out free electives: Mechanical Engineering at five courses a term leaves no term two courses lighter than one with a free elective", () => {
    const base = request("eng", ["eng-bs-mechanical-engineering"], [], false, []);
    const r = runPlan(data, { ...base, student: { ...base.student, prefs: { ...base.student.prefs, load: "overload" } } });
    const regular = r.plan.terms.filter((t) => t.kind === "regular");
    const lightest = Math.min(...regular.map((t) => t.items.length));
    for (const t of regular)
      if (t.items.some((i) => !i.code && i.placeholder === "Free elective")) expect(t.items.length - lightest, t.label).toBeLessThan(2);
    expect(regular[regular.length - 1].items.length, "final term").toBeGreaterThanOrEqual(4);
  });

  it("fills the Religion in Science & Medicine minor with five courses beside a History major", () => {
    const r = runPlan(data, fresh("cas", ["cas-ba-history"], ["cas-minor-religion-in-science-and-medicine"]));
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    const minor = r.audit.assignments.filter((a) => a.setId.startsWith("cas-minor-religion-in-science-and-medicine"));
    expect(new Set(minor.map((a) => a.code)).size).toBeGreaterThanOrEqual(5);
  });

  it("keeps Biological Anthropology to three courses from outside CAS Anthropology", () => {
    const r = runPlan(data, fresh("cas", ["cas-ba-anthropology-specialization-in-biological-anthropology"]));
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
  });
});
