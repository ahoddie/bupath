"use client";

import { useState } from "react";
import { Check, Lock, Search } from "lucide-react";
import { CATALOG, searchCatalog } from "../../lib/bupath/catalog";
import { courseOf, kindOf, plannedCodes, type PlanState, type Status } from "../../lib/bupath/plan";
import { useApp } from "../../lib/bupath/store";

export const SW = 1.75;

export const STATUS_TEXT: Record<Status | "lock", string> = {
  done: "Done", prog: "In progress", plan: "In your plan", left: "Left to place", lock: "Needs a course first",
};

export function Mark({ s, small }: { s: Status | "lock" | "alt"; small?: boolean }) {
  const cls = `mk ${s === "plan" ? "" : s}${small ? " s" : ""}`;
  const label = s === "alt" ? "Option" : STATUS_TEXT[s];
  return (
    <span className={cls} role="img" aria-label={label}>
      {s === "done" && <Check strokeWidth={2.5} />}
      {s === "lock" && <Lock strokeWidth={SW} />}
    </span>
  );
}

export function Slots({ slots }: { slots: Status[] }) {
  return (
    <span className="slots" aria-hidden="true">
      {slots.map((x, i) => <i key={i} className={`sl ${x === "plan" ? "" : "x-" + x}`} />)}
    </span>
  );
}

export function KindTag({ program, kind }: { program?: string; kind?: string }) {
  const plan = useApp().plan;
  const k = kind ?? (plan && program ? kindOf(plan, program) : undefined);
  return k ? <span className="kt">{k}</span> : null;
}

export function Bar({ value, total, mini }: { value: number; total: number; mini?: boolean }) {
  return (
    <div className={`bar${mini ? " mini" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={value}>
      <i style={{ width: `${total ? Math.min(100, (value / total) * 100) : 0}%` }} />
    </div>
  );
}

export function StackBar({ d, p, pl, goal }: { d: number; p: number; pl: number; goal: number }) {
  const w = (x: number) => `${Math.min(100, (x / goal) * 100)}%`;
  return (
    <div className="sbar" role="img" aria-label={`${d} credits done, ${p} in progress, ${pl} planned, of ${goal}`}>
      <i className="s-d" style={{ width: w(d) }} />
      <i className="s-p" style={{ width: w(p) }} />
      <i className="s-pl" style={{ width: w(Math.max(0, Math.min(pl, goal - d - p))) }} />
    </div>
  );
}

/** Search the catalog and pick a course. `area` narrows it to one BU Hub area. */
export function CoursePicker({ s, area, label, onPick, autoFocus }: { s: PlanState; area?: string; label: string; onPick: (code: string) => void; autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const inPlan = new Set(plannedCodes(s));
  const pool = Object.keys(CATALOG).filter((k) => !inPlan.has(k) && (!area || CATALOG[k].hub.includes(area)));
  const ready = (k: string) => { const p = CATALOG[k].prereq; return !p || inPlan.has(p) ? 0 : 1; };
  const hits = searchCatalog(q, pool).sort((a, b) => ready(a) - ready(b)).slice(0, 6);
  return (
    <div className="pick">
      <label className="pick-f">
        <Search strokeWidth={SW} aria-hidden="true" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Course code, title or BU Hub area" aria-label={label} autoFocus={autoFocus} />
      </label>
      <ul className="pick-l">
        {hits.map((k) => (
          <li key={k}>
            <button onClick={() => onPick(k)}>
              <span className="code">{k}</span><span className="ttl">{courseOf(s, k)?.title}</span><span className="cr">{CATALOG[k].credits}</span>
            </button>
          </li>
        ))}
        {!hits.length && <li className="sm mu pick-e">Try another code or title</li>}
      </ul>
    </div>
  );
}
