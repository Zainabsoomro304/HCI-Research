/**
 * Runs the simulated study through the real website, one phase at a time:
 *   setup   - admin creates the simulated participants; their links and languages are read from the admin pages
 *   s1      - Session 1 for everyone (4 browsers at a time, staggered starts)
 *   freeze  - admin checks readiness and runs Freeze & generate
 *   s2      - admin starts Session 2 for each person in turn; their browser opens the link and does the session
 *   export  - admin downloads the export ZIP
 * Each phase can be run again: finished participants are skipped and unfinished ones resume by reopening their link.
 * Usage: npx tsx simulation/run.ts <phase> [--only P-S001,P-S002] [--slots 4]
 */
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext } from "@playwright/test";
import { adminLogin, createSimulated, freeze, listCodes, readParticipant, startSession2 } from "./admin";
import { BASE_URL, Log, SCREEN_DIR, WORK_DIR, globalLog, tFor, loadPersonas, loadState, saveState, type ParticipantRun, type RunState } from "./lib/common";
import { Human, sleep } from "./lib/human";
import { Rng } from "./lib/rng";
import { PERSONA_SEED, type Persona } from "./personas";
import { runSession1 } from "./session1";
import { runSession2 } from "./session2";

const args = process.argv.slice(2);
const phase = args[0];
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const SLOTS = Number(opt("slots") ?? 4);
/** Technical test runs only: multiplies every pause (1 = real time). */
const PACE = Number(process.env.SIM_PACE ?? 1);
const ONLY = opt("only")?.split(",");
const HEADED = args.includes("--headed");
const MAX_ATTEMPTS = 4;

async function newBrowser(): Promise<Browser> {
  return chromium.launch({ headless: !HEADED, args: ["--autoplay-policy=no-user-gesture-required"] });
}

async function participantContext(browser: Browser, persona: Persona): Promise<BrowserContext> {
  return browser.newContext({
    viewport: persona.viewport,
    locale: persona.lang === "ur" ? "ur-PK" : "en-GB",
    timezoneId: "Asia/Karachi",
    deviceScaleFactor: 1,
  });
}

function personaOf(personas: Persona[], run: ParticipantRun) {
  return personas.find((p) => p.id === run.personaId)!;
}

// ---------------------------------------------------------------------------------------------------------------

async function setup() {
  if (loadState()) throw new Error("state.json exists: setup has already run");
  const personas = loadPersonas();
  const browser = await newBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await adminLogin(page);
  const existing = await listCodes(page);
  if (existing.length) throw new Error(`The database already has participants: ${existing.join(", ")}`);
  const nUr = personas.filter((p) => p.lang === "ur").length;
  const share = Math.round((nUr / personas.length) * 100);
  const count = Number(opt("count") ?? personas.length);
  const msg = await createSimulated(page, count, Number(opt("urdu") ?? share), PERSONA_SEED);
  globalLog(`admin: ${msg}`);
  const codes = await listCodes(page);
  const runs: ParticipantRun[] = [];
  const byLang = { en: personas.filter((p) => p.lang === "en"), ur: personas.filter((p) => p.lang === "ur") };
  const info: { code: string; lang: "en" | "ur"; links: Record<string, string> }[] = [];
  for (const code of codes) info.push({ code, ...(await readParticipant(page, code)) });
  const nEn = info.filter((x) => x.lang === "en").length;
  if (count === personas.length && nEn !== byLang.en.length) throw new Error(`Platform made ${nEn} English participants, personas have ${byLang.en.length}`);
  // Personas go to participants of the same language, in code order.
  const used = { en: 0, ur: 0 };
  for (const x of info) {
    const persona = byLang[x.lang][used[x.lang]++]!;
    const toAbs = (l: string) => (l.startsWith("http") ? l : `${BASE_URL}${l}`);
    runs.push({
      code: x.code,
      personaId: persona.id,
      lang: x.lang,
      session1Link: toAbs(x.links.comparison!),
      session2Link: toAbs(x.links.shopping!),
      s1: { status: "pending", attempts: 0, notes: [] },
      s2: { status: "pending", attempts: 0, notes: [] },
    });
  }
  const state: RunState = { createdAt: new Date().toISOString(), participants: runs, events: [{ at: new Date().toISOString(), what: msg }] };
  saveState(state);
  for (const r of runs) globalLog(`${r.code} ${r.lang} -> ${r.personaId}`);
  await browser.close();
}

// ---------------------------------------------------------------------------------------------------------------

