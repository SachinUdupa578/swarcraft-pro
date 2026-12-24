from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from swarcraft.services.audio import _write_aligned_stems, inspect_stem_separation


def _write_tone(path: Path, frequency: float, seconds: float = 0.12, rate: int = 24000) -> None:
    time = np.arange(int(seconds * rate), dtype=np.float32) / rate
    samples = (0.16 * np.sin(2 * np.pi * frequency * time)).astype(np.float32)
    sf.write(path, samples, rate, subtype="PCM_16")


def test_aligned_stems_are_stereo_equal_length_and_48khz(tmp_path: Path) -> None:
    paths: dict[str, Path] = {}
    for name, frequency in (("vocals", 220), ("drums", 330), ("bass", 110), ("other", 440)):
        path = tmp_path / f"{name}-source.wav"
        _write_tone(path, frequency)
        paths[name] = path

    rendered = _write_aligned_stems(paths, 5760, 48000, tmp_path / "aligned")
    assert set(rendered) == {"vocals", "drums", "bass", "other"}
    for path in rendered.values():
        info = sf.info(path)
        assert info.samplerate == 48000
        assert info.channels == 2
        assert info.frames == 5760
        assert info.subtype == "PCM_24"


def test_aligned_stems_reject_missing_model_outputs(tmp_path: Path) -> None:
    source = tmp_path / "vocal-source.wav"
    _write_tone(source, 220)
    with pytest.raises(RuntimeError, match="model output is missing: drums, bass, other"):
        _write_aligned_stems({"vocals": source}, 5760, 48000, tmp_path / "aligned")


def test_aligned_stems_crop_longer_files_to_source_duration(tmp_path: Path) -> None:
    paths: dict[str, Path] = {}
    for index, (name, frequency) in enumerate((("vocals", 220), ("drums", 330), ("bass", 110), ("other", 440))):
        path = tmp_path / f"{name}-long.wav"
        _write_tone(path, frequency, seconds=0.25, rate=48000)
        paths[name] = path
    rendered = _write_aligned_stems(paths, 6000, 48000, tmp_path / "short")
    assert all(sf.info(path).frames == 6000 for path in rendered.values())


def test_stem_audit_accepts_distinct_non_silent_components(tmp_path: Path) -> None:
    rate = 24000
    time = np.arange(rate * 3, dtype=np.float32) / rate
    components = {
        "vocals": 0.12 * np.sin(2 * np.pi * 220 * time),
        "drums": 0.10 * np.sin(2 * np.pi * 330 * time),
        "bass": 0.14 * np.sin(2 * np.pi * 110 * time),
        "other": 0.08 * np.sin(2 * np.pi * 440 * time),
    }
    source = sum(components.values()).astype(np.float32)
    source_path = tmp_path / "source.wav"
    sf.write(source_path, source, rate, subtype="PCM_16")
    stem_paths: dict[str, Path] = {}
    for name, samples in components.items():
        path = tmp_path / f"{name}.wav"
        sf.write(path, samples.astype(np.float32), rate, subtype="PCM_16")
        stem_paths[name] = path
    report = inspect_stem_separation(source_path, stem_paths)
    assert report["distinct_outputs"] is True
    assert report["full_mix_copy_detected"] is False
    assert set(report["stems"]) == {"vocals", "drums", "bass", "other"}


def test_stem_audit_rejects_four_full_mix_copies(tmp_path: Path) -> None:
    rate = 24000
    time = np.arange(rate * 3, dtype=np.float32) / rate
    source = (0.2 * np.sin(2 * np.pi * 220 * time)).astype(np.float32)
    source_path = tmp_path / "source.wav"
    sf.write(source_path, source, rate, subtype="PCM_16")
    stem_paths: dict[str, Path] = {}
    for name in ("vocals", "drums", "bass", "other"):
        path = tmp_path / f"{name}.wav"
        sf.write(path, source, rate, subtype="PCM_16")
        stem_paths[name] = path
    with pytest.raises(RuntimeError, match="identical audio data"):
        inspect_stem_separation(source_path, stem_paths)
