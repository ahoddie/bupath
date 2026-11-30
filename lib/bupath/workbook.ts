/* One model drives both the in-app preview and the .xlsx file, so they always match.
   Statuses come from the engine's audit; the sheet keeps simple sums that Excel, Google Sheets and Numbers share. */
import { LAYER_LABEL, hubName, shortProgramName } from "./labels";
import {
  beforeBU, countsToward, graduationOf, historyStatus, historyStatusText, itemCredits, termAt, termLabel, viewTerms,
  type PlanState, type Setup, type Status,
} from "./model";
import type { AuditResult } from "./api";

export type Kind = "code" | "mu" | "num" | "tn" | "title" | "bar" | "status" | "text";
export type CellMark = Status | "review" | "alt";
export type Cell = { v: string | number | boolean | null; f?: string; k?: Kind; st?: CellMark; span?: number };
export type Row = { cls?: "hd" | "tr" | "dn" | "tot" | "ttl" | "gap"; cells: Cell[] };
export type Sheet = { name: string; widths: number[]; rows: Row[]; hidden?: boolean };
export type CourseFacts = { title?: string; hubUnits?: string[] };

const c = (v: Cell["v"], f?: string, k: Kind = "text", extra: Partial<Cell> = {}): Cell => ({ v, f, k, ...extra });
const blank = (): Cell => ({ v: null });

type NodeResult = AuditResult["sets"][number]["root"];
const NODE: Record<NodeResult["status"], { st: CellMark; text: string }> = {
  satisfied: { st: "done", text: "Done" },
  in_progress: { st: "prog", text: "In progress" },
  in_plan: { st: "plan", text: "In your plan" },
  missing: { st: "left", text: "Still needed" },
  unresolved: { st: "review", text: "Advisor review" },
  not_chosen: { st: "alt", text: "Other option" },
  info: { st: "alt", text: "Note" },
};
const SET_ORDER = ["major", "minor", "special", "college", "university"];

