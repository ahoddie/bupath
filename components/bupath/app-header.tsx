"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Download, FileText, RotateCcw, SlidersHorizontal } from "lucide-react";
import { usePlanChecker } from "../../lib/bupath/checker";
import { startOver, useApp, useHydrated } from "../../lib/bupath/store";
import { AvenueMark } from "./logo";
import { SW } from "./ui";

const NAV = [
  { href: "/plan", label: "Plan" },
  { href: "/progress", label: "Progress" },
  { href: "/courses", label: "Courses" },
  { href: "/export", label: "Export" },
];

export function Brand({ href = "/" }: { href?: string }) {
  return (
    <Link className="brand" href={href} aria-label="BUPath home">
      <AvenueMark />
      <span className="wm">BUPath</span>
    </Link>
  );
}

export function PlanMenu() {
  const { plan, setup } = useApp();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = () => { setOpen(false); setConfirm(false); };
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    addEventListener("pointerdown", down); addEventListener("keydown", key);
    return () => { removeEventListener("pointerdown", down); removeEventListener("keydown", key); };
  }, [open]);
  if (!plan && !setup) return null;
  const go = (href: string) => { setOpen(false); router.push(href); };
  return (
    <div className="acct" ref={ref}>
      <button className="btn s q" aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(!open); setConfirm(false); }}>
        <SlidersHorizontal strokeWidth={SW} />Your plan
      </button>
      {open && (
        <div className="acct-m" role="menu">
          {confirm ? (
            <div className="acct-c">
              <p className="sm">Starting over clears your transcript and plan from this browser.</p>
              <div className="row">
                {plan && <button className="btn s" onClick={() => go("/export")}><Download strokeWidth={SW} />Export first</button>}
                <button className="btn s pri" onClick={() => { startOver(); setOpen(false); router.push("/"); }}>Start over</button>
              </div>
            </div>
          ) : (
            <>
              <button role="menuitem" className="opt" onClick={() => go("/setup")}><FileText strokeWidth={SW} />Transcript and programs</button>
              <button role="menuitem" className="opt" onClick={() => { router.prefetch("/"); setConfirm(true); }}><RotateCcw strokeWidth={SW} />Start over</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function AppHeader() {
  const path = usePathname();
  return (
    <header className="top">
      <Brand href="/plan" />
      <nav className="nav" aria-label="Main">
        {NAV.map((n) => (
          <Link key={n.href} href={n.href} aria-current={path === n.href ? "page" : undefined}>{n.label}</Link>
        ))}
      </nav>
      <span className="spacer" />
      <PlanMenu />
    </header>
  );
}

/** Pages inside the app need a plan, so they wait for the browser to load it. */
export function AppShell({ children }: { children: React.ReactNode }) {
  const { plan } = useApp();
  usePlanChecker();
  const hydrated = useHydrated();
  const router = useRouter();
  const ok = hydrated && !!plan;
  useEffect(() => { if (hydrated && !plan) router.replace("/"); }, [hydrated, plan, router]);
  if (!ok) return <AppHeaderPlaceholder />;
  return (
    <>
      <AppHeader />
      <main>{children}</main>
    </>
  );
}

function AppHeaderPlaceholder() {
  return <header className="top"><Brand /></header>;
}
