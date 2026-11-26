/**
 * Offering backtest by time: fit through 2024-25, test on 2025-26.
 * Runs on the real schedule scrape when data/schedule is complete for both years
 * (BUPATH_DATA points at the data folder); otherwise on synthetic history, and says so.
 * `npm run backtest` prints the report.
 */
import { describe, expect, it } from "vitest";
import { backtestOfferings, formatBacktest } from "../offering";
import { academicYear } from "../terms";
import { loadCatalog, loadOfferingHistory } from "../node/load-bupath-data";
import { syntheticHistory } from "./synthetic-history";

describe("offering backtest", () => {
  it("scores the model against the two-year baseline", () => {
    const real = loadOfferingHistory();
    const years = new Set((real?.terms ?? []).filter((t) => t.complete).map((t) => academicYear(t.strm)));
    const useReal = !!real && ["2023-2024", "2024-2025", "2025-2026"].every((y) => years.has(y));
    const { history, catalog } = useReal
      ? { history: real!, catalog: loadCatalog() ?? undefined }
      : syntheticHistory();
    const note = useReal
      ? `real schedule data (${real!.terms.filter((t) => t.complete).length} complete terms)`
      : "synthetic history: the schedule scrape has not produced complete 2023-24 to 2025-26 terms yet";
    const r = backtestOfferings(history, { fitThrough: "2024-2025", testYear: "2025-2026", catalog, note });
    console.log(formatBacktest(r));
    expect(Number.isFinite(r.calibrated.brier)).toBe(true);
    expect(r.calibrated.brier).toBeLessThanOrEqual(r.baseline.brier);
  }, 300_000);
});
