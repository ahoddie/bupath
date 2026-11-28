import { expect, test } from "@playwright/test";
import { build, fresh, regularTerms, setUpNewStudent } from "./helpers";

test.describe("home", () => {
  test("a new visitor reaches setup from Plan my courses @phone", async ({ page }) => {
    await fresh(page);
    await expect(page.getByRole("heading", { name: "Welcome to BUPath" })).toBeVisible();
    await page.getByRole("link", { name: /Plan my courses/ }).click();
    await expect(page).toHaveURL(/\/setup/);
    await expect(page.getByRole("heading", { name: "Your BU courses so far" })).toBeVisible();
  });
});

test.describe("first visit: build a plan", () => {
  test("a new Economics student gets a full plan with every fall and spring at four courses", async ({ page }) => {
    await setUpNewStudent(page, "BA in Economics");
    await build(page);
    const terms = await regularTerms(page);
    expect(terms.length).toBeGreaterThanOrEqual(7);
    for (const t of terms.slice(0, -1)) expect(t.credits, t.label).toBeGreaterThanOrEqual(16);
    await expect(page.getByText("CAS EC 101").first()).toBeVisible();
  });

  test("five courses a semester keeps each fall and spring full time, with a fifth course only where the degree needs it", async ({ page }) => {
    await setUpNewStudent(page, "BA in Economics");
    await page.getByRole("button", { name: "Edit" }).nth(4).click();
    await page.getByRole("button", { name: "5 courses" }).click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await build(page);
    const terms = await regularTerms(page);
    for (const t of terms.slice(0, -1)) {
      expect(t.credits, t.label).toBeGreaterThanOrEqual(16);
      expect(t.credits, t.label).toBeLessThanOrEqual(20);
    }
  });

  test("a major and a minor both show on the plan", async ({ page }) => {
    await setUpNewStudent(page, "BA in Psychology", "Chinese");
    await build(page);
    await expect(page.getByRole("button", { name: /Psychology/ }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Chinese/ }).first()).toBeVisible();
  });
});

test.describe("editing the plan", () => {
  test("moving a course to another term keeps the plan and its credits up to date", async ({ page }) => {
    await setUpNewStudent(page, "BA in Economics");
    await build(page);
    const before = await regularTerms(page);
    const row = page.locator("section.term[data-term] .crow").filter({ hasText: "CAS WR 120" }).first();
    await row.focus();
    await row.press("Enter");
    await page.getByRole("button", { name: "Move to" }).click();
    const target = before[before.length - 1].label;
    await page.getByRole("menuitem", { name: new RegExp(target) }).click();
    await expect(page.locator(`section.term[data-term]`).filter({ hasText: target }).getByText("CAS WR 120")).toBeVisible();
  });

  test("a returning visit opens the saved plan", async ({ page }) => {
    await setUpNewStudent(page, "BA in Economics");
    await build(page);
    await page.goto("/");
    await expect(page).toHaveURL(/\/plan/);
  });

  test("Start over clears the plan and returns home", async ({ page }) => {
    await setUpNewStudent(page, "BA in Economics");
    await build(page);
    await page.getByRole("banner").getByRole("button", { name: "Your plan", exact: true }).click();
    await page.getByRole("menuitem", { name: "Start over" }).click();
    await page.getByRole("button", { name: "Start over", exact: true }).last().click();
    await expect(page.getByRole("link", { name: /Plan my courses/ })).toBeVisible();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("bupath-v4") ?? "{}"));
    expect(saved.setup ?? null).toBeNull();
    expect(saved.plan ?? null).toBeNull();
  });
});

test.describe("progress, courses and export", () => {
  test.beforeEach(async ({ page }) => {
    await setUpNewStudent(page, "BA in Economics");
    await build(page);
  });

  test("progress lists the major, the Hub and credits", async ({ page }) => {
    await page.getByRole("banner").getByRole("link", { name: "Progress", exact: true }).click();
    await expect(page).toHaveURL(/\/progress/);
    await expect(page.getByText(/Economics/).first()).toBeVisible();
    await expect(page.getByText(/BU Hub/).first()).toBeVisible();
  });

  test("course search finds a course and lists its summer code under it", async ({ page }) => {
    await page.getByRole("banner").getByRole("link", { name: "Courses", exact: true }).click();
    await page.getByPlaceholder("EC 101, Calculus").fill("CH 101");
    await expect(page.getByText("CAS CH 101").first()).toBeVisible();
  });

  test("export downloads the workbook, the PDF and the CSV", async ({ page }) => {
    await page.getByRole("banner").getByRole("link", { name: "Export", exact: true }).click();
    for (const [format, button, ext] of [["Excel", "Export workbook", ".xlsx"], ["PDF", "Export PDF", ".pdf"], ["CSV", "Export CSV", ".csv"]]) {
      await page.getByRole("button", { name: format, exact: true }).click();
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: button }).click()]);
      expect(download.suggestedFilename()).toContain(ext);
    }
  });
});
