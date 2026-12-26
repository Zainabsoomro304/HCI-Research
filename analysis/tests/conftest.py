from __future__ import annotations

import pytest

from hci.config import Config, load_config


@pytest.fixture(scope="session")
def config() -> Config:
    return load_config()
