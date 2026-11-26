"use client";

import { useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { ArrowRightLeft, ChevronDown, CircleMinus, Link2, Plane, Plus, TriangleAlert, X } from "lucide-react";
import { CREDITS_TO_GRADUATE, yearLabel } from "../../lib/bupath/catalog";
import {
  RAIL, addCourse, countsOf, courseOf, credits, hubProgress, isFreeElective, isOpen, lockedBy, moveCourse, openArea, openSlot,
  programProgress, programsIn, programsOf, removeCourse, stats, status, stillToFit, termLoad, termOf, termStatus, type PlanState,
} from "../../lib/bupath/plan";
import { setPlan, toggleDone, usePlan } from "../../lib/bupath/store";
import { AvenueMark } from "./logo";
import { Bar, CoursePicker, KindTag, Mark, STATUS_TEXT, SW, StackBar } from "./ui";

type Drag = { code: string; from: string; x: number; y: number; ox: number; oy: number; w: number; h: number; to?: string; before?: string };
function rowPrograms(s: PlanState, code: string) {
  if (isOpen(code)) return isFreeElective(code) ? [] : ["BU Hub"];
  return [...programsOf(s, code), ...(courseOf(s, code)?.hub.length ? ["BU Hub"] : [])];
}

export function PlanView() {
  const s = usePlan();
  const [sel, setSel] = useState<string | null>(null);
  const [hl, setHl] = useState("");
  const [preOpen, setPreOpen] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const HL = ["", ...programsIn(s).map((p) => p.name), "BU Hub"];
  const dragRef = useRef<Drag | null>(null);
  const dropRect = useRef<{ code: string; left: number; top: number } | null>(null);
  const main = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const d = dropRect.current;
    if (!d) return;
    dropRect.current = null;
    const el = main.current?.ownerDocument.querySelector<HTMLElement>(`[data-code="${CSS.escape(d.code)}"]`);
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const b = el.getBoundingClientRect();
    el.animate([{ transform: `translate(${d.left - b.left}px,${d.top - b.top}px)` }, { transform: "none" }], { duration: 280, easing: "cubic-bezier(.16,1,.3,1)" });
  }, [s]);

  function onRowDown(e: RPointerEvent<HTMLElement>, code: string, from: string) {
    if (e.button !== 0) return;
    const row = e.currentTarget, r = row.getBoundingClientRect(), sx = e.clientX, sy = e.clientY;
    let started = false;
    const move = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        started = true;
        document.body.classList.add("dragging");
      }
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      const term = el?.closest<HTMLElement>("[data-term]");
      let to: string | undefined, before: string | undefined;
      if (term && term.dataset.drop !== "no") {
        to = term.dataset.term;
        const rows = [...term.querySelectorAll<HTMLElement>("[data-code]")].filter((x) => x.dataset.code !== code);
        before = rows.find((x) => { const b = x.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; })?.dataset.code;
      }
      const d = { code, from, x: ev.clientX, y: ev.clientY, ox: sx - r.left, oy: sy - r.top, w: r.width, h: r.height, to, before };
      dragRef.current = d;
      setDrag(d);
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      document.body.classList.remove("dragging");
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!started) { setSel((cur) => (cur === code ? null : code)); return; }
      if (d?.to) {
        dropRect.current = { code, left: d.x - d.ox, top: d.y - d.oy };
        setPlan((st) => moveCourse(st, code, d.to!, d.before));
      }
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  }

  function rowEl(code: string, termName: string) {
    const open = isOpen(code), st = status(s, code), lock = lockedBy(s, code), c = courseOf(s, code);
    const traced = !!hl && rowPrograms(s, code).includes(hl);
    const lifted = drag?.code === code;
    return (
      <div
        key={code}
        data-code={code}
        role="button"
        tabIndex={0}
        aria-pressed={sel === code}
        className={`crow${open ? " opn" : ""}${lock ? " locked" : ""}${sel === code ? " sel" : ""}${traced ? " traced" : ""}${lifted ? " lifted" : ""}`}
        onPointerDown={(e) => onRowDown(e, code, termName)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSel(sel === code ? null : code); } }}
      >
        <span className="trace" />
        <Mark s={lock ? "lock" : st} />
        <span className="code">{open ? (isFreeElective(code) ? "Open" : "BU Hub") : code}</span>
        <span className="ttl">{open ? openArea(code) : c?.title}</span>
        <span className="ic">{!open && programsOf(s, code).length > 1 && <Link2 strokeWidth={SW} aria-label="Counts toward two programs" />}</span>
        <span className="cr">{open ? 4 : c?.credits}</span>
        {lock && <span className="why">Needs {lock} in an earlier term</span>}
      </div>
    );
  }

  function rowsWithSlot(termName: string, list: string[]) {
    const out = list.map((k) => rowEl(k, termName));
    if (drag?.to === termName) {
      const i = drag.before ? list.indexOf(drag.before) : -1;
      const slot = <div key="__slot" className="slot" style={{ height: drag.h - 8 }} />;
      if (i >= 0) out.splice(i, 0, slot); else out.push(slot);
    }
    return out;
  }

  function termCard(name: string) {
    const t = s.terms.find((x) => x.name === name)!;
    const list = s.rows[name] ?? [];
    const ts = termStatus(s, name), cr = credits(s, list), load = termLoad(s, name, list);
    return (
      <section key={name} data-term={name} className={`term${t.summer ? " summer" : ""}${load ? " " + load : ""}${drag?.to === name ? " drop" : ""}`}>
        <div className="th">
          <h3>{name}</h3>
          {ts === "prog" && <span className="now"><i />Now</span>}
          {t.abroad && <span className="abroad"><Plane strokeWidth={SW} />{t.abroad}</span>}
          <span className="tc">
            {load === "heavy" && <TriangleAlert strokeWidth={SW} aria-label="Heavy term, over 18 credits" />}
            {load === "light" && <CircleMinus strokeWidth={SW} aria-label="Light term, under 16 credits" />}
            {cr} credits
          </span>
        </div>
        {rowsWithSlot(name, list)}
        {adding === name ? (
          <div className="add-pick">
            <CoursePicker s={s} label={`Add a course to ${name}`} autoFocus onPick={(k) => { setPlan((st) => addCourse(st, k, name)); setAdding(null); }} />
            <div className="row add-f">
              <button className="btn s q" onClick={() => { setPlan((st) => ({ ...st, rows: { ...st.rows, [name]: [...(st.rows[name] ?? []), openSlot("Free elective")] } })); setAdding(null); }}><Plus strokeWidth={SW} />Open slot</button>
              <button className="btn s q" onClick={() => setAdding(null)}>Done</button>
            </div>
          </div>
        ) : (
          <button className="add" onClick={() => setAdding(name)}>
            <Plus strokeWidth={SW} />Add course
          </button>
        )}
      </section>
    );
  }

  const pre = s.terms[0];
  const preList = s.rows[pre.name] ?? [];
  const years = [...new Set(s.terms.filter((t) => !t.pre).map((t) => t.year))];
  const lastYear = years[years.length - 1];
  const ghost = drag && drag.x !== undefined ? drag : null;

  return (
    <div className="pv">
      <div className="pv-bar">
        <div className="seg" role="group" aria-label="Highlight courses">
          {HL.map((p) => (
            <button key={p || "all"} aria-pressed={hl === p} onClick={() => setHl(p)}>
              {p || "All"}<KindTag program={p} />
            </button>
          ))}
        </div>
        <span className="sm mu">{s.terms[1]?.name} to {s.graduation} · {CREDITS_TO_GRADUATE} credits</span>
      </div>
      <div className="pv-body">
        <div className="pv-main" ref={main}>
          <button className="pre-row" aria-expanded={preOpen} onClick={() => setPreOpen(!preOpen)}>
            <Mark s="done" small /><span>Before BU</span>
            <span className="sm mu">{credits(s, preList)} credits · AP, transfer and test credit</span>
            <ChevronDown className="chev" strokeWidth={SW} />
          </button>
          <div className={`exp${preOpen ? " open" : ""}`} inert={!preOpen}>
            <div>
              <section className="term pre-term" data-term={pre.name} data-drop="no">
                <div className="th"><h3>Before BU</h3><span className="tc">{credits(s, preList)} credits</span></div>
                {preList.map((k) => rowEl(k, pre.name))}
              </section>
            </div>
          </div>
          {years.map((y) => {
            const ts = s.terms.filter((t) => t.year === y);
            const regular = ts.filter((t) => !t.summer);
            const summers = ts.filter((t) => t.summer);
            const shown = summers.filter((t) => (s.rows[t.name] ?? []).length || s.summers.includes(t.name));
            const hidden = summers.filter((t) => !shown.includes(t));
            return (
              <div className="yr" key={y}>
                <div className="yr-h">
                  <span className="yr-n">Year {y}</span>
                  <span className="sm mu">{yearLabel(s.terms, y)}</span>
                  {y < lastYear && hidden.length > 0 && (
                    <button className="addsum" onClick={() => setPlan((st) => ({ ...st, summers: [...st.summers, hidden[0].name] }))}>
                      <Plus strokeWidth={SW} />Summer
                    </button>
                  )}
                </div>
                <div className="yr-t">{regular.map((t) => termCard(t.name))}{shown.map((t) => termCard(t.name))}</div>
              </div>
            );
          })}
          <div className="grad">
            <AvenueMark animate={false} />
            <div><div className="h3">Graduation</div><div className="sm mu">{s.graduation}</div></div>
          </div>
        </div>
        <aside className="pv-rail" aria-label="Details">
          {sel && (termOf(s, sel) ? <CourseDetail s={s} code={sel} onClose={() => setSel(null)} /> : null)}
          {(!sel || !termOf(s, sel)) && <Overview s={s} />}
          <section className="term" data-term={RAIL}>
            <div className="th"><h3>To place</h3><span className="tc">{(s.rows[RAIL] ?? []).length} open</span></div>
            {rowsWithSlot(RAIL, s.rows[RAIL] ?? [])}
          </section>
        </aside>
      </div>
      {ghost && (
        <div className="ghost crow" style={{ left: ghost.x - ghost.ox, top: ghost.y - ghost.oy, width: ghost.w }} aria-hidden="true">
          <Mark s={status(s, ghost.code)} />
          <span className="code">{isOpen(ghost.code) ? (isFreeElective(ghost.code) ? "Open" : "BU Hub") : ghost.code}</span>
          <span className="ttl">{isOpen(ghost.code) ? openArea(ghost.code) : courseOf(s, ghost.code)?.title}</span>
          <span className="cr">4</span>
        </div>
      )}
    </div>
  );
}