export function buildWorkbook(setup: Setup, plan: PlanState, info: { get: (code: string) => CourseFacts | undefined }, now = termAt(new Date())): Sheet[] {
  const audit = plan.audit;
  const GOAL = plan.requirements.totalCredits || 128;
  const counts = (code: string) => [...new Set(countsToward(audit, code).filter((x) => x.layer !== "hub").map((x) => shortProgramName(x.set)))].join(", ");
  const hubOf = (code: string) => (info.get(code)?.hubUnits ?? []).map(hubName).join(", ");

  /* Schedule: what is done, in progress and planned, term by term */
  const sched: Row[] = [{ cls: "hd", cells: ["Code", "Course", "Credits", "Counts toward", "BU Hub", "Status"].map((x) => c(x)) }];
  const section = (name: string, rows: Row[]) => {
    const tr = sched.length + 1, n = rows.length;
    const total = rows.reduce((a, r) => a + (typeof r.cells[2].v === "number" ? r.cells[2].v : 0), 0);
    sched.push({ cls: "tr", cells: [c(name, undefined, "tn"), blank(), c(total, n ? `=SUM(C${tr + 1}:C${tr + n})` : undefined, "num"), blank(), blank(), blank()] });
    sched.push(...rows);
  };
  const histRow = (e: Setup["history"][number]): Row => {
    const st = historyStatus(e);
    return { cls: st === "done" ? "dn" : undefined, cells: [c(e.code, undefined, "code"), c(e.title || info.get(e.code)?.title || ""), c(e.credits, undefined, "num"), c(counts(e.code) || "Elective"), c(hubOf(e.code), undefined, "mu"), c(historyStatusText(e, now), undefined, "status", { st })] };
  };
  const pre = beforeBU(setup);
  if (pre.length) section("Before BU", pre.map(histRow));
  for (const t of viewTerms(setup, plan)) {
    const rows = t.history.map(histRow);
    for (const it of t.plan?.items ?? []) {
      rows.push(it.code
        ? { cells: [c(it.code, undefined, "code"), c(info.get(it.code)?.title ?? ""), c(it.credits, undefined, "num"), c(counts(it.code) || "Elective"), c(hubOf(it.code), undefined, "mu"), c("Planned", undefined, "status", { st: "plan" })] }
        : { cells: [c("Open", undefined, "mu"), c(it.placeholder ?? "Open slot"), c(it.credits, undefined, "num"), c(it.for.map((f) => shortProgramName(audit?.sets.find((x) => x.setId === f.setId)?.name ?? f.setId)).join(", ")), blank(), c("Open", undefined, "status", { st: "left" })] });
    }
    if (rows.length) section(t.label, rows);
  }
  if (plan.rail.length) section("To place", plan.rail.map((it) => ({ cells: [c(it.code ?? "Open", undefined, it.code ? "code" : "mu"), c(it.code ? info.get(it.code)?.title ?? "" : it.placeholder ?? ""), c(it.credits, undefined, "num"), c(it.code ? counts(it.code) : ""), c(it.code ? hubOf(it.code) : "", undefined, "mu"), c("To place", undefined, "status", { st: "left" })] })));
  const last = sched.length;
  const doneCredits = setup.history.filter((e) => e.status === "completed").reduce((a, e) => a + e.credits, 0);
  const progCredits = setup.history.filter((e) => e.status === "in_progress").reduce((a, e) => a + e.credits, 0);
  const planCredits = itemCredits(plan.terms.flatMap((t) => t.items));
  const DR = last + 1;
  const sumIf = (text: string) => `SUMIFS(C2:C${last},F2:F${last},"${text}")`;
  sched.push({ cls: "tot", cells: [c("Credits taken", undefined, "tn"), blank(), c(doneCredits, `=${sumIf("Taken")}+${sumIf("* credit")}`, "num"), c(Math.min(1, doneCredits / GOAL), `=MIN(1,C${DR}/${GOAL})`, "bar", { span: 3 })] });
  sched.push({ cls: "tot", cells: [c("Credits in your plan", undefined, "tn"), blank(), c(planCredits, `=${sumIf("Planned")}+${sumIf("Open")}`, "num"), blank(), blank(), blank()] });

  /* Requirements: the engine's audit, one section per program, one row per requirement.
     "Still needed" reads in courses, and in credits only where a rule is counted in credits. */
  const req: Row[] = [{ cls: "hd", cells: ["Requirement", "Courses", "Still needed", "Status"].map((x) => c(x)) }];
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const left = (n: NodeResult) => n.status === "satisfied" ? "" : n.missingCourses ? plural(n.missingCourses, "course") : n.missingCredits ? plural(n.missingCredits, "credit") : "";
  /* Group rows leave courses to the rows under them; a row named for its course skips repeating it. */
  const squash = (t: string) => t.replace(/\s+/g, "").toUpperCase();
  const shownCourses = (n: NodeResult, depth: number) => {
    if (n.children?.length && depth < 3) return "";
    const label = squash(n.label);
    return n.appliedCourses.every((code) => label.includes(squash(code))) ? "" : n.appliedCourses.join(", ");
  };
  const walk = (n: NodeResult, depth: number) => {
    if (n.status === "not_chosen" || (n.status === "info" && n.type === "exclusion")) return;
    const s = NODE[n.status];
    if (depth > 0) req.push({ cells: [
      c(`${"   ".repeat(depth - 1)}${n.label}`),
      c(shownCourses(n, depth), undefined, "mu"),
      c(left(n), undefined, "mu"),
      c(s.text, undefined, "status", { st: s.st }),
    ] });
    if (depth < 3) for (const k of n.children ?? []) walk(k, depth + 1);
  };
  const sets = [...(audit?.sets ?? [])].filter((x) => x.layer !== "hub").sort((a, b) => SET_ORDER.indexOf(a.layer) - SET_ORDER.indexOf(b.layer));
  for (const set of sets) {
    const s = NODE[set.root.status];
    req.push({ cls: "tr", cells: [c(`${shortProgramName(set.name)} · ${LAYER_LABEL[set.layer] ?? set.layer}`, undefined, "tn"), blank(), c(left(set.root), undefined, "mu"), c(s.text, undefined, "status", { st: s.st })] });
    walk(set.root, 0);
  }

  /* BU Hub */
  const hub: Row[] = [{ cls: "hd", cells: ["Area", "Units", "Counted", "Courses", "Status"].map((x) => c(x)) }];
  const hubSet = audit?.sets.find((x) => x.layer === "hub");
  const hubWalk = (n: NodeResult, depth: number) => {
    if (n.status === "not_chosen" || (n.status === "info" && n.type === "exclusion")) return;
    const s = NODE[n.status];
    const leaf = !n.children?.length;
    if (depth > 0) hub.push({ cls: leaf ? undefined : "tr", cells: [c(n.label, undefined, leaf ? "text" : "tn"), c(leaf ? n.neededCourses || null : null, undefined, "num"), c(leaf ? n.appliedCourses.length || null : null, undefined, "num"), c(n.appliedCourses.join(", "), undefined, "mu"), c(s.text, undefined, "status", { st: s.st })] });
    for (const k of n.children ?? []) hubWalk(k, depth + 1);
  };
  if (hubSet) hubWalk(hubSet.root, 0);

  /* Summary */
  const programs = sets.filter((x) => x.layer === "major" || x.layer === "minor" || x.layer === "special").map((x) => shortProgramName(x.name)).join(", ");
  const grad = graduationOf(plan);
  const R = (i: number, label: string, v: number, goal: number, f?: string): Row => ({ cells: [c(label), c(v, f, "num"), c(goal, undefined, "num"), c(goal ? Math.min(1, v / goal) : 0, `=IF(C${i}=0,0,MIN(1,B${i}/C${i}))`, "bar")] });
  const summary: Row[] = [
    { cls: "ttl", cells: [c("BUPath plan", undefined, "title", { span: 4 })] },
    { cells: [c(`${programs}${grad ? ` · finishing ${termLabel(grad)}` : ""}`, undefined, "mu", { span: 4 })] },
    { cls: "gap", cells: [c(null, undefined, "text", { span: 4 })] },
    { cls: "hd", cells: ["Measure", "Credits", "Goal", "Progress"].map((x) => c(x)) },
    R(5, "Taken", doneCredits, GOAL, `=Schedule!C${DR}`),
    R(6, "Taken and in progress", doneCredits + progCredits, GOAL),
    R(7, "Taken, in progress and planned", doneCredits + progCredits + planCredits, GOAL),
    { cls: "gap", cells: [c(null, undefined, "text", { span: 4 })] },
    { cls: "hd", cells: ["Program", "Counted", "Still needed", "Status"].map((x) => c(x)) },
    ...sets.map((x): Row => ({ cells: [c(`${shortProgramName(x.name)} · ${LAYER_LABEL[x.layer] ?? x.layer}`), c(x.appliedCredits, undefined, "num"), c(x.missingCredits, undefined, "num"), c(NODE[x.status].text, undefined, "status", { st: NODE[x.status].st })] })),
    ...(hubSet ? [{ cells: [c("BU Hub"), c(null), c(null), c(NODE[hubSet.status].text, undefined, "status", { st: NODE[hubSet.status].st })] } as Row] : []),
  ];

  return [
    { name: "Summary", widths: [300, 100, 100, 220], rows: summary },
    { name: "Schedule", widths: [120, 300, 70, 220, 260, 120], rows: sched },
    { name: "Requirements", widths: [340, 300, 120, 140], rows: req },
    { name: "BU Hub", widths: [300, 60, 70, 280, 130], rows: hub },
  ];
}

