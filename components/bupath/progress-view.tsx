"use client";

import { useMemo, useState } from "react";
import { ChevronDown, Link2 } from "lucide-react";
import type { AuditResult } from "../../lib/bupath/api";
import { useCourseInfo } from "../../lib/bupath/courses";
import { LAYER_LABEL, shortProgramName } from "../../lib/bupath/labels";
import { graduationOf, programsCounting, termAt, termLabel, type PlanState, type Setup, type Status } from "../../lib/bupath/model";
import { useApp, useCheck } from "../../lib/bupath/store";
import { Bar, ErrorNote, IssueList, KindTag, Loading, Mark, StackBar, SW, type MarkKind } from "./ui";

type SetAudit = AuditResult["sets"][number];
type Node = SetAudit["root"];

const NODE_MARK: Record<string, MarkKind | null> = {
  satisfied: "done", in_progress: "prog", in_plan: "plan", missing: "left", unresolved: "review", not_chosen: "alt", info: null,
};
const NODE_TEXT: Record<string, string> = {
  satisfied: "Satisfied", in_progress: "In progress", in_plan: "In your plan", missing: "Still needed", unresolved: "Needs an advisor’s review", not_chosen: "Another option", info: "",
};
/* majors and minors first, then honors, college, BU and the BU Hub */
const LAYER_ORDER = ["major", "minor", "special", "college", "university", "hub"];

export function ProgressView() {
  const { plan, setup } = useApp() as { plan: PlanState; setup: Setup };
  const check = useCheck();
  const a = plan.audit;
  const status = useMemo(() => courseStatus(setup, plan), [setup, plan]);
  const codes = useMemo(() => (a ? [...new Set(a.assignments.map((x) => x.code))] : []), [a]);
  const info = useCourseInfo(codes);

  if (!a) {
    return (
      <div className="page">
        <div className="page-h"><h1 className="h1">Progress</h1></div>
        {check.state === "error" ? <ErrorNote onRetry={check.retry}>{check.error}</ErrorNote> : <Loading>Running your BU degree audit</Loading>}
      </div>
    );
  }

  const goal = plan.requirements.totalCredits;
  const { completed: d, inProgress: p, planned: pl, total } = a.credits;
  const hub = a.sets.find((s) => s.layer === "hub");
  const sets = [...a.sets].sort((x, y) => LAYER_ORDER.indexOf(x.layer) - LAYER_ORDER.indexOf(y.layer));
  const shared = codes.filter((c) => programsCounting(a, c).length > 1);
  const grad = graduationOf(plan);
  const now = termAt(new Date());

  return (
    <div className="page">
      <div className="page-h">
        <h1 className="h1">Progress</h1>
        <span className="row">{check.state === "checking" && <Loading inline>Updating</Loading>}<span className="sm mu">Graduation {grad ? termLabel(grad) : "still to plan"}</span></span>
      </div>
      {check.state === "error" && <ErrorNote onRetry={check.retry}>{check.error}</ErrorNote>}
      <div className="stats">
        <div className="stat"><span className="sm mu">Credits</span><span className="h2">{d} <span className="sm mu">of {goal} done</span></span><StackBar d={d} p={p} pl={pl} goal={goal} /></div>
        <div className="stat"><span className="sm mu">Requirements</span><span className="h2">{a.under.requirementCredits ? `${a.under.requirementCredits}` : "All placed"} {a.under.requirementCredits > 0 && <span className="sm mu">credits still needed</span>}</span><span className="sm">{a.freeElectives.remaining} credits of free electives to choose</span></div>
        <div className="stat"><span className="sm mu">BU Hub</span><span className="h2">{hub ? NODE_TEXT[hub.status] : "—"}</span>{hub && <Bar value={hub.appliedCredits} total={hub.appliedCredits + hub.missingCredits} label="BU Hub" />}</div>
        <div className="stat"><span className="sm mu">All counted</span><span className="h2">{total} <span className="sm mu">credits</span></span><span className="sm">{total >= goal ? (a.over.creditsPast128 ? `${a.over.creditsPast128} past ${goal}` : "On track") : `${goal - total} credits to plan`}</span></div>
      </div>
      {plan.requirements.issues.length > 0 && (
        <section className="term pg-note" aria-label="Notes on your programs"><div className="rv-ib"><IssueList issues={plan.requirements.issues} max={3} /></div></section>
      )}

      <div className="pg-cols">
        <div className="pg-main">
          {sets.filter((s) => s.layer !== "hub").map((s) => <SetCard key={s.setId} set={s} status={status} title={(c) => info.get(c)?.title} audit={a} />)}
        </div>
        <aside className="pg-rail">
          {shared.length > 0 && (
            <section className="term">
              <div className="th"><h2 className="h3">Counting twice</h2><span className="tc">{shared.length} {shared.length === 1 ? "course" : "courses"}</span></div>
              {shared.map((c) => (
                <div className="tw" key={c}>
                  <div className="row"><span className="code">{c}</span><span>{info.get(c)?.title}</span></div>
                  <ul>{programsCounting(a, c).map((id) => { const s = a.sets.find((x) => x.setId === id)!; return <li key={id}><Mark s={status(c)} small />{shortProgramName(s.name)}<KindTag kind={LAYER_LABEL[s.layer]} /></li>; })}</ul>
                </div>
              ))}
            </section>
          )}
          {a.over.byRequirement.length > 0 && (
            <section className="term">
              <div className="th"><h2 className="h3">Credits over</h2></div>
              <ul className="lg-l">{a.over.byRequirement.map((o) => <li key={o.setId + o.path}><Link2 strokeWidth={SW} aria-hidden="true" width={14} height={14} />{o.label}<span className="mu">+{o.credits}</span></li>)}</ul>
            </section>
          )}
          <section className="term">
            <div className="th"><h2 className="h3">Marks</h2></div>
            <ul className="lg-l">
              <li><Mark s="done" small />Done or satisfied</li><li><Mark s="prog" small />In progress</li><li><Mark s="plan" small />In your plan</li>
              <li><Mark s="left" small />Still needed</li><li><Mark s="review" small />Needs an advisor’s review</li><li><Mark s="alt" small />Another option</li>
            </ul>
          </section>
          <p className="sm mu">Audit as of {termLabel(now)}</p>
        </aside>
      </div>

      {hub && <HubMap set={hub} status={status} />}
    </div>
  );
}

