from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from swarcraft.services.audio import _decoded_audio


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="FFmpeg is not installed")
def test_aac_m4a_is_decoded_to_temporary_float_wav(tmp_path: Path) -> None:
    """AAC inside M4A must be decoded before SoundFile reads the audio."""
    source_wav = tmp_path / "source.wav"
    source_m4a = tmp_path / "source.m4a"
    time = np.arange(44100, dtype=np.float32) / 44100
    tone = (0.2 * np.sin(2 * np.pi * 440 * time)).astype(np.float32)
    sf.write(source_wav, np.column_stack((tone, tone)), 44100, subtype="PCM_16")

    completed = subprocess.run(
        [
            shutil.which("ffmpeg") or "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(source_wav), "-c:a", "aac", str(source_m4a),
        ],
        check=False,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert completed.returncode == 0, completed.stderr
    assert source_m4a.is_file()

    with _decoded_audio(source_m4a) as decoded:
        info = sf.info(decoded)
        samples, rate = sf.read(decoded, dtype="float32", always_2d=True)
        assert info.format == "WAV"
        assert info.subtype == "FLOAT"
        assert rate == 44100
        assert samples.shape[1] == 2
        assert samples.shape[0] > 40000
        assert float(np.max(np.abs(samples))) > 0.1
        decoded_path = decoded

    assert not decoded_path.exists(), "temporary decoded WAV must be cleaned up"
