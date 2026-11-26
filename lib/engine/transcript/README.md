# Transcript reader

Turns a BU unofficial transcript into course-history lines the planner can use. It reads the PDF a
student downloads, the web version's HTML, or text pasted from either. Everything runs on the server,
in memory, with plain pattern matching (no AI). The input is never stored, and the result holds no
grades, GPA, names, BU IDs or birth dates.

```ts
import { readTranscript, matchCourseLines } from "@/lib/engine/transcript";

const result = await readTranscript(uploadBytesOrText); // PDF bytes, HTML or pasted text
const matched = matchCourseLines(result.lines, (key) => catalog.get(key.code)); // optional
```

## Input

| Input | How to pass it | How it is read |
| --- | --- | --- |
| PDF download | `Uint8Array`, or `{ kind: "pdf", bytes }` | `pdfjs-dist` text with positions. Reading order is rebuilt per page: rows are grouped by baseline, then the page is tried as two columns at each candidate gutter, and the reading with the most recognizable transcript text wins. Rows that cross the gutter (the centered title, page numbers) stay in place. Rotated text (the watermark) is dropped. |
| Web version | HTML string, or `{ kind: "html", html }` | Table cells become spaced fields and rows become lines. A `<br>` inside a cell is a wrapped title. Scripts and styles are dropped. |
| Pasted text | string, or `{ kind: "text", text }` | Already in reading order. Tabs and runs of spaces count as one separator. |

`readTranscript` detects the kind on its own: `%PDF-` bytes, then HTML tags, then plain text.
`parseTranscriptText`, `htmlToText` and `pdfToText` are exported for callers that already know the kind.

Options: `{ now?: Date }` decides whether a term with blank grades is `in_progress` (already started)
or `registered` (starts later). Term starts used: Spring Jan 15, Summer 1 May 15, Summer 2 Jul 1,
Fall Sep 1.

### Layout it expects

- **Header** (name, BU ID, birth date, date printed): everything before the first section heading is
  dropped. Labeled personal fields are also dropped anywhere else, since PDFs repeat them on each page.
- **Academic Program History**: dated entries (`09/02/2025  College of Arts & Sciences`) with a
  degree line, `Status: Active in Program` or `Status: Cancelled`, and `Major:` / `Minor:` lines
  (`Computer Science Major` works too). One entry can list several programs. A combined major such as
  "Computer Science and Economics" stays one program.
- **Transfer Credit**: `Transfer Credit from <institution>`, an optional term heading, then rows of
  title and credits. The other school's own course code stays in the title. A row that already names a
  BU equivalent (`... CASPS 101 General Psychology 4.00`) gets that code.
- **Test Credit**: rows of exam, subject, BU code, BU title, credits
  (`AP  Calculus BC  CASMA 123  Calculus I  4.00`).
- **Course record**: a term heading (`Fall 2025`, `Summer 1 2024`, `Summer II 2024`, `2025 Fall`), then
  rows of course, title, units, grade, grade points. Joined codes (`CASMA 225`) and spaced codes
  (`CAS MA 225`) both work. A line under a row with no numbers continues its title, and a
  `Special Topic:` line under a row replaces its title.
- **Skipped**: column headers, Term/Cum Totals and GPA rows, Dean's List and other honors or standing
  lines, the "unofficial" watermark, "End of Transcript", page numbers.

## Output

```ts
interface TranscriptResult {
  lines: CourseLine[];
  programs: ProgramSuggestion[];
  issues: TranscriptIssue[];
}

interface CourseLine {
  term: string | null;          // "Fall 2025"; null for test credit
  school: string | null;        // "CAS"; null for transfer rows with no BU code
  dept: string | null;          // "MA"
  number: string | null;        // "225", "1TR"
  title: string;                // special topic or joined wrapped title
  units: number;
  status: "completed" | "not_completed" | "in_progress" | "registered";
  source: "BU" | "AP" | "transfer";
  flags: CourseFlag[];
  institution?: string;         // transfer credit
  test?: { name: string; subject: string }; // test credit
}
```

**Status from the grade column.** The grade is read only to set `status`; it is never kept.

