"use client";

import { useState } from "react";
import { Check, ChevronDown, Link2, Plus } from "lucide-react";
import { CATALOG, HUB, honorsFor } from "../../lib/bupath/catalog";
import {
  RAIL, countsOf, courseOf, credits, gpa, hubAreaCourses, hubProgress, kindOf, programProgress, programsOf, reqStatus, sharedCourses, slotsFor, stats, status, termOf,
} from "../../lib/bupath/plan";
import { setPlan, usePlan } from "../../lib/bupath/store";
import { Bar, KindTag, Mark, Slots, StackBar, SW } from "./ui";

export function ProgressView() {
  const s = usePlan();
  const [openRq, setOpenRq] = useState<string[]>([]);
  const st = stats(s), hub = hubProgress(s), progs = programProgress(s), shared = sharedCourses(s);
  const cur = (s.current && s.rows[s.current]) || [];
  const g = gpa(s), majors = s.programs.filter((id) => id.endsWith("-major")).length;
  const planned = st.d + st.p + st.pl + st.o;
  const toggleRq = (id: string) => setOpenRq((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]));

  return (
    <div className="page">
      <div className="page-h"><h1 className="h1">Progress</h1><span className="sm mu">Graduation {s.graduation}</span></div>
      <div className="stats">
        <div className="stat"><span className="sm mu">Credits</span><span className="h2">{st.d} <span className="sm mu">of {st.goal} done</span></span><StackBar {...st} /></div>
        <div className="stat"><span className="sm mu">BU Hub units</span><span className="h2">{hub.done} <span className="sm mu">of {hub.total} done</span></span><Bar value={hub.done} total={hub.total} /></div>
        <div className="stat"><span className="sm mu">This term</span><span className="h2">{s.current}</span><span className="sm">{cur.length} courses · {credits(s, cur)} credits</span></div>
        <div className="stat"><span className="sm mu">Graduation</span><span className="h2">{s.graduation}</span><span className="sm">{planned >= st.goal ? "On track" : `${st.goal - planned} credits to plan`}</span></div>
      </div>

      <div className="pg-cols">
        <div className="pg-main">
          <section className="term">
            <div className="th"><h2 className="h3">{s.college}</h2><span className="tc">College</span></div>
            <div className="rq"><Mark s="prog" /><span className="rq-n"><span>Credits</span><span className="sm mu">128 to graduate</span></span><Bar value={st.d} total={st.goal} mini /><span className="sm mu rq-c">{st.d} of {st.goal}</span><span /></div>
            <div className="rq"><Mark s="prog" /><span className="rq-n"><span>BU Hub</span><span className="sm mu">All {hub.total} units</span></span><Bar value={hub.done} total={hub.total} mini /><span className="sm mu rq-c">{hub.done} of {hub.total}</span><span /></div>
            {g && <div className="rq"><Mark s={Number(g) >= 2 ? "done" : "prog"} /><span className="rq-n"><span>Cumulative GPA</span><span className="sm mu">2.00 or higher</span></span><span /><span className="sm mu rq-c">{g}</span><span /></div>}
            <div className="rq"><Mark s={majors ? "done" : "left"} /><span className="rq-n"><span>Major</span><span className="sm mu">At least one declared</span></span><span /><span className="sm mu rq-c">{majors ? "Declared" : "Choose one"}</span><span /></div>
          </section>

          {progs.map(({ program: P, done, need }) => (
            <section className="term" key={P.name}>
              <div className="th"><h2 className="h3">{P.name}</h2><KindTag program={P.name} /><span className="tc">{P.degree ?? ""}</span></div>
              <div className="pc-bar"><Bar value={done} total={need} /><span className="sm mu">{done} of {need} courses done</span></div>
              {P.items.map((it) => {
                const id = P.name + it.name, { slots } = slotsFor(s, it), rs = reqStatus(slots), open = openRq.includes(id);
                const dn = slots.filter((x) => x === "done").length;
                return (
                  <div key={id}>
                    <button className="rq" aria-expanded={open} onClick={() => toggleRq(id)}>
                      <Mark s={rs} />
                      <span className="rq-n"><span>{it.name}</span><span className="sm mu">{it.rule}</span></span>
                      <Slots slots={slots} />
                      <span className="sm mu rq-c">{dn} of {it.need}</span>
                      <ChevronDown className="chev" strokeWidth={SW} />
                    </button>
                    <div className={`exp${open ? " open" : ""}`} inert={!open}>
                      <div>
                        <ul className="rq-l">
                          {it.options.map((o) => {
                            const where = termOf(s, o), other = programsOf(s, o).filter((x) => x !== P.name);
                            return (
                              <li key={o}>
                                {where ? <Mark s={status(s, o)} small /> : <Mark s="alt" small />}
                                <span className="code">{o}</span>
                                <span className="ttl">{CATALOG[o]?.title}</span>
                                <span className="sm mu">{where ?? "Option"}</span>
                                {other.length > 0 ? <span className="tag"><Link2 strokeWidth={SW} />Also {other[0]} {(kindOf(s, other[0]) ?? "").toLowerCase()}</span> : <span />}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    </div>
                  </div>
                );
              })}
              {P.share && progs.length > 1 && (() => {
                const used = shared.filter((k) => programsOf(s, k).includes(P.name)).length;
                return (
                  <div className="rq-rule"><Link2 strokeWidth={SW} /><span>Shared with your major</span><Slots slots={Array.from({ length: P.share }, (_, i) => (i < used ? "prog" : "left"))} /><span className="sm mu">{used} of {P.share}</span></div>
                );
              })()}
            </section>
          ))}

          <section className="term hon">
            <div className="th"><h2 className="h3">Honors</h2><span className="tc">Optional</span></div>
            {honorsFor(s.programs).map((H) => {
              const on = s.honors.includes(H.id);
              return (
                <div className="hon-r" key={H.id}>
                  <div className="hon-h">
                    <span className="rq-n"><span>{H.name}</span><span className="sm mu">{H.sub}</span></span>
                    <button className="btn s" aria-pressed={on} onClick={() => setPlan((p) => ({ ...p, honors: on ? p.honors.filter((x) => x !== H.id) : [...p.honors, H.id] }))}>
                      {on ? <><Check strokeWidth={SW} />Added</> : <><Plus strokeWidth={SW} />Add</>}
                    </button>
                  </div>
                  <div className={`exp${on ? " open" : ""}`} inert={!on}>
                    <div>
                      {H.items.map(([n, r, k]) => (
                        <div className="rq" key={n}><Mark s="left" /><span className="rq-n"><span>{n}</span><span className="sm mu">{r}</span></span><Slots slots={Array(k).fill("left")} /><span className="sm mu rq-c">0 of {k}</span><span /></div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </section>
        </div>

        <aside className="pg-rail">
          {shared.length > 0 && <section className="term">
            <div className="th"><h2 className="h3">Counting twice</h2><span className="tc">{shared.length} {shared.length === 1 ? "course" : "courses"}</span></div>
            {shared.map((k) => (
              <div className="tw" key={k}>
                <div className="row"><span className="code">{k}</span><span>{courseOf(s, k)?.title}</span></div>
                <ul>{countsOf(s, k).map(([p, r]) => <li key={p}><Mark s={status(s, k)} small />{p}<KindTag program={p} /><span className="mu">{r}</span></li>)}</ul>
              </div>
            ))}
          </section>}
          <section className="term">
            <div className="th"><h2 className="h3">Marks</h2></div>
            <ul className="lg-l">
              <li><Mark s="done" small />Done</li><li><Mark s="prog" small />In progress</li><li><Mark s="plan" small />In your plan</li>
              <li><Mark s="left" small />Left to place</li><li><Mark s="alt" small />Option</li>
            </ul>
          </section>
        </aside>
      </div>

      <section className="term hubmap">
        <div className="th"><h2 className="h3">BU Hub</h2><span className="tc">{hub.done} of {hub.total} units done</span></div>
        <div className="hgrid">
          {HUB.map(([g, areas]) => (
            <div className="hg" key={g}>
              <h4>{g}</h4>
              {areas.map(([a, n]) => {
                const sup = hubAreaCourses(s, a);
                const slotsWhere = [...Object.entries(s.rows)].flatMap(([t, l]) => l.filter((k) => k.startsWith(`ph:${a}#`)).map(() => (t === RAIL ? "To place" : t)));
                return (
                  <div className="ha" key={a}>
                    <span>{a}</span>
                    <span className="hcs">
                      {Array.from({ length: n }, (_, i) => sup[i]
                        ? <span className="hc" key={i}><Mark s={status(s, sup[i])} small /><span className="code">{sup[i].replace("CAS ", "")}</span></span>
                        : <span className="hc" key={i}><Mark s="left" small /><span className="mu">{slotsWhere.shift() ?? "Left"}</span></span>)}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
