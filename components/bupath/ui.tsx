"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Check, CircleHelp, Info, LoaderCircle, Lock, OctagonAlert, RotateCcw, Search, TriangleAlert, X } from "lucide-react";
import { useCourseSearch } from "../../lib/bupath/courses";
import { hubName } from "../../lib/bupath/labels";
import type { Severity, Status } from "../../lib/bupath/model";

export const SW = 1.75;

export type MarkKind = Status | "lock" | "alt" | "review";

export const STATUS_TEXT: Record<MarkKind, string> = {
  done: "Done", prog: "In progress", plan: "In your plan", left: "Still needed", miss: "Not completed",
  lock: "Needs a course first", alt: "Option", review: "Needs an advisor’s review",
};

export function Mark({ s, small, label }: { s: MarkKind; small?: boolean; label?: string }) {
  const cls = `mk ${s === "plan" ? "" : s}${small ? " s" : ""}`;
  return (
    <span className={cls} role="img" aria-label={label ?? STATUS_TEXT[s]}>
      {s === "done" && <Check strokeWidth={2.5} />}
      {s === "lock" && <Lock strokeWidth={SW} />}
      {s === "miss" && <X strokeWidth={2} />}
      {s === "review" && <CircleHelp strokeWidth={SW} />}
    </span>
  );
}

const SEV_TEXT: Record<Severity, string> = { error: "Needs a change", warning: "Worth a look", info: "Good to know" };

/** Each severity has its own shape: octagon, triangle, circle. */
export function IssueMark({ severity, small }: { severity: Severity; small?: boolean }) {
  const Icon = severity === "error" ? OctagonAlert : severity === "warning" ? TriangleAlert : Info;
  return <Icon className={`im ${severity}${small ? " s" : ""}`} strokeWidth={SW} role="img" aria-label={SEV_TEXT[severity]} />;
}