| Grade | Status |
| --- | --- |
| A through D-, P, CR, S | `completed` |
| F, W, WF, WP, WD, NP, NC, U, AU, NR, X | `not_completed` |
| I, IN, INC | `not_completed`, flag `incomplete` |
| blank | `in_progress`, or `registered` for a term that has not started |
| NG with 0 units | skipped (non-credit) |
| NG with credit | `in_progress`, flag `unknown-grade`, plus an issue |
| anything else | `not_completed`, flag `unknown-grade`, plus an issue |

Transfer and test credit is `completed`.

**Sources.** BU course rows are `BU`. AP test credit is `AP`. Transfer credit is `transfer`; credit from
other exams (IB, A-Level, CLEP...) is also `transfer`, with flag `non-ap-exam` and `test.name` set.

**Flags.**

- `special-topic`: the title comes from a Special Topic line.
- `generic-level-credit`: the number ends in `TR` (`CAS AH 1TR`), meaning level credit in a department
  rather than a named course.
- `no-bu-code`: transfer credit the student still needs to match to a BU course.
- `unknown-grade`, `incomplete`: see the status table.

**Programs.** `ProgramSuggestion { school, degree, kind: "major" | "minor" | "concentration" |
"specialization", name }`, taken from the latest dated entry whose status starts with "Active".
Cancelled and older entries are ignored. These are suggestions for the student to confirm.

**Issues.** `TranscriptIssue { kind: "unparsed" | "uncertain", section, text, reason }` lists lines
the reader could not place, or placed with a guess. `text` is redacted before it is returned: dates
become `[date]`, BU IDs become `[id]`, grade-like tokens are removed, and numbers are cut. A
course-code line keeps its first unit value and loses what follows it. Any other line is cut at its
first decimal number.

## Matching to the catalog

`matchCourseLines(lines, lookup)` adds `match` to each line. `lookup` gets
`{ school, dept, number, code: "CAS CS 111" }` and returns a catalog entry or `null`.

- `{ status: "matched", course }`
- `{ status: "unmatched", reason: "no-bu-code" | "generic-level-credit" | "not-in-catalog" }`

Lines with no BU code and `TR` credit are never looked up.

## Files

| File | Role |
| --- | --- |
| `index.ts` | `readTranscript`, input detection, public exports |
| `parse-text.ts` | the line parser, status rules, program suggestions, issue redaction |
| `patterns.ts` | every line pattern and grade set |
| `html.ts` | web version HTML to lines |
| `pdf.ts` | PDF text with positions, column rebuild |
| `match.ts` | catalog matching |
| `types.ts` | output types |
| `fixtures/` | invented transcripts: `sample-a` (double major, cancelled entry, transfer, AP/IB with TR codes, NG/P/W/F, special topics, wrapped titles, in-progress and registered terms, two PDF pages) and `sample-b` (combined major plus minor, cancelled entry, WF, web HTML version) |

Every name, ID, course and grade in the fixtures is made up. The fixture PDFs come from
`fixtures/build-pdf.ts`, which lays the text out in two columns with a repeated page header, a
diagonal watermark and page numbers, and draws the text in scrambled order. After editing a `.txt`
fixture, rebuild them with:

```bash
WRITE_PDF_FIXTURES=1 npx vitest run lib/engine/transcript/fixtures
```

A test fails if the committed PDFs fall out of date.

## Tests

```bash
npm test
```

The privacy tests check every fixture input (text, HTML, PDF) for its invented personal fields, grade
points and GPA values, and for grade keys. They also feed in messy lines to check issue redaction.

## Notes for wiring it up

- Reading a PDF imports `pdfjs-dist` (legacy build) on the server. If bundling breaks it inside a
  route handler or server action, add `serverExternalPackages: ["pdfjs-dist"]` to `next.config.ts`.
  It is not on Next's built-in list.
- The first PDF read in a process takes a few seconds while pdfjs loads; later reads are fast.
- The patterns were written from a redacted sample and the synthetic fixtures. If a real transcript
  prints something new, it lands in `issues` with a reason, and the fix is usually one pattern in
  `patterns.ts`.
