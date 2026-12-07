/**
 * Session 1 (comparisons) as one simulated person does it, through the real page only: language, consent, background
 * questionnaire, instructions, practice, 80 comparisons with breaks, end screen. The loop reads which screen is showing
 * and acts on it, so reopening the link after a failure simply continues where the platform says the person is.
 */
import type { Page } from "@playwright/test";
import { utility } from "./lib/prefs";
import { Human, sleep } from "./lib/human";
import { clamp, sigmoid } from "./lib/rng";
import { Log, clipConfig, screenshot, tFor } from "./lib/common";
import type { Persona } from "./personas";

type Step = "language" | "consent" | "background" | "instructions" | "main_intro" | "trial" | "break" | "end" | "unknown";

const LANGUAGE_BUTTON = { en: "English", ur: "اردو" } as const;
const CAP_MS = 35 * 60_000;
const TARGET_MS = 30 * 60_000; // start slowing down the clock well before the cap

export interface Session1Result {
  trials: number;
  replays: number;
  keyboardChoices: number;
  longPauseDone: boolean;
}

export async function detectStep(page: Page, lang: "en" | "ur"): Promise<Step> {
  const t = tFor(lang);
  return page.evaluate(
    ({ s }) => {
      const h1 = Array.from(document.querySelectorAll("h1")).map((h) => h.textContent?.trim() ?? "");
      const buttons = Array.from(document.querySelectorAll("button")).map((b) => b.textContent?.trim() ?? "");
      if (document.querySelectorAll("video").length === 2) return "trial";
      if (document.querySelector('input[name="agree"]')) return "consent";
      if (document.querySelector("#q-age")) return "background";
      if (h1.includes(s.end)) return "end";
      if (h1.includes(s.breakTitle)) return "break";
      if (buttons.includes(s.mainIntro)) return "main_intro";
      if (buttons.includes(s.instr)) return "instructions";
      if (buttons.includes("English") && buttons.includes("اردو")) return "language";
      return "unknown";
    },
    { s: { end: t("end.title"), breakTitle: t("break.title"), mainIntro: t("mainIntro.start"), instr: t("instr.start") } },
  ) as Promise<Step>;
}

