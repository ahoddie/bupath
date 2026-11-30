"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import Link from "next/link";
import { ArrowRightLeft, ChevronDown, CircleMinus, Download, ExternalLink, Link2, Plane, Plus, RefreshCw, Search, TriangleAlert, X } from "lucide-react";
import { useCourseInfo } from "../../lib/bupath/courses";
import { api } from "../../lib/bupath/api";
import { useAsync } from "../../lib/bupath/use-async";
import { LAYER_LABEL, hubName, shortProgramName } from "../../lib/bupath/labels";
import {
  addCourse, addOpenSlot, coursesLinkFor, addTerm, advisorSlots, beforeBU, countsToward, historyCode, courseIssues, findItem, graduationOf, historyCredits, historyStatus, historyStatusText,
  itemCredits, moveItem, pct, toEnginePlan, toStudent, programsCounting, removeItem, requirementLabel, setConfirmed, setName, termAt, termIssues, termLabel, viewTerms, worst, yearSpan, yearsBefore,
  type HistoryEntry, type PlanState, type Setup, type UiItem, type ViewTerm, type Where,
} from "../../lib/bupath/model";
import { setPlan, useApp, useCheck } from "../../lib/bupath/store";
import type { Issue } from "../../lib/bupath/api";
import type { Strm } from "../../lib/engine/types";
import type { Severity } from "../../lib/engine/validate";
import { Checkbox } from "./fields";
import { GradCap } from "./logo";
import { Bar, CoursePicker, ErrorNote, HubUnits, IssueList, IssueMark, KindTag, Loading, Mark, STATUS_TEXT, SW, StackBar } from "./ui";

type Drag = { id: string; from: Where; x: number; y: number; ox: number; oy: number; w: number; h: number; to?: Where };
const RAIL = "rail";

/** Course rows in a term: major, then minor, then college and BU Hub, then electives and open slots. */
function groupOf(plan: PlanState, it: UiItem): number {
  if (!it.code) return 4;
  const layers = it.for.map((f) => plan.requirements.sources.find((s) => s.setId === f.setId)?.layer);
  if (layers.includes("major")) return 0;
  if (layers.includes("minor") || layers.includes("special")) return 1;
  if (layers.length) return 2;
  return 3;
}
const sortItems = (plan: PlanState, items: UiItem[]) => [...items].sort((a, b) => groupOf(plan, a) - groupOf(plan, b) || (a.code ?? "~").localeCompare(b.code ?? "~"));

