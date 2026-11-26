import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/engine/[op]/route";
import type { ProgramFile } from "../adapters";
import { codesMatching } from "../catalog-index";
import type { OfferingModel } from "../offering";
import { buildOfferingTable, horizon, offeringLookup } from "../offering-table";
import { setEngineData, type EngineData } from "../node/engine-data";
import type { LayerSetFile } from "../requirements";
import {
  checkInput,
  checkPlan,
  importTranscript,
  listPrograms,
  lookupOfferings,
  RequestError,
  runAudit,
  runCreditCheck,
  runPlan,
  strmFromLabel,
  type StudentRequest,
} from "../service";
import { parseStrm } from "../terms";
import type { OfferingPrediction, RuleNode } from "../types";
import { c, catalogOf, course } from "./fixtures";

const catalog = catalogOf([
  course("CAS CS 111", { hubUnits: ["QR2"] }),
  course("CAS CS 112", { prerequisites: c("CAS CS 111") }),
  course("CAS CS 210", { prerequisites: c("CAS CS 112") }),
  course("CAS CS 330", { prerequisites: c("CAS CS 210"), title: "Introduction to Analysis of Algorithms" }),
  course("CAS MA 123", { hubUnits: ["QR1"] }),
  course("CAS MA 124", { prerequisites: c("CAS MA 123") }),
  course("CAS MA 242"),
  course("CAS WR 120", { hubUnits: ["FYW"] }),
  course("CAS EC 101", { hubUnits: ["SO1"] }),
  course("CAS PH 100", { hubUnits: ["PLM"] }),
  course("CAS PS 101", { hubUnits: ["SI1"] }),
  course("CAS HI 101", { hubUnits: ["HCO"] }),
]);

const prog = (id: string, name: string, kind: string, tree: RuleNode): ProgramFile => ({ program_id: id, school_id: "cas", name, kind, catalog_year: "2026-2027", rule_tree: tree, policies: [] });
const layer = (type: LayerSetFile["owner_type"], owner: string, tree: RuleNode): LayerSetFile => ({ id: `${owner}@2026-2027`, owner_type: type, owner_id: owner, catalog_year: "2026-2027", name: owner, rule_tree: tree, policies: [] });

/** A model that says every course runs every fall and spring. */
const model: OfferingModel = {
  predict: (course, strm): OfferingPrediction => {
    const p = parseStrm(strm).season.startsWith("summer") ? 0.2 : 0.9;
    return { course, strm, probability: p, rawProbability: p, confidence: "high", pattern: "every_term", reason: `test model → ${p * 100}%` };
  },
  evidenceTerms: [],
  params: { decay: 0.75, priorStrength: 1, notInBulletinFactor: 0.1 },
  calibration: null,
};
const table = buildOfferingTable(model, catalog.keys(), horizon("2268", 5), "test");

const data: EngineData = {
  source: "json",
  catalogSource: "bulletin",
  catalog,
  library: {
    layers: [
      layer("university", "university", { type: "all_of", children: [] }),
      layer("hub", "hub", { type: "all_of", children: ["FYW", "QR1"].map((h) => ({ type: "pattern" as const, filter: { hub: h }, label: h })) }),
      layer("school", "cas", { type: "all_of", children: [c("CAS PH 100")] }),
    ],
    programs: [
      prog("cas-ba-computer-science", "BA in Computer Science", "major", { type: "all_of", children: ["CAS CS 111", "CAS CS 112", "CAS CS 210", "CAS CS 330"].map(c) }),
      prog("cas-ba-mathematics", "BA in Mathematics", "major", { type: "all_of", children: ["CAS MA 123", "CAS MA 124", "CAS MA 242"].map(c) }),
      prog("cas-minor-economics", "Minor in Economics", "minor", { type: "all_of", children: [c("CAS EC 101")] }),
    ],
  },
  abroadPrograms: new Map(),
  history: null,
  offeringTable: table,
  offering: offeringLookup(table, model),
  currentCatalogYear: "2026-2027",
  fingerprint: "test",
  timings: {},
};

/** An admitted student before their first term: planning starts in Fall 2026. */
const req: StudentRequest = {
  now: "2261",
  student: {
    entryStrm: "2268",
    history: [],
    prefs: { load: 4, summer: false, useAP: true, abroadTerms: [], graduationTargetYears: 4, mustTake: [], locked: [] },
    selection: { catalogYear: "2026-2027", college: "cas", majors: [{ programId: "cas-ba-computer-science" }, { programId: "cas-ba-mathematics" }], minors: ["cas-minor-economics"] },
  },
};

