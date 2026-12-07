/** What the researcher does in the admin panel, through the real admin pages. */
import type { Page } from "@playwright/test";
import { BASE_URL } from "./lib/common";
import { sleep } from "./lib/human";

export async function adminLogin(page: Page) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) throw new Error("ADMIN_PASSWORD is not set (load simulation/.env.sim)");
  await page.goto(`${BASE_URL}/admin/login`);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/admin/login"), { timeout: 30_000 });
}

/** Test tools on the Prepare page: creates simulated participants (flagged as simulated in the database). */
export async function createSimulated(page: Page, count: number, urduPct: number, seed: number): Promise<string> {
  await page.goto(`${BASE_URL}/admin/prepare`);
  const form = page.locator("form", { has: page.getByRole("button", { name: "Create simulated participants" }) });
  await form.getByLabel("How many").fill(String(count));
  await form.getByLabel("Urdu share (%)").fill(String(urduPct));
  await form.getByLabel("Seed").fill(String(seed));
  await form.getByRole("button", { name: "Create simulated participants" }).click();
  const msg = page.getByText(/^Created \d+:/);
  await msg.waitFor({ timeout: 60_000 });
  return (await msg.textContent()) ?? "";
}

/** Participant codes from the participant list. */
export async function listCodes(page: Page): Promise<string[]> {
  await page.goto(`${BASE_URL}/admin?simulated=1`);
  const hrefs = await page.locator('a[href^="/admin/p/"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")!));
  return [...new Set(hrefs.map((h) => decodeURIComponent(h.split("/").pop()!)))].sort();
}

/** Language and both session links, as shown on the participant's admin page. */
export async function readParticipant(page: Page, code: string): Promise<{ lang: "en" | "ur"; links: Record<string, string> }> {
  await page.goto(`${BASE_URL}/admin/p/${code}`);
  const rows = page.locator("section", { hasText: "Sessions" }).first().locator("tr");
  const links: Record<string, string> = {};
  for (let i = 0; i < (await rows.count()); i++) {
    const type = (await rows.nth(i).locator("td").first().textContent())?.trim() ?? "";
    links[type] = (await rows.nth(i).locator("span.font-mono").textContent())?.trim() ?? "";
  }
  const lang = (await page.locator("section", { hasText: "Settings" }).locator("label", { hasText: "Language" }).locator("select").inputValue()) as "en" | "ur";
  return { lang, links };
}

/** Prepare page: whether everyone is ready, then Freeze & generate; returns the readiness text and cluster report. */
export async function freeze(page: Page): Promise<{ readiness: string; report: string; plans: string[] }> {
  await page.goto(`${BASE_URL}/admin/prepare`);
  const readiness = (await page.getByTestId("readiness").innerText().catch(() => "")) ?? "";
  await page.getByRole("button", { name: /^Freeze models & generate plans/ }).click();
  const dialog = page.getByRole("dialog", { name: "Confirm freeze" });
  await dialog.getByRole("button", { name: "Freeze and generate" }).click();
  await page.getByTestId("cluster-report").waitFor({ timeout: 15 * 60_000 });
  await sleep(1000);
  const report = await page.getByTestId("cluster-report").innerText();
  const plans = await page.getByTestId("plan-row").allInnerTexts();
  return { readiness, report, plans };
}

/** Participant page: "Start Session 2" unlocks the session; the tab it opens in the admin's browser is closed again. */
export async function startSession2(page: Page, code: string) {
  await page.goto(`${BASE_URL}/admin/p/${code}`);
  const btn = page.getByRole("button", { name: "Start Session 2" });
  if (!(await btn.isVisible().catch(() => false))) {
    if (await page.getByText("Open Session 2 ↗").isVisible().catch(() => false)) return "already unlocked";
    throw new Error(`No Start Session 2 button for ${code}`);
  }
  const popup = page.context().waitForEvent("page", { timeout: 15_000 }).catch(() => null);
  await btn.click();
  const p = await popup;
  if (p) await p.close();
  await page.getByText("Open Session 2 ↗").waitFor({ timeout: 15_000 });
  return "unlocked";
}
