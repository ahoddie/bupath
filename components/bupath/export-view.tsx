"use client";

import { useMemo, useState } from "react";
import { Check, Download, EyeOff, Laptop } from "lucide-react";
import { toggleDone, usePlan } from "../../lib/bupath/store";
import { buildWorkbook, scheduleCsv, workbookBytes, type Cell, type Sheet } from "../../lib/bupath/workbook";
import { Mark, SW } from "./ui";

const COLS = "ABCDEFGHIJ";

function save(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportView() {
  const s = usePlan();
  const sheets = useMemo(() => buildWorkbook(s), [s]);
  const [format, setFormat] = useState<"xlsx" | "csv">("xlsx");
  const [dropdowns, setDropdowns] = useState(true);
  const [busy, setBusy] = useState(false);

  async function exportFile() {
    setBusy(true);
    try {
      if (format === "csv") { save("bupath-schedule.csv", scheduleCsv(sheets), "text/csv"); return; }
      const ExcelJS = (await import("exceljs")).default;
      const bytes = await workbookBytes(ExcelJS, sheets, { dropdowns });
      save("bupath-plan.xlsx", bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    } finally { setBusy(false); }
  }

  return (
    <div className="page">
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
                    <button aria-pressed={format === "csv"} onClick={() => setFormat("csv")}>CSV</button>
                  </div>
                  <span className="sm mu">{format === "xlsx" ? "Opens in Excel, Numbers and Google Sheets" : "Schedule sheet, values only"}</span>
                </div>
              </div>
              {format === "xlsx" && (
                <div className="row">
                  <button className="swt" role="switch" aria-checked={dropdowns} aria-labelledby="ddl" onClick={() => setDropdowns(!dropdowns)} />
                  <span id="ddl">TRUE / FALSE picker in the Done column</span>
                </div>
              )}
            </div>
            <div className="xd-f">
              <span className="sm mu row" style={{ gap: 6 }}><Laptop strokeWidth={SW} width={15} height={15} />Made and saved on this computer</span>
              <button className="btn s pri" onClick={exportFile} disabled={busy}><Download strokeWidth={SW} />{busy ? "Building…" : format === "xlsx" ? "Export workbook" : "Export CSV"}</button>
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
  if (cell.k === "check") {
    const v = !!cell.v;
    return (
      <button className="sck" role="checkbox" aria-checked={v} aria-label={`Done: ${cell.key}`} onClick={(e) => { e.stopPropagation(); toggleDone(cell.key!); }}>
        <Check strokeWidth={2.5} />
      </button>
    );
  }
  if (cell.k === "bar") return <div className="cbar"><i style={{ width: `${Math.min(100, Number(cell.v) * 100)}%` }} /></div>;
  if (cell.k === "status") return <span className="stc"><Mark s={cell.st!} small />{String(cell.v)}</span>;
  if (typeof cell.v === "boolean") return <>{String(cell.v).toUpperCase()}</>;
  return <>{cell.v ?? ""}</>;
}