/** Runs `work` for each item with at most SLOTS at once, starting them a few minutes apart. */
async function pool<T>(items: T[], startGapMs: () => number, work: (item: T) => Promise<void>) {
  const queue = items.slice();
  let running = 0;
  let lastStart = 0;
  const done: Promise<void>[] = [];
  while (queue.length) {
    if (running >= SLOTS) {
      await sleep(1000);
      continue;
    }
    const gap = startGapMs();
    const wait = lastStart + gap - Date.now();
    if (wait > 0) await sleep(wait);
    const item = queue.shift()!;
    running++;
    lastStart = Date.now();
    done.push(
      work(item).finally(() => {
        running--;
      }),
    );
  }
  await Promise.allSettled(done);
}

async function sessionOne() {
  const state = loadState()!;
  const personas = loadPersonas();
  const browser = await newBrowser();
  const rng = new Rng(PERSONA_SEED ^ 0x51);
  const todo = state.participants.filter((p) => p.s1.status !== "done" && (!ONLY || ONLY.includes(p.code)));
  globalLog(`Session 1: ${todo.length} to run, ${SLOTS} at a time`);
  await pool(
    todo,
    () => rng.uniform(40_000, 150_000),
    async (run) => {
      const persona = personaOf(personas, run);
      const log = new Log(run.code);
      while (run.s1.attempts < MAX_ATTEMPTS && run.s1.status !== "done") {
        run.s1.attempts++;
        run.s1.status = "running";
        run.s1.startedAt ??= new Date().toISOString();
        saveState(state);
        const ctx = await participantContext(browser, persona);
        const page = await ctx.newPage();
        try {
          globalLog(`${run.code} Session 1 attempt ${run.s1.attempts} (${persona.id}, ${persona.lang}, ${persona.quality})`);
          log.info(`open session 1 link (attempt ${run.s1.attempts})`);
          await page.goto(run.session1Link, { waitUntil: "domcontentloaded" });
          const h = new Human(page, persona, new Rng(persona.seed ^ 0x1111).child(`s1-${run.s1.attempts}`));
          h.pace = PACE;
          const res = await runSession1(page, persona, h, log, Date.parse(run.s1.startedAt));
          run.s1.status = "done";
          run.s1.endedAt = new Date().toISOString();
          run.s1.notes.push(JSON.stringify(res));
          globalLog(`${run.code} Session 1 done in ${((Date.parse(run.s1.endedAt) - Date.parse(run.s1.startedAt)) / 60000).toFixed(1)} min`);
        } catch (e) {
          const msg = (e as Error).message.split("\n")[0]!;
          run.s1.notes.push(`attempt ${run.s1.attempts} failed: ${msg}`);
          log.info("FAILED", { error: msg });
          globalLog(`${run.code} Session 1 attempt ${run.s1.attempts} failed: ${msg}`);
          await page.screenshot({ path: path.join(SCREEN_DIR, `${run.code}-s1-fail-${run.s1.attempts}.png`) }).catch(() => null);
          run.s1.status = "failed";
          await sleep(5000);
        } finally {
          saveState(state);
          await ctx.close().catch(() => null);
        }
      }
    },
  );
  await browser.close();
  const left = state.participants.filter((p) => p.s1.status !== "done").map((p) => p.code);
  globalLog(left.length ? `Session 1 not finished for: ${left.join(", ")}` : "Session 1 finished for everyone");
}

async function doFreeze() {
  const state = loadState()!;
  const notDone = state.participants.filter((p) => p.s1.status !== "done");
  if (notDone.length && !args.includes("--force")) throw new Error(`Session 1 not finished for ${notDone.map((p) => p.code).join(", ")}`);
  const browser = await newBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await adminLogin(page);
  const out = await freeze(page);
  await page.screenshot({ path: path.join(SCREEN_DIR, "admin-freeze.png"), fullPage: true });
  const full = await page.locator("main").innerText();
  fs.mkdirSync(path.join(WORK_DIR, "out"), { recursive: true });
  fs.writeFileSync(path.join(WORK_DIR, "out", "freeze-page.txt"), full);
  state.freeze = { at: new Date().toISOString(), report: out.report, warnings: [out.readiness, ...out.plans] };
  saveState(state);
  globalLog(`Freeze done. Readiness: ${out.readiness.replace(/\s+/g, " ")}`);
  globalLog(`Cluster report: ${out.report.replace(/\s+/g, " ")}`);
  await browser.close();
}

