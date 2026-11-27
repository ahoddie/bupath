/**
 * GET /api/engine/programs: the program list for the picker. It is cached (see cachedProgramList) and
 * prerendered at build time, so it answers without loading the catalog.
 */
import * as engine from "@/lib/engine/server";

export async function GET() {
  return Response.json(await engine.cachedProgramList());
}
