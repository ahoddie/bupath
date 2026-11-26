/**
 * Indexed catalog lookups. Built once per catalog object (held in a WeakMap),
 * so a server process that keeps one catalog pays for the index once and
 * every request after that narrows pattern searches to a department, school
 * or HUB unit instead of scanning every course.
 */
import { matchesFilter, parseCode } from "./rules";
import type { Catalog, PatternFilter } from "./types";

export interface CatalogIndex {
  /** Every code, sorted. */
  all: string[];
  /** "CAS CS" -> sorted codes */
  byDept: Map<string, string[]>;
  /** "CS" -> sorted codes across schools */
  byDeptOnly: Map<string, string[]>;
  /** "CAS" -> sorted codes */
  bySchool: Map<string, string[]>;
  /** "QR2" -> sorted codes */
  byHub: Map<string, string[]>;
}

const cache = new WeakMap<Catalog, CatalogIndex>();

function push(m: Map<string, string[]>, k: string, v: string) {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
}

export function catalogIndex(catalog: Catalog): CatalogIndex {
  const hit = cache.get(catalog);
  if (hit) return hit;
  const all = [...catalog.keys()].sort();
  const idx: CatalogIndex = { all, byDept: new Map(), byDeptOnly: new Map(), bySchool: new Map(), byHub: new Map() };
  for (const code of all) {
    const p = parseCode(code);
    if (!p) continue;
    push(idx.byDept, `${p.school} ${p.dept}`, code);
    push(idx.byDeptOnly, p.dept, code);
    push(idx.bySchool, p.school, code);
    for (const h of catalog.get(code)!.hubUnits) push(idx.byHub, h, code);
  }
  cache.set(catalog, idx);
  return idx;
}

/** The smallest indexed list that can hold every match of the filter. */
function narrow(f: PatternFilter, idx: CatalogIndex): string[] {
  const lists: string[][] = [];
  if (f.school && f.dept) lists.push(idx.byDept.get(`${f.school} ${f.dept}`) ?? []);
  else if (f.dept) lists.push(idx.byDeptOnly.get(f.dept) ?? []);
  else if (f.school) lists.push(idx.bySchool.get(f.school) ?? []);
  if (f.depts?.length) {
    const u = f.depts.flatMap((d) => (f.school ? idx.byDept.get(`${f.school} ${d}`) : idx.byDeptOnly.get(d)) ?? []);
    lists.push(u.sort());
  }
  if (f.hub) lists.push(idx.byHub.get(f.hub) ?? []);
  if (!lists.length) return idx.all;
  return lists.reduce((a, b) => (b.length < a.length ? b : a));
}

/** Sorted catalog codes that match a pattern filter. */
export function codesMatching(f: PatternFilter, catalog: Catalog): string[] {
  return narrow(f, catalogIndex(catalog)).filter((code) => matchesFilter(code, f, catalog));
}
