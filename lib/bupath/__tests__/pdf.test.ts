import { describe, expect, it } from "vitest";
import * as lib from "pdf-lib";
import { planPdf } from "../pdf";
import type { Sheet } from "../workbook";

const sheet = (name: string, n: number): Sheet => ({
  name,
  widths: [120, 300, 70],
  rows: [
    { cls: "hd", cells: [{ v: "Code" }, { v: "Course" }, { v: "Credits" }] },
    { cls: "tr", cells: [{ v: "Fall 2027" }, { v: null }, { v: 16, k: "num" }] },
    ...Array.from({ length: n }, (_, i) => ({ cells: [{ v: `CAS EC ${100 + i}`, k: "code" as const }, { v: "Introductory Microeconomic Analysis — a very long title that runs past its column’s width" }, { v: 4, k: "num" as const }] })),
  ],
});

describe("plan PDF", () => {
  it("writes every visible sheet across as many pages as it needs", async () => {
    const bytes = await planPdf(lib, [sheet("Schedule", 80), sheet("Requirements", 10), { ...sheet("Hidden", 5), hidden: true }], "Your BU plan", "Planned with BUPath");
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const doc = await lib.PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(2);
    expect(doc.getTitle()).toBe("Your BU plan");
  });
});
