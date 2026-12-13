/**
 * Plan engine: leave-one-out shared models, the four condition models and their targets, from the Session 1 comparisons.
 * Pure and deterministic: no database and no clock. Ported from analysis/src/hci (loo.py, conditions.py).
 */
import { PLAN_ENGINE } from "@/config/planEngine";
import { CONDITIONS, type Condition } from "@/config/study";
import { createRng } from "../random";
import { restrictedArgmax, solveMdp, topGap, unrestrictedArgmax } from "./agent";
import { kmeans, silhouette } from "./kmeans";
import { BASE_CONFIG_ID, N_FEATURES, comparisons, estimateNuisance, first, fitMap, fitPooled, logLikelihood, take, type Comparisons, type Nuisance } from "./model";

export interface EngineTrial {
  left: string;
  right: string;
  choice: string;
}
export interface EngineParticipant {
  code: string;
  /** Answered main trials in chronological order. */
  trials: EngineTrial[];
}

export interface SharedModels {
  nuisance: Nuisance;
  sigma: number;
  globalW: number[];
  clusterWeights: number[][];
  /** Cluster of each training participant, in sorted code order. */
  clusterLabels: number[];
  clusterCodes: string[];
  silhouette: number | null;
  /** The per-person weights that were clustered (same order as clusterCodes), for the stability check. */
  clusterPoints?: number[][];
}

export interface ParticipantModels {
  code: string;
  /** "loo": built without this person. "pool": they were never in the training data (finished Session 1 after the freeze). */
  basis: "loo" | "pool";
  sigma: number;
  nuisance: Nuisance;
  clusterCount: number;
  assignedCluster: number;
  /** The clustering this person's models were built with (training people in sorted code order). */
  clustering: { codes: string[]; labels: number[] };
  globalW: number[];
  clusterW: number[];
  cluster5W: number[];
  personalW: number[];
  targets: Record<Condition, string>;
  /** The target the 432-config search would pick if not limited to 2-4 changes. */
  unrestrictedPersonalTarget: string;
  agent: { matches: boolean; mismatches: string[]; pathLengths: Record<string, number> };
  flags: {
    identicalTargets: string[];
    agentMismatch: boolean;
    nearTie: string[];
    equalsGlobal: string[];
  };
}

export interface EngineResult {
  pool: SharedModels;
  participants: ParticipantModels[];
  warnings: string[];
}

