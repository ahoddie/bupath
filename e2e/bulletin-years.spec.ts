import { expect, test } from "@playwright/test";
import { build, fresh, regularTerms } from "./helpers";

test.describe("Bulletin years", () => {
  test("a student plans under the 2022-2023 Bulletin", async ({ page }) => {
    await fresh(page);
    await page.getByRole("link", { name: /Plan my courses/ }).click();
    await page.getByRole("button", { name: "I'm new to BU" }).click();
    await page.getByRole("combobox", { name: "Majors", exact: true }).fill("Economics");
    await page.getByRole("option", { name: /^BA in Economics [A-Z]/ }).first().click();
    await page.getByRole("button", { name: /^Bulletin year/ }).click();
    for (const y of ["2022-2023", "2023-2024", "2024-2025", "2025-2026", "2026-2027"])
      await expect(page.getByRole("option", { name: y })).toBeVisible();
    await page.getByRole("option", { name: "2022-2023" }).click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Review your plan" })).toBeVisible();
    await expect(page.getByText("2022-2023").first()).toBeVisible();
    await build(page);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("bupath-v4") ?? "{}"));
    expect(saved.setup.catalogYear).toBe("2022-2023");
    const terms = await regularTerms(page);
    expect(terms.length).toBeGreaterThanOrEqual(7);
    for (const t of terms.slice(0, -1)) expect(t.credits, t.label).toBeGreaterThanOrEqual(16);
  });
});
