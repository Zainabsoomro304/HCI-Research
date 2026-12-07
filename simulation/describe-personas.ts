/** Prints a summary of simulation/personas.json (design check; reads no study data). */
import fs from "node:fs";
import { bestLevels, SETTING_KEYS } from "./lib/prefs";
import type { Persona } from "./personas";

const { personas } = JSON.parse(fs.readFileSync("simulation/personas.json", "utf8")) as { personas: Persona[] };
const items: Record<string, string> = { textSize: "prefTextSize", targetSize: "prefTargetSize", buttonStyle: "prefButtonStyle", iconLabels: "prefIconLabels", contrast: "prefContrast", layout: "prefLayout", guidance: "prefGuidance" };
let agree = 0, total = 0, noPref = 0;
for (const p of personas) {
  const best = bestLevels(p.truth.weights);
  for (const k of SETTING_KEYS) {
    const a = p.selfRated[items[k]!]!;
    total++;
    if (a === "noPreference") noPref++;
    else if (a === best[k].level) agree++;
  }
}
const row = (p: Persona) => [p.id, p.lang, p.background.age, p.background.gender, p.background.techConfidence, p.truth.group, p.quality, p.truth.strongOn.join("+") || "-", p.truth.contrarian ?? "-", p.timing.thinkMedianMs, p.timing.taskMedianMin.toFixed(1), p.questionnaire.style, p.questionnaire.acquiescence ? "acq" : "", p.longPause ? `pause S${p.longPause.session}` : "", p.exploration.detailProb === 0 ? "no-details" : "", p.exploration.cartCheckProb > 0.8 ? "cart-checker" : ""].join("\t");
console.log(personas.map(row).join("\n"));
console.log(`ages ${personas.map((p) => p.background.age).sort((a, b) => a - b).join(",")}`);
console.log(`lang en ${personas.filter((p) => p.lang === "en").length} ur ${personas.filter((p) => p.lang === "ur").length}; tech ${personas.map((p) => p.background.techConfidence).sort().join(",")}`);
console.log(`self-rated: agreement with true best level ${(agree / total).toFixed(2)} of all answers, ${(agree / (total - noPref)).toFixed(2)} of answers with a preference; noPreference ${(noPref / total).toFixed(2)}`);
