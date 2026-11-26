/**
 * POST /api/courses: course lookup and search over the catalog the engine has
 * loaded. JSON in and out, nothing stored.
 *
 *   { codes: ["CAS EC 101", ...] }            -> { courses: CourseInfo[] }   (lookup, at most 400)
 *   { q: "intro micro", hub?: "QR2", dept?: "CAS EC", limit?: 40, offset?: 0 }
 *                                              -> { courses, total, catalogSource }
 *
 * Search is ranked and typo-tolerant (lib/engine/course-search.ts). Each
 * searched course carries the title ranges the query matched.
 */
import "server-only";
import { courseSearchIndex, searchCourses } from "@/lib/engine/course-search";
import { engineData, type EngineData } from "@/lib/engine/node/engine-data";
import type { Course } from "@/lib/engine/types";

export interface CourseInfo {
  code: string;
  title: string;
  credits: number;
  creditsMin?: number | null;
  creditsMax?: number | null;
  hubUnits: string[];
  description?: string | null;
  prerequisitesRaw?: string | null;
  catalogYears: string[];
  bulletinUrl?: string | null;
  /** Search only: [start, end) ranges of the title the query matched. */
  titleMatches?: [number, number][];
  /** Search only: the code itself matched. */
  codeMatch?: boolean;
}

export interface CourseSearchResponse {
  courses: CourseInfo[];
  total: number;
  catalogSource: string;
}

const info = (c: Course): CourseInfo => ({
  code: c.code,
  title: c.title,
  credits: c.credits,
  creditsMin: c.creditsMin,
  creditsMax: c.creditsMax,
  hubUnits: c.hubUnits,
  description: c.description ?? null,
  prerequisitesRaw: c.prerequisitesRaw ?? null,
  catalogYears: c.catalogYears,
  bulletinUrl: c.bulletinUrl ?? null,
});

const searchIndex = (data: EngineData) =>
  courseSearchIndex(data.catalog, { currentCatalogYear: data.currentCatalogYear, history: data.history });

/** Builds the search index after a response goes out, so the first search finds it ready. */
function warm(data: EngineData) {
  setTimeout(() => searchIndex(data), 0);
}

export async function POST(request: Request) {
  let body: { codes?: unknown; q?: unknown; hub?: unknown; dept?: unknown; limit?: unknown; offset?: unknown };
  try {
    const text = await request.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return Response.json({ error: "send a JSON body" }, { status: 400 });
  }
  const data = await engineData();
  const { catalog } = data;

  if (Array.isArray(body.codes)) {
    const codes = body.codes.filter((c): c is string => typeof c === "string").slice(0, 400);
    const courses = codes.map((c) => catalog.get(c)).filter((c): c is Course => !!c).map(info);
    warm(data);
    return Response.json({ courses, total: courses.length, catalogSource: data.catalogSource } satisfies CourseSearchResponse);
  }

  const q = typeof body.q === "string" ? body.q.slice(0, 200) : "";
  const hub = typeof body.hub === "string" && body.hub ? body.hub : null;
  const dept = typeof body.dept === "string" && body.dept ? body.dept : null;
  const limit = Math.min(100, Math.max(1, Number(body.limit) || 40));
  const offset = Math.max(0, Number(body.offset) || 0);

  const r = searchCourses(searchIndex(data), q, { hub, dept, limit, offset });
  const courses = r.hits.map((h) => ({ ...info(catalog.get(h.code)!), titleMatches: h.titleMatches, codeMatch: h.codeMatch }));
  return Response.json({ courses, total: r.total, catalogSource: data.catalogSource } satisfies CourseSearchResponse);
}
