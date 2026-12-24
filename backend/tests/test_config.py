from __future__ import annotations

import pytest

from swarcraft.core.config import Settings


def test_local_origins_and_limits_are_loaded(monkeypatch):
    monkeypatch.setenv("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000")
    monkeypatch.setenv("MAX_SOURCE_UPLOAD_BYTES", "100000000")
    monkeypatch.setenv("MAX_EXPORT_UPLOAD_BYTES", "536870912")
    settings = Settings.from_environment()

    assert settings.cors_origins == (
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    )
    assert settings.max_source_upload_bytes == 100 * 1000 * 1000
    assert settings.max_export_upload_bytes == 512 * 1024 * 1024
    assert settings.max_audio_duration_seconds == 900


def test_wildcard_cors_is_rejected(monkeypatch):
    monkeypatch.setenv("CORS_ORIGINS", "*")
    with pytest.raises(ValueError, match="wildcard"):
        Settings.from_environment()


def test_invalid_model_quality_is_rejected(monkeypatch):
    monkeypatch.setenv("MODEL_QUALITY", "turbo")
    with pytest.raises(ValueError, match="MODEL_QUALITY"):
        Settings.from_environment()


def test_cors_origin_with_path_is_rejected(monkeypatch):
    monkeypatch.setenv("CORS_ORIGINS", "http://localhost:3000/studio")
    with pytest.raises(ValueError, match="valid origin"):
        Settings.from_environment()


def test_non_positive_upload_limit_is_rejected(monkeypatch):
    monkeypatch.setenv("MAX_EXPORT_UPLOAD_BYTES", "0")
    with pytest.raises(ValueError, match="must be positive"):
        Settings.from_environment()
