/**
 * Planner: deterministic semester-by-semester placement.
 *
 * 1. Choose what to take. Must-take courses first, then, layer by layer
 *    (major and college, minors, special programs, HUB), the courses that fill
 *    each open requirement: named options and catalog courses matching the
 *    requirement's patterns, ranked by how many other open requirements they
 *    also fill, how likely they are to run, how many prerequisites they need,
 *    and level. The audit is re-run after each layer so the HUB sees what the
 *    major already covers. Prerequisites and corequisites are added until closed.
 * 2. Place. Locked courses stay where the student put them. The rest go in
 *    topological order (prerequisites before the courses that need them),
 *    must-take first, then courses in longer prerequisite chains, then by layer.
 *    Each goes to the earliest term where its prerequisites are done, there is
 *    room under the load and the 18-credit line, and its offering probability
 *    clears the threshold. If none qualifies, the planner tries a swap with a
 *    course in a better term, else takes the most likely feasible term and
 *    flags it, else opens a term past the target. Moving a course re-flows any
 *    course that needed it.
 * 3. Fill. Free electives top terms up to full time and the degree up to 128.
 */
import { audit, buildPool, type AuditResult, type OpenSlot } from "./audit";
import { coursesPerTerm } from "./capacity";
import { coursesNamed, coursesToMeet, creditsOf, evalPrereq, matchesFilter } from "./rules";
import { isSummer, nextTerm, parseStrm, targetGraduationStrm, termLabel, termRange } from "./terms";
import type {
  AbroadProgram,
  Catalog,
  LayerKind,
  OfferingPrediction,
  Plan,
  PlanFlag,
  PlanItem,
  PlanTerm,
  RequirementSet,
  Strm,
  Student,
  TermKind,
} from "./types";
import { BU_RULES } from "./types";

export type OfferingLookup = (code: string, strm: Strm) => OfferingPrediction;

export interface PlannerOptions {
  /** Offering probability a placement must reach (default: prefs.offeringThreshold ?? 0.5). */
  threshold?: number;
  /** Most terms the planner may add past the target (default 4). */
  maxExtraTerms?: number;
}

export interface PlannerInput {
  catalog: Catalog;
  student: Student;
  /** First term open for planning (the term after the current one). */
  startStrm: Strm;
  offering: OfferingLookup;
  abroadPrograms?: ReadonlyMap<string, AbroadProgram>;
  options?: PlannerOptions;
}

export interface PlannerResult {
  plan: Plan;
  /** Audit of history plus the plan. */
  audit: AuditResult;
}

interface Work {
  code: string;
  credits: number;
  for: { setId: string; path: string }[];
  /** 0 must-take, 1 major/college, 2 minor, 3 special, 4 HUB, 5 prerequisite-only */
  rank: number;
  why: string;
  graduate: boolean;
}

const LAYER_GROUPS: LayerKind[][] = [["major", "college"], ["minor"], ["special"], ["hub"]];
const LAYER_RANK: Record<LayerKind, number> = { major: 1, college: 1, minor: 2, special: 3, hub: 4, university: 4 };

interface TermSlot {
  strm: Strm;
  kind: TermKind;
  maxCourses: number;
  maxCredits: number;
  abroad?: AbroadProgram | { id: string; name: string; offeredCourses: string[]; creditsMax?: number };
  items: PlanItem[];
}