export function PlanView() {
  const { plan, setup } = useApp() as { plan: PlanState; setup: Setup };
  const check = useCheck();
  const now = termAt(new Date());
  const [sel, setSel] = useState<string | null>(null);
  const [focus, setFocus] = useState<Severity | null>(null);
  /* On a narrow screen the details sit below every term: picking a course brings them into view, closing them goes back to the course. */
  const railRef = useRef<HTMLElement>(null);
  const narrowScroll = (): ScrollBehavior | null =>
    !window.matchMedia("(max-width: 960px)").matches ? null : window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  useEffect(() => {
    const behavior = sel ? narrowScroll() : null;
    if (behavior) railRef.current?.scrollIntoView({ behavior, block: "start" });
  }, [sel]);
  const closeDetail = () => {
    const behavior = narrowScroll(), id = sel;
    setSel(null);
    if (behavior && id) document.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior, block: "center" });
  };
  const [hl, setHl] = useState("");
  const [preOpen, setPreOpen] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [adding, setAdding] = useState<Strm | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const dropRect = useRef<{ id: string; left: number; top: number } | null>(null);
  const main = useRef<HTMLDivElement>(null);

  const terms = useMemo(() => viewTerms(setup, plan), [setup, plan]);
  const codes = useMemo(() => [
    ...plan.terms.flatMap((t) => t.items.map((i) => i.code)), ...plan.rail.map((i) => i.code), ...setup.history.map((e) => e.code),
  ], [plan, setup]);
  const info = useCourseInfo(codes);
  const highlights = useMemo(() => {
    const sets = plan.requirements.sources.filter((s) => s.layer === "major" || s.layer === "minor" || s.layer === "special");
    return [...sets.map((s) => ({ id: s.setId, label: shortProgramName(s.name), kind: LAYER_LABEL[s.layer] })), ...plan.requirements.sources.filter((s) => s.layer === "hub").map((s) => ({ id: s.setId, label: "BU Hub", kind: "" }))];
  }, [plan.requirements]);

  useLayoutEffect(() => {
    const d = dropRect.current;
    if (!d) return;
    dropRect.current = null;
    const el = main.current?.ownerDocument.querySelector<HTMLElement>(`[data-id="${CSS.escape(d.id)}"]`);
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const b = el.getBoundingClientRect();
    el.animate([{ transform: `translate(${d.left - b.left}px,${d.top - b.top}px)` }, { transform: "none" }], { duration: 280, easing: "cubic-bezier(.16,1,.3,1)" });
  }, [plan]);

  const tracedItem = (it: UiItem) => !!hl && (it.for.some((f) => f.setId === hl) || (!!it.code && countsToward(plan.audit, it.code).some((c) => c.setId === hl)));
  const tracedCode = (code: string) => !!hl && countsToward(plan.audit, code).some((c) => c.setId === hl);

  /** How far a press may wander and still count as a tap, in CSS pixels. */
  const TAP_SLOP = 8;
  /* A mouse drags after a small move. A finger taps to open, swipes to scroll, and holds to pick a course up. */
  function onRowDown(e: RPointerEvent<HTMLElement>, id: string, from: Where) {
    if (e.button !== 0) return;
    const touch = e.pointerType !== "mouse";
    const row = e.currentTarget, r = row.getBoundingClientRect(), sx = e.clientX, sy = e.clientY;
    let started = false, armed = !touch, x = sx, y = sy;
    const hold = touch ? window.setTimeout(() => { armed = true; navigator.vibrate?.(10); place(x, y); }, 350) : 0;
    const stopScroll = (ev: TouchEvent) => { if (armed) ev.preventDefault(); };
    const place = (px: number, py: number) => {
      if (!started) { started = true; document.body.classList.add("dragging"); }
      const el = document.elementFromPoint(px, py);
      const term = el?.closest<HTMLElement>("[data-term]");
      const to = term && term.dataset.drop !== "no" ? (term.dataset.term as Where) : undefined;
      const d = { id, from, x: px, y: py, ox: sx - r.left, oy: sy - r.top, w: r.width, h: r.height, to };
      dragRef.current = d;
      setDrag(d);
    };
    // one drag update per frame, however fast the pointer reports
    let frame = 0;
    const move = (ev: PointerEvent) => {
      x = ev.clientX; y = ev.clientY;
      const far = Math.hypot(x - sx, y - sy);
      if (!armed) { if (far > TAP_SLOP) end(); return; } // a swipe before the hold: let the page scroll
      if (!started && far < TAP_SLOP) return;
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; place(x, y); });
    };
    const end = () => {
      clearTimeout(hold);
      cancelAnimationFrame(frame);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", end);
      removeEventListener("touchmove", stopScroll);
      document.body.classList.remove("dragging");
      dragRef.current = null;
      setDrag(null);
    };
    const up = (ev: PointerEvent) => {
      const d = dragRef.current;
      // a press that ends where it began is a tap, even after a slow press picked the course up
      const tap = !started || (Math.hypot(ev.clientX - sx, ev.clientY - sy) < TAP_SLOP && (!d?.to || d.to === d.from));
      end();
      if (tap) { setSel((cur) => (cur === id ? null : id)); return; }
      if (d?.to && d.to !== d.from) {
        dropRect.current = { id, left: d.x - d.ox, top: d.y - d.oy };
        setPlan((st) => moveItem(st, id, d.to!));
      }
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", end);
    if (touch) addEventListener("touchmove", stopScroll, { passive: false });
  }

  const titleOf = (it: UiItem) => (it.code ? info.get(it.code)?.title ?? "" : it.placeholder ?? "Open slot");
  const codeText = (it: UiItem) => (it.code ? it.code : /advisor/i.test(it.placeholder ?? "") ? "To confirm" : /^Placeholder:/.test(it.placeholder ?? "") ? "Placeholder" : "Open");

  function itemRow(it: UiItem, where: Where) {
    const issues = it.code ? courseIssues(plan.issues, it.code, where === RAIL ? undefined : where) : [];
    const w = worst(issues);
    const shared = it.code ? programsCounting(plan.audit, it.code).length > 1 : false;
    const lifted = drag?.id === it.id;
    const low = it.probability != null && it.probability < 0.5;
    return (
      <div
        key={it.id}
        data-id={it.id}
        role="button"
        tabIndex={0}
        aria-pressed={sel === it.id}
        className={`crow${it.code ? "" : " opn"}${sel === it.id ? " sel" : ""}${tracedItem(it) ? " traced" : ""}${lifted ? " lifted" : ""}${w ? " has-" + w : ""}`}
        onPointerDown={(e) => onRowDown(e, it.id, where)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSel(sel === it.id ? null : it.id); } }}
      >
        <span className="trace" />
        <Mark s={it.code ? "plan" : "left"} label={it.code ? STATUS_TEXT.plan : "Open slot"} />
        <span className="code">{codeText(it)}</span>
        <span className="ttl">{titleOf(it)}</span>
        <span className="ic">{w ? <IssueMark severity={w} small /> : shared ? <Link2 strokeWidth={SW} aria-label="Counts toward two programs" /> : null}</span>
        <span className="cr">{it.credits}</span>
        {(w === "error" || low) && <span className="why">{w === "error" ? issues.find((i) => i.severity === "error")!.reason : `${pct(it.probability)} chance BU offers it that term`}</span>}
      </div>
    );
  }

  function historyRow(e: HistoryEntry) {
    const issues = courseIssues(plan.issues, historyCode(e), e.strm);
    const w = worst(issues);
    return (
      <div key={e.id} data-id={e.id} role="button" tabIndex={0} aria-pressed={sel === e.id}
        className={`crow hist${sel === e.id ? " sel" : ""}${tracedCode(e.code) ? " traced" : ""}`}
        onClick={() => setSel(sel === e.id ? null : e.id)}
        onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); setSel(sel === e.id ? null : e.id); } }}>
        <span className="trace" />
        <Mark s={historyStatus(e)} label={historyStatusText(e, now)} />
        <span className="code">{e.code || "Transfer"}</span>
        <span className="ttl">{info.get(e.code)?.title ?? e.printed ?? e.title}</span>
        <span className="ic">{w ? <IssueMark severity={w} small /> : null}</span>
        <span className="cr">{e.credits}</span>
      </div>
    );
  }

  function rowsWithSlot(where: Where, items: UiItem[]) {
    const sorted = sortItems(plan, items);
    const out = sorted.map((it) => itemRow(it, where));
    if (drag?.to === where && drag.from !== where) {
      const f = findItem(plan, drag.id);
      const i = f ? sortItems(plan, [...items, f.item]).indexOf(f.item) : -1;
      const slot = <div key="__slot" className="slot" style={{ height: drag.h - 8 }} />;
      if (i >= 0) out.splice(i, 0, slot); else out.push(slot);
    }
    return out;
  }

  function termCard(t: ViewTerm) {
    const p = t.plan;
    const items = p?.items ?? [];
    const hist = t.history;
    const cr = itemCredits(items) + historyCredits(hist);
    const regular = t.kind !== "summer" && !t.strm.endsWith("5") && !t.strm.endsWith("6");
    const tIssues = termIssues(plan.issues, t.strm);
    const own = tIssues.filter((i) => !i.courses.length || i.code === "TERM_UNDER_FULL_TIME" || i.code === "TERM_OVERLOAD");
    const load = regular && p ? (cr > 18 ? "heavy" : cr < 12 && cr > 0 ? "light" : null) : null;
    const w = worst(tIssues);
    const abroad = p?.kind === "abroad";
    return (
      <section key={t.strm} data-term={t.strm} data-drop={p ? undefined : "no"} className={`term${!regular ? " summer" : ""}${load ? " " + load : ""}${drag?.to === t.strm ? " drop" : ""}${p ? "" : " past"}`}>
        <div className="th">
          <h3>{t.label}</h3>
          {t.strm === now && <span className="now"><i />Now</span>}
          {abroad && <span className="abroad"><Plane strokeWidth={SW} />Abroad</span>}
          {t.kind === "extra" && <span className="tag">Extra term</span>}
          <span className="tc">
            {w && <IssueMark severity={w} small />}
            {load === "heavy" && <TriangleAlert strokeWidth={SW} aria-label="Over 18 credits" />}
            {load === "light" && <CircleMinus strokeWidth={SW} aria-label="Under 12 credits" />}
            {cr} credits
          </span>
        </div>
        {abroad && p.abroadProgramName && <div className="t-prog">{p.abroadProgramName}</div>}
        {hist.map(historyRow)}
        {p && rowsWithSlot(t.strm, items)}
        {own.length > 0 && <div className="t-iss"><IssueList issues={own} max={2} /></div>}
        {p && (adding === t.strm ? (
          <div className="add-pick">
            <CoursePicker label={`Add a course to ${t.label}`} autoFocus skip={new Set(codes.filter((c): c is string => !!c))}
              onPick={(c) => { setPlan((st) => addCourse(st, c, t.strm)); setAdding(null); }} />
            <div className="row add-f">
              <button className="btn s q" onClick={() => { setPlan((st) => addOpenSlot(st, t.strm)); setAdding(null); }}><Plus strokeWidth={SW} />Open slot</button>
              <button className="btn s q" onClick={() => setAdding(null)}>Done</button>
            </div>
          </div>
        ) : (
          <button className="add" onClick={() => setAdding(t.strm)}><Plus strokeWidth={SW} />Add course</button>
        ))}
      </section>
    );
  }

  const pre = beforeBU(setup);
  const years = [...new Set(terms.map((t) => t.year))].sort((a, b) => a - b);
  const lastYear = years[years.length - 1];
  const grad = graduationOf(plan);
  const ghost = drag;
  const ghostItem = ghost ? findItem(plan, ghost.id)?.item : null;
  const selItem = sel ? findItem(plan, sel) : null;
  const selHist = sel ? setup.history.find((e) => e.id === sel) : null;
  const first = terms[0]?.strm ?? setup.entryStrm;

  return (
    <div className="pv">
      <div className="pv-bar">
        <div className="seg" role="group" aria-label="Highlight courses">
          <button aria-pressed={hl === ""} onClick={() => setHl("")}>All</button>
          {highlights.map((h) => <button key={h.id} aria-pressed={hl === h.id} onClick={() => setHl(h.id)}>{h.label}<KindTag kind={h.kind} /></button>)}
        </div>
        <span className="row pv-st">
          <CheckStatus issues={plan.issues} state={check.state} error={check.error} retry={check.retry} focus={focus}
            onFocus={(f) => { setFocus(f); setSel(null); }} />
          <span className="sm mu">{termLabel(first)} to {grad ? termLabel(grad) : termLabel(plan.targetGraduationStrm)} · {plan.requirements.totalCredits} credits</span>
        </span>
      </div>
      <div className="pv-body">
        <div className="pv-main" ref={main}>
          {pre.length > 0 && (
            <>
              <button className="pre-row" aria-expanded={preOpen} onClick={() => setPreOpen(!preOpen)}>
                <Mark s="done" small /><span>Before BU</span>
                <span className="sm mu">{historyCredits(pre)} credits · AP, transfer and test credit</span>
                <ChevronDown className="chev" strokeWidth={SW} />
              </button>
              <div className={`exp${preOpen ? " open" : ""}`} inert={!preOpen}>
                <div>
                  <section className="term pre-term" data-term="pre" data-drop="no">
                    <div className="th"><h3>Before BU</h3><span className="tc">{historyCredits(pre)} credits</span></div>
                    {pre.map(historyRow)}
                  </section>
                </div>
              </div>
            </>
          )}
          {years.map((y) => {
            const ts = terms.filter((t) => t.year === y);
            const regular = ts.filter((t) => t.strm.endsWith("1") || t.strm.endsWith("8"));
            const summers = ts.filter((t) => !regular.includes(t));
            const springYear = Number(yearSpan(setup.entryStrm, y, yearsBefore(setup)).slice(0, 4)) + 1;
            const summerStrm = `2${String(springYear % 100).padStart(2, "0")}5`;
            const canAddSummer = y < lastYear && !summers.length && summerStrm > now && plan.terms.length > 0;
            return (
              <div className="yr" key={y}>
                <div className="yr-h">
                  <span className="yr-n">Year {y}</span>
                  <span className="sm mu">{yearSpan(setup.entryStrm, y, yearsBefore(setup))}</span>
                  {canAddSummer && (
                    <button className="addsum" onClick={() => setPlan((st) => addTerm(st, summerStrm))}><Plus strokeWidth={SW} />Summer</button>
                  )}
                </div>
                <div className="yr-t">{regular.map(termCard)}{summers.map(termCard)}</div>
              </div>
            );
          })}
          <div className="grad">
            <GradCap />
            <div><div className="h3">Graduation</div><div className="sm mu">{grad ? termLabel(grad) : "Still to plan"}{grad && grad > plan.targetGraduationStrm ? ` · your target is ${termLabel(plan.targetGraduationStrm)}` : ""}</div></div>
          </div>
        </div>
        <aside className="pv-rail" aria-label="Details" ref={railRef}>
          {selItem ? <ItemDetail key={selItem.item.id} plan={plan} item={selItem.item} where={selItem.where} title={titleOf(selItem.item)} hub={selItem.item.code ? info.get(selItem.item.code)?.hubUnits ?? [] : []} onClose={closeDetail} />
            : selHist ? <HistoryDetail plan={plan} e={selHist} now={now} title={info.get(selHist.code)?.title ?? selHist.printed ?? selHist.title} hub={info.get(selHist.code)?.hubUnits ?? []} onClose={closeDetail} />
            : focus ? <IssuePanel plan={plan} severity={focus} onPick={setSel} onClose={() => setFocus(null)} />
            : (
              <>
                <Overview plan={plan} checking={check.state === "checking"} />
                {(plan.rail.length > 0 || drag) && (
                  <section className="term" data-term={RAIL}>
                    <div className="th"><h3>To place</h3><span className="tc">{plan.rail.length} {plan.rail.length === 1 ? "course" : "courses"}</span></div>
                    {rowsWithSlot(RAIL, plan.rail)}
                  </section>
                )}
              </>
            )}
        </aside>
      </div>
      {ghost && ghostItem && (
        <div className="ghost crow" style={{ left: ghost.x - ghost.ox, top: ghost.y - ghost.oy, width: ghost.w }} aria-hidden="true">
          <Mark s={ghostItem.code ? "plan" : "left"} />
          <span className="code">{codeText(ghostItem)}</span>
          <span className="ttl">{titleOf(ghostItem)}</span>
          <span className="cr">{ghostItem.credits}</span>
        </div>
      )}
    </div>
  );
}

