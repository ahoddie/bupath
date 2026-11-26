import { htmlToText } from "./html";
import { parseTranscriptText } from "./parse-text";
import { pdfToText } from "./pdf";
import type { ParseOptions, TranscriptResult } from "./types";

export type TranscriptInput =
  | { kind: "pdf"; bytes: Uint8Array }
  | { kind: "html"; html: string }
  | { kind: "text"; text: string };

/** Guess the input kind: PDF magic bytes, then HTML tags, else plain pasted text. */
export function detectTranscriptInput(input: Uint8Array | string): TranscriptInput {
  if (typeof input !== "string") {
    const head = new TextDecoder("latin1").decode(input.subarray(0, 1024));
    if (head.includes("%PDF-")) return { kind: "pdf", bytes: input };
    input = new TextDecoder("utf-8").decode(input);
  }
  if (/<(?:html|body|table|tr|td|div|p)\b[^>]*>/i.test(input)) return { kind: "html", html: input };
  return { kind: "text", text: input };
}

/** Read a BU unofficial transcript in memory. Nothing is stored; grades and personal fields are not returned. */
export async function readTranscript(
  input: TranscriptInput | Uint8Array | string,
  options: ParseOptions = {},
): Promise<TranscriptResult> {
  const typed = typeof input === "string" || input instanceof Uint8Array ? detectTranscriptInput(input) : input;
  switch (typed.kind) {
    case "pdf":
      return parseTranscriptText(await pdfToText(typed.bytes), options);
    case "html":
      return parseTranscriptText(htmlToText(typed.html), options);
    case "text":
      return parseTranscriptText(typed.text, options);
  }
}

export { parseTranscriptText, parseTranscriptLines, redactLine } from "./parse-text";
export { htmlToText } from "./html";
export { extractPdfPages, pageToLines, pdfToText } from "./pdf";
export type { PositionedPage, PositionedText } from "./pdf";
export { courseKey, matchCourseLines } from "./match";
export type { CatalogLookup, CourseKey, LineMatch, MatchedCourseLine } from "./match";
export type * from "./types";