function Overview({ s }: { s: PlanState }) {
  const st = stats(s), hub = hubProgress(s), fit = stillToFit(s);
  const groups: [React.ReactNode, number, number, string][] = [
    [s.college, st.d, st.goal, "credits"],
    ...programProgress(s).map(({ program, done, need }) => [<>{program.name}<KindTag kind={program.kind} /></>, done, need, "courses"] as [React.ReactNode, number, number, string]),
    ["BU Hub", hub.done, hub.total, "units"],
  ];
  const planned = st.d + st.p + st.pl + st.o;
  return (
    <div className="cd">
      <div className="h2">{planned >= st.goal ? `On track for ${s.graduation}` : `${st.goal - planned} credits to plan`}</div>
      <div className="sm mu" style={{ margin: "2px 0 12px" }}>{st.d} done · {st.p} in progress · {st.pl} planned · {st.o} open</div>
      <StackBar {...st} />
      <div className="legend"><span><i className="lg s-d" />Done</span><span><i className="lg s-p" />In progress</span><span><i className="lg s-pl" />Planned</span></div>
      <h5>Requirements</h5>
      <div className="gp">
        {groups.map(([n, d, t, u], i) => (
          <div className="gp-r" key={i}>
            <div className="row"><span>{n}</span><span className="sm mu">{d} of {t} {u}</span></div>
            <Bar value={d} total={t} mini />
          </div>
        ))}
      </div>
      {fit.length > 0 && (
        <>
          <h5>Still to fit in</h5>
          <ul>{fit.map((f) => <li key={f}><Mark s="left" small />{f}</li>)}</ul>
        </>
      )}
    </div>
  );
}

