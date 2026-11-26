import { isRecognizedLine, toLines } from "./parse-text";

/** One piece of text on a PDF page, in PDF user-space units (origin bottom-left). */
export interface PositionedText {
  str: string;
  x: number;
  y: number;
  width: number;
  /** Font size, from the text matrix. */
  size: number;
}

export interface PositionedPage {
  width: number;
  items: PositionedText[];
}

/**
 * Read text with positions from PDF bytes using pdfjs-dist, entirely in memory.
 * Rotated text (the diagonal "unofficial" watermark) is left out.
 */
export async function extractPdfPages(bytes: Uint8Array): Promise<PositionedPage[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // pdfjs may detach the buffer it is given, so hand it a copy.
  const data = new Uint8Array(bytes);
  const task = pdfjs.getDocument({ data, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    const pages: PositionedPage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: PositionedText[] = [];
      for (const item of content.items) {
        if (!("str" in item) || item.str.trim() === "") continue;
        const [a, b, c, d, e, f] = item.transform as number[];
        if (Math.abs(b) > 1e-3 || Math.abs(c) > 1e-3) continue; // rotated: watermark
        items.push({ str: item.str, x: e, y: f, width: item.width, size: Math.abs(d) || Math.abs(a) || 10 });
      }
      pages.push({ width: viewport.width, items });
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

interface Row {
  y: number;
  items: PositionedText[];
}

/** Group items into visual rows by baseline, top to bottom. */
function groupRows(items: PositionedText[]): Row[] {
  const sorted = [...items].sort((p, q) => q.y - p.y || p.x - q.x);
  const rows: Row[] = [];
  for (const item of sorted) {
    const row = rows[rows.length - 1];
    const tolerance = Math.max(1.5, item.size * 0.4);
    if (row && Math.abs(row.y - item.y) <= tolerance) row.items.push(item);
    else rows.push({ y: item.y, items: [item] });
  }
  return rows;
}

function joinItems(items: PositionedText[]): string {
  const sorted = [...items].sort((p, q) => p.x - q.x);
  let text = "";
  let end = -Infinity;
  for (const item of sorted) {
    const gap = item.x - end;
    text += text && gap > item.size * 0.15 ? ` ${item.str}` : item.str;
    end = Math.max(end, item.x + item.width);
  }
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Candidate gutters: the middle of each nearly empty vertical strip in the central part of the page.
 * A strip may be crossed by a few full-width rows (title, centered page number); gaps between a
 * table's own cells also show up here, so each candidate is tried and scored by the caller.
 */
function gutterCandidates(page: PositionedPage, rows: number): number[] {
  const bin = 2;
  const bins = Math.ceil(page.width / bin) + 1;
  const counts = new Array<number>(bins).fill(0);
  for (const item of page.items) {
    const from = Math.max(0, Math.floor(item.x / bin));
    const to = Math.min(bins - 1, Math.floor((item.x + item.width) / bin));
    for (let i = from; i <= to; i++) counts[i]++;
  }
  const lo = Math.floor((page.width * 0.25) / bin);
  const hi = Math.ceil((page.width * 0.75) / bin);
  const limit = Math.max(4, Math.ceil(rows * 0.2));
  const out: number[] = [];
  for (let i = lo; i <= hi; i++) {
    if (counts[i] > limit) continue;
    let j = i;
    while (j + 1 <= hi && counts[j + 1] <= limit) j++;
    if ((j - i + 1) * bin >= 6) {
      // Try points across the whole strip: a wide sparse strip can hold both the real gutter and a
      // gap between one column's own cells, and the scoring step tells them apart.
      for (let k = i + 1; k < j; k += 2) out.push((k + 0.5) * bin);
    }
    i = j;
  }
  return out;
}

/**
 * Reading order for a two-column page: rows that cross the gutter (titles, centered footers) are read
 * in place; between them, the left column is read top to bottom, then the right column.
 */
function readColumns(rows: Row[], gutter: number): string[] {
  const out: string[] = [];
  let left: string[] = [];
  let right: string[] = [];
  const flush = () => {
    out.push(...left, ...right);
    left = [];
    right = [];
  };
  for (const row of rows) {
    if (row.items.some((it) => it.x < gutter && it.x + it.width > gutter)) {
      flush();
      out.push(joinItems(row.items));
      continue;
    }
    const l = row.items.filter((it) => it.x + it.width <= gutter);
    const r = row.items.filter((it) => it.x >= gutter);
    if (l.length) left.push(joinItems(l));
    if (r.length) right.push(joinItems(r));
  }
  flush();
  return out;
}

/**
 * How much of a reading is recognizable transcript text, in characters. Cutting a row at the wrong
 * place loses the cells that fall away, and gluing two columns' rows together loses both lines.
 */
function score(lines: string[]): number {
  return lines.reduce((n, line) => n + (isRecognizedLine(line) ? line.length : 0), 0);
}

/**
 * Rebuild reading order for one page. A two-column reading is used only when it yields more
 * recognizable transcript lines than reading straight across, so single-column tables with wide
 * gaps between their own columns are left alone.
 */
export function pageToLines(page: PositionedPage): string[] {
  const rows = groupRows(page.items);
  let best = rows.map((row) => joinItems(row.items));
  let bestScore = score(toLines(best.join("\n")));
  let bestDistance = Infinity;
  for (const gutter of gutterCandidates(page, rows.length)) {
    const left = page.items.filter((it) => it.x + it.width <= gutter).length;
    const right = page.items.filter((it) => it.x >= gutter).length;
    if (left < page.items.length * 0.15 || right < page.items.length * 0.15) continue;
    const lines = readColumns(rows, gutter);
    const s = score(toLines(lines.join("\n")));
    const distance = Math.abs(gutter - page.width / 2);
    // The best-scoring reading wins; between equal two-column readings, the gutter nearer the middle.
    // Ties go to the column reading: on a single-column page a wrong split only ever loses text.
    if (s > bestScore || (s === bestScore && distance < bestDistance)) {
      best = lines;
      bestScore = s;
      bestDistance = distance;
    }
  }
  return best;
}

export function pagesToText(pages: PositionedPage[]): string {
  return pages.map((page) => pageToLines(page).join("\n")).join("\n");
}

export async function pdfToText(bytes: Uint8Array): Promise<string> {
  return pagesToText(await extractPdfPages(bytes));
}
