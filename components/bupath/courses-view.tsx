"use client";

import { useEffect, useMemo, useState } from "react";
import { Plus, Search, X } from "lucide-react";
import { api, type CourseInfo, type SearchFilters } from "../../lib/bupath/api";
import { useCourseSearch } from "../../lib/bupath/courses";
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
/* Colleges by course prefix; Wheelock courses carry SED and WED */
const COLLEGES: [prefix: string, name: string][] = [
  ["CAS", "College of Arts & Sciences"], ["CDS", "Computing & Data Sciences"], ["CFA", "College of Fine Arts"],
  ["CGS", "College of General Studies"], ["COM", "College of Communication"], ["ENG", "College of Engineering"],
  ["KHC", "Kilachand Honors College"], ["MET", "Metropolitan College"], ["QST", "Questrom School of Business"],
  ["SAR", "Sargent College"], ["SHA", "School of Hospitality Administration"], ["SPH", "School of Public Health"],
  ["SSW", "School of Social Work"], ["SED,WED", "Wheelock College of Education"], ["LAW", "School of Law"],
  ["STH", "School of Theology"], ["GMS", "Graduate Medical Sciences"], ["MED", "School of Medicine"], ["SDM", "School of Dental Medicine"],
];
const ALL_COLLEGE = "Every college";
const ALL_DEPT = "Every department";
const LEVELS: [string, string][] = [["", "Every level"], ["100", "100 level"], ["200", "200 level"], ["300", "300 level"], ["400", "400 level"], ["500", "Graduate"]];
const SEASONS: [string, string][] = [["", "Any term"], ["fall", "Fall"], ["spring", "Spring"], ["summer", "Summer"]];
const PREREQ = ["Any", "Open to all"];
const keyOf = (list: [string, string][], name: string) => list.find(([, n]) => n === name)?.[0] || undefined;
const nameOf = (list: [string, string][], key: string) => list.find(([k]) => k === key)?.[1] ?? list[0][1];

