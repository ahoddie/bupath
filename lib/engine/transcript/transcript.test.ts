import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildTranscriptPdf } from "./fixtures/build-pdf";
import {
  detectTranscriptInput,
  htmlToText,
  matchCourseLines,
  pageToLines,
  parseTranscriptText,
  readTranscript,
  redactLine,
  type CourseLine,
  type PositionedPage,
  type TranscriptResult,
} from "./index";

const FIXTURES = join(__dirname, "fixtures");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const fixtureBytes = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));

/** Fixed "today": Fall 2026 is under way, Spring 2027 has not started. */
const now = new Date(2026, 10, 25);
const PDF_TIMEOUT = 60_000;

const code = (l: CourseLine) => [l.school, l.dept, l.number].join(" ");
const find = (r: TranscriptResult, c: string, term?: string) =>
  r.lines.filter((l) => code(l) === c && (term === undefined || l.term === term));

describe("sample A (text)", () => {
  const result = parseTranscriptText(fixture("sample-a.txt"), { now });

  it("reads every line with nothing left over", () => {
    expect(result.issues).toEqual([]);
    expect(result.lines).toHaveLength(19);
  });

  it("splits joined course codes into school, department and number", () => {
    const [cs111] = find(result, "CAS CS 111");
    expect(cs111).toMatchObject({ term: "Fall 2023", school: "CAS", dept: "CS", number: "111", units: 4, source: "BU" });
  });

  it("sets status from the grade column", () => {
    expect(find(result, "CAS CS 111")[0].status).toBe("completed"); // A
    expect(find(result, "CAS PH 100")[0].status).toBe("completed"); // P
    expect(find(result, "CAS EC 102")[0].status).toBe("not_completed"); // F
    expect(find(result, "CAS MA 124", "Spring 2024")[0].status).toBe("not_completed"); // W
    expect(find(result, "CAS MA 124", "Summer 1 2024")[0].status).toBe("completed"); // retake
  });

  it("skips non-credit NG rows", () => {
    expect(find(result, "CAS GE 100")).toEqual([]);
  });

  it("tells in-progress terms from future registered terms", () => {
    expect(result.lines.filter((l) => l.term === "Fall 2026").map((l) => l.status)).toEqual([
      "in_progress",
      "in_progress",
      "in_progress",
    ]);
    expect(result.lines.filter((l) => l.term === "Spring 2027").map((l) => l.status)).toEqual([
      "registered",
      "registered",
    ]);
  });

  it("uses Special Topic lines as the title", () => {
    expect(find(result, "CAS WR 120")[0]).toMatchObject({ title: "Cities in Fiction and Film", flags: ["special-topic"] });
    expect(find(result, "CAS CS 391")[0]).toMatchObject({ title: "Building Accessible Software", flags: ["special-topic"] });
  });

  it("joins wrapped titles", () => {
    expect(find(result, "CAS EC 101", "Fall 2023")[0].title).toBe("Introductory Microeconomic Analysis");
    expect(find(result, "CAS CS 330")[0].title).toBe("Intro to Analysis of Algorithms");
  });

  it("reads transfer credit with its institution and no BU code", () => {
    const transfer = result.lines.filter((l) => l.source === "transfer" && !l.test);
    expect(transfer).toEqual([
      {
        term: "Fall 2022",
        school: null,
        dept: null,
        number: null,
        title: "PSY 101 General Psychology",
        units: 4,
        status: "completed",
        source: "transfer",
        flags: ["no-bu-code"],
        institution: "Sampleton Community College",
      },
      expect.objectContaining({ title: "HIS 110 World Civilizations Before 1500", units: 3 }),
    ]);
  });

  it("reads test credit with the BU equivalent and flags TR level credit", () => {
    const ap = result.lines.filter((l) => l.source === "AP");
    expect(ap.map(code)).toEqual(["CAS MA 123", "CAS AH 1TR", "CAS PS 101"]);
    expect(ap[0]).toMatchObject({ term: null, title: "Calculus I", status: "completed", test: { name: "AP", subject: "Calculus BC" } });
    expect(ap[1].flags).toEqual(["generic-level-credit"]);
    const ib = find(result, "CAS EN 1TR")[0];
    expect(ib).toMatchObject({ source: "transfer", test: { name: "IB" }, flags: ["generic-level-credit", "non-ap-exam"] });
  });

  it("suggests the programs of the latest active entry, both majors", () => {
    expect(result.programs).toEqual([
      { school: "College of Arts & Sciences", degree: "Bachelor of Arts", kind: "major", name: "Computer Science" },
      { school: "College of Arts & Sciences", degree: "Bachelor of Arts", kind: "major", name: "Mathematics" },
    ]);
  });
});

