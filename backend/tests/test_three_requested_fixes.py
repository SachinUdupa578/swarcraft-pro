from __future__ import annotations

import numpy as np

from swarcraft.core.schemas import Soundboard
from swarcraft.services.audio import (
    _decode_polyphonic_note_activations,
    detect_taal_from_beat_strengths,
)


def test_polyphonic_decoder_keeps_overlapping_notes_and_chords() -> None:
    frame_count = 160
    frames = np.zeros((frame_count, 88), dtype=np.float32)
    onsets = np.zeros_like(frames)

    # A C-major triad, with the G entering after the first two notes.
    for midi_pitch, start, end in ((60, 5, 92), (64, 5, 92), (67, 48, 130)):
        pitch_index = midi_pitch - 21
        frames[start:end, pitch_index] = 0.82
        onsets[start, pitch_index] = 0.94

    notes = _decode_polyphonic_note_activations(
        frames, onsets, frame_seconds=0.01, duration=1.6
    )

    assert {note["pitch"] for note in notes} == {60, 64, 67}
    c4 = next(note for note in notes if note["pitch"] == 60)
    e4 = next(note for note in notes if note["pitch"] == 64)
    g4 = next(note for note in notes if note["pitch"] == 67)
    assert abs(c4["start"] - e4["start"]) < 0.02
    assert g4["start"] > c4["start"] + 0.3
    assert g4["start"] < c4["end"]  # overlapping notes remain polyphonic


def test_taal_estimator_recognises_repeating_keherva_accent_cycle() -> None:
    pattern = [1.0, 0.15, 0.20, 0.18, 0.85, 0.18, 0.20, 0.15]
    result = detect_taal_from_beat_strengths(pattern * 8)
    assert result["id"] == "keherva"
    assert result["confidence"] > 0.25
    assert result["method"] == "beat-accent heuristic"


def test_taal_estimator_recognises_dadra_cycle() -> None:
    pattern = [1.0, 0.18, 0.18, 0.82, 0.16, 0.17]
    result = detect_taal_from_beat_strengths(pattern * 8)
    assert result["id"] == "dadra"


def test_taal_estimator_recognises_teentaal_cycle_not_its_eight_beat_half() -> None:
    pattern = [1.0, 0.10, 0.12, 0.10, 0.80, 0.12, 0.10, 0.10,
               0.35, 0.10, 0.10, 0.10, 0.78, 0.10, 0.10, 0.10]
    result = detect_taal_from_beat_strengths(pattern * 8)
    assert result["id"] == "teentaal"


def test_taal_estimator_returns_explicit_low_confidence_fallback_for_short_audio() -> None:
    result = detect_taal_from_beat_strengths([0.0, 1.0, 0.0, 0.2, 0.0])
    assert result["id"] == "keherva"
    assert result["fallback"] is True
    assert result["confidence"] < 0.2


def test_soundboard_schema_persists_auto_taal_metadata() -> None:
    board = Soundboard(
        id="A",
        name="Soundboard A",
        taalId="dadra",
        taalConfidence=0.73,
        taalSource="auto",
    )
    assert board.taalId == "dadra"
    assert board.taalConfidence == 0.73
    assert board.taalSource == "auto"
