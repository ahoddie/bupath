/**
 * Course search on the real BU catalog (BUPATH_DATA, default the scrape
 * folder): realistic student queries, each with the course expected in the
 * top three, plus a speed check. Skipped when the catalog file is absent.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { courseSearchIndex, searchCourses, type CourseSearchIndex } from "../course-search";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { loadEngineData, type EngineData } from "../node/engine-data";

const hasCatalog = existsSync(join(DEFAULT_DATA_DIR, "catalog", "courses_all.json"));

/** [query, a course expected in the top three] */
const CASES: [string, string][] = [
  // the user's examples
  ["intro micro", "CAS EC 101"],
  ["vomputer systems", "CAS CS 210"],
  // shortened words and nicknames
  ["intro macro", "CAS EC 102"],
  ["intermediate micro", "CAS EC 201"],
  ["calc 1", "CAS MA 123"],
  ["calc 2", "CAS MA 124"],
  ["orgo", "CAS CH 203"],
  ["orgo 2", "CAS CH 204"],
  ["gen chem", "CAS CH 101"],
  ["stats", "CAS MA 115"],
  ["lin alg", "CAS MA 242"],
  ["diffeq", "CAS MA 226"],
  ["discrete math", "CAS MA 293"],
  ["multivariable calc", "CAS MA 225"],
  ["intro psych", "CAS PS 101"],
  ["intro bio", "CAS BI 107"],
  ["intro to sociology", "CAS SO 100"],
  ["physics 1", "CAS PY 105"],
  ["spanish 1", "CAS LS 111"],
  ["french 2", "CAS LF 112"],
  ["public speaking", "CAS WR 318"],
  ["first year writing", "CAS WR 120"],
  ["game theory", "CAS EC 403"],
  ["econometrics", "CAS EC 508"],
  ["linear algebra", "CAS MA 242"],
  ["philosophy of mind", "CAS PH 443"],
  ["genetics", "CAS BI 206"],
  ["intro neuroscience", "CAS NE 101"],
  ["introductory microeconomic analysis", "CAS EC 101"],
  ["computer systems", "CAS CS 210"],
  // typos
  ["calclus 1", "CAS MA 123"],
  ["organic chemestry", "CAS CH 203"],
  ["psycology 101", "CAS PS 101"],
  ["mircoeconomics", "CAS EC 101"],
  ["introductry macroeconomic", "CAS EC 102"],
  ["genral psychology", "CAS PS 101"],
  ["linaer algebra", "CAS MA 242"],
  ["diferential equations", "CAS MA 226"],
  ["shakespere", "CAS EN 363"],
  // code forms
  ["ec101", "CAS EC 101"],
  ["EC 101", "CAS EC 101"],
  ["cas ec 101", "CAS EC 101"],
  ["econ 101", "CAS EC 101"],
  ["cs111", "CAS CS 111"],
  ["comp sci 111", "CAS CS 111"],
  ["computer science 112", "CAS CS 112"],
  ["ma 123", "CAS MA 123"],
  ["math 124", "CAS MA 124"],
  ["psych 101", "CAS PS 101"],
  ["wr 120", "CAS WR 120"],
  ["ds 100", "CDS DS 100"],
  ["eng ek 103", "ENG EK 103"],
  // Hub
  ["qr2 calculus", "CAS MA 123"],
];

/** Hub queries: every course in the top three carries one of these units. */
const HUB_CASES: [string, string[]][] = [
  ["qr2", ["QR2"]],
  ["QR 2", ["QR2"]],
  ["quantitative reasoning", ["QR1", "QR2"]],
  ["writing intensive", ["WIN"]],
  ["social inquiry", ["SO1", "SO2"]],
  ["critical thinking", ["CRT"]],
  ["ethical reasoning", ["ETR"]],
  ["scientific inquiry 2", ["SI2"]],
];

describe.skipIf(!hasCatalog)("course search on the BU catalog", () => {
  let data: EngineData;
  let idx: CourseSearchIndex;
  beforeAll(async () => {
    data = await loadEngineData();
    idx = courseSearchIndex(data.catalog, { currentCatalogYear: data.currentCatalogYear, history: data.history });
  }, 300_000);

  it.each(CASES)("%s -> %s", (q, want) => {
    const got = searchCourses(idx, q, { limit: 3 }).hits.map((h) => h.code);
    expect(got, `${q}: ${got.join(", ")}`).toContain(want);
  });

  it.each(HUB_CASES)("%s -> Hub %j", (q, units) => {
    const got = searchCourses(idx, q, { limit: 3 }).hits;
    expect(got.length).toBe(3);
    for (const h of got) expect(data.catalog.get(h.code)!.hubUnits.some((u) => units.includes(u)), `${q}: ${h.code}`).toBe(true);
  });

  it("lists a summer code such as CAS CH 101S under its home course", () => {
    const codes = (q: string, o = {}) => searchCourses(idx, q, { limit: 40, ...o }).hits.map((h) => h.code);
    expect(codes("cas ch 101")[0]).toBe("CAS CH 101");
    expect(codes("cas ch 101")).not.toContain("CAS CH 101S");
    expect(codes("cas ch 101s")[0]).toBe("CAS CH 101S");
    const summer = codes("", { dept: "CAS CH", season: "summer" });
    expect(summer).toContain("CAS CH 101");
    expect(summer.filter((c) => /\d[SE]$/.test(c) && data.catalog.has(c.slice(0, -1)))).toEqual([]);
    expect(data.catalog.get("CAS CH 101")!.variants?.find((v) => v.code === "CAS CH 101S")?.seasons).toContain("summer");
  });

  it("answers a query in well under 20 ms on average", () => {
    const qs = [...CASES, ...HUB_CASES].map(([q]) => q);
    for (const q of qs) searchCourses(idx, q, { limit: 10 }); // warm the code paths
    const t0 = performance.now();
    const rounds = 5;
    for (let r = 0; r < rounds; r++) for (const q of qs) searchCourses(idx, q, { limit: 10 });
    const avg = (performance.now() - t0) / (rounds * qs.length);
    console.log(`course search: index ${idx.buildMs} ms for ${idx.docs.length} courses, ${avg.toFixed(2)} ms per query`);
    expect(avg).toBeLessThan(20);
  });
});
