/**
 * Writes the committed fixture PDFs from the text fixtures. Skipped unless asked for:
 *   WRITE_PDF_FIXTURES=1 npx vitest run lib/engine/transcript/fixtures
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "vitest";
import { buildTranscriptPdf } from "./build-pdf";

export const PDF_FIXTURES = ["sample-a", "sample-b"] as const;

it.runIf(process.env.WRITE_PDF_FIXTURES === "1")("writes fixture PDFs", async () => {
  for (const name of PDF_FIXTURES) {
    const text = readFileSync(join(__dirname, `${name}.txt`), "utf8");
    writeFileSync(join(__dirname, `${name}.pdf`), await buildTranscriptPdf(text));
  }
});