export async function runSession1(page: Page, persona: Persona, h: Human, log: Log, startedAtMs: number): Promise<Session1Result> {
  const t = tFor(persona.lang);
  const r = h.rng;
  const res: Session1Result = { trials: 0, replays: 0, keyboardChoices: 0, longPauseDone: false };
  const trialDurations: number[] = [];
  let unknownSince = 0;
  let lastTrialKey = "";
  const skim = persona.quality === "careful" ? 0.85 : persona.quality === "rushed" ? 0.2 : 0.5;

  for (let guard = 0; guard < 400; guard++) {
    const step = await detectStep(page, persona.lang);
    if (step === "unknown") {
      if (!unknownSince) unknownSince = Date.now();
      if (Date.now() - unknownSince > 60_000) throw new Error("No recognisable screen for 60 s");
      await sleep(300);
      continue;
    }
    unknownSince = 0;

    switch (step) {
      case "language": {
        await h.readText(t("lang.intro"), skim);
        await h.click(page.getByRole("button", { name: LANGUAGE_BUTTON[persona.lang], exact: true }));
        log.info("language chosen", { lang: persona.lang });
        await page.locator('input[name="agree"]').waitFor({ timeout: 30_000 });
        break;
      }
      case "consent": {
        await screenshot(page, log.code, "s1-consent");
        const text = await page.locator("main").innerText().catch(() => "");
        // Reads the information sheet while scrolling down through it.
        const words = text.split(/\s+/).length;
        const chunks = 5;
        for (let i = 0; i < chunks; i++) {
          await h.read(words / chunks, skim);
          await h.scroll(r.uniform(250, 450));
        }
        for (const name of ["readInformation", "agree", "ageEligible"]) {
          await h.click(page.locator(`label:has(input[name="${name}"])`));
          await h.pause(500);
        }
        await h.click(page.getByRole("button", { name: t("common.continue"), exact: true }));
        log.info("consent given");
        await page.locator("#q-age").waitFor({ timeout: 30_000 });
        break;
      }
      case "background": {
        await fillBackground(page, persona, h);
        await screenshot(page, log.code, "s1-background");
        await h.click(page.getByRole("button", { name: t("bg.submit"), exact: true }));
        log.info("background submitted");
        await page.getByRole("button", { name: t("instr.start") }).waitFor({ timeout: 30_000 });
        break;
      }
      case "instructions": {
        const text = await page.locator("main").innerText().catch(() => "");
        await h.readText(text, skim + 0.1);
        await h.click(page.getByRole("button", { name: t("instr.start"), exact: true }));
        await waitForChange(page, persona.lang, "instructions");
        break;
      }
      case "main_intro": {
        const text = await page.locator("main").innerText().catch(() => "");
        await h.readText(text, skim + 0.1);
        await h.click(page.getByRole("button", { name: t("mainIntro.start"), exact: true }));
        await waitForChange(page, persona.lang, "main_intro");
        break;
      }
      case "break": {
        const s = clamp(r.logNormal(persona.timing.breakMedianS, 0.5), 5, 150);
        log.info("break", { seconds: Math.round(s) });
        await screenshot(page, log.code, `s1-break-${Date.now()}`);
        await h.wait(s * 1000);
        await h.click(page.getByRole("button", { name: t("common.continue"), exact: true }));
        await waitForChange(page, persona.lang, "break");
        break;
      }
      case "trial": {
        const key = await page.locator("video").first().getAttribute("src");
        if (key === lastTrialKey) {
          await sleep(300);
          break;
        }
        const t0 = Date.now();
        // Pace: if this person is heading past the time target, shorten their pauses (never below 35%).
        const elapsed = Date.now() - startedAtMs;
        const info = await trialInfo(page);
        if (!info.practice && trialDurations.length >= 5) {
          const mean = trialDurations.slice(-15).reduce((a, b) => a + b, 0) / Math.min(15, trialDurations.length);
          const projected = elapsed + (info.total - info.index + 1) * mean;
          if (projected > TARGET_MS) h.pace = clamp(h.pace * 0.9, 0.35, 1);
          else if (projected < TARGET_MS * 0.8 && h.pace < 1) h.pace = clamp(h.pace * 1.05, 0.35, 1);
        }
        if (elapsed > CAP_MS) h.pace = 0.2;
        const out = await doTrial(page, persona, h, log, info, res);
        lastTrialKey = key ?? "";
        res.trials++;
        if (!info.practice) trialDurations.push(Date.now() - t0);
        if (info.index === 1 || info.index === 40) await screenshot(page, log.code, `s1-${info.practice ? "practice" : "trial"}-${info.index}`);
        void out;
        break;
      }
      case "end": {
        await screenshot(page, log.code, "s1-end");
        await h.readText(await page.locator("main").innerText().catch(() => ""), skim);
        log.info("session 1 end screen", { ...res, minutes: +((Date.now() - startedAtMs) / 60_000).toFixed(1) });
        return res;
      }
    }
  }
  throw new Error("Session 1 did not reach the end screen");
}

async function waitForChange(page: Page, lang: "en" | "ur", from: Step) {
  for (let i = 0; i < 150; i++) {
    const s = await detectStep(page, lang);
    if (s !== from && s !== "unknown") return;
    await sleep(200);
  }
}

async function trialInfo(page: Page) {
  const bar = page.getByRole("progressbar");
  const total = Number(await bar.getAttribute("aria-valuemax"));
  const now = Number(await bar.getAttribute("aria-valuenow"));
  return { practice: total <= 2, index: now + 1, total };
}

