/**
 * Session 2 (shopping) as one simulated person does it, through the real page only: wait for the researcher, consent
 * again, welcome, practice task, four shopping tasks each followed by SEQ and SUS, the ranking, end screen.
 * How easy the shop feels follows the person's true liking of the interface currently on screen (read from the page).
 */
import type { Locator, Page } from "@playwright/test";
import catalog from "@data/catalog.json";
import tasksJson from "@data/tasks.json";
import { utility, utilityScale } from "./lib/prefs";
import { Human, sleep } from "./lib/human";
import { clamp } from "./lib/rng";
import { Log, screenshot, tFor, type TaskLog } from "./lib/common";
import type { Persona } from "./personas";

type Step = "locked" | "consent" | "welcome" | "block_intro" | "task" | "seq" | "sus" | "ranking" | "end" | "unknown";

interface Product {
  id: string;
  category: string;
  name_en: string;
  name_ur: string;
  price: number;
  rating: number;
  description_en: string;
  description_ur: string;
}
interface TaskDef {
  id: string;
  title_en: string;
  title_ur: string;
  instructions_en: string;
  budget: number;
  requiredItems: { id: string; description_en: string; candidateProductIds: string[] }[];
}
const PRODUCTS = (catalog as { products: Product[] }).products;
const BY_ID = new Map(PRODUCTS.map((p) => [p.id, p]));
const TASKS: TaskDef[] = [...(tasksJson as { tasks: TaskDef[] }).tasks, (tasksJson as unknown as { practiceTask: TaskDef }).practiceTask];
const CATEGORIES = ["fruitsVeg", "grains", "dairy", "spices", "tea", "oil", "bakery", "cleaning"];

const SESSION_CAP_MS = 40 * 60_000;
const SESSION_TARGET_MS = 33 * 60_000;

export interface Session2Result {
  tasks: TaskLog[];
  questionnaires: { block: number; instrument: string; ms: number; answers: Record<string, number> }[];
  ranking: { order: number[]; method: string } | null;
}

