"""Applies the cleaning rules from config. Nothing is dropped silently: every rule adds a line to the exclusion log."""

from __future__ import annotations

from dataclasses import dataclass, field

import pandas as pd

from hci.config import Config
from hci.io import Export

_STATUS_COLUMN = {"comparison": "comparison_status"}


@dataclass
class LogEntry:
    rule: str
    unit: str  # "participants" or "trials"
    count: int
    action: str  # "excluded" or "flagged"
    ids: list[str] = field(default_factory=list)


@dataclass
class CleanData:
    """`main` holds the answered main trials of eligible participants in chronological order."""

    participants: pd.DataFrame
    main: pd.DataFrame
    repeats: pd.DataFrame
    log: list[LogEntry]
    warnings: list[str]

    def codes(self) -> list[str]:
        return list(self.participants["participant_code"])


def _flag(df: pd.DataFrame, column: str) -> pd.Series:
    return df[column].fillna(False).astype(bool)


def _repeat_pairs(trials: pd.DataFrame, half_boundary: int) -> pd.DataFrame:
    answered = trials[trials["choice"].notna()]
    originals = answered.set_index("trial_id")["chosen_clip_id"]
    repeats = answered[_flag(answered, "is_repeat")].copy()
    repeats["original_choice_clip"] = repeats["repeat_of_trial_id"].map(originals)
    repeats = repeats[repeats["original_choice_clip"].notna()]
    repeats["consistent"] = (repeats["chosen_clip_id"] == repeats["original_choice_clip"]).astype(int)
    repeats["half"] = (repeats["trial_index"] > half_boundary).map({False: "first", True: "second"})
    columns = ["participant_code", "group", "trial_id", "repeat_of_trial_id", "trial_index", "repeat_gap", "half",
               "consistent", "rt_ms"]  # fmt: skip
    return repeats[columns].reset_index(drop=True)


def sensitivity_label(config: Config) -> str | None:
    """Which participants a sensitivity configuration leaves out, or None for the primary analysis."""
    left_out = []
    if not config.study.include_earlier_protocol:
        left_out.append("participants flagged protocol = earlier-version")
    if config.cleaning.exclude_attention_failures:
        left_out.append("participants who missed an attention check")
    return "Sensitivity analysis: " + " and ".join(left_out) + " left out." if left_out else None


def clean(
    export: Export,
    config: Config,
    *,
    exclude_earlier_protocol: bool | None = None,
) -> CleanData:
    """The keyword override serves the sensitivity analysis: participants whose Session 1 followed an earlier version
    of the protocol left out (or kept in). Attention-check trials (only in sessions started before 2026-11-23) are
    not main trials; participants who missed one are flagged, and left out only when
    cleaning.exclude_attention_failures is set (a sensitivity analysis)."""
    rules = config.cleaning
    if exclude_earlier_protocol is None:
        exclude_earlier_protocol = not config.study.include_earlier_protocol
    log: list[LogEntry] = []
    warnings: list[str] = []

    types = config.study.comparison_session_types
    all_trials = export.comparison_trials
    other = all_trials[~all_trials["session_type"].isin(types)]
    if len(other):
        log.append(LogEntry(f"session type not in {types}", "trials", len(other), "excluded"))
    trials = all_trials[all_trials["session_type"].isin(types)].copy()

    has_trials = export.participants["participant_code"].isin(trials["participant_code"])
    participants = export.participants[has_trials].copy()
    if (~has_trials).any():
        ids = list(export.participants.loc[~has_trials, "participant_code"])
        log.append(
            LogEntry("no comparison trials in the analysed session type", "participants", len(ids), "excluded", ids)
        )

    withdrawn = participants["withdrawn_at"].notna()
    if withdrawn.any():
        ids = list(participants.loc[withdrawn, "participant_code"])
        log.append(LogEntry("withdrawn", "participants", len(ids), "excluded", ids))
        participants = participants[~withdrawn]
        trials = trials[trials["participant_code"].isin(participants["participant_code"])]

    earlier = participants["protocol"].fillna("current").astype(str) != "current"
    if earlier.any():
        ids = list(participants.loc[earlier, "participant_code"])
        action = "excluded" if exclude_earlier_protocol else "flagged"
        log.append(LogEntry("earlier protocol version", "participants", len(ids), action, ids))
        if exclude_earlier_protocol:
            participants = participants[~earlier]
            trials = trials[trials["participant_code"].isin(participants["participant_code"])]

    total = participants["attention_total"].fillna(0).astype(int)
    failed = (total > 0) & (participants["attention_correct"].fillna(0).astype(int) < total)
    if failed.any():
        ids = list(participants.loc[failed, "participant_code"])
        action = "excluded" if rules.exclude_attention_failures else "flagged"
        log.append(LogEntry("missed an attention check", "participants", len(ids), action, ids))
        if rules.exclude_attention_failures:
            participants = participants[~failed]
            trials = trials[trials["participant_code"].isin(participants["participant_code"])]

    if rules.require_completed_session:
        done = pd.Series(False, index=participants.index)
        for t in types:
            done |= (participants[_STATUS_COLUMN[t]] == "completed").fillna(False).astype(bool)
        ids = list(participants.loc[~done, "participant_code"])
        if ids:
            log.append(LogEntry("comparison session not completed", "participants", len(ids), "excluded", ids))
        participants = participants[done]
        trials = trials[trials["participant_code"].isin(participants["participant_code"])]

    if rules.drop_practice:
        practice = _flag(trials, "is_practice")
        log.append(LogEntry("practice trials", "trials", int(practice.sum()), "excluded"))
        trials = trials[~practice]

    unanswered = trials["choice"].isna()
    if unanswered.any():
        log.append(LogEntry("unanswered trials", "trials", int(unanswered.sum()), "excluded"))

    is_fast = (trials["rt_ms"] < rules.fast_rt_ms).fillna(False).astype(bool)
    trials = trials.assign(fast_rt=is_fast)
    action = "excluded" if rules.exclude_fast_rt else "flagged"
    log.append(LogEntry(f"RT < {rules.fast_rt_ms} ms", "trials", int(is_fast.sum()), action))
    answered = trials[trials["choice"].notna()]
    if rules.exclude_fast_rt:
        answered = answered[~answered["fast_rt"]]

    not_main = _flag(answered, "is_practice") | _flag(answered, "is_repeat") | _flag(answered, "is_attention_check")
    main = answered[~not_main].sort_values(["participant_code", "seq"]).reset_index(drop=True)

    repeats = _repeat_pairs(trials, rules.fatigue_half_boundary)
    tally = repeats.groupby("participant_code")["consistent"].agg(n_consistent="sum", n_repeats="count")
    participants = participants.merge(tally, left_on="participant_code", right_index=True, how="left")
    participants["self_consistency"] = participants["n_consistent"] / participants["n_repeats"]
    exported = participants["repeats_consistent"].astype("Float64").fillna(-1).to_numpy(float)
    if rules.require_completed_session and (exported != participants["n_consistent"].fillna(-1).to_numpy(float)).any():
        warnings.append("Self-consistency differs from participants.csv for some participants.")

    return CleanData(
        participants=participants.reset_index(drop=True),
        main=main,
        repeats=repeats,
        log=log,
        warnings=warnings,
    )
