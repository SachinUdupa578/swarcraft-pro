from __future__ import annotations

import numpy as np

from pathlib import Path

import mido

from swarcraft.core.schemas import Soundboard, TaalRequest, TaalPreviewRequest
from swarcraft.services.catalogue import instrument
from swarcraft.services.music import notes_to_midi
from swarcraft.services.taal import generate_bol_events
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


def test_monophonic_lead_decoder_reduces_simultaneous_octave_harmonic() -> None:
    frames = np.zeros((180, 88), dtype=np.float32)
    onsets = np.zeros_like(frames)
    # A monophonic bansuri line should not turn a simultaneous octave harmonic
    # into a second melody note.
    frames[10:140, 60 - 21] = 0.82
    frames[10:140, 72 - 21] = 0.62
    onsets[10, 60 - 21] = 0.95
    onsets[10, 72 - 21] = 0.90

    notes = _decode_polyphonic_note_activations(
        frames, onsets, 0.01, 1.8, min_pitch=48, max_pitch=84, max_polyphony=1
    )
    assert [note["pitch"] for note in notes] == [60]


def test_polyphonic_decoder_does_not_octave_wrap_out_of_range_notes() -> None:
    frames = np.zeros((120, 88), dtype=np.float32)
    onsets = np.zeros_like(frames)
    # MIDI 96 is above this selected instrument's maximum 84.
    frames[8:90, 96 - 21] = 0.9
    onsets[8, 96 - 21] = 0.95
    notes = _decode_polyphonic_note_activations(
        frames, onsets, 0.01, 1.2, min_pitch=48, max_pitch=84
    )
    assert notes == []


def test_tabla_theka_uses_actual_sf2_bol_keys_and_full_default_pattern() -> None:
    tabla = instrument("tabla")
    assert tabla["file"] == "Tabla.sf2"
    assert tabla["midi_channel"] == 0
    assert tabla["playable_range"] == [60, 88]
    events = generate_bol_events("keherva", tabla, 120, bars=2, tonic=60)
    # Eight matras per cycle, with all strokes present in both cycles.
    assert len({event.matra for event in events}) == 16
    assert all(event.start >= 0 and event.end > event.start for event in events)
    assert all(60 <= event.pitch <= 88 for event in events)
    first_dha = [event.pitch for event in events if event.bol == "Dha" and event.matra == 0]
    assert first_dha == [73, 82]


def test_tabla_midi_uses_sample_keys_on_melodic_channel(tmp_path: Path) -> None:
    midi_path = tmp_path / "tabla.mid"
    notes_to_midi(
        [{"start": 0.0, "end": 0.25, "pitch": 73, "velocity": 96, "bol": "Ge", "bends": []}],
        "tabla", midi_path, bpm=120,
    )
    midi = mido.MidiFile(midi_path)
    messages = [message for track in midi.tracks for message in track]
    assert any(message.type == "program_change" and message.channel == 0 and message.program == 0 for message in messages)
    assert any(message.type == "note_on" and message.channel == 0 and message.note == 73 for message in messages)
    assert not any(message.type == "note_on" and message.channel == 9 for message in messages)


def test_taal_request_accepts_exact_phrase_duration() -> None:
    request = TaalRequest(
        project_id="project", taal_id="keherva", bpm=120, bars=2,
        duration_seconds=3.25, target_track_id="percussion-destination",
        variation=False,
    )
    assert request.duration_seconds == 3.25
    preview = TaalPreviewRequest(taal_id="dadra", bpm=108)
    assert preview.taal_id == "dadra"