/** Done, in progress or planned, from the student's own courses. */
function courseStatus(setup: Setup, plan: PlanState): (code: string) => Status {
  const m = new Map<string, Status>();
  for (const t of plan.terms) for (const it of t.items) if (it.code) m.set(it.code, "plan");
  for (const e of setup.history) {
    if (e.status === "completed") m.set(e.code, "done");
    else if (e.status === "in_progress" && m.get(e.code) !== "done") m.set(e.code, "prog");
  }
  return (c) => m.get(c) ?? "left";
}

function SetCard({ set, status, title, audit }: { set: SetAudit; status: (c: string) => Status; title: (c: string) => string | undefined; audit: AuditResult }) {
  const need = set.appliedCredits + set.missingCredits + set.unresolvedCredits;
  const kind = LAYER_LABEL[set.layer];
  const mark = NODE_MARK[set.status] ?? "plan";
  const under = audit.under.bySet.find((u) => u.setId === set.setId);
  const kids = set.root.children ?? [];
  return (
    <section className="term">
      <div className="th"><Mark s={mark} label={NODE_TEXT[set.status]} /><h2 className="h3">{set.layer === "college" ? set.name.split(":")[0] : set.name}</h2><KindTag kind={kind} /><span className="tc">{NODE_TEXT[set.status]}</span></div>
      <div className="pc-bar">
        <Bar value={set.appliedCredits} total={need || 1} label={set.name} />
        <span className="sm mu">{set.appliedCredits} of {need} credits{under && under.credits > 0 ? ` · ${under.credits} to go` : ""}{set.overCredits ? ` · ${set.overCredits} over` : ""}</span>
      </div>
      {kids.length ? kids.map((n) => <NodeRow key={n.path} n={n} depth={0} status={status} title={title} />) : <NodeRow n={set.root} depth={0} status={status} title={title} />}
    </section>
  );
}