export function CoursesView() {
  const { plan, setup } = useApp() as { plan: PlanState; setup: Setup };
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<"all" | "plan">("all");
  const [hub, setHub] = useState(ALL_HUB);
  const [college, setCollege] = useState(ALL_COLLEGE);
  const [dept, setDept] = useState(ALL_DEPT);
  const [level, setLevel] = useState("");
  const [season, setSeason] = useState("");
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [sel, setSel] = useState<CourseInfo | null>(null);
  /* a link from a requirement still to fit in: what it's for and, when it names courses, those courses */
  const [need, setNeed] = useState<{ label: string; match: SearchFilters["need"] | null } | null>(null);
  /* the link's filters live in the URL, which only the browser can read, so they apply once after the first render */
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (!p.size) return;
    const h = p.get("hub");
    const hubN = h ? HUB_GROUPS.flatMap(([, u]) => u).find(([c]) => c === h)?.[1] : undefined;
    if (hubN) setHub(hubN);
    const d = p.get("dept");
    const sch = p.get("school") ?? d?.split(" ")[0];
    const col = sch ? COLLEGES.find(([k]) => k.split(",").includes(sch)) : undefined;
    if (col) setCollege(col[1]);
    if (d && col) setDept(d);
    const lv = p.get("level");
    if (lv && LEVELS.some(([k]) => k === lv)) setLevel(lv);
    let match: SearchFilters["need"] | null = null;
    try { match = JSON.parse(p.get("need") ?? "null"); } catch { /* a link from an older version */ }
    const label = p.get("for");
    if (label) setNeed({ label, match });
    setMode("all");
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */
  const hubF = hubCode(hub);
  const school = keyOf(COLLEGES, college);
  const deptF = school && dept !== ALL_DEPT ? dept : undefined;
  const filtered = !!(hubF || school || level || season || open || need?.match);
  const clear = () => { setHub(ALL_HUB); setCollege(ALL_COLLEGE); setDept(ALL_DEPT); setLevel(""); setSeason(""); setOpen(false); setNeed(null); setLimit(PAGE); };
  const set = <T,>(f: (v: T) => void) => (v: T) => { f(v); setLimit(PAGE); };

  const where = useMemo(() => {
    const m = new Map<string, { status: MarkKind; where: string }>();
    for (const { item, where: w } of plannedItems(plan)) if (item.code) m.set(item.code, { status: "plan", where: w === "rail" ? "To place" : termLabel(w) });
    for (const e of setup.history) if (e.code) m.set(e.code, { status: e.status === "completed" ? "done" : e.status === "in_progress" ? "prog" : "miss", where: e.strm ? termLabel(e.strm) : "Before BU" });
    return m;
  }, [plan, setup]);

  const mine = useMemo(() => [...where.keys()].sort(), [where]);
  const search = useCourseSearch(q, { hub: hubF, school, dept: deptF, level, season, open, only: mode === "plan" ? mine : undefined, need: need?.match ?? undefined, limit });
  const needle = q.trim().toLowerCase();
  /* courses from a transcript that the catalog leaves out still show under Yours */
  const found = new Set(search.courses.map((c) => c.code));
  const outside = mode === "plan" && !filtered && !search.loading && search.total <= search.courses.length
    ? mine.filter((c) => !found.has(c) && (!needle || c.toLowerCase().includes(needle))).map((c) => ({ code: c, title: "", credits: 0, hubUnits: [], catalogYears: [] } as CourseInfo))
    : [];
  const list = [...search.courses, ...outside];
  const total = search.total + outside.length;
  const browsing = mode === "plan" || !!needle || filtered;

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
          </div>
          <div className="cs-f">
            <Listbox label="College" value={college} options={[ALL_COLLEGE, ...COLLEGES.map(([, n]) => n)]} onChange={set((v: string) => { setCollege(v); setDept(ALL_DEPT); })} />
            {school && <Listbox label="Department" value={dept} options={[ALL_DEPT, ...search.departments.filter((d) => d !== dept), ...(dept !== ALL_DEPT ? [dept] : [])].sort((a, b) => (a === ALL_DEPT ? -1 : b === ALL_DEPT ? 1 : a.localeCompare(b)))} onChange={set(setDept)} />}
            <Listbox label="BU Hub area" value={hub} options={HUB_OPTIONS} onChange={set(setHub)} />
            <Listbox label="Level" value={nameOf(LEVELS, level)} options={LEVELS.map(([, n]) => n)} onChange={set((v: string) => setLevel(keyOf(LEVELS, v) ?? ""))} />
            <Listbox label="Usually offered" value={nameOf(SEASONS, season)} options={SEASONS.map(([, n]) => n)} onChange={set((v: string) => setSeason(keyOf(SEASONS, v) ?? ""))} />
            <Listbox label="Prerequisites" value={open ? PREREQ[1] : PREREQ[0]} options={PREREQ} onChange={set((v: string) => setOpen(v === PREREQ[1]))} />
            {filtered && <button className="btn s cs-clear" onClick={clear}><X strokeWidth={SW} />Clear filters</button>}
          </div>
          {need && (
            <div className="cs-need">
              <span>Courses for <b>{need.label}</b></span>
              <button className="ib" onClick={() => { setNeed(null); clear(); }} aria-label="Show every course"><X strokeWidth={SW} /></button>
            </div>
          )}
          <section className="term" aria-label="Course list" aria-busy={search.loading}>
            {search.error && <div className="cs-e"><ErrorNote onRetry={search.retry}>{search.error}</ErrorNote></div>}
            {search.loading && !list.length && <div className="cs-e"><Loading>Searching the BU catalog</Loading></div>}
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
            {!browsing && <div className="cs-e sm mu">Search by code or title, or pick a college or BU Hub area, to browse {search.catalogSource ? "every BU course" : "the catalog"}</div>}
            {browsing && !list.length && !search.loading && !search.error && <div className="cs-e sm mu">Try another code, title or filter to find it</div>}
            {search.total > search.courses.length && (
              <button className="add" onClick={() => setLimit((l) => l + PAGE)} disabled={search.loading}>
                <Plus strokeWidth={SW} />{search.loading ? "Loading more" : `Show more · ${search.total - search.courses.length} left`}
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

/** "Runs in summer as CAS CH 101S" */
function variantLine(v: { code: string; seasons: string[]; abroad: boolean }): string {
  if (v.abroad) return `Runs abroad as ${v.code}`;
  const when = v.seasons.length ? v.seasons.join(" and ") : null;
  return when ? `Runs in ${when} as ${v.code}` : `Also runs as ${v.code}`;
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
        {c.variants?.map((v) => <div key={v.code} className="sm mu">{variantLine(v)}</div>)}
        {c.variantOf && <div className="sm mu">The same course as {c.variantOf}</div>}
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