describe("sample B (text and web HTML)", () => {
  const text = parseTranscriptText(fixture("sample-b.txt"), { now });

  it("gives the same result from the web HTML as from pasted text", async () => {
    expect(await readTranscript({ kind: "html", html: fixture("sample-b.html") }, { now })).toEqual(text);
  });

  it("keeps a combined major as one program and skips the cancelled entry", () => {
    expect(text.programs).toEqual([
      { school: "College of Arts & Sciences", degree: "Bachelor of Arts", kind: "major", name: "Computer Science and Economics" },
      { school: "College of Arts & Sciences", degree: "Bachelor of Arts", kind: "minor", name: "Data Science" },
    ]);
  });

  it("reads other schools and WF", () => {
    expect(find(text, "QST SM 131")[0].status).toBe("completed");
    expect(find(text, "CDS DS 110")[0].status).toBe("completed");
    expect(find(text, "CAS EC 201")[0]).toMatchObject({ status: "not_completed", title: "Intermediate Microeconomics" });
    expect(find(text, "CAS CS 1TR")[0]).toMatchObject({ source: "AP", flags: ["generic-level-credit"] });
    expect(text.issues).toEqual([]);
  });

  it("turns HTML into lines, dropping scripts and styles", () => {
    const lines = htmlToText(fixture("sample-b.html"));
    expect(lines).not.toContain("window.__fixture");
    expect(lines).toContain("Dean's List");
    expect(lines).toMatch(/CASEC 201\s+Intermediate Microeconomics\s+4\.00\s+WF/);
  });
});

describe("PDF", () => {
  it(
    "reads the two-column fixture PDFs the same as their text",
    async () => {
      for (const name of ["sample-a", "sample-b"]) {
        const fromPdf = await readTranscript(fixtureBytes(`${name}.pdf`), { now });
        expect(fromPdf).toEqual(parseTranscriptText(fixture(`${name}.txt`), { now }));
      }
    },
    PDF_TIMEOUT,
  );

  it(
    "handles other column lengths and page breaks",
    async () => {
      for (const name of ["sample-a", "sample-b"]) {
        const text = fixture(`${name}.txt`);
        const expected = parseTranscriptText(text, { now });
        for (const linesPerColumn of [6, 12, 21, 45, 60]) {
          const pdf = await buildTranscriptPdf(text, { linesPerColumn });
          expect(await readTranscript({ kind: "pdf", bytes: pdf }, { now }), `${name} at ${linesPerColumn}`).toEqual(expected);
        }
      }
    },
    PDF_TIMEOUT,
  );

  it("committed fixture PDFs are up to date with the text fixtures", async () => {
    for (const name of ["sample-a", "sample-b"]) {
      const built = await buildTranscriptPdf(fixture(`${name}.txt`));
      expect(Buffer.from(built).equals(Buffer.from(fixtureBytes(`${name}.pdf`)))).toBe(true);
    }
  });

  const item = (str: string, x: number, y: number) => ({ str, x, y, width: str.length * 3.5, size: 7 });

  it("reads a two-column page left column first", () => {
    const page: PositionedPage = {
      width: 612,
      items: [
        item("Fall 2023", 321, 700),
        item("Spring 2023", 36, 700),
        item("CASCS 112", 321, 690),
        item("Intro to CS 2", 363, 690),
        item("4.00", 481, 690),
        item("CASCS 111", 36, 690),
        item("Intro to CS 1", 78, 690),
        item("4.00", 196, 690),
      ],
    };
    expect(pageToLines(page)).toEqual(["Spring 2023", "CASCS 111 Intro to CS 1 4.00", "Fall 2023", "CASCS 112 Intro to CS 2 4.00"]);
  });

  it("leaves a single-column table with wide cell gaps alone", () => {
    const page: PositionedPage = {
      width: 612,
      items: [
        item("Fall 2023", 36, 700),
        item("CASCS 111", 36, 690),
        item("Intro to CS 1", 90, 690),
        item("4.00", 400, 690),
        item("CASMA 123", 36, 680),
        item("Calculus I", 90, 680),
        item("4.00", 400, 680),
      ],
    };
    expect(pageToLines(page)).toEqual(["Fall 2023", "CASCS 111 Intro to CS 1 4.00", "CASMA 123 Calculus I 4.00"]);
  });
});

