/* One model drives both the in-app preview and the .xlsx file, so they always match.
   Formulas use only functions that Excel, Google Sheets and Numbers share. */
import { CATALOG, CREDITS_TO_GRADUATE, HUB } from "./catalog";
import { courseOf, isFreeElective, isOpen, openArea, plannedCodes, programsIn, programsOf, type PlanState, type Status } from "./plan";

export type Kind = "code" | "mu" | "num" | "tn" | "title" | "check" | "bar" | "status" | "text";
export type Cell = { v: string | number | boolean | null; f?: string; k?: Kind; st?: Status; span?: number; max?: number; key?: string };
export type Row = { cls?: "hd" | "tr" | "dn" | "tot" | "ttl" | "gap"; cells: Cell[] };
export type Sheet = { name: string; widths: number[]; rows: Row[]; hidden?: boolean };

const c = (v: Cell["v"], f?: string, k: Kind = "text", extra: Partial<Cell> = {}): Cell => ({ v, f, k, ...extra });
const blank = (): Cell => ({ v: null });

export function buildWorkbook(s: PlanState): Sheet[] {
  const PROGRAMS = programsIn(s), TERMS = s.terms, GRADUATION = s.graduation;
  const co = (k: string) => courseOf(s, k) ?? { title: k, credits: 0, hub: [] as string[] };
  const DONE = new Set(s.done);
  const inPlan = new Set(plannedCodes(s));
  const terms = TERMS.map((t) => ({ name: t.name, rows: s.rows[t.name] ?? [] }));
  let last = 1;
  terms.forEach((t) => (last += 1 + t.rows.length));
  const DR = last + 1;
  const A_ = `Schedule!$A$2:$A$${last}`, C_ = `Schedule!$C$2:$C$${last}`, D_ = `Schedule!$D$2:$D$${last}`, F_ = `Schedule!$F$2:$F$${last}`;
  const scheduleCodes = terms.flatMap((t) => t.rows).filter((k) => !isOpen(k));
  const isDone = (k: string) => scheduleCodes.includes(k) && DONE.has(k);
  const inSchedule = (k: string) => scheduleCodes.includes(k);

  /* Lookup: one row per course x requirement or Hub area */
  const pairs: [string, string, string, string][] = [];
  PROGRAMS.forEach((P) => P.items.forEach((it) => it.options.forEach((o) => pairs.push([o, "Requirement", P.name, it.name]))));
  HUB.forEach(([g, areas]) => areas.forEach(([a]) => [...new Set([...Object.keys(CATALOG), ...Object.keys(s.custom)])].forEach((k) => { if (co(k).hub.includes(a)) pairs.push([k, "Hub", g, a]); })));
  const LK = pairs.length + 1;
  const [LB, LC, LD, LE, LF] = ["B", "C", "D", "E", "F"].map((x) => `Lookup!$${x}$2:$${x}$${LK}`);
  let hubLast = 1;
  HUB.forEach(([, as]) => (hubLast += as.length));

  const sumCredits = (filter?: string) => scheduleCodes.filter((k) => isDone(k) && (!filter || programsOf(s, k).includes(filter))).reduce((a, k) => a + co(k).credits, 0);
  const done = sumCredits();

  /* Schedule */
  const sched: Row[] = [{ cls: "hd", cells: ["Code", "Course", "Credits", "Counts toward", "BU Hub", "Done"].map((x) => c(x)) }];
  terms.forEach((t) => {
    const tr = sched.length + 1, n = t.rows.length;
    sched.push({ cls: "tr", cells: [c(t.name, undefined, "tn"), blank(), c(t.rows.reduce((a, k) => a + (isOpen(k) ? 4 : co(k).credits), 0), n ? `=SUM(C${tr + 1}:C${tr + n})` : undefined, "num"), blank(), blank(), blank()] });
    t.rows.forEach((k) => {
      if (isOpen(k)) {
        sched.push({ cells: [c(isFreeElective(k) ? "Open" : "BU Hub", undefined, "mu"), c(openArea(k)), c(4, undefined, "num"), blank(), blank(), blank()] });
      } else {
        const cc = co(k), on = isDone(k);
        sched.push({ cls: on ? "dn" : undefined, cells: [c(k, undefined, "code"), c(cc.title), c(cc.credits, undefined, "num"), c(programsOf(s, k).join(", ") || "Elective"), c(cc.hub.join(", "), undefined, "mu"), c(on, undefined, "check", { key: k })] });
      }
    });
  });
  sched.push({ cls: "tot", cells: [c("Credits done", undefined, "tn"), blank(), c(done, `=SUMIFS(C2:C${last},F2:F${last},TRUE)`, "num"), c(Math.min(1, done / CREDITS_TO_GRADUATE), `=MIN(1,C${DR}/${CREDITS_TO_GRADUATE})`, "bar", { span: 3 })] });
  sched.push({ cls: "tot", cells: [c("Credits left", undefined, "tn"), blank(), c(Math.max(0, CREDITS_TO_GRADUATE - done), `=MAX(0,${CREDITS_TO_GRADUATE}-C${DR})`, "num"), blank(), blank(), blank()] });

  /* Requirements */
  const req: Row[] = [{ cls: "hd", cells: ["Program", "Requirement", "Rule", "Courses", "Need", "Done", "Planned", "Status"].map((x) => c(x)) }];
  PROGRAMS.forEach((P) => P.items.forEach((it) => {
    const i = req.length + 1;
    const dn = Math.min(it.need, it.options.filter(isDone).length), pl = Math.min(it.need, it.options.filter(inSchedule).length);
    const st: Status = dn >= it.need ? "done" : pl >= it.need ? "plan" : "left";
    req.push({ cells: [
      c(P.name), c(it.name), c(it.rule, undefined, "mu"), c(it.options.map((o) => o.replace("CAS ", "")).join(", "), undefined, "mu"), c(it.need, undefined, "num"),
      c(dn, `=MIN(E${i},COUNTIFS(${LB},"Requirement",${LC},A${i},${LD},B${i},${LE},TRUE))`, "num"),
      c(pl, `=MIN(E${i},COUNTIFS(${LB},"Requirement",${LC},A${i},${LD},B${i},${LF},TRUE))`, "num"),
      c(st === "done" ? "Done" : st === "plan" ? "In your plan" : `${it.need - pl} left`, `=IF(F${i}>=E${i},"Done",IF(G${i}>=E${i},"In your plan",(E${i}-G${i})&" left"))`, "status", { st }),
    ] });
  }));

  /* BU Hub */
  const hub: Row[] = [{ cls: "hd", cells: ["Group", "Area", "Units", "Courses", "Done", "Status"].map((x) => c(x)) }];
  let hubDone = 0;
  HUB.forEach(([g, areas]) => areas.forEach(([a, n], j) => {
    const i = hub.length + 1;
    const sup = [...inPlan].filter((k) => co(k).hub.includes(a) && inSchedule(k));
    const dn = Math.min(n, sup.filter(isDone).length);
    hubDone += dn;
    const st: Status = dn >= n ? "done" : sup.length >= n ? "plan" : "left";
    hub.push({ cells: [
      c(j ? null : g, undefined, "mu"), c(a), c(n, undefined, "num"), c(sup.map((k) => k.replace("CAS ", "")).join(", "), undefined, "mu"),
      c(dn, `=MIN(C${i},COUNTIFS(${LB},"Hub",${LD},B${i},${LE},TRUE))`, "num"),
      c(st === "done" ? "Done" : st === "plan" ? "In your plan" : "Left", `=IF(E${i}>=C${i},"Done",IF(COUNTIFS(${LB},"Hub",${LD},B${i},${LF},TRUE)>=C${i},"In your plan","Left"))`, "status", { st }),
    ] });
  }));

  /* Lookup */
  const look: Row[] = [{ cls: "hd", cells: ["Code", "Kind", "Group", "Name", "Done", "Planned"].map((x) => c(x)) }];
  pairs.forEach(([k, kind, g, n]) => {
    const i = look.length + 1;
    look.push({ cells: [c(k, undefined, "code"), c(kind, undefined, "mu"), c(g), c(n), c(isDone(k), `=COUNTIFS(${A_},A${i},${F_},TRUE)>0`), c(inSchedule(k), `=COUNTIF(${A_},A${i})>0`)] });
  });

  /* Summary */
  const opens = terms.reduce((a, t) => a + t.rows.filter(isOpen).length, 0);
  const left = scheduleCodes.filter((k) => !isDone(k)).length + opens;
  const majors = PROGRAMS.map((p) => `${p.name} ${p.kind.toLowerCase()}`).join(", ");
  const first = TERMS.find((t) => !t.pre)?.name;
  const R = (i: number, label: string, v: number, goal: number, f: string): Row => ({ cells: [c(label), c(v, f, "num"), c(goal, undefined, "num"), c(Math.min(1, v / goal), `=MIN(1,B${i}/C${i})`, "bar")] });
  const summary: Row[] = [
    { cls: "ttl", cells: [c("BUPath plan", undefined, "title", { span: 4 })] },
    { cells: [c(`${majors} · ${first} to ${GRADUATION}`, undefined, "mu", { span: 4 })] },
    { cls: "gap", cells: [c(null, undefined, "text", { span: 4 })] },
    { cls: "hd", cells: ["Measure", "Done", "Goal", "Progress"].map((x) => c(x)) },
    R(5, "Credits", done, CREDITS_TO_GRADUATE, `=Schedule!C${DR}`),
    ...PROGRAMS.map((P, j) => R(6 + j, `${P.name} ${P.kind.toLowerCase()} credits`, sumCredits(P.name), P.items.reduce((x, it) => x + it.need * 4, 0), `=SUMIFS(${C_},${D_},"*${P.name}*",${F_},TRUE)`)),
    R(6 + PROGRAMS.length, "BU Hub units", hubDone, 26, `=SUM('BU Hub'!E2:E${hubLast})`),
    { cells: [c("Courses left"), c(left, `=COUNTIF(${F_},FALSE)+COUNTIF(${A_},"BU Hub")+COUNTIF(${A_},"Open")`, "num"), blank(), blank()] },
    { cells: [c("Expected graduation"), c(GRADUATION, undefined, "num"), blank(), blank()] },
  ];

  return [
    { name: "Summary", widths: [260, 100, 100, 300], rows: summary },
    { name: "Schedule", widths: [120, 300, 80, 200, 260, 70], rows: sched },
    { name: "Requirements", widths: [160, 140, 210, 250, 60, 60, 70, 140], rows: req },
    { name: "BU Hub", widths: [260, 240, 70, 220, 70, 140], rows: hub },
    { name: "Lookup", widths: [110, 110, 200, 260, 70, 80], rows: look, hidden: true },
  ];
}