function re(raw: string): RegExp {
  const parts = raw.split(/\{\w+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join(".+")}$`);
}

async function detectStep(page: Page, lang: "en" | "ur"): Promise<Step> {
  const t = tFor(lang);
  return (await page.evaluate(
    ({ s }) => {
      const h1 = Array.from(document.querySelectorAll("h1")).map((h) => h.textContent?.trim() ?? "");
      const buttons = Array.from(document.querySelectorAll("button")).map((b) => b.textContent?.trim() ?? "");
      if (document.querySelector(".shop[data-config-id]")) return "task";
      if (document.querySelector('input[name="agree"]')) return "consent";
      if (document.querySelector('input[name="seq_01"]')) return "seq";
      if (document.querySelector('input[name="sus_01"]')) return "sus";
      if (document.querySelector("li[draggable][data-interface]")) return "ranking";
      if (h1.includes(s.end)) return "end";
      if (h1.includes(s.locked)) return "locked";
      if (buttons.includes(s.welcome)) return "welcome";
      if (buttons.includes(s.intro)) return "block_intro";
      return "unknown";
    },
    { s: { end: t("end.title"), locked: t("sb.locked.title"), welcome: t("sb.welcome.start"), intro: t("sb.intro.start") } },
  )) as Step;
}

export async function runSession2(page: Page, persona: Persona, h: Human, log: Log, startedAtMs: number, tasks: TaskLog[], onProgress: () => void): Promise<Session2Result> {
  const t = tFor(persona.lang);
  const r = h.rng;
  // `tasks` is the run state's own list, so finished tasks survive a crash and a resumed session counts blocks correctly.
  const res: Session2Result = { tasks, questionnaires: [], ranking: null };
  const scale = utilityScale(persona.truth.weights, persona.truth.kappa);
  const skim = persona.quality === "careful" ? 0.85 : persona.quality === "rushed" ? 0.25 : 0.5;
  let unknownSince = 0;
  let lockedLogged = false;

  for (let guard = 0; guard < 300; guard++) {
    const step = await detectStep(page, persona.lang);
    if (step === "unknown") {
      if (!unknownSince) unknownSince = Date.now();
      if (Date.now() - unknownSince > 60_000) throw new Error("No recognisable screen for 60 s");
      await sleep(300);
      continue;
    }
    unknownSince = 0;
    const elapsed = Date.now() - startedAtMs;
    if (elapsed > SESSION_TARGET_MS) h.pace = clamp(h.pace * 0.85, 0.3, 1);

    switch (step) {
      case "locked":
        if (!lockedLogged) log.info("waiting for the researcher to start Session 2");
        lockedLogged = true;
        await sleep(1000); // the page itself polls every 4 s
        break;
      case "consent": {
        await screenshot(page, log.code, "s2-consent");
        await h.readText(t("consent.reconfirm.body"), skim);
        // The information sheet is familiar from Session 1: a quicker scroll through it.
        const text = await page.locator("main").innerText().catch(() => "");
        const words = text.split(/\s+/).length;
        for (let i = 0; i < 4; i++) {
          await h.read(words / 4, skim * 0.4);
          await h.scroll(r.uniform(300, 500));
        }
        for (const name of ["readInformation", "agree", "ageEligible"]) {
          await h.click(page.locator(`label:has(input[name="${name}"])`));
          await h.pause(450);
        }
        await h.click(page.getByRole("button", { name: t("common.continue"), exact: true }));
        log.info("consent reconfirmed");
        await waitForChange(page, persona.lang, "consent");
        break;
      }
      case "welcome": {
        await h.readText(await page.locator("main").innerText().catch(() => ""), skim);
        await h.click(page.getByRole("button", { name: t("sb.welcome.start"), exact: true }));
        await waitForChange(page, persona.lang, "welcome");
        break;
      }
      case "block_intro": {
        const text = await page.locator("main").innerText().catch(() => "");
        await h.readText(text, clamp(skim + 0.2, 0, 1));
        await h.click(page.getByRole("button", { name: t("sb.intro.start"), exact: true }));
        await waitForChange(page, persona.lang, "block_intro");
        break;
      }
      case "task": {
        const tl = await doTask(page, persona, h, log, scale, res.tasks, startedAtMs);
        res.tasks.push(tl);
        onProgress();
        break;
      }
      case "seq":
      case "sus": {
        await doQuestionnaire(page, persona, h, log, step, res);
        onProgress();
        break;
      }
      case "ranking": {
        await doRanking(page, persona, h, log, res);
        break;
      }
      case "end": {
        await screenshot(page, log.code, "s2-end");
        await h.readText(await page.locator("main").innerText().catch(() => ""), skim);
        log.info("session 2 end screen", { minutes: +((Date.now() - startedAtMs) / 60_000).toFixed(1) });
        return res;
      }
    }
    if (Date.now() - startedAtMs > SESSION_CAP_MS) h.pace = 0.2;
  }
  throw new Error("Session 2 did not reach the end screen");
}

async function waitForChange(page: Page, lang: "en" | "ur", from: Step) {
  for (let i = 0; i < 150; i++) {
    const s = await detectStep(page, lang);
    if (s !== from && s !== "unknown") return;
    await sleep(200);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Shopping task

interface TaskCtx {
  page: Page;
  persona: Persona;
  h: Human;
  log: Log;
  scale: { mean: number; sd: number };
  errors: string[];
  configs: Set<string>;
  zs: number[];
}

/** How well the interface on screen suits this person, as a z-score of their true utility over all interfaces. */
async function suitability(c: TaskCtx): Promise<number> {
  const id = await c.page.locator(".shop[data-config-id]").getAttribute("data-config-id").catch(() => null);
  if (!id) return 0;
  c.configs.add(id);
  // Clamped: beyond about 2.5 SD a still worse (or better) interface makes little further difference to behaviour.
  const z = clamp((utility(c.persona.truth.weights, c.persona.truth.kappa, id) - c.scale.mean) / c.scale.sd, -2.5, 2.5);
  c.zs.push(z);
  return z;
}

const productName = (p: Product, lang: "en" | "ur") => (lang === "ur" ? p.name_ur : p.name_en);

async function doTask(page: Page, persona: Persona, h: Human, log: Log, scale: { mean: number; sd: number }, done: TaskLog[], sessionStart: number): Promise<TaskLog> {
  const t = tFor(persona.lang);
  const r = h.rng;
  const lang = persona.lang;
  const started = Date.now();
  const panelTitle = (await page.locator("aside h2").first().innerText()).trim();
  const task = TASKS.find((x) => x.title_en === panelTitle || x.title_ur === panelTitle);
  if (!task) throw new Error(`Unknown task "${panelTitle}"`);
  const practice = task.id === "practice";
  const blockNo = practice ? 0 : done.filter((d) => !d.practice).length + 1;
  const c: TaskCtx = { page, persona, h, log, scale, errors: [], configs: new Set(), zs: [] };

  // Resuming a half-done task: whatever is already in the basket counts.
  const inBasket = async (id: string) => {
    const name = productName(BY_ID.get(id)!, lang);
    return byLabel(page, t("shop.decrease", { name })).count().then((n) => n > 0);
  };

  // Target duration for this task: the person's usual pace, faster with practice, slower on an ill-suited interface.
  const learn = practice ? 1 : [1.12, 1.0, 0.93, 0.88][blockNo - 1] ?? 0.88;
  // Reads the task panel: title, list, budget.
  await h.look(page.locator("aside").first(), 0);
  await h.readText((await page.locator("aside").first().innerText()).replace(/\s+/g, " "), practice ? 0.9 : 0.6);
  // Glances over the shop; the first interface change (if any) comes a few seconds in, and is what they then judge.
  const glance = 9000 - (Date.now() - started);
  if (glance > 0) await h.look(page.locator("main").first(), glance / h.pace);
  const z0 = await suitability(c);
  let targetMs = practice
    ? clamp(r.logNormal(persona.timing.taskMedianMin * 0.55, 0.15), 1.8, 3.4) * 60_000
    : clamp(r.logNormal(persona.timing.taskMedianMin * learn * Math.exp(-0.12 * z0), 0.15), 3, 8) * 60_000;
  const capMs = practice ? 5 * 60_000 : 10 * 60_000;
  // Keep the whole session within its window.
  const sessionLeft = 37 * 60_000 - (Date.now() - sessionStart);
  const blocksLeft = practice ? 4.5 : 4 - blockNo + 0.5;
  targetMs = Math.min(targetMs, Math.max(practice ? 90_000 : 150_000, (sessionLeft / blocksLeft) * 0.75));
  log.info("task start", { task: task.id, block: blockNo, targetMin: +(targetMs / 60000).toFixed(1), suitability: +z0.toFixed(2) });

  // The interface may change shortly after the start (the adaptation); people often pause to take it in.
  let lastConfig = await page.locator(".shop").getAttribute("data-config-id");

  const items = task.requiredItems.slice();
  // Most people follow the list order; some skip around.
  if (r.chance(0.3)) items.sort(() => r.next() - 0.5);
  let spentPlan = 0;
  for (let k = 0; k < items.length; k++) {
    const item = items[k]!;
    const elapsed = Date.now() - started;
    if (elapsed > capMs - 60_000) {
      c.errors.push(`ran out of time before ${item.id}`);
      log.info("wrapping up: out of time", { left: items.length - k });
      break;
    }
    // Did the interface change? Take a moment to look at it.
    const cfg = await page.locator(".shop").getAttribute("data-config-id");
    if (cfg !== lastConfig) {
      lastConfig = cfg;
      await h.wait(r.logNormal(1600, 0.4) * h.slowness);
    }
    const z = await suitability(c);
    // Difficulty of the current interface: worse fit -> slower, more mistakes.
    const fit = Math.exp(-0.25 * z);
    const already = await Promise.all(item.candidateProductIds.map(inBasket));
    if (already.some(Boolean)) {
      ((c as TaskCtx & { found?: Set<string> }).found ??= new Set()).add(item.id);
      continue;
    }
    if (r.chance(persona.errors.forgetItemProb * fit)) {
      c.errors.push(`forgot ${item.id}`);
      continue;
    }
    const remainingBudget = task.budget - spentPlan;
    const remainingItems = items.length - k;
    const bought = await buyItem(c, task, item, remainingBudget, remainingItems, fit, practice);
    if (bought) spentPlan += BY_ID.get(bought)!.price;

    // Long interruption, if it is planned for this task.
    const lp = persona.longPause;
    if (lp && lp.session === 2 && !practice && blockNo === Math.min(4, 1 + Math.floor(lp.atFraction * 4)) && k === 2) {
      log.info("long pause", { seconds: lp.seconds, block: blockNo });
      await sleep(lp.seconds * 1000);
    }

    // Keeping to the target time: dawdle a little when ahead, hurry when behind.
    const expected = targetMs * ((k + 1) / items.length);
    const now = Date.now() - started;
    if (now < expected * 0.85) {
      const gap = expected - now;
      await browseIdle(c, gap * r.uniform(0.5, 0.9));
    } else if (now > expected * 1.2) {
      h.pace = clamp(h.pace * 0.85, 0.3, 1);
    } else if (h.pace < 1) {
      h.pace = clamp(h.pace * 1.1, 0.3, 1);
    }
    if (r.chance(persona.exploration.cartCheckProb * (practice ? 0.5 : 1))) await checkCart(c, task, false);
  }

  // Budget check before finishing: swap something for a cheaper option when clearly over.
  let total = await basketTotal(c);
  if (total > task.budget * (1 + persona.errors.overBudgetTolerance) && Date.now() - started < capMs - 45_000) {
    await fixOverspend(c, task);
    total = await basketTotal(c);
  }
  if (r.chance(practice ? 0.6 : Math.max(0.45, persona.exploration.cartCheckProb))) await checkCart(c, task, true);
  total = await basketTotal(c);

  // Finish and confirm.
  await h.pause(600);
  await h.click(page.getByRole("button", { name: t("task.finish"), exact: true }));
  await h.readText(t("task.confirmBody"), 0.6);
  if (r.chance(0.06)) {
    // Second thoughts: goes back, glances at the list, then finishes.
    await h.click(page.getByRole("button", { name: t("task.confirmNo"), exact: true }));
    await h.look(page.locator("aside").first(), r.uniform(1500, 3500));
    await h.click(page.getByRole("button", { name: t("task.finish"), exact: true }));
    await h.pause(500);
  }
  await screenshot(page, log.code, `s2-task-${practice ? "practice" : blockNo}-finish`);
  await h.click(page.getByRole("button", { name: t("task.confirmYes"), exact: true }));
  for (let i = 0; i < 150 && (await page.locator(".shop[data-config-id]").count()) > 0; i++) await sleep(200);

  const found = await countFound(c, task);
  const tl: TaskLog = {
    block: blockNo,
    practice,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    configs: [...c.configs],
    itemsFound: found,
    itemsRequired: task.requiredItems.length,
    spent: total,
    budget: task.budget,
    errors: c.errors,
  };
  (tl as TaskLog & { meanSuitability: number }).meanSuitability = c.zs.reduce((a, b) => a + b, 0) / Math.max(1, c.zs.length);
  log.info("task done", { ...tl, minutes: +(tl.durationMs / 60000).toFixed(2) });
  return tl;
}

/** Shopping-list items the person put in the basket in this task (and kept). */
async function countFound(c: TaskCtx, task: TaskDef) {
  const found = (c as TaskCtx & { found?: Set<string> }).found ?? new Set<string>();
  return task.requiredItems.filter((i) => found.has(i.id)).length;
}

async function basketTotal(c: TaskCtx): Promise<number> {
  // The "Spent" figure in the task panel, as the person reads it.
  const txt = await c.page.locator("aside dl > div").nth(1).locator("dd").innerText().catch(() => "0");
  const digits = txt.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[^0-9]/g, "");
  return Number(digits || 0);
}

async function ensureNoOverlay(c: TaskCtx) {
  const dialogs = c.page.locator("[role=dialog]");
  if ((await dialogs.count()) > 0) {
    await c.page.keyboard.press("Escape");
    await sleep(250);
  }
}

async function goToCategory(c: TaskCtx, category: string) {
  const t = tFor(c.persona.lang);
  const nav = c.page.getByRole("navigation", { name: t("shop.categories") });
  const btn = nav.getByRole("button", { name: t(`cat.${category}` as Parameters<typeof t>[0]), exact: true });
  const current = await c.page.locator("main h1").first().innerText().catch(() => "");
  if (current === t(`cat.${category}` as Parameters<typeof t>[0])) {
    // Already there: back to the top of the list.
    await c.h.scroll(-3000);
    return;
  }
  // The category bar is at the top of the page.
  if (await c.page.evaluate(() => window.scrollY > 200)) await c.h.scroll(-(await c.page.evaluate(() => window.scrollY)) - 200);
  await c.h.click(btn);
  await c.h.pause(500);
}

async function search(c: TaskCtx, p: Product) {
  const lang = c.persona.lang;
  const r = c.h.rng;
  const input = c.page.locator('input[type="search"]');
  if (await c.page.evaluate(() => window.scrollY > 200)) await c.h.scroll(-(await c.page.evaluate(() => window.scrollY)) - 200);
  await c.h.click(input);
  const existing = await input.inputValue();
  if (existing) {
    await c.page.keyboard.press("Control+A");
    await c.h.pause(150);
    await c.page.keyboard.press("Backspace");
  }
  // Types the start of the product's first word (a whole word in Urdu, where prefixes are less natural).
  const name = productName(p, lang);
  const word = name.split(/\s+/).find((w) => w.length >= 3) ?? name;
  const q = lang === "ur" ? word : word.toLowerCase().slice(0, clamp(r.int(4, word.length), 3, word.length));
  await c.h.type(q);
  await c.h.wait(r.uniform(700, 1300)); // results update (logged after a short pause)
}

/** Finds and adds one product for a shopping-list item. Returns the product added, or null. */
async function buyItem(c: TaskCtx, task: TaskDef, item: TaskDef["requiredItems"][number], remainingBudget: number, remainingItems: number, fit: number, practice: boolean): Promise<string | null> {
  const { page, persona, h, log } = c;
  const t = tFor(persona.lang);
  const r = h.rng;
  const lang = persona.lang;
  await ensureNoOverlay(c);
  const cands = item.candidateProductIds.map((id) => BY_ID.get(id)!).filter(Boolean);

  // Sometimes wanders into an unrelated category first.
  if (r.chance(persona.exploration.browseOtherProb * fit)) {
    const other = r.pick(CATEGORIES.filter((x) => !cands.some((p) => p.category === x)));
    await goToCategory(c, other);
    await h.scroll(r.uniform(200, 700));
    await h.wait(r.uniform(1500, 4000));
  }

  // Navigate: search, or the category of the first candidate that comes to mind.
  const lead = r.pick(cands);
  const useSearch = r.chance(persona.exploration.searchProb * (practice ? 0.7 : 1));
  if (useSearch) await search(c, lead);
  else await goToCategory(c, lead.category);

  // Look over 1-4 of the candidates visible from here.
  const visibleCands: Product[] = [];
  for (const p of cands) if ((await page.locator(`article[data-product-id="${p.id}"]`).count()) > 0) visibleCands.push(p);
  if (visibleCands.length === 0) {
    // Search missed (or the wrong category): fall back to the category of the lead product.
    c.errors.push(`nothing found for ${item.id} on first try`);
    await goToCategory(c, lead.category);
    for (const p of cands) if ((await page.locator(`article[data-product-id="${p.id}"]`).count()) > 0) visibleCands.push(p);
  }
  if (visibleCands.length === 0) return null;
  const [lo, hi] = persona.exploration.candidatesSeen;
  const nSee = clamp(r.int(lo, hi), 1, visibleCands.length);
  const seen = r.shuffle(visibleCands).slice(0, nSee);
  for (const p of seen) {
    const card = page.locator(`article[data-product-id="${p.id}"]`);
    await h.bringIntoView(card);
    await h.look(card, r.logNormal(1100, 0.4) * h.slowness * fit);
    if (r.chance(persona.exploration.detailProb * (1 + 0.5 * (fit - 1)))) {
      await h.click(card.locator("button").filter({ hasText: productName(p, lang) }).first());
      const dialog = byLabel(page, t("shop.details"));
      await dialog.waitFor({ timeout: 10_000 }).catch(() => null);
      await h.readText(lang === "ur" ? p.description_ur : p.description_en, 0.9);
      await h.pause(600);
      const how = r.next();
      if (how < 0.45) await h.click(dialog.getByRole("button", { name: t("shop.close"), exact: true }));
      else if (how < 0.8) await page.keyboard.press("Escape");
      else {
        const vp = persona.viewport;
        await h.moveTo(vp.width * r.uniform(0.02, 0.08), vp.height * r.uniform(0.3, 0.8));
        await page.mouse.down();
        await sleep(r.uniform(60, 120));
        await page.mouse.up();
      }
      await sleep(250);
    }
  }

  // Choose: cheaper is better for price-sensitive people, higher rating for others; keep to a fair share of the budget.
  const share = remainingBudget / Math.max(1, remainingItems);
  const score = (p: Product) =>
    -persona.shopping.priceSensitivity * (p.price / Math.max(100, share)) + persona.shopping.ratingWeight * (p.rating - 4) + r.normal(0, 0.25) - (p.price > remainingBudget ? 3 : 0);
  const choice = seen.slice().sort((a, b) => score(b) - score(a))[0]!;

  // Occasionally the wrong product goes in first and is taken out again.
  if (r.chance(persona.errors.wrongItemProb * fit * (practice ? 1.5 : 1))) {
    const wrong = await page.locator("article[data-product-id]").evaluateAll((as, ids) => as.map((a) => a.getAttribute("data-product-id")!).filter((id) => !ids.includes(id)), item.candidateProductIds);
    if (wrong.length) {
      const w = BY_ID.get(r.pick(wrong.slice(0, 6)))!;
      const wcard = page.locator(`article[data-product-id="${w.id}"]`);
      await h.click(byLabel(wcard, t("shop.addItem", { name: productName(w, lang) })));
      await h.wait(r.uniform(900, 2600));
      c.errors.push(`added ${w.id} by mistake`);
      if (r.chance(0.5)) {
        await h.click(byLabel(page, t("shop.decrease", { name: productName(w, lang) })));
      } else {
        await openCart(c);
        await h.click(byLabel(page, t("shop.removeItem", { name: productName(w, lang) })));
        await h.pause(500);
        await closeCart(c);
      }
      log.info("wrong item added and removed", { item: item.id, wrong: w.id });
    }
  }

  const card = page.locator(`article[data-product-id="${choice.id}"]`);
  await h.bringIntoView(card);
  await h.click(byLabel(card, t("shop.addItem", { name: productName(choice, lang) })));
  await h.pause(450);
  // A quantity slip: one too many, then back to one.
  if (r.chance(persona.errors.quantitySlipProb * fit)) {
    await h.click(byLabel(card, t("shop.increase", { name: productName(choice, lang) })));
    await h.wait(r.uniform(700, 1800));
    await h.click(byLabel(card, t("shop.decrease", { name: productName(choice, lang) })));
    c.errors.push(`quantity slip on ${choice.id}`);
  }
  const f = ((c as TaskCtx & { found?: Set<string> }).found ??= new Set());
  f.add(item.id);
  return choice.id;
}

/** Finds an element by its exact aria-label (fast: no accessibility-tree scan). */
function byLabel(scope: Page | Locator, label: string): Locator {
  return scope.locator(`[aria-label=${JSON.stringify(label)}]`);
}

function basketButton(c: TaskCtx): Locator {
  const t = tFor(c.persona.lang);
  return c.page.locator(`button[aria-label^=${JSON.stringify(t("shop.basketButton").split("{")[0])}]`);
}

async function openCart(c: TaskCtx) {
  const t = tFor(c.persona.lang);
  if (await c.page.evaluate(() => window.scrollY > 200)) await c.h.scroll(-(await c.page.evaluate(() => window.scrollY)) - 200);
  await c.h.click(basketButton(c));
  await byLabel(c.page, t("shop.basketTitle")).waitFor({ timeout: 10_000 });
  await c.h.pause(400);
}

async function closeCart(c: TaskCtx) {
  const t = tFor(c.persona.lang);
  const dialog = byLabel(c.page, t("shop.basketTitle"));
  const how = c.h.rng.next();
  if (how < 0.5) await c.h.click(dialog.getByRole("button", { name: t("shop.continueShopping"), exact: true }));
  else if (how < 0.8) await c.h.click(dialog.getByRole("button", { name: t("shop.close"), exact: true }));
  else await c.page.keyboard.press("Escape");
  await sleep(300);
}

async function checkCart(c: TaskCtx, task: TaskDef, final: boolean) {
  await ensureNoOverlay(c);
  await openCart(c);
  const t = tFor(c.persona.lang);
  const dialog = byLabel(c.page, t("shop.basketTitle"));
  const text = await dialog.innerText();
  await c.h.read(Math.min(80, text.split(/\s+/).length), final ? 0.7 : 0.4);
  // A longer basket gets scrolled through.
  if (final && text.length > 300) {
    const box = await dialog.boundingBox();
    if (box) await c.h.moveTo(box.x + box.width / 2, box.y + box.height / 2);
    await c.h.scroll(400);
  }
  void task;
  await closeCart(c);
}

/** Over budget: swaps the most expensive item that has a cheaper alternative for that alternative. */
async function fixOverspend(c: TaskCtx, task: TaskDef) {
  const { page, persona, h, log } = c;
  const t = tFor(persona.lang);
  const lang = persona.lang;
  // Which of the task's candidates are in the basket (the page shows a - stepper for them).
  const inCart: Product[] = [];
  for (const it of task.requiredItems)
    for (const id of it.candidateProductIds) {
      const p = BY_ID.get(id)!;
      await openCartIfNeeded(c);
      if ((await byLabel(page, t("shop.removeItem", { name: productName(p, lang) })).count()) > 0) inCart.push(p);
    }
  const swaps = inCart
    .map((p) => {
      const it = task.requiredItems.find((x) => x.candidateProductIds.includes(p.id))!;
      const cheaper = it.candidateProductIds.map((id) => BY_ID.get(id)!).filter((q) => q.price < p.price).sort((a, b) => a.price - b.price)[0];
      return cheaper ? { p, cheaper, saving: p.price - cheaper.price } : null;
    })
    .filter((x): x is { p: Product; cheaper: Product; saving: number } => !!x)
    .sort((a, b) => b.saving - a.saving);
  const swap = swaps[0];
  if (!swap) {
    await closeCart(c);
    c.errors.push("over budget, no cheaper swap");
    return;
  }
  // The wheel scrolls whatever is under the pointer: rest it over the basket list first, so a "Remove" button lower
  // down the list is scrolled into view inside the drawer (not the page behind it).
  const drawer = byLabel(page, t("shop.basketTitle"));
  const db = await drawer.boundingBox();
  if (db) await h.moveTo(db.x + db.width * h.rng.uniform(0.3, 0.7), db.y + db.height * h.rng.uniform(0.35, 0.6));
  const removeBtn = byLabel(page, t("shop.removeItem", { name: productName(swap.p, lang) }));
  await h.click(removeBtn);
  await h.pause(500);
  // Only go and fetch the cheaper one if the expensive one really left the basket.
  const removed = (await removeBtn.count()) === 0;
  await closeCart(c);
  if (!removed) {
    c.errors.push(`could not remove ${swap.p.id}; left over budget`);
    log.info("swap abandoned: remove did not take effect", { from: swap.p.id });
    return;
  }
  await goToCategory(c, swap.cheaper.category);
  const card = page.locator(`article[data-product-id="${swap.cheaper.id}"]`);
  await h.bringIntoView(card);
  await h.look(card, h.rng.uniform(600, 1400));
  await h.click(byLabel(card, t("shop.addItem", { name: productName(swap.cheaper, lang) })));
  c.errors.push(`swapped ${swap.p.id} for ${swap.cheaper.id} to stay in budget`);
  log.info("swap to stay in budget", { from: swap.p.id, to: swap.cheaper.id });
}

async function openCartIfNeeded(c: TaskCtx) {
  const t = tFor(c.persona.lang);
  if ((await byLabel(c.page, t("shop.basketTitle")).count()) === 0) await openCart(c);
}

/** Spends spare time the way people do: scrolling the current list, looking at products. */
async function browseIdle(c: TaskCtx, ms: number) {
  const { h, page } = c;
  const r = h.rng;
  const until = Date.now() + Math.min(ms, 90_000);
  while (Date.now() < until - 800) {
    const left = until - Date.now();
    const a = r.next();
    if (a < 0.45) await h.scroll(r.uniform(-400, 600));
    else if (a < 0.85) {
      const cards = page.locator("article[data-product-id]");
      const n = await cards.count();
      if (n) await h.look(cards.nth(r.int(0, n - 1)), Math.min(left, r.uniform(800, 2500)));
    } else await h.look(page.locator("aside").first(), Math.min(left, r.uniform(800, 2000)));
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Questionnaires

async function doQuestionnaire(page: Page, persona: Persona, h: Human, log: Log, step: "seq" | "sus", res: Session2Result) {
  const t = tFor(persona.lang);
  const r = h.rng;
  const q = persona.questionnaire;
  const started = Date.now();
  const last = res.tasks.filter((x) => !x.practice).at(-1);
  const block = last?.block ?? 0;
  // Experience of the task just done: how well the interface suited them, and how the task went.
  const z = (last as (TaskLog & { meanSuitability?: number }) | undefined)?.meanSuitability ?? 0;
  const went = last ? -0.45 * (last.itemsRequired - last.itemsFound) - (last.spent > last.budget ? 0.35 : 0) - 0.12 * last.errors.length : 0;
  const exp = (res as Session2Result & { exp?: Record<number, number> }).exp ?? {};
  (res as Session2Result & { exp?: Record<number, number> }).exp = exp;
  if (exp[block] === undefined) exp[block] = 0.55 * z + went + r.normal(0, 0.35);
  const e = exp[block]!;

  const items = await page.locator('input[type="radio"]').evaluateAll((els) => [...new Set(els.map((x) => (x as HTMLInputElement).name))]);
  const title = await page.locator("main h1").first().innerText().catch(() => "");
  await h.readText(title, 0.8);
  if (step === "sus" && block <= 1) await h.readText(await page.locator("main p").nth(1).innerText().catch(() => ""), 0.8);

  const answers: Record<string, number> = {};
  const style = (x: number, mid: number, lo: number, hi: number) => {
    let v = x;
    if (q.style === "extreme") v = mid + (v - mid) * 1.35;
    if (q.style === "midpoint") v = mid + (v - mid) * 0.6;
    return clamp(Math.round(v), lo, hi);
  };
  for (const id of items) {
    const fieldset = page.locator("fieldset", { has: page.locator(`input[name="${id}"]`) });
    const text = await fieldset.locator("p").first().innerText().catch(() => "");
    await h.bringIntoView(fieldset);
    // Later items get skimmed; rushed people skim from the start.
    const k = items.indexOf(id);
    await h.readText(text, (persona.quality === "rushed" ? 0.45 : 0.8) * (k < 3 ? 1 : 0.8));
    let v: number;
    if (step === "seq") {
      v = style(5.3 + 1.1 * q.scale * (0.9 * e + q.intercept) + 0.5 * q.acquiescence + r.normal(0, q.noiseSd), 4, 1, 7);
    } else {
      const n = Number(id.split("_")[1]);
      const positive = n % 2 === 1;
      const level = q.intercept + 0.45 * e; // a stable personal level, nudged by this interface
      const base = positive ? 3.7 + q.scale * 0.9 * level : 2.2 - q.scale * 0.9 * level;
      v = style(base + 0.6 * q.acquiescence + r.normal(0, q.noiseSd), 3, 1, 5);
    }
    answers[id] = v;
    await h.click(fieldset.locator(`label:has(input[value="${v}"]) span`).first());
    await h.pause(250);
  }
  await h.pause(500);
  await h.click(page.getByRole("button", { name: t("q.submit"), exact: true }));
  await waitForChange(page, persona.lang, step);
  const ms = Date.now() - started;
  res.questionnaires.push({ block, instrument: step, ms, answers });
  const tl = res.tasks.filter((x) => !x.practice).at(-1);
  if (tl) tl.questionnaireMs = (tl.questionnaireMs ?? 0) + ms;
  log.info("questionnaire", { block, instrument: step, seconds: Math.round(ms / 1000), answers });
}

// ---------------------------------------------------------------------------------------------------------------
// Ranking

async function currentOrder(page: Page): Promise<number[]> {
  return page.locator("li[draggable][data-interface]").evaluateAll((ls) => ls.map((l) => Number(l.getAttribute("data-interface"))));
}

async function doRanking(page: Page, persona: Persona, h: Human, log: Log, res: Session2Result) {
  const t = tFor(persona.lang);
  const r = h.rng;
  const started = Date.now();
  await screenshot(page, log.code, "s2-ranking-start");
  await h.readText(await page.locator("main p").first().innerText().catch(() => ""), 0.8);
  const exp = (res as Session2Result & { exp?: Record<number, number> }).exp ?? {};
  // Experienced liking of each interface (by the number shown, which is the task number).
  const liking: Record<number, number> = {};
  for (const n of await currentOrder(page)) {
    const tl = res.tasks.find((x) => !x.practice && x.block === n);
    const z = (tl as (TaskLog & { meanSuitability?: number }) | undefined)?.meanSuitability ?? 0;
    liking[n] = 0.7 * z + 0.5 * (exp[n] ?? 0) + r.normal(0, 0.3);
  }
  const target = Object.keys(liking)
    .map(Number)
    .sort((a, b) => liking[b]! - liking[a]!);
  // Looks at the four pictures first.
  const lis = page.locator("li[draggable][data-interface]");
  for (let i = 0; i < (await lis.count()); i++) await h.look(lis.nth(i).locator("img"), r.uniform(900, 2200));

  const method = r.chance(0.3) ? "buttons" : "drag";
  let usedKeyboard = false;
  for (let pos = 0; pos < target.length; pos++) {
    let order = await currentOrder(page);
    let from = order.indexOf(target[pos]!);
    if (from === pos) continue;
    const name = t("rank.interface", { number: target[pos]! });
    if (method === "drag") {
      const src = lis.nth(from);
      const dst = lis.nth(pos);
      await h.bringIntoView(src);
      const sb = (await src.boundingBox())!;
      const db = (await dst.boundingBox())!;
      // Grab the card away from its inputs and buttons (left part, the picture area), drag it onto the target slot.
      await h.moveTo(sb.x + sb.width * r.uniform(0.08, 0.25), sb.y + sb.height * r.uniform(0.35, 0.65));
      await page.mouse.down();
      await sleep(r.uniform(150, 300));
      await h.moveTo(db.x + db.width * r.uniform(0.1, 0.3), db.y + db.height * r.uniform(0.3, 0.7));
      await sleep(r.uniform(100, 250));
      await page.mouse.up();
      await h.pause(600);
      order = await currentOrder(page);
      from = order.indexOf(target[pos]!);
      if (from !== pos) log.info("drag did not land; using the arrow buttons", { interface: target[pos] });
    }
    while (from > pos) {
      const up = page.getByRole("button", { name: t("rank.moveUp", { name }), exact: true });
      if (usedKeyboard || (method === "buttons" && from - pos > 1 && r.chance(0.5))) {
        // Keyboard: the button keeps focus after the first click, so Enter moves the card again.
        if (!usedKeyboard) await h.click(up);
        else await page.keyboard.press("Enter");
        usedKeyboard = true;
      } else await h.click(up);
      await h.pause(450);
      order = await currentOrder(page);
      from = order.indexOf(target[pos]!);
    }
    usedKeyboard = false;
    while (from < pos) {
      await h.click(page.getByRole("button", { name: t("rank.moveDown", { name }), exact: true }));
      await h.pause(450);
      order = await currentOrder(page);
      from = order.indexOf(target[pos]!);
    }
  }
  const final = await currentOrder(page);
  await h.look(page.locator("ol").first(), r.uniform(1200, 3000));
  // Reasons are optional: left empty, so no free text enters the data.
  await h.click(page.getByRole("button", { name: t("rank.submit"), exact: true }));
  await waitForChange(page, persona.lang, "ranking");
  res.ranking = { order: final, method };
  log.info("ranking", { order: final, intended: target, method, seconds: Math.round((Date.now() - started) / 1000) });
}
