/**
 * Every BU Study Abroad program, planned on the scraped catalog: a student whose
 * major shares the most departments with the program's course list (International
 * Relations for a program with no list, or the major its areas of study name)
 * spends a typical term there (junior fall or spring, or the summer after
 * sophomore year) and the plan holds up:
 * - planning raises no error the same student's plan at home is free of;
 * - the abroad term holds the program's credit load;
 * - an abroad course counts toward any requirement still open that would take it;
 * - no course is planned twice;
 * - every abroad course has its prerequisites done in an earlier term.
 * The counts print at the end.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { abroadEntries, abroadLoad } from "../abroad";
import { audit, buildPool } from "../audit";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { coursesNamed, evalPrereq, sameCourse } from "../rules";
import { abroadAlternatives, listPrograms, requirementsFor, runPlan, type StudentRequest } from "../service";
import type { AbroadProgram, Strm } from "../types";

const NOW = "2268";
const ENTRY = "2278";
/** Junior fall and spring, and the summer after sophomore year, for a Fall 2027 entrant. */
const TERM: Record<string, Strm> = { fall: "2298", spring: "2301", summer: "2295" };

const request = (college: string, major: string, abroad: { strm: Strm; programId: string } | null): StudentRequest => ({
  now: NOW,
  student: {
    entryStrm: ENTRY,
    history: [],
    prefs: { load: 4, summer: false, useAP: true, abroadTerms: abroad ? [abroad] : [], graduationTargetYears: 4, mustTake: [], locked: [] },
    selection: { catalogYear: "2026-2027", college, majors: [{ programId: major }], minors: [] },
  },
});

const termFor = (p: AbroadProgram): Strm => (p.terms.includes("fall") ? TERM.fall : p.terms.includes("spring") || p.terms.includes("academic year") ? TERM.spring : TERM.summer);

