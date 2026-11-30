/**
 * GET /api/abroad: BU Study Abroad programs the engine knows, for the setup chooser. Returns
 * { programs: AbroadProgramSummary[] }, cached for a day and prerendered at build time, so the
 * chooser opens without loading the catalog.
 */
import "server-only";
import { cacheLife } from "next/cache";
import { abroadEntries, abroadLoad } from "@/lib/engine/abroad";
import { engineData } from "@/lib/engine/node/engine-data";

export interface AbroadProgramSummary {
  id: string;
  name: string;
  /** "fall" | "spring" | "summer" */
  terms: string[];
  creditsMin: number | null;
  creditsMax: number | null;
  /** Credits a term there holds. */
  credits: number;
  /** BU courses on its list (0 when its pages list none). */
  courses: number;
  /** "London, United Kingdom" */
  place: string | null;
}

async function abroadList() {
  const { abroadPrograms, catalog } = await engineData();
  const programs: AbroadProgramSummary[] = [...abroadPrograms.values()]
    .map((p) => ({
      id: p.id,
      name: p.name,
      terms: p.terms.map((t) => t.toLowerCase()),
      creditsMin: p.creditsMin ?? null,
      creditsMax: p.creditsMax ?? null,
      credits: abroadLoad(p),
      courses: p.offeredCourses.length ? abroadEntries(p, catalog).length : 0,
      place: [p.city, p.country].filter(Boolean).join(", ") || null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { programs };
}

async function cachedAbroadList() {
  "use cache";
  cacheLife("days");
  return abroadList();
}

export async function GET() {
  return Response.json(await cachedAbroadList());
}
