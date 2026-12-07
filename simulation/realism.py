"""Realism checks on the simulated study, computed from the platform's own export ZIP (what the website recorded).

Usage: python simulation/realism.py <export.zip> [simulation/state.json] > report.md
Prints Markdown: session durations, event mix, comparison response times, self-consistency, task and questionnaire
timings, clusters and stability (frozen_model.json) and how often the plan targets differed.
"""

from __future__ import annotations

import io
import json
import sys
import zipfile

import pandas as pd


def read(z: zipfile.ZipFile, name: str) -> pd.DataFrame:
    return pd.read_csv(io.BytesIO(z.read(name)), encoding="utf-8-sig")


def q(s: pd.Series, digits: int = 1) -> str:
    s = s.dropna()
    if s.empty:
        return "–"
    return (
        f"n={len(s)}, median {s.median():.{digits}f}, IQR {s.quantile(0.25):.{digits}f}–{s.quantile(0.75):.{digits}f}, "
        f"range {s.min():.{digits}f}–{s.max():.{digits}f}"
    )


def flagged(s: pd.Series) -> pd.Series:
    """A flag column is set when it is non-empty and not 0/false (some hold the plan names they apply to)."""
    return s.notna() & ~s.astype(str).str.strip().str.lower().isin(["", "0", "false", "nan"])


