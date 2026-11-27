"use client";

import { useEffect } from "react";
import Image from "next/image";
import Link, { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, CalendarRange, Download, Laptop, ListChecks, Search } from "lucide-react";
import { useApp, useHydrated } from "../../lib/bupath/store";
import { Brand, PlanMenu } from "./app-header";
import { PhotoWarp } from "./photo-warp";
import { SW } from "./ui";

export function Privacy() {
  return (
    <div className="priv">
      <Laptop strokeWidth={SW} />
      <div><span>Privacy built-in</span><span className="sm mu">Your transcript and plan are local to your browser. BUPath saves zero documents you upload.</span></div>
    </div>
  );
}

/** The button's words switch to "Opening…" the moment it is pressed, while the next page loads. */
function CtaLabel({ text }: { text: string }) {
  const { pending } = useLinkStatus();
  return <span aria-live="polite">{pending ? "Opening…" : text}</span>;
}

export function HomeView() {
  const { setup, plan } = useApp();
  const hydrated = useHydrated();
  const router = useRouter();
  useEffect(() => { router.prefetch("/setup"); }, [router]);
  useEffect(() => { if (hydrated && plan) router.replace("/plan"); }, [hydrated, plan, router]);

  const features = [
    { t: "Your plan", d: "Map every semester to graduation and drag any course to recheck the plan.", I: CalendarRange },
    { t: "Your progress", d: "Track every major, minor and BU Hub requirement on the way to graduation.", I: ListChecks },
    { t: "BU's course list", d: "Filter every BU course by Hub area, level or term and see the odds it runs.", I: Search },
    { t: "Export", d: "Open a spreadsheet that checks off every requirement in Sheets or Excel.", I: Download },
  ];
  const started = hydrated && !!setup;

  return (
    <div className="home-page">
      <header className="top">
        <Brand />
        <span className="spacer" />
        {hydrated && <PlanMenu />}
      </header>
      <main className="home-w">
        <figure className="home-photo" style={{ position: "relative" }}>
          <Image src="/img/bu-cas.jpg" fill priority sizes="(max-width: 1240px) 100vw, 1192px" alt="The College of Arts and Sciences building on Commonwealth Avenue, with Marsh Chapel's towers behind it" />
          <PhotoWarp />
        </figure>
        <div className="home">
          <div>
            <h1 className="d">Welcome to BUPath</h1>
            <p className="mu home-lede">Design your BU course list with confidence, meeting the requirements for your major, hub, and college with flexibility. Scope programs and study abroad with no login required. Brought to you by StuGov IT.</p>
            <div className="row home-cta">
              <Link className="btn pri big" href="/setup"><CtaLabel text={started ? "Continue your plan" : "Plan my courses"} /><ArrowRight strokeWidth={SW} /></Link>
            </div>
            <p className="credit">Photo: Fletcher6, CC BY-SA 3.0</p>
          </div>
          <div className="stack">
            <ul className="home-feats">
              {features.map(({ t, d, I }) => (
                <li className="hf" key={t}>
                  <I strokeWidth={SW} />
                  <h2>{t}</h2>
                  <p className="sm mu">{d}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </main>
    </div>
  );
}
