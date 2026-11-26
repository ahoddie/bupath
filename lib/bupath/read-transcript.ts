/* Reads a BU unofficial transcript in this browser and turns it into the setup's course list.
   The file stays on this computer: pdf.js reads it in memory and only the course lines are kept. */
import { readTranscript, type CourseLine } from "../engine/transcript";
import { CATALOG, PRE, PROGRAMS } from "./catalog";
import type { Entry } from "./generate";

export type ReadResult = { entries: Entry[]; majors: string[]; minors: string[]; skipped: number };

let workerReady = false;
async function setBrowserWorker() {
  if (workerReady) return;
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
  workerReady = true;
}

/** "Summer 1 2024" and "Summer II 2024" are one summer in the plan. */
const termName = (t: string) => (/^Summer\b/.test(t) ? `Summer ${t.match(/(\d{4})$/)?.[1] ?? ""}` : t);

function toEntry(line: CourseLine, i: number): Entry | null {
  if (line.status === "not_completed") return null;
  const code = line.school && line.dept && line.number ? `${line.school} ${line.dept} ${line.number}` : `Transfer ${i + 1}`;
  const known = CATALOG[code];
  const pre = line.source !== "BU" || !line.term;
  return {
    code,
    title: line.flags.includes("special-topic") ? line.title : known?.title ?? line.title,
    credits: known?.credits ?? line.units,
    term: pre ? PRE : termName(line.term!),
  };
}

const programId = (name: string, kind: "Major" | "Minor") =>
  PROGRAMS.find((p) => p.kind === kind && p.name.toLowerCase() === name.replace(/\s+(major|minor)$/i, "").trim().toLowerCase())?.id;

export async function readTranscriptFile(file: File, now = new Date()): Promise<ReadResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isPdf = new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-");
  if (isPdf) await setBrowserWorker();
  const result = await readTranscript(isPdf ? { kind: "pdf", bytes } : bytes, { now });

  /* A course taken twice keeps its latest attempt. */
  const byCode = new Map<string, Entry>();
  let skipped = 0;
  result.lines.forEach((line, i) => {
    const e = toEntry(line, i);
    if (!e) { skipped++; return; }
    byCode.delete(e.code);
    byCode.set(e.code, e);
  });

  const ids = (kind: "major" | "minor") =>
    [...new Set(result.programs.filter((p) => p.kind === kind).map((p) => programId(p.name, kind === "major" ? "Major" : "Minor")).filter((x): x is string => !!x))];

  return { entries: [...byCode.values()], majors: ids("major"), minors: ids("minor"), skipped };
}
