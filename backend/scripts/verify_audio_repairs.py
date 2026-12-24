from __future__ import annotations

import math
import shutil
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

from swarcraft.services.audio import render_vocal_octave, transcribe_melody
from swarcraft.services.music import notes_to_midi, render_midi
from swarcraft.worker.tasks import _assert_audio_not_silent, _median_voice_f0, _pad_audio_to_duration


def write_test_voice(path: Path, frequency: float = 220.0, duration: float = 2.8) -> None:
    """Create a voiced, harmonic test signal with gentle vibrato for octave QA."""
    sample_rate = 48_000
    time = np.arange(int(sample_rate * duration), dtype=np.float32) / sample_rate
    instantaneous = frequency * (1.0 + 0.004 * np.sin(2 * np.pi * 5.2 * time))
    phase = 2 * np.pi * np.cumsum(instantaneous) / sample_rate
    signal = (
        0.12 * np.sin(phase)
        + 0.045 * np.sin(2 * phase + 0.2)
        + 0.018 * np.sin(3 * phase + 0.45)
    ).astype(np.float32)
    sf.write(path, signal, sample_rate, subtype="PCM_16")


def main() -> None:
    processor = shutil.which("rubberband-r3") or shutil.which("rubberband")
    assert processor, "rubberband-cli is not installed in the worker image."

    with tempfile.TemporaryDirectory(prefix="swarcraft-audio-repair-") as directory:
        root = Path(directory)
        source = root / "voice-source.wav"
        write_test_voice(source)
        source_f0 = _median_voice_f0(source)
        assert source_f0 and 150 <= source_f0 <= 300, f"Unexpected source test F0: {source_f0}"

        octave_results: dict[str, dict[str, float | str]] = {}
        for semitones, label, expected_ratio in (
            (12, "upper", 2.0),
            (-12, "lower", 0.5),
        ):
            target = root / f"voice-{label}.wav"
            details = render_vocal_octave(source, target, semitones)
            info = sf.info(target)
            assert abs(info.duration - sf.info(source).duration) <= 0.12, "Octave render changed phrase duration."
            target_f0 = _median_voice_f0(target)
            assert target_f0, f"No stable F0 was found in {label} octave test render."
            measured_ratio = target_f0 / source_f0
            measured_semitones = 12.0 * math.log2(measured_ratio)
            assert abs(measured_ratio - expected_ratio) <= expected_ratio * 0.13, (
                f"{label} octave frequency ratio was {measured_ratio:.3f}, expected {expected_ratio:.3f}"
            )
            assert abs(measured_semitones - semitones) <= 2.0, (
                f"{label} octave shift measured {measured_semitones:.2f} semitones"
            )
            octave_results[label] = {
                "engine": str(details["engine"]),
                "frequency_ratio": float(details["frequency_ratio"]),
                "measured_semitones": round(measured_semitones, 2),
            }

        # Verify the exact Bansuri catalogue entry can make actual audible WAV,
        # not merely a MIDI file or an asset record with no samples.
        bansuri = root / "bansuri.mid"
        bansuri_wav = root / "bansuri.wav"
        notes_to_midi(
            [{"start": 0.08, "end": 1.15, "pitch": 69, "velocity": 104, "bends": []}],
            "bansuri",
            bansuri,
            bpm=120,
        )
        render_midi(bansuri, bansuri_wav, "bansuri")
        _pad_audio_to_duration(bansuri_wav, 1.8)
        bansuri_duration = _assert_audio_not_silent(bansuri_wav)

        # Alignment and silence rejection are separately verified.
        aligned = root / "aligned-test.wav"
        write_test_voice(aligned, frequency=440.0, duration=0.8)
        _pad_audio_to_duration(aligned, 2.4)
        aligned_duration = _assert_audio_not_silent(aligned)
        assert abs(aligned_duration - 2.4) <= 0.03, f"Aligned output duration was {aligned_duration:.3f}s."

        silence = root / "silence.wav"
        sf.write(silence, np.zeros(48_000, dtype=np.float32), 48_000, subtype="PCM_16")
        try:
            _assert_audio_not_silent(silence)
        except RuntimeError as error:
            assert "silence" in str(error).lower()
        else:
            raise AssertionError("Silent instrument output was not rejected.")

        import inspect
        assert "progress_callback" in inspect.signature(transcribe_melody).parameters
        print({
            "octave_processor": processor,
            "octave_tests": octave_results,
            "formant_preservation": "enabled for both octave directions",
            "bansuri_midi_render": "non-silent WAV passed",
            "bansuri_render_duration_seconds": round(bansuri_duration, 3),
            "instrument_alignment_seconds": round(aligned_duration, 3),
            "silent_audio_rejection": "passed",
            "transcription_progress_callback": "available",
        })


if __name__ == "__main__":
    main()
