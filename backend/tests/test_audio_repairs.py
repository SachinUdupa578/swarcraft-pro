from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from swarcraft.services import audio as audio_service
from swarcraft.services.audio import render_vocal_octave, transcribe_melody
from swarcraft.worker.tasks import _assert_audio_not_silent, _median_voice_f0, _pad_audio_to_duration


def _tone(path: Path, frequency: float, duration: float = 3.0) -> None:
    sample_rate = 48000
    time = np.arange(int(sample_rate * duration), dtype=np.float32) / sample_rate
    samples = (0.15 * np.sin(2 * math.pi * frequency * time)).astype(np.float32)
    sf.write(path, samples, sample_rate, subtype="PCM_16")


def test_octave_register_verifier_detects_a_real_octave(tmp_path: Path) -> None:
    source = tmp_path / "voice.wav"
    upper = tmp_path / "voice-upper.wav"
    _tone(source, 220.0)
    _tone(upper, 440.0)
    source_f0 = _median_voice_f0(source)
    upper_f0 = _median_voice_f0(upper)
    assert source_f0 is not None and upper_f0 is not None
    measured = 12 * math.log2(upper_f0 / source_f0)
    assert measured == pytest.approx(12.0, abs=1.0)


@pytest.mark.parametrize(("semitones", "ratio", "frequency"), [(12, "2.0", 440.0), (-12, "0.5", 110.0)])
def test_vocal_octave_command_uses_exact_frequency_ratio_and_formants(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, semitones: int, ratio: str, frequency: float,
) -> None:
    source = tmp_path / "source.wav"
    output = tmp_path / "render.wav"
    _tone(source, 220.0)
    monkeypatch.setattr(audio_service.shutil, "which", lambda name: "/usr/bin/rubberband-r3" if name == "rubberband-r3" else None)

    def fake_run(command, **_kwargs):
        assert "--formant" in command
        assert command[command.index("--frequency") + 1] == ratio
        _tone(output, frequency)

        class Completed:
            returncode = 0
            stdout = ""
            stderr = ""

        return Completed()

    monkeypatch.setattr(audio_service.subprocess, "run", fake_run)
    result = render_vocal_octave(source, output, semitones)
    assert result["frequency_ratio"] == float(ratio)
    assert result["engine"] == "R3"
    assert sf.info(output).duration == pytest.approx(sf.info(source).duration, abs=0.05)


def test_vocal_octave_rejects_same_register_pitch_shifts(tmp_path: Path) -> None:
    source = tmp_path / "voice.wav"
    output = tmp_path / "out.wav"
    _tone(source, 220.0)
    with pytest.raises(ValueError, match=r"exactly -12 or \+12"):
        render_vocal_octave(source, output, 5)


def test_instrument_render_is_time_aligned_and_not_silent(tmp_path: Path) -> None:
    output = tmp_path / "instrument.wav"
    _tone(output, 440.0, duration=0.8)
    _pad_audio_to_duration(output, 2.4)
    info = sf.info(output)
    assert info.duration == pytest.approx(2.4, abs=0.03)
    assert _assert_audio_not_silent(output) == pytest.approx(2.4, abs=0.03)


def test_silent_instrument_render_is_rejected(tmp_path: Path) -> None:
    silent = tmp_path / "silent.wav"
    sf.write(silent, np.zeros(48000, dtype=np.float32), 48000, subtype="PCM_16")
    with pytest.raises(RuntimeError, match="rendered as silence"):
        _assert_audio_not_silent(silent)


def test_transcriber_exposes_progress_callback() -> None:
    import inspect
    assert "progress_callback" in inspect.signature(transcribe_melody).parameters
