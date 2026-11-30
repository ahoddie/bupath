/**
 * Plans hold up under the ways students actually move through BU: a major on its own, with each
 * ROTC branch, with a gap semester, with a fall abroad, and with ROTC beside a gap or a term abroad.
 * Each plan:
 * - raises no error;
 * - leaves the gap semester empty and adds summer courses only when asked;
 * - keeps each fall and spring before the last at 12 credits or more, and at 18 or fewer besides ROTC;
 * - plans each course once, from BU's catalog;
 * - keeps ROTC on campus, each course in the year its number gives (MS 301 in year 3) unless a term
 *   away moved it, and holds the abroad term's full load.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadEngineData, type EngineData } from "../node/engine-data";
import { DEFAULT_DATA_DIR } from "../node/load-bupath-data";
import { coursesNamed } from "../rules";
import { runPlan, type StudentRequest } from "../service";
import { parseStrm } from "../terms";
import { yearOfStudy } from "../timing";
import type { AbroadProgram, Strm } from "../types";

const NOW = "2268";
const ENTRY = "2278";
const GAP: Strm = "2291";
const ABROAD: Strm = "2298";
const MAJORS = [
  "cas-ba-economics",
  "cas-ba-history",
  "cas-ba-biology",
  "cas-ba-computer-science",
  "eng-bs-mechanical-engineering",
  "eng-bs-biomedical-engineering",
  "cas-ba-mathematics",
  "com-bs-journalism",
  "sar-bs-health-science",
  "cfa-bm-bm-in-composition-and-music-theory",
];
const KINDS = ["plain", "army", "navy", "af", "gap", "abroad", "army-abroad", "army-gap"] as const;
const isRotc = (code: string | null | undefined) => !!code && /^OTP (MS|NS|AS) /.test(code);

describe.skipIf(!existsSync(join(DEFAULT_DATA_DIR, "catalog")))("realistic plans", () => {
  let data: EngineData;
  beforeAll(async () => {
    data = await loadEngineData({ now: NOW, supabase: null });
  }, 600_000);

  // the fall program abroad that names the most of the major's courses, then its departments
  const abroadFor = (rules: unknown): AbroadProgram | null => {
    const named = coursesNamed(rules as never);
    const dept = (c: string) => c.split(" ").slice(0, 2).join(" ");
    const depts = new Set([...named].map(dept));
    let best: AbroadProgram | null = null;
    let bs = -1;
    for (const a of [...data.abroadPrograms.values()].filter((x) => x.terms.includes("fall") && x.offeredCourses.length)) {
      const s = a.offeredCourses.filter((c) => named.has(c)).length * 10 + a.offeredCourses.filter((c) => depts.has(dept(c))).length;
      if (s > bs || (s === bs && best && a.id < best.id)) [best, bs] = [a, s];
    }
    return best;
  };

  it("hold up with ROTC, a gap semester and a term abroad", () => {
    const problems: string[] = [];
    let plans = 0;
    for (const id of MAJORS) {
      const m = data.library.programs.find((p) => p.program_id === id && p.catalog_year === "2026-2027");
      if (!m) continue;
      const ab = abroadFor(m.rule_tree);
      for (const kind of KINDS) {
        const special = kind.startsWith("army") ? ["rotc-army"] : kind === "navy" ? ["rotc-navy"] : kind === "af" ? ["rotc-air-force"] : [];
        const leaves = kind.endsWith("gap") ? [GAP] : [];
        const abroadTerms = kind.endsWith("abroad") && ab ? [{ strm: ABROAD, programId: ab.id }] : [];
        const req: StudentRequest = {
          now: NOW,
          student: {
            entryStrm: ENTRY,
            history: [],
            leaves,
            prefs: { load: 4, summer: false, useAP: true, abroadTerms, graduationTargetYears: 4, mustTake: [], locked: [] },
            selection: { catalogYear: "2026-2027", college: m.school_id, majors: [{ programId: id }], minors: [], special },
          },
        } as StudentRequest;
        const r = runPlan(data, req);
        plans++;
        const p: string[] = [];
        for (const i of r.issues.filter((x) => x.severity === "error")) p.push(`${i.code}: ${i.reason}`);
        const moved = new Set(r.plan.flags.filter((f) => f.code === "ROTC_MOVED").flatMap((f) => f.courses));
        const seen = new Set<string>();
        for (const t of r.plan.terms) {
          if (t.kind === "graduate") continue;
          const credits = t.items.reduce((s, i) => s + (i.credits || 0), 0);
          const rotc = t.items.reduce((s, i) => s + (isRotc(i.code) ? i.credits : 0), 0);
          if (leaves.includes(t.strm) && t.items.length) p.push(`courses in the gap semester ${t.strm}`);
          if (t.kind === "summer" && t.items.length) p.push(`summer courses in ${t.strm}`);
          const season = parseStrm(t.strm).season;
          if ((season === "fall" || season === "spring") && t.items.length) {
            if (credits < 12 && t.strm !== r.plan.graduationStrm) p.push(`${t.strm} has ${credits} credits`);
            if (credits - rotc > 18 && t.kind !== "abroad") p.push(`${t.strm} has ${credits - rotc} credits besides ROTC`);
          }
          for (const i of t.items) {
            if (!i.code) continue;
            const c = data.catalog.get(i.code);
            if (!c) p.push(`${i.code} is not in the catalog`);
            if (seen.has(i.code) && !c?.repeatable && !/\b(lesson|ensemble|private instruction)/i.test(c?.title ?? "")) p.push(`${i.code} twice`);
            seen.add(i.code);
            if (isRotc(i.code)) {
              if (t.kind === "abroad") p.push(`${i.code} in a term abroad`);
              const lvl = Number(i.code.split(" ")[2][0]);
              if (lvl >= 1 && lvl <= 4 && yearOfStudy(ENTRY, t.strm) !== lvl && !moved.has(i.code)) p.push(`${i.code} in year ${yearOfStudy(ENTRY, t.strm)}`);
            }
          }
        }
        if (special.length && !r.plan.terms.some((t) => t.items.some((i) => isRotc(i.code)))) p.push("no ROTC courses");
        if (abroadTerms.length) {
          const at = r.plan.terms.find((t) => t.strm === ABROAD);
          if (at?.kind !== "abroad") p.push("the term abroad is missing");
          else if (at.items.reduce((s, i) => s + (i.credits || 0), 0) < 12) p.push("the term abroad is under 12 credits");
        }
        if (p.length) problems.push(`${id} ${kind}: ${p.join("; ")}`);
      }
    }
    console.log(`realistic plans: ${plans} planned, ${problems.length} with problems`);
    expect(plans).toBeGreaterThan(40);
    expect(problems).toEqual([]);
  }, 3_600_000);
});
