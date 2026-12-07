/**
 * Generates simulation/personas.json (git-ignored): 16 simulated older adults with fixed true preferences and behaviour
 * traits. Run once, before any session:  npx tsx simulation/personas.ts
 *
 * The design and the seed are fixed here. The only tuning is a single choice-noise scale, solved analytically against
 * the platform's own trial schedules so that expected self-consistency lands in the planned 70-95% band. It runs
 * before any simulated session and never looks at study results.
 */
import fs from "node:fs";
import path from "node:path";
import rawClips from "@data/clips.json";
import { COMPARISON_DESIGN } from "@/config/study";
import { CLIP_SCENES } from "@/config/shop";
import { generateSchedule } from "@/lib/schedule";
import { FEATURES, SETTING_KEYS, SETTINGS, bestLevels, utility, type Setting } from "./lib/prefs";
import { Rng, clamp, sigmoid } from "./lib/rng";

export const PERSONA_SEED = 20261207;
const N = 16;
const N_UR = 5;

export type Group = "readability" | "compact" | "between" | "none";
export type Quality = "careful" | "rushed" | "typical";

export interface Persona {
  id: string;
  lang: "en" | "ur";
  seed: number;
  background: {
    age: number;
    gender: "woman" | "man" | "preferNot";
    occupation: "employed" | "selfEmployed" | "homemaker" | "retired" | "notWorking" | "other";
    csOrIt: "yes" | "no";
    techConfidence: number;
    smartphoneUse: "never" | "monthly" | "weekly" | "daily";
    computerUse: "never" | "monthly" | "weekly" | "daily";
    shoppingFrequency: "never" | "lessThanMonthly" | "monthly" | "weekly";
    groceriesOnline: "yes" | "no";
    readingGlasses: "yes" | "no" | "sometimes";
    readingLanguage: "urdu" | "english" | "both" | "other";
  };
  /** Self-rated preference answers (questionnaire), level or "noPreference". */
  selfRated: Record<string, string>;
  selfRatedStyle: "accurate" | "overstate" | "understate";
  truth: {
    group: Group;
    membership: { readability: number; compact: number };
    /** True weights on FEATURES (logit units, before the person's decisiveness). */
    weights: number[];
    /** Busyness curvature: utility += kappa * (changed - 3)^2. */
    kappa: number;
    /** Pull towards whatever is on the left of the screen, in logits. */
    sideBias: number;
    /** Multiplies the utility difference in each choice (higher = more consistent). */
    decisiveness: number;
    /** Share of choices made at random. */
    lapse: number;
    /** From this main trial on, decisiveness and thinking time shrink. Null = no fatigue. */
    fatigue: { fromTrial: number; decisivenessMult: number; thinkMult: number } | null;
    strongOn: string[];
    contrarian: string | null;
  };
  quality: Quality;
  timing: {
    readingWpm: number;
    thinkMedianMs: number;
    thinkLogSd: number;
    fastResponseProb: number;
    breakMedianS: number;
    /** Session 2: median minutes per shopping task before practice and interface effects. */
    taskMedianMin: number;
  };
  mouse: { speedPxPerS: number; overshootProb: number; jitterPx: number };
  keyboardShortcutProb: number;
  replayBase: number;
  exploration: { searchProb: number; detailProb: number; browseOtherProb: number; cartCheckProb: number; candidatesSeen: [number, number] };
  errors: { wrongItemProb: number; typoProb: number; quantitySlipProb: number; forgetItemProb: number; overBudgetTolerance: number };
  shopping: { priceSensitivity: number; ratingWeight: number };
  questionnaire: { style: "extreme" | "midpoint" | "typical"; scale: number; intercept: number; acquiescence: number; noiseSd: number };
  /** A longer interruption ("phone call"), at most about 2 minutes. */
  longPause: { session: 1 | 2; atFraction: number; seconds: number } | null;
  viewport: { width: number; height: number };
}

const F = (name: string) => FEATURES.indexOf(name);

