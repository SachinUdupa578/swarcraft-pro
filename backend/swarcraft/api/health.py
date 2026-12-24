"""Runtime dependency and host-capability health reporting."""

from __future__ import annotations

import importlib
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path
from typing import Any

from fastapi import APIRouter

from swarcraft.core.config import get_settings

router = APIRouter(tags=["system"])


def _binary_status(binary: str, version_args: tuple[str, ...]) -> dict[str, Any]:
    executable = shutil.which(binary)
    if executable is None:
        return {"available": False, "path": None, "version": None}
    try:
        completed = subprocess.run(
            [executable, *version_args],
            check=False,
            capture_output=True,
            text=True,
            timeout=2,
        )
        output = (completed.stdout or completed.stderr).strip().splitlines()
        version = output[0][:160] if output else None
    except (OSError, subprocess.TimeoutExpired):
        version = None
    return {"available": True, "path": executable, "version": version}


@lru_cache(maxsize=1)
def _gpu_status() -> dict[str, Any]:
    try:
        torch = importlib.import_module("torch")
    except (ImportError, OSError):
        return {"available": False, "runtime": None, "device_count": 0, "reason": "PyTorch unavailable"}

    try:
        available = bool(torch.cuda.is_available())
        count = int(torch.cuda.device_count()) if available else 0
        devices = [torch.cuda.get_device_name(index) for index in range(count)]
        return {
            "available": available,
            "runtime": str(torch.version.cuda) if torch.version.cuda else "cpu-only",
            "device_count": count,
            "devices": devices,
        }
    except (RuntimeError, OSError) as exc:
        return {"available": False, "runtime": None, "device_count": 0, "reason": str(exc)}


@router.get("/health")
async def health() -> dict[str, Any]:
    settings = get_settings()

    redis_status: dict[str, Any]
    try:
        redis_module = importlib.import_module("redis.asyncio")
        client = redis_module.from_url(
            settings.redis_url,
            socket_connect_timeout=1.5,
            socket_timeout=1.5,
            decode_responses=True,
        )
        try:
            await client.ping()
            redis_status = {"available": True}
        finally:
            await client.aclose()
    except Exception as exc:  # Redis is an external runtime dependency; expose its error safely.
        redis_status = {"available": False, "reason": type(exc).__name__}

    ffmpeg = _binary_status("ffmpeg", ("-version",))
    fluidsynth = _binary_status("fluidsynth", ("--version",))
    soundfont_path: Path = settings.soundfont_path
    soundfont = {
        "available": soundfont_path.is_file(),
        "path": str(soundfont_path),
        "format": soundfont_path.suffix.lower().lstrip("."),
    }
    user_soundfonts = [
        {
            "name": path.name,
            "path": str(path),
            "format": path.suffix.lower().lstrip("."),
            "size_bytes": path.stat().st_size,
        }
        for path in sorted(settings.soundfont_directory.glob("*"))
        if path.is_file() and path.suffix.lower() in {".sf2", ".sf3"}
    ]
    soundfonts_status = {
        "available": settings.soundfont_directory.is_dir(),
        "version": f"{len(user_soundfonts)} custom bank(s) found",
        "count": len(user_soundfonts),
        "user_supplied": user_soundfonts,
    }
    gpu = _gpu_status()

    required_checks = (redis_status, ffmpeg, fluidsynth, soundfont)
    healthy = all(bool(check.get("available")) for check in required_checks)
    return {
        "status": "healthy" if healthy else "degraded",
        "app": settings.app_name,
        "environment": settings.app_env,
        "services": {
            "redis": redis_status,
            "ffmpeg": ffmpeg,
            "fluidsynth": fluidsynth,
            "soundfont": soundfont,
            "soundfonts": soundfonts_status,
            "gpu": gpu,
        },
        "limits": {
            "source_upload_bytes": settings.max_source_upload_bytes,
            "export_upload_bytes": settings.max_export_upload_bytes,
            "audio_duration_seconds": settings.max_audio_duration_seconds,
        },
        "runtime": {"model_quality": settings.model_quality},
    }
