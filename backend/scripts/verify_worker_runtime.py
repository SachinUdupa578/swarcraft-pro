#!/usr/bin/env python3
"""Import the pinned AI/audio stack and render a real MIDI note through FluidSynth."""

from __future__ import annotations

import importlib
import importlib.metadata
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import mido
import numpy as np
import soundfile as sf

REQUIRED_MODULES = (
    "audio_separator",
    "librosa",
    "mir_eval",
    "onnxruntime",
    "pretty_midi",
    "resampy",
    "sklearn",
    "scipy",
    "torch",
    "torchaudio",
    "torchcrepe",
)


def main() -> int:
    imported: dict[str, str] = {}
    errors: dict[str, str] = {}
    for module_name in REQUIRED_MODULES:
        try:
            importlib.import_module(module_name)
            distribution_name = {
                "audio_separator": "audio-separator",
                "basic_pitch": "basic-pitch",
                "onnxruntime": "onnxruntime",
                "torchcrepe": "torchcrepe",
                "sklearn": "scikit-learn",
            }.get(module_name, module_name)
            imported[module_name] = importlib.metadata.version(distribution_name)
        except Exception as exc:
            errors[module_name] = f"{type(exc).__name__}: {exc}"

    basic_pitch_spec = importlib.util.find_spec("basic_pitch")
    try:
        basic_pitch_version = importlib.metadata.version("basic-pitch")
        if basic_pitch_spec is None or basic_pitch_version != "0.4.0":
            errors["basic_pitch"] = f"Expected basic-pitch==0.4.0 with importable package, found {basic_pitch_version}"
        else:
            imported["basic_pitch (located without importing package initializer)"] = basic_pitch_version
    except importlib.metadata.PackageNotFoundError as exc:
        errors["basic_pitch"] = f"basic-pitch==0.4.0 is not installed: {exc}"

    if importlib.util.find_spec("tensorflow") is not None:
        errors["tensorflow"] = "TensorFlow is installed, but the ONNX-only runtime must not include it"

    if errors:
        print(json.dumps({"imports": imported, "import_errors": errors}, indent=2))
        return 1

    soundfont = Path(os.getenv("SOUNDFONT_PATH", "/usr/share/sounds/sf2/FluidR3_GM.sf2"))
    fluidsynth = os.getenv("FLUIDSYNTH_BINARY", "fluidsynth")
    if not soundfont.is_file():
        print(f"SoundFont not found: {soundfont}", file=sys.stderr)
        return 2

    with tempfile.TemporaryDirectory(prefix="swarcraft-midi-check-") as directory:
        midi_path = Path(directory) / "sitar-note.mid"
        wav_path = Path(directory) / "sitar-note.wav"

        midi_file = mido.MidiFile(type=0, ticks_per_beat=480)
        track = mido.MidiTrack()
        midi_file.tracks.append(track)
        track.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(120), time=0))
        track.append(mido.Message("program_change", channel=0, program=104, time=0))
        track.append(mido.Message("note_on", channel=0, note=69, velocity=96, time=0))
        track.append(mido.Message("note_off", channel=0, note=69, velocity=0, time=960))
        midi_file.save(midi_path)

        command = [
            fluidsynth,
            "-ni",
            str(soundfont),
            str(midi_path),
            "-F",
            str(wav_path),
            "-r",
            "48000",
            "-g",
            "0.8",
        ]
        completed = subprocess.run(command, capture_output=True, text=True, timeout=45, check=False)
        if completed.returncode != 0 or not wav_path.is_file():
            print(
                json.dumps(
                    {
                        "imports": imported,
                        "render_returncode": completed.returncode,
                        "stdout": completed.stdout[-2000:],
                        "stderr": completed.stderr[-2000:],
                    },
                    indent=2,
                )
            )
            return 3

        audio, sample_rate = sf.read(wav_path, dtype="float32", always_2d=True)
        peak = float(np.max(np.abs(audio))) if audio.size else 0.0
        rms = float(np.sqrt(np.mean(np.square(audio)))) if audio.size else 0.0
        if sample_rate != 48_000 or peak <= 1e-5 or rms <= 1e-6:
            print(
                json.dumps(
                    {
                        "sample_rate": sample_rate,
                        "samples": int(audio.shape[0]),
                        "peak": peak,
                        "rms": rms,
                        "non_silent": False,
                    },
                    indent=2,
                )
            )
            return 4

        print(
            json.dumps(
                {
                    "imports": imported,
                    "tensorflow_installed": False,
                    "soundfont": str(soundfont),
                    "midi_program_zero_based": 104,
                    "sample_rate": sample_rate,
                    "channels": int(audio.shape[1]),
                    "duration_seconds": round(audio.shape[0] / sample_rate, 4),
                    "peak": peak,
                    "rms": rms,
                    "non_silent": True,
                },
                indent=2,
            )
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
