from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from hci.evaluation import (
    effect_sizes,
    h4b_text,
    read_instrument,
    score_questionnaires,
    sus_score,
)
from hci.power import power_table, required_n, tost_power
from hci.prereg import build_prereg
from hci.rstats import run_r
from hci.summary import build_index

SUS_IDS = [f"sus_{i:02d}" for i in range(1, 11)]


def _version(name: str) -> str:
    """The current English item file's version label, as the platform records it."""
    file, file_hash = read_instrument(name, "en")
    return f"{file['version']}#{file_hash}"


def _sus_rows(participant: str, block: int, values: list[int], score: float | None = None) -> list[dict]:
    return [
        {
            "participant_code": participant,
            "block_index": block,
            "instrument": "sus",
            "instrument_version": _version("sus"),
            "item_id": item,
            "value": float(v),
            "instrument_score": score,
        }
        for item, v in zip(SUS_IDS, values, strict=True)
    ]


def test_sus_scoring_follows_brooke():
    assert sus_score([5, 1, 5, 1, 5, 1, 5, 1, 5, 1]) == 100
    assert sus_score([1, 5, 1, 5, 1, 5, 1, 5, 1, 5]) == 0
    assert sus_score([3] * 10) == 50
    assert sus_score([4, 2, 5, 1, 4, 2, 5, 1, 4, 2]) == 85
    with pytest.raises(ValueError):
        sus_score([3] * 9)


def test_questionnaire_scores_per_block_with_seq_and_sus():
    rows = _sus_rows("a", 0, [4, 2, 5, 1, 4, 2, 5, 1, 4, 2], 85.0) + _sus_rows("a", 1, [3] * 10)
    rows.append(
        {
            "participant_code": "a",
            "block_index": 0,
            "instrument": "seq",
            "instrument_version": _version("seq"),
            "item_id": "seq_01",
            "value": 6.0,
            "instrument_score": 6.0,
        }
    )
    wide, notes = score_questionnaires(pd.DataFrame(rows))
    wide = wide.set_index("block_index")
    assert wide.loc[0, "sus"] == 85
    assert wide.loc[1, "sus"] == 50
    assert wide.loc[0, "seq"] == 6
    assert np.isnan(wide.loc[1, "seq"])
    assert notes == []


def test_a_stored_score_that_disagrees_with_the_items_fails_loudly():
    with pytest.raises(ValueError, match="computed score 85"):
        score_questionnaires(pd.DataFrame(_sus_rows("a", 0, [4, 2, 5, 1, 4, 2, 5, 1, 4, 2], 80.0)))


def test_incomplete_responses_are_reported_not_scored():
    _, notes = score_questionnaires(pd.DataFrame(_sus_rows("a", 0, [3] * 10)[:9]))
    assert any("incomplete" in n for n in notes)


def test_items_not_in_the_instrument_file_fail_loudly():
    frame = pd.DataFrame(_sus_rows("a", 0, [3] * 10))
    frame.loc[0, "item_id"] = "made_up"
    with pytest.raises(ValueError, match="not in the instrument file"):
        score_questionnaires(frame)


def test_stale_versions_are_reported():
    frame = pd.DataFrame(_sus_rows("a", 0, [3] * 10))
    frame["instrument_version"] = "old#abc"
    _, notes = score_questionnaires(frame)
    assert any("old#abc" in n for n in notes)


def test_instrument_files_are_the_platform_files():
    sus, _ = read_instrument("sus", "en")
    assert [i["id"] for i in sus["items"]] == SUS_IDS
    assert [bool(i.get("reverse")) for i in sus["items"]] == [i % 2 == 1 for i in range(10)]
    ur, _ = read_instrument("sus", "ur")
    assert [i["id"] for i in ur["items"]] == SUS_IDS
    seq, _ = read_instrument("seq", "en")
    assert seq["scale"]["points"] == 7


