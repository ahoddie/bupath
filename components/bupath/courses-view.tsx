"use client";

import { useState } from "react";
import { Plus, Search, X } from "lucide-react";
import { CATALOG, searchCatalog } from "../../lib/bupath/catalog";
import { RAIL, addCourse, countsOf, credits, programsIn, programsOf, status, termOf, termStatus } from "../../lib/bupath/plan";
import { setPlan, usePlan } from "../../lib/bupath/store";
import { KindTag, Mark, STATUS_TEXT, SW } from "./ui";

export function CoursesView() {
  const s = usePlan();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const filters = ["", ...programsIn(s).map((p) => p.name), "BU Hub"];
  const pool = Object.keys(CATALOG).filter((k) => !filter || (filter === "BU Hub" ? CATALOG[k].hub.length > 0 : programsOf(s, k).includes(filter)));
  const list = searchCatalog(q, pool);
  const targets = [...s.terms.filter((t) => !t.pre && termStatus(s, t.name) !== "done").map((t) => t.name), RAIL];

  const c = sel ? CATALOG[sel] : null;
  const where = sel ? termOf(s, sel) : undefined;

  return (
    <div className="page">
      <div className="page-h"><h1 className="h1">Courses</h1><span className="sm mu">{list.length} of {Object.keys(CATALOG).length} courses</span></div>
      <div className="pg-cols">
        <div className="stack">
          <div className="row cs-bar">
            <label className="pick-f cs-q"><Search strokeWidth={SW} aria-hidden="true" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Course code, title or BU Hub area" aria-label="Search courses" /></label>
            <div className="seg" role="group" aria-label="Show courses for">
              {filters.map((f) => <button key={f || "all"} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f || "All"}<KindTag program={f} /></button>)}
            </div>
          </div>
          <section className="term" aria-label="Course list">
            {list.map((k) => {
              const t = termOf(s, k), st = t ? status(s, k) : null, progs = programsOf(s, k);
              return (
                <div key={k} role="button" tabIndex={0} aria-pressed={sel === k} className={`crow cs-r${sel === k ? " sel" : ""}`}
                  onClick={() => { setSel(sel === k ? null : k); setMenu(false); }}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSel(sel === k ? null : k); } }}>
                  {st ? <Mark s={st} /> : <Mark s="alt" />}
                  <span className="code">{k}</span>
                  <span className="ttl">{CATALOG[k].title}</span>
                  <span className="cs-t">{progs.map((p) => <span className="tag" key={p}>{p}<KindTag program={p} /></span>)}{CATALOG[k].hub.length > 0 && <span className="tag hub">BU Hub</span>}</span>
                  <span className="sm mu">{t ?? ""}</span>
                  <span className="cr">{CATALOG[k].credits}</span>
                </div>
              );
            })}
            {!list.length && <div className="cs-e sm mu">Try another code, title or area</div>}
          </section>
        </div>
        <aside className="pg-rail">
          {sel && c ? (
            <section className="term">
              <div className="cd">
                <div className="cd-h"><span className="code">{sel}</span><button className="ib" onClick={() => setSel(null)} aria-label="Close"><X strokeWidth={SW} /></button></div>
                <div className="h2">{c.title}</div>
                <div className="sm mu">{c.credits} credits{where ? ` · ${where} · ${STATUS_TEXT[status(s, sel)]}` : ""}</div>
                <h5>Counts toward</h5>
                <ul>{countsOf(s, sel).length ? countsOf(s, sel).map(([p, r]) => <li key={p + r}>{p}<KindTag program={p} /><span className="mu">{r}</span></li>) : <li><span className="tag">Elective</span></li>}</ul>
                {c.hub.length > 0 && <><h5>BU Hub</h5><div className="row" style={{ gap: 6 }}>{c.hub.map((h) => <span key={h} className="tag hub">{h}</span>)}</div></>}
                {c.prereq && <><h5>Before this</h5><ul><li><Mark s={termOf(s, c.prereq) ? status(s, c.prereq) : "left"} small /><span className="code">{c.prereq}</span>{CATALOG[c.prereq]?.title}</li></ul></>}
                <div className="row" style={{ marginTop: 14 }}>
                  <button className="btn s pri" aria-expanded={menu} onClick={() => setMenu(!menu)}><Plus strokeWidth={SW} />{where ? "Move to" : "Add to plan"}</button>
                </div>
                {menu && (
                  <div className="menu" role="menu">
                    {targets.map((t) => <button key={t} role="menuitem" aria-current={t === where} onClick={() => { setPlan((st) => addCourse(st, sel, t)); setMenu(false); }}>{t}<span className="sm mu">{credits(s, s.rows[t] ?? [])} credits</span></button>)}
                  </div>
                )}
              </div>
            </section>
          ) : (
            <section className="term">
              <div className="th"><h2 className="h3">Marks</h2></div>
              <ul className="lg-l">
                <li><Mark s="done" small />Done</li><li><Mark s="prog" small />In progress</li><li><Mark s="plan" small />In your plan</li><li><Mark s="alt" small />In the catalog</li>
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