describe("privacy", () => {
  const PERSONAL = [
    "Riley", "Fixturestudent", "U99990001", "02/29/2004", "11/20/2026",
    "Morgan", "Placeholder", "U99990002", "07/04/2005", "11/21/2026",
  ];
  // Grade points and GPAs printed in the fixtures.
  const NUMBERS = ["16.000", "13.200", "14.800", "12.000", "9.200", "44.000", "3.667", "2.800", "3.600", "3.617", "42.800"];
  const GRADE_KEYS = /"(?:grade|grades|gpa|points|gradePoints|name_?full|birth\w*|buId|studentId)"\s*:/i;

  const inputs: Array<[string, () => Promise<TranscriptResult>]> = [
    ["sample-a.txt", async () => parseTranscriptText(fixture("sample-a.txt"), { now })],
    ["sample-a.pdf", async () => readTranscript(fixtureBytes("sample-a.pdf"), { now })],
    ["sample-b.txt", async () => parseTranscriptText(fixture("sample-b.txt"), { now })],
    ["sample-b.html", async () => readTranscript(fixture("sample-b.html"), { now })],
    ["sample-b.pdf", async () => readTranscript(fixtureBytes("sample-b.pdf"), { now })],
  ];

  it.each(inputs)(
    "%s output carries no grades, grade points or personal fields",
    async (_name, run) => {
      const json = JSON.stringify(await run());
      for (const s of [...PERSONAL, ...NUMBERS]) expect(json).not.toContain(s);
      expect(json).not.toMatch(GRADE_KEYS);
      // Each course line has exactly the documented fields.
      for (const line of (await run()).lines) {
        for (const key of Object.keys(line)) {
          expect(["term", "school", "dept", "number", "title", "units", "status", "source", "flags", "institution", "test"]).toContain(key);
        }
      }
    },
    PDF_TIMEOUT,
  );

  it("redacts grades, dates and IDs from lines it reports as issues", () => {
    const messy = [
      "Name: Avery Madeup",
      "Academic Program History",
      "03/03/2025 Mystery line for U99990003",
      "Beginning of Undergraduate Record",
      "CASCS 999 Unknown Grade Course 4.00 Q 12.000",
      "CASCS 998 Pending Grade Course 4.00 NG 0.000",
      "CASCS 997 No Units Course B+",
      "Fall 2025",
      "Something odd 12.345 A-",
    ].join("\n");
    const result = parseTranscriptText(messy, { now });
    const json = JSON.stringify(result);
    expect(json).not.toMatch(/Avery|Madeup|U99990003|03\/03\/2025|12\.000|12\.345|"Q"|B\+|A-/);
    expect(result.issues.map((i) => [i.kind, i.text, i.reason])).toEqual([
      ["uncertain", "[date] Mystery line for [id]", "program history line not recognized"],
      ["uncertain", "CASCS 999 Unknown Grade Course 4.00 …", "grade column not recognized"],
      ["uncertain", "CASCS 999 Unknown Grade Course 4.00 …", "course row before any term heading"],
      ["uncertain", "CASCS 998 Pending Grade Course 4.00 …", "no grade (NG) on a course with credit"],
      ["uncertain", "CASCS 998 Pending Grade Course 4.00 …", "course row before any term heading"],
      ["unparsed", "CASCS 997 No Units Course …", "course row without a units value"],
      ["unparsed", "Something odd …", "line not recognized"],
    ]);
    expect(result.lines.map((l) => [code(l), l.status, l.flags])).toEqual([
      ["CAS CS 999", "not_completed", ["unknown-grade"]],
      ["CAS CS 998", "in_progress", ["unknown-grade"]],
    ]);
  });

  it("redactLine cuts after the first units value", () => {
    expect(redactLine("CASCS 111 Intro 4.00 A 16.000")).toBe("CASCS 111 Intro 4.00 …");
    expect(redactLine("CASCS 111 Intro 4.00")).toBe("CASCS 111 Intro 4.00");
    expect(redactLine("Printed 11/20/2026 for U12345678")).toBe("Printed [date] for [id]");
    expect(redactLine("A- 14.800")).toBe("…");
    expect(redactLine("WF")).toBe("…");
    expect(redactLine("Term GPA 3.667 B+")).toBe("Term GPA …");
  });
});

