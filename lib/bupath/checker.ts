"use client";

/* After any edit, the engine re-checks the plan (check-plan), re-runs the audit, and
   looks up offering chances for courses that moved. Edits show at once; checks follow. */
import { useEffect, useMemo, useState } from "react";
import { api, errorText } from "./api";
import { checkKey, toEnginePlan, toStudent, withProbabilities } from "./model";
import { setCheck, setPlan, useApp } from "./store";

const DEBOUNCE_MS = 450;

export function usePlanChecker() {
  const { setup, plan } = useApp();
  const [tick, setTick] = useState(0);
  const student = useMemo(() => (setup ? toStudent(setup) : null), [setup]);
  const key = plan && student ? checkKey(plan, student) : null;
  const stale = !!key && !!plan && plan.checkedKey !== key;
  const missing = useMemo(() => {
    if (!plan) return { courses: [] as string[], terms: [] as string[] };
    const items = plan.terms.flatMap((t) => t.items.filter((it) => it.code && it.probability == null && !it.noPrediction).map((it) => [it.code!, t.strm] as const));
    return { courses: [...new Set(items.map(([c]) => c))], terms: [...new Set(items.map(([, s]) => s))] };
  }, [plan]);
  const needOfferings = missing.courses.length > 0;

  useEffect(() => {
    if (!plan || !student || !key || (!stale && !needOfferings)) return;
    const ctl = new AbortController();
    const rev = plan.rev;
    setCheck({ state: "checking" });
    const t = setTimeout(async () => {
      try {
        const enginePlan = toEnginePlan(plan);
        const [c, a, o] = await Promise.all([
          stale ? api.checkPlan({ student, plan: enginePlan }, ctl.signal) : null,
          stale ? api.audit({ student, plan: enginePlan }, ctl.signal) : null,
          needOfferings && missing.courses.length * missing.terms.length <= 2000 ? api.offerings(missing, ctl.signal) : null,
        ]);
        setPlan((p) => {
          if (p.rev !== rev) return p;
          let next = c && a ? { ...p, issues: c.issues, audit: a.audit, requirements: a.requirements, checkedKey: key } : p;
          if (o) next = withProbabilities(next, o.predictions);
          // a course with no prediction keeps an unknown chance, so it is not asked for again
          if (o) next = { ...next, terms: next.terms.map((tm) => ({ ...tm, items: tm.items.map((it) => (it.code && it.probability == null ? { ...it, noPrediction: true } : it)) })) };
          return next;
        });
        setCheck({ state: "idle" });
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        setCheck({ state: "error", error: errorText(e), retry: () => setTick((x) => x + 1) });
      }
    }, DEBOUNCE_MS);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [key, stale, needOfferings, tick]); // eslint-disable-line react-hooks/exhaustive-deps
}