/** Layer 1: the shared population tendency (logit units per feature). */
const POPULATION: Record<string, number> = {
  "textSize.large": 0.55,
  "textSize.xlarge": 0.8,
  "targetSize.large": 0.15,
  "buttonStyle.outlined": 0.0,
  "buttonStyle.raised": 0.1,
  "iconLabels.iconText": 0.35,
  "contrast.high": 0.55,
  "layout.grid2": 0.05,
  "layout.list": -0.05,
  "guidance.hints": 0.05,
};
/** How much people differ on each feature before groups (the "not everyone, by varying amounts" part). */
const POPULATION_SD: Record<string, number> = {
  "textSize.large": 0.35,
  "textSize.xlarge": 0.45,
  "targetSize.large": 0.3,
  "buttonStyle.outlined": 0.3,
  "buttonStyle.raised": 0.3,
  "iconLabels.iconText": 0.3,
  "contrast.high": 0.4,
  "layout.grid2": 0.3,
  "layout.list": 0.35,
  "guidance.hints": 0.35,
};
/** Layer 2: loose group tendencies, added in proportion to membership. */
const GROUPS: Record<"readability" | "compact", Record<string, number>> = {
  readability: {
    "textSize.large": 0.2,
    "textSize.xlarge": 0.55,
    "targetSize.large": 0.3,
    "buttonStyle.raised": 0.35,
    "contrast.high": 0.4,
    "layout.list": 0.5,
    "guidance.hints": 0.45,
  },
  compact: {
    "textSize.large": -0.25,
    "textSize.xlarge": -0.65,
    "targetSize.large": -0.1,
    "layout.grid2": 0.35,
    "layout.list": -0.5,
    "guidance.hints": -0.5,
    "iconLabels.iconText": -0.1,
  },
};

function makePersona(i: number, lang: "en" | "ur", group: Group, quality: Quality, rng: Rng): Persona {
  const r = rng.child(`persona-${i}`);
  // ---- background ----
  // Ages 42-74, most in their 50s and 60s.
  const age = Math.round(clamp(r.weighted([r.uniform(42, 50), r.uniform(50, 60), r.uniform(60, 68), r.uniform(68, 74)], [2, 5, 5, 2]), 42, 74));
  const techConfidence = Math.round(clamp(r.normal(4.2 - 0.03 * (age - 58), 1.2), 1, 7));
  const gender = r.weighted(["woman", "man", "preferNot"] as const, [0.49, 0.47, 0.04]);
  const occupation =
    age >= 63
      ? r.weighted(["retired", "homemaker", "selfEmployed", "employed"] as const, [6, gender === "woman" ? 3 : 0.5, 1, 1])
      : r.weighted(["employed", "selfEmployed", "homemaker", "notWorking", "retired", "other"] as const, [5, 2, gender === "woman" ? 4 : 0.3, 1, age > 58 ? 1.5 : 0.2, 0.3]);
  const csOrIt: "yes" | "no" = techConfidence >= 6 && r.chance(0.35) ? "yes" : "no";
  const freq = (score: number) => (score > 1.2 ? "daily" : score > 0.3 ? "weekly" : score > -0.6 ? "monthly" : "never");
  const smartphoneUse = freq(1.6 + 0.35 * (techConfidence - 4) + r.normal(0, 0.6)) as Persona["background"]["smartphoneUse"];
  const computerUse = freq(0.2 + 0.55 * (techConfidence - 4) + r.normal(0, 0.7)) as Persona["background"]["computerUse"];
  const shoppingFrequency = r.weighted(["never", "lessThanMonthly", "monthly", "weekly"] as const, [techConfidence <= 2 ? 3 : 1, 3, 3, techConfidence >= 5 ? 2 : 1]);
  const groceriesOnline: "yes" | "no" = r.chance(sigmoid(-0.4 + 0.55 * (techConfidence - 4) - 0.02 * (age - 58))) ? "yes" : "no";
  const readingGlasses = r.weighted(["yes", "sometimes", "no"] as const, [age >= 55 ? 6 : 3, 2, age >= 55 ? 1.5 : 3]);
  const readingLanguage = lang === "ur" ? r.weighted(["urdu", "both"] as const, [3, 2]) : r.weighted(["both", "english", "urdu"] as const, [5, 2, 0.4]);

  // ---- true preferences ----
  const membership =
    group === "readability"
      ? { readability: r.uniform(0.65, 1.1), compact: 0 }
      : group === "compact"
        ? { readability: 0, compact: r.uniform(0.65, 1.1) }
        : group === "between"
          ? { readability: r.uniform(0.35, 0.6), compact: r.uniform(0.35, 0.6) }
          : { readability: 0, compact: 0 };
  const w = FEATURES.map((f) => {
    let v = POPULATION[f]! + r.normal(0, POPULATION_SD[f]!);
    v += membership.readability * (GROUPS.readability[f] ?? 0) + membership.compact * (GROUPS.compact[f] ?? 0);
    // Layer 3, individual variation: as large as the group differences on the weak settings.
    v += r.normal(0, 0.25);
    return v;
  });
  // Mild age and confidence effects, with plenty of exceptions (the noise above dominates).
  w[F("textSize.xlarge")]! += 0.012 * (age - 58) + 0.06 * (4 - techConfidence);
  w[F("guidance.hints")]! += 0.01 * (age - 58) + 0.08 * (4 - techConfidence);
  w[F("targetSize.large")]! += 0.05 * (4 - techConfidence);
  let strongOn: string[] = [];
  let contrarian: string | null = null;
  return {
    id: `persona-${String(i + 1).padStart(2, "0")}`,
    lang,
    seed: r.int(1, 2 ** 31 - 2),
    background: { age, gender, occupation, csOrIt, techConfidence, smartphoneUse, computerUse, shoppingFrequency, groceriesOnline, readingGlasses, readingLanguage },
    selfRated: {},
    selfRatedStyle: "accurate",
    truth: {
      group,
      membership,
      weights: w,
      kappa: r.normal(-0.12, 0.08),
      sideBias: r.normal(0.06, 0.08),
      decisiveness: 1,
      lapse: quality === "rushed" ? r.uniform(0.07, 0.12) : quality === "careful" ? r.uniform(0.0, 0.015) : r.uniform(0.01, 0.05),
      fatigue: null,
      strongOn,
      contrarian,
    },
    quality,
    timing: {
      readingWpm: 0,
      thinkMedianMs: 0,
      thinkLogSd: 0,
      fastResponseProb: 0,
      breakMedianS: 0,
      taskMedianMin: 0,
    },
    mouse: { speedPxPerS: 0, overshootProb: 0, jitterPx: 0 },
    keyboardShortcutProb: 0,
    replayBase: 0,
    exploration: { searchProb: 0, detailProb: 0, browseOtherProb: 0, cartCheckProb: 0, candidatesSeen: [2, 3] },
    errors: { wrongItemProb: 0, typoProb: 0, quantitySlipProb: 0, forgetItemProb: 0, overBudgetTolerance: 0 },
    shopping: { priceSensitivity: 0, ratingWeight: 0 },
    questionnaire: { style: "typical", scale: 1, intercept: 0, acquiescence: 0, noiseSd: 0.5 },
    longPause: null,
    viewport: { width: 1366, height: 768 },
  };
}

