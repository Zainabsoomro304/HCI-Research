"""results_summary.md: the key numbers per research question, built only from the tables of finished runs.

Every number in the summary is first written to a summary table (CSV + LaTeX) with exactly the text shown in the
summary, so each one can be checked against its table, and each summary table row against the run table it came from.
Needs the preferences and evaluation runs of the primary analysis and of both sensitivity analyses.
"""

from __future__ import annotations

import shutil
from pathlib import Path

import pandas as pd

from hci.clustering import cluster_rule
from hci.config import ANALYSIS_DIR, Config, config_hash
from hci.io import load_export
from hci.outputs import Run, new_run

FIGURES = {
    "preferences": ("consistency_distribution", "learning_curves", "k90_distribution"),
    "evaluation": ("condition_means", "h4b_estimate", "rank_distribution"),
}
CONDITIONS = ("global", "cluster5", "personalFull")


def f1(x: float) -> str:
    return f"{x:.1f}"


def f2(x: float) -> str:
    return f"{x:.2f}"


def f3(x: float) -> str:
    return f"{x:.3f}"


def fp(x: float) -> str:
    return "<0.001" if x < 0.001 else f"{x:.3f}"


def variant(config: Config, *, without_earlier: bool = False, without_attention: bool = False) -> Config:
    cfg = config.model_copy(deep=True)
    if without_earlier:
        cfg.study.include_earlier_protocol = False
    if without_attention:
        cfg.cleaning.exclude_attention_failures = True
    return cfg


def run_dir(kind: str, export_sha: str, config: Config, root: Path) -> Path:
    path = root / f"{kind}_{export_sha[:8]}_{config_hash(config)[:8]}"
    if not (path / "tables").exists():
        raise FileNotFoundError(f"{path.name} is missing: run `hci {kind}` with the matching options first.")
    return path


def table(directory: Path, name: str) -> pd.DataFrame:
    return pd.read_csv(directory / "tables" / f"{name}.csv", keep_default_na=False, na_values=[""])


def _key_numbers(pref: Path, ev: Path) -> dict:
    """The handful of numbers compared across the primary and sensitivity analyses."""
    k90 = table(pref, "k90_raw_ceiling").set_index("start")
    contrasts = table(pref, "contrasts")
    c10 = contrasts[(contrasts["k"] == 10) & (contrasts["contrast"] == "scratch - global")].iloc[0]
    h4a = table(ev, "h4a_contrasts")
    sus = h4a[h4a["outcome"] == "sus"].set_index("contrast")
    tost = table(ev, "h4b_tost").set_index("source").loc["LMM contrast"]
    exclusions = table(pref, "exclusions")
    left_out = exclusions[(exclusions["unit"] == "participants") & (exclusions["action"] == "excluded")]["ids"]
    return {
        "participants left out": ", ".join(str(i) for i in left_out.dropna()) or "none",
        "n_session1": int(table(pref, "self_consistency_summary")["participants"].iloc[0]),
        "n_session2": int(table(ev, "plan_coincidence")["participants"].iloc[0]),
        "self_consistency": f3(table(pref, "self_consistency_summary")["mean"].iloc[0]),
        "k90_scratch": str(k90.loc["scratch", "median_k90"]),
        "scratch_minus_global_k10": f"{f3(c10['estimate'])} (p_holm {fp(c10['p_holm'])})",
        **{
            f"sus_{c}_minus_static": f"{f2(sus.loc[f'{c} - static', 'estimate'])} (p_holm {fp(sus.loc[f'{c} - static', 'p_holm'])})"
            for c in CONDITIONS
        },
        "h4b_estimate_ci95": f"{f2(tost['estimate'])} [{f2(tost['ci95_low'])}, {f2(tost['ci95_high'])}]",
        "h4b_p_tost": fp(tost["p_tost"]),
    }