describe("edge cases", () => {
  it("reads year-first and roman-numeral summer term headings, and incompletes", () => {
    const r = parseTranscriptText(
      ["Undergraduate Record", "2024 Fall", "CASCS 111 Intro 4.00 IN", "Summer II 2025", "CAS MA 123 Calculus I 4.00 B 12.000"].join("\n"),
      { now },
    );
    expect(r.lines.map((l) => [l.term, code(l), l.status, l.flags])).toEqual([
      ["Fall 2024", "CAS CS 111", "not_completed", ["incomplete"]],
      ["Summer 2 2025", "CAS MA 123", "completed", []],
    ]);
  });

  it("reads a paste that starts at a term heading", () => {
    const r = parseTranscriptText("Fall 2025\nCASCS 111 Intro 4.00 A 16.000", { now });
    expect(r.lines).toHaveLength(1);
    expect(r.issues).toEqual([]);
  });

  it("reads a transfer row that names its BU equivalent", () => {
    const r = parseTranscriptText(
      ["Transfer Credit", "Institution: Example State University", "PSYCH 101 Intro Psych CASPS 101 General Psychology 4.00 T"].join("\n"),
      { now },
    );
    expect(r.lines[0]).toMatchObject({ school: "CAS", dept: "PS", number: "101", title: "General Psychology", source: "transfer", institution: "Example State University", flags: [] });
  });

  it("detects input kinds", () => {
    expect(detectTranscriptInput(fixtureBytes("sample-a.pdf")).kind).toBe("pdf");
    expect(detectTranscriptInput(fixture("sample-b.html")).kind).toBe("html");
    expect(detectTranscriptInput(fixture("sample-b.txt")).kind).toBe("text");
    expect(detectTranscriptInput(new TextEncoder().encode("Fall 2025")).kind).toBe("text");
  });
});

describe("catalog matching", () => {
  it("marks lines matched or unmatched with a reason", () => {
    const result = parseTranscriptText(fixture("sample-a.txt"), { now });
    const catalog = new Map([
      ["CAS CS 111", { title: "Introduction to Computer Science 1" }],
      ["CAS MA 123", { title: "Calculus I" }],
    ]);
    const matched = matchCourseLines(result.lines, (key) => catalog.get(key.code));
    const byCode = (c: string) => matched.find((l) => code(l) === c)!;
    expect(byCode("CAS CS 111").match).toEqual({ status: "matched", course: { title: "Introduction to Computer Science 1" } });
    expect(byCode("CAS MA 123").match.status).toBe("matched");
    expect(byCode("CAS AH 1TR").match).toEqual({ status: "unmatched", reason: "generic-level-credit" });
    expect(byCode("CAS MA 242").match).toEqual({ status: "unmatched", reason: "not-in-catalog" });
    expect(matched.find((l) => l.source === "transfer" && !l.test)!.match).toEqual({ status: "unmatched", reason: "no-bu-code" });
  });
});