def main() -> None:
    z = zipfile.ZipFile(sys.argv[1])
    state = json.load(open(sys.argv[2], encoding="utf-8")) if len(sys.argv) > 2 else None
    parts = read(z, "participants.csv")
    trials = read(z, "comparison_trials.csv")
    tasks = read(z, "task_trials.csv")
    qt = read(z, "questionnaire_task.csv")
    events = read(z, "events.csv")
    breaks = read(z, "breaks.csv")
    plans = read(z, "plans.csv")
    out: list[str] = ["# Realism checks (from the export)", ""]

    for c in ["comparison_started_at", "comparison_completed_at", "shopping_started_at", "shopping_completed_at"]:
        parts[c] = pd.to_datetime(parts[c], utc=True)
    s1 = (parts.comparison_completed_at - parts.comparison_started_at).dt.total_seconds() / 60
    s2 = (parts.shopping_completed_at - parts.shopping_started_at).dt.total_seconds() / 60
    gap = (parts.shopping_started_at - parts.comparison_completed_at).dt.total_seconds() / 60
    out += [
        "## Session durations (minutes, from the platform's start and completion times)",
        f"- Session 1: {q(s1)}",
        f"- Session 2: {q(s2)}",
        f"- Gap from finishing Session 1 to starting Session 2: {q(gap)}",
        "",
        "| participant | language | Session 1 | Session 2 |",
        "|---|---|---|---|",
    ]
    for i, r in parts.iterrows():
        out.append(f"| {r.participant_code} | {r.language} | {s1[i]:.1f} | {s2[i]:.1f} |")
    out.append("")

    out += ["## Event mix (counts by type)", "", "| event | Session 1 | Session 2 |", "|---|---|---|"]
    mix = events.groupby(["type", "session_type"]).size().unstack(fill_value=0)
    for t, r in mix.sort_values(list(mix.columns), ascending=False).iterrows():
        out.append(f"| {t} | {r.get('comparison', 0)} | {r.get('shopping', 0)} |")
    out.append("")
    per = events[events.session_type == "shopping"].groupby(["participant_code", "type"]).size().unstack(fill_value=0)
    keep = [c for c in ["search_query", "category_select", "product_open", "add_to_cart", "remove_from_cart", "quantity_change", "cart_open", "scroll"] if c in per]
    out += ["Per participant in Session 2 (median, range):"]
    for c in keep:
        out.append(f"- {c}: median {per[c].median():.0f}, range {per[c].min()}–{per[c].max()}")
    out.append("")

    main_t = trials[(trials.is_practice == False) & trials.choice.notna()]  # noqa: E712
    rt = main_t.rt_ms / 1000
    out += [
        "## Comparison trials",
        f"- Trials answered (main): {len(main_t)} ({len(main_t) / max(1, parts.shape[0]):.0f} per participant)",
        f"- Response time after both clips ended (s): {q(rt, 2)}",
        f"- Share of response times 2–8 s: {((rt >= 2) & (rt <= 8)).mean():.0%}; under 1 s: {(rt < 1).mean():.0%}; over 10 s: {(rt > 10).mean():.0%}",
        f"- Choices made before the clips ended (no response time): {main_t.rt_ms.isna().sum()}",
        f"- Replays: {int(main_t.replay_count.fillna(0).gt(0).sum())} trials with a replay ({main_t.replay_count.fillna(0).gt(0).mean():.1%})",
        f"- Left choices: {(main_t.choice == 'left').mean():.1%}",
        "",
        "Per participant: median response time (s), replays, self-consistency on the repeated pairs:",
        "",
        "| participant | median RT | replays | consistency | breaks (s) |",
        "|---|---|---|---|---|",
    ]
    for code, g in main_t.groupby("participant_code"):
        p = parts[parts.participant_code == code].iloc[0]
        b = breaks[breaks.participant_code == code].duration_ms / 1000
        out.append(
            f"| {code} | {g.rt_ms.median() / 1000:.2f} | {int(g.replay_count.fillna(0).sum())} | "
            f"{p.repeats_consistent}/{p.repeats_answered} ({p.consistency_pct}%) | {', '.join(f'{x:.0f}' for x in b)} |"
        )
    cons = parts.consistency_pct.astype(float)
    out += ["", f"Self-consistency across participants: {q(cons, 0)} (%)", ""]
    att = parts.attention_total.fillna(0).sum()
    out += [f"Attention checks in the data: {int(att)} (the current Session 1 has none).", ""]

    tasks["min"] = tasks.duration_ms / 60000
    out += [
        "## Shopping tasks",
        f"- Task duration (min, main tasks): {q(tasks.loc[tasks.block_index >= 0, 'min'], 2)}",
        f"- Items found (main tasks, of 6): {tasks[tasks.block_index >= 0].required_items_found.value_counts().sort_index().to_dict()}",
        f"- Within budget (main tasks): {tasks[tasks.block_index >= 0].within_budget.mean():.0%}",
        "",
    ]
    if state:
        prac = []
        qms = []
        for p in state["participants"]:
            for t in p["s2"].get("tasks") or []:
                if t["practice"]:
                    prac.append(t["durationMs"] / 60000)
                elif t.get("questionnaireMs"):
                    qms.append(t["questionnaireMs"] / 60000)
        out += [
            f"- Practice task (min, simulator log): {q(pd.Series(prac), 2)}",
            f"- SEQ + SUS per task (min, simulator log): {q(pd.Series(qms), 2)}",
            "",
        ]
    sus = qt[qt.instrument == "sus"].drop_duplicates(["participant_code", "block_index"])
    seq = qt[qt.instrument == "seq"].drop_duplicates(["participant_code", "block_index"])
    out += ["## Questionnaires", "", "| condition | SUS mean (SD) | SEQ mean (SD) |", "|---|---|---|"]
    for c in sorted(sus.condition.unique()):
        a = sus[sus.condition == c].instrument_score
        b = seq[seq.condition == c].instrument_score
        out.append(f"| {c} | {a.mean():.1f} ({a.std():.1f}) | {b.mean():.2f} ({b.std():.2f}) |")
    out.append("")

    fm = json.loads(z.read("frozen_model.json"))
    out += ["## Freeze: clusters", ""]
    cl = fm.get("clusters") or {}
    out.append("```")
    out.append(json.dumps({k: v for k, v in cl.items() if k not in ("assignments", "members")}, indent=1)[:3000])
    out.append("```")
    out.append("")
    p = plans.drop_duplicates("participant_code")
    out += [
        "## Plans",
        f"- Cluster count used: {sorted(p.cluster_count.unique().tolist())}",
        f"- Cluster sizes: {p.assigned_cluster.value_counts().sort_index().to_dict()}",
        f"- cluster5 target differs from global target: {(p.target_cluster5 != p.target_global).sum()} of {len(p)}",
        f"- cluster5 target differs from personalFull target: {(p.target_cluster5 != p.target_personalFull).sum()} of {len(p)}",
        "- Flags (participants with the flag set): "
        + ", ".join(f"{c.removeprefix('flag_')} {int(flagged(p[c]).sum())}" for c in p.columns if c.startswith("flag_")),
        f"- Near-tie flags by plan: {p.flag_near_tie.fillna('').astype(str).str.split().explode().value_counts().to_dict()}",
        "",
    ]
    print("\n".join(out))


if __name__ == "__main__":
    main()
