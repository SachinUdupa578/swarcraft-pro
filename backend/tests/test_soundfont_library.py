from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

from swarcraft.services import catalogue


def _load_catalogue(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_generaluser_bank_is_the_default_for_melodic_and_gm_standins() -> None:
    path = Path(__file__).parents[2] / "soundfonts" / "instruments.json"
    payload = _load_catalogue(path)
    instruments = {item["id"]: item for item in payload["instruments"]}

    assert payload["default_soundfont"] == "/app/soundfonts/GeneralUser-GS.sf2"
    assert instruments["sitar"]["file"] == "GeneralUser-GS.sf2"
    assert instruments["sitar"]["program"] == 104
    assert instruments["sitar"]["stand_in"] is False
    assert instruments["shehnai"]["program"] == 111
    assert instruments["shehnai"]["stand_in"] is False
    assert instruments["bansuri"]["program"] == 75
    assert instruments["bansuri"]["stand_in"] is True
    assert instruments["harmonium"]["program"] == 20
    assert instruments["santoor"]["program"] == 15


def test_non_tabla_percussion_uses_valid_generaluser_percussion_bank() -> None:
    path = Path(__file__).parents[2] / "soundfonts" / "instruments.json"
    payload = _load_catalogue(path)
    instruments = {item["id"]: item for item in payload["instruments"]}

    for name in ("dholak", "mridangam", "pakhawaj", "ghatam", "kanjira", "dhol", "manjira"):
        item = instruments[name]
        assert item["file"] == "GeneralUser-GS.sf2"
        assert item["bank"] == 120
        assert item["midi_channel"] == 9
        assert item["stand_in"] is True

    tabla = instruments["tabla"]
    assert tabla["file"] == "Tabla.sf2"
    assert tabla["midi_channel"] == 0
    assert tabla["stand_in"] is False


def test_optional_indian_ensemble_bank_overrides_its_native_presets(tmp_path: Path, monkeypatch) -> None:
    config = {
        "default_soundfont": "/app/soundfonts/GeneralUser-GS.sf2",
        "instruments": [
            {"id": "tanpura", "file": "GeneralUser-GS.sf2", "bank": 0, "program": 104, "stand_in": True},
            {"id": "sarangi", "file": "GeneralUser-GS.sf2", "bank": 0, "program": 40, "stand_in": True},
            {"id": "sitar", "file": "GeneralUser-GS.sf2", "bank": 0, "program": 104, "stand_in": False},
            {"id": "sarod", "file": "GeneralUser-GS.sf2", "bank": 0, "program": 104, "stand_in": True},
            {"id": "bansuri", "file": "GeneralUser-GS.sf2", "bank": 0, "program": 75, "stand_in": True},
        ],
    }
    (tmp_path / "instruments.json").write_text(json.dumps(config), encoding="utf-8")
    (tmp_path / "Indian Ensemble.sf2").write_bytes(b"test-bank-placeholder")
    from swarcraft.core import config as config_module
    monkeypatch.setattr(config_module, "get_settings", lambda: SimpleNamespace(soundfont_directory=tmp_path))

    result = {item["id"]: item for item in catalogue.instruments()}

    assert (result["tanpura"]["file"], result["tanpura"]["program"]) == ("Indian Ensemble.sf2", 0)
    assert (result["sarangi"]["file"], result["sarangi"]["program"]) == ("Indian Ensemble.sf2", 1)
    assert (result["sitar"]["file"], result["sitar"]["program"]) == ("Indian Ensemble.sf2", 2)
    assert (result["sarod"]["file"], result["sarod"]["program"]) == ("Indian Ensemble.sf2", 4)
    assert result["bansuri"]["file"] == "GeneralUser-GS.sf2"


def test_generaluser_soundfont_is_resolved_before_legacy_fallback(tmp_path: Path, monkeypatch) -> None:
    from swarcraft.core import config as config_module
    from swarcraft.services import music

    soundfont_dir = tmp_path / "soundfonts"
    soundfont_dir.mkdir()
    generaluser = soundfont_dir / "GeneralUser-GS.sf2"
    generaluser.write_bytes(b"RIFF" + b"\x00" * 64)
    legacy = tmp_path / "legacy.sf2"
    legacy.write_bytes(b"RIFF" + b"\x00" * 64)
    monkeypatch.setattr(
        config_module,
        "get_settings",
        lambda: SimpleNamespace(soundfont_directory=soundfont_dir, soundfont_path=legacy),
    )
    monkeypatch.setattr(
        music,
        "get_instrument",
        lambda _instrument_id: {"id": "bansuri", "file": "Missing.sf2", "stand_in": True},
    )
    monkeypatch.setattr(music.shutil, "which", lambda _binary: "/usr/bin/fluidsynth")
    captured: dict[str, object] = {}

    def fake_run(command, **_kwargs):
        captured["command"] = command
        Path(command[command.index("-F") + 1]).write_bytes(b"RIFF" + b"\x00" * 64)
        return SimpleNamespace(returncode=0, stderr="", stdout="")

    monkeypatch.setattr(music.subprocess, "run", fake_run)
    midi = tmp_path / "phrase.mid"
    midi.write_bytes(b"MThd")
    wav = tmp_path / "phrase.wav"

    music.render_midi(midi, wav, "bansuri")

    command = captured["command"]
    assert str(generaluser) in command
    assert str(legacy) not in command
