"""Environment-backed configuration with strict local-origin validation."""

from __future__ import annotations

import os
from urllib.parse import urlsplit
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path


def _csv_values(value: str | None, default: tuple[str, ...]) -> tuple[str, ...]:
    if value is None:
        return default
    return tuple(part.strip() for part in value.split(",") if part.strip())


@dataclass(frozen=True, slots=True)
class Settings:
    app_name: str
    app_env: str
    log_level: str
    redis_url: str
    database_path: Path
    project_data_dir: Path
    model_cache_dir: Path
    soundfont_path: Path
    soundfont_directory: Path
    cors_origins: tuple[str, ...]
    allowed_hosts: tuple[str, ...]
    max_source_upload_bytes: int
    max_export_upload_bytes: int
    max_audio_duration_seconds: int
    model_quality: str

    @classmethod
    def from_environment(cls) -> "Settings":
        cors_origins = _csv_values(
            os.getenv("CORS_ORIGINS"),
            ("http://localhost:3000", "http://127.0.0.1:3000"),
        )
        if "*" in cors_origins:
            raise ValueError("CORS_ORIGINS must list explicit origins; wildcard origins are forbidden")
        for origin in cors_origins:
            parsed_origin = urlsplit(origin)
            if (
                parsed_origin.scheme not in {"http", "https"}
                or not parsed_origin.netloc
                or parsed_origin.path not in {"", "/"}
                or parsed_origin.query
                or parsed_origin.fragment
                or parsed_origin.username is not None
                or parsed_origin.password is not None
            ):
                raise ValueError(f"CORS entry is not a valid origin: {origin!r}")

        allowed_hosts = _csv_values(
            os.getenv("ALLOWED_HOSTS"),
            ("localhost", "127.0.0.1", "backend", "testserver"),
        )
        if not allowed_hosts or "*" in allowed_hosts:
            raise ValueError("ALLOWED_HOSTS must list explicit host names")

        model_quality = os.getenv("MODEL_QUALITY", "fast").strip().lower()
        if model_quality not in {"fast", "best"}:
            raise ValueError("MODEL_QUALITY must be 'fast' or 'best'")

        source_limit = int(os.getenv("MAX_SOURCE_UPLOAD_BYTES", "100000000"))
        export_limit = int(os.getenv("MAX_EXPORT_UPLOAD_BYTES", "536870912"))
        duration_limit = int(os.getenv("MAX_AUDIO_DURATION_SECONDS", "900"))
        if min(source_limit, export_limit, duration_limit) <= 0:
            raise ValueError("Upload byte limits and audio duration must be positive")

        return cls(
            app_name=os.getenv("APP_NAME", "SwarCraft Pro"),
            app_env=os.getenv("APP_ENV", "development"),
            log_level=os.getenv("LOG_LEVEL", "INFO").upper(),
            redis_url=os.getenv("REDIS_URL", "redis://redis:6379/0"),
            database_path=Path(os.getenv("DATABASE_PATH", "/app/data/swarcraft.sqlite3")),
            project_data_dir=Path(os.getenv("PROJECT_DATA_DIR", "/app/data")),
            model_cache_dir=Path(os.getenv("MODEL_CACHE_DIR", "/app/models")),
            soundfont_path=Path(
                os.getenv("SOUNDFONT_PATH", "/usr/share/sounds/sf2/FluidR3_GM.sf2")
            ),
            soundfont_directory=Path(os.getenv("SOUNDFONT_DIR", "/app/soundfonts")),
            cors_origins=cors_origins,
            allowed_hosts=allowed_hosts,
            max_source_upload_bytes=source_limit,
            max_export_upload_bytes=export_limit,
            max_audio_duration_seconds=duration_limit,
            model_quality=model_quality,
        )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings.from_environment()