function CheckStatus({ issues, state, error, retry, focus, onFocus }: {
  issues: Issue[]; state: string; error?: string; retry?: () => void; focus: Severity | null; onFocus: (f: Severity | null) => void;
}) {
  if (state === "checking") return <Loading inline>Checking your plan</Loading>;
  if (state === "error") return <span className="row ck-err" role="alert"><IssueMark severity="error" small /><span className="sm">The latest check is waiting: {error}</span>{retry && <button className="btn s" onClick={retry}><RefreshCw strokeWidth={SW} />Check again</button>}</span>;
  const n = { error: issues.filter((i) => i.severity === "error").length, warning: issues.filter((i) => i.severity === "warning").length };
  return (
    <span className="row ck" aria-live="polite">
      {n.error > 0 && <button type="button" className="ck-n ck-b" aria-pressed={focus === "error"} onClick={() => onFocus(focus === "error" ? null : "error")}><IssueMark severity="error" small />{n.error} to change</button>}
      {n.warning > 0 && <button type="button" className="ck-n ck-b" aria-pressed={focus === "warning"} onClick={() => onFocus(focus === "warning" ? null : "warning")}><IssueMark severity="warning" small />{n.warning} to look at</button>}
      {!n.error && !n.warning && <span className="ck-n"><Mark s="done" small />Plan checks out</span>}
    </span>
  );
}

