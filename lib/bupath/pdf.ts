/* The plan as a PDF: the same sheets the workbook preview and the .xlsx file use, laid out as tables on
   landscape letter pages. pdf-lib is passed in so it loads only when someone exports. */
import type { Cell, Sheet } from "./workbook";

type PdfLib = typeof import("pdf-lib");

const PAGE = { w: 792, h: 612, margin: 40 };
const INK = { r: 0.13, g: 0.11, b: 0.1 };
const MUTED = { r: 0.4, g: 0.36, b: 0.34 };
const BAND = { r: 0.94, g: 0.92, b: 0.89 };
const RULE = { r: 0.82, g: 0.79, b: 0.76 };

/** Standard PDF fonts cover Latin-1 and a few typographic marks; anything else becomes its closest plain form. */
const plain = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐‑‒−]/g, "-")
    .replace(/[^\x20-\x7e -ÿ–—…•·]/g, "");

const text = (cell: Cell | undefined) => {
  if (!cell || cell.v === null || cell.v === undefined) return "";
  if (typeof cell.v === "boolean") return cell.v ? "Yes" : "";
  return plain(String(cell.v));
};

export async function planPdf(lib: PdfLib, sheets: Sheet[], title: string, subtitle: string): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = lib;
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setCreator("BUPath");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const color = (c: { r: number; g: number; b: number }) => rgb(c.r, c.g, c.b);

  let page = doc.addPage([PAGE.w, PAGE.h]);
  let y = PAGE.h - PAGE.margin;
  const newPage = () => {
    page = doc.addPage([PAGE.w, PAGE.h]);
    y = PAGE.h - PAGE.margin;
  };
  const fit = (s: string, font: typeof regular, size: number, width: number) => {
    if (font.widthOfTextAtSize(s, size) <= width) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (font.widthOfTextAtSize(s.slice(0, mid) + "…", size) <= width) lo = mid;
      else hi = mid - 1;
    }
    return s.slice(0, lo).trimEnd() + "…";
  };

  page.drawText(plain(title), { x: PAGE.margin, y: y - 20, size: 22, font: regular, color: color(INK) });
  y -= 36;
  page.drawText(fit(plain(subtitle), regular, 10, PAGE.w - 2 * PAGE.margin), { x: PAGE.margin, y: y - 10, size: 10, font: regular, color: color(MUTED) });
  y -= 30;

  const width = PAGE.w - 2 * PAGE.margin;
  for (const sheet of sheets.filter((s) => !s.hidden)) {
    if (y < PAGE.margin + 80) newPage();
    page.drawText(plain(sheet.name), { x: PAGE.margin, y: y - 14, size: 15, font: regular, color: color(INK) });
    y -= 26;
    const total = sheet.widths.reduce((a, b) => a + b, 0);
    const cols = sheet.widths.map((w) => (w / total) * width);
    const header = sheet.rows.find((r) => r.cls === "hd");
    const drawRow = (row: Sheet["rows"][number]) => {
      const h = 16;
      if (y - h < PAGE.margin) {
        newPage();
        if (header && row !== header) drawRow(header);
      }
      const strong = row.cls === "hd" || row.cls === "tr" || row.cls === "tot" || row.cls === "ttl";
      if (row.cls === "tr" || row.cls === "ttl") page.drawRectangle({ x: PAGE.margin, y: y - h, width, height: h, color: color(BAND) });
      let x = PAGE.margin;
      let col = 0;
      for (const cell of row.cells) {
        const span = cell.span ?? 1;
        const w = cols.slice(col, col + span).reduce((a, b) => a + b, 0);
        const font = strong ? bold : regular;
        const size = 8.5;
        const s = fit(text(cell), font, size, w - 8);
        const right = cell.k === "num";
        const tx = right ? x + w - 4 - font.widthOfTextAtSize(s, size) : x + 4;
        if (s) page.drawText(s, { x: tx, y: y - h + 5, size, font, color: color(cell.k === "mu" ? MUTED : INK) });
        x += w;
        col += span;
      }
      page.drawLine({ start: { x: PAGE.margin, y: y - h }, end: { x: PAGE.margin + width, y: y - h }, thickness: 0.5, color: color(RULE) });
      y -= h;
    };
    for (const row of sheet.rows) {
      if (row.cls === "gap") { y -= 8; continue; }
      drawRow(row);
    }
    y -= 20;
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const label = `${i + 1} of ${pages.length}`;
    p.drawText(label, { x: PAGE.w - PAGE.margin - regular.widthOfTextAtSize(label, 8), y: PAGE.margin / 2, size: 8, font: regular, color: color(MUTED) });
  });
  return doc.save();
}