function NodeRow({ n, depth, status, title }: { n: Node; depth: number; status: (c: string) => Status; title: (c: string) => string | undefined }) {
  const kids = (n.children ?? []).filter((c) => c.status !== "info" || (c.reason && c.type !== "exclusion"));
  const chosen = kids.filter((c) => c.status !== "not_chosen");
  const others = kids.filter((c) => c.status === "not_chosen");
  const [open, setOpen] = useState(depth === 0 && n.status !== "satisfied" && n.status !== "not_chosen");
  const [showOthers, setShowOthers] = useState(false);

  /* lists of courses that count elsewhere stay out of the way */
  if (n.status === "info" && n.type === "exclusion") return null;
  if (n.status === "info") {
    return <div className="rq rq-info" style={{ paddingLeft: 14 + depth * 24 }}><span /><span className="sm mu">{n.label}: {n.reason}</span></div>;
  }
  const mark = NODE_MARK[n.status] ?? "plan";
  const credits = n.neededCredits ? `${Math.min(n.appliedCredits, n.neededCredits)} of ${n.neededCredits}` : n.appliedCredits ? `${n.appliedCredits}` : "";
  const leafCourses = kids.length ? [] : n.appliedCourses;
  const hasBody = kids.length > 0 || leafCourses.length > 0 || n.status === "unresolved" || n.status === "missing";
  const head = (
    <>
      <Mark s={mark} label={NODE_TEXT[n.status]} />
      <span className="rq-n"><span>{n.label}</span><span className="sm mu">{NODE_TEXT[n.status]}{n.overCredits ? ` · ${n.overCredits} credits over` : ""}{n.missingCredits ? ` · ${n.missingCredits} credits to go` : ""}</span></span>
      <span />
      <span className="sm mu rq-c">{credits}</span>
      {hasBody ? <ChevronDown className="chev" strokeWidth={SW} /> : <span />}
    </>
  );
  return (
    <div>
      {hasBody
        ? <button className={`rq${kids.length ? " rq-sec" : ""}`} style={{ paddingLeft: 14 + depth * 24 }} aria-expanded={open} onClick={() => setOpen(!open)}>{head}</button>
        : <div className="rq" style={{ paddingLeft: 14 + depth * 24 }}>{head}</div>}
      {hasBody && (
        <div className={`exp${open ? " open" : ""}`} inert={!open}>
          <div>
            {(leafCourses.length > 0 || (!kids.length && n.reason)) && (
              <ul className="rq-l" style={{ paddingLeft: 46 + depth * 24 }}>
                {leafCourses.map((c) => (
                  <li key={c}><Mark s={status(c)} small /><span className="code">{c}</span><span className="ttl">{title(c) ?? ""}</span><span className="sm mu">{status(c) === "done" ? "Done" : status(c) === "prog" ? "In progress" : "In your plan"}</span><span /></li>
                ))}
                {!kids.length && (n.status === "missing" || n.status === "unresolved") && <li className="rq-why"><span /><span className="sm mu">{n.reason}</span></li>}
              </ul>
            )}
            {chosen.map((c) => <NodeRow key={c.path} n={c} depth={depth + 1} status={status} title={title} />)}
            {others.length > 0 && (
              <>
                <button className="rq rq-alt" style={{ paddingLeft: 14 + (depth + 1) * 24 }} aria-expanded={showOthers} onClick={() => setShowOthers(!showOthers)}>
                  <Mark s="alt" small /><span className="rq-n"><span className="sm">{others.length} other {others.length === 1 ? "option" : "options"}</span></span><span /><span /><ChevronDown className="chev" strokeWidth={SW} />
                </button>
                {showOthers && others.map((c) => <NodeRow key={c.path} n={c} depth={depth + 1} status={status} title={title} />)}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** BU Hub areas from the audit's chosen path: one block per group, one line per area. */
function HubMap({ set, status }: { set: SetAudit; status: (c: string) => Status }) {
  let root = set.root;
  while (root.children?.length && root.type === "one_of") root = root.children.find((c) => c.status !== "not_chosen") ?? root.children[0];
  const groups = (root.children ?? []).filter((g) => g.status !== "info");
  return (
    <section className="term hubmap">
      <div className="th"><Mark s={NODE_MARK[set.status] ?? "plan"} label={NODE_TEXT[set.status]} /><h2 className="h3">BU Hub</h2><span className="tc">{root.label} · {set.appliedCredits} of {set.appliedCredits + set.missingCredits} credits</span></div>
      <div className="hgrid">
        {groups.map((g) => {
          const areas = g.children?.length ? g.children.filter((x) => x.status !== "info") : [g];
          return (
            <div className="hg" key={g.path}>
              <h4>{g.label}</h4>
              {areas.map((ar) => (
                <div className="ha" key={ar.path}>
                  <span className="row" style={{ gap: 8, flexWrap: "nowrap" }}><Mark s={NODE_MARK[ar.status] ?? "plan"} small label={NODE_TEXT[ar.status]} />{ar.label}</span>
                  <span className="hcs">
                    {ar.appliedCourses.length
                      ? ar.appliedCourses.map((c) => <span className="hc" key={c}><span className="code">{c}</span><Mark s={status(c)} small /></span>)
                      : <span className="hc"><span className="mu">{NODE_TEXT[ar.status]}</span></span>}
                  </span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}