/** The issues behind one of the header counts; a row opens the course it is about. */
function IssuePanel({ plan, severity, onPick, onClose }: { plan: PlanState; severity: Severity; onPick: (id: string) => void; onClose: () => void }) {
  const list = plan.issues.filter((i) => i.severity === severity);
  const itemFor = (i: Issue) => {
    for (const code of i.courses) {
      for (const t of plan.terms) {
        if (i.strm && t.strm !== i.strm) continue;
        const it = t.items.find((x) => x.code === code);
        if (it) return it;
      }
    }
    // an open requirement: its card in To place
    return plan.rail.find((x) => x.for.some((f) => f.setId === i.setId && f.path === i.path)) ?? null;
  };
  return (
    <div className="cd">
      <div className="cd-h"><span className="h2">{severity === "error" ? "To change" : "To look at"}</span><button className="ib" onClick={onClose} aria-label="Close"><X strokeWidth={SW} /></button></div>
      <ul className="iss ip">
        {list.map((i, k) => {
          const it = itemFor(i);
          const body = <><IssueMark severity={i.severity} small /><span>{i.strm && <span className="ip-t">{termLabel(i.strm)}</span>}{i.reason}</span></>;
          return <li key={i.code + k} className={i.severity}>{it ? <button type="button" className="ip-b" onClick={() => onPick(it.id)}>{body}</button> : body}</li>;
        })}
      </ul>
    </div>
  );
}