describe.skipIf(!existsSync(join(DEFAULT_DATA_DIR, "catalog")))("every study abroad program", () => {
  let data: EngineData;
  let majors: { id: string; school: string; name: string; depts: Set<string>; codes: Set<string> }[];
  beforeAll(async () => {
    data = await loadEngineData({ now: NOW });
    majors = listPrograms(data)
      .programs.filter((p) => p.kind === "major" && p.hasRules && p.catalogYears.includes("2026-2027") && !/^(met|cgs|wheelock)/.test(p.id) && !/accelerated|graduate/.test(p.id))
      .map((p) => {
        const sets = requirementsFor(data, { catalogYear: "2026-2027", college: p.school, majors: [{ programId: p.id }], minors: [] }).sets.filter((s) => s.layer === "major");
        const text = JSON.stringify(sets.map((s) => s.tree));
        return { id: p.id, school: p.school, name: p.name, depts: new Set(text.match(/\b[A-Z]{3} [A-Z]{2}(?= \d{3})/g) ?? []), codes: new Set(text.match(/\b[A-Z]{3} [A-Z]{2} \d{3}[A-Z]?\b/g) ?? []) };
      });
  }, 120_000);

  /** The major that shares the most with the program: named courses, then departments. */
  const majorFor = (p: AbroadProgram) => {
    const list = abroadEntries(p, data.catalog).flatMap((e) => e.codes);
    if (!list.length) {
      const named = majors.find((m) => (p.areas ?? []).some((a) => m.name.toLowerCase() === a.toLowerCase()));
      return named ?? majors.find((m) => m.id === "cas-ba-international-relations")!;
    }
    let best = majors[0];
    let bestScore = -1;
    for (const m of majors) {
      const score = list.filter((c) => m.codes.has(c)).length * 3 + list.filter((c) => m.depts.has(c.slice(0, 6))).length;
      if (score > bestScore || (score === bestScore && m.id < best.id)) {
        best = m;
        bestScore = score;
      }
    }
    return best;
  };

  it("offers the program's other courses as swaps for a course abroad, each with what it counts toward", () => {
    const req = request("cas", "cas-ba-economics", { strm: TERM.fall, programId: "london-study-abroad" });
    const r = runPlan(data, req);
    const t = r.plan.terms.find((x) => x.strm === TERM.fall)!;
    const code = t.items.find((i) => i.code)!.code!;
    const alt = abroadAlternatives(data, { ...req, plan: r.plan, strm: TERM.fall, code });
    expect(alt.program).toBe("London Study Abroad");
    expect(alt.alternatives.length).toBeGreaterThan(3);
    const planned = new Set(r.plan.terms.flatMap((x) => x.items.map((i) => i.code)));
    for (const a of alt.alternatives) {
      expect(data.abroadPrograms.get("london-study-abroad")!.offeredCourses).toContain(a.code);
      expect(planned.has(a.code)).toBe(false);
    }
    // the plan takes all four of London's Economics courses, so the swaps count toward the Hub
    expect(alt.alternatives.some((a) => a.counts.length > 0)).toBe(true);
  }, 60_000);

  it("plans a term on each of the 161 programs", () => {
    const programs = [...data.abroadPrograms.values()].sort((a, b) => a.id.localeCompare(b.id));
    expect(programs.length).toBe(161);
    const baseline = new Map<string, ReturnType<typeof runPlan>>();
    const failures: string[] = [];
    const counts = { programs: 0, withList: 0, filledToLoad: 0, countsToward: 0, couldCount: 0, coveredAtHome: 0, courses: 0, placeholderOnly: 0, ms: 0 };
    const placeholderOnly: string[] = [];
    for (const p of programs) {
      counts.programs += 1;
      const m = majorFor(p);
      const strm = termFor(p);
      if (!baseline.has(m.id)) baseline.set(m.id, runPlan(data, request(m.school, m.id, null)));
      const home = baseline.get(m.id)!;
      const t0 = performance.now();
      let r: ReturnType<typeof runPlan>;
      try {
        r = runPlan(data, request(m.school, m.id, { strm, programId: p.id }));
      } catch (e) {
        failures.push(`${p.id}: throws ${(e as Error).message}`);
        continue;
      }
      counts.ms += performance.now() - t0;
      const fail = (why: string) => failures.push(`${p.id} (${m.id}, ${strm}): ${why}`);
      const t = r.plan.terms.find((x) => x.strm === strm);
      if (!t || t.kind !== "abroad") {
        fail("no abroad term");
        continue;
      }
      // errors the plan at home is free of
      const homeErrors = new Set(home.issues.filter((i) => i.severity === "error").map((i) => i.code));
      const errs = r.issues.filter((i) => i.severity === "error" && (!homeErrors.has(i.code) || i.strm === strm));
      if (errs.length) fail(`errors ${errs.map((i) => `${i.code}: ${i.reason}`).join("; ")}`);
      // the credit load (a program of 3-unit courses may fall a credit or two short of a round load)
      const load = abroadLoad(p);
      const credits = t.items.reduce((s, i) => s + i.credits, 0);
      if (credits > load || credits < load - 2) fail(`holds ${credits} of ${load} credits`);
      else counts.filledToLoad += 1;
      const coded = t.items.filter((i) => i.code);
      counts.courses += coded.length;
      if (!coded.length) counts.placeholderOnly += 1;
      const listed = abroadEntries(p, data.catalog);
      if (listed.length) {
        counts.withList += 1;
        for (const i of coded) if (!p.offeredCourses.includes(i.code!)) fail(`${i.code} is not on the program's list`);
        // a listed course the open requirements accept, with nothing left to take first
        const before = audit({ catalog: data.catalog, sets: requirementsFor(data, request(m.school, m.id, null).student.selection).sets, pool: buildPool([], null, data.catalog, { useAP: true }) });
        const openIn = (a: typeof before) => a.sets.flatMap((s) => s.open).filter((o) => !o.unresolved && !o.overlap && o.layer !== "university" && o.missingCourses > 0);
        const could = listed.some((e) => e.codes.some((c) => data.catalog.has(c) && data.catalog.get(c)!.level < 600 && !data.catalog.get(c)!.prerequisites && openIn(before).some((o) => o.accepts(c))));
        const counted = coded.some((i) => r.audit.assignments.some((a) => a.code === i.code && !a.setId.startsWith("university")));
        if (counted) counts.countsToward += 1;
        if (could) counts.couldCount += 1;
        if (could && !counted) counts.coveredAtHome += 1;
        if (!coded.length) placeholderOnly.push(p.id);
        // an abroad course that a requirement still open in the plan would take
        for (const i of coded) {
          const o = openIn(r.audit).find((x) => x.accepts(i.code!));
          if (o) fail(`${i.code} fits ${o.label} (${o.setId}), still open`);
        }
      }
      // planned once
      const all = r.plan.terms.flatMap((x) => x.items.filter((i) => i.code).map((i) => ({ code: i.code!, strm: x.strm })));
      for (let a = 0; a < all.length; a++)
        for (let b = a + 1; b < all.length; b++)
          if (sameCourse(all[a].code, all[b].code, data.catalog) && !data.catalog.get(all[a].code)?.repeatable) fail(`${all[a].code} planned twice`);
      // prerequisites of the abroad courses are done before the term
      const done = new Set(r.plan.terms.filter((x) => x.strm < strm).flatMap((x) => x.items.map((i) => i.code).filter((c): c is string => !!c)));
      const earned = r.plan.terms.filter((x) => x.strm < strm).reduce((s, x) => s + x.items.reduce((n, i) => n + i.credits, 0), 0);
      for (const i of coded) {
        const tree = data.catalog.get(i.code!)?.prerequisites;
        if (tree && !evalPrereq(tree, { catalog: data.catalog, done, creditsEarned: earned }).met && [...coursesNamed(tree)].length)
          fail(`${i.code} needs ${[...coursesNamed(tree)].join(", ")} first`);
      }
    }
    console.log(
      `${counts.programs} programs planned; ${counts.filledToLoad} filled to their credit load; ${counts.withList} with a course list, ` +
        `${counts.countsToward} of them counting a course toward a requirement (${counts.couldCount} list a course an open requirement takes; ` +
        `for ${counts.coveredAtHome} of those, courses at BU cover the same requirements); ` +
        `${counts.courses} abroad courses placed; ${counts.placeholderOnly} terms hold placeholders only (${placeholderOnly.join(", ")} of those with a list); ${Math.round(counts.ms / counts.programs)} ms a plan`,
    );
    expect(failures).toEqual([]);
  }, 900_000);
});