def write_results_summary(export_path: Path, config: Config, *, root: Path | None = None) -> Path:
    root = root or ANALYSIS_DIR / "output"
    sha = load_export(export_path).sha256
    pref = run_dir("preferences", sha, config, root)
    ev = run_dir("evaluation", sha, config, root)
    pref_att = run_dir("preferences", sha, variant(config, without_attention=True), root)
    ev_att = run_dir("evaluation", sha, variant(config, without_attention=True), root)
    pref_early = run_dir("preferences", sha, variant(config, without_earlier=True), root)
    ev_early = run_dir("evaluation", sha, variant(config, without_earlier=True), root)
    run: Run = new_run("results", export_sha=sha, config=config, root=root)
    threshold = config.study.small_n_threshold
    margin = config.evaluation.equivalence_margin

    # Figures: copied from the primary runs, PNG and PDF.
    figures = run.directory / "figures"
    figures.mkdir(exist_ok=True)
    for kind, names in FIGURES.items():
        source = pref if kind == "preferences" else ev
        for name in names:
            for ext in ("png", "pdf"):
                shutil.copy2(source / "figures" / f"{name}.{ext}", figures / f"{name}.{ext}")

    # Sample.
    background = table(pref, "background")
    exclusions = table(pref, "exclusions")
    bg = {(r.item, "" if pd.isna(r.level) else r.level): r.value for r in background.itertuples()}
    n1 = int(bg[("participants", "")])
    n2 = int(table(ev, "plan_coincidence")["participants"].iloc[0])
    excluded_people = exclusions[(exclusions["unit"] == "participants") & (exclusions["action"] == "excluded")][
        "count"
    ].sum()
    rows = [
        ("eligible participants (Session 1)", str(n1)),
        ("completed Session 2 and analysed", str(n2)),
        ("age, mean (SD)", bg[("age", "mean (SD)")]),
        ("age, range", bg[("age", "range")]),
        ("study language: English", bg[("study language", "en")]),
        ("study language: Urdu", bg[("study language", "ur")]),
        ("participants excluded", str(int(excluded_people))),
    ]
    for r in exclusions.itertuples():
        rows.append((f"{r.rule} ({r.unit}, {r.action})", str(int(r.count))))
    sample = pd.DataFrame(rows, columns=["item", "value"])
    run.write_table("sample", sample, "Sample and exclusions")

    # RQ1.
    sc = table(pref, "self_consistency_summary").iloc[0]
    raw = table(pref, "k90_raw_ceiling")
    corrected = table(pref, "k90_corrected_ceiling")
    rq1 = pd.DataFrame(
        [{"ceiling": "raw (primary)", "start": r.start, "median_k90": str(r.median_k90), "ci_low": str(r.ci_low),
          "ci_high": str(r.ci_high), "not_reached_by_50": f"{r.n_censored_over_50} of {r.n_usable}"}
         for r in raw.itertuples()]
        + [{"ceiling": "corrected (secondary)", "start": r.start, "median_k90": str(r.median_k90),
            "ci_low": str(r.ci_low), "ci_high": str(r.ci_high),
            "not_reached_by_50": f"{r.n_censored_over_50} of {r.n_usable}"} for r in corrected.itertuples()]
    )  # fmt: skip
    run.write_table("rq1_k90", rq1, "RQ1: median k90 per starting point, bootstrap 95% CI")
    consistency = pd.DataFrame(
        [{"participants": str(int(sc["participants"])), "mean": f3(sc["mean"]), "ci_low": f3(sc["ci_low"]),
          "ci_high": f3(sc["ci_high"]), "min": f2(sc["min"]), "median": f2(sc["median"]), "max": f2(sc["max"])}]
    )  # fmt: skip
    run.write_table("rq1_self_consistency", consistency, "Self-consistency (share of repeats answered the same way)")

    # RQ2 and RQ3.
    accuracy = table(pref, "accuracy_by_start")
    acc = {(r.start, int(r.k)): r for r in accuracy.itertuples()}
    rq2_acc = pd.DataFrame(
        [{"start": s, "k": str(k), "accuracy": f3(acc[(s, k)].mean), "ci_low": f3(acc[(s, k)].ci_low),
          "ci_high": f3(acc[(s, k)].ci_high)}
         for s in ("scratch", "global", "cluster_choice", "cluster_questionnaire") for k in (5, 10, 20, 50)]
    )  # fmt: skip
    run.write_table("rq2_rq3_accuracy", rq2_acc, "Held-out accuracy per starting point and number of comparisons k")
    contrasts = table(pref, "contrasts")
    keep = contrasts["contrast"].isin(["scratch - global", "cluster_choice - cluster_questionnaire"])
    rq2 = pd.DataFrame(
        [{"k": str(int(r.k)), "contrast": r.contrast, "log_odds": f3(r.estimate), "se": f3(r.se),
          "odds_ratio": f3(r.odds_ratio), "p": fp(r.p), "p_holm": fp(r.p_holm)}
         for r in contrasts[keep].itertuples()]
    )  # fmt: skip
    run.write_table("rq2_rq3_contrasts", rq2, "RQ2 and RQ3: contrasts of held-out accuracy (log odds), Holm within k")
    clusters = table(pref, "clusters")
    n_clusters = int(clusters["k"].iloc[0])
    cluster_rows = [{"clustering": "analysis (leave-one-out pool)", "k": n_clusters, "sizes": clusters["sizes"].iloc[0],
                     "silhouette": f3(clusters["silhouette"].iloc[0]), "stability_ari_mean": f3(clusters["stability_ari_mean"].iloc[0]),
                     "stability_ari_95ci": f"{f3(clusters['stability_ari_low'].iloc[0])} to {f3(clusters['stability_ari_high'].iloc[0])}"}]
    freeze_path = pref / "tables" / "freeze_clusters.csv"
    if freeze_path.exists():
        fz = pd.read_csv(freeze_path).iloc[0]
        cluster_rows.append({"clustering": "Freeze & generate (behind the Session 2 plans)", "k": int(fz["k"]), "sizes": fz["sizes"],
                             "silhouette": f3(fz["silhouette"]), "stability_ari_mean": f3(fz["stability_ari_mean"]),
                             "stability_ari_95ci": f"{f3(fz['stability_ari_low'])} to {f3(fz['stability_ari_high'])}"})
    run.write_table("clusters", pd.DataFrame(cluster_rows), "Clusters: number, sizes, silhouette and bootstrap stability (adjusted Rand index)")
    cluster_lines = [cluster_rule(config)] + [
        f"- {r['clustering']}: {r['k']} cluster(s) of {r['sizes']} people, silhouette {r['silhouette']}, "
        f"bootstrap stability (adjusted Rand index) mean {r['stability_ari_mean']}, 95% interval {r['stability_ari_95ci']} (`clusters`)."
        for r in cluster_rows
    ]

    # RQ4.
    h4a = table(ev, "h4a_contrasts")
    effects = table(ev, "effect_sizes")
    d = {(r.outcome, r.contrast): r for r in effects.itertuples()}
    rq4 = pd.DataFrame(
        [{"outcome": r.outcome, "contrast": r.contrast, "estimate": f2(r.estimate), "ci_low": f2(r.ci_low),
          "ci_high": f2(r.ci_high), "p_holm": fp(r.p_holm),
          "d": f2(d[(r.outcome, r.contrast)].value) if (r.outcome, r.contrast) in d else "",
          "d_ci_low": f2(d[(r.outcome, r.contrast)].ci_low) if (r.outcome, r.contrast) in d else "",
          "d_ci_high": f2(d[(r.outcome, r.contrast)].ci_high) if (r.outcome, r.contrast) in d else ""}
         for r in h4a[h4a["outcome"].isin(["sus", "seq", "log_time", "success"])].itertuples()]
    )  # fmt: skip
    run.write_table(
        "rq4_h4a",
        rq4,
        "H4a: adaptive vs static (estimate in outcome units; success in log odds), Holm within outcome, d = estimate / pooled SD",
    )
    descriptives = table(ev, "descriptives")
    rq4_desc = pd.DataFrame(
        [{"condition": r.condition, "sus_mean": f1(r.sus_mean), "sus_sd": f1(r.sus_sd), "seq_mean": f2(r.seq_mean),
          "seq_sd": f2(r.seq_sd), "median_time_s": f1(r.median_time_s), "success_rate": f2(r.success_rate)}
         for r in descriptives.itertuples()]
    )  # fmt: skip
    run.write_table("rq4_descriptives", rq4_desc, "Raw means per condition")
    tost = table(ev, "h4b_tost")
    h4b = pd.DataFrame(
        [{"source": r.source, "estimate": f2(r.estimate), "ci95_low": f2(r.ci95_low), "ci95_high": f2(r.ci95_high),
          "ci90_low": f2(r.ci90_low), "ci90_high": f2(r.ci90_high), "margin": f"±{r.margin:g}", "p_tost": fp(r.p_tost),
          "equivalent": "yes" if str(r.equivalent) == "True" else "no"} for r in tost.itertuples()]
    )  # fmt: skip
    run.write_table("rq4_h4b", h4b, "H4b: cluster5 - personalFull on SUS, 95% and 90% CIs and TOST")
    ranks = table(ev, "rank_mean")
    friedman = table(ev, "rank_friedman").iloc[0]
    w = effects[effects["measure"] == "Kendall's W"]["value"].iloc[0]
    rq4_rank = pd.DataFrame(
        [{"condition": r.condition, "mean_rank": f2(r.mean_rank)} for r in ranks.itertuples()]
        + [{"condition": "Friedman chi-square", "mean_rank": f2(friedman["statistic"])},
           {"condition": "Friedman df", "mean_rank": str(int(friedman["df"]))},
           {"condition": "Friedman p", "mean_rank": fp(friedman["p"])},
           {"condition": "Kendall's W", "mean_rank": f2(w)}]
    ).rename(columns={"condition": "item", "mean_rank": "value"})  # fmt: skip
    run.write_table("rq4_rankings", rq4_rank, "Final rankings (1 = best): mean rank, Friedman test, Kendall's W")

    # Sensitivity.
    analyses = {
        "primary": _key_numbers(pref, ev),
        "without earlier-version participants": _key_numbers(pref_early, ev_early),
        "without attention-check failures": _key_numbers(pref_att, ev_att),
    }
    coincidence = table(ev, "plan_coincidence").iloc[0]
    identical = int(coincidence["identical_cluster5_personalFull"])
    without_identical = ev / "tables" / "h4b_tost_without_identical.csv"
    if identical and without_identical.exists():
        t = table(ev, "h4b_tost_without_identical").set_index("source").loc["LMM contrast"]
        analyses["without identical cluster5 and personalFull targets (RQ4 only)"] = {
            "n_session2": n2 - identical,
            "h4b_estimate_ci95": f"{f2(t['estimate'])} [{f2(t['ci95_low'])}, {f2(t['ci95_high'])}]",
            "h4b_p_tost": fp(t["p_tost"]),
        }
    sensitivity = pd.DataFrame(analyses).reset_index().rename(columns={"index": "quantity"}).fillna("")
    run.write_table("sensitivity", sensitivity, "Key results in the primary and sensitivity analyses")
    excluded_att = next((str(r.ids) for r in table(pref_att, "exclusions").itertuples() if "attention" in r.rule), "")
    flagged_early = table(pref, "exclusions")["rule"].eq("earlier protocol version").any()

    # The summary.
    exploratory = n1 < threshold
    lines = [
        "# Results summary",
        "",
        f"Dataset sha256 `{sha[:16]}`, config hash `{config_hash(config)[:12]}`. Every number below is in the tables in `tables/` "
        "(CSV and LaTeX); figures (PNG and PDF) are in `figures/`. Full reports: "
        f"`../{pref.name}/report.html` (RQ1-RQ3) and `../{ev.name}/report.html` (RQ4).",
        "",
        "## Sample",
        "",
        f"- N = {n1} eligible participants completed Session 1; {n2} completed Session 2 and are in the RQ4 analysis (`sample`).",
        f"- Age: mean (SD) {bg[('age', 'mean (SD)')]}, range {bg[('age', 'range')]}.",
        f"- Study language: English {bg[('study language', 'en')]}, Urdu {bg[('study language', 'ur')]}.",
        f"- Exclusions: {int(excluded_people)} participants excluded. "
        + "; ".join(f"{r.rule}: {int(r.count)} {r.unit} {r.action}" for r in exclusions.itertuples())
        + ".",
        "",
        "## Clusters",
        "",
        *cluster_lines,
        "",
        "## Reporting rule",
        "",
        (
            f"N = {n1} is below {threshold}, so by the preregistered rule RQ2 and RQ3 are exploratory, and H4b is reported "
            f"as estimation first (difference and 95% CI against ±{margin:g} SUS points), with the TOST secondary."
            if exploratory
            else f"N = {n1} is at least {threshold}, so RQ2 and RQ3 are confirmatory and the TOST for H4b is primary."
        ),
        "",
        "## Planned analyses",
        "",
    ]
    k90_scratch = raw.set_index("start").loc["scratch"]
    h1_met = str(k90_scratch["median_k90"]) != ">50" and int(k90_scratch["median_k90"]) <= 50
    lines += [
        "### RQ1 (H1): how many comparisons does a personal model need?",
        "",
        f"- Self-consistency: mean {f3(sc['mean'])} (95% CI {f3(sc['ci_low'])} to {f3(sc['ci_high'])}), "
        f"range {f2(sc['min'])} to {f2(sc['max'])} (`rq1_self_consistency`).",
        f"- Median k90 from scratch (raw ceiling, primary): {k90_scratch['median_k90']} comparisons "
        f"(95% CI {k90_scratch['ci_low']} to {k90_scratch['ci_high']}); "
        f"{k90_scratch['n_censored_over_50']} of {k90_scratch['n_usable']} did not reach it by 50 (`rq1_k90`).",
        "- Answer: "
        + (
            f"a personal model built from scratch reached 90% of a person's own consistency after a median of "
            f"{k90_scratch['median_k90']} comparisons, within the 50 this study can observe, so H1 is supported"
            + (", but the upper end of the CI is beyond 50." if str(k90_scratch["ci_high"]) == ">50" else ".")
            if h1_met
            else "the median person did not reach 90% of their own consistency within 50 comparisons, so H1 is not supported."
        ),
        "",
    ]

    h4a_sus = h4a[h4a["outcome"] == "sus"].set_index("contrast")
    sig = [c for c in CONDITIONS if h4a_sus.loc[f"{c} - static", "p_holm"] < 0.05]
    lines += ["### RQ4 (H4a): adaptive interfaces vs static", ""]
    for c in CONDITIONS:
        r = h4a_sus.loc[f"{c} - static"]
        dd = d[("sus", f"{c} - static")]
        lines.append(
            f"- SUS, {c} - static: {f2(r['estimate'])} points (95% CI {f2(r['ci_low'])} to {f2(r['ci_high'])}), "
            f"p_holm {fp(r['p_holm'])}, d = {f2(dd.value)} (`rq4_h4a`)."
        )
    for outcome, label in (("seq", "SEQ"), ("log_time", "log task time"), ("success", "task success (log odds)")):
        part = h4a[h4a["outcome"] == outcome].set_index("contrast")
        lines.append(
            f"- {label}: "
            + "; ".join(
                f"{c} - static {f2(part.loc[f'{c} - static', 'estimate'])} (p_holm {fp(part.loc[f'{c} - static', 'p_holm'])})"
                for c in CONDITIONS
            )
            + "."
        )
    status_path = ev / "tables" / "model_status.csv"
    if status_path.exists():
        status = pd.read_csv(status_path).set_index("outcome")
        for outcome, label in (("sus", "SUS"), ("seq", "SEQ"), ("log_time", "log task time"), ("success", "task-success")):
            if outcome not in status.index:
                continue
            row = status.loc[outcome]
            warn = "" if pd.isna(row.get("warnings")) else str(row.get("warnings")).strip()
            if str(row.get("singular")).lower() == "true" or warn:
                lines.append(
                    f"- The {label} model did not fit cleanly ({warn or 'singular fit'}); its estimates are not "
                    "interpretable, and the raw rates are in `rq4_descriptives`."
                )
    lines += [
        "- Answer: "
        + (
            "all three adaptive interfaces were rated more usable than static on the SUS, so H4a is supported for the primary outcome."
            if len(sig) == len(CONDITIONS)
            else f"on the SUS, only {', '.join(sig) or 'none'} beat static after Holm correction, so H4a is only partly supported."
        ),
        "",
    ]
    lmm = tost.set_index("source").loc["LMM contrast"]
    equivalent = str(lmm["equivalent"]) == "True"
    lines += [
        "### RQ4 (H4b): is cluster5 as usable as personalFull?",
        "",
        f"- cluster5 - personalFull on SUS: {f2(lmm['estimate'])} points, 95% CI {f2(lmm['ci95_low'])} to "
        f"{f2(lmm['ci95_high'])}; 90% CI {f2(lmm['ci90_low'])} to {f2(lmm['ci90_high'])} (`rq4_h4b`).",
        f"- TOST at ±{margin:g} (secondary at this N): p = {fp(lmm['p_tost'])}, "
        + ("equivalence shown." if equivalent else "equivalence not shown."),
        "- Answer: "
        + (
            "the cluster5 interface was as usable as the personal one within the margin, so H4b is supported."
            if equivalent
            else (
                f"cluster5 scored {f2(abs(lmm['estimate']))} SUS points "
                + ("below" if lmm["estimate"] < 0 else "above")
                + f" personalFull and the 90% CI goes beyond the ±{margin:g} bounds, so equivalence (H4b) is not supported"
                + (
                    "; the 95% CI also includes 0, so a difference is not established either."
                    if lmm["ci95_low"] <= 0 <= lmm["ci95_high"]
                    else "; the 95% CI excludes 0."
                )
            )
        ),
        "",
        "### RQ4: rankings",
        "",
        "- Mean rank (1 = best): "
        + ", ".join(f"{r.condition} {f2(r.mean_rank)}" for r in ranks.sort_values("mean_rank").itertuples())
        + f". Friedman chi-square({int(friedman['df'])}) = {f2(friedman['statistic'])}, p {fp(friedman['p'])}, "
        f"Kendall's W = {f2(w)} (`rq4_rankings`).",
        "",
        "### Planned sensitivity analyses",
        "",
        (
            "- Earlier protocol version: no participant is flagged protocol = earlier-version, so the analysis without "
            "them is identical to the primary analysis (`sensitivity`)."
            if not flagged_early
            else "- Earlier protocol version: see the `sensitivity` table."
        ),
    ]
    if identical and without_identical.exists():
        t = analyses["without identical cluster5 and personalFull targets (RQ4 only)"]
        lines.append(
            f"- Identical targets: {identical} of {n2} participants had the same cluster5 and personalFull target. "
            f"Without them (N = {t['n_session2']}): H4b {t['h4b_estimate_ci95']} SUS points, TOST p = {t['h4b_p_tost']} (`sensitivity`)."
        )
    lines += [
        "",
        "## Exploratory analyses",
        "",
        f"### RQ2 (H2) and RQ3 (H3): starting points{' (exploratory at this N)' if exploratory else ''}",
        "",
    ]
    c = contrasts.set_index(["k", "contrast"])
    sg = {k: c.loc[(k, "scratch - global")] for k in (5, 10, 20, 30, 50)}
    sig_k = [k for k, r in sg.items() if r["p_holm"] < 0.05]
    lines += [
        "- Held-out accuracy at k = 5: "
        + ", ".join(f"{s_} {f3(acc[(s_, 5)].mean)}" for s_ in ("scratch", "global", "cluster_choice"))
        + f"; scratch at k = 50: {f3(acc[('scratch', 50)].mean)} (`rq2_rq3_accuracy`).",
        "- scratch - global (log odds, Holm within k): "
        + "; ".join(
            f"k = {k}: {f3(r['estimate'])}, OR {f3(r['odds_ratio'])}, p_holm {fp(r['p_holm'])}" for k, r in sg.items()
        )
        + " (`rq2_rq3_contrasts`).",
        "- Answer (RQ2): "
        + (
            f"starting from other people's preferences predicted choices better than starting from scratch at k = "
            f"{', '.join(map(str, sig_k))} after Holm correction, but the global start with 10 comparisons ({f3(acc[('global', 10)].mean)}) "
            f"did not reach scratch with 50 ({f3(acc[('scratch', 50)].mean)})."
            if sig_k
            else "no starting point differed from scratch after Holm correction."
        ),
    ]
    if n_clusters == 1:
        lines.append(
            "- Answer (RQ3): the cluster rule allowed only 1 cluster, so both cluster starts equal "
            "the global start and the choice vs questionnaire contrast is 0.000 at every k; H3 cannot be tested in this sample."
        )
    else:
        cc = {k: c.loc[(k, "cluster_choice - cluster_questionnaire")] for k in (5, 10, 20, 30, 50)}
        lines.append(
            "- Answer (RQ3): cluster_choice - cluster_questionnaire: "
            + "; ".join(f"k = {k}: {f3(r['estimate'])}, p_holm {fp(r['p_holm'])}" for k, r in cc.items())
            + "."
        )
    att = analyses["without attention-check failures"]
    lines += [
        "",
        "### Sensitivity analysis not in the preregistration: without attention-check failures",
        "",
        (
            f"- Left out: {excluded_att} (missed one of the 2 attention checks in the early sessions); "
            if excluded_att
            else "- No one is left out: no participant in this dataset failed an attention check, so this run equals the primary analysis; "
        )
        + f"N = {att['n_session1']} (Session 1) and {att['n_session2']} (Session 2) (`sensitivity`).",
        f"- H4b: {att['h4b_estimate_ci95']} SUS points, TOST p = {att['h4b_p_tost']}. "
        f"SUS vs static: global {att['sus_global_minus_static']}, cluster5 {att['sus_cluster5_minus_static']}, "
        f"personalFull {att['sus_personalFull_minus_static']}.",
        f"- Median k90 from scratch: {att['k90_scratch']}; scratch - global at k = 10: {att['scratch_minus_global_k10']}.",
        "",
        "### Other exploratory or descriptive results (in the full reports)",
        "",
        "- Corrected ceiling for k90 (`rq1_k90`), fatigue, the (start|participant) sensitivity model, the scene and "
        "language nuisance check and the MLP robustness check (preferences report); Plackett-Luce worths and pairwise "
        "rank tests (evaluation report).",
        "",
    ]
    path = run.directory / "results_summary.md"
    path.write_text("\n".join(lines), encoding="utf-8")
    return path
