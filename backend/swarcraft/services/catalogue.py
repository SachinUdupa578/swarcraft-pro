"""Read-only, schema-checked music catalogues bundled with the application."""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

DATA_DIR = Path(__file__).resolve().parents[1] / "data"


@lru_cache(maxsize=3)
def _read_catalogue(name: str) -> dict[str, Any]:
    path = DATA_DIR / name
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Music catalogue {name} cannot be loaded") from exc
    if not isinstance(payload, dict):
        raise RuntimeError(f"Music catalogue {name} must contain an object")
    return payload


def instruments() -> list[dict[str, Any]]:
    from swarcraft.core.config import get_settings
    custom_path = get_settings().soundfont_directory / "instruments.json"
    if custom_path.is_file():
        try:
            payload = json.loads(custom_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise RuntimeError("soundfonts/instruments.json is invalid") from exc
    else:
        payload = _read_catalogue("instruments.json")
    values = payload.get("instruments", [])
    if not isinstance(values, list):
        raise RuntimeError("Instrument catalogue must contain an instruments array")

    # Optional, user-provided Indian Ensemble bank. Polyphone lists this bank
    # with an attribution-required licence and five named presets. Never
    # download or redistribute it automatically: users obtain it from the
    # source page and place the file in soundfonts/ themselves.
    indian_ensemble = get_settings().soundfont_directory / "Indian Ensemble.sf2"
    if indian_ensemble.is_file():
        indian_presets = {
            "tanpura": 0,  # Tamboura/Tabla
            "sarangi": 1,  # Sarangi Riffs C
            "sitar": 2,
            "sarod": 4,
        }
        for value in values:
            preset = indian_presets.get(str(value.get("id")))
            if preset is not None:
                value["file"] = "Indian Ensemble.sf2"
                value["bank"] = 0
                value["program"] = preset
                value["stand_in"] = False
                value["licence"] = (
                    "Indian Ensemble.sf2 by E-mu Sound Central; attribution required; "
                    "see the Polyphone source page and its licence terms"
                )

    return [dict(value) for value in values]


def instrument(instrument_id: str) -> dict[str, Any]:
    for value in instruments():
        if value.get("id") == instrument_id:
            return value
    raise KeyError(f"Unknown instrument: {instrument_id}")


def ragas() -> list[dict[str, Any]]:
    return [dict(value) for value in _read_catalogue("ragas.json").get("ragas", [])]


def taals() -> list[dict[str, Any]]:
    return [dict(value) for value in _read_catalogue("taals.json").get("taals", [])]


def taal(taal_id: str) -> dict[str, Any]:
    for value in taals():
        if value.get("id") == taal_id:
            return value
    raise KeyError(f"Unknown taal: {taal_id}")
