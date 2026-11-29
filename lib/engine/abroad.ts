/**
 * Study abroad terms: which of a program's courses a student takes there.
 *
 * A BU Study Abroad program lists BU courses (from its program pages, read by
 * `scripts/parse_abroad_courses.py`). An abroad term holds the program's
 * credit load in courses from that list, chosen in three passes:
 *
 * 1. The program's required courses. A required language list ("Required
 *    Language Course") or a list that says "one" takes one course: the one
 *    that fills a requirement, else the next in a sequence the student has
 *    started, else the first level. Any other required list is taken whole.
 * 2. Courses that fill the student's open requirements, one at a time, each
 *    pick scored by the requirements it fills (major and college first, then
 *    minors, special programs and BU Hub units) less the prerequisites it
 *    still needs; the audit runs again after each pick.
 * 3. Electives from the list toward the credit load: courses with nothing
 *    left to take first, in the student's own departments, then with more Hub
 *    units, then lower numbers.
 *
 * A program whose pages list no BU courses holds placeholders at its credit
 * load, named for the areas of study it offers and labeled "Placeholder:".
 */
import type { OpenSlot } from "./audit";
import { parseCode } from "./rules";
import { LANGUAGE_DEPTS } from "./timing";
import type { AbroadCourse, AbroadProgram, Catalog, LayerKind } from "./types";
import { BU_RULES } from "./types";

/** Credits an abroad term holds: the program's load, else a standard term. */
export function abroadLoad(p: Pick<AbroadProgram, "creditsMin" | "creditsMax" | "termCredits"> | null | undefined): number {
  return p?.termCredits ?? p?.creditsMax ?? p?.creditsMin ?? BU_RULES.creditsPerCourse * BU_RULES.standardCourses;
}

/** The program's course list; a program known only by its codes lists each as its own course. */
export function abroadEntries(p: Pick<AbroadProgram, "courses" | "offeredCourses">, catalog: Catalog): AbroadCourse[] {
  if (p.courses?.length) return p.courses;
  return p.offeredCourses.map((code) => {
    const c = catalog.get(code);
    return { code, codes: [code], title: c?.title ?? null, credits: c?.credits ?? null, hub: [], prerequisites: null, required: false, group: null };
  });
}

/** Whether the program lists the course under this code or one listed beside it. */
export function abroadLists(p: Pick<AbroadProgram, "offeredCourses"> | null | undefined, code: string): boolean {
  return !!p && p.offeredCourses.includes(code);
}

const LAYER_WEIGHT: Record<LayerKind, number> = { major: 10, college: 9, minor: 8, special: 7, hub: 4, university: 0 };

export interface AbroadPick {
  code: string;
  credits: number;
  slots: OpenSlot[];
  reason: string;
  required: boolean;
}

export interface AbroadChoiceInput {
  catalog: Catalog;
  program: AbroadProgram;
  /** Credits the term holds. */
  load: number;
  /** The open requirement slots now (the caller re-runs the audit after each pick). */
  open: () => OpenSlot[];
  /** Whether the student may take this code abroad: not taken, not planned, its timing fits the term. */
  usable: (code: string) => boolean;
  /** Courses the student still has to add before it (its prerequisite chain); 0 when its prerequisites are met. */
  gap: (code: string) => number;
  /** The courses `gap` counts and the terms they take one after another, or null when a prerequisite has no route. */
  chain?: (code: string) => { courses: string[]; terms: number } | null;
  /** Fall and spring terms at BU before this one. */
  termsBefore?: number;
  /** The term's season: a list the program runs in one season only ("Spring Only Courses") stays out of the others. */
  season?: string;
  /** Whether a course taken here leaves its program's courses after it more terms than remain: an elective pick passes it by. */
  delays?: (code: string) => boolean;
  /** Departments the student's own programs name ("CAS EC"). */
  interest: (code: string) => boolean;
  /** Codes taken or planned before this term (history, courses already chosen). */
  known: () => Iterable<string>;
  /** Records a pick so the next audit counts it. */
  add: (pick: AbroadPick) => void;
}

