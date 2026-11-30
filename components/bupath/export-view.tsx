"use client";

import { useMemo, useState } from "react";
import { Download, EyeOff, Laptop } from "lucide-react";
import { errorText } from "../../lib/bupath/api";
import { useCourseInfo } from "../../lib/bupath/courses";
import { plannedItems, type PlanState, type Setup } from "../../lib/bupath/model";
import { useApp } from "../../lib/bupath/store";
import { buildWorkbook, scheduleCsv, workbookBytes, type Cell, type Sheet } from "../../lib/bupath/workbook";
import { ErrorNote, Mark, SW } from "./ui";

const COLS = "ABCDEFGHIJ";

function save(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportView() {
  const { plan, setup } = useApp() as { plan: PlanState; setup: Setup };
  const codes = useMemo(() => [...new Set([...plannedItems(plan).map((x) => x.item.code), ...setup.history.map((e) => e.code)].filter((c): c is string => !!c))], [plan, setup]);
  const info = useCourseInfo(codes);
  const sheets = useMemo(() => buildWorkbook(setup, plan, info), [setup, plan, info]);
  const [format, setFormat] = useState<"xlsx" | "pdf" | "csv">("xlsx");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function exportFile() {
    setBusy(true);
    setError(null);
    try {
      if (format === "csv") { save("bupath-schedule.csv", scheduleCsv(sheets), "text/csv"); return; }
      if (format === "pdf") {
        const [lib, { planPdf }] = await Promise.all([import("pdf-lib"), import("../../lib/bupath/pdf")]);
        const day = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
        const bytes = await planPdf(lib, sheets, "Your BU plan", `Planned with BUPath on ${day}`);
        save("bupath-plan.pdf", bytes as BlobPart, "application/pdf");
        return;
      }
      const ExcelJS = (await import("exceljs")).default;
      const bytes = await workbookBytes(ExcelJS, sheets);
      save("bupath-plan.xlsx", bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    } catch (e) {
      setError(errorText(e));
    } finally { setBusy(false); }
  }

  return (
    <div className="page x-page">
      <div className="page-h"><h1 className="h1">Export</h1></div>
      <div className="x-grid">
        <Workbook sheets={sheets} />
        <div style={{ display: "grid", gap: 16 }}>
          <section className="xd" aria-labelledby="xh">
            <div className="xd-b">
              <h2 id="xh" className="h3">Export your plan</h2>
              <div>
                <span className="lbl">Sheets</span>
                <ul className="xs-g">
                  {sheets.filter((x) => !x.hidden).map((x) => <li key={x.name} className="xs"><Mark s="done" small />{x.name}</li>)}
                </ul>
              </div>
              <div>
                <span className="lbl" id="fmt">Format</span>
                <div className="row">
                  <div className="seg" role="group" aria-labelledby="fmt">
                    <button aria-pressed={format === "xlsx"} onClick={() => setFormat("xlsx")}>Excel</button>
                    <button aria-pressed={format === "pdf"} onClick={() => setFormat("pdf")}>PDF</button>
                    <button aria-pressed={format === "csv"} onClick={() => setFormat("csv")}>CSV</button>
                  </div>
                  <span className="sm mu">{format === "xlsx" ? "Open it in Excel, Numbers or Google Sheets" : format === "pdf" ? "Every sheet, ready to print or share" : "Schedule sheet, values only"}</span>
                </div>
              </div>
              {error && <ErrorNote onRetry={exportFile}>{error}</ErrorNote>}
            </div>
            <div className="xd-f">
              <button className="btn s pri" onClick={exportFile} disabled={busy}><Download strokeWidth={SW} />{busy ? "Building…" : format === "xlsx" ? "Export workbook" : format === "pdf" ? "Export PDF" : "Export CSV"}</button>
            </div>
          </section>
          <div className="priv">
            <Laptop strokeWidth={SW} />
            <div><span>Privacy built-in</span><span className="sm mu">Your transcript and plan are local to your browser. BUPath saves zero documents you upload.</span></div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Workbook({ sheets }: { sheets: Sheet[] }) {
  const [name, setName] = useState("Schedule");
  const [on, setOn] = useState<[number, number]>([0, 0]);
  const sheet = sheets.find((x) => x.name === name)!;
  const cellAt = (r: number, c: number): Cell | undefined => {
    let col = 0;
    for (const cell of sheet.rows[r]?.cells ?? []) { if (col === c) return cell; col += cell.span ?? 1; }
  };
  const sel = cellAt(...on);
  const fx = sel ? (sel.f ?? (sel.v === null ? "" : typeof sel.v === "boolean" ? String(sel.v).toUpperCase() : String(sel.v))) : "";

  return (
    <section className="wb" aria-label="Workbook preview">
      <div className="wb-top"><span className="wb-ref">{COLS[on[1]]}{on[0] + 1}</span><span className="wb-fxl">fx</span><span className="wb-fx">{fx}</span></div>
      <div className="wb-sheet">
        <table className="ss" style={{ width: 44 + sheet.widths.reduce((a, b) => a + b, 0) }}>
          <colgroup><col style={{ width: 44 }} />{sheet.widths.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
          <thead><tr><th className="corner" />{sheet.widths.map((_, i) => <th key={i}>{COLS[i]}</th>)}</tr></thead>
          <tbody>
            {sheet.rows.map((row, ri) => {
              let col = 0;
              return (
                <tr key={ri} className={row.cls}>
                  <th>{ri + 1}</th>
                  {row.cells.map((cell, ci) => {
                    const c0 = col; col += cell.span ?? 1;
                    const isOn = on[0] === ri && on[1] === c0;
                    const cls = [cell.k, isOn ? "on" : ""].filter(Boolean).join(" ");
                    return (
                      <td key={ci} colSpan={cell.span} className={cls} onClick={() => setOn([ri, c0])}>
                        <CellView cell={cell} />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="wb-tabs" role="tablist">
        {sheets.map((x) => (
          <button key={x.name} role="tab" className="wbt" aria-selected={x.name === name} onClick={() => { setName(x.name); setOn([0, 0]); }}>
            {x.hidden && <EyeOff strokeWidth={SW} aria-label="Hidden in the file" />}{x.name}
          </button>
        ))}
      </div>
    </section>
  );
}

function CellView({ cell }: { cell: Cell }) {
  if (cell.k === "bar") return <div className="cbar"><i style={{ width: `${Math.min(100, Number(cell.v) * 100)}%` }} /></div>;
  if (cell.k === "status") return <span className="stc"><Mark s={cell.st!} small />{String(cell.v)}</span>;
  if (typeof cell.v === "boolean") return <>{String(cell.v).toUpperCase()}</>;
  return <>{cell.v ?? ""}</>;
}
