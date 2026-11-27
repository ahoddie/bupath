import { describe, expect, it } from "vitest";
import { audit, buildPool } from "../audit";
import type { Plan, RequirementSet } from "../types";
import { c, catalogOf, course, done, miniCatalog, miniHub, miniMajor } from "./fixtures";

const cat = miniCatalog();

function run(sets: RequirementSet[], history = [done("CAS CS 111")], plan?: Plan, useAP = true) {
  return audit({ catalog: cat, sets, pool: buildPool(history, plan, cat, { useAP }) });
}

describe("buildPool", () => {
  it("drops failed, withdrawn and (when not allowed) AP credit; dedupes non-repeatables", () => {
    const pool = buildPool(
      [
        done("CAS CS 111"),
        done("CAS CS 111", "2251"),
        done("CAS CS 112", "2251", { status: "failed" }),
        done("CAS MA 123", undefined, { source: "AP", strm: undefined }),
        done("CAS MU 101", "2248"),
        done("CAS MU 101", "2251"),
      ],
      null,
      cat,
      { useAP: false },
    );
    expect(pool.map((p) => p.key)).toEqual(["CAS CS 111", "CAS MU 101", "CAS MU 101#2"]);
  });
});

describe("audit", () => {
  it("reports satisfied / in plan / missing per node with courses and credits applied", () => {
    const plan: Plan = {
      terms: [{ strm: "2251", label: "Spring 2025", kind: "regular", items: [{ code: "CAS CS 112", credits: 4, for: [], reason: "" }] }],
      flags: [],
      graduationStrm: null,
      targetGraduationStrm: "2281",
    };
    const r = run([miniMajor()], [done("CAS CS 111")], plan);
    const core = r.sets[0].root.children![0];
    expect(core.children![0]).toMatchObject({ status: "satisfied", appliedCourses: ["CAS CS 111"], appliedCredits: 4 });
    expect(core.children![1]).toMatchObject({ status: "in_plan", appliedCourses: ["CAS CS 112"] });
    expect(core.children![2]).toMatchObject({ status: "missing", missingCredits: 4, missingCourses: 1 });
    expect(core.status).toBe("missing");
    // 210 + theory track (8) + 3 electives (12)
    expect(r.sets[0].missingCredits).toBe(4 + 8 + 12);
    expect(r.under.byLayer.major).toEqual({ credits: 24, courses: 6, unresolvedCredits: 0 });
  });

  it("picks the choice branch that leaves the fewest credits unmet", () => {
    const r = run([miniMajor()], [done("CAS MA 123"), done("CAS MA 124"), done("CAS CS 131")]);
    const theory = r.sets[0].root.children![1];
    expect(theory.status).toBe("satisfied");
    expect(theory.children![1].status).toBe("satisfied"); // Track B
    expect(theory.children![0].status).toBe("not_chosen");
    expect(theory.reason).toMatch(/Track B/);
  });

  it("is deterministic", () => {
    const h = [done("CAS CS 111"), done("CAS CS 330"), done("CAS CS 350")];
    expect(JSON.stringify(run([miniMajor(), miniHub()], h))).toBe(JSON.stringify(run([miniMajor(), miniHub()], h)));
  });

  it("lets one course carry several HUB units, but each unit once", () => {
    const r = run([miniHub()], [done("CAS CS 111"), done("CAS WR 120")]);
    const hub = r.sets[0].root;
    const byLabel = Object.fromEntries(hub.children!.map((k) => [k.label, k]));
    expect(byLabel.QR2.status).toBe("satisfied");
    expect(byLabel.FYW.status).toBe("satisfied");
    expect(byLabel.CRT).toMatchObject({ status: "satisfied", appliedCourses: ["CAS CS 111", "CAS WR 120"] });
    expect(byLabel.QR1.status).toBe("missing");
  });

  it("finds the optimal assignment where a greedy one would fail", () => {
    // slot A accepts 111 or 112; slot B accepts only 111. Greedy A<-111 leaves B empty.
    const set: RequirementSet = {
      id: "s",
      layer: "major",
      name: "s",
      policies: [],
      tree: {
        type: "all_of",
        children: [
          { type: "one_of", label: "A", children: [c("CAS CS 111"), c("CAS CS 112")] },
          { type: "one_of", label: "B", children: [c("CAS CS 111"), c("CAS CS 999")] },
        ],
      },
    };
    const r = run([set], [done("CAS CS 111"), done("CAS CS 112")]);
    expect(r.sets[0].status).toBe("satisfied");
    expect(r.sets[0].root.children!.map((k) => k.appliedCourses)).toEqual([["CAS CS 112"], ["CAS CS 111"]]);
  });

  it("applies max_from: at most N of these count", () => {
    const set: RequirementSet = {
      id: "s",
      layer: "major",
      name: "s",
      policies: [],
      tree: {
        type: "n_of",
        n: 3,
        label: "Three electives",
        children: [
          { type: "pattern", filter: { school: "CAS", dept: "CS", min_number: 300 } },
          { type: "max_from", max: 1, label: "At most one MA", children: [c("CAS MA 242"), c("CAS MA 124")] },
        ],
      },
    };
    const r = run([set], [done("CAS CS 330"), done("CAS MA 242"), done("CAS MA 124")]);
    expect(r.sets[0].root).toMatchObject({ status: "missing", missingCourses: 1 });
    expect(r.sets[0].root.appliedCourses).toHaveLength(2);
    expect(r.sets[0].root.appliedCourses).toContain("CAS CS 330");
  });

  it("counts a course the list names directly, outside a cap on the rest of its department", () => {
    // "three CS courses from the list; one may be any other CS course"
    const set: RequirementSet = {
      id: "s",
      layer: "minor",
      name: "s",
      policies: [],
      tree: {
        type: "credits_from",
        credits: 12,
        label: "Three courses",
        children: [c("CAS CS 210"), c("CAS CS 330"), { type: "max_from", max: 1, label: "One may be any CS course", children: [{ type: "pattern", filter: { school: "CAS", dept: "CS" } }] }],
      },
    };
    const r = run([set], [done("CAS CS 210"), done("CAS CS 330"), done("CAS CS 440")]);
    expect(r.sets[0].root.status).toBe("satisfied");
    expect([...r.sets[0].root.appliedCourses].sort()).toEqual(["CAS CS 210", "CAS CS 330", "CAS CS 440"]);
  });

  it("applies exclusions to the enclosing requirement", () => {
    const set: RequirementSet = {
      id: "s",
      layer: "major",
      name: "s",
      policies: [],
      tree: {
        type: "all_of",
        children: [
          { type: "pattern", filter: { school: "CAS", dept: "CS", min_number: 300 }, count: 2, label: "Two 300+" },
          { type: "exclusion", children: [c("CAS CS 350")] },
        ],
      },
    };
    const r = run([set], [done("CAS CS 330"), done("CAS CS 350")]);
    expect(r.sets[0].root.children![0]).toMatchObject({ status: "missing", appliedCourses: ["CAS CS 330"] });
    expect(r.sets[0].root.children![1].status).toBe("info");
  });

  it("respects double-count caps between a major and a minor", () => {
    const minor: RequirementSet = {
      id: "minor",
      layer: "minor",
      name: "CS minor",
      policies: [{ kind: "double_count_cap", text: "No more than one course from the major", value: { max: 1, unit: "course", with: "major" } }],
      tree: { type: "all_of", children: [c("CAS CS 111"), c("CAS CS 112")] },
    };
    const r = run([miniMajor(), minor], [done("CAS CS 111"), done("CAS CS 112")]);
    expect(r.sets[0].root.children![0].children![0].status).toBe("satisfied");
    expect(r.sets[1].root).toMatchObject({ status: "missing", missingCourses: 1 });
  });

  it("caps 4+1 shared credits and keeps graduate-term courses out of the bachelor's", () => {
    const grad: RequirementSet = {
      id: "grad",
      layer: "special",
      name: "MS (test)",
      policies: [{ kind: "shared_credits", text: "up to 8 units", value: { max: 4, unit: "unit" } }],
      tree: { type: "all_of", children: [c("CAS CS 411"), c("CAS CS 460"), c("CAS CS 440")] },
    };
    const history = [done("CAS CS 411", "2278"), done("CAS CS 460", "2278"), done("CAS CS 440", "2288")];
    const pool = buildPool(history, null, cat, { useAP: true });
    const r = audit({ catalog: cat, sets: [miniMajor(), grad], pool, accelerated: { gradSetId: "grad", gradStartStrm: "2288" } });
    expect(r.sets[1].root).toMatchObject({ missingCourses: 1 }); // only one undergrad course may share
    expect(r.credits.total).toBe(8); // 440 is graduate-only
  });

  it("reports over: credits beyond a requirement and past 128", () => {
    const big = catalogOf([course("CAS XX 101", { credits: 130 }), course("CAS CS 500", { credits: 5 })]);
    const set: RequirementSet = {
      id: "s",
      layer: "major",
      name: "s",
      policies: [],
      tree: { type: "all_of", children: [{ type: "credits_from", credits: 4, label: "4 credits", children: [c("CAS CS 500")] }] },
    };
    const r = audit({ catalog: big, sets: [set], pool: buildPool([done("CAS XX 101"), done("CAS CS 500")], null, big, { useAP: true }) });
    expect(r.over.byRequirement).toEqual([{ setId: "s", path: "0.0", label: "4 credits", credits: 1 }]);
    expect(r.over.creditsPast128).toBe(7);
    expect(r.under.creditsTo128).toBe(0);
  });

  it("reports free-elective room and use", () => {
    const r = run([miniMajor()], [done("CAS CS 111"), done("CAS AR 100")]);
    // major is 8 courses = 32 credits; 128 - 32 = 96 free-elective room, AR 100 used 4 of it
    expect(r.freeElectives).toEqual({ available: 96, used: 4, remaining: 92 });
  });

  it("marks free-text requirements unresolved instead of missing", () => {
    const set: RequirementSet = {
      id: "s",
      layer: "major",
      name: "s",
      policies: [],
      tree: { type: "all_of", children: [{ type: "pattern", filter: { free_text: "One approved seminar" }, label: "Seminar" }] },
    };
    const r = run([set], []);
    expect(r.sets[0].root.children![0]).toMatchObject({ status: "unresolved", unresolvedCredits: 4, missingCredits: 0 });
    expect(r.sets[0].open[0].unresolved).toBe(true);
  });
});
