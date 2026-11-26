"use client";

import { useSyncExternalStore } from "react";
import type { PlanState, Setup } from "./model";

/* Everything lives only in this browser (localStorage). Only computation goes to BUPath's server. */
export type AppState = { setup: Setup | null; plan: PlanState | null };

const KEY = "bupath-v4";
const OLD_KEYS = ["bupath-v3", "bupath-v2", "bupath-v1"];
const EMPTY: AppState = { setup: null, plan: null };
let state: AppState | null = null;
const listeners = new Set<() => void>();

function valid(x: unknown): x is AppState {
  const s = x as AppState;
  return !!s && typeof s === "object"
    && (s.setup === null || (typeof s.setup === "object" && typeof s.setup.entryStrm === "string" && Array.isArray(s.setup.history)))
    && (s.plan === null || (typeof s.plan === "object" && Array.isArray(s.plan.terms) && Array.isArray(s.plan.rail)));
}

function load(): AppState {
  if (state) return state;
  try {
    for (const k of OLD_KEYS) localStorage.removeItem(k);
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? { ...EMPTY, ...JSON.parse(raw) } : EMPTY;
    state = valid(parsed) ? parsed : EMPTY;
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
export function useSetup(): Setup {
  return useApp().setup as Setup;
}
export const getApp = () => load();

/** Clears the plan, setup and transcript from this browser. */
export function startOver() {
  try { localStorage.removeItem(KEY); } catch { /* nothing stored */ }
  write(EMPTY);
}
export function setSetup(next: Setup | ((s: Setup | null) => Setup)) {
  const cur = load();
  write({ ...cur, setup: typeof next === "function" ? next(cur.setup) : next });
}
export function commitPlan(plan: PlanState) { write({ ...load(), plan }); }

export function setPlan(next: PlanState | ((s: PlanState) => PlanState)) {
  const cur = load();
  if (!cur.plan) return;
  const plan = typeof next === "function" ? next(cur.plan) : next;
  if (plan !== cur.plan) write({ ...cur, plan });
}

/* ---------- plan checks: whether the latest edit has been checked (kept in memory only) ---------- */
export type CheckState = { state: "idle" | "checking" | "error"; error?: string; retry?: () => void };
let check: CheckState = { state: "idle" };
const checkListeners = new Set<() => void>();
export function setCheck(next: CheckState) { check = next; checkListeners.forEach((l) => l()); }
export function useCheck(): CheckState {
  return useSyncExternalStore((l) => { checkListeners.add(l); return () => { checkListeners.delete(l); }; }, () => check, () => check);
}
