import { describe, expect, it } from "vitest";
import { matchesFilter, taughtInLanguage } from "../rules";
import type { Course } from "../types";
import { catalogOf, course } from "./fixtures";

const pre = (code: string) => ({ type: "course" as const, course: code });

describe("language sequence courses", () => {
  const cat = catalogOf([
    course("CAS LF 212"),
    course("CAS LF 303", { prerequisites: pre("CAS LF 212") }),
    course("CAS LF 459", { title: "Parisian Views: Literature and Art of Everyday Life", prerequisitesRaw: "Undergraduate Prerequisites: First Year Writing Seminar (e.g., CASWR 100 or WR 120)." }),
    course("CAS LF 350", { title: "French Cinema (in English translation)" }),
    course("CAS LC 416", { prerequisitesRaw: "two 300-level modern Chinese courses, or consent of instructor" }),
    course("CAS LR 457", { title: "Advanced Russian Language and Literature", prerequisitesRaw: "First Year Writing Seminar (e.g., WR 100 or WR 120)" }),
  ]);
  const get = (code: string) => cat.get(code) as Course;

  it("keeps courses taught in the language and leaves out English-taught ones", () => {
    expect(taughtInLanguage(get("CAS LF 303"))).toBe(true);
    expect(taughtInLanguage(get("CAS LC 416"))).toBe(true);
    expect(taughtInLanguage(get("CAS LR 457"))).toBe(true);
    expect(taughtInLanguage(get("CAS LF 459"))).toBe(false);
    expect(taughtInLanguage(get("CAS LF 350"))).toBe(false);
  });

  it("applies only to filters marked for a language sequence", () => {
    const f = { school: "CAS", dept: "LF", min_number: 213, max_number: 499 };
    expect(matchesFilter("CAS LF 459", f, cat)).toBe(true);
    expect(matchesFilter("CAS LF 459", { ...f, in_language: true }, cat)).toBe(false);
    expect(matchesFilter("CAS LF 303", { ...f, in_language: true }, cat)).toBe(true);
  });
});
