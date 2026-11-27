import { expect, test } from "@playwright/test";
import { build, regularTerms, setUpNewStudent } from "./helpers";

type Program = { id: string; name: string; terms: string[]; credits: number; courses: number };
type PlanTerm = { strm: string; kind: string; abroadProgramName?: string; items: { code?: string; credits: number; placeholder?: string }[] };
type Issue = { severity: string; code: string; reason: string };

/** Junior-year term of each season for a student who starts in Fall 2027. */
const TERM: Record<string, string> = { fall: "2298", spring: "2301", summer: "2305", summer1: "2305", summer2: "2306" };

test.describe("study abroad", () => {
  test("every BU Study Abroad program fills its term with courses that count", async ({ request }) => {
    test.setTimeout(900_000);
    const { programs } = (await (await request.post("/api/abroad")).json()) as { programs: Program[] };
    expect(programs.length).toBeGreaterThan(150);
    const problems: string[] = [];
    let withCourses = 0;
    for (const p of programs) {
      const season = p.terms[0] ?? "fall";
      const strm = TERM[season] ?? TERM.fall;
      const student = {
        entryStrm: "2288", history: [], leaves: [],
        prefs: { load: 4, summer: false, useAP: true, abroadTerms: [{ strm, programId: p.id }], graduationTargetYears: 4, mustTake: [], locked: [] },
        selection: { catalogYear: "2026-2027", college: "cas", majors: [{ programId: "cas-ba-economics" }], minors: [] },
      };
      const r = await request.post("/api/engine/plan", { data: { student, now: "2285" } });
      if (!r.ok()) { problems.push(`${p.id}: HTTP ${r.status()}`); continue; }
      const j = (await r.json()) as { plan: { terms: PlanTerm[] }; issues: Issue[] };
      const t = j.plan.terms.find((x) => x.strm === strm);
      if (!t || t.kind !== "abroad") { problems.push(`${p.id}: no abroad term ${strm}`); continue; }
      if (!t.items.length) problems.push(`${p.id}: empty abroad term`);
      if (t.items.some((i) => i.code)) withCourses++;
      const errors = j.issues.filter((i) => i.severity === "error");
      if (errors.length) problems.push(`${p.id}: ${errors.map((e) => e.code).join(", ")}`);
    }
    expect(problems).toEqual([]);
    expect(withCourses).toBeGreaterThan(100);
  });

  test("a student picks a term abroad in setup and the plan shows the program's courses", async ({ page }) => {
    await setUpNewStudent(page, "BA in Economics");
    await page.getByRole("button", { name: "Edit" }).first().click();
    await page.getByRole("button", { name: /^Optional/ }).click();
    await page.getByRole("checkbox", { name: "Include a term abroad" }).check();
    await page.getByRole("group", { name: "Which term?" }).getByRole("button", { name: /^Spring/ }).nth(1).click();
    await page.getByRole("combobox", { name: "Program", exact: true }).fill("Madrid");
    await page.getByRole("option").first().click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await build(page);
    const abroad = page.locator("section.term").filter({ has: page.locator(".abroad") }).first();
    await expect(abroad).toBeVisible();
    await expect(abroad.locator(".t-prog")).toContainText(/Madrid/);
    const coded = abroad.locator(".crow .code").filter({ hasNotText: /^(Abroad|Open)$/ });
    expect(await coded.count()).toBeGreaterThan(0);
    await coded.first().click();
    await expect(page.getByText(/More .* courses/).first()).toBeVisible();
  });
});

test.describe("honors in the major", () => {
  test("Honors in Economics appears once Economics is chosen and plans the thesis in the senior year", async ({ page }) => {
    await setUpNewStudent(page, "BA in Economics");
    await page.getByRole("button", { name: "Edit" }).first().click();
    await page.getByRole("button", { name: /^Optional/ }).click();
    await page.getByRole("checkbox", { name: /Honors in Economics/ }).check();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page.getByText(/Honors in Economics/).first()).toBeVisible();
    await build(page);
    const terms = await regularTerms(page);
    const last2 = terms.slice(-3).map((t) => t.label);
    const where = page.locator("section.term[data-term]").filter({ hasText: "CAS EC 402" });
    await expect(where).toHaveCount(1);
    expect(last2).toContain((await where.locator(".th h3").innerText()).trim());
  });
});
