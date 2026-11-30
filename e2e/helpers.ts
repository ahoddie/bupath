import { expect, type Page } from "@playwright/test";

/** A fresh visitor: nothing saved in this browser. */
export async function fresh(page: Page) {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("/");
}

/** Home → setup as a new student → one major (and optional minor) → Review. */
export async function setUpNewStudent(page: Page, major: string, minor?: string) {
  await fresh(page);
  await page.getByRole("link", { name: /Plan my courses/ }).click();
  await expect(page).toHaveURL(/\/setup/);
  await page.getByRole("button", { name: "I'm new to BU" }).click();
  await expect(page.getByRole("heading", { name: "What are you studying?" })).toBeVisible();
  await page.getByRole("combobox", { name: "Majors", exact: true }).fill(major.replace(/^(BA|BS|BSBA|BFA|BM) in /, ""));
  await page.getByRole("option", { name: new RegExp(`^${major.replace(/[.*+?^${}()|[\]\\&]/g, "\\$&")} [A-Z]`) }).first().click();
  if (minor) {
    await page.getByRole("combobox", { name: "Minors", exact: true }).fill(minor);
    await page.getByRole("option", { name: new RegExp(minor) }).first().click();
  }
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Review your plan" })).toBeVisible();
}

/** Review → Build my plan → the plan page with its terms. */
export async function build(page: Page) {
  await page.getByRole("button", { name: "Build my plan" }).click();
  await expect(page).toHaveURL(/\/plan/, { timeout: 60_000 });
  await expect(page.getByText(/\d+ credits/).first()).toBeVisible();
}

/** Fall and spring terms on the plan page, in order: label and credits. */
export async function regularTerms(page: Page): Promise<{ label: string; credits: number }[]> {
  const sections = page.locator("section.term[data-term]:not(.summer):not(.pre-term)");
  const out: { label: string; credits: number }[] = [];
  for (const s of await sections.all()) {
    const term = await s.getAttribute("data-term");
    if (!term || !/^\d{4}$/.test(term)) continue;
    const label = (await s.locator(".th h3").innerText()).trim();
    const credits = Number(/(\d+)/.exec(await s.locator(".th .tc").innerText())?.[1] ?? 0);
    if (credits > 0) out.push({ label, credits });
  }
  return out;
}