function Overview({ plan, checking }: { plan: PlanState; checking: boolean }) {
  const a = plan.audit;
  const goal = plan.requirements.totalCredits;
  const wide = plan.issues.filter((i) => !i.strm && (i.severity === "error" || i.code === "REQUIREMENT_NEEDS_REVIEW"));
  if (!a) return <div className="cd">{checking ? <Loading>Checking your plan</Loading> : <ErrorNote>The audit for this plan is still to come</ErrorNote>}</div>;
  const { completed: d, inProgress: p, planned: pl, total } = a.credits;
  const groups = a.sets.filter((s) => s.layer !== "university");
  return (
    <div className="cd">
      <div className="h2">{total >= goal ? "On track to graduate" : `${goal - total} credits to plan`}</div>
      <div className="sm mu" style={{ margin: "2px 0 12px" }}>{d} done · {p} in progress · {pl} planned</div>
      <StackBar d={d} p={p} pl={pl} goal={goal} />
      <div className="legend"><span><i className="lg s-d" />Done</span><span><i className="lg s-p" />In progress</span><span><i className="lg s-pl" />Planned</span></div>
      <h5>Requirements</h5>
      <div className="gp">
        {groups.map((s) => {
          const need = s.appliedCredits + s.missingCredits + s.unresolvedCredits;
          return (
            <div className="gp-r" key={s.setId}>
              <div className="row"><span>{s.layer === "hub" ? "BU Hub" : s.layer === "college" ? s.name.split(":")[0] : shortProgramName(s.name)}<KindTag kind={s.layer === "hub" || s.layer === "college" ? null : LAYER_LABEL[s.layer]} /></span><span className="sm mu">{Math.min(s.appliedCredits, need)} of {need} credits</span></div>
              <Bar value={s.appliedCredits} total={need} mini label={s.name} />
            </div>
          );
        })}
      </div>
      {wide.length > 0 && (
        <>
          <h5>Still to fit in</h5>
          <IssueList issues={wide.map((i) => ({ ...i, href: coursesLinkFor(a, i) }))} max={4} />
        </>
      )}
      <div className="ov-go">
        <Link className="btn s q" href="/courses"><Search strokeWidth={SW} />Find more courses</Link>
        <Link className="btn s q" href="/export"><Download strokeWidth={SW} />Export your plan</Link>
      </div>
    </div>
  );
}

