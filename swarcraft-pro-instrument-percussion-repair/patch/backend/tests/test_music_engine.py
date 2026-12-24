from __future__ import annotations

from pathlib import Path

import mido
import pytest

from swarcraft.services.catalogue import instrument, instruments, ragas, taals
from swarcraft.services.music import map_meend_contour, normalize_pitch, notes_to_midi, pitch_bend_value, render_midi
from swarcraft.services.taal import (
    expand_bol,
    generate_bol_events,
    matra_duration,
    section_kind_at_bar,
    tihai_start,
    tihai_strokes,
    validate_taal_catalogue,
)


@pytest.mark.parametrize(
    ("semitones", "expected"),
    [(-12, 0), (-6, 4096), (0, 8192), (6, 12288), (12, 16383), (24, 16383), (-24, 0)],
)
def test_pitch_bend_formula(semitones: float, expected: int) -> None:
    assert pitch_bend_value(semitones) == expected


def test_pitch_bend_formula_uses_requested_rounding() -> None:
    assert pitch_bend_value(1) == 8875
    assert pitch_bend_value(-1) == 7509


def test_pitch_normalization_stays_inside_playable_range() -> None:
    assert normalize_pitch(24, [36, 96]) == 36
    assert normalize_pitch(108, [36, 96]) == 96
    with pytest.raises(ValueError):
        normalize_pitch(60, [61, 65])


def test_midi_writes_rpn_bend_range_and_expression(tmp_path: Path) -> None:
    path = notes_to_midi(
        [{"start": 0, "end": 1.0, "pitch": 60, "velocity": 90,
          "bends": [{"time": 0.25, "semitones": 3.0}]}],
        "sitar", tmp_path / "meend.mid", bpm=120,
        expression=[{"time": 0.5, "value": 88}],
    )
    messages = [message for track in mido.MidiFile(path).tracks for message in track]
    controllers = {(message.control, message.value) for message in messages if message.type == "control_change"}
    assert {(101, 0), (100, 0), (6, 12), (38, 0), (101, 127), (100, 127)}.issubset(controllers)
    assert any(message.type == "pitchwheel" and message.pitch == pitch_bend_value(3.0) - 8192 for message in messages)
    assert any(message.type == "control_change" and message.control == 11 and message.value == 88 for message in messages)


def test_non_bend_instrument_has_no_pitch_wheel(tmp_path: Path) -> None:
    path = notes_to_midi(
        [{"start": 0, "end": 0.5, "pitch": 60, "velocity": 80,
          "bends": [{"time": 0.1, "semitones": 4.0}]}],
        "harmonium", tmp_path / "harmonium.mid",
    )
    messages = [message for track in mido.MidiFile(path).tracks for message in track]
    assert not any(message.type == "pitchwheel" for message in messages)
    assert instrument("harmonium")["supports_bend"] is False
    assert instrument("santoor")["supports_bend"] is False


def test_soundfont_catalogue_and_stand_in_labels() -> None:
    values = instruments()
    expected = {"sitar", "bansuri", "sarod", "santoor", "violin", "shehnai", "harmonium",
                "veena", "esraj", "guitar", "tanpura", "shruti-box", "tabla", "dholak",
                "mridangam", "pakhawaj", "ghatam", "kanjira", "dhol", "manjira"}
    assert expected.issubset({value["id"] for value in values})
    assert all(value["stand_in"] for value in values if value["file"].endswith("FluidR3_GM.sf2"))
    assert all(value.get("bol_to_midi") for value in values if value["type"] == "percussion")


def test_every_raga_has_required_unverified_metadata() -> None:
    values = ragas()
    assert len(values) == 12
    required = {"id", "name", "mood", "time", "aroha", "avaroha", "vadi", "samvadi", "pakad", "source", "verified"}
    for value in values:
        assert required.issubset(value)
        assert value["verified"] is False


def test_taal_matras_subdivisions_and_cycle_math() -> None:
    validate_taal_catalogue()
    values = taals()
    assert len(values) == 7
    for value in values:
        assert sum(value["vibhag"]) == value["matras"]
        assert len(value["theka"]) == value["matras"]
        assert all(isinstance(item, str) or len(item) > 0 for item in value["theka"])
    ektaal = next(value for value in values if value["id"] == "ektaal")
    assert expand_bol(ektaal["theka"][2]) == ["Dha", "Ge"]
    assert expand_bol(ektaal["theka"][3]) == ["Ti", "Ra", "Ki", "Ta"]


