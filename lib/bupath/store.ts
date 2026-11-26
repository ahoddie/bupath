"use client";

import { useSyncExternalStore } from "react";
import { termForDate } from "./catalog";
import type { Setup } from "./generate";
import type { PlanState } from "./plan";

/* Everything lives only in this browser (localStorage). Nothing is sent anywhere. */
export type AppState = { setup: Setup | null; plan: PlanState | null };

const KEY = "bupath-v3";
const EMPTY: AppState = { setup: null, plan: null };
let state: AppState | null = null;
const listeners = new Set<() => void>();

function load(): AppState {
  if (state) return state;
  try {
    const raw = localStorage.getItem(KEY);
    state = raw ? { ...EMPTY, ...(JSON.parse(raw) as AppState) } : EMPTY;
    if (state.plan) state = { ...state, plan: { ...state.plan, current: termForDate(new Date()) } };
  } catch {
    state = EMPTY;
  }
  return state;
}

function write(next: AppState) {
  state = next;
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage blocked: keep it in memory */ }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useApp(): AppState {
  return useSyncExternalStore(subscribe, load, () => EMPTY);
}

/** False during the server render and the first client render, so pages wait before redirecting. */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}

export function usePlan(): PlanState {
  return useApp().plan as PlanState;
}

/** Clears the plan, setup and transcript from this browser. */
export function startOver() {
  try { localStorage.removeItem(KEY); } catch { /* nothing stored */ }
  write(EMPTY);
}
export function setSetup(next: Setup) { write({ ...load(), setup: next }); }
export function commitPlan(plan: PlanState) { write({ ...load(), plan }); }

export function setPlan(next: PlanState | ((s: PlanState) => PlanState)) {
  const cur = load();
  if (!cur.plan) return;
  write({ ...cur, plan: typeof next === "function" ? next(cur.plan) : next });
}

export function toggleDone(code: string) {
  setPlan((s) => ({ ...s, done: s.done.includes(code) ? s.done.filter((k) => k !== code) : [...s.done, code] }));
}