/** Programs a course counts toward. BU Hub areas appear here only when the Hub list below has nothing to show. */
function CountsToward({ plan, code, fallback, hubShown }: { plan: PlanState; code: string | null; fallback: UiItem["for"]; hubShown: boolean }) {
  const counted = code ? countsToward(plan.audit, code) : [];
  const all = counted.length ? counted.map((c) => ({ set: c.set, layer: c.layer, req: c.requirement }))
    : fallback.map((f) => {
      const src = plan.requirements.sources.find((s) => s.setId === f.setId);
      return { set: setName(plan, f.setId), layer: src?.layer ?? "", req: requirementLabel(plan.audit, f.setId, f.path) };
    });
  const rows = hubShown ? all.filter((r) => r.layer !== "hub") : all;
  if (!rows.length && all.length) return null;
  return (
    <>
      <h5>Counts toward</h5>
      <ul>
        {rows.length
          ? rows.map((r, i) => <li key={i}><span>{r.layer === "hub" ? "BU Hub" : shortProgramName(r.set)}</span><KindTag kind={r.layer === "hub" ? null : LAYER_LABEL[r.layer]} />{r.req && <span className="mu">{r.req}</span>}</li>)
          : <li><span className="tag">Free elective</span></li>}
      </ul>
    </>
  );
}

const hubCounted = (plan: PlanState, code: string) => countsToward(plan.audit, code).filter((c) => c.layer === "hub").map((c) => c.requirement ?? "");

