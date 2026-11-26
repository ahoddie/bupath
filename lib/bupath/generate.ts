/* Turns the setup answers and transcript into a first plan through graduation. */
import {
  CATALOG, COLLEGES, HUB_AREAS, PRE, RAIL, catalogFor, defaultFinish, programById, termForDate, termIndex, termsFor,
  type Course, type Program,
} from "./catalog";
import { openSlot, type PlanState } from "./plan";

export type Entry = { code: string; title: string; credits: number; term: string; grade?: string };

export type Setup = {
  start: string;
  finish: string;
  catalog: string;
  college: string;
  majors: string[];
  minors: string[];
  abroad: { on: boolean; term: string; city: string };
  summer: { on: boolean; terms: string[] };
  transcript: Entry[];
  transcriptFile: string | null;
  transcriptSeen: boolean;
};

export function blankSetup(now: Date): Setup {
  const cur = termForDate(now);
  const start = cur.startsWith("Summer") ? `Fall ${now.getFullYear()}` : cur;
  return {
    start, finish: defaultFinish(start), catalog: catalogFor(start), college: COLLEGES[0], majors: [], minors: [],
    abroad: { on: false, term: "", city: "" }, summer: { on: false, terms: [] }, transcript: [], transcriptFile: null, transcriptSeen: false,
  };
}

/** Sets the transcript and moves the start term back to the earliest semester on it. */
export function withTranscript(setup: Setup, transcript: Entry[], file: string | null = setup.transcriptFile): Setup {
  const terms = transcript.filter((e) => e.term !== PRE).map((e) => e.term);
  let start = setup.start;
  for (const t of terms) {
    const fixed = t.startsWith("Summer") ? `Fall ${t.split(" ")[1]}` : t;
    if (termIndex(fixed) < termIndex(start)) start = fixed;
  }
  const moved = start !== setup.start;
  return { ...setup, transcript, transcriptFile: file, start, finish: moved ? defaultFinish(start) : setup.finish, catalog: moved ? catalogFor(start) : setup.catalog };
}

const level = (k: string) => Number(k.slice(-3)) || 0;
const IN_PROGRESS = new Set(["IP", "I", ""]);

export function buildPlan(setup: Setup, now: Date): PlanState {
  const abroad = setup.abroad.on && setup.abroad.term ? { term: setup.abroad.term, city: setup.abroad.city || "Abroad" } : null;
  const terms = termsFor(setup.start, setup.finish, abroad);
  const current = termForDate(now);
  const cur = termIndex(current);
  const rows: Record<string, string[]> = Object.fromEntries([...terms.map((t) => [t.name, [] as string[]]), [RAIL, []]]);
  const done: string[] = [], grades: Record<string, string> = {}, custom: Record<string, Course> = {};
  const real = terms.filter((t) => !t.pre);
  const firstIdx = termIndex(real[0].name);

  /* 1. What the transcript says */
  for (const e of setup.transcript) {
    if (!CATALOG[e.code]) custom[e.code] = { title: e.title || e.code, credits: e.credits || 4, hub: [] };
    let term = e.term;
    if (term !== PRE && (!rows[term] || termIndex(term) < firstIdx)) term = PRE;
    if (Object.values(rows).some((l) => l.includes(e.code))) continue;
    rows[term].push(e.code);
    const g = (e.grade ?? "").toUpperCase();
    if (g && !IN_PROGRESS.has(g)) grades[e.code] = g;
    if (term === PRE || termIndex(term) < cur || (g && !IN_PROGRESS.has(g))) done.push(e.code);
  }
  const taken = new Set(Object.values(rows).flat());
  const lastTranscript = Math.max(-1, ...setup.transcript.filter((e) => e.term !== PRE && rows[e.term]).map((e) => termIndex(e.term)));

  /* 2. Requirement courses still to take, shared courses first */
  const programs = [...setup.majors, ...setup.minors].map(programById).filter((p): p is Program => !!p);
  const shareCount = (k: string) => programs.filter((P) => P.items.some((it) => it.options.includes(k))).length;
  const chosen: string[] = [];
  for (const P of programs) for (const it of P.items) {
    let have = it.options.filter((k) => taken.has(k) || chosen.includes(k)).length;
    const pool = it.options.filter((k) => !taken.has(k) && !chosen.includes(k)).sort((a, b) => shareCount(b) - shareCount(a) || level(a) - level(b));
    for (const k of pool) { if (have >= it.need) break; chosen.push(k); have++; }
  }
  /* prerequisites the plan needs first */
  for (let i = 0; i < chosen.length; i++) {
    const pre = CATALOG[chosen[i]]?.prereq;
    if (pre && !taken.has(pre) && !chosen.includes(pre)) chosen.push(pre);
  }
  const depth = (k: string): number => { const p = CATALOG[k]?.prereq; return p && chosen.includes(p) ? 1 + depth(p) : 0; };
  chosen.sort((a, b) => depth(a) - depth(b) || level(a) - level(b));

  /* 3. BU Hub units the plan still needs */
  const all = [...taken, ...chosen];
  const hubSlots: string[] = [];
  for (const [area, n] of HUB_AREAS) {
    const have = all.filter((k) => (CATALOG[k] ?? custom[k])?.hub.includes(area)).length;
    for (let i = have; i < n; i++) hubSlots.push(area);
  }

  /* 4. Place everything, term by term */
  const fillable = real.filter((t) => !t.summer && termIndex(t.name) >= cur && termIndex(t.name) > lastTranscript);
  const cr = (t: string) => rows[t].reduce((a, k) => a + (k.startsWith("ph:") ? 4 : (CATALOG[k] ?? custom[k])?.credits ?? 4), 0);
  const placedAt = (k: string) => terms.findIndex((t) => rows[t.name].includes(k));
  for (const k of chosen) {
    const pre = CATALOG[k]?.prereq;
    const spot = fillable.find((t) => {
      if (t.abroad || cr(t.name) + 4 > 16) return false;
      if (!pre || done.includes(pre)) return true;
      const pi = placedAt(pre);
      return pi >= 0 && pi < terms.indexOf(t);
    });
    rows[spot ? spot.name : RAIL].push(k);
  }
  const abroadTerm = fillable.find((t) => t.abroad);
  for (const area of hubSlots) {
    const spot = (abroadTerm && cr(abroadTerm.name) + 4 <= 16 ? abroadTerm : null) ?? [...fillable].reverse().find((t) => cr(t.name) + 4 <= 16);
    rows[spot ? spot.name : RAIL].push(openSlot(area));
  }

  /* 5. Summer terms the student wants */
  const summers = setup.summer.on ? setup.summer.terms.filter((t) => rows[t]) : [];
  for (const sname of summers) {
    const fromRail = rows[RAIL].find((k) => k.startsWith("ph:"));
    if (fromRail) { rows[RAIL] = rows[RAIL].filter((k) => k !== fromRail); rows[sname].push(fromRail); }
    else if (!rows[sname].length) rows[sname].push(openSlot("Free elective"));
  }

  /* 6. Free electives so every semester reaches 16 credits */
  for (const t of fillable) {
    while (cr(t.name) < 16) rows[t.name].push(openSlot("Free elective"));
  }

  return {
    rows, done, summers, honors: [], terms, current, graduation: setup.finish, college: setup.college,
    programs: programs.map((p) => p.id), custom, grades,
  };
}
