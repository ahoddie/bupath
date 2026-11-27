/**
 * POST /api/engine/<op> with a JSON body; returns JSON. The transcript op also
 * takes a multipart upload (field "file"). See lib/engine/README.md.
 */
import * as engine from "@/lib/engine/server";

const ops: Record<string, (body: never) => Promise<unknown>> = {
  status: () => engine.engineStatus(),
  programs: () => engine.listPrograms(),
  transcript: (b) => engine.importTranscript(b),
  "check-input": (b) => engine.checkInput(b),
  audit: (b) => engine.runAudit(b),
  "credit-check": (b) => engine.runCreditCheck(b),
  plan: (b) => engine.runPlan(b),
  "check-plan": (b) => engine.checkPlan(b),
  offerings: (b) => engine.lookupOfferings(b),
  "hub-alternatives": (b) => engine.hubAlternatives(b),
  "elective-alternatives": (b) => engine.electiveAlternatives(b),
  "abroad-alternatives": (b) => engine.abroadAlternatives(b),
  "late-options": (b) => engine.lateOptions(b),
};

async function bodyOf(request: Request, op: string): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  if (op === "transcript" && type.startsWith("multipart/form-data")) {
    const file = (await request.formData()).get("file");
    if (!(file instanceof Blob)) throw new engine.RequestError('upload the transcript as the "file" field');
    return new Uint8Array(await file.arrayBuffer());
  }
  const text = await request.text();
  return text ? JSON.parse(text) : {};
}

export async function POST(request: Request, { params }: { params: Promise<{ op: string }> }) {
  const { op } = await params;
  const run = ops[op];
  if (!run) return Response.json({ error: `unknown operation "${op}"`, operations: Object.keys(ops) }, { status: 404 });
  try {
    return Response.json(await run((await bodyOf(request, op)) as never));
  } catch (e) {
    if (e instanceof engine.RequestError || e instanceof SyntaxError) return Response.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