function ItemDetail({ plan, item, where, title, hub, onClose }: { plan: PlanState; item: UiItem; where: Where; title: string; hub: string[]; onClose: () => void }) {
  const [menu, setMenu] = useState(false);
  const termText = where === RAIL ? "To place" : termLabel(where);
  const issues = item.code ? courseIssues(plan.issues, item.code, where === RAIL ? undefined : where) : [];
  const moveTo = (to: Where) => { setPlan((st) => moveItem(st, item.id, to)); setMenu(false); };
  const targets: Where[] = [...plan.terms.map((t) => t.strm as Where), RAIL];
  const termCr = (w: Where) => itemCredits(w === RAIL ? plan.rail : plan.terms.find((t) => t.strm === w)?.items ?? []);
  const abroadTerm = where === RAIL ? undefined : plan.terms.find((t) => t.strm === where && t.kind === "abroad");
  return (
    <div className="cd">
      <div className="cd-h"><span className="code">{item.code ?? (/^Placeholder:/.test(item.placeholder ?? "") ? "Placeholder" : "Open slot")}</span><button className="ib" onClick={onClose} aria-label="Close"><X strokeWidth={SW} /></button></div>
      <div className="h2">{title}</div>
      <div className="sm mu">{item.credits} credits · {termText}{abroadTerm ? (abroadTerm.abroadProgramName ? ` · ${abroadTerm.abroadProgramName}` : "") : item.probability != null && !Number.isNaN(item.probability) ? ` · ${pct(item.probability)} chance BU offers it then` : ""}</div>
      {issues.length > 0 && <div className="cd-iss"><IssueList issues={issues} /></div>}
      <h5>Justification</h5>
      <p className="sm">{item.movedFrom ? `You moved this from ${item.movedFrom === RAIL ? "To place" : termLabel(item.movedFrom)}. ` : ""}{item.reason}</p>
      <CountsToward plan={plan} code={item.code} fallback={item.for} hubShown={!!item.code && hub.length > 0} />
      {item.code && (item.confirmed || advisorSlots(plan, item).length > 0) && (
        <div className="cd-ok">
          <Checkbox checked={!!item.confirmed} onChange={(v) => setPlan((st) => setConfirmed(st, item.id, v))}>Confirmed with an advisor</Checkbox>
        </div>
      )}
      {item.code && hub.length > 0 && <><h5>BU Hub</h5><HubUnits units={hub} counted={hubCounted(plan, item.code)} /></>}
      {abroadTerm && <AbroadAlternatives plan={plan} item={item} strm={abroadTerm.strm} onSwap={onClose} />}
      {item.code && where !== RAIL && !abroadTerm && <HubAlternatives plan={plan} item={item} strm={where} onSwap={onClose} />}
      {item.code && where !== RAIL && !abroadTerm && <ElectiveAlternatives plan={plan} item={item} strm={where} onSwap={onClose} />}
      {!item.code && (item.note || item.sourceUrl) && (
        <>
          <h5>What BU says</h5>
          {item.note && <p className="sm">{item.note}</p>}
          {item.sourceUrl && (
            <div className="row" style={{ marginTop: 8 }}>
              <a className="btn s q" href={item.sourceUrl} target="_blank" rel="noreferrer"><ExternalLink strokeWidth={SW} />Read it on bu.edu</a>
            </div>
          )}
        </>
      )}
      {!item.code && (
        <>
          <h5>{/^To confirm with an advisor: /.test(item.placeholder ?? "") ? "Choose course" : "Fill this slot"}</h5>
          <CoursePicker key={item.id} label={`Find a course for ${title}`}
            onPick={(c) => { setPlan((st) => addCourse(st, c, where, item.id)); onClose(); }} />
        </>
      )}
      <div className="row" style={{ marginTop: 14 }}>
        <button className="btn s" aria-expanded={menu} onClick={() => setMenu(!menu)}><ArrowRightLeft strokeWidth={SW} />Move to</button>
        <button className="btn s q" onClick={() => { setPlan((st) => removeItem(st, item.id)); onClose(); }}><X strokeWidth={SW} />Remove</button>
      </div>
      {menu && (
        <div className="menu" role="menu">
          {targets.map((t) => <button key={t} role="menuitem" aria-current={t === where} onClick={() => moveTo(t)}>{t === RAIL ? "To place" : termLabel(t)}<span className="sm mu">{termCr(t)} credits</span></button>)}
        </div>
      )}
    </div>
  );
}

