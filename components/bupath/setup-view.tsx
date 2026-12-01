"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, EllipsisVertical, FileText, MessagesSquare, Pencil, PencilLine, Plane, Sprout, Trash2, TriangleAlert, Upload } from "lucide-react";
import { api, errorText, type CapacityResult, type InputIssue, type LateOption, type LatePlan, type ProgramSummary, type StudentInput, type TranscriptResponse } from "../../lib/bupath/api";
import { rememberCourses } from "../../lib/bupath/courses";
import { KIND_LABEL, schoolName, schoolShort, shortProgramName } from "../../lib/bupath/labels";
import {
  blankSetup, catalogYearFor, entersAsTransfer, entryFromHistory, entryOptions, finishLabel, finishStrm, yearsAtBU, yearsBefore, creditCounts, abroadTermsOf, AP_COURSES, BEFORE_SOURCES, IB_COURSES, fromEngine, historyFromTranscript, historyStatus, historyStatusText,
  honorsOffered, newId, nextTerm, parseStrm, termAt, termLabel, toStudent, yearOfStudy, type HistoryEntry, type Setup, type Years,
} from "../../lib/bupath/model";
import { commitPlan, setSetup, useApp, useHydrated } from "../../lib/bupath/store";
import { useAsync } from "../../lib/bupath/use-async";
import type { CourseSource, Strm } from "../../lib/engine/types";
import { bulletinYearFor, fieldOf } from "../../lib/engine/requirements";
import { Brand, PlanMenu } from "./app-header";
import { Checkbox, Combobox, Listbox } from "./fields";
import { Privacy } from "./home-view";
import { CoursePicker, ErrorNote, IssueList, IssueMark, KindTag, Loading, Mark, SW } from "./ui";

const STEPS = ["Transcript", "Programs", "Review"];
const BEFORE = "Before BU";
/** "CAS MA 123"; AP and IB credit with no listed BU equivalent carries the exam name instead. */
const BU_CODE = /^[A-Z]{2,4} [A-Z]{2,4} \w+$/;

export function SetupView() {
  const hydrated = useHydrated();
  if (!hydrated) return <header className="top"><Brand /></header>;
  return <SetupSteps />;
}

/** A term abroad as the chooser names it: "Fall 2028", or "Summer 2029" for a summer program. */
const abroadTermLabel = (t: Strm) => (t.endsWith("5") ? `Summer ${parseStrm(t).year}` : termLabel(t));

/** Programs for the chooser, loaded once per visit. */
function usePrograms() {
  useEffect(() => void api.warm(), []);
  return useAsync("programs", (signal) => api.programs(signal));
}

function SetupSteps() {
  const { setup: saved, plan } = useApp();
  const router = useRouter();
  const [now] = useState(() => new Date());
  const [step, setStep] = useState(0);
  const [hadPlan] = useState(!!plan);
  const [furthest, setFurthest] = useState(() => (plan || saved?.majors.length ? 2 : 0));
  useEffect(() => { router.prefetch("/plan"); }, [router]);

  const setup: Setup = saved ?? blankSetup(now);
  const update = (patch: Partial<Setup>) => setSetup((cur) => ({ ...(cur ?? setup), ...patch }));
  const [openOptional, setOpenOptional] = useState(false);
  const go = (i: number, optional = false) => { setOpenOptional(optional); setStep(i); setFurthest((f) => Math.max(f, i)); window.scrollTo({ top: 0 }); };
  const ready = setup.majors.length > 0;
  const canGo = (i: number) => i !== step && i <= furthest && (i < 2 || ready);

  return (
    <>
      <header className="top"><Brand href={plan ? "/plan" : "/"} /><span className="spacer" /><PlanMenu /></header>
      <main className="narrow wide-ish">
        <ol className="stp" aria-label="Setup steps">
          {STEPS.map((x, i) => (
            <li key={x} className={i === step ? "cur" : i < furthest ? "dn" : undefined}>
              <button type="button" className="stp-b" aria-current={i === step ? "step" : undefined} disabled={!canGo(i) && i !== step} onClick={() => canGo(i) && go(i)}>
                <span className="n">{i !== step && i < furthest ? <Check strokeWidth={SW} aria-label="Done" /> : i + 1}</span>{x}
              </button>
            </li>
          ))}
        </ol>
        {step === 0 && <Transcript setup={setup} now={now} update={update} onBack={() => router.push(plan ? "/plan" : "/")} onNext={() => { update({ transcriptSeen: true }); go(1); }} />}
        {step === 1 && <Programs setup={setup} update={update} now={now} openOptional={openOptional} onBack={() => go(0)} onNext={() => go(2)} />}
        {step === 2 && <Review setup={setup} hadPlan={hadPlan} onEdit={go} onBack={() => go(1)} onBuilt={() => router.push("/plan")} />}
      </main>
    </>
  );
}

function Footer({ onBack, next, note }: { onBack: () => void; next: React.ReactNode; note?: string }) {
  return (
    <div className="row setup-f">
      <button className="btn q" type="button" onClick={onBack}>Back</button>
      <span className="setup-n">{note && <span className="sm mu">{note}</span>}{next}</span>
    </div>
  );
}

