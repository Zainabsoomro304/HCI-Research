"""The one-group design hinges on these: a participant's own data must never reach their global or cluster model."""

from __future__ import annotations

from dataclasses import replace

import numpy as np

from hci.conditions import restricted_argmax, unrestricted_argmax
from hci.encoding import ALL_CONFIG_IDS, BASE_CONFIG_ID, num_changed
from hci.model import Comparisons


def _flipped(data: Comparisons) -> Comparisons:
    return replace(data, y=1 - data.y)


def test_restriction_changes_the_argmax_when_the_best_config_is_outside_the_range():
    all_positive = np.full(10, 1.0)
    assert num_changed(unrestricted_argmax(all_positive)) == 7
    assert num_changed(restricted_argmax(all_positive, 2, 4)) == 4
    all_negative = np.full(10, -1.0)
    assert unrestricted_argmax(all_negative) == BASE_CONFIG_ID
    assert num_changed(restricted_argmax(all_negative, 2, 4)) == 2
    assert restricted_argmax(all_positive, 2, 4) in ALL_CONFIG_IDS