async function doTrial(page: Page, persona: Persona, h: Human, log: Log, info: { practice: boolean; index: number; total: number }, res: Session1Result) {
  const t = tFor(persona.lang);
  const r = h.rng;
  const truth = persona.truth;
  const videos = page.locator("video");
  const srcs = [await videos.nth(0).getAttribute("src"), await videos.nth(1).getAttribute("src")];
  const boxes = [await videos.nth(0).boundingBox(), await videos.nth(1).boundingBox()];
  let us: [number, number];
  try {
    us = [utility(truth.weights, truth.kappa, clipConfig(srcs[0]!)), utility(truth.weights, truth.kappa, clipConfig(srcs[1]!))];
  } catch {
    us = [0, 0]; // an unknown clip: no view about it
  }
  // Panel 0 is Option A. Which one is on the left of the screen depends on the reading direction.
  const leftPanel = (boxes[0]?.x ?? 0) <= (boxes[1]?.x ?? 1) ? 0 : 1;
  const rightPanel = 1 - leftPanel;

  const fatigued = truth.fatigue && !info.practice && info.index >= truth.fatigue.fromTrial;
  const beta = truth.decisiveness * (fatigued ? truth.fatigue!.decisivenessMult : 1);
  const diff = beta * (us[leftPanel]! - us[rightPanel]!);
  const closeness = Math.exp(-Math.abs(diff)); // 1 = a toss-up, ~0 = obvious

  // Watches both clips to the end: the Replay button only becomes active then.
  const replayBtn = page.locator("button", { hasText: `↻ ${t("trial.replay")}` });
  const playBtn = page.locator("button", { hasText: `▶ ${t("trial.replay")}` });
  const waitEnded = async () => {
    for (let i = 0; i < 200; i++) {
      if (await replayBtn.isEnabled().catch(() => false)) return true;
      if ((await videos.count()) !== 2) return false;
      if (await playBtn.isVisible().catch(() => false)) await h.click(playBtn); // autoplay refused: press play
      await sleep(100);
    }
    return true; // a clip that never reports ending: decide anyway
  };
  // Eyes move between the two clips while they play.
  const lookAt = async (panel: number) => {
    const b = boxes[panel];
    if (b) await h.moveTo(b.x + b.width * r.uniform(0.3, 0.7), b.y + b.height * r.uniform(0.3, 0.7));
  };
  if (r.chance(0.5)) await lookAt(r.int(0, 1));
  await waitEnded();

  // Long interruption ("phone call") at the planned point in this session.
  const lp = persona.longPause;
  if (lp && lp.session === 1 && !info.practice && info.index === Math.max(3, Math.round(lp.atFraction * info.total)) && !res.longPauseDone) {
    log.info("long pause", { seconds: lp.seconds, trial: info.index });
    res.longPauseDone = true;
    await sleep(lp.seconds * 1000); // real time: not shortened by pace
  }

  const replayProb = clamp(persona.replayBase * (1 + 2 * closeness) * (info.practice ? 1.5 : 1), 0, 0.5);
  let replays = 0;
  while (replays < 2 && r.chance(replays === 0 ? replayProb : replayProb * 0.25)) {
    await h.pause(700);
    await h.click(replayBtn);
    replays++;
    res.replays++;
    await sleep(300);
    await lookAt(r.int(0, 1));
    await waitEnded();
  }

  // Thinking time: longer for close pairs and slow people, shorter when tired; sometimes a fast reflex.
  let think: number;
  if (r.chance(persona.timing.fastResponseProb)) think = r.uniform(350, 1100);
  else {
    think = r.logNormal(persona.timing.thinkMedianMs, persona.timing.thinkLogSd) * (0.75 + 0.7 * closeness);
    if (fatigued) think *= truth.fatigue!.thinkMult;
    if (info.practice) think *= 1.3;
    if (replays) think *= 0.7;
  }
  think = clamp(think, 300, 20_000);

  const pLeft = (1 - truth.lapse) * sigmoid(diff + truth.sideBias) + truth.lapse / 2;
  const pickLeft = r.chance(pLeft);
  const panel = pickLeft ? leftPanel : rightPanel;
  const useKeys = r.chance(persona.keyboardShortcutProb);

  // Thinks, partly while moving towards the option they are leaning to.
  const button = page.getByRole("button", { name: panel === 0 ? t("trial.chooseA") : t("trial.chooseB"), exact: true });
  const before = r.uniform(0.4, 0.8);
  await h.wait(think * before);
  if (!useKeys) {
    const b = await button.boundingBox();
    if (b && r.chance(0.6)) await h.moveTo(b.x + b.width * r.uniform(0.3, 0.7), b.y - r.uniform(20, 80));
  }
  await h.wait(think * (1 - before));

  const src0 = await videos.first().getAttribute("src");
  for (let attempt = 0; attempt < 4; attempt++) {
    if (useKeys) {
      await page.keyboard.press(pickLeft ? "ArrowLeft" : "ArrowRight");
      res.keyboardChoices += attempt === 0 ? 1 : 0;
    } else {
      await h.click(button, { scroll: false });
    }
    // The next screen replaces this trial; wait for that before doing anything else.
    for (let i = 0; i < 100; i++) {
      const n = await videos.count();
      if (n !== 2) return { panel, think };
      if ((await videos.first().getAttribute("src").catch(() => src0)) !== src0) return { panel, think };
      await sleep(100);
    }
    log.info("choice not accepted yet, trying again", { trial: info.index });
  }
  throw new Error(`Trial ${info.index} did not advance`);
}