function addBehaviour(p: Persona, r: Rng) {
  const { age, techConfidence } = p.background;
  const slow = Math.exp(0.012 * (age - 58) - 0.08 * (techConfidence - 4)); // older and less confident: slower
  const q = p.quality;
  p.timing.readingWpm = Math.round(clamp(r.logNormal(190 / slow, 0.18) * (q === "rushed" ? 1.5 : q === "careful" ? 0.85 : 1), 90, 380));
  p.timing.thinkMedianMs = Math.round(clamp(r.logNormal(3100 * slow, 0.18) * (q === "rushed" ? 0.5 : q === "careful" ? 1.3 : 1), 1100, 6500));
  p.timing.thinkLogSd = r.uniform(0.3, 0.45);
  p.timing.fastResponseProb = q === "rushed" ? r.uniform(0.06, 0.12) : r.uniform(0, 0.01);
  p.timing.breakMedianS = Math.round(clamp(r.logNormal(45, 0.5), 15, 150));
  p.timing.taskMedianMin = clamp(r.logNormal(4.4 * Math.sqrt(slow), 0.12) * (q === "rushed" ? 0.8 : q === "careful" ? 1.12 : 1), 3.3, 6.5);
  p.mouse.speedPxPerS = Math.round(clamp(r.logNormal(700 / slow, 0.25), 300, 1400));
  p.mouse.overshootProb = clamp(r.uniform(0.08, 0.35) * slow, 0.05, 0.5);
  p.mouse.jitterPx = r.uniform(1, 4) * slow;
  p.keyboardShortcutProb = r.weighted([0, r.uniform(0.05, 0.15), r.uniform(0.2, 0.35)], [5, 3, 2]);
  p.replayBase = clamp(r.uniform(0.01, 0.05) * (q === "careful" ? 1.6 : q === "rushed" ? 0.3 : 1), 0, 0.08);
  p.exploration.searchProb = clamp(r.uniform(0.0, 0.6) + 0.06 * (techConfidence - 4), 0, 0.75);
  p.exploration.detailProb = clamp(r.uniform(0.05, 0.35), 0, 0.4);
  p.exploration.browseOtherProb = r.uniform(0.04, 0.2);
  p.exploration.cartCheckProb = r.uniform(0.05, 0.25);
  p.exploration.candidatesSeen = q === "rushed" ? [1, 2] : q === "careful" ? [3, 4] : [2, 3];
  p.errors.wrongItemProb = clamp(r.uniform(0.01, 0.05) * slow * (q === "rushed" ? 1.8 : q === "careful" ? 0.5 : 1), 0, 0.1);
  p.errors.typoProb = clamp(r.uniform(0.05, 0.2) * slow, 0, 0.3);
  p.errors.quantitySlipProb = r.uniform(0.01, 0.05);
  p.errors.forgetItemProb = q === "rushed" ? r.uniform(0.02, 0.05) : r.uniform(0.0, 0.015);
  p.errors.overBudgetTolerance = r.uniform(0, 0.04);
  p.shopping.priceSensitivity = r.uniform(0.3, 1.3);
  p.shopping.ratingWeight = r.uniform(0.0, 0.8);
  const style = r.weighted(["extreme", "midpoint", "typical"] as const, [3, 4, 9]);
  p.questionnaire = {
    style,
    scale: style === "extreme" ? r.uniform(1.5, 2.0) : style === "midpoint" ? r.uniform(0.4, 0.6) : r.uniform(0.8, 1.2),
    intercept: r.normal(0.2, 0.35),
    acquiescence: 0,
    noiseSd: r.uniform(0.35, 0.6),
  };
  p.viewport = r.pick([
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1536, height: 864 },
    { width: 1280, height: 800 },
    { width: 1600, height: 900 },
  ]);
}

