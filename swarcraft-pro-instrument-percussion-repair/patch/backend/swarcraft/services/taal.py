"""Taal rhythm scheduling, section-aware variations, and mathematically exact tihais."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from swarcraft.services.catalogue import taal as get_taal


@dataclass(frozen=True, slots=True)
class BolEvent:
    start: float
    end: float
    bol: str
    matra: int
    subdivision: int
    pitch: int


def expand_bol(bol: str | list[str]) -> list[str]:
    return [bol] if isinstance(bol, str) else list(bol)


def matra_duration(bpm: float) -> float:
    if bpm <= 0:
        raise ValueError("BPM must be positive")
    return 60.0 / bpm


def section_kind_at_bar(bar: int, sections: list[dict[str, Any]]) -> str:
    for section in sections:
        if int(section["startBar"]) <= bar < int(section["endBar"]):
            return str(section["kind"])
    return "verse"


def tihai_start(cycle_length: int, phrase_matras: int, gap_matras: int, sam_index: int | None = None) -> int:
    """Return absolute zero-based start; final stroke is exactly on next sam S."""
    if cycle_length <= 0 or phrase_matras <= 0 or gap_matras < 0:
        raise ValueError("cycle_length and phrase_matras must be positive; gap cannot be negative")
    sam = cycle_length if sam_index is None else sam_index
    if sam < 0:
        raise ValueError("sam index cannot be negative")
    return sam - (3 * phrase_matras + 2 * gap_matras - 1)


def tihai_strokes(cycle_length: int, phrase_matras: int, gap_matras: int, sam_index: int | None = None) -> list[int]:
    start = tihai_start(cycle_length, phrase_matras, gap_matras, sam_index)
    strokes: list[int] = []
    for repetition in range(3):
        phrase_start = start + repetition * (phrase_matras + gap_matras)
        strokes.extend(range(phrase_start, phrase_start + phrase_matras))
    return strokes


def _bol_map(instrument: dict[str, Any]) -> dict[str, int | list[int]]:
    mapping = instrument.get("bol_to_midi")
    if not isinstance(mapping, dict) or not mapping:
        raise ValueError(f"Instrument {instrument['id']} has no percussion bol map")
    result: dict[str, int | list[int]] = {}
    for key, value in mapping.items():
        if isinstance(value, list):
            pitches = [int(item) for item in value]
            if not pitches:
                raise ValueError(f"Percussion bol {key!r} has an empty MIDI mapping")
            result[str(key)] = pitches
        else:
            result[str(key)] = int(value)
    return result


def generate_bol_events(
    taal_id: str,
    instrument: dict[str, Any],
    bpm: float,
    bars: int,
    tonic: int,
    sections: list[dict[str, Any]] | None = None,
    variation: bool = False,
) -> list[BolEvent]:
    spec = get_taal(taal_id)
    if bars < 1 or bpm <= 0:
        raise ValueError("bars and BPM must be positive")
    bol_map = _bol_map(instrument)
    cycle = int(spec["matras"])
    bar_seconds = cycle * matra_duration(bpm)
    total_matras = cycle * bars
    native_pitch = int(instrument.get("native_pitch", 60))
    # Tabla SF2 uses fixed sample-key mappings (C4..E6); transposing those
    # MIDI keys changes the stroke identity, not the tabla's musical tonic.
    # Tonal transposition is only relevant to pitched percussion stand-ins.
    tonic_shift = 0 if instrument.get("id") == "tabla" else int(tonic) - native_pitch
    min_pitch, max_pitch = (int(v) for v in instrument.get("playable_range", [0, 127]))
    sections = sections or []
    events: list[BolEvent] = []
    for matra_index in range(total_matras):
        bar = matra_index // cycle
        kind = section_kind_at_bar(bar, sections)
        bol_value = spec["theka"][matra_index % cycle]
        bols = expand_bol(bol_value)
        if variation and kind in {"chorus", "bridge"}:
            if taal_id in {"keherva", "dadra"} and (matra_index // cycle) % 2 == 1:
                bols = (bols + ["Ka", "Dhi", "Na"])[:len(bols)]
            elif len(bols) == 1 and matra_index % 2 == 1:
                bols = [bols[0], "Ge" if matra_index % 4 else "Na"]
        elif variation and kind in {"intro", "outro"} and matra_index % cycle not in {0, cycle - 1}:
            if matra_index % 2 == 1:
                continue

        # Do not thin ordinary theka strokes by default. The earlier verse
        # branch silently removed every other matra, making the generated loop
        # feel like scattered drum hits instead of a recognisable taal cycle.
        duration = matra_duration(bpm) / len(bols)
        for subdivision, bol in enumerate(bols):
            if bol not in bol_map:
                raise ValueError(f"No Tabla/SoundFont mapping for bol {bol!r}")
            raw_pitches = bol_map[bol]
            pitches = raw_pitches if isinstance(raw_pitches, list) else [raw_pitches]
            start = matra_index * matra_duration(bpm) + subdivision * duration
            for pitch_value in pitches:
                pitch = int(pitch_value) + tonic_shift
                pitch = max(min_pitch, min(max_pitch, pitch))
                events.append(BolEvent(
                    start,
                    start + duration * 0.82,
                    bol,
                    matra_index,
                    subdivision,
                    pitch,
                ))
    return events


def validate_taal_catalogue() -> None:
    for item in ("teentaal", "keherva", "dadra", "rupak", "jhaptaal", "ektaal", "adi"):
        spec = get_taal(item)
        if sum(int(value) for value in spec["vibhag"]) != int(spec["matras"]):
            raise ValueError(f"{item} vibhag sum does not equal matras")
        if len(spec["theka"]) != int(spec["matras"]):
            raise ValueError(f"{item} theka count does not equal matras")
        for bol in spec["theka"]:
            if not isinstance(bol, (str, list)) or (isinstance(bol, list) and not bol):
                raise ValueError(f"{item} has an invalid subdivision")