export function planDegree(input: PlannerInput): PlannerResult {
  const { catalog, student, offering } = input;
  const prefs = student.prefs;
  const threshold = input.options?.threshold ?? prefs.offeringThreshold ?? 0.5;
  const maxExtra = input.options?.maxExtraTerms ?? 4;
  const cpc = BU_RULES.creditsPerCourse;
  const gradId = student.accelerated?.gradSetId;
  const gradStart = student.accelerated?.gradStartStrm;
  const target = targetGraduationStrm(student.entryStrm, prefs.graduationTargetYears);
  const flags: PlanFlag[] = [];
  const cr = (code: string) => creditsOf(code, catalog);

  // ------------------------------------------------------------ terms
  const regularCourses = coursesPerTerm(prefs.load);
  const regularCredits = prefs.load === "overload" ? regularCourses * cpc : BU_RULES.overloadLine;
  const mkTerm = (strm: Strm, kind: TermKind): TermSlot => {
    if (isSummer(strm))
      return { strm, kind: "summer", maxCourses: BU_RULES.summerCoursesPerSession, maxCredits: BU_RULES.summerCoursesPerSession * cpc, items: [] };
    const ab = prefs.abroadTerms.find((a) => a.strm === strm);
    if (ab) {
      const p = input.abroadPrograms?.get(ab.programId);
      const credits = p?.creditsMax ?? p?.creditsMin ?? 16;
      return {
        strm,
        kind: "abroad",
        maxCourses: Math.max(1, Math.round(credits / cpc)),
        maxCredits: credits,
        abroad: p ?? { id: ab.programId, name: ab.programId, offeredCourses: [] },
        items: [],
      };
    }
    return { strm, kind, maxCourses: regularCourses, maxCredits: regularCredits, items: [] };
  };
  const terms: TermSlot[] = termRange(input.startStrm, target, prefs.summer).map((s) => mkTerm(s, "regular"));
  const gradTerms: TermSlot[] = [];
  if (gradStart) {
    gradTerms.push(mkTerm(gradStart, "graduate"), mkTerm(nextTerm(gradStart, false), "graduate"));
  }
  let extraAdded = 0;
  const addExtraTerm = (): TermSlot | null => {
    if (extraAdded >= maxExtra) return null;
    const last = terms[terms.length - 1]?.strm ?? target;
    let s = nextTerm(last, false);
    if (gradStart) while (s >= gradStart && s <= gradTerms[gradTerms.length - 1].strm) s = nextTerm(s, false);
    const t = mkTerm(s, "extra");
    terms.push(t);
    extraAdded += 1;
    return t;
  };

  // ------------------------------------------------------------ fixed: history and locked
  const history = student.history.filter(
    (r) => r.status !== "failed" && r.status !== "withdrawn" && r.grade !== "fail" && (prefs.useAP || (r.source !== "AP" && r.source !== "IB")),
  );
  const historyCodes = new Set(history.map((r) => r.code));
  const historyCredits = history.reduce((s, r) => s + creditsOf(r.code, catalog, r.credits), 0);

  const allTerms = () => [...terms, ...gradTerms].sort((a, b) => a.strm.localeCompare(b.strm));
  const termOf = (strm: Strm) => allTerms().find((t) => t.strm === strm);
  const placedAt = new Map<string, Strm>();
  const lockedCodes = new Set<string>();

  for (const l of prefs.locked) {
    let t = termOf(l.strm);
    if (!t) {
      t = mkTerm(l.strm, l.strm > target ? "extra" : "regular");
      terms.push(t);
      terms.sort((a, b) => a.strm.localeCompare(b.strm));
    }
    t.items.push({ code: l.code, credits: cr(l.code), locked: true, for: [], probability: offering(l.code, l.strm).probability, reason: `Locked in ${termLabel(l.strm)} by you` });
    placedAt.set(l.code, l.strm);
    lockedCodes.add(l.code);
  }

  // ------------------------------------------------------------ 1. choose courses
  const chosen = new Map<string, Work>();
  const isTaken = (code: string) => historyCodes.has(code) || chosen.has(code) || lockedCodes.has(code);

  const planSoFar = (): Plan => ({
    terms: [
      {
        strm: input.startStrm,
        label: "",
        kind: "regular",
        items: [...lockedCodes, ...chosen.keys()].map((code) => ({ code, credits: cr(code), for: [], reason: "" })),
      },
    ],
    flags: [],
    graduationStrm: null,
    targetGraduationStrm: target,
  });
  // graduate courses must carry a graduate-term strm so the audit keeps them out of the bachelor's
  const poolNow = () => {
    const plan = planSoFar();
    plan.terms.push({
      strm: gradStart ?? "2999",
      label: "",
      kind: "graduate",
      items: plan.terms[0].items.filter((i) => chosen.get(i.code!)?.graduate),
    });
    plan.terms[0].items = plan.terms[0].items.filter((i) => !chosen.get(i.code!)?.graduate);
    return buildPool(student.history, plan, catalog, { useAP: prefs.useAP, gradStartStrm: gradStart });
  };
  const runAudit = (): AuditResult =>
    audit({ catalog, sets: student.programs, pool: poolNow(), accelerated: student.accelerated });

  const bestProb = (code: string) => {
    let best = 0;
    for (const t of allTerms()) best = Math.max(best, offering(code, t.strm).probability);
    return best;
  };
  const prereqGap = (code: string) => {
    const pre = catalog.get(code)?.prerequisites;
    if (!pre) return 0;
    const need = coursesToMeet(pre, { catalog, done: new Set([...historyCodes, ...chosen.keys(), ...lockedCodes]), creditsEarned: 999 });
    return need === null ? 10 : need.length;
  };

  for (const code of prefs.mustTake) {
    if (isTaken(code)) continue;
    chosen.set(code, { code, credits: cr(code), for: [], rank: 0, why: "You chose to take this course", graduate: false });
  }

  const catalogCodes = [...catalog.keys()].sort();
  const candidatesFor = (slot: OpenSlot, allOpen: OpenSlot[]): string[] => {
    const named = slot.namedOptions;
    const fromFilters = slot.filters.length
      ? catalogCodes.filter((code) => {
          if (!slot.filters.some((f) => matchesFilter(code, f, catalog))) return false;
          const lvl = catalog.get(code)!.level;
          const gradOk = slot.filters.some((f) => (f.min_number ?? 0) >= 500);
          return lvl < 500 || gradOk;
        })
      : [];
    const cands = [...new Set([...named, ...fromFilters])].filter(
      (code) => slot.accepts(code) && (!isTaken(code) || catalog.get(code)?.repeatable),
    );
    const score = (code: string) => {
      const others = allOpen.filter((o) => o !== slot && !o.unresolved && o.accepts(code)).length;
      return others * 10 + bestProb(code) * 5 - prereqGap(code) * 3 - (catalog.get(code)?.level ?? 100) / 200;
    };
    const scored = cands.map((code) => ({ code, s: score(code) }));
    scored.sort((a, b) => b.s - a.s || a.code.localeCompare(b.code));
    return scored.map((x) => x.code);
  };

  const placeholders: { label: string; credits: number; for: { setId: string; path: string }; graduate: boolean }[] = [];
  const fillLayers = (sets: RequirementSet[], graduate: boolean) => {
    for (const group of LAYER_GROUPS) {
      const ids = new Set(sets.filter((s) => group.includes(s.layer)).map((s) => s.id));
      if (!ids.size) continue;
      for (let round = 0; round < 3; round++) {
        const a = runAudit();
        const allOpen = a.sets.flatMap((s) => s.open);
        const open = allOpen.filter((o) => ids.has(o.setId));
        let added = 0;
        for (const slot of open) {
          if (slot.unresolved) {
            if (round === 0)
              for (let i = 0; i < Math.max(1, slot.missingCourses); i++)
                placeholders.push({ label: `To confirm with an advisor: ${slot.label}`, credits: cpc, for: { setId: slot.setId, path: slot.path }, graduate });
            continue;
          }
          let needCourses = slot.missingCourses;
          let needCredits = slot.missingCredits;
          for (const code of candidatesFor(slot, allOpen)) {
            if (needCourses <= 0 && needCredits <= 0) break;
            if (isTaken(code)) continue;
            const set = sets.find((s) => s.id === slot.setId)!;
            chosen.set(code, {
              code,
              credits: cr(code),
              for: [{ setId: slot.setId, path: slot.path }],
              rank: LAYER_RANK[set.layer],
              why: `Fills ${slot.group && slot.group !== slot.label ? `${slot.group}: ` : ""}${slot.label} (${set.name})`,
              graduate,
            });
            needCourses -= 1;
            needCredits -= cr(code);
            added += 1;
          }
          if (needCourses > 0 && round === 2)
            flags.push({ code: "NO_CANDIDATE", courses: [], reason: `No course found for ${slot.label} (${slot.setId})` });
        }
        if (!added) break;
      }
    }
  };
  fillLayers(
    student.programs.filter((s) => s.id !== gradId),
    false,
  );
  if (gradId) fillLayers(student.programs.filter((s) => s.id === gradId), true);

  // prerequisite and corequisite closure
  for (let pass = 0; pass < 10; pass++) {
    let added = 0;
    for (const w of [...chosen.values(), ...[...lockedCodes].map((code) => ({ code, graduate: false }) as Work)]) {
      const c = catalog.get(w.code);
      if (!c) continue;
      const doneNow = new Set([...historyCodes, ...chosen.keys(), ...lockedCodes]);
      const rank = (x: string) => (doneNow.has(x) ? 0 : 1 - bestProb(x));
      for (const [tree, kind] of [
        [c.prerequisites, "prerequisite"],
        [c.corequisites, "corequisite"],
      ] as const) {
        if (!tree) continue;
        const need = coursesToMeet(tree, { catalog, done: doneNow, creditsEarned: 999 }, rank);
        if (need === null) {
          flags.push({ code: "PREREQ_UNPLANNABLE", courses: [w.code], reason: `Could not find courses that meet the ${kind}s of ${w.code}` });
          continue;
        }
        for (const p of need) {
          if (isTaken(p)) continue;
          chosen.set(p, { code: p, credits: cr(p), for: [], rank: 5, why: `${kind === "prerequisite" ? "Prerequisite" : "Corequisite"} for ${w.code}`, graduate: w.graduate });
          added += 1;
        }
      }
    }
    if (!added) break;
  }

  // ------------------------------------------------------------ 2. place
  const codesChosen = [...chosen.keys()].sort();
  const deps = new Map<string, string[]>(); // course -> chosen courses its tree names
  for (const code of codesChosen) {
    const named = coursesNamed(catalog.get(code)?.prerequisites);
    deps.set(code, codesChosen.filter((x) => x !== code && named.has(x)));
  }
  const dependents = (code: string) => codesChosen.filter((x) => deps.get(x)!.includes(code));
  const height = new Map<string, number>();
  const h = (code: string, seen = new Set<string>()): number => {
    if (height.has(code)) return height.get(code)!;
    if (seen.has(code)) return 0;
    seen.add(code);
    const v = dependents(code).reduce((m, d) => Math.max(m, 1 + h(d, seen)), 0);
    height.set(code, v);
    return v;
  };
  codesChosen.forEach((x) => h(x));
  const coreqOf = (code: string) => {
    const tree = catalog.get(code)?.corequisites;
    if (!tree) return [];
    const named = coursesNamed(tree);
    return codesChosen.filter((x) => named.has(x));
  };

  // topological order with priority: rank, then longer chains, then code
  const order: string[] = [];
  const indeg = new Map(codesChosen.map((x) => [x, deps.get(x)!.length]));
  const key = (x: string) => {
    const w = chosen.get(x)!;
    const inChain = height.get(x)! > 0 || deps.get(x)!.length > 0;
    const cat = w.rank === 0 ? 0 : inChain ? 1 : w.rank + 1;
    return [cat, -height.get(x)!, x] as const;
  };
  const cmp = (a: string, b: string) => {
    const ka = key(a);
    const kb = key(b);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2].localeCompare(kb[2]);
  };
  const ready = codesChosen.filter((x) => indeg.get(x) === 0);
  const visited = new Set<string>();
  while (order.length < codesChosen.length) {
    if (!ready.length) {
      // a cycle in the data: release the smallest remaining course
      const rest = codesChosen.filter((x) => !visited.has(x)).sort(cmp);
      ready.push(rest[0]);
    }
    ready.sort(cmp);
    const x = ready.shift()!;
    if (visited.has(x)) continue;
    visited.add(x);
    order.push(x);
    for (const d of dependents(x)) {
      indeg.set(d, indeg.get(d)! - 1);
      if (indeg.get(d) === 0 && !visited.has(d)) ready.push(d);
    }
  }

  const creditsIn = (t: TermSlot) => t.items.reduce((s, i) => s + i.credits, 0);
  const countIn = (t: TermSlot) => t.items.filter((i) => i.credits > 0).length;
  const hasRoom = (t: TermSlot, codes: string[]) =>
    countIn(t) + codes.filter((c) => cr(c) > 0).length <= t.maxCourses &&
    creditsIn(t) + codes.reduce((s, c) => s + cr(c), 0) <= t.maxCredits;
  const doneBefore = (strm: Strm) => {
    const s = new Set(history.filter((r) => !r.strm || r.strm < strm).map((r) => r.code));
    let credits = history.filter((r) => !r.strm || r.strm < strm).reduce((x, r) => x + creditsOf(r.code, catalog, r.credits), 0);
    for (const t of allTerms())
      if (t.strm < strm)
        for (const i of t.items) {
          if (i.code) s.add(i.code);
          credits += i.credits;
        }
    return { done: s, credits };
  };
  const prereqOk = (code: string, strm: Strm) => {
    const tree = catalog.get(code)?.prerequisites;
    if (!tree) return true;
    const { done, credits } = doneBefore(strm);
    return evalPrereq(tree, { catalog, done, creditsEarned: credits }).met;
  };
  const termAllows = (t: TermSlot, code: string) => {
    if (t.kind === "abroad") return !!t.abroad?.offeredCourses.includes(code);
    return true;
  };
  const candidateTerms = (w: Work) => (w.graduate ? gradTerms : terms).slice().sort((a, b) => a.strm.localeCompare(b.strm));

  const putIn = (t: TermSlot, code: string, reason: string, p: number) => {
    const w = chosen.get(code)!;
    t.items.push({ code, credits: w.credits, for: w.for, probability: p, reason });
    placedAt.set(code, t.strm);
  };
  const removeFrom = (code: string) => {
    const strm = placedAt.get(code);
    if (!strm) return;
    const t = termOf(strm)!;
    t.items = t.items.filter((i) => i.code !== code);
    placedAt.delete(code);
  };
  const describe = (code: string, t: TermSlot, pred: OfferingPrediction) => {
    const w = chosen.get(code)!;
    const ds = deps.get(code)!.filter((d) => placedAt.has(d));
    const after = ds.length ? `; after ${ds.map((d) => `${d} (${termLabel(placedAt.get(d)!)})`).join(", ")}` : "";
    return `${w.why}${after}; ${pred.reason}`;
  };

  // a locked course that needs `code` and would no longer have it in time
  const lockedDependent = (code: string, newStrm: Strm) =>
    [...lockedCodes].some((l) => coursesNamed(catalog.get(l)?.prerequisites).has(code) && placedAt.get(l)! <= newStrm);
  // re-place every course whose prerequisites broke after `code` moved, down the chain
  const reflow = (code: string, depth: number) => {
    for (const d of dependents(code)) {
      if (!placedAt.has(d) || lockedCodes.has(d) || prereqOk(d, placedAt.get(d)!)) continue;
      const from = placedAt.get(d)!;
      removeFrom(d);
      place(d, depth + 1);
      const to = placedAt.get(d);
      if (to) {
        const it = termOf(to)!.items.find((i) => i.code === d)!;
        it.reason += `; re-flowed from ${termLabel(from)} after ${code} moved`;
      }
      reflow(d, depth + 1);
    }
  };

  const place = (code: string, depth = 0): void => {
    if (placedAt.has(code) || depth > 20) return;
    const w = chosen.get(code)!;
    const group = [code, ...coreqOf(code).filter((x) => !placedAt.has(x) && x !== code)];
    const cands = candidateTerms(w);
    const feasible = cands.filter((t) => termAllows(t, code) && prereqOk(code, t.strm) && hasRoom(t, group));
    const good = feasible.find((t) => offering(code, t.strm).probability >= threshold);
    const finish = (t: TermSlot, extraReason = "") => {
      for (const g of group) {
        const pred = offering(g, t.strm);
        putIn(t, g, describe(g, t, pred) + extraReason, pred.probability);
      }
      reflow(code, depth);
    };
    if (good) return finish(good);

    // swap: a term where the course is likely to run and its prerequisites are met, but full
    for (const t of cands) {
      if (!termAllows(t, code) || !prereqOk(code, t.strm) || offering(code, t.strm).probability < threshold) continue;
      const movable = t.items
        .filter((i) => i.code && !i.locked && chosen.has(i.code) && !coreqOf(i.code).length)
        .sort((a, b) => (chosen.get(b.code!)!.rank - chosen.get(a.code!)!.rank) || a.code!.localeCompare(b.code!));
      for (const m of movable) {
        const mc = m.code!;
        const mw = chosen.get(mc)!;
        const target2 = candidateTerms(mw).find(
          (u) =>
            u.strm !== t.strm &&
            termAllows(u, mc) &&
            prereqOk(mc, u.strm) &&
            hasRoom(u, [mc]) &&
            offering(mc, u.strm).probability >= threshold &&
            !dependents(mc).includes(code) &&
            !lockedDependent(mc, u.strm),
        );
        if (!target2) continue;
        removeFrom(mc);
        if (!hasRoom(t, group)) {
          putIn(t, mc, m.reason, m.probability ?? 0);
          continue;
        }
        const pred = offering(mc, target2.strm);
        putIn(target2, mc, `${describe(mc, target2, pred)}; moved from ${termLabel(t.strm)} to make room for ${code}`, pred.probability);
        finish(t, `; swapped in for ${mc}`);
        reflow(mc, depth);
        return;
      }
    }

    // best feasible term below the threshold, flagged
    if (feasible.length) {
      const best = [...feasible].sort((a, b) => offering(code, b.strm).probability - offering(code, a.strm).probability || a.strm.localeCompare(b.strm))[0];
      const p = offering(code, best.strm);
      flags.push({
        code: "LOW_OFFERING_PROBABILITY",
        courses: [code],
        strm: best.strm,
        reason: `${code} has no term with at least ${Math.round(threshold * 100)}% chance of running; placed in ${termLabel(best.strm)}, the most likely open term (${Math.round(p.probability * 100)}%)`,
      });
      return finish(best, "; below the offering threshold, check before registering");
    }

    // no room anywhere: open a term past the target
    if (!w.graduate) {
      const t = addExtraTerm();
      if (t) {
        flags.push({ code: "PAST_TARGET", courses: [code], strm: t.strm, reason: `No room for ${code} by ${termLabel(target)}; added ${termLabel(t.strm)}` });
        return place(code, depth + 1);
      }
    }
    flags.push({ code: "UNPLACED", courses: [code], reason: `Could not place ${code}: no term has room with its prerequisites met` });
  };

  for (const code of order) place(code);

  // ------------------------------------------------------------ 3. fill
  const ugTerms = () => terms.slice().sort((a, b) => a.strm.localeCompare(b.strm));
  const ugCredits = () => historyCredits + ugTerms().reduce((s, t) => s + creditsIn(t), 0);
  const addPlaceholder = (t: TermSlot, label: string, credits: number, reason: string, forRef: { setId: string; path: string }[] = []) =>
    t.items.push({ code: null, placeholder: label, credits, for: forRef, reason });

  for (const ph of placeholders) {
    const pool = ph.graduate ? gradTerms : ugTerms().filter((t) => t.kind !== "abroad");
    const t = pool.find((x) => hasRoom(x, ["__"]) && x.kind !== "summer") ?? (ph.graduate ? undefined : addExtraTerm() ?? undefined);
    if (!t) {
      flags.push({ code: "UNPLACED", courses: [], reason: `No room for ${ph.label}` });
      continue;
    }
    addPlaceholder(t, ph.label, ph.credits, "This Bulletin requirement is not machine-readable yet", [ph.for]);
    flags.push({ code: "UNRESOLVED_REQUIREMENT", courses: [], strm: t.strm, reason: ph.label });
  }

  for (const t of ugTerms()) {
    if (t.kind !== "abroad") continue;
    const left = t.maxCredits - creditsIn(t);
    if (left > 0) addPlaceholder(t, `Study abroad coursework: ${t.abroad?.name ?? ""}`.trim(), left, `Courses chosen with the ${t.abroad?.name ?? "abroad"} program`);
  }

  // free electives toward 128, earliest terms first
  for (const t of ugTerms()) {
    if (ugCredits() >= BU_RULES.totalCredits) break;
    if (t.kind === "summer" || t.kind === "abroad") continue;
    while (ugCredits() < BU_RULES.totalCredits && countIn(t) < t.maxCourses && creditsIn(t) + cpc <= t.maxCredits)
      addPlaceholder(t, "Free elective", cpc, `Free elective toward ${BU_RULES.totalCredits} credits`);
  }
  for (const t of ugTerms()) {
    if (ugCredits() >= BU_RULES.totalCredits) break;
    if (t.kind !== "summer") continue;
    while (ugCredits() < BU_RULES.totalCredits && countIn(t) < t.maxCourses)
      addPlaceholder(t, "Free elective", cpc, `Free elective toward ${BU_RULES.totalCredits} credits (summer)`);
  }
  while (ugCredits() < BU_RULES.totalCredits) {
    const t = addExtraTerm();
    if (!t) break;
    flags.push({ code: "PAST_TARGET", courses: [], strm: t.strm, reason: `Credits reach ${BU_RULES.totalCredits} only after ${termLabel(target)}` });
    while (ugCredits() < BU_RULES.totalCredits && countIn(t) < t.maxCourses)
      addPlaceholder(t, "Free elective", cpc, `Free elective toward ${BU_RULES.totalCredits} credits`);
  }

  // graduation term: last bachelor's term with anything in it
  const used = ugTerms().filter((t) => t.items.length > 0);
  const gradStrm = used.length ? used[used.length - 1].strm : null;
  // keep fall/spring terms before graduation full-time
  for (const t of ugTerms()) {
    if (!gradStrm || t.strm > gradStrm || t.kind === "summer" || t.kind === "abroad") continue;
    while (creditsIn(t) < BU_RULES.fullTimeCredits && countIn(t) < t.maxCourses)
      addPlaceholder(t, "Free elective", cpc, `Keeps ${termLabel(t.strm)} at full time (${BU_RULES.fullTimeCredits} credits)`);
  }

  const outTerms: PlanTerm[] = [...ugTerms().filter((t) => !gradStrm || t.strm <= gradStrm), ...gradTerms]
    // the linked graduate year always shows both terms
    .filter((t) => t.items.length > 0 || t.kind === "graduate" || (gradStrm && t.strm <= gradStrm && t.kind !== "summer"))
    .map((t) => ({
      strm: t.strm,
      label: parseStrm(t.strm).label,
      kind: t.kind,
      abroadProgramId: t.abroad?.id,
      items: t.items.slice().sort((a, b) => Number(!!b.locked) - Number(!!a.locked) || (a.code ?? "~").localeCompare(b.code ?? "~")),
    }));

  if (gradStrm && gradStrm > target)
    flags.push({ code: "GRADUATION_LATE", courses: [], strm: gradStrm, reason: `Graduation lands in ${termLabel(gradStrm)}, after the target ${termLabel(target)}` });

  const plan: Plan = { terms: outTerms, flags: dedupeFlags(flags), graduationStrm: gradStrm, targetGraduationStrm: target };
  const finalAudit = audit({
    catalog,
    sets: student.programs,
    pool: buildPool(student.history, plan, catalog, { useAP: prefs.useAP, gradStartStrm: gradStart }),
    accelerated: student.accelerated,
  });
  return { plan, audit: finalAudit };
}

function dedupeFlags(flags: PlanFlag[]): PlanFlag[] {
  const seen = new Set<string>();
  return flags.filter((f) => {
    const k = `${f.code}|${f.courses.join()}|${f.strm ?? ""}|${f.reason}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
