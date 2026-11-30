/**
 * Node-only loader for the catalog scrape's JSON files (bupath-data `data/`).
 * Used by tests and the backtest; the app reads the same data from Supabase.
 * Read-only: it never writes to the data folder.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { courseFromRow, offeringHistoryFromSections, type CourseRow, type ProgramFile, type SectionRow, type TermRow } from "../adapters";
import type { LayerSetFile, RequirementLibrary } from "../requirements";
import type { Catalog, OfferingHistory } from "../types";

export const DEFAULT_DATA_DIR = process.env.BUPATH_DATA ?? "/Users/allegra/Desktop/bupath-data/data";

function readJson<T>(p: string): T {
  return JSON.parse(readFileSync(p, "utf8")) as T;
}

/** Offering history from data/schedule, or null when the schedule has not been scraped yet. */
export function loadOfferingHistory(dataDir = DEFAULT_DATA_DIR, currentCatalogYear = "2026-2027"): OfferingHistory | null {
  const dir = join(dataDir, "schedule");
  if (!existsSync(join(dir, "terms.json"))) return null;
  const terms = readJson<TermRow[]>(join(dir, "terms.json"));
  const sections: SectionRow[] = [];
  for (const f of readdirSync(dir).sort()) {
    if (!/^\d{4}\.json$/.test(f)) continue;
    sections.push(...readJson<SectionRow[]>(join(dir, f)));
  }
  return offeringHistoryFromSections(sections, terms, currentCatalogYear);
}

/** Catalog from data/catalog/courses_all.json, or null when it is not there yet. */
export function loadCatalog(dataDir = DEFAULT_DATA_DIR): Catalog | null {
  const p = join(dataDir, "catalog", "courses_all.json");
  if (!existsSync(p)) return null;
  return new Map(readJson<CourseRow[]>(p).map((r) => [r.code, courseFromRow(r)]));
}

/** Layer and program files for every catalog year under data/catalog/<year>/. */
export function loadRequirementLibrary(dataDir = DEFAULT_DATA_DIR): RequirementLibrary {
  const root = join(dataDir, "catalog");
  const lib: RequirementLibrary = { layers: [], programs: [] };
  if (!existsSync(root)) return lib;
  for (const year of readdirSync(root).filter((y) => /^\d{4}-\d{4}$/.test(y)).sort()) {
    const sets = join(root, year, "requirement_sets");
    if (existsSync(sets))
      for (const f of readdirSync(sets).filter((x) => x.endsWith(".json")).sort()) lib.layers.push(readJson<LayerSetFile>(join(sets, f)));
    const progs = join(root, year, "programs");
    if (existsSync(progs))
      for (const f of readdirSync(progs).filter((x) => x.endsWith(".json")).sort()) {
        const p = readJson<ProgramFile>(join(progs, f));
        lib.programs.push({ ...p, catalog_year: p.catalog_year ?? year });
      }
  }
  return lib;
}
