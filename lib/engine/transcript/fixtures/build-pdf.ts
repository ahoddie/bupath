/**
 * Builds a synthetic two-column transcript PDF from a fixture's text, laid out like the BU unofficial
 * transcript: centered title, personal fields in two columns, body flowing down the left column then
 * the right, page breaks with a repeated header, a diagonal watermark and page numbers.
 *
 * Text is drawn in a scrambled order (row by row, right column first, cells right to left) so the
 * reader has to rebuild reading order from positions, not from the content stream.
 */
import { degrees, PDFDocument, StandardFonts, type PDFFont } from "pdf-lib";

export interface BuildPdfOptions {
  /** Body lines per column before moving to the next column or page. */
  linesPerColumn?: number;
}

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 36;
const COL_W = 255;
const COL_X = [MARGIN, PAGE_W - MARGIN - COL_W];
const SIZE = 7;
const LEAD = 10;
const BODY_TOP = 690;
const ROW_OFFSETS = [0, 42, 160, 186, 210];
const FIXED_DATE = new Date(Date.UTC(2026, 10, 20, 12, 0, 0));

interface Op {
  text: string;
  x: number;
  y: number;
  size: number;
  rotate?: number;
}

export async function buildTranscriptPdf(text: string, options: BuildPdfOptions = {}): Promise<Uint8Array> {
  const perColumn = options.linesPerColumn ?? 34;
  if (BODY_TOP - perColumn * LEAD < MARGIN + 20) throw new Error(`linesPerColumn ${perColumn} does not fit on a page`);
  const all = text.split("\n").map((l) => l.trimEnd());
  const bodyStart = all.findIndex((l) => l.trim() === "Academic Program History");
  const header = all.slice(0, bodyStart).filter((l) => l.trim());
  const body = all.slice(bodyStart);
  while (body.length && !body[body.length - 1].trim()) body.pop();

  const doc = await PDFDocument.create();
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  doc.setProducer("bupath fixture");
  doc.setCreator("bupath fixture");
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const titles = header.filter((l) => !l.includes(":"));
  const fields = header.filter((l) => l.includes(":"));

  // Split body into column-sized chunks, two columns per page.
  const columns: string[][] = [];
  for (let i = 0; i < body.length; i += perColumn) columns.push(body.slice(i, i + perColumn));
  const pageCount = Math.ceil(columns.length / 2);

  for (let p = 0; p < pageCount; p++) {
    const ops: Op[] = [];
    const centered = (s: string, y: number, size = SIZE + 3) =>
      ops.push({ text: s, x: (PAGE_W - font.widthOfTextAtSize(s, size)) / 2, y, size });

    // Title, then personal fields in pairs (left, right). Page 2+ repeats a shorter header.
    const pageTitles = p === 0 ? titles : titles.slice(-1);
    const pageFields = p === 0 ? fields : fields.slice(0, 2);
    let y = PAGE_H - MARGIN - 10;
    for (const t of pageTitles) {
      centered(t, y);
      y -= 14;
    }
    for (let i = 0; i < pageFields.length; i += 2) {
      ops.push({ text: pageFields[i], x: COL_X[0], y, size: SIZE + 1 });
      if (pageFields[i + 1]) ops.push({ text: pageFields[i + 1], x: COL_X[1], y, size: SIZE + 1 });
      y -= 11;
    }

    for (let c = 0; c < 2; c++) {
      const column = columns[p * 2 + c];
      if (!column) continue;
      let prevWasRow = false;
      column.forEach((line, i) => {
        const rowY = BODY_TOP - i * LEAD;
        if (!line.trim()) {
          prevWasRow = false;
          return;
        }
        const cells = line.trim().split(/\s{2,}/);
        const isRow = /^[A-Z]{5,6} \d/.test(cells[0]);
        if (isRow) {
          cells.forEach((cell, k) => ops.push({ text: cell, x: COL_X[c] + ROW_OFFSETS[k], y: rowY, size: SIZE }));
        } else if (cells.length === 1 && prevWasRow) {
          // Wrapped title or special topic: indented under the title column.
          ops.push({ text: cells[0], x: COL_X[c] + ROW_OFFSETS[1], y: rowY, size: SIZE });
        } else {
          let x = COL_X[c];
          for (const cell of cells) {
            ops.push({ text: cell, x, y: rowY, size: SIZE });
            x += width(font, cell) + 8;
          }
        }
        prevWasRow = isRow || (prevWasRow && cells.length === 1);
      });
    }

    centered(`Page ${p + 1} of ${pageCount}`, MARGIN, SIZE);
    ops.push({ text: "UNOFFICIAL", x: 170, y: 250, size: 64, rotate: 45 });

    for (const op of ops) {
      if (op.rotate) continue;
      const end = op.x + font.widthOfTextAtSize(op.text, op.size);
      const inLeft = op.x < COL_X[1];
      // Fixture text must fit its column, as on the real transcript; centered page text is exempt.
      if (op.size === SIZE && end > (inLeft ? COL_X[0] + COL_W : PAGE_W - MARGIN) && !op.text.startsWith("Page ")) {
        throw new Error(`fixture line overflows its column: ${op.text}`);
      }
    }

    const page = doc.addPage([PAGE_W, PAGE_H]);
    ops.sort((a, b) => b.y - a.y || b.x - a.x);
    for (const op of ops) {
      page.drawText(op.text, { x: op.x, y: op.y, size: op.size, font, rotate: op.rotate ? degrees(op.rotate) : undefined });
    }
  }

  return doc.save({ useObjectStreams: false });
}

function width(font: PDFFont, s: string): number {
  return font.widthOfTextAtSize(s, SIZE);
}