async function sessionTwo() {
  const state = loadState()!;
  const personas = loadPersonas();
  const browser = await newBrowser();
  const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const admin = await adminCtx.newPage();
  await adminLogin(admin);
  let adminBusy = Promise.resolve();
  const rng = new Rng(PERSONA_SEED ^ 0x52);
  const todo = state.participants.filter((p) => p.s2.status !== "done" && (!ONLY || ONLY.includes(p.code)));
  globalLog(`Session 2: ${todo.length} to run, ${SLOTS} at a time`);
  await pool(
    todo,
    () => rng.uniform(60_000, 240_000),
    async (run) => {
      const persona = personaOf(personas, run);
      const log = new Log(run.code);
      while (run.s2.attempts < MAX_ATTEMPTS && run.s2.status !== "done") {
        run.s2.attempts++;
        run.s2.status = "running";
        saveState(state);
        const ctx = await participantContext(browser, persona);
        const page = await ctx.newPage();
        try {
          globalLog(`${run.code} Session 2 attempt ${run.s2.attempts}`);
          log.info(`open session 2 link (attempt ${run.s2.attempts})`);
          await page.goto(run.session2Link, { waitUntil: "domcontentloaded" });
          // Locked until the researcher starts it (also on a retry, if the first attempt never got that far).
          const lockedTitle = tFor(persona.lang)("sb.locked.title");
          await page.waitForSelector("h1", { timeout: 30_000 });
          if ((await page.locator("h1").first().innerText()).trim() === lockedTitle) {
            // The person is on the call with the link open; the researcher then presses "Start Session 2".
            await sleep(rng.uniform(8_000, 40_000));
            const p = adminBusy.then(() => startSession2(admin, run.code));
            adminBusy = p.then(() => undefined).catch(() => undefined);
            const how = await p;
            log.info(`admin: Start Session 2 (${how})`);
            globalLog(`${run.code} admin pressed Start Session 2 (${how})`);
          }
          run.s2.startedAt ??= new Date().toISOString();
          saveState(state);
          const h = new Human(page, persona, new Rng(persona.seed ^ 0x2222).child(`s2-${run.s2.attempts}`));
          h.pace = PACE;
          const res = await runSession2(page, persona, h, log, Date.parse(run.s2.startedAt), (run.s2.tasks ??= []), () => saveState(state));
          run.s2.tasks = res.tasks;
          run.s2.status = "done";
          run.s2.endedAt = new Date().toISOString();
          run.s2.notes.push(JSON.stringify({ ranking: res.ranking, questionnaires: res.questionnaires.map((q) => ({ block: q.block, instrument: q.instrument, s: Math.round(q.ms / 1000) })) }));
          globalLog(`${run.code} Session 2 done in ${((Date.parse(run.s2.endedAt) - Date.parse(run.s2.startedAt)) / 60000).toFixed(1)} min`);
        } catch (e) {
          const msg = (e as Error).message.split("\n")[0]!;
          run.s2.notes.push(`attempt ${run.s2.attempts} failed: ${msg}`);
          log.info("FAILED", { error: msg });
          globalLog(`${run.code} Session 2 attempt ${run.s2.attempts} failed: ${msg}`);
          await page.screenshot({ path: path.join(SCREEN_DIR, `${run.code}-s2-fail-${run.s2.attempts}.png`) }).catch(() => null);
          run.s2.status = "failed";
          await sleep(5000);
        } finally {
          saveState(state);
          await ctx.close().catch(() => null);
        }
      }
    },
  );
  await browser.close();
  const left = state.participants.filter((p) => p.s2.status !== "done").map((p) => p.code);
  globalLog(left.length ? `Session 2 not finished for: ${left.join(", ")}` : "Session 2 finished for everyone");
}

async function doExport() {
  const outDir = opt("out") ?? path.join(WORK_DIR, "out");
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await newBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  await adminLogin(page);
  await page.goto(`${BASE_URL}/admin/export`);
  await page.getByLabel("Include the shopping practice task and its events").check();
  await page.getByLabel("Include simulated participants (left out by default)").check();
  const dl = page.waitForEvent("download", { timeout: 120_000 });
  await page.getByRole("link", { name: "Download ZIP" }).click();
  const d = await dl;
  const file = path.join(outDir, d.suggestedFilename() || "export.zip");
  await d.saveAs(file);
  globalLog(`Export saved: ${file}`);
  await browser.close();
}

async function main() {
  if (phase === "setup") await setup();
  else if (phase === "s1") await sessionOne();
  else if (phase === "freeze") await doFreeze();
  else if (phase === "s2") await sessionTwo();
  else if (phase === "export") await doExport();
  else throw new Error("phase must be setup | s1 | freeze | s2 | export");
}

main().catch((e) => {
  globalLog(`FATAL ${(e as Error).stack ?? e}`);
  process.exit(1);
});