/** A course that counts only toward the Hub: others with the same units that BU likely runs that term. */
function HubAlternatives({ plan, item, strm, onSwap }: { plan: PlanState; item: UiItem; strm: Strm; onSwap: () => void }) {
  const { setup } = useApp() as { setup: Setup };
  const counted = countsToward(plan.audit, item.code!).filter((c) => c.layer !== "university");
  const hubOnly = counted.length > 0 && counted.every((c) => c.layer === "hub");
  const r = useAsync(hubOnly ? `${item.code}|${strm}|${plan.checkedKey ?? plan.rev}` : null, (signal) =>
    api.hubAlternatives({ student: toStudent(setup), plan: toEnginePlan(plan), code: item.code!, strm }, signal));
  if (!hubOnly) return null;
  const list = r.data?.alternatives ?? [];
  if (!r.loading && !r.error && !list.length) return null;
  return (
    <>
      <h5>Other Hub courses for {termLabel(strm)}</h5>
      {r.error ? <ErrorNote onRetry={r.retry}>{r.error}</ErrorNote> : r.loading && !r.data ? <Loading>Finding other Hub courses</Loading> : (
        <ul className="alts hub-alts">
          {list.map((a) => (
            <li key={a.code}>
              <span className="alt-t"><span className="code">{a.code}</span> {a.title}<span className="sm mu"> · {a.units.map(hubName).join(", ")} · {pct(a.probability)} chance</span></span>
              <button className="btn s q" aria-label={`Swap in ${a.code}`}
                onClick={() => { setPlan((st) => addCourse(st, { code: a.code, credits: a.credits, title: a.title }, strm, item.id)); onSwap(); }}>Swap</button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** A course or open slot in a term abroad: the program's other courses, each with what it would count toward. */
function AbroadAlternatives({ plan, item, strm, onSwap }: { plan: PlanState; item: UiItem; strm: Strm; onSwap: () => void }) {
  const { setup } = useApp() as { setup: Setup };
  const r = useAsync(`${item.code ?? item.id}|${strm}|${plan.checkedKey ?? plan.rev}|abroad`, (signal) =>
    api.abroadAlternatives({ student: toStudent(setup), plan: toEnginePlan(plan), code: item.code, strm }, signal));
  const list = r.data?.alternatives ?? [];
  if (!r.loading && !r.error && !list.length) return null;
  const toward = (a: (typeof list)[number]) => {
    const names = [...new Set(a.counts.map((c) => (c.layer === "hub" ? "BU Hub" : shortProgramName(setName(plan, c.setId)))))];
    return names.length ? `Counts toward ${names.join(", ")}` : "Elective credit";
  };
  return (
    <>
      <h5>{r.data?.program ? `More ${r.data.program} courses` : "More courses from this program"}</h5>
      {r.error ? <ErrorNote onRetry={r.retry}>{r.error}</ErrorNote> : r.loading && !r.data ? <Loading>Finding the program&apos;s other courses</Loading> : (
        <ul className="alts hub-alts">
          {list.map((a) => (
            <li key={a.code}>
              <span className="alt-t"><span className="code">{a.code}</span> {a.title}<span className="sm mu"> · {a.credits} credits · {toward(a)}{a.required ? " · Required by the program" : ""}{a.keeps ? "" : " · leaves a requirement to plan"}</span></span>
              <button className="btn s q" aria-label={`Swap in ${a.code}`}
                onClick={() => { setPlan((st) => addCourse(st, { code: a.code, credits: a.credits, title: a.title }, strm, item.id)); onSwap(); }}>Swap</button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** A course chosen for an elective or a choice in a major, minor or college requirement: the other courses it accepts that BU likely runs that term. */
function ElectiveAlternatives({ plan, item, strm, onSwap }: { plan: PlanState; item: UiItem; strm: Strm; onSwap: () => void }) {
  const { setup } = useApp() as { setup: Setup };
  const counted = countsToward(plan.audit, item.code!).filter((c) => c.layer !== "university" && c.layer !== "hub");
  const r = useAsync(counted.length ? `${item.code}|${strm}|${plan.checkedKey ?? plan.rev}|elective` : null, (signal) =>
    api.electiveAlternatives({ student: toStudent(setup), plan: toEnginePlan(plan), code: item.code!, strm }, signal));
  if (!counted.length) return null;
  const list = r.data?.alternatives ?? [];
  if (!r.loading && !r.error && !list.length) return null;
  return (
    <>
      <h5>{r.data?.requirement ? `Other choices for ${r.data.requirement.replace(/^The /, "the ")}` : `Other choices for ${termLabel(strm)}`}</h5>
      {r.error ? <ErrorNote onRetry={r.retry}>{r.error}</ErrorNote> : r.loading && !r.data ? <Loading>Finding other choices</Loading> : (
        <ul className="alts hub-alts">
          {list.map((a) => (
            <li key={a.code}>
              <span className="alt-t"><span className="code">{a.code}</span> {a.title}<span className="sm mu"> · {pct(a.probability)} chance in {termLabel(strm)}{a.keepsHub ? "" : " · leaves a Hub unit to fill"}</span></span>
              <button className="btn s q" aria-label={`Swap in ${a.code}`}
                onClick={() => { setPlan((st) => addCourse(st, { code: a.code, credits: a.credits, title: a.title }, strm, item.id)); onSwap(); }}>Swap</button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function HistoryDetail({ plan, e, now, title, hub, onClose }: { plan: PlanState; e: HistoryEntry; now: Strm; title: string; hub: string[]; onClose: () => void }) {
  const code = historyCode(e);
  const issues = courseIssues(plan.issues, code, e.strm);
  return (
    <div className="cd">
      <div className="cd-h"><span className="code">{e.code || "Transfer"}</span><button className="ib" onClick={onClose} aria-label="Close"><X strokeWidth={SW} /></button></div>
      <div className="h2">{title}</div>
      <div className="sm mu">{e.credits} credits · {e.strm ? termLabel(e.strm) : "Before BU"} · {historyStatusText(e, now)}</div>
      {issues.length > 0 && <div className="cd-iss"><IssueList issues={issues} /></div>}
      <CountsToward plan={plan} code={code} fallback={[]} hubShown={hub.length > 0} />
      {hub.length > 0 && <><h5>BU Hub</h5><HubUnits units={hub} counted={hubCounted(plan, code)} /></>}
    </div>
  );
}