function CourseDetail({ s, code, onClose }: { s: PlanState; code: string; onClose: () => void }) {
  const [menu, setMenu] = useState(false);
  const term = termOf(s, code)!;
  const open = isOpen(code);
  const moveTo = (to: string) => { setPlan((st) => moveCourse(st, code, to)); setMenu(false); };
  const targets = [...s.terms.filter((t) => !t.pre).map((t) => t.name), RAIL];
  const actions = (
    <>
      <div className="row" style={{ marginTop: 14 }}>
        <button className="btn s" aria-expanded={menu} onClick={() => setMenu(!menu)}><ArrowRightLeft strokeWidth={SW} />Move to</button>
        {!open && <button className="btn s q" onClick={() => toggleDone(code)}>{s.done.includes(code) ? "Mark not done" : "Mark done"}</button>}
        <button className="btn s q" onClick={() => { setPlan((st) => removeCourse(st, code)); onClose(); }}><X strokeWidth={SW} />Remove</button>
      </div>
      {menu && (
        <div className="menu" role="menu">
          {targets.map((t) => <button key={t} role="menuitem" aria-current={t === term} onClick={() => moveTo(t)}>{t}<span className="sm mu">{credits(s, s.rows[t] ?? [])} credits</span></button>)}
        </div>
      )}
    </>
  );

  if (open) {
    const a = openArea(code), hub = !isFreeElective(code);
    return (
      <div className="cd">
        <div className="cd-h"><span className="code">{hub ? "BU Hub" : "Open slot"}</span><button className="ib" onClick={onClose} aria-label="Close"><X strokeWidth={SW} /></button></div>
        <div className="h2">{a}</div>
        <div className="sm mu">4 credits · {term}</div>
        <h5>Fill this slot</h5>
        <CoursePicker key={code} s={s} area={hub ? a : undefined} label={`Find a course for ${a}`} onPick={(k) => { setPlan((st) => addCourse(st, k, term, code)); onClose(); }} />
        {actions}
      </div>
    );
  }

  const c = courseOf(s, code)!, st = status(s, code), counts = countsOf(s, code), grade = s.grades[code];
  return (
    <div className="cd">
      <div className="cd-h"><span className="code">{code}</span><button className="ib" onClick={onClose} aria-label="Close"><X strokeWidth={SW} /></button></div>
      <div className="h2">{c.title}</div>
      <div className="sm mu">{c.credits} credits · {term} · {STATUS_TEXT[st]}{grade ? ` · ${grade}` : ""}</div>
      <h5>Counts toward</h5>
      <ul>
        {counts.length
          ? counts.map(([p, r]) => <li key={p + r}><Mark s={st} small />{p}<KindTag program={p} /><span className="mu">{r}</span></li>)
          : <li><span className="tag">Elective</span></li>}
      </ul>
      {c.hub.length > 0 && (
        <>
          <h5>BU Hub</h5>
          <div className="row" style={{ gap: 6 }}>{c.hub.map((h) => <span key={h} className="tag hub">{h}</span>)}</div>
        </>
      )}
      {c.prereq && (
        <>
          <h5>Before this</h5>
          <ul><li><Mark s={termOf(s, c.prereq) ? status(s, c.prereq) : "left"} small /><span className="code">{c.prereq}</span>{courseOf(s, c.prereq)?.title}</li></ul>
        </>
      )}
      {actions}
    </div>
  );
}