/** FNV-1a: turns a text key into a seed, the same way in Python and TypeScript. */
export function hashSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function sortedCodes<T>(people: ReadonlyMap<string, T>): string[] {
  return [...people.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Returns (test indices, chronological training pool). */
export function makeSplit(nMain: number, nTest: number, seed: number): { test: number[]; pool: number[] } {
  const order = createRng(seed).shuffle(Array.from({ length: nMain }, (_, i) => i));
  const test = order.slice(0, nTest).sort((a, b) => a - b);
  const held = new Set(test);
  return { test, pool: Array.from({ length: nMain }, (_, i) => i).filter((i) => !held.has(i)) };
}

/** Every cluster has at least PLAN_ENGINE.minClusterSize members. */
export function clustersLargeEnough(labels: readonly number[], k: number): boolean {
  const counts = new Array<number>(k).fill(0);
  for (const l of labels) counts[l]!++;
  return counts.every((c) => c >= PLAN_ENGINE.minClusterSize);
}

/** Highest silhouette among the cluster counts whose clusters all have at least minClusterSize people; else 1 cluster. */
function chooseClusters(points: number[][], useClusters: boolean, seed: number): { labels: number[]; k: number; silhouette: number | null } {
  const fallback = { labels: points.map(() => 0), k: 1, silhouette: null };
  if (!useClusters) return fallback;
  let best: { labels: number[]; k: number; silhouette: number } | null = null;
  for (const k of [...PLAN_ENGINE.clusterCandidates].sort((a, b) => a - b)) {
    if (k * PLAN_ENGINE.minClusterSize > points.length) continue;
    const { labels } = kmeans(points, k, seed, PLAN_ENGINE.kmeansInits);
    if (!clustersLargeEnough(labels, k)) continue;
    const s = silhouette(points, labels);
    if (!best || s > best.silhouette) best = { labels, k, silhouette: s };
  }
  return best ?? fallback;
}

/**
 * Everything a held-out person starts from, built only from the people passed in. A pooled fit depends only on who is
 * in the group, so sigma selection passes a cache (for one fixed nuisance) to reuse it across the sigma grid.
 */
export function buildShared(others: ReadonlyMap<string, Comparisons>, sigma: number, nuisance: Nuisance, useClusters: boolean, seed: number, cache?: Map<string, number[]>): SharedModels {
  const codes = sortedCodes(others);
  const parts = codes.map((c) => others.get(c)!);
  const pooled = (members: readonly string[], data: readonly Comparisons[]) => {
    const key = members.join("|");
    const known = cache?.get(key);
    if (known) return known;
    const w = fitPooled(data, PLAN_ENGINE.sigmaPool, nuisance);
    cache?.set(key, w);
    return w;
  };
  const globalW = pooled(codes, parts);
  const scratch = parts.map((p) => fitMap(p, { sigma, nuisance }));
  const chosen = chooseClusters(scratch, useClusters, seed);
  const clusterWeights =
    chosen.k === 1
      ? [globalW]
      : Array.from({ length: chosen.k }, (_, c) =>
          pooled(
            codes.filter((_, i) => chosen.labels[i] === c),
            parts.filter((_, i) => chosen.labels[i] === c),
          ),
        );
  return { nuisance, sigma, globalW, clusterWeights, clusterLabels: chosen.labels, clusterCodes: codes, silhouette: chosen.silhouette, clusterPoints: scratch };
}

export function assignByLikelihood(data: Comparisons, clusterWeights: readonly number[][], nuisance: Nuisance): number {
  let best = 0;
  let bestValue = -Infinity;
  clusterWeights.forEach((w, c) => {
    const value = logLikelihood(data, w, nuisance);
    if (value > bestValue) {
      bestValue = value;
      best = c;
    }
  });
  return best;
}

/**
 * One sigma for all starting points: the lowest held-out log-loss, averaged over every starting point and k. It runs
 * entirely inside the people it is given: each fold is treated as new users, with models from the remaining folds.
 */
export function selectSigma(others: ReadonlyMap<string, Comparisons>, nuisance: Nuisance, useClusters: boolean): number {
  const codes = sortedCodes(others);
  if (codes.length < PLAN_ENGINE.minPeopleForSigmaCv) return PLAN_ENGINE.fallbackSigma;
  const seed = PLAN_ENGINE.seedFolds;
  const folds = PLAN_ENGINE.sigmaInnerFolds;
  const order = createRng(seed).shuffle(codes.map((_, i) => i));
  const foldOf = order.map((v) => v % folds);
  let bestSigma: number = PLAN_ENGINE.sigmaGrid[0]!;
  let bestLoss = Infinity;
  const cache = new Map<string, number[]>();
  for (const sigma of PLAN_ENGINE.sigmaGrid) {
    let total = 0;
    let count = 0;
    for (let fold = 0; fold < folds; fold++) {
      const rest = new Map(codes.filter((_, i) => foldOf[i] !== fold).map((c) => [c, others.get(c)!]));
      const shared = buildShared(rest, sigma, nuisance, useClusters, seed, cache);
      for (const code of codes.filter((_, i) => foldOf[i] === fold)) {
        const data = others.get(code)!;
        const { test, pool } = makeSplit(data.n, Math.min(PLAN_ENGINE.nTest, Math.floor(data.n / 2)), hashSeed(`${seed}|${code}|0`));
        const heldOut = take(data, test);
        const train = take(data, pool);
        const add = (w: readonly number[]) => {
          total -= logLikelihood(heldOut, w, nuisance);
          count += heldOut.n;
        };
        add(shared.globalW);
        for (const k of PLAN_ENGINE.kValues) {
          const seen = first(train, k);
          add(fitMap(seen, { sigma, nuisance }));
          add(fitMap(seen, { mu: shared.globalW, sigma, nuisance }));
          const assigned = assignByLikelihood(seen, shared.clusterWeights, nuisance);
          add(fitMap(seen, { mu: shared.clusterWeights[assigned]!, sigma, nuisance }));
        }
      }
    }
    const loss = count > 0 ? total / count : Infinity;
    if (loss < bestLoss) {
      bestLoss = loss;
      bestSigma = sigma;
    }
  }
  return bestSigma;
}

function sharedFrom(people: ReadonlyMap<string, Comparisons>, useClusters: boolean): SharedModels {
  const codes = sortedCodes(people);
  const nuisance = estimateNuisance(
    codes.map((c) => people.get(c)!),
    { sigma: PLAN_ENGINE.nuisanceSigma, rounds: PLAN_ENGINE.nuisanceRounds, useCurvature: PLAN_ENGINE.useCurvature },
  );
  const sigma = selectSigma(people, nuisance, useClusters);
  return buildShared(people, sigma, nuisance, useClusters, PLAN_ENGINE.seedClustering);
}

function modelsFor(code: string, own: Comparisons, shared: SharedModels, basis: "loo" | "pool"): ParticipantModels {
  const { sigma, nuisance } = shared;
  const { minChanged, maxChanged, agentHorizon, agentStepCost, nearTieGap, fineTuneK } = PLAN_ENGINE;
  const early = first(own, fineTuneK);
  const assigned = assignByLikelihood(early, shared.clusterWeights, nuisance);
  const clusterW = shared.clusterWeights[assigned]!;
  const cluster5W = fitMap(early, { mu: clusterW, sigma, nuisance });
  const personalW = fitMap(own, { sigma, nuisance });
  const weights: Record<Exclude<Condition, "static">, number[]> = { global: shared.globalW, cluster5: cluster5W, personalFull: personalW };

  const targets = { static: BASE_CONFIG_ID } as Record<Condition, string>;
  const mismatches: string[] = [];
  const pathLengths: Record<string, number> = {};
  const nearTie: string[] = [];
  for (const condition of ["global", "cluster5", "personalFull"] as const) {
    const w = weights[condition];
    const best = restrictedArgmax(w, minChanged, maxChanged);
    const agent = solveMdp(w, { minChanged, maxChanged, horizon: agentHorizon, stepCost: agentStepCost });
    pathLengths[condition] = agent.path.length;
    if (agent.finalConfig !== best) mismatches.push(condition);
    // On a mismatch the brute-force result is used and the participant is flagged.
    targets[condition] = best;
    if (topGap(w, minChanged, maxChanged) < nearTieGap) nearTie.push(condition);
  }
  const identical: string[] = [];
  const adaptive = ["global", "cluster5", "personalFull"] as const;
  adaptive.forEach((a, i) => {
    for (const b of adaptive.slice(i + 1)) if (targets[a] === targets[b]) identical.push(`${a}=${b}`);
  });
  return {
    code,
    basis,
    sigma,
    nuisance,
    clusterCount: shared.clusterWeights.length,
    assignedCluster: assigned,
    clustering: { codes: shared.clusterCodes, labels: shared.clusterLabels },
    globalW: shared.globalW,
    clusterW,
    cluster5W,
    personalW,
    targets,
    unrestrictedPersonalTarget: unrestrictedArgmax(personalW),
    agent: { matches: mismatches.length === 0, mismatches, pathLengths },
    flags: {
      identicalTargets: identical,
      agentMismatch: mismatches.length > 0,
      nearTie,
      equalsGlobal: (["cluster5", "personalFull"] as const).filter((c) => targets[c] === targets.global),
    },
  };
}

/**
 * `included` are the participants in model building; each gets leave-one-out models. `outside` are people who get a plan
 * but are not in the training data (attention failures): their models come from the full pool, which never saw them.
 */
export function computePlans(included: readonly EngineParticipant[], outside: readonly EngineParticipant[] = []): EngineResult {
  const pool = computePool(included);
  const participants = sortedCodes(new Map(included.map((p) => [p.code, p]))).map((code) => computeLeaveOneOut(code, included));
  for (const p of outside) participants.push(planFromPool(p, pool));
  return { pool, participants, warnings: engineWarnings(included.length, pool) };
}

export function engineWarnings(eligible: number, pool?: Pick<SharedModels, "clusterWeights">): string[] {
  const warnings: string[] = [];
  const smallest = 2 * PLAN_ENGINE.minClusterSize + 1;
  if (eligible < smallest)
    warnings.push(`Only ${eligible} eligible participants: clusters need at least ${PLAN_ENGINE.minClusterSize} people each under leave-one-out (${smallest}+ participants), so 1 cluster is used (cluster = global).`);
  else if (pool && pool.clusterWeights.length === 1) warnings.push(`No split into ${PLAN_ENGINE.clusterCandidates.join(" or ")} clusters gave every cluster at least ${PLAN_ENGINE.minClusterSize} people, so 1 cluster is used (cluster = global).`);
  return warnings;
}

/** Adjusted Rand index between two labelings of the same items (1 = identical partitions, about 0 = chance). */
export function adjustedRand(a: readonly number[], b: readonly number[]): number {
  const n = a.length;
  if (n < 2) return 1;
  const table = new Map<string, number>();
  const rows = new Map<number, number>();
  const cols = new Map<number, number>();
  a.forEach((x, i) => {
    const y = b[i]!;
    table.set(`${x}|${y}`, (table.get(`${x}|${y}`) ?? 0) + 1);
    rows.set(x, (rows.get(x) ?? 0) + 1);
    cols.set(y, (cols.get(y) ?? 0) + 1);
  });
  const pairs = (v: number) => (v * (v - 1)) / 2;
  const sumTable = [...table.values()].reduce((s, v) => s + pairs(v), 0);
  const sumRows = [...rows.values()].reduce((s, v) => s + pairs(v), 0);
  const sumCols = [...cols.values()].reduce((s, v) => s + pairs(v), 0);
  const expected = (sumRows * sumCols) / pairs(n);
  const max = (sumRows + sumCols) / 2;
  return max === expected ? 1 : (sumTable - expected) / (max - expected);
}

export interface ClusterReport {
  /** Clusters in the model built from everyone included. */
  poolK: number;
  poolSizes: number[];
  silhouette: number | null;
  /** How many leave-one-out fits used 1, 2 or 3 clusters. */
  looK: Record<string, number>;
  /** Adjusted Rand index between each leave-one-out clustering and the full clustering of the same people. */
  meanAgreement: number | null;
  minAgreement: number | null;
  /** Bootstrap stability of the full clustering: participants resampled with replacement, k-means refitted with the same k, every person assigned to the nearest refitted centre, and the adjusted Rand index taken against the full clustering. */
  bootstrapAri: { mean: number; low: number; high: number; samples: number } | null;
}

function nearestCentre(point: readonly number[], centres: readonly number[][]): number {
  let best = 0;
  let bestD = Infinity;
  centres.forEach((c, i) => {
    let d = 0;
    for (let j = 0; j < c.length; j++) d += (point[j]! - c[j]!) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** Bootstrap adjusted Rand index of the full clustering (null with 1 cluster). Same procedure as analysis/src/hci/preferences.py. */
export function bootstrapStability(pool: Pick<SharedModels, "clusterWeights" | "clusterLabels" | "clusterPoints">): ClusterReport["bootstrapAri"] {
  const k = pool.clusterWeights.length;
  const points = pool.clusterPoints;
  if (k < 2 || !points || points.length < 2) return null;
  const rng = createRng(hashSeed(`stability|${PLAN_ENGINE.seedClustering}`));
  const aris: number[] = [];
  for (let b = 0; b < PLAN_ENGINE.clusterStabilitySamples; b++) {
    const sample = Array.from({ length: points.length }, () => points[rng.int(0, points.length - 1)]!);
    if (new Set(sample.map((p) => p.join(","))).size < k) continue;
    const { centroids } = kmeans(sample, k, PLAN_ENGINE.seedClustering, 5);
    aris.push(adjustedRand(pool.clusterLabels, points.map((p) => nearestCentre(p, centroids))));
  }
  if (!aris.length) return null;
  const sorted = [...aris].sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))]!;
  return { mean: aris.reduce((s, v) => s + v, 0) / aris.length, low: q(0.025), high: q(0.975), samples: aris.length };
}

/** The cluster choice and its stability across the leave-one-out fits, for the freeze report. */
export function clusterReport(pool: SharedModels, results: readonly Pick<ParticipantModels, "basis" | "clusterCount" | "clustering">[]): ClusterReport {
  const poolOf = new Map(pool.clusterCodes.map((c, i) => [c, pool.clusterLabels[i]!]));
  const looK: Record<string, number> = {};
  const agreements: number[] = [];
  for (const r of results) {
    if (r.basis !== "loo") continue;
    looK[String(r.clusterCount)] = (looK[String(r.clusterCount)] ?? 0) + 1;
    if (!r.clustering) continue;
    const both = r.clustering.codes.map((c, i) => [poolOf.get(c), r.clustering.labels[i]!] as const).filter(([p]) => p !== undefined);
    if (both.length >= 2) agreements.push(adjustedRand(both.map(([p]) => p!), both.map(([, l]) => l)));
  }
  const sizes = new Array<number>(pool.clusterWeights.length).fill(0);
  for (const l of pool.clusterLabels) sizes[l]!++;
  return {
    poolK: pool.clusterWeights.length,
    poolSizes: sizes,
    silhouette: pool.silhouette,
    looK,
    meanAgreement: agreements.length ? agreements.reduce((s, v) => s + v, 0) / agreements.length : null,
    minAgreement: agreements.length ? Math.min(...agreements) : null,
    bootstrapAri: bootstrapStability(pool),
  };
}

/** The models from everyone included, used for people outside the training data. */
export function computePool(included: readonly EngineParticipant[]): SharedModels {
  return sharedFrom(new Map(included.map((p) => [p.code, comparisons(p.trials)])), true);
}

/** One included participant's models, built from everyone else (the minimum cluster size applies to the others). */
export function computeLeaveOneOut(code: string, included: readonly EngineParticipant[]): ParticipantModels {
  const own = included.find((p) => p.code === code);
  if (!own) throw new Error(`${code} is not among the included participants`);
  const others = new Map(included.filter((p) => p.code !== code).map((p) => [p.code, comparisons(p.trials)]));
  return modelsFor(code, comparisons(own.trials), sharedFrom(others, true), "loo");
}

/** A plan for someone outside the frozen data, from the stored pool models. */
export function planFromPool(participant: EngineParticipant, pool: SharedModels): ParticipantModels {
  return modelsFor(participant.code, comparisons(participant.trials), pool, "pool");
}

export function planFile(models: Pick<ParticipantModels, "code" | "targets">) {
  const step = (config: string) => ({ steps: [{ trigger: { type: "afterMs" as const, value: PLAN_ENGINE.triggerAfterMs }, config }] });
  return {
    participantCode: models.code,
    conditions: Object.fromEntries(CONDITIONS.map((c) => [c, c === "static" ? { steps: [] } : step(models.targets[c])])) as Record<Condition, { steps: { trigger: { type: "afterMs"; value: number }; config: string }[] }>,
  };
}

export { N_FEATURES };
