/**
 * Server-only entry to the engine. Server Components and the route handler
 * call these; each loads the process-wide data once (see node/engine-data.ts)
 * and then works only on the student's own data.
 */
import "server-only";
import { engineData } from "../node/engine-data";
import * as svc from "../service";

export type * from "../service";
export { RequestError } from "../service";

type Data = Awaited<ReturnType<typeof engineData>>;
const withData =
  <A extends unknown[], R>(fn: (data: Data, ...a: A) => R) =>
  async (...a: A): Promise<Awaited<R>> =>
    await fn(await engineData(), ...a);

export const listPrograms = withData(svc.listPrograms);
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
