import { describe, expect, it } from "vitest";
import rawTasks from "@data/tasks.json";
import { CONDITIONS } from "@/config/study";
import { BALANCED_LATIN_SQUARE_4, blockAssignments, latinRows } from "@/lib/latinSquare";
import { stepsDue, validatePlanFile, type PlanStep } from "@/lib/plans";
import { PRACTICE_TASK, TASKS, TasksFileSchema, getTask, scoreTask, taskMetrics, taskProblems } from "@/lib/tasks";

describe("balanced Latin square", () => {
  it("has each element once per row and column, and balanced first-order carry-over", () => {
    const sq = BALANCED_LATIN_SQUARE_4;
    for (let i = 0; i < 4; i++) {
      expect(new Set(sq[i]).size).toBe(4);
      expect(new Set(sq.map((r) => r[i])).size).toBe(4);
    }
    const follows = new Map<string, number>();
    for (const r of sq) for (let i = 1; i < 4; i++) follows.set(`${r[i - 1]}>${r[i]}`, (follows.get(`${r[i - 1]}>${r[i]}`) ?? 0) + 1);
    expect(follows.size).toBe(12);
    for (const v of follows.values()) expect(v).toBe(1);
  });

  it("puts each condition once in each position across every 4 consecutive participants", () => {
    for (const start of [1, 5, 9, 13, 17, 29]) {
      const orders = [0, 1, 2, 3].map((k) => {
        const { conditionRow, taskRow } = latinRows(start + k);
        return blockAssignments(conditionRow, taskRow).map((b) => b.condition);
      });
      for (let pos = 0; pos < 4; pos++) expect(new Set(orders.map((o) => o[pos])).size).toBe(4);
      for (const o of orders) expect([...o].sort()).toEqual([...CONDITIONS].sort());
    }
  });

  it("does the same for tasks, and pairs every condition with every task equally often over 16 participants", () => {
    const pairs = new Map<string, number>();
    const taskPos = new Map<string, number>();
    for (let n = 1; n <= 16; n++) {
      const { conditionRow, taskRow } = latinRows(n);
      for (const b of blockAssignments(conditionRow, taskRow)) {
        pairs.set(`${b.condition}|${b.taskId}`, (pairs.get(`${b.condition}|${b.taskId}`) ?? 0) + 1);
        taskPos.set(`${b.taskId}@${b.blockIndex}`, (taskPos.get(`${b.taskId}@${b.blockIndex}`) ?? 0) + 1);
      }
    }
    expect(pairs.size).toBe(16);
    for (const v of pairs.values()) expect(v).toBe(4);
    for (const v of taskPos.values()) expect(v).toBe(4);
  });

  it("respects admin overrides", () => {
    expect(latinRows(1, { conditionRow: 3, taskRow: 2 })).toEqual({ conditionRow: 3, taskRow: 2 });
    expect(latinRows(6)).toEqual({ conditionRow: 1, taskRow: 1 });
  });
});

describe("tasks validator and equivalence", () => {
  it("accepts the shipped tasks and they satisfy all equivalence rules", () => {
    expect(TasksFileSchema.safeParse(rawTasks).success).toBe(true);
    for (const t of TASKS) expect(taskProblems(t)).toEqual([]);
    expect(TASKS.map((t) => t.id)).toEqual(["staples", "breakfast", "dinner", "cleaning"]);
  });

  it("flags tasks that break the rules", () => {
    const t = structuredClone(TASKS[0]!);
    t.budget = 200;
    t.requiredItems[0]!.candidateProductIds = ["gr-01"];
    const problems = taskProblems(t);
    expect(problems.some((p) => p.includes("candidate products"))).toBe(true);
    expect(problems.some((p) => p.includes("cheapest basket"))).toBe(true);
    expect(problems.some((p) => p.includes("average basket"))).toBe(true);
    expect(taskProblems({ ...t, requiredItems: t.requiredItems.slice(0, 5) }).some((p) => p.includes("5 required items"))).toBe(true);
  });

  it("rejects unknown product IDs", () => {
    const bad = structuredClone(rawTasks);
    bad.tasks[0]!.requiredItems[0]!.candidateProductIds[0] = "zz-99";
    expect(TasksFileSchema.safeParse(bad).success).toBe(false);
  });

  it("computes basket metrics", () => {
    const m = taskMetrics(getTask("dinner"));
    expect(m.cheapestBasket).toBe(120 + 160 + 120 + 110 + 560 + 110);
    expect(m.averageBasket).toBeCloseTo(1670, 5);
    expect(m.categories).toBe(5);
    expect(m.validBaskets).toBe(324);
  });
});