/* Edit and Delete for one course on the transcript list. */
function RowMenu({ code, onEdit, onDelete }: { code: string; onEdit: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    addEventListener("pointerdown", down); addEventListener("keydown", key);
    return () => { removeEventListener("pointerdown", down); removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div className="rmenu" ref={ref}>
      <button type="button" className="ib" aria-label={`Options for ${code}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <EllipsisVertical strokeWidth={SW} />
      </button>
      {open && (
        <div className="rmenu-m" role="menu">
          <button type="button" role="menuitem" className="opt" onClick={() => { setOpen(false); onEdit(); }}><Pencil strokeWidth={SW} />Edit</button>
          <button type="button" role="menuitem" className="opt" onClick={() => { setOpen(false); onDelete(); }}><Trash2 strokeWidth={SW} />Delete</button>
        </div>
      )}
    </div>
  );
}

/** Term choices for transcript entries: Before BU, then every term from five years back through next term. */
function pastTermOptions(now: Date): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  const y = now.getFullYear(), last = termAt(now);
  for (let k = y - 5; k <= y + 1; k++) for (const d of ["1", "5", "6", "8"]) {
    const s = `2${String(k % 100).padStart(2, "0")}${d}`;
    if (s <= last || (d === "1" && k === y + 1 && termAt(now).endsWith("8"))) out.push({ value: s, label: termLabel(s) });
  }
  /* Before BU leads for AP, IB and transfer credit, then terms newest first. */
  return [{ value: BEFORE, label: BEFORE }, ...out.reverse()];
}

/* AP exam, IB exam or transfer course, for credit from before BU. */
function SourcePick({ value, onChange }: { value: CourseSource; onChange: (v: CourseSource) => void }) {
  return (
    <Listbox label="Credit" value={BEFORE_SOURCES.find((x) => x.value === value)?.label ?? BEFORE_SOURCES[0].label} options={BEFORE_SOURCES.map((x) => x.label)}
      onChange={(v) => onChange(BEFORE_SOURCES.find((x) => x.label === v)?.value ?? "AP")} />
  );
}

/* Swap which course this is, or the term it was taken in, when the upload read it differently. */
function EditRow({ entry, terms, taken, onSave, onCancel }: { entry: HistoryEntry; terms: { value: string; label: string }[]; taken: Set<string>; onSave: (e: HistoryEntry) => void; onCancel: () => void }) {
  const [term, setTerm] = useState(entry.strm ?? BEFORE);
  const [source, setSource] = useState<CourseSource>(entry.source === "BU" || entry.source === "abroad" ? "transfer" : entry.source);
  const [pick, setPick] = useState<{ code: string; title: string; credits: number } | null>(entry.code ? { code: entry.code, title: entry.title, credits: entry.credits } : null);
  const label = (v: string) => terms.find((t) => t.value === v)?.label ?? v;
  const skip = new Set([...taken].filter((k) => k !== entry.code));
  return (
    <div className="tx-e">
      <div className="tx-e-h">
        <span className="code">{pick?.code ?? "BU course to choose"}</span><span className="ttl">{pick?.title ?? entry.printed ?? entry.title}</span>
        {pick && <span className="cr">{pick.credits} credits</span>}
      </div>
      <div className="tx-e-f">
        <div className="field">
          <span className="fl">Course</span>
          <CoursePicker label={`BU course for ${entry.printed ?? entry.title}`} skip={skip} autoFocus onPick={(c) => setPick(c)} />
        </div>
        <Listbox label="Term" value={label(term)} options={terms.map((t) => t.label)} onChange={(v) => setTerm(terms.find((t) => t.label === v)?.value ?? BEFORE)} />
        {term === BEFORE && <SourcePick value={source} onChange={setSource} />}
        <span className="row tx-e-b">
          <button type="button" className="btn s q" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn s pri" disabled={!pick} onClick={() => pick && onSave({
            ...entry, code: pick.code, title: pick.title, credits: pick.credits, printed: undefined,
            strm: term === BEFORE ? undefined : term as Strm,
            source: term === BEFORE ? source : "BU",
            // a course moved into a term that has yet to start is registered, which the engine reads as in progress
            status: term !== BEFORE && term > termAt(new Date()) && entry.status === "completed" ? "in_progress" : entry.status,
          })}>Save</button>
        </span>
      </div>
    </div>
  );
}

/* ---------- 1. Transcript ---------- */
function Transcript({ setup, now, update, onBack, onNext }: { setup: Setup; now: Date; update: (p: Partial<Setup>) => void; onBack: () => void; onNext: () => void }) {
  const cur = termAt(now);
  const terms = useMemo(() => pastTermOptions(now), [now]);
  const [addTerm, setAddTerm] = useState<string>(cur);
  const [addSource, setAddSource] = useState<CourseSource>("AP");
  const [manual, setManual] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [readError, setReadError] = useState<{ msg: string; retry: () => void } | null>(null);
  const [notes, setNotes] = useState<TranscriptResponse["issues"]>([]);
  const entries = setup.history, file = setup.transcriptFile;
  const have = new Set(entries.map((e) => e.code).filter(Boolean));
  const groups = [...new Set(entries.map((e) => e.strm ?? BEFORE))].sort((a, b) => (a === BEFORE ? -1 : b === BEFORE ? 1 : a.localeCompare(b)));
  const counted = entries.filter(creditCounts);
  const total = counted.reduce((a, e) => a + e.credits, 0);
  const pending = entries.filter((e) => !e.code).length;
  const save = (history: HistoryEntry[], patch: Partial<Setup> = {}) => {
    const entry = entryFromHistory(history, setup.entryStrm);
    update({ history, ...patch, ...(entry !== setup.entryStrm ? { entryStrm: entry, catalogYear: catalogYearFor(entry) } : {}) });
  };

  async function read(name: string, run: () => Promise<TranscriptResponse>) {
    setReading(name); setReadError(null); setNotes([]);
    try {
      const r = await run();
      const history = historyFromTranscript(r);
      if (!history.length) { setReadError({ msg: `Try the unofficial transcript from the BU Student Link, since BUPath found zero course lines in ${name}.`, retry: () => read(name, run) }); return; }
      setNotes(r.issues);
      const entry = entryFromHistory(history, setup.entryStrm);
      update({ history, transcriptFile: name, suggested: r.programs.map((p) => p.name), entryStrm: entry, catalogYear: catalogYearFor(entry) });
    } catch (e) {
      setReadError({ msg: errorText(e), retry: () => read(name, run) });
    } finally {
      setReading(null);
    }
  }
  function onFile(input: HTMLInputElement) {
    const f = input.files?.[0];
    input.value = "";
    if (f) read(f.name, () => api.transcriptFile(f));
  }
  const accept = ".pdf,application/pdf,.html,.htm,.txt,text/plain";

  return (
    <section className="setup-s" aria-labelledby="s2">
      <h1 className="h1" id="s2">Your BU courses so far</h1>
      <p className="mu lede">Start your plan with your BU courses and AP, transfer and test credit already marked done.</p>
      {reading && <div className="file"><FileText strokeWidth={SW} /><div><div>{reading}</div><Loading inline>Reading your transcript</Loading></div></div>}
      {readError && <ErrorNote onRetry={readError.retry}>{readError.msg}</ErrorNote>}
      {reading ? null : !file && !entries.length && !manual ? (
        <>
          <div className="choose">
            <label className="dz">
              <input type="file" accept={accept} className="vh" onChange={(e) => onFile(e.currentTarget)} />
              <Upload strokeWidth={SW} />
              <span>Upload your transcript</span>
              <span className="sm mu">The unofficial PDF from the BU Student Link</span>
            </label>
            <button type="button" className="dz" onClick={() => setManual(true)}>
              <PencilLine strokeWidth={SW} />
              <span>Add courses by hand</span>
              <span className="sm mu">Search the BU catalog term by term</span>
            </button>
          </div>
          <button type="button" className="btn s q new-bu" onClick={() => { const fresh = blankSetup(now).entryStrm; update({ entryStrm: fresh, catalogYear: catalogYearFor(fresh) }); onNext(); }}><Sprout strokeWidth={SW} />I&apos;m new to BU</button>
        </>
      ) : (
        <>
          {file ? (
            <div className="file">
              <FileText strokeWidth={SW} />
              <div><div>{file}</div><div className="sm mu" aria-live="polite">{counted.length} courses found{pending ? ` · ${pending} transfer ${pending === 1 ? "course" : "courses"} to match` : ""}</div></div>
              <label className="btn s">Replace<input type="file" accept={accept} className="vh" onChange={(e) => onFile(e.currentTarget)} /></label>
            </div>
          ) : (
            <label className="btn s file-up"><Upload strokeWidth={SW} />Upload your transcript<input type="file" accept={accept} className="vh" onChange={(e) => onFile(e.currentTarget)} /></label>
          )}
          {notes.length > 0 && (
            <details className="notes">
              <summary><IssueMark severity="info" small />{notes.length} transcript {notes.length === 1 ? "line" : "lines"} BUPath set aside</summary>
              <IssueList issues={notes.map((n) => ({ severity: n.kind === "uncertain" ? "warning" as const : "info" as const, code: n.kind, reason: `${n.text}: ${n.reason}` }))} max={6} />
            </details>
          )}
          <div className="add-row">
            <span className="h3">Add a course</span>
            <div className={addTerm === BEFORE ? "add-grid src" : "add-grid"}>
              <Listbox label="Term" value={terms.find((t) => t.value === addTerm)?.label ?? addTerm} options={terms.map((t) => t.label)} onChange={(v) => setAddTerm(terms.find((t) => t.label === v)?.value ?? cur)} />
              {addTerm === BEFORE && <SourcePick value={addSource} onChange={setAddSource} />}
              <div className="field">
                <span className="fl">Course</span>
                <CoursePicker key={addTerm === BEFORE ? addSource : "BU"} label="Add a course" only={addTerm !== BEFORE ? undefined : addSource === "AP" ? AP_COURSES : addSource === "IB" ? IB_COURSES : undefined} skip={have} autoFocus={manual && !entries.length} onPick={(c) => save([...entries, {
                  id: newId(), code: c.code, title: c.title, credits: c.credits, strm: addTerm === BEFORE ? undefined : addTerm,
                  source: addTerm === BEFORE ? addSource : "BU", status: addTerm === BEFORE || addTerm < cur ? "completed" : "in_progress",
                }])} />
              </div>
            </div>
          </div>
        </>
      )}

      {entries.length > 0 && (
        <div className="tx">
          <div className="tx-h"><span className="h3">Your courses</span><span className="sm mu">{counted.length} courses · {total} credits</span></div>
          {groups.map((g) => {
            const list = entries.filter((e) => (e.strm ?? BEFORE) === g);
            return (
              <section className="term" key={g}>
                <div className="th"><h3>{g === BEFORE ? BEFORE : termLabel(g)}</h3><span className="tc">{list.filter(creditCounts).reduce((a, e) => a + e.credits, 0)} credits</span></div>
                {list.map((e) => (
                  editing === e.id || (!e.code && editing === null) ? (
                    <EditRow key={e.id} entry={e} terms={terms} taken={have} onCancel={() => setEditing(e.code ? null : "")}
                      onSave={(n) => { save(entries.map((x) => (x.id === e.id ? n : x))); setEditing(null); }} />
                  ) : !e.code ? (
                    <div className="crow tx-r" key={e.id}>
                      <Mark s="left" label="BU course to choose" />
                      <span className="code">Transfer</span><span className="ttl">{e.printed ?? e.title}</span>
                      <span className="sm mu">BU course to choose</span><span className="cr">{e.credits}</span>
                      <RowMenu code={e.title} onEdit={() => setEditing(e.id)} onDelete={() => save(entries.filter((x) => x.id !== e.id))} />
                    </div>
                  ) : (
                    <div className="crow tx-r" key={e.id}>
                      <Mark s={historyStatus(e)} />
                      <span className="code">{BU_CODE.test(e.code) ? e.code : e.source}</span><span className="ttl">{e.title}</span>
                      <span className="sm mu">{historyStatusText(e, cur)}</span>
                      <span className="cr">{e.credits}</span>
                      <RowMenu code={e.code} onEdit={() => setEditing(e.id)} onDelete={() => save(entries.filter((x) => x.id !== e.id))} />
                    </div>
                  )
                ))}
              </section>
            );
          })}
        </div>
      )}
      <Privacy />
      <Footer onBack={onBack} note={file && entries.length ? "Look over each course from your upload before you continue." : undefined}
        next={<button className="btn pri" type="button" onClick={onNext}>Next</button>} />
    </section>
  );
}

/* ---------- 2. Programs ---------- */

const YEARS: Years[] = [4, 3.5, 3];
const LOADS: { v: Setup["load"]; label: string }[] = [{ v: 3, label: "3 courses" }, { v: 4, label: "4 courses" }, { v: "overload", label: "5 courses" }];
const MAJOR_KINDS = ["major", "specialization", "concentration"];
/** Review rows whose setting sits in the Optional section, which Edit opens. */
const OPTIONAL_ROWS = new Set(["Courses a semester", "Study abroad", "Gap semester", "Gap semesters", "Summer classes"]);

function Programs({ setup, update, now, openOptional, onBack, onNext }: { setup: Setup; update: (p: Partial<Setup>) => void; now: Date; openOptional: boolean; onBack: () => void; onNext: () => void }) {
  const progs = usePrograms();
  const abroad = useAsync(setup.abroad.on ? "abroad" : null, (signal) => api.abroad(signal));
  const [tried, setTried] = useState(false);
  const [extra, setExtra] = useState(openOptional || setup.abroad.on || !!setup.gap?.on || setup.summer || setup.special.length > 0 || !!setup.accelerated || setup.load !== 4 || !setup.useAP);
  const list = progs.data?.programs ?? [];
  const byId = (id: string) => list.find((p) => p.id === id);

  /* Kilachand and CGS sit beside the majors; the degree comes from the first major's school */
  const khc = list.find((p) => p.kind === "honors" && p.school === "khc");
  const inKhc = !!khc && setup.special.includes(khc.id);
  const setMajors = (ids: string[]) => {
    const college = byId(ids[0] ?? "")?.school ?? setup.college;
    /* the first major sets the degree school; a later major from another school is a second degree */
    const dualDegree = ids.slice(1).filter((id) => { const sc = byId(id)?.school; return !!sc && sc !== college; });
    update({ majors: ids, college, dualDegree, special: setup.special.filter((id) => id === khc?.id || byId(id)?.kind === "special" || honorsOffered(byId(id), ids, college)) });
  };
  const years = [...new Set(list.flatMap((p) => p.catalogYears))].sort().reverse();
  /* the Bulletin BUPath has closest to the entry year, when the entry year's own is not loaded */
  useEffect(() => {
    if (!years.length || years.includes(setup.catalogYear)) return;
    const want = catalogYearFor(setup.entryStrm);
    update({ catalogYear: years.find((y) => y <= want) ?? years[years.length - 1] });
  }, [years.join(","), setup.catalogYear]); // eslint-disable-line react-hooks/exhaustive-deps
  /* a program missing from the chosen Bulletin year plans under the nearest year that has it */
  const yearNote = (id: string) => {
    const p = byId(id);
    const y = p && p.catalogYears.length ? bulletinYearFor(p.catalogYears, setup.catalogYear) : undefined;
    return y && y !== setup.catalogYear ? `${y} Bulletin` : undefined;
  };
  const note = (p: ProgramSummary) => [p.kind !== "major" && p.kind !== "minor" ? KIND_LABEL[p.kind] : null, p.degree, p.hasRules ? null : "Requirements coming soon"].filter(Boolean).join(" · ") || undefined;
  const withSchool = (p: ProgramSummary) => [schoolShort(p.school), note(p)].filter(Boolean).join(" · ");
  const majors = list.filter((p) => MAJOR_KINDS.includes(p.kind) && p.school !== "cgs")
    .map((p) => ({ id: p.id, label: p.name, note: withSchool(p) }));
  /* BU minors sit outside the major's field */
  const majorFields = new Set(setup.majors.map((id) => fieldOf(byId(id)?.name ?? "")).filter(Boolean));
  const minors = list.filter((p) => p.kind === "minor")
    .map((p) => ({ id: p.id, label: p.name, note: withSchool(p), disabled: majorFields.has(fieldOf(p.name)) ? "Same field as your major" : undefined }));
  /* school honors with the home college; honors in the major once its major is chosen */
  const honors = list.filter((p) => honorsOffered(p, setup.majors, setup.college));
  /* programs that sit beside any degree, like ROTC */
  const specials = list.filter((p) => p.kind === "special");
  /* one ROTC choice, then its branch */
  const BRANCHES = ["rotc-army", "rotc-navy", "rotc-air-force"];
  const rotc = specials.filter((p) => p.school === "rotc").sort((x, y) => BRANCHES.indexOf(x.id) - BRANCHES.indexOf(y.id));
  const rotcPick = rotc.find((p) => setup.special.includes(p.id));
  const [rotcOn, setRotcOn] = useState(false);
  const rotcShown = rotcOn || !!rotcPick;
  const toggleSpecial = (id: string, v: boolean) => update({ special: v ? [...setup.special, id] : setup.special.filter((x) => x !== id) });
  const accelerated = list.filter((p) => p.kind === "accelerated").map((p) => ({ id: p.id, label: p.name, note: withSchool(p) }));

  /* programs the transcript names, matched by name within the college */
  const suggestions = (setup.suggested ?? []).map((n) => list.find((p) => p.kind === "major" && shortProgramName(p.name).toLowerCase() === n.toLowerCase()))
    .filter((p): p is ProgramSummary => !!p && !setup.majors.includes(p.id));

  const entry = setup.entryStrm;
  const finishes = YEARS.map((y) => ({ y, label: `${finishLabel(finishStrm({ ...setup, years: y }))} · ${yearsAtBU({ ...setup, years: y })} years` }));
  const abroadTerms = useMemo(() => {
    const out: Strm[] = [];
    const cur = termAt(now), last = finishStrm(setup);
    // fall and spring semesters from year 2, and the first summer session of each year between them
    for (let s = entry; s <= last; s = nextTerm(s, true)) if (s > cur && yearOfStudy(entry, s, yearsBefore(setup)) >= 2 && !s.endsWith("6")) out.push(s);
    return out;
  }, [entry, now, setup]);
  const gap = setup.gap ?? { on: false, terms: [] };
  const gapTerms = useMemo(() => {
    const out: Strm[] = [];
    const cur = termAt(now), last = finishStrm(setup);
    const away = new Set(abroadTermsOf(setup).map((t) => t.strm));
    for (let s = nextTerm(cur, false); s <= last; s = nextTerm(s, false)) if (!away.has(s)) out.push(s);
    return out;
  }, [now, setup]);
  const toggleGap = (t: Strm) => update({ gap: { ...gap, terms: gap.terms.includes(t) ? gap.terms.filter((x) => x !== t) : [...gap.terms, t] } });
  const away = abroadTermsOf(setup);
  const setAway = (terms: { strm: Strm; programId: string }[]) => update({ abroad: { ...setup.abroad, strm: "", programId: "", terms } });
  const toggleAway = (t: Strm) => setAway(away.some((x) => x.strm === t) ? away.filter((x) => x.strm !== t) : [...away, { strm: t, programId: "" }]);
  const abroadOptions = (t: Strm) => {
    const season = parseStrm(t).season;
    return (abroad.data?.programs ?? []).filter((p) => p.terms.includes(season.startsWith("summer") ? "summer" : season))
      .map((p) => ({ id: p.id, label: p.name, note: [p.place, `${p.credits} credits`, p.courses ? `${p.courses} courses` : null].filter(Boolean).join(" · ") }));
  };

  if (progs.loading && !progs.data) return <section className="setup-s"><h1 className="h1">What are you studying?</h1><Loading>Loading BU programs</Loading></section>;
  if (progs.error && !progs.data) return <section className="setup-s"><h1 className="h1">What are you studying?</h1><ErrorNote onRetry={progs.retry}>{progs.error}</ErrorNote><Footer onBack={onBack} next={null} /></section>;

  return (
    <section className="setup-s" aria-labelledby="s1">
      <h1 className="h1" id="s1">What are you studying?</h1>
      <p className="mu lede">Change this whenever you like.</p>
      <div className="form-grid">
        <Listbox label="First semester" value={termLabel(entry)} options={entryOptions(now).map(termLabel)}
          onChange={(v) => { const s = entryOptions(now).find((x) => termLabel(x) === v)!; update({ entryStrm: s, catalogYear: years.includes(catalogYearFor(s)) ? catalogYearFor(s) : setup.catalogYear, abroad: { ...setup.abroad, strm: "", programId: "", terms: [] } }); }} />
        <Listbox label="Graduation" value={finishes.find((f) => f.y === setup.years)!.label} options={finishes.map((f) => f.label)} onChange={(v) => update({ years: finishes.find((f) => f.label === v)!.y })} />
        <Listbox label="Bulletin year" value={setup.catalogYear} options={years.length ? years : [setup.catalogYear]} onChange={(v) => update({ catalogYear: v })} />
      </div>
      {!setup.cgs && (
        <div className="field entry-as"><span className="fl" id="entry-as">Starting at BU as</span>
          <div className="seg" role="group" aria-labelledby="entry-as">
            <button type="button" aria-pressed={!entersAsTransfer(setup)} onClick={() => update({ transfer: false })}>First-year student</button>
            <button type="button" aria-pressed={entersAsTransfer(setup)} onClick={() => update({ transfer: true })}>Transfer student</button>
          </div>
        </div>
      )}
      <div className="stack form-more">
        <div>
          <Combobox label="Majors" values={setup.majors} options={majors} onChange={setMajors} placeholder="Search majors"
            chipNote={(id) => { const sc = byId(id)?.school; return !sc ? undefined : [setup.dualDegree?.includes(id) ? `Dual degree · ${schoolShort(sc)}` : schoolShort(sc), yearNote(id)].filter(Boolean).join(" · "); }} />
          {suggestions.length > 0 && (
            <div className="sugg row">
              <span className="sm mu">From your transcript</span>
              {suggestions.map((p) => <button type="button" key={p.id} className="btn s" onClick={() => setMajors([...setup.majors, p.id])}>{p.name}</button>)}
            </div>
          )}
          {tried && !setup.majors.length && <p className="emsg"><TriangleAlert strokeWidth={SW} />Pick at least one major to start your plan</p>}
        </div>
        <Combobox label="Minors" values={setup.minors} options={minors} onChange={(v) => update({ minors: v })} placeholder="Search minors" chipNote={yearNote} />
      </div>
      <div className="xbox">
        <button type="button" className={`xhead${extra ? " open" : ""}`} aria-expanded={extra} onClick={() => setExtra(!extra)}><span>Optional <span className="xhead-n">(Honors college, ROTC, study abroad and more)</span></span><ChevronDown className="chev" strokeWidth={SW} /></button>
        <div className={`exp${extra ? " open" : ""}`} inert={!extra}>
          <div>
            <div className="xin">
              <h3 className="xg" id="xg-p">Programs</h3>
              <div className="xtra">
                <Checkbox checked={!!setup.cgs} onChange={(v) => update({ cgs: v })}>{schoolName("cgs")}</Checkbox>
              </div>
              {khc && (
                <div className="xtra">
                  <Checkbox checked={inKhc} onChange={(v) => toggleSpecial(khc.id, v)}>{schoolName("khc")}</Checkbox>
                </div>
              )}
              {rotc.length > 0 && (
                <div className="xtra">
                  <Checkbox checked={rotcShown} onChange={(v) => { setRotcOn(v); if (!v) update({ special: setup.special.filter((id) => !rotc.some((r) => r.id === id)) }); }}>ROTC</Checkbox>
                  <div className={`exp${rotcShown ? " open" : ""}`} inert={!rotcShown}>
                    <div>
                      <div className="xtra-b">
                        <div className="field"><span className="fl" id="rotc-t">Which branch?</span>
                          <div className="seg wrap" role="group" aria-labelledby="rotc-t">
                            {rotc.map((r) => <button type="button" key={r.id} aria-pressed={rotcPick?.id === r.id}
                              onClick={() => update({ special: [...setup.special.filter((id) => !rotc.some((x) => x.id === id)), r.id] })}>{r.name.replace(/\s+ROTC$/, "")}</button>)}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
              {honors.length > 0 && (
                <div className="xtra">
                  <span className="fl" id="hon-l">Honors</span>
                  <div className="xtra-b hon-opts" role="group" aria-labelledby="hon-l">
                    {honors.map((H) => (
                      <Checkbox key={H.id} checked={setup.special.includes(H.id)} onChange={(v) => update({ special: v ? [...setup.special, H.id] : setup.special.filter((x) => x !== H.id) })}>
                        <span className="rq-n"><span>{H.name}</span><span className="sm mu">{[H.forPrograms ? byId(H.forPrograms.find((id) => setup.majors.includes(id)) ?? "")?.name : schoolName(H.school), yearNote(H.id)].filter(Boolean).join(" · ")}</span></span>
                      </Checkbox>
                    ))}
                  </div>
                </div>
              )}
              {accelerated.length > 0 && (
                <div className="xtra">
                  <Combobox label="Bachelor’s to master’s" values={setup.accelerated ? [setup.accelerated] : []} options={accelerated}
                    onChange={(v) => update({ accelerated: v[v.length - 1] })} placeholder="Search programs" />
                </div>
              )}
              <h3 className="xg" id="xg-y">Your plan</h3>
              <div className="xtra">
                <div className="field"><span className="fl" id="ld-l">Courses a semester</span>
                  <div className="seg" role="group" aria-labelledby="ld-l">
                    {LOADS.map((l) => <button type="button" key={String(l.v)} aria-pressed={setup.load === l.v} onClick={() => update({ load: l.v })}>{l.label}</button>)}
                  </div>
                </div>
              </div>
              <div className="xtra">
                <Checkbox checked={setup.summer} onChange={(v) => update({ summer: v })}>Include summer classes</Checkbox>
              </div>
              <div className="xtra">
                <Checkbox checked={setup.useAP} onChange={(v) => update({ useAP: v })}>Include my AP and IB credit</Checkbox>
              </div>
              <div className="xtra">
                <Checkbox checked={setup.abroad.on} onChange={(v) => update({ abroad: { ...setup.abroad, on: v } })}>Include terms abroad</Checkbox>
                <div className={`exp${setup.abroad.on ? " open" : ""}`} inert={!setup.abroad.on}>
                  <div>
                    <div className="xtra-b">
                      <div className="field"><span className="fl" id="ab-t">Which terms?</span>
                        <div className="seg wrap" role="group" aria-labelledby="ab-t">
                          {abroadTerms.map((t) => <button type="button" key={t} aria-pressed={away.some((x) => x.strm === t)} onClick={() => toggleAway(t)}>{abroadTermLabel(t)}</button>)}
                        </div>
                      </div>
                      {abroad.loading && <Loading inline>Loading BU Study Abroad programs</Loading>}
                      {abroad.error && <ErrorNote onRetry={abroad.retry}>{abroad.error}</ErrorNote>}
                      {abroad.data && away.map((a) => (
                        <Combobox key={a.strm} label={away.length > 1 ? `Program for ${abroadTermLabel(a.strm)}` : "Program"} values={a.programId ? [a.programId] : []} options={abroadOptions(a.strm)}
                          onChange={(v) => setAway(away.map((x) => x.strm === a.strm ? { ...x, programId: v[v.length - 1] ?? "" } : x))} placeholder="Search BU Study Abroad" />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
              <div className="xtra">
                <Checkbox checked={gap.on} onChange={(v) => update({ gap: { ...gap, on: v } })}>Include a gap semester</Checkbox>
                <div className={`exp${gap.on ? " open" : ""}`} inert={!gap.on}>
                  <div>
                    <div className="xtra-b">
                      <div className="field"><span className="fl" id="gap-t">Which semesters?</span>
                        <div className="seg wrap" role="group" aria-labelledby="gap-t">
                          {gapTerms.map((t) => <button type="button" key={t} aria-pressed={gap.terms.includes(t)} onClick={() => toggleGap(t)}>{termLabel(t)}</button>)}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <Footer onBack={onBack} next={<button className="btn pri" type="button" onClick={() => { setTried(true); if (setup.majors.length) onNext(); }}>Next</button>} />
    </section>
  );
}

/* ---------- 3. Review ---------- */
function Review({ setup, hadPlan, onEdit, onBack, onBuilt }: { setup: Setup; hadPlan: boolean; onEdit: (i: number, optional?: boolean) => void; onBack: () => void; onBuilt: () => void }) {
  const progs = usePrograms();
  const student = useMemo(() => toStudent(setup), [setup]);
  const key = JSON.stringify(student);
  const checks = useAsync(key, async (signal) => {
    const [input, capacity] = await Promise.all([api.checkInput({ student }, signal), api.creditCheck({ student }, signal)]);
    return { input: input.issues, capacity };
  });
  const [confirm, setConfirm] = useState(false);
  const [building, setBuilding] = useState(false);
  const [buildError, setBuildError] = useState<string | null>(null);
  const name = (id: string) => progs.data?.programs.find((p) => p.id === id);

  // a plan past its target waits for the student to choose how to finish
  const [lateFor, setLate] = useState<{ key: string; r: Awaited<ReturnType<typeof api.plan>>; student: StudentInput } | null>(null);
  const late = lateFor?.key === key ? lateFor : null;
  const keep = (r: Awaited<ReturnType<typeof api.plan>>, st: StudentInput) => {
    rememberCourses(r.courses ?? []);
    commitPlan(fromEngine(r, st));
    onBuilt();
  };
  async function build(st: StudentInput = student, acceptLate = false) {
    setBuilding(true); setBuildError(null);
    try {
      const r = await api.plan({ student: st });
      if (r.late && !acceptLate) {
        setLate({ key: JSON.stringify(st), r, student: st });
        setBuilding(false);
        return;
      }
      keep(r, st);
    } catch (e) {
      setBuildError(errorText(e));
      setBuilding(false);
    }
  }
  const choose = (o: LateOption) => {
    const next: Setup = {
      ...setup,
      ...(o.patch.summer !== undefined ? { summer: o.patch.summer } : {}),
      ...(o.patch.load !== undefined ? { load: o.patch.load } : {}),
      ...(o.patch.leaves ? { gap: { on: false, terms: [] } } : {}),
      ...(o.patch.useAP ? { useAP: true } : {}),
      ...(o.patch.ap?.length ? { history: [...setup.history, ...o.patch.ap.map((c): HistoryEntry => ({ id: newId(), code: c.code, title: c.title, credits: c.credits, source: "AP", status: "completed" }))] } : {}),
    };
    setSetup(next);
    void build(toStudent(next), true);
  };
  const cap = checks.data?.capacity;
  const over = cap?.status === "over_capacity";
  const onBuild = () => (late ? keep(late.r, late.student) : over && !confirm ? setConfirm(true) : build(student, confirm && over));
  const lateTerms = late?.r.late?.extraTerms ?? 0;

  const counted = setup.history.filter(creditCounts);
  const credits = counted.reduce((a, e) => a + e.credits, 0);
  const chips = (ids: string[], kind: string) => ids.map((id) => {
    const p = name(id), tag = p && p.kind !== "major" && p.kind !== "minor" ? KIND_LABEL[p.kind] ?? kind : kind;
    const label = p ? shortProgramName(p.name).replace(new RegExp(`\\s+${tag}$`, "i"), "") : id;
    return <span className="chip ro" key={id}>{label}<KindTag kind={tag} /></span>;
  });
  const rows: [string, React.ReactNode, number][] = [
    ["Programs", <span className="row" style={{ gap: 6 }} key="p">{chips(setup.majors, "Major")}{chips(setup.minors, "Minor")}{chips(setup.special, "Special program")}{chips(setup.accelerated ? [setup.accelerated] : [], "Bachelor’s to master’s")}</span>, 1],
    ["Terms", `${termLabel(setup.entryStrm)} to ${finishLabel(finishStrm(setup))} · ${yearsAtBU(setup)} years`, 1],
    ["Bulletin year", setup.catalogYear, 1],
    ["School or college", [setup.cgs ? `${schoolShort("cgs")}, then ${schoolName(setup.college)}` : schoolName(setup.college),
      ...[...new Set((setup.dualDegree ?? []).map((id) => name(id)?.school).filter((x): x is string => !!x))].map((sc) => `dual degree in ${schoolName(sc)}`)].join(", plus a "), 1],
    ...(setup.cgs ? [] : [["Starting at BU as", entersAsTransfer(setup) ? "A transfer student" : "A first-year student", 1] as [string, React.ReactNode, number]]),
    ["Courses a semester", setup.load === "overload" ? "5 courses" : `${setup.load} courses`, 1],
    ...(setup.abroad.on && abroadTermsOf(setup).length ? [["Study abroad", <span className="row" style={{ gap: 6 }} key="a"><Plane strokeWidth={SW} width={16} height={16} />{abroadTermsOf(setup).map((t) => abroadTermLabel(t.strm)).join(", ")}</span>, 1] as [string, React.ReactNode, number]] : []),
    ...(setup.gap?.on && setup.gap.terms.length ? [[setup.gap.terms.length === 1 ? "Gap semester" : "Gap semesters", [...setup.gap.terms].sort().map(termLabel).join(", "), 1] as [string, React.ReactNode, number]] : []),
    ...(setup.summer ? [["Summer classes", "Summers open for courses", 1] as [string, React.ReactNode, number]] : []),
    ["Courses so far", setup.history.length ? `${counted.length} courses · ${credits} credits` : "None", 0],
  ];
  const issues = checks.data?.input ?? [];

  return (
    <section className="setup-s" aria-labelledby="s3">
      <h1 className="h1" id="s3">Review your plan</h1>
      <p className="mu lede">BUPath lays out every semester through {finishLabel(finishStrm(setup))}. You can move anything afterward.</p>
      <dl className="rv">
        {rows.map(([k, v, s]) => (
          <div className="rv-r" key={k}><dt className="mu">{k}</dt><dd>{v}</dd><button type="button" className="btn s q" onClick={() => onEdit(s, OPTIONAL_ROWS.has(k))}>Edit</button></div>
        ))}
      </dl>

      {checks.loading && <div className="rv-c"><Loading>Checking your courses and credits</Loading></div>}
      {checks.error && <div className="rv-c"><ErrorNote onRetry={checks.retry}>{checks.error}</ErrorNote></div>}
      {cap && !checks.loading && <Capacity cap={cap} />}
      {issues.length > 0 && !checks.loading && <InputIssues issues={issues} />}
      <div className="priv adv"><MessagesSquare strokeWidth={SW} aria-hidden="true" /><div><span>BUPath is a recommendation</span><span className="sm mu">Check this plan with your BU academic advisor before registering for courses.</span></div></div>

      {confirm && cap && over && !late && <OverCapacity cap={cap} setup={setup} onCancel={() => setConfirm(false)} />}
      {late?.r.late && <LatePlanChoice late={late.r.late} student={late.student} busy={building} onChoose={choose} />}
      {buildError && <ErrorNote onRetry={() => build()}>{buildError}</ErrorNote>}
      <Footer onBack={onBack} next={
        <button className="btn pri" type="button" disabled={building || checks.loading} aria-busy={building} onClick={onBuild}>
          {building ? "Building your plan…" : late ? `Build with ${lateTerms} more ${lateTerms === 1 ? "term" : "terms"}` : confirm && over ? `Build with ${cap!.extraTerms} more ${cap!.extraTerms === 1 ? "term" : "terms"}` : hadPlan ? "Rebuild my plan" : "Build my plan"}
        </button>
      } />
    </section>
  );
}

function Capacity({ cap }: { cap: CapacityResult }) {
  const fits = cap.status === "fits";
  return (
    <div className="stats rv-s">
      <div className="stat"><span className="sm mu">Credits to go</span><span className="h2">{cap.neededCredits}</span><span className="sm">{cap.earnedCredits} earned or in progress</span></div>
      <div className="stat"><span className="sm mu">Room in your terms</span><span className="h2">{cap.capacityCredits}</span><span className="sm">{cap.terms.length} terms left</span></div>
      <div className="stat"><span className="sm mu">Fit</span><span className="h2 row" style={{ gap: 8 }}><Mark s={fits ? "done" : "left"} />{fits ? "Everything fits" : `${cap.gapCredits} over`}</span><span className="sm">{fits ? `${cap.capacityCredits - cap.neededCredits} credits to spare` : `About ${cap.extraTerms} more ${cap.extraTerms === 1 ? "term" : "terms"}`}</span></div>
    </div>
  );
}

function InputIssues({ issues }: { issues: InputIssue[] }) {
  return (
    <section className="term rv-i" aria-label="Notes on your courses">
      <div className="th"><h3>Notes on your courses</h3><span className="tc">{issues.length}</span></div>
      <div className="rv-ib"><IssueList issues={issues} max={6} /></div>
    </section>
  );
}

function LatePlanChoice({ late, student, busy, onChoose }: { late: LatePlan; student: StudentInput; busy: boolean; onChoose: (o: LateOption) => void }) {
  const n = late.extraTerms;
  const opts = useAsync(JSON.stringify(student), (signal) => api.lateOptions({ student }, signal));
  const options = opts.data?.options ?? [];
  return (
    <section className="term over" aria-labelledby="late-h">
      <div className="th"><h3 id="late-h">Your courses run to {termLabel(late.graduationStrm)}</h3><span className="tc">Target {termLabel(late.targetStrm)}</span></div>
      <div className="over-b">
        <p>Everything fits with {n} more {n === 1 ? "term" : "terms"} after {termLabel(late.targetStrm)}{options.length ? ", or one of these finishes sooner" : ""}.</p>
        {opts.loading && <Loading>Looking for ways to finish sooner</Loading>}
        {options.length > 0 && (
          <ul className="alts">
            {options.map((o) => (
              <li key={o.id}>
                <span className="alt-t">{o.label}</span>
                <span className="sm mu">{o.onTime ? `Finishes on time, ${termLabel(o.graduationStrm)}` : `Finishes ${termLabel(o.graduationStrm)}`}</span>
                <button type="button" className="btn s" disabled={busy} onClick={() => onChoose(o)}>Use this</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Settings each engine alternative changes. */
function alternativePatch(change: string): Partial<Setup> | null {
  if (/^take 4 courses/.test(change)) return { load: 4 };
  if (/^take 5 courses/.test(change)) return { load: "overload" };
  if (/summer/.test(change)) return { summer: true };
  if (/gap semester/.test(change)) return { gap: { on: false, terms: [] } };
  const y = /graduate in ([\d.]+) years/.exec(change);
  if (y) return { years: Number(y[1]) as Years };
  return null;
}

function OverCapacity({ cap, setup, onCancel }: { cap: CapacityResult; setup: Setup; onCancel: () => void }) {
  return (
    <section className="term over" aria-labelledby="ov-h">
      <div className="th"><h3 id="ov-h">More courses than terms</h3><span className="tc">{cap.neededCredits} needed · {cap.capacityCredits} fit</span></div>
      <div className="over-b">
        <p>Your programs need {cap.neededCredits} more credits, and the {cap.terms.length} terms through {finishLabel(finishStrm(setup))} hold {cap.capacityCredits}. BUPath can add about {cap.extraTerms} more {cap.extraTerms === 1 ? "term" : "terms"} at the end, or one of these changes fits more in.</p>
        {cap.alternatives.length > 0 && (
          <ul className="alts">
            {cap.alternatives.map((a) => {
              const patch = alternativePatch(a.change);
              return (
                <li key={a.change}>
                  <span className="alt-t">{a.change.charAt(0).toUpperCase() + a.change.slice(1)}</span>
                  <span className="sm mu">{a.fits ? "Fits everything" : `${Math.max(0, cap.neededCredits - a.capacityCredits)} credits short`}</span>
                  {patch && <button type="button" className="btn s" onClick={() => setSetup((s) => ({ ...(s ?? setup), ...patch }))}>Use this</button>}
                </li>
              );
            })}
          </ul>
        )}
        <div className="row"><button type="button" className="btn s q" onClick={onCancel}>Close</button></div>
      </div>
    </section>
  );
}
