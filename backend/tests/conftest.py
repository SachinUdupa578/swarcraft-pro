from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def api_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    data_dir = tmp_path / "data"
    soundfont_dir = tmp_path / "soundfonts"
    data_dir.mkdir()
    soundfont_dir.mkdir()
    monkeypatch.setenv("DATABASE_PATH", str(data_dir / "swarcraft.sqlite3"))
    monkeypatch.setenv("PROJECT_DATA_DIR", str(data_dir))
    monkeypatch.setenv("MODEL_CACHE_DIR", str(tmp_path / "models"))
    monkeypatch.setenv("SOUNDFONT_DIR", str(soundfont_dir))
    monkeypatch.setenv("SOUNDFONT_PATH", str(tmp_path / "FluidR3_GM.sf2"))
    monkeypatch.setenv("REDIS_URL", "redis://127.0.0.1:6399/15")
    monkeypatch.setenv("CORS_ORIGINS", "http://localhost:3000")
    monkeypatch.setenv("ALLOWED_HOSTS", "testserver,localhost")

    from swarcraft.core.config import get_settings
    get_settings.cache_clear()
    from swarcraft.api.main import app

    with TestClient(app) as client:
        yield client
    get_settings.cache_clear()
