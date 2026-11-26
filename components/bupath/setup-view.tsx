"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, EllipsisVertical, FileText, Pencil, PencilLine, Plane, Search, Trash2, TriangleAlert, Upload } from "lucide-react";
import {
  CATALOG, CATALOG_YEARS, CITIES, COLLEGES, PRE, PROGRAMS, catalogFor, honorsFor, defaultFinish, finishOptions, searchCatalog, startOptions, termForDate, termIndex, termsFor,
} from "../../lib/bupath/catalog";
import { blankSetup, buildPlan, withTranscript, type Entry, type Setup } from "../../lib/bupath/generate";
import { RAIL, isOpen, type PlanState } from "../../lib/bupath/plan";
import { SAMPLE_TRANSCRIPT } from "../../lib/bupath/sample";
import { commitPlan, setSetup, useApp, useHydrated } from "../../lib/bupath/store";
import { Brand, PlanMenu } from "./app-header";
import { Checkbox, Combobox, Listbox } from "./fields";
import { Privacy } from "./home-view";
import { KindTag, Mark, SW } from "./ui";

const STEPS = ["Transcript", "Programs", "Review"];

export function SetupView() {
  const hydrated = useHydrated();
  if (!hydrated) return <header className="top"><Brand /></header>;
  return <SetupSteps />;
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
  const update = (patch: Partial<Setup>) => setSetup({ ...setup, ...patch });
  const go = (i: number) => { setStep(i); setFurthest((f) => Math.max(f, i)); window.scrollTo({ top: 0 }); };
  const ready = setup.majors.length > 0 && termsFor(setup.start, setup.finish).filter((t) => !t.pre && !t.summer).length >= MIN_SEMESTERS;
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
        {step === 0 && <Transcript setup={setup} now={now} onBack={() => router.push(plan ? "/plan" : "/")} onNext={() => { update({ transcriptSeen: true }); go(1); }} />}
        {step === 1 && <Programs setup={setup} update={update} now={now} onBack={() => go(0)} onNext={() => go(2)} />}
        {step === 2 && (
          <Review setup={setup} now={now} hadPlan={hadPlan} onEdit={go} onBack={() => go(1)}
            onBuild={(p) => { commitPlan(p); router.push("/plan"); }} />
        )}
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

const CREDIT_OPTIONS = ["1", "2", "3", "4", "5", "6"];

/* Change the term and credits of one course in place. */
function EditRow({ entry, terms, onSave, onCancel }: { entry: Entry; terms: string[]; onSave: (e: Entry) => void; onCancel: () => void }) {
  const [term, setTerm] = useState(entry.term);
  const [cr, setCr] = useState(String(entry.credits));
  return (
    <div className="tx-e">
      <div className="tx-e-h"><span className="code">{entry.code}</span><span className="ttl">{entry.title}</span></div>
      <div className="tx-e-f">
        <Listbox label="Term" value={term} options={terms} onChange={setTerm} />
        <Listbox label="Credits" value={cr} options={CREDIT_OPTIONS} onChange={setCr} />
        <span className="row tx-e-b">
          <button type="button" className="btn s q" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn s pri" onClick={() => onSave({ ...entry, term, credits: Number(cr) })}>Save</button>
        </span>
      </div>
    </div>
  );
}

/* ---------- 2. Programs ---------- */
const MIN_SEMESTERS = 5;
function Programs({ setup, update, now, onBack, onNext }: { setup: Setup; update: (p: Partial<Setup>) => void; now: Date; onBack: () => void; onNext: () => void }) {
  const [tried, setTried] = useState(false);
  const [extra, setExtra] = useState(setup.abroad.on || setup.summer.on || !!setup.honors?.length);
  const honors = setup.honors ?? [];
  const honorOptions = honorsFor(setup.majors);
  const terms = termsFor(setup.start, setup.finish);
  const inCollege = PROGRAMS.filter((p) => p.college === setup.college);
  const majorNames = setup.majors.map((id) => PROGRAMS.find((p) => p.id === id)?.name);
  const minorNames = setup.minors.map((id) => PROGRAMS.find((p) => p.id === id)?.name);
  const majors = inCollege.filter((p) => p.kind === "Major").map((p) => ({ id: p.id, label: p.name, note: p.degree, disabled: minorNames.includes(p.name) ? "Picked as a minor" : undefined }));
  const minors = inCollege.filter((p) => p.kind === "Minor").map((p) => ({ id: p.id, label: p.name, disabled: majorNames.includes(p.name) ? "Picked as a major" : undefined }));
  const abroadTerms = terms.filter((t) => !t.pre && !t.summer && t.year >= 2).map((t) => t.name);
  const summerTerms = terms.filter((t) => t.summer).map((t) => t.name);
  const finishes = finishOptions(setup.start);
  const semesters = terms.filter((t) => !t.pre && !t.summer).length;
  const tooShort = semesters < MIN_SEMESTERS;

  return (
    <section className="setup-s" aria-labelledby="s1">
      <h1 className="h1" id="s1">What are you studying?</h1>
      <p className="mu lede">You can change this at any time.</p>
      <div className="form-grid">
        <Listbox label="First semester" value={setup.start} options={startOptions(now)} onChange={(v) => update({ start: v, finish: defaultFinish(v), catalog: catalogFor(v), abroad: { ...setup.abroad, term: "" }, summer: { ...setup.summer, terms: [] } })} />
        <div>
          <Listbox label="Last semester" value={setup.finish} options={finishes} onChange={(v) => update({ finish: v })} />
          {tooShort && <p className="emsg" role="alert"><TriangleAlert strokeWidth={SW} />Your plan needs at least {MIN_SEMESTERS} semesters</p>}
        </div>
        <Listbox label="Catalog year" value={setup.catalog} options={CATALOG_YEARS} onChange={(v) => update({ catalog: v })} />
        <Listbox label="College" value={setup.college} options={COLLEGES} onChange={(v) => update({ college: v, majors: [], minors: [] })} />
      </div>
      <div className="stack form-more">
        <div>
          <Combobox label="Majors" values={setup.majors} options={majors} onChange={(v) => update({ majors: v })} placeholder="Search majors" />
          {tried && !setup.majors.length && <p className="emsg"><TriangleAlert strokeWidth={SW} />Choose at least one major</p>}
        </div>
        <Combobox label="Minors" values={setup.minors} options={minors} onChange={(v) => update({ minors: v })} placeholder="Search minors" />
      </div>
      <div className="xbox">
        <button type="button" className={`xhead${extra ? " open" : ""}`} aria-expanded={extra} onClick={() => setExtra(!extra)}>Optional<ChevronDown className="chev" strokeWidth={SW} /></button>
        <div className={`exp${extra ? " open" : ""}`} inert={!extra}>
          <div>
            <div className="xin">
              <div className="xtra">
                <Checkbox checked={setup.abroad.on} onChange={(v) => update({ abroad: { ...setup.abroad, on: v } })}>I plan to study abroad</Checkbox>
                <div className={`exp${setup.abroad.on ? " open" : ""}`} inert={!setup.abroad.on}>
                  <div>
                    <div className="xtra-b">
                      <div className="field"><span className="fl" id="ab-t">Which term?</span>
                        <div className="seg wrap" role="group" aria-labelledby="ab-t">
                          {abroadTerms.map((t) => <button type="button" key={t} aria-pressed={setup.abroad.term === t} onClick={() => update({ abroad: { ...setup.abroad, term: t } })}>{t}</button>)}
                        </div>
                      </div>
                      <div className="field"><span className="fl" id="ab-c">Where?</span>
                        <div className="seg wrap" role="group" aria-labelledby="ab-c">
                          {CITIES.map((c) => <button type="button" key={c} aria-pressed={setup.abroad.city === c} onClick={() => update({ abroad: { ...setup.abroad, city: c } })}>{c}</button>)}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              <div className="xtra">
                <Checkbox checked={setup.summer.on} onChange={(v) => update({ summer: { ...setup.summer, on: v } })}>I&apos;d like to take summer classes</Checkbox>
                <div className={`exp${setup.summer.on ? " open" : ""}`} inert={!setup.summer.on}>
                  <div>
                    <div className="xtra-b row" style={{ gap: 24 }}>
                      {summerTerms.map((t) => (
                        <Checkbox key={t} checked={setup.summer.terms.includes(t)} onChange={(v) => update({ summer: { ...setup.summer, terms: v ? [...setup.summer.terms, t] : setup.summer.terms.filter((x) => x !== t) } })}>{t}</Checkbox>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
              <div className="xtra">
                <span className="fl" id="hon-l">Honors</span>
                <div className="xtra-b hon-opts" role="group" aria-labelledby="hon-l">
                  {honorOptions.map((H) => (
                    <Checkbox key={H.id} checked={honors.includes(H.id)} onChange={(v) => update({ honors: v ? [...honors, H.id] : honors.filter((x) => x !== H.id) })}>
                      <span className="rq-n"><span>{H.name}</span><span className="sm mu">{H.sub}</span></span>
                    </Checkbox>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <Footer onBack={onBack} next={<button className="btn pri" type="button" onClick={() => { setTried(true); if (setup.majors.length && !tooShort) onNext(); }}>Next</button>} />
    </section>
  );
}

/* ---------- 1. Transcript ---------- */
function Transcript({ setup, now, onBack, onNext }: { setup: Setup; now: Date; onBack: () => void; onNext: () => void }) {
  const [q, setQ] = useState("");
  const cur = termForDate(now);
  const pastTerms = [PRE, ...termsFor(startOptions(now)[0], `December ${now.getFullYear() + 1}`).filter((t) => !t.pre && termIndex(t.name) <= termIndex(cur)).map((t) => t.name)];
  const [addTerm, setAddTerm] = useState(cur);
  const [manual, setManual] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const entries = setup.transcript, file = setup.transcriptFile;
  const have = new Set(entries.map((e) => e.code));
  const hits = q.trim() ? searchCatalog(q).filter((k) => !have.has(k)).slice(0, 6) : [];
  const groups = [...new Set(entries.map((e) => e.term))].sort((a, b) => (a === PRE ? -1 : b === PRE ? 1 : termIndex(a) - termIndex(b)));
  const total = entries.reduce((a, e) => a + e.credits, 0);
  const save = (list: Entry[], f = file) => setSetup(withTranscript(setup, list, f));

  function onFile(f: File | undefined) {
    if (!f) return;
    save([...entries.filter((e) => !SAMPLE_TRANSCRIPT.some((x) => x.code === e.code)), ...SAMPLE_TRANSCRIPT], f.name);
  }
  const add = (code: string) => {
    const c = CATALOG[code];
    save([...entries, { code, title: c.title, credits: c.credits, term: addTerm }]);
    setQ("");
  };

  return (
    <section className="setup-s" aria-labelledby="s2">
      <h1 className="h1" id="s2">Your BU courses so far</h1>
      <p className="mu lede">Courses you have taken, plus AP, transfer and test credit, start your plan off as done.</p>
      {!file && !entries.length && !manual ? (
        <div className="choose">
          <label className="dz">
            <input type="file" accept=".pdf,application/pdf" className="vh" onChange={(e) => onFile(e.target.files?.[0])} />
            <Upload strokeWidth={SW} />
            <span>Upload your transcript</span>
            <span className="sm mu">The unofficial PDF from the BU Student Link</span>
          </label>
          <button type="button" className="dz" onClick={() => setManual(true)}>
            <PencilLine strokeWidth={SW} />
            <span>Add courses by hand</span>
            <span className="sm mu">Search the BU catalog, term by term</span>
          </button>
        </div>
      ) : (
        <>
          {file ? (
            <div className="file">
              <FileText strokeWidth={SW} />
              <div><div>{file}</div><div className="sm mu" aria-live="polite">{entries.length} courses found</div></div>
              <label className="btn s">Replace<input type="file" accept=".pdf,application/pdf" className="vh" onChange={(e) => onFile(e.target.files?.[0])} /></label>
            </div>
          ) : (
            <label className="btn s file-up"><Upload strokeWidth={SW} />Upload your transcript<input type="file" accept=".pdf,application/pdf" className="vh" onChange={(e) => onFile(e.target.files?.[0])} /></label>
          )}
          <div className="add-row">
            <span className="h3">Add a course</span>
            <div className="add-grid">
              <Listbox label="Term" value={addTerm} options={pastTerms} onChange={setAddTerm} />
              <div className="field">
                <label className="fl" htmlFor="tq">Course</label>
                <div className="pick">
                  <span className="pick-f"><Search strokeWidth={SW} aria-hidden="true" /><input id="tq" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Course code or title" autoComplete="off" autoFocus={manual && !entries.length} /></span>
                  {hits.length > 0 && (
                    <ul className="pick-l">
                      {hits.map((k) => <li key={k}><button type="button" onClick={() => add(k)}><span className="code">{k}</span><span className="ttl">{CATALOG[k].title}</span><span className="cr">{CATALOG[k].credits}</span></button></li>)}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {entries.length > 0 && (
        <div className="tx">
          <div className="tx-h"><span className="h3">Your courses</span><span className="sm mu">{entries.length} courses · {total} credits</span></div>
          {groups.map((g) => (
            <section className="term" key={g}>
              <div className="th"><h3>{g}</h3><span className="tc">{entries.filter((e) => e.term === g).reduce((a, e) => a + e.credits, 0)} credits</span></div>
              {entries.filter((e) => e.term === g).map((e) => (
                editing === e.code ? (
                  <EditRow key={e.code} entry={e} terms={pastTerms} onCancel={() => setEditing(null)}
                    onSave={(n) => { save(entries.map((x) => (x.code === e.code ? n : x))); setEditing(null); }} />
                ) : (
                  <div className="crow tx-r" key={e.code}>
                    <Mark s={g === PRE || termIndex(g) < termIndex(cur) ? "done" : "prog"} />
                    <span className="code">{e.code}</span><span className="ttl">{e.title}</span>
                    <span className="sm mu">{g === PRE ? "AP or transfer" : termIndex(g) < termIndex(cur) ? "Taken" : "In progress"}</span>
                    <span className="cr">{e.credits}</span>
                    <RowMenu code={e.code} onEdit={() => setEditing(e.code)} onDelete={() => save(entries.filter((x) => x.code !== e.code))} />
                  </div>
                )
              ))}
            </section>
          ))}
        </div>
      )}
      <Privacy />
      <Footer onBack={onBack} note={file && entries.length ? "Review the courses from your upload for accuracy before you continue." : undefined}
        next={<button className="btn pri" type="button" onClick={onNext}>Next</button>} />
    </section>
  );
}

/* ---------- 3. Review ---------- */
function Review({ setup, now, hadPlan, onEdit, onBack, onBuild }: { setup: Setup; now: Date; hadPlan: boolean; onEdit: (i: number) => void; onBack: () => void; onBuild: (p: PlanState) => void }) {
  const [building, setBuilding] = useState(false);
  const preview = useMemo(() => buildPlan(setup, now), [setup, now]);
  const regular = preview.terms.filter((t) => !t.pre && !t.summer);
  const all = Object.entries(preview.rows).filter(([t]) => t !== RAIL).flatMap(([, l]) => l);
  const placed = all.filter((k) => !isOpen(k) && !preview.done.includes(k)).length;
  const open = all.filter(isOpen).length;
  const toPlace = preview.rows[RAIL].length;
  const programs = [...setup.majors, ...setup.minors].map((id) => PROGRAMS.find((p) => p.id === id)!).filter(Boolean);
  const credits = setup.transcript.reduce((a, e) => a + e.credits, 0);

  const chosenHonors = honorsFor(setup.majors).filter((H) => (setup.honors ?? []).includes(H.id)).map((H) => H.name);
  const rows: [string, React.ReactNode, number][] = [
    ["Programs", <span className="row" style={{ gap: 6 }} key="p">{programs.map((p) => <span className="chip ro" key={p.id}>{p.name}<KindTag kind={p.kind} /></span>)}</span>, 1],
    ["Terms", `${setup.start} to ${setup.finish} · ${regular.length} semesters`, 1],
    ["Catalog year", setup.catalog, 1],
    ["College", setup.college, 1],
    ...(setup.abroad.on && setup.abroad.term ? [["Study abroad", <span className="row" style={{ gap: 6 }} key="a"><Plane strokeWidth={SW} width={16} height={16} />{setup.abroad.term} · {setup.abroad.city || "City to choose"}</span>, 1] as [string, React.ReactNode, number]] : []),
    ...(setup.summer.on && setup.summer.terms.length ? [["Summer classes", setup.summer.terms.join(", "), 1] as [string, React.ReactNode, number]] : []),
    ...(chosenHonors.length ? [["Honors", chosenHonors.join(", "), 1] as [string, React.ReactNode, number]] : []),
    ["Courses so far", setup.transcript.length ? `${setup.transcript.length} courses · ${credits} credits` : "Starting fresh", 0],
  ];

  return (
    <section className="setup-s" aria-labelledby="s3">
      <h1 className="h1" id="s3">Review your plan</h1>
      <p className="mu lede">BUPath lays out every semester through {setup.finish}. You can move anything afterward.</p>
      <dl className="rv">
        {rows.map(([k, v, s]) => (
          <div className="rv-r" key={k}><dt className="mu">{k}</dt><dd>{v}</dd><button type="button" className="btn s q" onClick={() => onEdit(s)}>Edit</button></div>
        ))}
      </dl>
      <div className="stats rv-s">
        <div className="stat"><span className="sm mu">Courses</span><span className="h2">{placed}</span><span className="sm">planned through graduation</span></div>
        <div className="stat"><span className="sm mu">Open slots</span><span className="h2">{open}</span><span className="sm">for BU Hub and electives</span></div>
        <div className="stat"><span className="sm mu">To place</span><span className="h2">{toPlace}</span><span className="sm">{toPlace ? "ready for you to drag in" : "everything fits"}</span></div>
      </div>
      <Footer onBack={onBack} next={
        <button className="btn pri" type="button" disabled={building} aria-busy={building} onClick={() => { setBuilding(true); onBuild(buildPlan(setup, new Date())); }}>
          {building ? "Building your plan…" : hadPlan ? "Rebuild my plan" : "Build my plan"}
        </button>
      } />
    </section>
  );
}