/** The background questionnaire, answered from the persona, top to bottom, with the occasional change of mind. */
async function fillBackground(page: Page, persona: Persona, h: Human) {
  const t = tFor(persona.lang);
  const r = h.rng;
  const bg = persona.background;
  const skim = persona.quality === "rushed" ? 0.4 : 0.8;
  await h.readText(t("bg.intro"), skim);

  const age = page.locator("#q-age input");
  await h.click(age);
  if ((await age.inputValue()) !== "") {
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
  }
  await h.type(String(bg.age), persona.errors.typoProb * 0.5);

  const radio = async (name: string, value: string, label: string) => {
    await h.readText(label, skim);
    const target = page.locator(`label:has(input[name="${name}"][value="${value}"])`);
    await h.click(target);
    await h.pause(250);
  };
  const plain: [string, string, string][] = [
    ["gender", bg.gender, t("bg.gender")],
    ["occupation", bg.occupation, t("bg.occupation")],
    ["csOrIt", bg.csOrIt, t("bg.csOrIt")],
    ["techConfidence", String(bg.techConfidence), t("bg.techConfidence")],
    ["smartphoneUse", bg.smartphoneUse, t("bg.smartphoneUse")],
    ["computerUse", bg.computerUse, t("bg.computerUse")],
    ["shoppingFrequency", bg.shoppingFrequency, t("bg.shopping")],
    ["groceriesOnline", bg.groceriesOnline, t("bg.groceriesOnline")],
    ["readingGlasses", bg.readingGlasses, t("bg.readingGlasses")],
    ["readingLanguage", bg.readingLanguage, t("bg.readingLanguage")],
  ];
  for (const [n, v, l] of plain) await radio(n, v, l);

  await h.readText(t("bg.prefsIntro"), skim);
  const prefs = Object.entries(persona.selfRated);
  for (const [item, value] of prefs) {
    // Looks at the pictures before answering; now and then first picks something else and changes their mind.
    const options = page.locator(`input[name="${item}"]`);
    const n = await options.count();
    await h.bringIntoView(page.locator(`#q-${item}`));
    for (let i = 0; i < n; i++) if (r.chance(0.5)) await h.look(page.locator(`label:has(input[name="${item}"])`).nth(i), r.uniform(250, 900));
    if (r.chance(0.08) && n > 1) {
      const other = (await options.nth(r.int(0, n - 1)).getAttribute("value"))!;
      if (other !== value) await radio(item, other, "");
      await h.pause(900);
    }
    await radio(item, value, t(`bg.${item}` as Parameters<typeof t>[0]));
  }
}
