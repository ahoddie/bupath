/**
 * POST /api/courses: course lookup and search over the catalog the engine has
 * loaded. JSON in and out, nothing stored.
 *
 *   { codes: ["CAS EC 101", ...] }            -> { courses: CourseInfo[] }   (lookup, at most 400)
 *   { q: "intro micro", hub?: "QR2", dept?: "CAS EC", school?: "CAS", level?: "100",
 *     season?: "fall", open?: true, only?: [codes], need?: { codes, filters }, limit?: 40, offset?: 0 }
 *                                              -> { courses, total, catalogSource, departments? }
 *
 * `departments` lists the school's departments ("CAS EC") when `school` is set.
 *
 * Search is ranked and typo-tolerant (lib/engine/course-search.ts). Each
 * searched course carries the title ranges the query matched.
 */
import "server-only";
import { courseSearchIndex, searchCourses } from "@/lib/engine/course-search";
import { engineData, type EngineData } from "@/lib/engine/node/engine-data";
import { courseInfo, type CourseInfo } from "@/lib/engine/course-info";
import type { Course, PatternFilter } from "@/lib/engine/types";

export type { CourseInfo };

export interface CourseSearchResponse {
  courses: CourseInfo[];
  total: number;
  catalogSource: string;
  departments?: string[];
}

const info = courseInfo;

const searchIndex = (data: EngineData) =>
  courseSearchIndex(data.catalog, { currentCatalogYear: data.currentCatalogYear, history: data.history });

/** Builds the search index after a response goes out, so the first search finds it ready. */
function warm(data: EngineData) {
  setTimeout(() => searchIndex(data), 0);
}

export async function POST(request: Request) {
  let body: { codes?: unknown; q?: unknown; hub?: unknown; dept?: unknown; school?: unknown; level?: unknown; season?: unknown; open?: unknown; only?: unknown; need?: unknown; limit?: unknown; offset?: unknown };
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
  const str = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 40) : null);
  const school = str(body.school);
  const level = str(body.level);
  const season = str(body.season);
  const open = body.open === true;
  const only = Array.isArray(body.only) ? body.only.filter((c): c is string => typeof c === "string").slice(0, 400) : null;
  const n = body.need && typeof body.need === "object" ? (body.need as { codes?: unknown; filters?: unknown }) : null;
  const need = n ? {
    codes: Array.isArray(n.codes) ? n.codes.filter((c): c is string => typeof c === "string").slice(0, 400) : [],
    filters: Array.isArray(n.filters) ? (n.filters.filter((f) => f && typeof f === "object").slice(0, 20) as PatternFilter[]) : [],
  } : null;
  const limit = Math.min(100, Math.max(1, Number(body.limit) || 40));
  const offset = Math.max(0, Number(body.offset) || 0);

  const idx = searchIndex(data);
  const r = searchCourses(idx, q, { hub, dept, school, level, season, open, only, need, limit, offset });
  const prefixes = school?.split(",") ?? [];
  const departments = school ? [...idx.depts.keys()].filter((d) => prefixes.includes(d.split(" ")[0])).sort() : undefined;
  const courses = r.hits.map((h) => ({ ...info(catalog.get(h.code)!), titleMatches: h.titleMatches, codeMatch: h.codeMatch }));
  return Response.json({ courses, total: r.total, catalogSource: data.catalogSource, departments } satisfies CourseSearchResponse);
}
