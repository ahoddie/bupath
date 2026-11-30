/* Calls to BUPath's server: the engine (/api/engine/<op>) and catalog lookups.
   Only computation goes through here; the student's data stays in this browser. */
import type { AbroadProgramSummary } from "../../app/api/abroad/route";
import type { CourseInfo, CourseSearchResponse } from "../../app/api/courses/route";
import type { AuditResult } from "../engine/audit";
import type { CapacityResult } from "../engine/capacity";
import type { BuildIssue, SetSource } from "../engine/requirements";
import type { AbroadAlternative, ElectiveAlternative, HubAlternative, LateOption, LatePlan, ProgramSummary, StudentInput, TranscriptResponse } from "../engine/service";
import type { Plan, Strm } from "../engine/types";
import type { Issue } from "../engine/validate";
import type { InputIssue } from "../engine/validate-input";

/** Catalog search filters: school prefixes ("CAS" or "SED,WED"), department ("CAS EC"), BU Hub unit, level, season, no prerequisites, only these codes. */
export type SearchFilters = { hub?: string; dept?: string; school?: string; level?: string; season?: string; open?: boolean; only?: string[]; need?: { codes?: string[]; filters?: import("../engine/types").PatternFilter[] } };
export type { AbroadAlternative, AbroadProgramSummary, AuditResult, ElectiveAlternative, HubAlternative, LateOption, LatePlan, CapacityResult, CourseInfo, InputIssue, Issue, Plan, ProgramSummary, SetSource, StudentInput, TranscriptResponse };

export type RequirementsSummary = { sources: SetSource[]; issues: BuildIssue[]; totalCredits: number };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function post<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: body instanceof FormData ? undefined : { "content-type": "application/json" },
      body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError("BUPath's server is out of reach right now", 0);
  }
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const msg = (json as { error?: string } | null)?.error;
    throw new ApiError(msg ? `BUPath's server answered: ${msg}` : `BUPath's server had a problem (${res.status})`, res.status);
  }
  return json as T;
}

/** A cached, prebuilt list the server answers without loading the catalog. */
async function get<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal }).catch((e: Error) => {
    if (e.name === "AbortError") throw e;
    throw new ApiError("BUPath's server is out of reach right now", 0);
  });
  if (!res.ok) throw new ApiError(`BUPath's server had a problem (${res.status})`, res.status);
  return (await res.json()) as T;
}

type Student = { student: StudentInput; now?: Strm };

export const api = {
  programs: (signal?: AbortSignal) => get<{ programs: ProgramSummary[]; currentCatalogYear: string }>("/api/engine/programs", signal),
  /** Starts the server loading the catalog, so the plan built after setup comes back quickly. */
  warm: () => post<{ warming: boolean }>("/api/engine/warm", {}).catch(() => undefined),
  transcriptFile: (file: File, signal?: AbortSignal) => {
    const form = new FormData();
    form.append("file", file);
    return post<TranscriptResponse>("/api/engine/transcript", form, signal);
  },
  transcriptText: (text: string, signal?: AbortSignal) => post<TranscriptResponse>("/api/engine/transcript", { text }, signal),
  checkInput: (b: Student & { plan?: Plan }, signal?: AbortSignal) => post<{ issues: InputIssue[] }>("/api/engine/check-input", b, signal),
  creditCheck: (b: Student, signal?: AbortSignal) => post<CapacityResult>("/api/engine/credit-check", b, signal),
  audit: (b: Student & { plan?: Plan }, signal?: AbortSignal) => post<{ requirements: RequirementsSummary; audit: AuditResult }>("/api/engine/audit", b, signal),
  plan: (b: Student, signal?: AbortSignal) => post<{ requirements: RequirementsSummary; plan: Plan; audit: AuditResult; issues: Issue[]; courses?: CourseInfo[]; late?: LatePlan }>("/api/engine/plan", b, signal),
  checkPlan: (b: Student & { plan: Plan }, signal?: AbortSignal) => post<{ issues: Issue[] }>("/api/engine/check-plan", b, signal),
  offerings: (b: { courses: string[]; terms: Strm[] }, signal?: AbortSignal) => post<{ predictions: { course: string; strm: Strm; probability: number; reason: string }[] }>("/api/engine/offerings", b, signal),
  lateOptions: (b: Student, signal?: AbortSignal) => post<{ late: LatePlan | null; options: LateOption[] }>("/api/engine/late-options", b, signal),
  hubAlternatives: (b: Student & { plan: Plan; code: string; strm: Strm }, signal?: AbortSignal) => post<{ units: string[]; alternatives: HubAlternative[] }>("/api/engine/hub-alternatives", b, signal),
  electiveAlternatives: (b: Student & { plan: Plan; code: string; strm: Strm }, signal?: AbortSignal) =>
    post<{ requirement: string; program: string; alternatives: ElectiveAlternative[] }>("/api/engine/elective-alternatives", b, signal),
  abroadAlternatives: (b: Student & { plan: Plan; strm: Strm; code: string | null }, signal?: AbortSignal) =>
    post<{ program: string; programId: string; alternatives: AbroadAlternative[] }>("/api/engine/abroad-alternatives", b, signal),
  courses: (codes: string[], signal?: AbortSignal) => post<CourseSearchResponse>("/api/courses", { codes }, signal),
  search: (q: { q: string } & SearchFilters & { limit?: number; offset?: number }, signal?: AbortSignal) => post<CourseSearchResponse>("/api/courses", q, signal),
  abroad: (signal?: AbortSignal) => get<{ programs: AbroadProgramSummary[] }>("/api/abroad", signal),
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