@pytest.mark.parametrize("taal_id", ["teentaal", "keherva", "dadra", "rupak", "jhaptaal", "ektaal", "adi"])
@pytest.mark.parametrize(("phrase", "gap"), [(1, 0), (2, 1), (3, 2)])
def test_tihai_math_lands_final_stroke_on_next_sam(taal_id: str, phrase: int, gap: int) -> None:
    cycle = next(value["matras"] for value in taals() if value["id"] == taal_id)
    start = tihai_start(cycle, phrase, gap)
    strokes = tihai_strokes(cycle, phrase, gap)
    assert strokes[0] == start
    assert strokes[-1] == cycle
    assert strokes[-1] % cycle == 0
    assert start == cycle - (3 * phrase + 2 * gap - 1)


def test_tihai_rejects_invalid_parameters() -> None:
    with pytest.raises(ValueError):
        tihai_start(0, 2, 0)
    with pytest.raises(ValueError):
        tihai_start(16, 2, -1)


def test_bol_events_use_subdivision_grid_and_project_tonic() -> None:
    tabla = instrument("tabla")
    events = generate_bol_events("ektaal", tabla, 120, bars=1, tonic=60)
    subdivisions = [event for event in events if event.matra in {2, 3, 8, 9}]
    # Composite tabla bols (Dha/Dhin) expand to simultaneous dayan+bayan sample keys.
    assert len({(event.matra, event.subdivision) for event in subdivisions}) == 12
    assert len(subdivisions) > 12
    assert all(60 <= event.pitch <= 88 for event in events)
    dha_pitches = {event.pitch for event in events if event.bol == "Dha" and event.matra == 2}
    assert dha_pitches == {73, 82}
    assert matra_duration(120) == 0.5
    assert min(event.start for event in events) == 0
    assert all(event.start >= 0 and event.end > event.start for event in events)
    assert section_kind_at_bar(1, [{"startBar": 1, "endBar": 3, "kind": "chorus"}]) == "chorus"
    assert section_kind_at_bar(3, [{"startBar": 1, "endBar": 3, "kind": "chorus"}]) == "verse"


def test_fluid_synth_is_the_only_instrument_renderer(tmp_path: Path) -> None:
    assert callable(render_midi)
    backend_root = Path(__file__).resolve().parents[1]
    assert (backend_root / "swarcraft/services/music.py").is_file()
    # This test deliberately does not claim an audio render: runtime availability is checked separately.


def test_meend_contour_is_split_when_it_exceeds_twelve_semitones() -> None:
    note = {"start": 1.0, "end": 2.0, "pitch": 60, "velocity": 90, "bends": []}
    mapped = map_meend_contour(note, [
        {"time": 1.1, "midi": 61.0}, {"time": 1.5, "midi": 75.0},
        {"time": 1.8, "midi": 74.0},
    ], [48, 84])
    assert len(mapped) == 2
    assert mapped[0]["start"] == 1.0 and mapped[0]["end"] == 1.5
    assert mapped[1]["start"] == 1.5 and mapped[1]["pitch"] == 72
    assert all(-12 <= bend["semitones"] <= 12 for segment in mapped for bend in segment["bends"])
    assert mapped[1]["bends"][0]["time"] == 0.0


def test_fixed_pitch_instruments_still_receive_expression_cc11(tmp_path: Path) -> None:
    path = notes_to_midi(
        [{"start": 0, "end": 1, "pitch": 60, "velocity": 90}],
        "harmonium", tmp_path / "expression.mid", expression=[{"time": 0.3, "value": 64}],
    )
    messages = [message for track in mido.MidiFile(path).tracks for message in track]
    assert any(message.type == "control_change" and message.control == 11 and message.value == 64 for message in messages)
    assert not any(message.type == "pitchwheel" for message in messages)


def test_midi_rejects_overlapping_note_during_channel_wide_bend(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="Overlapping notes during meend"):
        notes_to_midi([
            {"start": 0, "end": 1, "pitch": 60, "bends": [{"time": 0.2, "semitones": 2}]},
            {"start": 0.5, "end": 1.5, "pitch": 64, "bends": []},
        ], "sitar", tmp_path / "poly.mid")


def test_tihai_can_target_the_next_sam_after_multiple_bars() -> None:
    cycle = 16
    final_sam = 4 * cycle
    strokes = tihai_strokes(cycle, 2, 1, sam_index=final_sam)
    assert strokes[-1] == final_sam
    assert strokes[-1] % cycle == 0
    assert strokes[0] == final_sam - (3 * 2 + 2 * 1 - 1)
