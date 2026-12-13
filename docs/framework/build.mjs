// Builds the framework figures: framework.svg/.png, conceptual_model.svg/.png and framework_slide.png.
// Run from the repository root:  node docs/framework/build.mjs
// Every label is checked against the code (src/config/uiSpace.ts, src/config/study.ts, src/config/planEngine.ts,
// src/lib/planEngine/, analysis/config.yaml, analysis/PREREG_DRAFT.md). Edit the text here and re-run.
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = dirname(fileURLToPath(import.meta.url));
const FONT = "'Segoe UI', 'Helvetica Neue', Arial, sans-serif";
const C = { accent: "#1d5fa6", tint: "#edf3fa", ink: "#1c2430", grey: "#5b6573", line: "#cfd7e1", white: "#ffffff" };

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Multi-line text: lines is an array of strings; returns a <text> with one <tspan> per line. */
function text(x, y, lines, { size = 16, weight = 400, fill = C.ink, lh = 1.35, anchor = "start", spacing = 0 } = {}) {
  const arr = Array.isArray(lines) ? lines : [lines];
  const spans = arr.map((l, i) => `<tspan x="${x}" dy="${i === 0 ? 0 : size * lh}">${esc(l)}</tspan>`).join("");
  const ls = spacing ? ` letter-spacing="${spacing}"` : "";
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${ls}>${spans}</text>`;
}

const svgOpen = (w, h) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
  `<defs><marker id="arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">` +
  `<path d="M0,0 L10,5 L0,10 z" fill="${C.accent}"/></marker></defs>` +
  `<rect width="${w}" height="${h}" fill="${C.white}"/>`;

const arrow = (x1, y1, x2, y2, w = 3) =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${C.accent}" stroke-width="${w}" marker-end="url(#arrow)"/>`;

/** A curly-free bracket under a span of boxes: a thin accent line with short end ticks. */
const bracket = (x1, x2, y) =>
  `<path d="M${x1},${y - 10} L${x1},${y} L${x2},${y} L${x2},${y - 10}" fill="none" stroke="${C.accent}" stroke-width="2"/>`;

// ---------------------------------------------------------------------------------------------------------------------
// 1. Main framework figure (16:9)
// ---------------------------------------------------------------------------------------------------------------------
const STAGES = [
  {
    title: ["Adaptation", "design"],
    when: "Before the study",
    table: [
      ["Text size", "Legibility"],
      ["Target size", "Fitts's law"],
      ["Button style", "Affordance"],
      ["Icon labels", "Recognition, not recall"],
      ["Contrast", "Perceptibility"],
      ["Layout", "Information density"],
      ["Guidance", "Help in context (hints)"],
    ],
    bullets: [["432 interface versions", "(3 × 2 × 3 × 2 × 2 × 3 × 2)"], ["Base: first level of each", "setting (the standard shop)"]],
    output: ["432 configs · 32 clip targets"],
  },
  {
    title: ["Preference", "elicitation"],
    when: "Session 1",
    bullets: [
      ["4-s clips: the base shop", "changes into a target", "(32 targets, 2–4 changes)"],
      ["Pick the preferred clip:", "70 main pairs + 10", "side-swapped repeats"],
      ["Both clips show the same", "product category (6 scenes)"],
      ["English or Urdu (Urdu", "right to left)"],
    ],
    output: ["80 choices per person"],
  },
  {
    title: ["Preference", "learning"],
    when: "Freeze and analysis",
    bullets: [
      ["Bradley–Terry model:", "10 setting weights, MAP"],
      ["Prior mean = starting point:", "scratch · global · cluster"],
      ["k-means, at most 2 clusters", "of ≥ 4 people; everything", "leave-one-out"],
      ["Ceiling: self-consistency", "on the 10 repeats"],
    ],
    output: ["Preference weights per person"],
  },
  {
    title: ["Adaptation", "generation"],
    when: "Freeze & generate",
    bullets: [
      ["4 conditions: Static ·", "Global · Cluster + 5 ·", "Full personal"],
      ["Best interface with 2–4", "changed settings"],
      ["Value-iteration agent,", "checked by brute force"],
      ["One change, applied 8 s", "into each task"],
    ],
    output: ["4 frozen plans per person"],
  },
  {
    title: ["Evaluation", ""],
    when: "Session 2 and analysis",
    bullets: [
      ["4 grocery tasks, order by", "balanced Latin squares"],
      ["SUS and SEQ after each", "task; task time and", "success; final ranking"],
      ["Mixed-effects models", "(Holm), TOST at ±5 SUS,", "Friedman test"],
    ],
    output: ["Usability per condition"],
  },
];

function stageBox(s, i, x, y, w, h) {
  let out = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${C.white}" stroke="${C.line}" stroke-width="1.5"/>`;
  out += `<rect x="${x}" y="${y}" width="${w}" height="6" rx="3" fill="${C.accent}"/>`;
  out += `<circle cx="${x + 34}" cy="${y + 46}" r="19" fill="${C.accent}"/>`;
  out += text(x + 34, y + 53, String(i + 1), { size: 20, weight: 700, fill: C.white, anchor: "middle" });
  const titleLines = s.title.filter(Boolean);
  out += text(x + 64, titleLines.length === 2 ? y + 40 : y + 53, titleLines, { size: 21, weight: 700, lh: 1.2 });
  out += text(x + 24, y + 98, s.when.toUpperCase(), { size: 12.5, weight: 600, fill: C.accent, spacing: 0.8 });
  out += `<line x1="${x + 24}" y1="${y + 112}" x2="${x + w - 24}" y2="${y + 112}" stroke="${C.line}" stroke-width="1"/>`;
  let cy = y + 140;
  if (s.table) {
    for (const [setting, principle] of s.table) {
      out += text(x + 24, cy, setting, { size: 15, weight: 600 });
      out += text(x + 122, cy, principle, { size: 15, fill: C.grey });
      cy += 25;
    }
    cy += 10;
    out += text(x + 24, cy, "↓", { size: 17, weight: 700, fill: C.accent });
    cy += 26;
  }
  for (const b of s.bullets) {
    out += `<circle cx="${x + 29}" cy="${cy - 5}" r="3.5" fill="${C.accent}"/>`;
    out += text(x + 42, cy, b, { size: 16.5, lh: 1.38 });
    cy += b.length * 16.5 * 1.38 + 14;
  }
  const fy = y + h - 60;
  out += `<rect x="${x + 14}" y="${fy}" width="${w - 28}" height="46" rx="8" fill="${C.tint}"/>`;
  out += text(x + 26, fy + 18, "OUTPUT", { size: 11, weight: 600, fill: C.accent, spacing: 0.8 });
  out += text(x + 26, fy + 37, s.output, { size: 16, weight: 600 });
  return out;
}

function frameworkSvg() {
  const W = 1600, H = 900, M = 30, GAP = 30;
  const bw = (W - 2 * M - 4 * GAP) / 5, by = 118, bh = 548;
  const xs = STAGES.map((_, i) => M + i * (bw + GAP));
  let s = svgOpen(W, H);
  s += text(M, 52, "A framework for preference-driven interface adaptation", { size: 30, weight: 700 });
  s += text(M, 84, "Five stages, as built in the study platform and the analysis pipeline", { size: 17, fill: C.grey });
  STAGES.forEach((st, i) => (s += stageBox(st, i, xs[i], by, bw, bh)));
  for (let i = 0; i < 4; i++) s += arrow(xs[i] + bw + 3, by + bh / 2, xs[i + 1] - 4, by + bh / 2);

  // Research questions under the stages they answer.
  const ry = by + bh + 36;
  s += text(xs[0] + bw / 2, ry + 26, ["Design basis", "(no research question)"], { size: 14, fill: C.grey, anchor: "middle" });
  s += bracket(xs[1] + 6, xs[2] + bw - 6, ry);
  const rq = [
    ["RQ1", "How many comparisons does a personal model need?"],
    ["RQ2", "Does a global or cluster starting point help?"],
    ["RQ3", "Clusters from choices or from questionnaire answers?"],
  ];
  rq.forEach(([k, q], j) => {
    s += text(xs[1] + 14, ry + 30 + j * 27, k, { size: 17, weight: 700, fill: C.accent });
    s += text(xs[1] + 64, ry + 30 + j * 27, q, { size: 17 });
  });
  s += bracket(xs[3] + 6, xs[4] + bw - 6, ry);
  s += text(xs[3] + 14, ry + 30, "RQ4", { size: 17, weight: 700, fill: C.accent });
  s += text(xs[3] + 64, ry + 30, ["Are adapted interfaces more usable than static (H4a),", "and is Cluster + 5 as usable as Full personal (H4b)?"], { size: 17, lh: 1.59 });
  s += text(W / 2, H - 40, "Stage 3 runs twice: in Freeze & generate (TypeScript) for the Session 2 plans, and in the analysis pipeline (Python/R) for RQ1–RQ3; a parity test checks that both agree.", { size: 13, fill: C.grey, anchor: "middle" });
  return s + "</svg>";
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. Conceptual model
// ---------------------------------------------------------------------------------------------------------------------
function box(x, y, w, h, title, lines, tag) {
  let out = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${C.white}" stroke="${C.line}" stroke-width="1.5"/>`;
  out += `<rect x="${x}" y="${y}" width="6" height="${h}" rx="3" fill="${C.accent}"/>`;
  out += text(x + 26, y + 36, title, { size: 20, weight: 700 });
  let cy = y + 66;
  for (const l of lines) {
    out += text(x + 26, cy, l, { size: 16, fill: C.ink, lh: 1.4 });
    cy += (Array.isArray(l) ? l.length : 1) * 16 * 1.4 + 6;
  }
  if (tag) out += text(x + w - 18, y + 34, tag, { size: 12, weight: 600, fill: C.accent, anchor: "end", spacing: 0.6 });
  return out;
}

function pill(cx, cy, label, detail) {
  const w = 410, h = 50;
  let out = `<rect x="${cx - w / 2}" y="${cy - h / 2}" width="${w}" height="${h}" rx="25" fill="${C.white}" stroke="${C.accent}" stroke-width="1.5"/>`;
  out += text(cx - w / 2 + 22, cy + 6, label, { size: 17, weight: 700, fill: C.accent });
  out += text(cx - w / 2 + 78, cy + 6, detail, { size: 15 });
  return out;
}

function conceptualSvg() {
  const W = 1600, H = 900;
  const L = 50, LW = 470, R = 1080, RW = 470;
  let s = svgOpen(W, H);
  s += text(L, 52, "Conceptual model", { size: 30, weight: 700 });
  s += text(L, 80, "What the study varied, what it measured, and what it held constant", { size: 17, fill: C.grey });
  s += `<rect x="30" y="112" width="${W - 60}" height="328" rx="16" fill="${C.tint}"/>`;
  s += `<rect x="30" y="452" width="${W - 60}" height="200" rx="16" fill="${C.tint}"/>`;
  s += text(W / 2, 140, "SESSION 1 DATA · RQ1–RQ3", { size: 12.5, weight: 600, fill: C.accent, anchor: "middle", spacing: 1 });
  s += text(W / 2, 480, "SESSION 2 DATA · RQ4", { size: 12.5, weight: 600, fill: C.accent, anchor: "middle", spacing: 1 });
  s += text(L, 106, "WHAT WE VARIED", { size: 13, weight: 700, fill: C.grey, spacing: 1 });
  s += text(R, 106, "WHAT WE MEASURED", { size: 13, weight: 700, fill: C.grey, spacing: 1 });

  // Independent variables
  s += box(L, 152, LW, 128, "Amount of personal feedback", [["k = 0, 5, 10, 20, 30 or 50 of the person's", "own comparisons used for training"]]);
  s += box(L, 296, LW, 128, "Starting point (prior mean)", [["scratch · global · cluster by choices ·", "cluster by questionnaire"]]);
  s += box(L, 492, LW, 144, "Adaptation source", [["none (Static) · Global · Cluster + 5 ·", "Full personal: one condition per task,", "every participant gets all four"]]);
  // Dependent variables
  s += box(R, 160, RW, 268, "Preference prediction", [
    ["Held-out accuracy: share of 20 test", "choices predicted correctly"],
    ["k90: comparisons needed to reach 90%", "of the person's self-consistency"],
  ], "RQ1–RQ3");
  s += box(R, 492, RW, 144, "Usability in use", [["SUS (primary) · SEQ · task time ·", "task success", "Final ranking of the 4 interfaces (no hypothesis)"]], "RQ4");

  // Paths with hypotheses: each arrow runs straight through its hypothesis label.
  const midX = (L + LW + R) / 2;
  const path = (y, label, detail) => arrow(L + LW + 4, y, R - 6, y, 2.5) + pill(midX, y, label, detail);
  s += path(216, "H1", "a personal model needs ≤ 50 (scratch)");
  s += path(340, "H2", "cluster start + few ≈ scratch + many");
  s += path(398, "H3", "choice clusters beat questionnaire ones");
  s += path(534, "H4a", "each adaptive condition > Static (SUS)");
  s += path(598, "H4b", "Cluster + 5 ≈ Full personal (±5 SUS)");

  // Controls
  const cy0 = 676;
  s += text(L, cy0 + 22, "WHAT WE CONTROLLED FOR", { size: 13, weight: 700, fill: C.grey, spacing: 1 });
  const chips = [
    ["Order and task", ["4 × 4 balanced Latin squares;", "position and task in the models"]],
    ["Study language", ["English or Urdu; a covariate", "in the RQ4 models"]],
    ["Self-consistency ceiling", ["accuracy judged against each", "person's own test–retest agreement"]],
    ["Clip side and scene", ["left-side bias term; scenes", "balanced, same scene per trial"]],
    ["Leave-one-out", ["no one is part of their own", "global or cluster prior"]],
  ];
  const cw = (W - 100 - 4 * 16) / 5;
  chips.forEach(([t, d], i) => {
    const x = L + i * (cw + 16), y = cy0 + 40;
    s += `<rect x="${x}" y="${y}" width="${cw}" height="120" rx="12" fill="${C.white}" stroke="${C.line}" stroke-width="1.5"/>`;
    s += text(x + 18, y + 32, t, { size: 16.5, weight: 700 });
    s += text(x + 18, y + 62, d, { size: 14.5, fill: C.grey, lh: 1.4 });
  });
  return s + "</svg>";
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. One-slide version (1920 × 1080)
// ---------------------------------------------------------------------------------------------------------------------
const SLIDE = [
  { title: "Design", lines: ["7 HCI principles", "→ 7 settings", "432 interfaces"] },
  { title: "Elicit", lines: ["Compare 4-s clips", "70 pairs + 10 repeats"] },
  { title: "Learn", lines: ["Bradley–Terry model", "Start: scratch,", "global or cluster"] },
  { title: "Generate", lines: ["Freeze & generate", "4 conditions", "2–4 changes"] },
  { title: "Evaluate", lines: ["4 shopping tasks", "SUS · SEQ · time", "Ranking"] },
];

function slideSvg() {
  const W = 1920, H = 1080, M = 60, GAP = 44;
  const bw = (W - 2 * M - 4 * GAP) / 5, by = 220, bh = 480;
  const xs = SLIDE.map((_, i) => M + i * (bw + GAP));
  let s = svgOpen(W, H);
  s += text(M, 100, "Our framework", { size: 60, weight: 700 });
  s += text(M, 158, "From HCI principles to adaptive interfaces, tested in use", { size: 30, fill: C.grey });
  SLIDE.forEach((st, i) => {
    const x = xs[i];
    s += `<rect x="${x}" y="${by}" width="${bw}" height="${bh}" rx="20" fill="${C.white}" stroke="${C.line}" stroke-width="2"/>`;
    s += `<rect x="${x}" y="${by}" width="${bw}" height="9" rx="4" fill="${C.accent}"/>`;
    s += `<circle cx="${x + bw / 2}" cy="${by + 88}" r="40" fill="${C.accent}"/>`;
    s += text(x + bw / 2, by + 103, String(i + 1), { size: 42, weight: 700, fill: C.white, anchor: "middle" });
    s += text(x + bw / 2, by + 196, st.title, { size: 44, weight: 700, anchor: "middle" });
    s += text(x + bw / 2, by + 272, st.lines, { size: 31, fill: C.grey, anchor: "middle", lh: 1.45 });
  });
  for (let i = 0; i < 4; i++) s += arrow(xs[i] + bw + 5, by + bh / 2, xs[i + 1] - 6, by + bh / 2, 5);
  const ry = by + bh + 56;
  s += bracket(xs[1] + 8, xs[2] + bw - 8, ry);
  s += text((xs[1] + xs[2] + bw) / 2, ry + 52, "RQ1–RQ3", { size: 36, weight: 700, fill: C.accent, anchor: "middle" });
  s += text((xs[1] + xs[2] + bw) / 2, ry + 100, ["How much feedback?", "Which starting point?"], { size: 32, anchor: "middle", lh: 1.4 });
  s += bracket(xs[3] + 8, xs[4] + bw - 8, ry);
  s += text((xs[3] + xs[4] + bw) / 2, ry + 52, "RQ4", { size: 36, weight: 700, fill: C.accent, anchor: "middle" });
  s += text((xs[3] + xs[4] + bw) / 2, ry + 100, ["Are adapted interfaces", "more usable in use?"], { size: 32, anchor: "middle", lh: 1.4 });
  return s + "</svg>";
}

// ---------------------------------------------------------------------------------------------------------------------
async function render(browser, svg, file, w, h, scale) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
  await page.setContent(`<!doctype html><html><body style="margin:0">${svg}</body></html>`);
  await page.screenshot({ path: join(OUT, file), clip: { x: 0, y: 0, width: w, height: h } });
  await page.close();
}

const framework = frameworkSvg();
const conceptual = conceptualSvg();
const slide = slideSvg();
writeFileSync(join(OUT, "framework.svg"), framework);
writeFileSync(join(OUT, "conceptual_model.svg"), conceptual);
const browser = await chromium.launch();
await render(browser, framework, "framework.png", 1600, 900, 2);
await render(browser, conceptual, "conceptual_model.png", 1600, 900, 2);
await render(browser, slide, "framework_slide.png", 1920, 1080, 1);
await browser.close();
console.log("Wrote framework.svg/.png, conceptual_model.svg/.png, framework_slide.png to", OUT);