/* ---------- .xlsx writer (ExcelJS is passed in so this file stays framework-free) ---------- */
type ExcelJSLike = typeof import("exceljs");

export async function workbookBytes(ExcelJS: ExcelJSLike, sheets: Sheet[], opts: { dropdowns?: boolean } = {}): Promise<ArrayBuffer> {
  const dropdowns = opts.dropdowns ?? true;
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
        x.alignment = { vertical: "middle", horizontal: cell.k === "num" ? "right" : cell.k === "check" ? "center" : undefined };
        if (cell.k === "bar") x.numFmt = "0%";
        if (cell.k === "check" && dropdowns) x.dataValidation = { type: "list", allowBlank: true, formulae: ['"TRUE,FALSE"'] };
        if (cell.span && cell.span > 1) { ws.mergeCells(ri + 1, col, ri + 1, col + cell.span - 1); col += cell.span; } else col += 1;
      });
      if (row.cls === "ttl") ws.getRow(ri + 1).height = 32;
    });
    const bars: string[] = [];
    sh.rows.forEach((row, ri) => { let col = 1; row.cells.forEach((cell) => { if (cell.k === "bar") bars.push(`${String.fromCharCode(64 + col)}${ri + 1}`); col += cell.span ?? 1; }); });
    bars.forEach((ref) => ws.addConditionalFormatting({ ref, rules: [{ type: "dataBar", priority: 1, cfvo: [{ type: "num", value: 0 }, { type: "num", value: 1 }], color: { argb: RED } } as never] }));
    if (sh.name === "Schedule") {
      const lastRow = sh.rows.length - 2;
      ws.addConditionalFormatting({ ref: `A2:F${lastRow}`, rules: [{ type: "expression", priority: 2, formulae: ["$F2=TRUE"], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFF8F5EF" } } } } as never] });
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
