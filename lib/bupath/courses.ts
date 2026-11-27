"use client";

/* Catalog details (titles, credits, BU Hub units) fetched once per course and kept in memory. */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { api, errorText, type CourseInfo, type SearchFilters } from "./api";

const known = new Map<string, CourseInfo | null>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let failed: string | null = null;

// details are kept in this browser for a week, so a reload paints titles before any request
const SAVED = "bupath-courses-v1";
const WEEK = 7 * 24 * 3600 * 1000;
if (typeof window !== "undefined") {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED) ?? "null") as { at: number; courses: CourseInfo[]; unknown?: string[] } | null;
    if (saved && Date.now() - saved.at < WEEK) {
      for (const c of saved.courses) known.set(c.code, c);
      for (const c of saved.unknown ?? []) known.set(c, null);
    }
  } catch { /* nothing saved yet */ }
}
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function save() {
  saveTimer = null;
  try {
    const courses = [...known.values()].filter((c): c is CourseInfo => !!c).slice(-3000);
    const prev = JSON.parse(localStorage.getItem(SAVED) ?? "null") as { at: number } | null;
    const unknown = [...known].filter(([, c]) => c === null).map(([code]) => code).slice(-500);
    localStorage.setItem(SAVED, JSON.stringify({ at: prev && Date.now() - prev.at < WEEK ? prev.at : Date.now(), courses, unknown }));
  } catch { /* storage full or unavailable: the memory copy still works */ }
}

function notify() {
  version++;
  listeners.forEach((l) => l());
  if (typeof window !== "undefined" && !saveTimer) saveTimer = setTimeout(save, 500);
}

function flush() {
  timer = null;
  const codes = [...pending].slice(0, 400);
  codes.forEach((c) => pending.delete(c));
  if (!codes.length) return;
  api.courses(codes).then(
    (r) => {
      failed = null;
      const got = new Map(r.courses.map((c) => [c.code, c]));
      for (const c of codes) known.set(c, got.get(c) ?? null);
      notify();
      if (pending.size) timer = setTimeout(flush, 0);
    },
    (e) => { failed = errorText(e); notify(); },
  );
}

/** Remembers course details that came back from a search, so lookups skip the server. */
export function rememberCourses(list: CourseInfo[]) {
  let added = false;
  for (const c of list) if (!known.get(c.code)) { known.set(c.code, c); added = true; }
  if (added) notify();
}

export function useCourseInfo(codes: (string | null | undefined)[]): { get: (code: string) => CourseInfo | undefined; error: string | null } {
  const v = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => version, () => 0);
  const key = codes.filter(Boolean).join("|");
  useEffect(() => {
    let need = false;
    for (const c of key ? key.split("|") : []) if (!known.has(c) && !pending.has(c)) { pending.add(c); need = true; }
    if (need && !timer) timer = setTimeout(flush, 30);
  }, [key]);
  return useMemo(() => ({ get: (code: string) => known.get(code) ?? undefined, error: failed }), [v]); // eslint-disable-line react-hooks/exhaustive-deps
}

export type SearchState = { courses: CourseInfo[]; total: number; loading: boolean; error: string | null; catalogSource: string | null; departments: string[] };

/** Debounced catalog search. An empty query with no filter returns nothing. */
export function useCourseSearch(q: string, opts: SearchFilters & { limit?: number; enabled?: boolean; offset?: number } = {}): SearchState & { retry: () => void } {
  const [s, setS] = useState<SearchState>({ courses: [], total: 0, loading: false, error: null, catalogSource: null, departments: [] });
  const [tick, setTick] = useState(0);
  const { hub, dept, school, level, season, open, only, need, limit = 8, enabled = true, offset = 0 } = opts;
  const onlyKey = only ? only.join("|") : null;
  const needKey = need ? JSON.stringify(need) : null;
  const active = enabled && (q.trim().length > 0 || !!hub || !!dept || !!school || !!level || !!season || !!open || !!only || !!need);
  useEffect(() => {
    if (!active) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      setS((p) => ({ ...p, loading: true, error: null }));
      api.search({ q, hub, dept, school, level, season, open, only: onlyKey === null ? undefined : onlyKey ? onlyKey.split("|") : [], need: needKey ? JSON.parse(needKey) : undefined, limit, offset }, ctl.signal).then(
        (r) => { rememberCourses(r.courses); setS({ courses: r.courses, total: r.total, loading: false, error: null, catalogSource: r.catalogSource, departments: r.departments ?? [] }); },
        (e) => { if ((e as Error).name !== "AbortError") setS((p) => ({ ...p, loading: false, error: errorText(e) })); },
      );
    }, 180);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q, hub, dept, school, level, season, open, onlyKey, needKey, limit, offset, active, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const empty: SearchState = { courses: [], total: 0, loading: false, error: null, catalogSource: s.catalogSource, departments: [] };
  return { ...(active ? s : empty), retry: () => setTick((x) => x + 1) };
}