/** Self-rated answers: partly true, with over- and under-stating and frequent "no preference". */
function selfRate(p: Persona, r: Rng) {
  const best = bestLevels(p.truth.weights);
  const accuracy = r.uniform(0.58, 0.8);
  p.selfRatedStyle = r.weighted(["accurate", "overstate", "understate"] as const, [6, 2, 2]);
  const items: Record<Setting, string> = {
    textSize: "prefTextSize",
    targetSize: "prefTargetSize",
    buttonStyle: "prefButtonStyle",
    iconLabels: "prefIconLabels",
    contrast: "prefContrast",
    layout: "prefLayout",
    guidance: "prefGuidance",
  };
  for (const k of SETTING_KEYS) {
    const { level, margin } = best[k];
    const options = SETTINGS[k] as readonly string[];
    const weak = margin < 0.25;
    let answer: string;
    if (r.chance(weak ? 0.38 : 0.12) || (p.selfRatedStyle === "understate" && r.chance(0.2))) answer = "noPreference";
    else if (r.chance(accuracy)) answer = level;
    else answer = r.pick(options.filter((o) => o !== level));
    if (p.selfRatedStyle === "overstate" && answer !== "noPreference" && answer !== options[0] && r.chance(0.6)) answer = options[options.length - 1]!;
    if (p.selfRatedStyle === "understate" && answer !== "noPreference" && r.chance(0.35)) answer = options[0]!;
    p.selfRated[items[k]] = answer;
  }
}

/** Expected repeat agreement for one person on one schedule, at choice scale `scale`. */
function expectedConsistency(p: Persona, scale: number, schedules: ReturnType<typeof generateSchedule>[]): number {
  const t = p.truth;
  const lapse = t.lapse;
  let sum = 0;
  let n = 0;
  for (const schedule of schedules) {
    const bySeq = new Map(schedule.map((s) => [s.seq, s]));
    for (const rep of schedule.filter((s) => s.isRepeat && s.repeatOfSeq !== null)) {
      const orig = bySeq.get(rep.repeatOfSeq!)!;
      const beta = scale * t.decisiveness;
      const pLeft = (a: string, b: string) => (1 - lapse) * sigmoid(beta * (utility(t.weights, t.kappa, a) - utility(t.weights, t.kappa, b)) + t.sideBias) + lapse / 2;
      const pOrigX = pLeft(orig.left, orig.right); // X = the original's left clip
      const pRepX = 1 - pLeft(rep.left, rep.right); // in the repeat, X is on the right
      sum += pOrigX * pRepX + (1 - pOrigX) * (1 - pRepX);
      n++;
    }
  }
  return sum / n;
}

