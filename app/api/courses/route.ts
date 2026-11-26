/**
 * POST /api/courses: course lookup and search over the catalog the engine has
 * loaded. JSON in and out, nothing stored.
 *
 *   { codes: ["CAS EC 101", ...] }            -> { courses: CourseInfo[] }   (lookup, at most 400)
 *   { q: "micro", hub?: "QR2", dept?: "CAS EC", limit?: 40, offset?: 0 }
 *                                              -> { courses, total, catalogSource }
 */
import "server-only";
import { catalogIndex } from "@/lib/engine/catalog-index";
import { engineData } from "@/lib/engine/node/engine-data";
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

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Lower is better: exact code, code prefix, number prefix, title word, title anywhere. */
function rank(c: Course, q: string): number {
  const code = c.code.toLowerCase();
  if (code === q) return 0;
  if (code.startsWith(q)) return 1;
  const rest = code.slice(code.indexOf(" ") + 1); // "cs 111"
  if (rest.startsWith(q)) return 2;
  if (code.includes(q)) return 3;
  const title = c.title.toLowerCase();
  if (title.startsWith(q) || title.includes(` ${q}`)) return 4;
  if (title.includes(q)) return 5;
  return -1;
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
    return Response.json({ courses, total: courses.length, catalogSource: data.catalogSource } satisfies CourseSearchResponse);
  }

  const q = typeof body.q === "string" ? norm(body.q) : "";
  const hub = typeof body.hub === "string" && body.hub ? body.hub : null;
  const dept = typeof body.dept === "string" && body.dept ? body.dept : null;
  const limit = Math.min(100, Math.max(1, Number(body.limit) || 40));
  const offset = Math.max(0, Number(body.offset) || 0);

  const idx = catalogIndex(catalog);
  let pool = idx.all;
  if (hub) pool = idx.byHub.get(hub) ?? [];
  if (dept) {
    const inDept = new Set(idx.byDept.get(dept) ?? []);
    pool = pool.filter((k) => inDept.has(k));
  }

  const hits: { c: Course; r: number }[] = [];
  for (const k of pool) {
    const c = catalog.get(k);
    if (!c) continue;
    const r = q ? rank(c, q) : 6;
    if (r >= 0) hits.push({ c, r });
  }
  hits.sort((a, b) => a.r - b.r || a.c.level - b.c.level || a.c.code.localeCompare(b.c.code));
  return Response.json({
    courses: hits.slice(offset, offset + limit).map((h) => info(h.c)),
    total: hits.length,
    catalogSource: data.catalogSource,
  } satisfies CourseSearchResponse);
}
