/** Catalog details the pages show for a course: title, credits, BU Hub units and Bulletin text. */
import type { Catalog, Course, CourseVariant } from "./types";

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
  /** The home course this lettered schedule code stands in for. */
  variantOf?: string | null;
  /** Lettered schedule codes that run this course, such as a summer section. */
  variants?: CourseVariant[];
  /** Search only: [start, end) ranges of the title the query matched. */
  titleMatches?: [number, number][];
  /** Search only: the code itself matched. */
  codeMatch?: boolean;
}

export const courseInfo = (c: Course): CourseInfo => ({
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
  variantOf: c.variantOf ?? null,
  ...(c.variants?.length ? { variants: c.variants } : {}),
});

/** Details for each code the catalog knows, in order, without repeats. */
export const courseInfos = (catalog: Catalog, codes: Iterable<string | null | undefined>): CourseInfo[] =>
  [...new Set([...codes].filter((c): c is string => !!c))].flatMap((c) => {
    const x = catalog.get(c);
    return x ? [courseInfo(x)] : [];
  });