export function IssueList({ issues, max }: { issues: { severity: Severity; reason: string; code: string; href?: string | null }[]; max?: number }) {
  const [all, setAll] = useState(false);
  if (!issues.length) return null;
  const shown = all || !max ? issues : issues.slice(0, max);
  return (
    <ul className="iss">
      {shown.map((i, k) => (
        <li key={i.code + k} className={i.severity}>{i.href
          ? <Link className="iss-a" href={i.href}><IssueMark severity={i.severity} small /><span>{i.reason}</span><ArrowRight className="iss-go" strokeWidth={SW} aria-hidden="true" /></Link>
          : <><IssueMark severity={i.severity} small /><span>{i.reason}</span></>}</li>
      ))}
      {max && issues.length > max && (
        <li><button type="button" className="btn s q" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${issues.length}`}</button></li>
      )}
    </ul>
  );
}

export function Loading({ children, inline }: { children: React.ReactNode; inline?: boolean }) {
  return (
    <div className={`ld${inline ? " in" : ""}`} role="status" aria-live="polite">
      <LoaderCircle className="spin" strokeWidth={SW} aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

export function ErrorNote({ children, onRetry }: { children: React.ReactNode; onRetry?: () => void }) {
  return (
    <div className="errn" role="alert">
      <OctagonAlert strokeWidth={SW} aria-hidden="true" />
      <span>{children}</span>
      {onRetry && <button type="button" className="btn s" onClick={onRetry}><RotateCcw strokeWidth={SW} />Try again</button>}
    </div>
  );
}

export function KindTag({ kind }: { kind?: string | null }) {
  return kind ? <span className="kt">{kind}</span> : null;
}

export function HubTags({ units }: { units: string[] }) {
  if (!units.length) return null;
  return <div className="row" style={{ gap: 6 }}>{units.map((h) => <span key={h} className="tag hub" title={hubName(h)}>{hubName(h)}</span>)}</div>;
}

const hubKey = (t: string) => t.toLowerCase().replace(/[‘’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Every BU Hub area a course carries, with the ones it fills in this plan first.
    `counted` holds the plan's Hub requirement labels for the course; null when the course sits outside the plan. */
export function HubUnits({ units, counted }: { units: string[]; counted: string[] | null }) {
  if (!units.length) return null;
  if (!counted) return <HubTags units={units} />;
  const filled = new Set(counted.flatMap((l) => l.split(/\s+or\s+|,\s*/i)).map(hubKey));
  const rows = units.map((u) => ({ u, name: hubName(u), on: filled.has(hubKey(hubName(u))) })).sort((a, b) => Number(b.on) - Number(a.on));
  return (
    <ul className="hub-u">
      {rows.map((r) => (
        <li key={r.u} className={r.on ? "on" : undefined}>
          <span className={r.on ? "tag hub" : "mu"}>{r.name}</span>
          <span className="sm mu">{r.on ? "Counts for you" : "Filled by another course"}</span>
        </li>
      ))}
    </ul>
  );
}

export function Bar({ value, total, mini, label }: { value: number; total: number; mini?: boolean; label?: string }) {
  return (
    <div className={`bar${mini ? " mini" : ""}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(value, total)}>
      <i style={{ width: `${total ? Math.min(100, (value / total) * 100) : 0}%` }} />
    </div>
  );
}

export function StackBar({ d, p, pl, goal }: { d: number; p: number; pl: number; goal: number }) {
  const w = (x: number) => `${Math.max(0, Math.min(100, (x / goal) * 100))}%`;
  return (
    <div className="sbar" role="img" aria-label={`${d} credits done, ${p} in progress, ${pl} planned, of ${goal}`}>
      <i className="s-d" style={{ width: w(d) }} />
      <i className="s-p" style={{ width: w(Math.min(p, goal - d)) }} />
      <i className="s-pl" style={{ width: w(Math.max(0, Math.min(pl, goal - d - p))) }} />
    </div>
  );
}

/** A title with the words a search matched marked. */
export function MatchedText({ text, ranges }: { text: string; ranges?: [number, number][] }) {
  if (!ranges?.length) return <>{text}</>;
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (a < at || b <= a) continue;
    if (a > at) out.push(text.slice(at, a));
    out.push(<mark key={a}>{text.slice(a, b)}</mark>);
    at = b;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/** Search the BU catalog and pick a course. `hub` narrows it to one BU Hub unit; `only` to a list of codes, shown before any typing. */
export function CoursePicker({ label, onPick, autoFocus, hub, only, skip }: {
  label: string; onPick: (c: { code: string; title: string; credits: number }) => void; autoFocus?: boolean; hub?: string; only?: readonly string[]; skip?: Set<string>;
}) {
  const [q, setQ] = useState("");
  const r = useCourseSearch(q, { hub, only: only ? [...only] : undefined, limit: 100 });
  const hits = r.courses.filter((c) => !skip?.has(c.code));
  const searching = q.trim().length > 0 || !!hub || !!only;
  return (
    <div className="pick">
      <label className="pick-f">
        <Search strokeWidth={SW} aria-hidden="true" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={hub ? `Search ${hubName(hub)} courses` : "Course code, title or topic"} aria-label={label} autoFocus={autoFocus} autoComplete="off" />
        {r.loading && <LoaderCircle className="spin" strokeWidth={SW} aria-label="Searching" />}
      </label>
      {r.error && <ErrorNote onRetry={r.retry}>{r.error}</ErrorNote>}
      {searching && !r.error && (hits.length > 0 || !r.loading) && (
        <ul className="pick-l">
          {hits.map((c) => (
            <li key={c.code}>
              <button type="button" onClick={() => { onPick(c); setQ(""); }}>
                <span className="code">{c.code}</span><span className="ttl" title={c.title}><MatchedText text={c.title} ranges={c.titleMatches} /></span><span className="cr">{c.credits}</span>
              </button>
            </li>
          ))}
          {!hits.length && !r.loading && <li className="sm mu pick-e">Try another code or title to find it</li>}
        </ul>
      )}
    </div>
  );
}
