from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from hci.learning import (
    CENSORED,
    censored_median,
    corrected_ceiling,
    format_k,
    k90,
    not_meaningful,
    person_k90,
)
from hci.loo import make_split, split_rng
from hci.outputs import Report, Run, to_latex
from hci.questionnaire import N_DIMENSIONS, encode_answers

NEUTRAL = dict.fromkeys(
    ["prefTextSize", "prefTargetSize", "prefButtonStyle", "prefIconLabels", "prefContrast", "prefLayout", "prefGuidance"],
    "noPreference",
)


# k90 and its censoring


def test_k90_is_the_smallest_k_reaching_the_target():
    assert k90({5: 0.6, 10: 0.7, 20: 0.75, 30: 0.8, 50: 0.82}, 0.8) == 20  # the target is 0.72
    assert k90({5: 0.73, 10: 0.7}, 0.8) == 5


def test_k90_not_reached_is_censored_not_fifty():
    result = k90({5: 0.55, 10: 0.6, 20: 0.62, 30: 0.64, 50: 0.65}, 0.9)
    assert result == CENSORED
    assert np.isinf(result)
    assert format_k(result) == ">50"


def test_k90_reaching_at_fifty_is_fifty():
    assert k90({5: 0.55, 10: 0.6, 20: 0.62, 30: 0.64, 50: 0.81}, 0.9) == 50


def test_k90_can_be_zero_for_starting_points_defined_there():
    assert k90({0: 0.9, 5: 0.5}, 0.9) == 0


def test_censored_values_stay_at_the_top_of_the_median():
    assert censored_median(np.array([5.0, 10.0, CENSORED])) == 10
    assert censored_median(np.array([5.0, CENSORED, CENSORED])) == CENSORED
    assert censored_median(np.array([5.0, 10.0, 20.0, CENSORED])) == 15
    assert censored_median(np.array([5.0, 10.0, CENSORED, CENSORED])) == CENSORED


def test_person_k90_flags_ceilings_at_or_below_chance():
    curves = pd.DataFrame(
        {"participant": ["a", "a", "b", "b"], "start": "scratch", "k": [5, 10, 5, 10], "accuracy": [0.6, 0.7, 0.6, 0.7]}
    )
    table = person_k90(curves, pd.Series({"a": 0.5, "b": 0.7}), 0.9).set_index("participant")
    assert bool(table.loc["a", "not_meaningful"]) is True  # 0.9 * 0.5 = 0.45 is below chance
    assert bool(table.loc["b", "not_meaningful"]) is False
    assert table.loc["b", "k90"] == 10  # target 0.63
    assert not_meaningful(0.55) is True  # 0.495
    assert not_meaningful(0.6) is False
    assert not_meaningful(float("nan")) is True


@pytest.mark.parametrize(("consistency", "expected"), [(1.0, 1.0), (0.5, 0.5), (0.4, 0.5), (0.68, 0.8)])
def test_corrected_ceiling(consistency, expected):
    assert corrected_ceiling(consistency) == pytest.approx(expected)


def test_corrected_ceiling_inverts_test_retest_agreement():
    for p in (0.6, 0.75, 0.9):
        assert corrected_ceiling(p**2 + (1 - p) ** 2) == pytest.approx(p)
    assert np.isnan(corrected_ceiling(float("nan")))


# Questionnaire encoding


def test_no_preference_is_neutral_and_differs_from_the_reference_level():
    neutral = encode_answers(NEUTRAL)
    assert neutral.shape == (N_DIMENSIONS,)
    assert np.array_equal(neutral, np.zeros(N_DIMENSIONS))
    chose_list = encode_answers({**NEUTRAL, "prefTextSize": "standard"})  # the base level, still not neutral
    assert not np.array_equal(chose_list, neutral)
    assert chose_list[:3].sum() == pytest.approx(0)
    assert chose_list[0] == pytest.approx(2 / 3)


# Splits


def test_split_is_20_test_and_50_chronological_training_trials():
    test, pool = make_split(70, 20, split_rng(1, "P-001", 0))
    assert len(test) == 20
    assert len(pool) == 50
    assert np.array_equal(pool, np.sort(pool))
    assert not set(test) & set(pool)


def test_splits_depend_only_on_seed_participant_and_split():
    a = make_split(70, 20, split_rng(1, "P-001", 0))[0]
    assert np.array_equal(a, make_split(70, 20, split_rng(1, "P-001", 0))[0])
    assert not np.array_equal(a, make_split(70, 20, split_rng(1, "P-001", 1))[0])
    assert not np.array_equal(a, make_split(70, 20, split_rng(1, "P-002", 0))[0])


# Leave-one-out: no information about the held-out person may reach their starting point


# Starting points


# Output labelling


def test_runs_write_tables_and_reports(tmp_path: Path):
    run = Run(tmp_path)
    table = run.write_table("demo", pd.DataFrame({"a_b": [1.5], "c": [">50"]}), "A caption with 50%")
    assert table.name == "demo.csv"
    tex = (tmp_path / "tables" / "demo.tex").read_text()
    assert r"a\_b" in tex
    assert r"50\%" in tex
    report = Report(run, "Title")
    report.p("Body")
    path = report.write()
    assert path.name == "report.html"
    assert "Title" in path.read_text()
    assert (tmp_path / "report.md").exists()


def test_latex_escapes_special_characters():
    assert r"\textgreater{}50" in to_latex(pd.DataFrame({"k": [">50"]}), "x")
