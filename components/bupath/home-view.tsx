"use client";

import { useEffect } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Laptop, Upload } from "lucide-react";
import { blankSetup, withTranscript } from "../../lib/bupath/generate";
import { SAMPLE_TRANSCRIPT } from "../../lib/bupath/sample";
import { setSetup, useApp, useHydrated } from "../../lib/bupath/store";
import { Brand, PlanMenu } from "./app-header";
import { Mark, SW } from "./ui";

export function Privacy() {
  return (
    <div className="priv">
      <Laptop strokeWidth={SW} />
      <div><span>Privacy built-in</span><span className="sm mu">Your transcript and plan are local to your browser. BUPath saves zero documents you upload.</span></div>
    </div>
  );
}

export function HomeView() {
  const { setup, plan } = useApp();
  const hydrated = useHydrated();
  const router = useRouter();
  useEffect(() => { router.prefetch("/setup"); }, [router]);
  useEffect(() => { if (hydrated && plan) router.replace("/plan"); }, [hydrated, plan, router]);

  function onFile(f: File | undefined) {
    if (!f) return;
    const base = setup ?? blankSetup(new Date());
    setSetup(withTranscript(base, SAMPLE_TRANSCRIPT, f.name));
    router.push("/setup");
  }

  const steps = [
    { t: "Your transcript", d: "Courses you have already taken at BU", done: !!setup?.transcriptSeen },
    { t: "Your programs", d: "Majors, minors, and when you finish", done: !!setup?.majors.length },
    { t: "Your plan", d: "Every semester through graduation", done: false },
  ];
  const cur = steps.findIndex((x) => !x.done);
  const started = hydrated && !!setup;

  return (
    <>
      <header className="top">
        <Brand />
        <span className="spacer" />
        {hydrated && <PlanMenu />}
      </header>
      <main className="home-w">
        <figure className="home-photo" style={{ position: "relative" }}>
          <Image src="/img/bu-cas.jpg" fill priority sizes="(max-width: 1240px) 100vw, 1192px" alt="The College of Arts and Sciences building on Commonwealth Avenue, with Marsh Chapel's towers behind it" />
        </figure>
        <div className="home">
          <div>
            <h1 className="d">Welcome to BUPath</h1>
            <p className="mu home-lede">A place to plan your BU course list, one semester at a time, with your majors, minors and BU Hub requirements side by side.</p>
            <div className="row home-cta">
              {started ? (
                <Link className="btn pri lg" href="/setup">Continue your plan</Link>
              ) : (
                <label className="btn pri lg">
                  <Upload strokeWidth={SW} />Upload your transcript
                  <input type="file" accept=".pdf,application/pdf" className="vh" onChange={(e) => onFile(e.target.files?.[0])} />
                </label>
              )}
              {!started && <Link className="btn q" href="/setup">Add courses by hand</Link>}
            </div>
            <p className="credit">Photo: Fletcher6, CC BY-SA 3.0</p>
          </div>
          <div className="stack">
            <ol className="home-steps">
              {steps.map((x, i) => (
                <li className={`hs${i === cur ? " cur" : ""}`} key={x.t}>
                  {x.done ? <Mark s="done" /> : <span className="stp-n">{i + 1}</span>}
                  <div><div>{x.t}</div><div className="sm mu">{x.d}</div></div>
                </li>
              ))}
            </ol>
            <Privacy />
          </div>
        </div>
      </main>
    </>
  );
}
