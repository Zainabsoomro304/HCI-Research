from __future__ import annotations

from pathlib import Path

import pytest

from hci.config import ANALYSIS_DIR
from hci.io import ExportError, load_export


def test_not_a_zip(tmp_path: Path):
    path = tmp_path / "export.zip"
    path.write_text("nope")
    with pytest.raises(ExportError, match="not a ZIP"):
        load_export(path)


DEMO_EXPORT = ANALYSIS_DIR / "data" / "demo_export.zip"


@pytest.mark.skipif(
    not DEMO_EXPORT.exists(), reason="optional: an export downloaded from the local platform's demo data"
)
def test_a_real_platform_export_loads():
    export = load_export(DEMO_EXPORT)
    assert len(export.participants) > 0
    assert export.comparison_trials["choice"].notna().any()
