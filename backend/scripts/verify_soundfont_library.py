from __future__ import annotations

import math
import shutil
import tempfile
from pathlib import Path

import soundfile as sf

from swarcraft.core.config import get_settings
from swarcraft.services.catalogue import instruments
from swarcraft.services.music import notes_to_midi, render_midi


def is_soundfont(path: Path) -> bool:
    if not path.is_file() or path.stat().st_size < 1024:
        return False
    with path.open("rb") as stream:
        header = stream.read(12)
    return len(header) == 12 and header[:4] == b"RIFF" and header[8:12] == b"sfbk"


def main() -> None:
    settings = get_settings()
    gs = settings.soundfont_directory / "GeneralUser-GS.sf2"
    tabla = settings.soundfont_directory / "Tabla.sf2"
    if not is_soundfont(gs):
        raise SystemExit(f"GeneralUser-GS.sf2 missing or invalid: {gs}")
    if not is_soundfont(tabla):
        raise SystemExit(f"Tabla.sf2 missing or invalid: {tabla}")
    if shutil.which("fluidsynth") is None:
        raise SystemExit("FluidSynth CLI is not installed; sample rendering cannot be tested")

    catalogue = {item["id"]: item for item in instruments()}
    optional_indian = settings.soundfont_directory / "Indian Ensemble.sf2"
    expected = {
        "sitar": ("GeneralUser-GS.sf2", 104),
        "shehnai": ("GeneralUser-GS.sf2", 111),
        "bansuri": ("GeneralUser-GS.sf2", 75),
        "santoor": ("GeneralUser-GS.sf2", 15),
        "harmonium": ("GeneralUser-GS.sf2", 20),
        "tabla": ("Tabla.sf2", 0),
    }
    if optional_indian.is_file():
        expected.update({
            "sitar": ("Indian Ensemble.sf2", 2),
            "sarod": ("Indian Ensemble.sf2", 4),
            "sarangi": ("Indian Ensemble.sf2", 1),
            "tanpura": ("Indian Ensemble.sf2", 0),
        })
    for instrument_id, (filename, program) in expected.items():
        entry = catalogue[instrument_id]
        if Path(entry["file"]).name != filename or int(entry["program"]) != program:
            raise SystemExit(f"Unexpected catalogue mapping for {instrument_id}: {entry}")

    for instrument_id in ("dholak", "mridangam", "pakhawaj", "ghatam", "kanjira", "dhol", "manjira"):
        entry = catalogue[instrument_id]
        if int(entry.get("bank", -1)) != 120 or int(entry.get("midi_channel", -1)) != 9:
            raise SystemExit(f"{instrument_id} must use GeneralUser percussion bank 120 on MIDI channel 10")

    test_notes = {
        "sitar": {"start": 0.0, "end": 0.65, "pitch": 60, "velocity": 104, "bends": []},
        "shehnai": {"start": 0.0, "end": 0.65, "pitch": 67, "velocity": 104, "bends": []},
        "bansuri": {"start": 0.0, "end": 0.65, "pitch": 72, "velocity": 104, "bends": []},
        "tabla": {"start": 0.0, "end": 0.45, "pitch": 75, "velocity": 112, "bends": []},
        "dholak": {"start": 0.0, "end": 0.35, "pitch": 36, "velocity": 112, "bends": []},
    }
    rendered: list[str] = []
    with tempfile.TemporaryDirectory(prefix="swarcraft-sf-test-") as tmp:
        root = Path(tmp)
        for instrument_id, note in test_notes.items():
            midi = root / f"{instrument_id}.mid"
            wav = root / f"{instrument_id}.wav"
            notes_to_midi([note], instrument_id, midi, bpm=120)
            render_midi(midi, wav, instrument_id)
            samples, sample_rate = sf.read(wav, dtype="float32", always_2d=True)
            rms = float(math.sqrt(float((samples * samples).mean())))
            if samples.shape[0] < sample_rate // 4 or rms < 1e-4:
                raise SystemExit(f"{instrument_id} rendered silent or too short (RMS={rms:.7f})")
            rendered.append(f"{instrument_id}: {sample_rate} Hz, {samples.shape[0] / sample_rate:.2f}s, RMS {rms:.4f}")

    print("Sound library validation passed.")
    print(f"GeneralUser GS: {gs.stat().st_size:,} bytes")
    print(f"Tabla SoundFont: {tabla.stat().st_size:,} bytes")
    print("Rendered sample checks:")
    for line in rendered:
        print(f"  {line}")
    if optional_indian.is_file():
        print("Optional Indian Ensemble presets: active")
    else:
        print("Optional Indian Ensemble presets: not installed (using GeneralUser for those instruments)")


if __name__ == "__main__":
    main()
