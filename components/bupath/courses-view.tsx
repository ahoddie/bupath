"use client";

import { useMemo, useState } from "react";
import { Plus, Search, X } from "lucide-react";
import { api, type CourseInfo } from "../../lib/bupath/api";
import { useCourseInfo, useCourseSearch } from "../../lib/bupath/courses";
import { HUB_GROUPS, LAYER_LABEL, shortProgramName } from "../../lib/bupath/labels";
import { addCourse, countsToward, itemCredits, pct, plannedItems, termAt, termLabel, type PlanState, type Setup, type Where } from "../../lib/bupath/model";
import { setPlan, useApp } from "../../lib/bupath/store";
import { useAsync } from "../../lib/bupath/use-async";
import { Listbox } from "./fields";
import { ErrorNote, HubUnits, KindTag, Loading, Mark, STATUS_TEXT, SW, type MarkKind } from "./ui";

const PAGE = 40;
const ALL_HUB = "Every BU Hub area";
const HUB_OPTIONS = [ALL_HUB, ...HUB_GROUPS.flatMap(([, u]) => u.map(([, n]) => n))];
const hubCode = (name: string) => HUB_GROUPS.flatMap(([, u]) => u).find(([, n]) => n === name)?.[0];

export function CoursesView() {
  const { plan, setup } = useApp() as { plan: PlanState; setup: Setup };
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<"all" | "plan">("all");
  const [hub, setHub] = useState(ALL_HUB);
  const [limit, setLimit] = useState(PAGE);
  const [sel, setSel] = useState<CourseInfo | null>(null);
  const hubF = hubCode(hub);

  const where = useMemo(() => {
    const m = new Map<string, { status: MarkKind; where: string }>();
    for (const { item, where: w } of plannedItems(plan)) if (item.code) m.set(item.code, { status: "plan", where: w === "rail" ? "To place" : termLabel(w) });
    for (const e of setup.history) if (e.code) m.set(e.code, { status: e.status === "completed" ? "done" : e.status === "in_progress" ? "prog" : "miss", where: e.strm ? termLabel(e.strm) : "Before BU" });
    return m;
  }, [plan, setup]);

  const search = useCourseSearch(q, { hub: hubF, limit, enabled: mode === "all" });
  const mine = [...where.keys()];
  const mineInfo = useCourseInfo(mode === "plan" ? mine : []);
  const needle = q.trim().toLowerCase();
  const mineList = mode === "plan"
    ? mine.map((c) => mineInfo.get(c) ?? ({ code: c, title: "", credits: 0, hubUnits: [], catalogYears: [] } as CourseInfo))
      .filter((c) => (!needle || c.code.toLowerCase().includes(needle) || c.title.toLowerCase().includes(needle)) && (!hubF || c.hubUnits.includes(hubF)))
      .sort((a, b) => a.code.localeCompare(b.code))
    : [];
  const list = mode === "plan" ? mineList : search.courses;
  const total = mode === "plan" ? mineList.length : search.total;
  const browsing = mode === "plan" || !!needle || !!hubF;

  return (
    <div className="page">
      <div className="page-h"><h1 className="h1">Courses</h1><span className="sm mu">{browsing ? `${total} ${total === 1 ? "course" : "courses"}` : "The BU catalog"}</span></div>
      <div className="pg-cols">
        <div className="stack">
          <div className="row cs-bar">
            <div className="field cs-q"><label className="fl" htmlFor="cs-q">Find a course</label><span className="pick-f"><Search strokeWidth={SW} aria-hidden="true" /><input id="cs-q" type="text" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} placeholder="EC 101, Calculus" /></span></div>
            <div className="seg" role="group" aria-label="Show courses">
              <button aria-pressed={mode === "all"} onClick={() => setMode("all")}>BU catalog</button>
              <button aria-pressed={mode === "plan"} onClick={() => setMode("plan")}>Yours</button>
            </div>
            <div className="cs-hub"><Listbox label="BU Hub area" value={hub} options={HUB_OPTIONS} onChange={(v) => { setHub(v); setLimit(PAGE); }} /></div>
          </div>
          <section className="term" aria-label="Course list" aria-busy={search.loading}>
            {mode === "all" && search.error && <div className="cs-e"><ErrorNote onRetry={search.retry}>{search.error}</ErrorNote></div>}
            {mode === "all" && search.loading && !list.length && <div className="cs-e"><Loading>Searching the BU catalog</Loading></div>}
            {list.map((c) => {
              const w = where.get(c.code);
              return (
                <div key={c.code} role="button" tabIndex={0} aria-pressed={sel?.code === c.code} className={`crow cs-r${sel?.code === c.code ? " sel" : ""}`}
                  onClick={() => setSel(sel?.code === c.code ? null : c)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSel(sel?.code === c.code ? null : c); } }}>
                  {w ? <Mark s={w.status} /> : <Mark s="alt" label="In the BU catalog" />}
                  <span className="code">{c.code}</span>
                  <span className="ttl">{c.title}</span>
                  <span className="cs-t">{c.hubUnits.length > 0 && <span className="tag hub">BU Hub</span>}</span>
                  <span className="sm mu">{w?.where ?? ""}</span>
                  <span className="cr">{c.credits || ""}</span>
                </div>
              );
            })}
            {!browsing && <div className="cs-e sm mu">Search by code, title or BU Hub area to browse {search.catalogSource ? "every BU course" : "the catalog"}</div>}
            {browsing && !list.length && !search.loading && !search.error && <div className="cs-e sm mu">Another code, title or area may find it</div>}
            {mode === "all" && search.total > list.length && (
              <button className="add" onClick={() => setLimit((l) => l + PAGE)} disabled={search.loading}>
                <Plus strokeWidth={SW} />{search.loading ? "Loading more" : `Show more · ${search.total - list.length} left`}
              </button>
            )}
          </section>
        </div>
        <aside className="pg-rail">
          {sel ? <Detail c={sel} plan={plan} where={where.get(sel.code)} onClose={() => setSel(null)} /> : (
            <section className="term">
              <div className="th"><h2 className="h3">Marks</h2></div>
              <ul className="lg-l">
                <li><Mark s="done" small />Done</li><li><Mark s="prog" small />In progress</li><li><Mark s="plan" small />In your plan</li><li><Mark s="alt" small />In the BU catalog</li>
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

function Detail({ c, plan, where, onClose }: { c: CourseInfo; plan: PlanState; where?: { status: MarkKind; where: string }; onClose: () => void }) {
  const [menu, setMenu] = useState(false);
  const now = termAt(new Date());
  const terms = plan.terms.filter((t) => t.strm > now);
  const chances = useAsync(terms.length ? `${c.code}|${terms.map((t) => t.strm).join(",")}` : null, (signal) => api.offerings({ courses: [c.code], terms: terms.map((t) => t.strm) }, signal));
  const counted = countsToward(plan.audit, c.code);
  /* Hub areas live in the BU Hub list below, so this list keeps the programs */
  const counts = c.hubUnits.length ? counted.filter((r) => r.layer !== "hub") : counted;
  const hubCounted = counted.length ? counted.filter((r) => r.layer === "hub").map((r) => r.requirement ?? "") : null;
  const placed = plannedItems(plan).find((x) => x.item.code === c.code);
  const targets: Where[] = [...plan.terms.map((t) => t.strm as Where), "rail"];
  const done = where?.status === "done" || where?.status === "prog";
  return (
    <section className="term">
      <div className="cd">
        <div className="cd-h"><span className="code">{c.code}</span><button className="ib" onClick={onClose} aria-label="Close"><X strokeWidth={SW} /></button></div>
        <div className="h2">{c.title}</div>
        <div className="sm mu">{c.credits} credits{where ? ` · ${where.where} · ${STATUS_TEXT[where.status]}` : ""}</div>
        {c.description && <p className="sm" style={{ marginTop: 8 }}>{c.description}</p>}
        {c.prerequisitesRaw && <><h5>Before this</h5><p className="sm">{c.prerequisitesRaw}</p></>}
        {counts.length > 0 && (
          <>
            <h5>Counts toward</h5>
            <ul>{counts.map((r, i) => <li key={i}>{r.layer === "hub" ? "BU Hub" : shortProgramName(r.set)}<KindTag kind={r.layer === "hub" ? null : LAYER_LABEL[r.layer]} />{r.requirement && <span className="mu">{r.requirement}</span>}</li>)}</ul>
          </>
        )}
        {c.hubUnits.length > 0 && <><h5>BU Hub</h5><HubUnits units={c.hubUnits} counted={hubCounted} /></>}
        {terms.length > 0 && (
          <>
            <h5>Chance BU offers it</h5>
            {chances.loading && <Loading inline>Looking at past BU schedules</Loading>}
            {chances.error && <ErrorNote onRetry={chances.retry}>{chances.error}</ErrorNote>}
            {chances.data && (
              <ul className="odds">
                {chances.data.predictions.map((p) => (
                  <li key={p.strm} title={p.reason}><span>{termLabel(p.strm)}</span><span className="odds-b"><i style={{ width: `${Math.round(p.probability * 100)}%` }} /></span><span className="sm mu">{pct(p.probability)}</span></li>
                ))}
              </ul>
            )}
          </>
        )}
        {!done && (
          <>
            <div className="row" style={{ marginTop: 14 }}>
              <button className="btn s pri" aria-expanded={menu} onClick={() => setMenu(!menu)}><Plus strokeWidth={SW} />{placed ? "Move to" : "Add to plan"}</button>
            </div>
            {menu && (
              <div className="menu" role="menu">
                {targets.map((t) => {
                  const items = t === "rail" ? plan.rail : plan.terms.find((x) => x.strm === t)!.items;
                  const p = chances.data?.predictions.find((x) => x.strm === t);
                  return (
                    <button key={t} role="menuitem" aria-current={placed?.where === t} onClick={() => { setPlan((st) => addCourse(st, c, t)); setMenu(false); }}>
                      {t === "rail" ? "To place" : termLabel(t)}<span className="sm mu">{p ? `${pct(p.probability)} · ` : ""}{itemCredits(items)} credits</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
