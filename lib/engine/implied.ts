/**
 * Courses a student's record implies. A student in fourth-semester Spanish (CAS LS 212) has the Spanish before
 * it, by placement or from school, and a student who took Calculus II has Calculus I, even when neither shows on
 * the record. Each course on the record (completed or in progress) brings the prerequisites it names that the
 * record lacks, and theirs in turn. They count as done for prerequisites and requirements, at 0 credits, so the
 * degree's credit total stays as BU counts it.
 */
import { coursesNamed, evalPrereq, listedOnly } from "./rules";
import type { Catalog, CourseRecord, RuleNode } from "./types";

const counts = (r: CourseRecord) => r.status !== "failed" && r.status !== "withdrawn" && r.grade !== "fail";
const dept = (code: string) => code.split(" ").slice(0, 2).join(" ");

/**
 * The history with each implied course added once, undated, at 0 credits and from the same source as the course that
 * implies it. Where a prerequisite gives options, `named` (the courses the student's programs name) picks the one their
 * programs ask for, so a math major with MA 225 has MA 123 rather than MA 121.
 */
export function withImplied(history: CourseRecord[], catalog: Catalog, named: ReadonlySet<string> = new Set()): CourseRecord[] {
  const taken = history.filter(counts);
  const done = new Set(taken.map((r) => r.code));
  const met = (n: RuleNode) => evalPrereq(n, { catalog, done, creditsEarned: Infinity }).met;
  // the courses that would meet a prerequisite: every part of "all of", the first unmet parts of "n of", and for
  // "one of" the option the student's programs name, then one in the course's own department (MA 124 for MA 225),
  // then the first option BU lists
  const needs = (n: RuleNode, home: string): string[] => {
    if (met(n)) return [];
    switch (n.type) {
      case "course":
        return catalog.has(n.course) ? [n.course] : [];
      case "all_of":
        return n.children.flatMap((c) => needs(c, home));
      case "n_of": {
        const open = n.children.filter((c) => !met(c));
        const want = Math.max(0, (n.n ?? n.children.length) - (n.children.length - open.length));
        return open.slice(0, want).flatMap((c) => needs(c, home));
      }
      case "one_of": {
        const options = n.children.map((c) => needs(c, home)).filter((x) => x.length);
        return options.find((x) => x.some((c) => named.has(c))) ?? options.find((x) => x.every((c) => dept(c) === home)) ?? options[0] ?? [];
      }
      default:
        return [];
    }
  };
  const added: CourseRecord[] = [];
  const queue = taken.map((r) => ({ code: r.code, source: r.source }));
  while (queue.length) {
    const { code, source } = queue.shift()!;
    const node = listedOnly(catalog.get(code)?.prerequisites, catalog);
    if (!node || !coursesNamed(node).size) continue;
    for (const c of needs(node, dept(code))) {
      if (done.has(c)) continue;
      done.add(c);
      added.push({ code: c, source, status: "completed", credits: 0 });
      queue.push({ code: c, source });
    }
  }
  return added.length ? [...history, ...added] : history;
}