export function generatePersonas(): { personas: Persona[]; design: Record<string, unknown> } {
  const rng = new Rng(PERSONA_SEED);
  // Groups: about 8 "readability and guidance", 5 "compact", 3 who fit neither, with 2 of the 13 sitting between.
  const groups: Group[] = [...Array(7).fill("readability"), ...Array(4).fill("compact"), "between", "between", "none", "none", "none"];
  const qualities: Quality[] = ["careful", "careful", "rushed", "rushed", ...Array(12).fill("typical")];
  const langs: ("en" | "ur")[] = [...Array(N - N_UR).fill("en"), ...Array(N_UR).fill("ur")];
  const g = rng.shuffle(groups);
  const qq = rng.shuffle(qualities);
  const ll = rng.shuffle(langs);
  const personas = Array.from({ length: N }, (_, i) => makePersona(i, ll[i]!, g[i]!, qq[i]!, rng));
  const traits = rng.child("traits");
  // Some people care strongly about one or two settings and little about the rest.
  for (const p of traits.shuffle(personas).slice(0, 4)) {
    const keep = traits.shuffle(FEATURES.filter((f) => Math.abs(p.truth.weights[F(f)]!) > 0.3)).slice(0, traits.int(1, 2));
    p.truth.weights = p.truth.weights.map((v, i) => (keep.includes(FEATURES[i]!) ? v * 1.7 : v * 0.3));
    p.truth.strongOn = keep;
  }
  // One or two contrarians on a single setting.
  const contra = traits.shuffle(personas.filter((p) => p.truth.strongOn.length === 0)).slice(0, 2);
  const flips = ["guidance.hints", "textSize.xlarge"];
  contra.forEach((p, k) => {
    const f = flips[k]!;
    p.truth.weights[F(f)] = -Math.abs(p.truth.weights[F(f)]!) - traits.uniform(0.4, 0.8);
    p.truth.contrarian = f;
  });
  for (const p of personas) {
    const r = traits.child(p.id);
    p.truth.decisiveness = p.quality === "careful" ? r.uniform(1.5, 1.8) : p.quality === "rushed" ? r.uniform(0.55, 0.7) : r.logNormal(1, 0.15);
    p.truth.fatigue = r.chance(0.45) ? { fromTrial: r.int(48, 62), decisivenessMult: r.uniform(0.7, 0.88), thinkMult: r.uniform(0.75, 0.9) } : null;
    addBehaviour(p, r);
    selfRate(p, r);
  }
  // Occasional imperfect sessions.
  const special = traits.shuffle(personas.filter((p) => p.quality === "typical"));
  special[0]!.longPause = { session: 1, atFraction: traits.uniform(0.35, 0.7), seconds: traits.int(70, 115) };
  special[1]!.longPause = { session: 2, atFraction: traits.uniform(0.3, 0.7), seconds: traits.int(70, 115) };
  special[2]!.exploration.detailProb = 0; // skips product details entirely
  special[3]!.exploration.cartCheckProb = 0.85; // checks the basket again and again
  // Acquiescence: two people rate everything fairly high.
  for (const p of traits.shuffle(personas).slice(0, 2)) p.questionnaire.acquiescence = traits.uniform(0.6, 0.9);

  // Calibrate the one choice-noise scale on the platform's own schedules (seeds unrelated to the study's).
  const clips = (rawClips as { clips: { id: string }[]; practiceClips: { id: string }[] }).clips.map((c) => c.id);
  const practice = (rawClips as { practiceClips: { id: string }[] }).practiceClips.map((c) => c.id);
  const schedules = Array.from({ length: 12 }, (_, s) => generateSchedule({ clips, practiceClips: practice, design: COMPARISON_DESIGN, seed: 900001 + s, scenes: CLIP_SCENES }));
  let lo = 0.2;
  let hi = 6;
  const meanAt = (s: number) => personas.reduce((a, p) => a + expectedConsistency(p, s, schedules), 0) / personas.length;
  for (let it = 0; it < 40; it++) {
    const mid = (lo + hi) / 2;
    if (meanAt(mid) < 0.82) lo = mid;
    else hi = mid;
  }
  const scale = (lo + hi) / 2;
  for (const p of personas) p.truth.decisiveness *= scale;
  const expected = personas.map((p) => expectedConsistency(p, 1, schedules));
  return {
    personas,
    design: {
      seed: PERSONA_SEED,
      choiceScale: scale,
      expectedConsistency: Object.fromEntries(personas.map((p, i) => [p.id, Number(expected[i]!.toFixed(3))])),
      features: FEATURES,
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join("simulation", "personas.ts"))) {
  const out = path.resolve("simulation/personas.json");
  if (fs.existsSync(out) && !process.argv.includes("--print")) {
    console.error(`${out} already exists. The personas are fixed once generated; delete it only if no session has run yet.`);
    process.exit(1);
  }
  const result = generatePersonas();
  if (process.argv.includes("--print")) console.log(JSON.stringify(result.design, null, 1));
  else {
    fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), ...result }, null, 1));
    console.log(`Wrote ${out}`);
  }
}