describe("service", () => {
  it("lists programs for the chooser", () => {
    const r = listPrograms(data);
    expect(r.programs.map((p) => p.id)).toEqual(["cas-ba-computer-science", "cas-ba-mathematics", "cas-minor-economics"]);
    expect(r.programs[0]).toMatchObject({ kind: "major", school: "cas", catalogYears: ["2026-2027"], hasRules: true });
  });

  it("audits, checks credits, plans and checks the plan from the same student JSON", () => {
    const a = runAudit(data, req);
    expect(a.requirements.sources.map((s) => s.setId)).toEqual([
      "cas-ba-computer-science@2026-2027",
      "cas-ba-mathematics@2026-2027",
      "cas@2026-2027",
      "cas-minor-economics@2026-2027",
      "hub@2026-2027",
      "university@2026-2027",
    ]);
    expect(a.audit.credits.total).toBe(0);
    expect(runCreditCheck(data, req).status).toBe("fits");

    const p = runPlan(data, req);
    const placed = p.plan.terms.flatMap((t) => t.items.map((i) => i.code)).filter(Boolean);
    for (const code of ["CAS CS 330", "CAS MA 242", "CAS EC 101", "CAS PH 100", "CAS WR 120"]) expect(placed).toContain(code);
    expect(p.plan.terms[0].strm).toBe("2268");
    expect(p.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(checkPlan(data, { ...req, plan: p.plan }).issues).toEqual(p.issues);
    // a JSON round trip changes nothing: the response is plain data
    expect(JSON.parse(JSON.stringify(p.plan))).toEqual(p.plan);
  });

  it("checks input before anything else", () => {
    const bad: StudentRequest = { ...req, student: { ...req.student, history: [{ code: "CAS CS 111", source: "BU", status: "completed", strm: "2278" }] } };
    expect(checkInput(data, bad).issues.map((i) => i.code)).toContain("FUTURE_TERM_COMPLETED");
  });

  it("looks up offerings from the precomputed table, within a limit", () => {
    const r = lookupOfferings(data, { courses: ["CAS CS 111"], terms: ["2271", "2275"] });
    expect(r.predictions.map((p) => p.probability)).toEqual([0.9, 0.2]);
    expect(() => lookupOfferings(data, { courses: Array.from({ length: 300 }, (_, i) => `X ${i}`) })).toThrow(RequestError);
  });

  it("rejects requests missing the student", () => {
    expect(() => runAudit(data, {} as StudentRequest)).toThrow("student is required");
  });

  it("imports a transcript into reviewable history records", async () => {
    const text = readFileSync(join(__dirname, "../transcript/fixtures/sample-a.txt"), "utf8");
    const r = await importTranscript(data, { text });
    const rec = (code: string, strm?: string) => r.history.find((h) => h.code === code && h.strm === strm);
    expect(rec("CAS CS 111", "2238")).toMatchObject({ source: "BU", status: "completed", credits: 4 });
    expect(rec("CAS MA 124", "2241")).toMatchObject({ status: "failed" });
    expect(rec("CAS MA 123")).toMatchObject({ source: "AP", status: "completed" });
    expect(rec("CAS AH 1TR")).toMatchObject({ source: "AP", credits: 4 });
    expect(rec("CAS CS 330", "2268")).toMatchObject({ status: "in_progress" });
    expect(r.lines.find((l) => l.number === "111")!.match).toEqual({ status: "matched", course: { code: "CAS CS 111", title: "CAS CS 111", credits: 4 } });
    expect(JSON.stringify(r)).not.toMatch(/U99990001|Fixturestudent|16\.000/);
  });

  it("reads term labels", () => {
    expect([strmFromLabel("Fall 2025"), strmFromLabel("Summer 2 2024"), strmFromLabel(null)]).toEqual(["2258", "2246", undefined]);
  });

  it("narrows pattern searches with the catalog index", () => {
    expect(codesMatching({ hub: "QR1" }, catalog)).toEqual(["CAS MA 123"]);
    expect(codesMatching({ school: "CAS", dept: "CS", min_number: 200 }, catalog)).toEqual(["CAS CS 210", "CAS CS 330"]);
  });
});

describe("POST /api/engine/[op]", () => {
  beforeAll(() => setEngineData(data));
  const call = (op: string, body?: unknown, init: RequestInit = {}) =>
    POST(new Request(`http://localhost/api/engine/${op}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), ...init }), { params: Promise.resolve({ op }) });

  it("runs an operation and returns JSON", async () => {
    const res = await call("audit", req);
    expect(res.status).toBe(200);
    expect((await res.json()).requirements.sources).toHaveLength(6);
  });

  it("answers 404 for an unknown operation and 400 for bad input", async () => {
    expect((await call("nope", {})).status).toBe(404);
    expect((await call("plan", {})).status).toBe(400);
    expect((await call("plan", undefined, { body: "{not json" })).status).toBe(400);
  });

  it("takes a transcript upload", async () => {
    const form = new FormData();
    form.set("file", new Blob([readFileSync(join(__dirname, "../transcript/fixtures/sample-a.txt"))]), "transcript.txt");
    const res = await POST(new Request("http://localhost/api/engine/transcript", { method: "POST", body: form }), { params: Promise.resolve({ op: "transcript" }) });
    expect(res.status).toBe(200);
    expect((await res.json()).history.length).toBeGreaterThan(10);
  });
});