/* ---------- .xlsx writer (ExcelJS is passed in so this file stays framework-free) ---------- */
type ExcelJSLike = typeof import("exceljs");

export async function workbookBytes(ExcelJS: ExcelJSLike, sheets: Sheet[]): Promise<ArrayBuffer> {
  const INK = "FF141311", INK2 = "FF575249", RULE = "FFD3CCBF", SAND = "FFF2EEE6", PAPER = "FFFBFAF7", RED = "FFCC0000";
  const SANS = "Source Sans 3", SERIF = "Source Serif 4";
  const thin = { style: "thin" as const, color: { argb: RULE } }, inkline = { style: "thin" as const, color: { argb: INK } };
  const wb = new ExcelJS.Workbook();
  wb.creator = "BUPath";
  for (const sh of sheets) {
    const ws = wb.addWorksheet(sh.name, { views: [{ showGridLines: false, state: "frozen", ySplit: sh.name === "Summary" ? 0 : 1 }], state: sh.hidden ? "hidden" : "visible" });
    sh.widths.forEach((w, i) => (ws.getColumn(i + 1).width = Math.round(w / 7)));
    sh.rows.forEach((row, ri) => {
      let col = 1;
      row.cells.forEach((cell) => {
        const x = ws.getCell(ri + 1, col);
        const value = cell.f ? { formula: cell.f.slice(1), result: cell.v as never } : cell.v;
        x.value = value as never;
        const fill = row.cls === "tr" ? SAND : row.cls === "dn" ? "FFF8F5EF" : PAPER;
        x.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
        x.border = { left: thin, right: thin, bottom: row.cls === "hd" ? inkline : thin, top: row.cls === "tr" || row.cls === "tot" ? inkline : thin };
        const bold = row.cls === "hd" || row.cls === "tot" || cell.k === "code";
        x.font = cell.k === "title" ? { name: SERIF, size: 20, color: { argb: INK } }
          : cell.k === "tn" ? { name: SERIF, size: 13, color: { argb: INK } }
          : { name: SANS, size: 11, bold, color: { argb: cell.k === "mu" ? INK2 : INK } };
        x.alignment = { vertical: "middle", horizontal: cell.k === "num" ? "right" : undefined };
        if (cell.k === "bar") x.numFmt = "0%";
        if (cell.span && cell.span > 1) { ws.mergeCells(ri + 1, col, ri + 1, col + cell.span - 1); col += cell.span; } else col += 1;
      });
      if (row.cls === "ttl") ws.getRow(ri + 1).height = 32;
    });
    const bars: string[] = [];
    sh.rows.forEach((row, ri) => { let col = 1; row.cells.forEach((cell) => { if (cell.k === "bar") bars.push(`${String.fromCharCode(64 + col)}${ri + 1}`); col += cell.span ?? 1; }); });
    bars.forEach((ref) => ws.addConditionalFormatting({ ref, rules: [{ type: "dataBar", priority: 1, cfvo: [{ type: "num", value: 0 }, { type: "num", value: 1 }], color: { argb: RED } } as never] }));
    if (sh.name === "Schedule") {
      const lastRow = sh.rows.length - 2;
      ws.addConditionalFormatting({ ref: `A2:F${lastRow}`, rules: [{ type: "expression", priority: 2, formulae: ['$F2="Taken"'], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFF8F5EF" } } } } as never] });
    }
  }
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

/** CSV of the Schedule sheet (values only). */
export function scheduleCsv(sheets: Sheet[]): string {
  const sh = sheets.find((x) => x.name === "Schedule")!;
  const esc = (v: Cell["v"]) => { const t = v === null ? "" : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  return sh.rows.map((r) => r.cells.map((c) => esc(c.k === "bar" ? "" : c.v)).join(",")).join("\n") + "\n";
}
