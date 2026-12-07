/**
 * The interface space as a simulated person experiences it: 10 dummy features over the 7 settings (base level = 0),
 * plus a curvature term for how busy a change is. The same coding as the platform's preference model.
 */
export const SETTINGS = {
  textSize: ["standard", "large", "xlarge"],
  targetSize: ["standard", "large"],
  buttonStyle: ["flat", "outlined", "raised"],
  iconLabels: ["iconOnly", "iconText"],
  contrast: ["standard", "high"],
  layout: ["grid3", "grid2", "list"],
  guidance: ["none", "hints"],
} as const;
export type Setting = keyof typeof SETTINGS;
export const SETTING_KEYS = Object.keys(SETTINGS) as Setting[];

/** Feature names, one per non-base level, in setting order. */
export const FEATURES = SETTING_KEYS.flatMap((k) => SETTINGS[k].slice(1).map((level) => `${k}.${level}`));
export const BASE_CONFIG_ID = SETTING_KEYS.map((k) => SETTINGS[k][0]).join("-");

export function levels(configId: string): Record<Setting, string> {
  const parts = configId.split("-");
  return Object.fromEntries(SETTING_KEYS.map((k, i) => [k, parts[i]!])) as Record<Setting, string>;
}

export function encode(configId: string): number[] {
  const l = levels(configId);
  return FEATURES.map((f) => {
    const [k, level] = f.split(".") as [Setting, string];
    return l[k] === level ? 1 : 0;
  });
}

export function changed(configId: string): number {
  const l = levels(configId);
  return SETTING_KEYS.filter((k) => l[k] !== SETTINGS[k][0]).length;
}

/** A person's true utility of a configuration: weights . features + curvature * (changes - 3)^2. */
export function utility(w: readonly number[], kappa: number, configId: string): number {
  const x = encode(configId);
  let u = 0;
  for (let i = 0; i < x.length; i++) u += w[i]! * x[i]!;
  return u + kappa * (changed(configId) - 3) ** 2;
}

/** Every configuration of the space (432). */
export function allConfigs(): string[] {
  let ids: string[][] = [[]];
  for (const k of SETTING_KEYS) ids = ids.flatMap((prefix) => SETTINGS[k].map((level) => [...prefix, level]));
  return ids.map((p) => p.join("-"));
}

/** Mean and SD of a person's utility over the whole space, to express a config's suitability as a z-score. */
export function utilityScale(w: readonly number[], kappa: number): { mean: number; sd: number } {
  const us = allConfigs().map((c) => utility(w, kappa, c));
  const mean = us.reduce((a, b) => a + b, 0) / us.length;
  const sd = Math.sqrt(us.reduce((a, b) => a + (b - mean) ** 2, 0) / us.length) || 1;
  return { mean, sd };
}

/** The level of each setting the person truly likes best (its weight relative to the base level). */
export function bestLevels(w: readonly number[]): Record<Setting, { level: string; margin: number }> {
  const out = {} as Record<Setting, { level: string; margin: number }>;
  for (const k of SETTING_KEYS) {
    const scores = SETTINGS[k].map((level, i) => (i === 0 ? 0 : w[FEATURES.indexOf(`${k}.${level}`)]!));
    const order = scores.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0]);
    out[k] = { level: SETTINGS[k][order[0]![1]]!, margin: order[0]![0] - order[1]![0] };
  }
  return out;
}