/** BU's language departments by the language's name, for lists "taught in Spanish". */
const LANGUAGE_DEPT: Record<string, string> = {
  arabic: "LY", chinese: "LC", mandarin: "LC", french: "LF", german: "LG", hebrew: "LH", hindi: "LN", italian: "LI",
  japanese: "LJ", korean: "LK", persian: "LZ", portuguese: "LP", russian: "LR", spanish: "LS", turkish: "LT",
};

/** The language a department teaches ("LI" → "Italian"). */
const languageName = (dept: string) => {
  const name = Object.entries(LANGUAGE_DEPT).find(([, d]) => d === dept)?.[0];
  return name ? name[0].toUpperCase() + name.slice(1) : "language";
};

/** Most prerequisite courses a requirement pick may bring along, to be taken at BU before the term abroad. */
const MAX_GAP = 2;

const isLanguage = (code: string) => {
  const p = parseCode(code);
  return !!p && LANGUAGE_DEPTS.includes(p.dept);
};

/**
 * Chooses the abroad term's courses, calling `add` for each so the audit sees it before the next pick.
 * Returns the picks and the credits left for a placeholder.
 */
export function chooseAbroadCourses(inp: AbroadChoiceInput): { picks: AbroadPick[]; left: number } {
  const { catalog, program } = inp;
  const name = program.name;
  const picks: AbroadPick[] = [];
  let left = inp.load;
  const creditsOf = (code: string, e: AbroadCourse) => catalog.get(code)?.credits ?? e.credits ?? BU_RULES.creditsPerCourse;
  const only = (e: AbroadCourse) => /\b(fall|spring|summer)\s+only\b/i.exec(e.group ?? "")?.[1].toLowerCase();
  const entries = abroadEntries(program, catalog).filter((e) => !inp.season || !only(e) || inp.season.startsWith(only(e)!));
  const used = new Set<AbroadCourse>();
  const pickedCodes = new Set<string>();
  const codesOf = (e: AbroadCourse) => e.codes.filter((c) => catalog.has(c) && !pickedCodes.has(c) && inp.usable(c));

  const slotsFor = (code: string, open: OpenSlot[]) =>
    open.filter((o) => !o.unresolved && !o.overlap && o.layer !== "university" && (o.missingCourses > 0 || o.missingCredits > 0) && !o.filters.some((f) => f.any_course) && o.accepts(code));
  const gainOf = (slots: OpenSlot[]) => slots.reduce((s, o) => s + LAYER_WEIGHT[o.layer], 0);
  const take = (e: AbroadCourse, code: string, slots: OpenSlot[], reason: string, required: boolean) => {
    const credits = creditsOf(code, e);
    const pick = { code, credits, slots, reason, required };
    picks.push(pick);
    used.add(e);
    for (const c of e.codes) pickedCodes.add(c);
    left -= credits;
    inp.add(pick);
  };
  const fits = (code: string, e: AbroadCourse) => creditsOf(code, e) <= left;

  // the student's level in each language before the term: a language course abroad goes one level past it
  // (the first level when it is new), one course per language; a list taught in a language asks for the second year
  const levelBefore = new Map<string, number>();
  for (const c of inp.known()) {
    const pc = parseCode(c);
    if (pc && LANGUAGE_DEPTS.includes(pc.dept)) levelBefore.set(pc.dept, Math.max(levelBefore.get(pc.dept) ?? 0, Math.floor(pc.numeric / 100) * 100));
  }
  const langOk = (code: string, e: AbroadCourse) => {
    const pc = parseCode(code);
    if (!pc) return false;
    if (LANGUAGE_DEPTS.includes(pc.dept)) {
      if ([...pickedCodes].some((x) => parseCode(x)?.dept === pc.dept)) return false;
      const before = levelBefore.get(pc.dept);
      if (pc.numeric >= (before ? before + 200 : 200)) return false;
    }
    const taught = /taught in (\w+)/i.exec(e.group ?? "")?.[1]?.toLowerCase();
    const dept = taught ? LANGUAGE_DEPT[taught] : undefined;
    return !dept || (levelBefore.get(dept) ?? 0) >= 200;
  };

  // whether a major or minor open requirement counts this language course or a higher one in its language
  const majorCountsFrom = (code: string, open: OpenSlot[]) => {
    const pc = parseCode(code);
    if (!pc) return false;
    const mine = open.filter((o) => (o.layer === "major" || o.layer === "minor") && !o.unresolved && (o.missingCourses > 0 || o.missingCredits > 0));
    for (const c of catalog.values()) {
      if (c.dept !== pc.dept || c.schoolPrefix !== pc.school) continue;
      const n = parseCode(c.code)?.numeric ?? 0;
      if (n >= pc.numeric && mine.some((o) => o.accepts(c.code))) return true;
    }
    return false;
  };

  // a course whose prerequisite chain the student's own degree asks for anyway, and that fits in the terms at BU before
  // this one (MA 123, MA 124 and MA 225 before Differential Equations in a sophomore spring; LI 111 to LI 211 before LI 212)
  // A language counts only when the major or minor asks for it: any language meets a college's language requirement.
  const ahead = (code: string, open: OpenSlot[]) => {
    if (inp.gap(code) === 0 || !inp.chain) return false;
    const chain = inp.chain(code);
    if (!chain || chain.terms > (inp.termsBefore ?? 0)) return false;
    const own = (o: OpenSlot) => o.layer === "major" || o.layer === "minor" || (o.layer === "college" && !isLanguage(code));
    // the lower levels of a language the major or minor counts at this level or above come along anyway
    // (LC 111 to LC 212 before LC 311, where the Chinese major counts from the third year; LI 111 to LI 211
    // before LI 212, where the Italian & Linguistics major counts from LI 303)
    const dept = parseCode(code)?.dept;
    const majorLanguage = isLanguage(code) && majorCountsFrom(code, open);
    return chain.courses.every((x) => slotsFor(x, open).some(own) || (majorLanguage && parseCode(x)?.dept === dept));
  };

  // 1. the program's required courses
  const groups = new Map<string, AbroadCourse[]>();
  // a required language course stands for one course in that language at the student's level: the program's
  // other courses in it ("Language Courses") join its group
  const langOf = (e: AbroadCourse) => (isLanguage(e.code) ? parseCode(e.code)!.dept : null);
  const requiredLangs = new Set(entries.filter((e) => e.required).map(langOf).filter((d): d is string => !!d));
  // a required course keeps its own list when that list holds other subjects too (Madrid's "Other Required
  // Courses": Cultures of Spain beside Differential Equations and Electric Circuits)
  const mixedGroup = (e: AbroadCourse) => entries.some((x) => x.group === e.group && langOf(x) !== langOf(e));
  for (const e of entries) {
    const lang = langOf(e);
    const joins = !!lang && requiredLangs.has(lang) && (/language/i.test(e.group ?? "") || (e.required && !mixedGroup(e)));
    if (!e.required && !joins) continue;
    const key = joins ? `language: ${lang}` : (e.group ?? "");
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  for (const [group, list] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const one = /\bone\b|language/i.test(group) || (list.length > 1 && list.every((e) => isLanguage(e.code)) && new Set(list.map((e) => e.code.slice(0, 6))).size === 1);
    if (one) {
      const open = inp.open();
      const opts = list
        .flatMap((e) => codesOf(e).filter((c) => fits(c, e) && (inp.gap(c) === 0 || ahead(c, open))).map((code) => ({ e, code })))
        .map((o) => {
          const tree = catalog.get(o.code)?.prerequisites;
          return { ...o, slots: slotsFor(o.code, open), continues: !!tree, n: parseCode(o.code)?.numeric ?? 0, depth: inp.gap(o.code) };
        });
      // the furthest level the major or minor leads to, then a requirement it fills, then the next course in a
      // sequence already started, then the first level
      opts.sort((a, b) => b.depth - a.depth || gainOf(b.slots) - gainOf(a.slots) || Number(b.continues) - Number(a.continues) || a.n - b.n || a.code.localeCompare(b.code));
      const best = opts[0];
      const what = group.startsWith("language: ") ? `one ${languageName(group.slice(10))} course at your level` : `one course from its ${group ? group.replace(/[:\s]+$/, "").toLowerCase() : "required"} list`;
      if (best) take(best.e, best.code, best.slots, `${name} asks for ${what}.`, true);
      continue;
    }
    // a course the program requires comes along whenever its prerequisites fit in the terms at BU before
    // (Electric Circuits in Madrid for a biomedical engineer, who adds EK 131 and EK 210 first)
    const before = (c: string) => {
      const ch = inp.chain?.(c);
      return !!ch && ch.terms <= (inp.termsBefore ?? 0);
    };
    for (const e of list) {
      const open = inp.open();
      const code = codesOf(e).filter((c) => fits(c, e) && (inp.gap(c) <= MAX_GAP || ahead(c, open) || before(c))).sort((a, b) => inp.gap(a) - inp.gap(b) || a.localeCompare(b))[0];
      if (code) take(e, code, slotsFor(code, inp.open()), `${name} requires this course.`, true);
    }
  }

  // 2. courses that fill open requirements
  for (;;) {
    const open = inp.open();
    let best: { e: AbroadCourse; code: string; slots: OpenSlot[]; score: number } | null = null;
    for (const e of entries) {
      if (used.has(e)) continue;
      for (const code of codesOf(e)) {
        if (!fits(code, e) || !langOk(code, e) || inp.delays?.(code)) continue;
        // a chain the student's own degree takes before this term anyway costs nothing (ME 304 in a sophomore spring)
        const gap = ahead(code, open) ? 0 : inp.gap(code);
        if (gap > MAX_GAP) continue;
        const slots = slotsFor(code, open);
        const gain = gainOf(slots);
        if (gain <= 0) continue;
        // a full-size course beats a short one; the student's own departments break ties
        const score = gain - gap * 6 - Math.abs(BU_RULES.creditsPerCourse - creditsOf(code, e)) * 0.5 + (inp.interest(code) ? 0.5 : 0);
        if (!best || score > best.score || (score === best.score && code < best.code)) best = { e, code, slots, score };
      }
    }
    if (!best) break;
    take(best.e, best.code, best.slots, `From the ${name} course list.`, false);
  }

  // 3. electives from the list toward the credit load
  const electives = entries
    .filter((e) => !used.has(e))
    .flatMap((e) => {
      const code = codesOf(e).find((c) => inp.gap(c) === 0 && creditsOf(c, e) > 0 && langOk(c, e) && !inp.delays?.(c));
      return code ? [{ e, code }] : [];
    })
    .sort(
      (a, b) =>
        Number(inp.interest(b.code)) - Number(inp.interest(a.code)) ||
        (catalog.get(b.code)?.hubUnits.length ?? 0) - (catalog.get(a.code)?.hubUnits.length ?? 0) ||
        (parseCode(a.code)?.numeric ?? 0) - (parseCode(b.code)?.numeric ?? 0) ||
        a.code.localeCompare(b.code),
    );
  for (const { e, code } of electives) {
    if (left <= 0) break;
    if (!fits(code, e) || pickedCodes.has(code) || !langOk(code, e)) continue;
    take(e, code, [], `An elective from the ${name} course list.`, false);
  }
  return { picks, left };
}

/**
 * Placeholder names for a program that lists no BU courses: one per course at its load, each for an area of
 * study it offers, the areas the student's own programs name first.
 */
export function abroadPlaceholders(p: AbroadProgram, credits: number, programNames: string[]): { label: string; credits: number }[] {
  const names = programNames.join(" ").toLowerCase();
  const areas = [...(p.areas ?? [])].sort((a, b) => Number(names.includes(b.toLowerCase())) - Number(names.includes(a.toLowerCase())) || a.localeCompare(b));
  const out: { label: string; credits: number }[] = [];
  let left = credits;
  for (let i = 0; left > 0; i++) {
    const n = Math.min(BU_RULES.creditsPerCourse, left);
    const area = areas.length ? areas[i % areas.length] : null;
    out.push({ label: area ? `Placeholder: ${area} course abroad` : `Placeholder: ${p.name} course`, credits: n });
    left -= n;
  }
  return out;
}