def test_h4b_wording_follows_the_sample_size_rule():
    row = pd.Series(
        {
            "estimate": -1.2,
            "ci95_low": -6.0,
            "ci95_high": 3.6,
            "ci90_low": -5.2,
            "ci90_high": 2.8,
            "margin": 5.0,
            "p_tost": 0.08,
            "equivalent": False,
        }
    )
    small = h4b_text(row, 16, 32)
    assert small.startswith("With N = 16 (fewer than 32), H4b is reported primarily as estimation")
    assert "underpowered" in small
    assert "Secondary TOST" in small
    large = h4b_text(row, 48, 32)
    assert large.startswith("Primary TOST")
    assert "underpowered" not in large


# TOST on simulated equivalent and non-equivalent data


def _blocks(n: int, shift: float, seed: int) -> pd.DataFrame:
    """A clean Latin-square data set with a known cluster5 - personalFull difference."""
    rng = np.random.default_rng(seed)
    conditions = ["static", "global", "cluster5", "personalFull"]
    rows = []
    for i in range(n):
        person = rng.normal(0, 8.0)
        for position in range(4):
            condition = conditions[(i + position) % 4]
            effect = {"static": -10.0, "global": -3.0, "cluster5": shift, "personalFull": 0.0}[condition]
            sus = 68 + person + effect + rng.normal(0, 4.0)
            rows.append(
                {
                    "participant": f"p{i}",
                    "language": ["en", "ur"][(i // 8) % 2],
                    "condition": condition,
                    "position": position,
                    "block_index": position,
                    "task": ["a", "b", "c", "d"][(i // 4 + position) % 4],
                    "log_time": 5 + rng.normal(0, 0.3),
                    "items_found": 6.0,
                    "success": int(rng.random() < 0.8),
                    "target": condition,
                    "sus": sus,
                    "seq": 5 + rng.normal(0, 0.8),
                }
            )
    return pd.DataFrame(rows)


def _run_r_models(blocks: pd.DataFrame, directory: Path) -> pd.DataFrame:
    directory.mkdir(parents=True, exist_ok=True)
    ranks = blocks[["participant", "condition"]].copy()
    ranks["rank"] = blocks.groupby("participant")["sus"].rank(ascending=False, method="first").astype(int)
    blocks.to_csv(directory / "blocks.csv", index=False)
    ranks.to_csv(directory / "ranks.csv", index=False)
    run_r("evaluation_models.R", str(directory / "blocks.csv"), str(directory / "ranks.csv"), str(directory), "5")
    return pd.read_csv(directory / "tost.csv")


def test_tost_finds_equivalence_when_conditions_match(tmp_path: Path):
    tost = _run_r_models(_blocks(32, 0.0, 1), tmp_path)
    row = tost.iloc[0]
    assert row["source"] == "LMM contrast"
    assert bool(row["equivalent"]) is True
    assert row["p_tost"] == pytest.approx(max(row["p_lower"], row["p_upper"]))
    assert -5 < row["ci90_low"] < row["ci90_high"] < 5
    assert row["ci95_low"] < row["ci90_low"] and row["ci95_high"] > row["ci90_high"]
    assert tost.iloc[1]["source"] == "TOSTER paired means"


def test_tost_rejects_equivalence_when_cluster5_is_clearly_worse(tmp_path: Path):
    row = _run_r_models(_blocks(32, -10.0, 2), tmp_path).iloc[0]
    assert bool(row["equivalent"]) is False
    assert row["ci90_high"] < 0


def test_tost_does_not_claim_equivalence_for_a_difference_at_the_margin(tmp_path: Path):
    row = _run_r_models(_blocks(32, -5.0, 3), tmp_path).iloc[0]
    assert bool(row["equivalent"]) is False


def test_contrasts_recover_a_known_effect(tmp_path: Path):
    _run_r_models(_blocks(32, 0.0, 4), tmp_path)
    contrasts = pd.read_csv(tmp_path / "contrasts.csv")
    sus = contrasts[contrasts["outcome"] == "sus"].set_index("contrast")
    assert sus.loc["personalFull - static", "estimate"] == pytest.approx(10.0, abs=3.0)
    assert sus.loc["personalFull - static", "p_holm"] < 0.05
    assert (sus["p_holm"] >= sus["p"]).all()
    assert len(sus) == 4
    assert set(contrasts["outcome"]) >= {"sus", "seq", "log_time"}


# The whole evaluation run


# Power


def test_power_rises_with_n_and_falls_with_a_true_difference():
    rng = np.random.default_rng(1)
    low = tost_power(16, 12.0, 0.6, 5.0, 0.0, 4000, rng)
    high = tost_power(64, 12.0, 0.6, 5.0, 0.0, 4000, rng)
    shifted = tost_power(64, 12.0, 0.6, 5.0, 2.5, 4000, rng)
    assert low < high
    assert shifted < high


def test_power_matches_the_hand_calculation():
    """SD of differences 1, N = 36: non-central t theory gives about 0.80."""
    rng = np.random.default_rng(2)
    assert tost_power(36, 1.0, 0.5, 0.5, 0.0, 20000, rng) == pytest.approx(0.80, abs=0.03)


def test_tost_false_positive_rate_is_at_most_alpha_at_the_margin():
    rng = np.random.default_rng(3)
    assert tost_power(32, 1.0, 0.5, 0.5, 0.5, 20000, rng) <= 0.06


def test_power_table_covers_the_planned_grid_and_is_deterministic(config):
    cfg = config.model_copy(deep=True)
    cfg.power.simulations = 200
    first = power_table(cfg)
    assert set(first["n"]) == {16, 32, 48, 64}
    assert set(first["correlation"]) == {0.5, 0.6, 0.7}
    assert set(first["sd"]) == {12.0}
    assert cfg.evaluation.equivalence_margin == 5.0
    pd.testing.assert_frame_equal(first, power_table(cfg))
    assert set(required_n(first, 0.8).columns) >= {"sd", "correlation", "n_needed"}


# Prereg, loader and index


def test_prereg_comes_from_the_config_and_marks_open_items(config):
    cfg = config.model_copy(deep=True)
    cfg.power.simulations = 200
    text = build_prereg(cfg)
    assert "[confirm]" in text
    assert f"±{cfg.evaluation.equivalence_margin:g}" in text
    assert "N = 16" in text
    assert "N = 64" in text
    assert "N = [fill in]" in text
    assert "If N < 32" in text and "If N >= 32" in text
    assert "leave-one-out" in text
    assert "Brooke" in text and "Sauro" in text and "Anam" in text
    for word in ("Phase", "QUIS", "UES", "Session A", "Session B", "RQ5"):
        assert word not in text
    cfg.evaluation.equivalence_margin = 0.75
    assert "±0.75" in build_prereg(cfg)


def test_index_page_links_the_latest_runs(tmp_path: Path, monkeypatch):
    import hci.summary

    run = tmp_path / "output" / "preferences_abc_def"
    run.mkdir(parents=True)
    (run / "report.html").write_text("x")
    monkeypatch.setattr(hci.summary, "ANALYSIS_DIR", tmp_path)
    path = build_index()
    assert path.name == "index.html"
    assert "preferences_abc_def/report.html" in path.read_text()


def test_effect_sizes_divide_by_the_pooled_within_condition_sd():
    blocks = pd.DataFrame(
        {
            "condition": ["static"] * 3 + ["global"] * 3,
            "sus": [40.0, 50.0, 60.0, 60.0, 70.0, 80.0],
            "seq": [3.0, 4.0, 5.0, 5.0, 6.0, 7.0],
            "log_time": [5.0, 5.5, 6.0, 5.0, 5.5, 6.0],
        }
    )
    contrasts = pd.DataFrame(
        [{"outcome": "sus", "contrast": "global - static", "estimate": 20.0, "ci_low": 10.0, "ci_high": 30.0}]
    )
    friedman = pd.DataFrame([{"statistic": 9.0, "df": 3, "p": 0.03, "n": 10}])
    table = effect_sizes(contrasts, blocks, friedman, 4).set_index("measure")
    d = table.loc["d (pooled SD)"]
    assert d["pooled_sd"] == pytest.approx(10.0)
    assert (d["value"], d["ci_low"], d["ci_high"]) == pytest.approx((2.0, 1.0, 3.0))
    assert table.loc["Kendall's W", "value"] == pytest.approx(9.0 / (10 * 3))
