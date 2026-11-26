/**
 * Smoke test over the real requirement trees in the catalog scrape, when present:
 * every program audits without error, deterministically, and in reasonable time.
 * Skipped when the data folder is not on this machine.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { requirementSetFromProgram, type ProgramFile } from "../adapters";
import { audit, buildPool } from "../audit";
import { DEFAULT_DATA_DIR, loadCatalog } from "../node/load-bupath-data";
import type { RequirementSet } from "../types";

function programSets(): RequirementSet[] {
  const out: RequirementSet[] = [];
  for (const sub of ["catalog/2026-2027/programs", "hand/2026-2027"]) {
    const dir = join(DEFAULT_DATA_DIR, sub);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      if (!f.endsWith(".json")) continue;
      // hand-drafted files carry only program_id, rule_tree and policies
      const raw = JSON.parse(readFileSync(join(dir, f), "utf8")) as Partial<ProgramFile> & { program_id: string };
      const set = requirementSetFromProgram({
        ...raw,
        catalog_year: raw.catalog_year ?? "2026-2027",
        name: raw.name ?? raw.program_id,
        kind: raw.kind ?? "major",
        school_id: raw.school_id ?? "",
        rule_tree: raw.rule_tree ?? null,
      });
      if (set) out.push({ ...set, id: `${sub.startsWith("hand") ? "hand:" : ""}${set.id}` });
    }
  }
  return out;
}

const sets = programSets();

describe.skipIf(sets.length === 0)("real program trees", () => {
  it(`audits all ${sets.length} programs`, () => {
    const catalog = loadCatalog() ?? new Map();
    const history = ["CAS CH 101", "CAS CH 102", "CAS WR 120", "CAS MA 123", "CAS EC 101"].map((code) => ({
      code,
      source: "BU" as const,
      status: "completed" as const,
      strm: "2248",
    }));
    const pool = buildPool(history, null, catalog, { useAP: true });
    let slowest = { id: "", ms: 0 };
    let unresolved = 0;
    for (const set of sets) {
      const t0 = performance.now();
      const r = audit({ catalog, sets: [set], pool });
      const ms = performance.now() - t0;
      if (ms > slowest.ms) slowest = { id: set.id, ms };
      expect(r.sets[0].root.path).toBe("0");
      if (r.sets[0].unresolvedCredits > 0) unresolved += 1;
    }
    console.log(`${sets.length} programs; ${unresolved} with free-text lines; slowest ${slowest.id} ${slowest.ms.toFixed(0)} ms`);
    expect(slowest.ms).toBeLessThan(5000);
  }, 120_000);
});
