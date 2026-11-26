/**
 * POST /api/abroad: BU Study Abroad programs the engine knows, for the setup
 * chooser. Returns { programs: AbroadProgramSummary[] }.
 */
import "server-only";
import { engineData } from "@/lib/engine/node/engine-data";

export interface AbroadProgramSummary {
  id: string;
  name: string;
  /** "fall" | "spring" | "summer" */
  terms: string[];
  creditsMin: number | null;
  creditsMax: number | null;
}

export async function POST() {
  const { abroadPrograms } = await engineData();
  const programs: AbroadProgramSummary[] = [...abroadPrograms.values()]
    .map((p) => ({ id: p.id, name: p.name, terms: p.terms.map((t) => t.toLowerCase()), creditsMin: p.creditsMin ?? null, creditsMax: p.creditsMax ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return Response.json({ programs });
}
