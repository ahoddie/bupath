/** Synthetic catalog, requirement sets and students for the engine tests. Not real BU data. */
import { parseCode } from "../rules";
import type { Course, CourseRecord, Preferences, RequirementSet, RuleNode } from "../types";

export function course(code: string, o: Partial<Course> = {}): Course {
  const p = parseCode(code);
  if (!p) throw new Error(`bad code ${code}`);
  return {
    code,
    schoolPrefix: p.school,
    dept: p.dept,
    number: p.number,
    level: Math.floor(p.numeric / 100) * 100,
    title: code,
    credits: 4,
    prerequisites: null,
    corequisites: null,
    crossListings: [],
    hubUnits: [],
    attributes: [],
    catalogYears: ["2025-2026", "2026-2027"],
    ...o,
  };
}

export function catalogOf(courses: Course[]): Map<string, Course> {
  return new Map(courses.map((c) => [c.code, c]));
}

export const c = (code: string): RuleNode => ({ type: "course", course: code });

export function done(code: string, strm = "2248", o: Partial<CourseRecord> = {}): CourseRecord {
  return { code, source: "BU", status: "completed", strm, ...o };
}

export function prefs(o: Partial<Preferences> = {}): Preferences {
  return {
    load: 4,
    summer: false,
    useAP: true,
    abroadTerms: [],
    graduationTargetYears: 4,
    mustTake: [],
    locked: [],
    ...o,
  };
}

/** A small CS-like department with a prerequisite chain 111 -> 112 -> 210 -> 330 -> 440. */
export function miniCatalog(): Map<string, Course> {
  const pre = (x: string): RuleNode => c(x);
  return catalogOf([
    course("CAS CS 111", { hubUnits: ["QR2", "CRT"] }),
    course("CAS CS 112", { prerequisites: pre("CAS CS 111"), hubUnits: ["QR2"] }),
    course("CAS CS 131", { hubUnits: ["QR2"] }),
    course("CAS CS 210", { prerequisites: pre("CAS CS 112") }),
    course("CAS CS 237", { prerequisites: { type: "all_of", children: [c("CAS CS 131"), c("CAS MA 123")] } }),
    course("CAS CS 330", { prerequisites: { type: "all_of", children: [c("CAS CS 210"), c("CAS CS 237")] } }),
    course("CAS CS 440", { prerequisites: pre("CAS CS 330") }),
    course("CAS CS 350", { prerequisites: pre("CAS CS 210") }),
    course("CAS CS 320", { prerequisites: pre("CAS CS 112") }),
    course("CAS CS 411", { prerequisites: pre("CAS CS 112") }),
    course("CAS CS 460", { prerequisites: pre("CAS CS 112") }),
    course("CAS MA 123", { hubUnits: ["QR1"] }),
    course("CAS MA 124", { prerequisites: pre("CAS MA 123"), hubUnits: ["QR1"] }),
    course("CAS MA 242", { prerequisites: pre("CAS MA 124") }),
    course("CAS WR 120", { hubUnits: ["FYW", "CRT"] }),
    course("CAS WR 150", { prerequisites: pre("CAS WR 120"), hubUnits: ["WRI", "RIL"] }),
    course("CAS PH 100", { hubUnits: ["PLM", "ETR"] }),
    course("CAS HI 101", { hubUnits: ["HCO", "GCI"] }),
    course("CAS AR 100", { hubUnits: ["AEX"] }),
    course("CAS EC 101", { hubUnits: ["SO1"] }),
    course("CAS LX 250", { hubUnits: ["SO2", "WIN"], creditsMin: 4 }),
    course("CAS BI 108", { hubUnits: ["SI1"], corequisites: c("CAS BI 108L") }),
    course("CAS BI 108L", { credits: 0 }),
    course("CAS MU 101", { credits: 2, hubUnits: ["AEX"], repeatable: true }),
  ]);
}

/** Toy CS major: core all_of, one of two theory tracks, three 300+ electives with at most one outside CS. */
export function miniMajor(): RequirementSet {
  return {
    id: "cas-ba-cs@test",
    layer: "major",
    name: "BA in Computer Science (test)",
    policies: [],
    tree: {
      type: "all_of",
      label: "Requirements",
      children: [
        { type: "all_of", label: "Core", children: [c("CAS CS 111"), c("CAS CS 112"), c("CAS CS 210")] },
        {
          type: "one_of",
          label: "Theory",
          children: [
            { type: "all_of", label: "Track A", children: [c("CAS CS 131"), c("CAS CS 237")] },
            { type: "all_of", label: "Track B", children: [c("CAS MA 123"), c("CAS MA 124")] },
          ],
        },
        {
          type: "n_of",
          n: 3,
          label: "Electives",
          children: [
            { type: "pattern", filter: { school: "CAS", dept: "CS", min_number: 300 } },
            { type: "pattern", filter: { school: "CAS", dept: "CS", min_number: 300 } },
            { type: "pattern", filter: { school: "CAS", dept: "CS", min_number: 300 } },
          ],
        },
      ],
    },
  };
}

export function miniHub(): RequirementSet {
  const p = (hub: string, count = 1): RuleNode => ({ type: "pattern", filter: { hub }, count, label: hub });
  return {
    id: "hub@test",
    layer: "hub",
    name: "BU Hub (test subset)",
    policies: [],
    tree: { type: "all_of", label: "BU Hub", children: [p("QR1"), p("QR2"), p("CRT", 2), p("FYW"), p("WRI"), p("AEX")] },
  };
}
