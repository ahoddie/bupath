/**
 * Server-only entry to the engine. Server Components and the route handler
 * call these; each loads the process-wide data once (see node/engine-data.ts)
 * and then works only on the student's own data.
 */
import "server-only";
import { cacheLife } from "next/cache";
import { engineData, readSupabaseProgramList } from "../node/engine-data";
import * as svc from "../service";

export type * from "../service";
export { RequestError } from "../service";

type Data = Awaited<ReturnType<typeof engineData>>;
const withData =
  <A extends unknown[], R>(fn: (data: Data, ...a: A) => R) =>
  async (...a: A): Promise<Awaited<R>> =>
    await fn(await engineData(), ...a);

/**
 * The program list, cached by Next.js for a day and built into the deployed app, so the picker opens
 * at once. It comes from a small read of the programs alone; the full data stands in where Supabase
 * is not configured.
 */
export async function cachedProgramList() {
  "use cache";
  cacheLife("days");
  const light = await readSupabaseProgramList();
  if (light) return svc.summarizePrograms(light.rows, light.currentCatalogYear);
  return svc.listPrograms(await engineData());
}

export const listPrograms = withData(svc.listPrograms);

/** Starts loading the full data without waiting for it, so a plan built a moment later finds it ready. */
export function warmUp() {
  engineData().catch(() => undefined);
  return { warming: true };
}

export const importTranscript = withData(svc.importTranscript);
export const checkInput = withData(svc.checkInput);
export const runAudit = withData(svc.runAudit);
export const runCreditCheck = withData(svc.runCreditCheck);
export const runPlan = withData(svc.runPlan);
export const checkPlan = withData(svc.checkPlan);
export const lookupOfferings = withData(svc.lookupOfferings);
export const hubAlternatives = withData(svc.hubAlternatives);
export const electiveAlternatives = withData(svc.electiveAlternatives);
export const abroadAlternatives = withData(svc.abroadAlternatives);
export const lateOptions = withData(svc.lateOptions);

/** Where the data came from and how long loading took. */
export async function engineStatus() {
  const d = await engineData();
  return {
    source: d.source,
    catalogSource: d.catalogSource,
    courses: d.catalog.size,
    programs: d.library.programs.length,
    scheduleTerms: d.history?.terms.filter((t) => t.complete).map((t) => t.strm) ?? [],
    offeringTerms: d.offeringTable?.terms ?? [],
    currentCatalogYear: d.currentCatalogYear,
    timings: d.timings,
  };
}