describe("task scoring", () => {
  const picnic = getTask("staples");
  it("scores a perfect basket", () => {
    const cart = picnic.requiredItems.map((i) => ({ productId: i.candidateProductIds[0]!, quantity: 1 }));
    const s = scoreTask(picnic, cart);
    expect(s).toEqual({ requiredItemsFound: 6, withinBudget: false, totalSpent: 1450 + 1850 + 380 + 560 + 165 + 950, extraItems: 0 });
    const cheap = scoreTask(picnic, [{ productId: "gr-07", quantity: 1 }, { productId: "gr-12", quantity: 1 }, { productId: "gr-05", quantity: 1 }, { productId: "oi-01", quantity: 1 }, { productId: "gr-06", quantity: 1 }, { productId: "tb-02", quantity: 1 }]);
    expect(cheap).toEqual({ requiredItemsFound: 6, withinBudget: true, totalSpent: 3165, extraItems: 0 });
  });
  it("counts duplicates and off-list products as extra items and checks the budget", () => {
    const s = scoreTask(picnic, [
      { productId: "gr-03", quantity: 2 },
      { productId: "da-01", quantity: 1 },
      { productId: "tb-02", quantity: 1 },
    ]);
    expect(s.requiredItemsFound).toBe(2);
    expect(s.extraItems).toBe(2);
    expect(s.totalSpent).toBe(380 * 2 + 220 + 420);
    expect(s.withinBudget).toBe(true);
  });
  it("counts a second product for an already found item as one extra item, and the basket as over budget", () => {
    // A recorded basket: every required item found, plus a cheaper second main dish (fv-13) after paneer (da-05).
    const dinner = getTask("dinner");
    const cart = ["fv-04", "fv-05", "fv-12", "sp-01", "oi-06", "da-05", "fv-13"].map((productId) => ({ productId, quantity: 1 }));
    expect(scoreTask(dinner, cart)).toEqual({ requiredItemsFound: 6, withinBudget: false, totalSpent: 1860, extraItems: 1 });
    // The same basket after a completed swap (paneer removed): no extra item, within budget.
    const swapped = cart.filter((l) => l.productId !== "da-05");
    expect(scoreTask(dinner, swapped)).toEqual({ requiredItemsFound: 6, withinBudget: true, totalSpent: 1440, extraItems: 0 });
  });
  it("adds quantities of the same product and treats a zero quantity as not in the basket", () => {
    const dinner = getTask("dinner");
    const s = scoreTask(dinner, [{ productId: "fv-13", quantity: 2 }, { productId: "fv-04", quantity: 0 }]);
    expect(s).toEqual({ requiredItemsFound: 1, withinBudget: true, totalSpent: 220, extraItems: 1 });
  });
  it("counts spending exactly the budget as within budget", () => {
    const dinner = getTask("dinner");
    const cart = ["fv-04", "fv-05", "fv-12", "sp-01", "oi-06", "fv-13"].map((productId) => ({ productId, quantity: 1 }));
    const total = scoreTask(dinner, cart).totalSpent;
    expect(scoreTask({ ...dinner, budget: total }, cart).withinBudget).toBe(true);
    expect(scoreTask({ ...dinner, budget: total - 1 }, cart).withinBudget).toBe(false);
  });
  it("handles an empty cart and over-budget baskets", () => {
    expect(scoreTask(picnic, [])).toEqual({ requiredItemsFound: 0, withinBudget: true, totalSpent: 0, extraItems: 0 });
    expect(scoreTask(picnic, [{ productId: "gr-02", quantity: 3 }]).withinBudget).toBe(false);
    expect(scoreTask(PRACTICE_TASK, [{ productId: "fv-01", quantity: 1 }]).requiredItemsFound).toBe(1);
  });
});

describe("adaptation plans", () => {
  const sample = {
    participantCode: "P-004",
    conditions: {
      static: { steps: [] },
      global: { steps: [{ trigger: { type: "afterMs", value: 8000 }, config: "standard-large-flat-iconText-standard-grid3-none" }] },
      cluster5: { steps: [{ trigger: { type: "afterEvents", value: 5 }, config: "large-large-flat-iconText-high-grid3-none" }] },
      personalFull: { steps: [{ trigger: { type: "afterMs", value: 8000 }, config: "standard-standard-flat-iconOnly-high-grid3-hints" }] },
    },
  };
  it("accepts the documented example", () => {
    expect(validatePlanFile(sample).ok).toBe(true);
  });
  it("reports readable errors for bad files", () => {
    const bad = structuredClone(sample) as Record<string, unknown> & typeof sample;
    (bad.conditions.global.steps[0] as { config: string }).config = "grid4-x";
    delete (bad.conditions as Record<string, unknown>).static;
    const r = validatePlanFile(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => e.startsWith("conditions.static"))).toBe(true);
      expect(r.errors.some((e) => e.includes("conditions.global.steps.0.config"))).toBe(true);
    }
    expect(validatePlanFile({ ...sample, participantCode: "P1-001" }).ok).toBe(false);
    expect(validatePlanFile({ ...sample, extra: 1 }).ok).toBe(false);
  });
  it("fires afterMs and afterEvents triggers in order, resetting the event count after each step", () => {
    const steps: PlanStep[] = [
      { trigger: { type: "afterMs", value: 8000 }, config: "standard-large-flat-iconText-standard-grid3-none" },
      { trigger: { type: "afterEvents", value: 3 }, config: "standard-standard-outlined-iconOnly-standard-grid3-none" },
      { trigger: { type: "afterMs", value: 20000 }, config: "large-standard-outlined-iconOnly-high-grid3-none" },
    ];
    expect(stepsDue(steps, 0, 7999, 10)).toBe(0);
    expect(stepsDue(steps, 0, 8000, 0)).toBe(1);
    expect(stepsDue(steps, 1, 9000, 2)).toBe(1);
    expect(stepsDue(steps, 1, 9000, 3)).toBe(2);
    expect(stepsDue(steps, 2, 19999, 99)).toBe(2);
    expect(stepsDue(steps, 2, 20000, 0)).toBe(3);
    expect(stepsDue([], 0, 1e6, 1e6)).toBe(0);
  });
});
