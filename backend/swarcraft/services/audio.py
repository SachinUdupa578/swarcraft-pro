"""Audio probing, analysis, separation, transcription and ffmpeg export operations."""
from __future__ import annotations

from contextlib import contextmanager
import importlib.metadata
import importlib.util
import json
import math
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Callable, Iterator

import numpy as np

from swarcraft.core.config import get_settings
from swarcraft.services.catalogue import ragas


class AudioValidationError(ValueError):
    """Raised when uploaded or processed audio is malformed or out of limits."""


def render_vocal_octave(source: Path, output: Path, semitones: int) -> dict[str, Any]:
    """Pitch-shift a vocal by a true octave while preserving its formant envelope.

    ``--frequency`` is deliberately used instead of a generic pitch/effect node:
    2.0 doubles the fundamental frequency and 0.5 halves it.  Rubber Band's
    formant-preservation option keeps the spectral envelope (the part that gives
    a voice much of its vowel/timbre identity) from following the new F0.
    The R3 executable is preferred; the regular executable is an R2 fallback.
    """
    if semitones not in (-12, 12):
        raise ValueError("Vocal octave shift must be exactly -12 or +12 semitones")
    executable = shutil.which("rubberband-r3") or shutil.which("rubberband")
    if not executable:
        raise RuntimeError("Rubber Band is not installed. Rebuild the worker image with rubberband-cli.")

    is_r3_binary = Path(executable).name.lower().endswith("rubberband-r3")
    quality_args: list[str] = []
    if not is_r3_binary:
        try:
            help_result = subprocess.run(
                [executable, "--help"], check=False, capture_output=True, text=True, timeout=15
            )
            help_text = f"{help_result.stdout}\n{help_result.stderr}"
            if "--fine" in help_text:
                quality_args = ["--fine"]
        except (OSError, subprocess.SubprocessError):
            # The standard executable still supports formant preservation.  The
            # worker runtime verification checks R3 availability separately.
            quality_args = []

    frequency_ratio = 2.0 if semitones == 12 else 0.5
    output.parent.mkdir(parents=True, exist_ok=True)
    command = [
        executable,
        *quality_args,
        "--formant",
        "--frequency",
        str(frequency_ratio),
        str(source),
        str(output),
    ]
    completed = subprocess.run(
        command, check=False, capture_output=True, text=True, timeout=1800
    )
    if completed.returncode != 0 or not output.is_file() or output.stat().st_size < 4096:
        detail = (completed.stderr or completed.stdout or "Rubber Band returned no valid WAV").strip()
        raise RuntimeError(f"Formant-preserving octave render failed: {detail[-1200:]}")
    return {
        "engine": "R3" if is_r3_binary or quality_args else "R2-fallback",
        "frequency_ratio": frequency_ratio,
        "command": command,
    }


@contextmanager
def _decoded_audio(source: Path) -> Iterator[Path]:
    """Decode any ffprobe-supported upload into a temporary float32 WAV.

    SoundFile/libsndfile does not decode every container/codec advertised by the
    upload endpoint (notably AAC in M4A/MP4). FFmpeg is the canonical decoder for
    all source media before librosa, SoundFile, or Audio Separator sees it.
    """
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise RuntimeError("ffmpeg is required to decode uploaded audio")
    if not source.is_file():
        raise AudioValidationError("The uploaded audio asset is missing from storage")

    with tempfile.TemporaryDirectory(prefix="swarcraft-audio-decode-") as temporary_dir:
        decoded = Path(temporary_dir) / "decoded.wav"
        completed = subprocess.run(
            [
                ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-i", str(source), "-map", "0:a:0", "-vn",
                "-c:a", "pcm_f32le", "-f", "wav", str(decoded),
            ],
            check=False, capture_output=True, text=True, timeout=900,
        )
        if completed.returncode != 0 or not decoded.is_file() or decoded.stat().st_size <= 44:
            detail = (completed.stderr or "FFmpeg produced no decoded audio")[-800:]
            raise AudioValidationError(f"FFmpeg could not decode the uploaded audio: {detail}")
        yield decoded


def ffprobe(path: Path) -> dict[str, Any]:
    executable = shutil.which("ffprobe")
    if executable is None:
        raise RuntimeError("ffprobe is required to validate uploaded audio")
    completed = subprocess.run(
        [executable, "-v", "error", "-show_entries", "format=duration:stream=sample_rate,channels,codec_type", "-of", "json", str(path)],
        check=False, capture_output=True, text=True, timeout=20,
    )
    if completed.returncode != 0:
        raise AudioValidationError("The uploaded file is not readable media")
    try:
        data = json.loads(completed.stdout)
        duration = float(data["format"]["duration"])
        audio_stream = next(stream for stream in data["streams"] if stream.get("codec_type") == "audio")
        return {"duration": duration, "sample_rate": int(audio_stream["sample_rate"]), "channels": int(audio_stream["channels"])}
    except (KeyError, StopIteration, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise AudioValidationError("The upload does not contain a valid audio stream") from exc


def analyze_audio(path: Path) -> dict[str, Any]:
    try:
        import librosa
    except ImportError as exc:
        raise RuntimeError("librosa is required for audio analysis") from exc
    with _decoded_audio(path) as decoded_path:
        samples, sample_rate = librosa.load(str(decoded_path), sr=22050, mono=True)
    if samples.size == 0:
        raise AudioValidationError("Audio contains no samples")
    bpm, beat_frames = librosa.beat.beat_track(y=samples, sr=sample_rate, units="frames")
    beat_seconds = librosa.frames_to_time(beat_frames, sr=sample_rate).astype(float).tolist()
    chroma = librosa.feature.chroma_cqt(y=samples, sr=sample_rate)
    histogram = np.mean(chroma, axis=1)
    strongest = np.argsort(histogram)[::-1]
    tonic_pc = int(strongest[0])
    raga_intervals = {
        "yaman": [0, 2, 4, 6, 7, 9, 11], "bhairavi": [0, 1, 3, 5, 7, 8, 10],
        "bhupali": [0, 2, 4, 7, 9], "desh": [0, 2, 5, 7, 9, 10],
        "shivaranjani": [0, 2, 3, 7, 9], "charukesi": [0, 2, 4, 5, 7, 8, 11],
        "kafi": [0, 2, 3, 5, 7, 9, 10], "bhairav": [0, 1, 4, 5, 7, 8, 11],
        "darbari-kanada": [0, 2, 3, 5, 7, 9, 10], "pahadi": [0, 2, 4, 7, 9, 10, 11],
        "kirwani": [0, 2, 3, 5, 7, 8, 11], "hamsadhwani": [0, 2, 4, 7, 11],
    }
    scores: list[dict[str, Any]] = []
    for raga in ragas():
        pcs = [(tonic_pc + interval) % 12 for interval in raga_intervals.get(raga["id"], [])]
        if not pcs:
            continue
        in_scale = float(np.sum(histogram[pcs]))
        out_scale = float(np.sum(histogram)) - in_scale
        confidence = in_scale / max(float(np.sum(histogram)), 1e-9)
        scores.append({"id": raga["id"], "confidence": round(max(0.0, min(1.0, confidence - out_scale * 0.04)), 4)})
    scores.sort(key=lambda row: row["confidence"], reverse=True)
    return {
        "bpm": round(float(np.asarray(bpm).reshape(-1)[0]), 2),
        "beats": [round(value, 5) for value in beat_seconds],
        "tonic": tonic_pc,
        "tonic_confidence": round(float(histogram[tonic_pc] / max(histogram.sum(), 1e-9)), 4),
        "ragas": scores[:5],
        "caveat": "Pitch-class histograms are suggestions only; ragas sharing identical swaras cannot be distinguished by histogram alone.",
    }


def _read_audio(path: Path) -> tuple[np.ndarray, int]:
    import soundfile as sf
    samples, rate = sf.read(path, dtype="float32", always_2d=True)
    return samples, int(rate)


def _write_aligned_stems(paths: dict[str, Path], target_frames: int, target_rate: int, output_dir: Path) -> dict[str, Path]:
    import soundfile as sf
    from scipy.signal import resample_poly

    output_dir.mkdir(parents=True, exist_ok=True)
    aligned: dict[str, Path] = {}
    required = ("vocals", "drums", "bass", "other")
    missing = [name for name in required if name not in paths or not Path(paths[name]).is_file()]
    if missing:
        raise RuntimeError(f"Cannot create aligned stems; model output is missing: {', '.join(missing)}")

    for name in required:
        source = Path(paths[name])
        samples, rate = _read_audio(source)
        if rate != target_rate:
            divisor = math.gcd(rate, target_rate)
            samples = resample_poly(samples, target_rate // divisor, rate // divisor, axis=0).astype(np.float32)
        if samples.shape[1] == 1:
            samples = np.repeat(samples, 2, axis=1)
        elif samples.shape[1] > 2:
            samples = samples[:, :2]
        if samples.shape[0] < target_frames:
            samples = np.pad(samples, ((0, target_frames - samples.shape[0]), (0, 0)))
        else:
            samples = samples[:target_frames]
        destination = output_dir / f"{name}.wav"
        sf.write(destination, samples, target_rate, subtype="PCM_24")
        aligned[name] = destination
    return aligned


def separate_stems(
    source: Path,
    output_dir: Path,
    quality: str,
    progress_callback: Callable[[str, float], None] | None = None,
) -> dict[str, Path]:
    with _decoded_audio(source) as decoded_source:
        return _separate_stems_from_wav(decoded_source, output_dir, quality, progress_callback)


def _separate_stems_from_wav(
    source: Path,
    output_dir: Path,
    quality: str,
    progress_callback: Callable[[str, float], None] | None = None,
) -> dict[str, Path]:
    try:
        import soundfile as sf
        from audio_separator.separator import Separator
    except ImportError as exc:
        raise RuntimeError("audio-separator and soundfile are required for stem separation") from exc
    source_info = sf.info(source)
    target_frames, target_rate = int(source_info.frames), int(source_info.samplerate)
    output_dir.mkdir(parents=True, exist_ok=True)

    def separate(
        model_name: str,
        audio_path: Path,
        destination: Path,
        loading_stage: str,
        running_stage: str,
        loading_progress: float,
        running_progress: float,
    ) -> list[Path]:
        if progress_callback:
            progress_callback(loading_stage, loading_progress)
        model_cache = get_settings().model_cache_dir / "audio-separator"
        model_cache.mkdir(parents=True, exist_ok=True)
        engine = Separator(
            model_file_dir=str(model_cache), output_dir=str(destination),
            output_format="WAV", sample_rate=target_rate,
        )
        engine.load_model(model_filename=model_name)
        if progress_callback:
            progress_callback(running_stage, running_progress)
        # audio-separator 0.49.x sometimes returns only a basename although the
        # file is written under the configured output directory. Resolve every
        # result against the real destination, then verify it exists.
        destination.mkdir(parents=True, exist_ok=True)
        results = engine.separate(str(audio_path)) or []
        resolved: list[Path] = []
        for value in results:
            raw_path = Path(str(value))
            candidates = [raw_path] if raw_path.is_absolute() else [raw_path, destination / raw_path]
            candidate = next((item for item in candidates if item.is_file()), None)
            if candidate is None:
                matches = list(destination.rglob(raw_path.name)) if destination.is_dir() else []
                candidate = matches[0] if matches else None
            if candidate is None:
                raise FileNotFoundError(
                    f"Separator returned an output path that does not exist: {value!s}; "
                    f"searched output directory: {destination}"
                )
            resolved.append(candidate.resolve())
        if not resolved:
            # Defensive fallback for audio-separator versions that return an
            # empty list but still write their WAV outputs to disk.
            resolved = sorted(path.resolve() for path in destination.rglob("*.wav") if path.is_file())
        if not resolved:
            raise RuntimeError(f"Audio Separator produced no WAV files in {destination}")
        return resolved

    def classify(files: list[Path]) -> dict[str, Path]:
        found: dict[str, Path] = {}
        for path in files:
            label = path.stem.lower()
            for key in ("vocals", "drums", "bass", "other"):
                if key in label and key not in found:
                    found[key] = path
        return found

    if quality == "fast":
        found = classify(separate(
            "htdemucs.yaml", source, output_dir / "demucs",
            "loading_model", "separating_audio", 5, 15,
        ))
        if not {"vocals", "drums", "bass", "other"}.issubset(found):
            raise RuntimeError("HTDemucs did not return all four expected stems")
        if len({path.resolve() for path in found.values()}) != 4:
            raise RuntimeError("HTDemucs returned duplicate paths instead of four separate stem files")
    elif quality == "best":
        vocal_files = separate(
            "vocals_mel_band_roformer.ckpt", source, output_dir / "roformer",
            "loading_vocal_model", "separating_vocals", 5, 12,
        )
        vocal_candidates = [path for path in vocal_files if "vocal" in path.stem.lower()]
        instrumental_candidates = [path for path in vocal_files if path not in vocal_candidates]
        if not vocal_candidates or not instrumental_candidates:
            raise RuntimeError("MelBand Roformer must return vocals and instrumental/residual outputs")
        vocal_path = vocal_candidates[0]
        instrumental_path = instrumental_candidates[0]
        demucs = classify(separate(
            "htdemucs_ft.yaml", instrumental_path, output_dir / "demucs_ft",
            "loading_instrument_model", "separating_instrument_stems", 46, 54,
        ))
        if not {"drums", "bass", "other"}.issubset(demucs):
            raise RuntimeError("HTDemucs FT did not return drums, bass, and other")
        # Preserve any vocal residual emitted by the second model in the other stem.
        residual = demucs.get("vocals")
        if residual is not None:
            residual_samples, residual_rate = _read_audio(residual)
            other_samples, other_rate = _read_audio(demucs["other"])
            if residual_rate != other_rate:
                divisor = math.gcd(residual_rate, other_rate)
                residual_samples = __import__("scipy.signal", fromlist=["resample_poly"]).resample_poly(
                    residual_samples, other_rate // divisor, residual_rate // divisor, axis=0
                )
            if residual_samples.ndim == 1:
                residual_samples = residual_samples[:, None]
            if other_samples.ndim == 1:
                other_samples = other_samples[:, None]
            if residual_samples.shape[1] == 1 and other_samples.shape[1] == 2:
                residual_samples = np.repeat(residual_samples, 2, axis=1)
            elif residual_samples.shape[1] == 2 and other_samples.shape[1] == 1:
                residual_samples = residual_samples.mean(axis=1, keepdims=True)
            elif residual_samples.shape[1] > other_samples.shape[1]:
                residual_samples = residual_samples[:, :other_samples.shape[1]]
            elif residual_samples.shape[1] < other_samples.shape[1]:
                residual_samples = np.repeat(residual_samples, other_samples.shape[1], axis=1)
            if len(residual_samples) < len(other_samples):
                residual_samples = np.pad(residual_samples, ((0, len(other_samples) - len(residual_samples)), (0, 0)))
            elif len(other_samples) < len(residual_samples):
                other_samples = np.pad(other_samples, ((0, len(residual_samples) - len(other_samples)), (0, 0)))
            other_samples += residual_samples
            peak = float(np.max(np.abs(other_samples))) if other_samples.size else 0.0
            if peak > 1.0:
                other_samples /= peak
            residual_mix = output_dir / "other_with_vocal_residual.wav"
            sf.write(residual_mix, other_samples, other_rate, subtype="PCM_24")
            demucs["other"] = residual_mix
        found = {"vocals": vocal_path, "drums": demucs["drums"], "bass": demucs["bass"], "other": demucs["other"]}
        if len({path.resolve() for path in found.values()}) != 4:
            raise RuntimeError("Two-stage separation returned duplicate paths instead of four distinct stems")
    else:
        raise ValueError("quality must be fast or best")
    if progress_callback:
        progress_callback("aligning_stems", 75)
    return _write_aligned_stems(found, target_frames, target_rate, output_dir / "aligned")


def inspect_stem_separation(source: Path, stems: dict[str, Path]) -> dict[str, Any]:
    """Perform a bounded-memory sanity audit of the four generated stems.

    This catches missing files, duplicate stem content, silence, and stems that
    are essentially the entire source mix. It is deliberately described as a
    signal-level audit: it cannot certify musical/perceptual separation.
    """
    import hashlib
    import soundfile as sf

    required = ("vocals", "drums", "bass", "other")
    missing = [name for name in required if name not in stems or not Path(stems[name]).is_file()]
    if missing:
        raise RuntimeError(f"Separated output is incomplete; missing readable stems: {', '.join(missing)}")

    def digest(path: Path) -> str:
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()

    def sampled_signal(path: Path) -> tuple[np.ndarray, float, float, dict[str, Any]]:
        windows: list[np.ndarray] = []
        total_sq = 0.0
        total_count = 0
        peak = 0.0
        with sf.SoundFile(str(path)) as audio:
            rate = int(audio.samplerate)
            duration = len(audio) / max(rate, 1)
            offsets = np.linspace(0.0, max(0.0, duration - 2.0), num=5)
            for offset in offsets:
                audio.seek(min(len(audio), int(offset * rate)))
                block = audio.read(frames=min(rate * 2, len(audio) - audio.tell()), dtype="float32", always_2d=True)
                if block.size == 0:
                    continue
                total_sq += float(np.square(block.astype(np.float64)).sum())
                total_count += int(block.size)
                peak = max(peak, float(np.max(np.abs(block))))
                windows.append(block[::11].reshape(-1))
            info = {"duration": round(duration, 4), "sample_rate": rate, "channels": int(audio.channels),
                    "frames": int(len(audio)), "size_bytes": int(Path(path).stat().st_size)}
        signal = np.concatenate(windows) if windows else np.zeros(0, dtype=np.float32)
        rms = math.sqrt(total_sq / max(1, total_count))
        return signal, rms, peak, info

    with _decoded_audio(source) as decoded_source:
        source_signal, source_rms, _, source_info = sampled_signal(decoded_source)
        report: dict[str, Any] = {}
        full_mix_copies: list[str] = []
        silent_stems: list[str] = []
        stem_hashes: dict[str, str] = {}
        for name in required:
            path = Path(stems[name]).resolve()
            signal, rms, peak, info = sampled_signal(path)
            count = min(len(source_signal), len(signal))
            if count:
                left = source_signal[:count].astype(np.float64)
                right = signal[:count].astype(np.float64)
                left -= left.mean()
                right -= right.mean()
                denominator = float(np.linalg.norm(left) * np.linalg.norm(right))
                correlation = float(np.dot(left, right) / denominator) if denominator > 1e-12 else 0.0
            else:
                correlation = 0.0
            relative_rms = rms / max(source_rms, 1e-9)
            if abs(correlation) >= 0.9995 and 0.85 <= relative_rms <= 1.15:
                full_mix_copies.append(name)
            if rms < 1e-6 or peak < 1e-5:
                silent_stems.append(name)
            stem_hashes[name] = digest(path)
            report[name] = {
                **info,
                "rms": round(rms, 7),
                "peak": round(peak, 7),
                "relative_rms_to_source": round(relative_rms, 5),
                "source_correlation": round(correlation, 6),
                "sha256_prefix": stem_hashes[name][:16],
            }

        identical_content = len(set(stem_hashes.values())) != len(required)
        if identical_content:
            raise RuntimeError("Separation quality check failed: two or more stem files contain identical audio data")
        if full_mix_copies:
            raise RuntimeError(
                "Separation quality check failed: these outputs appear to be copies of the full mix: "
                + ", ".join(full_mix_copies)
            )
        if silent_stems:
            raise RuntimeError(
                "Separation quality check failed: these outputs contain no meaningful signal: "
                + ", ".join(silent_stems)
            )
        return {
            "source": source_info,
            "stems": report,
            "distinct_outputs": len(set(stem_hashes.values())) == 4,
            "full_mix_copy_detected": False,
            "silent_stems": silent_stems,
            "audit_scope": "Signal-level checks only; not a perceptual separation score.",
        }


def transcribe_melody(
    source: Path,
    supports_bend: bool = True,
    playable_range: list[int] | tuple[int, int] = (24, 108),
    progress_callback: Callable[[str, float], None] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Decode media and convert its dominant melodic line to note events.

    Basic Pitch is the bounded, progress-reporting note detector. The optional
    torchcrepe contour pass is only run when callers explicitly ask for bends;
    the cover re-voice workflow keeps it off so CPU-only laptops do not sit at 8%.
    """
    if progress_callback:
        progress_callback("decoding_instrument_phrase", 5)
    with _decoded_audio(source) as decoded_source:
        return _transcribe_melody_from_wav(
            decoded_source, supports_bend, playable_range, progress_callback
        )


def _transcribe_melody_from_wav(
    source: Path,
    supports_bend: bool = True,
    playable_range: list[int] | tuple[int, int] = (24, 108),
    progress_callback: Callable[[str, float], None] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Transcribe Basic Pitch notes, with optional expensive monophonic bend tracking."""
    try:
        import onnxruntime as ort
        import soundfile as sf
        from scipy.signal import resample_poly
    except ImportError as exc:
        raise RuntimeError("ONNX Runtime, soundfile and scipy are required for melody transcription") from exc

    audio, sample_rate = sf.read(source, dtype="float32", always_2d=True)
    mono = audio.mean(axis=1)
    if mono.size < int(sample_rate * 0.12):
        raise AudioValidationError("The selected instrument phrase is too short to transcribe")
    if sample_rate != 22050:
        divisor = math.gcd(sample_rate, 22050)
        mono = resample_poly(mono, 22050 // divisor, sample_rate // divisor).astype(np.float32)

    # Do not import basic_pitch itself: its package initializer may import TensorFlow.
    spec = importlib.util.find_spec("basic_pitch")
    if spec is None or spec.origin is None:
        raise RuntimeError("basic-pitch==0.4.0 must be installed with the project's no-deps ONNX setup")
    try:
        installed_version = importlib.metadata.version("basic-pitch")
    except importlib.metadata.PackageNotFoundError as exc:
        raise RuntimeError("basic-pitch distribution metadata is missing") from exc
    if installed_version != "0.4.0":
        raise RuntimeError(f"Expected basic-pitch==0.4.0, found {installed_version}")
    package_root = Path(spec.origin).resolve().parent
    official_model = package_root / "saved_models" / "icassp_2022" / "nmp.onnx"
    model_files = [official_model] if official_model.is_file() else sorted(package_root.rglob("*.onnx"))
    if not model_files:
        raise RuntimeError("Basic Pitch ONNX model is missing from the installed package")

    options = ort.SessionOptions()
    options.intra_op_num_threads = max(1, min(4, os.cpu_count() or 2))
    options.inter_op_num_threads = 1
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    session = ort.InferenceSession(str(model_files[0]), sess_options=options, providers=["CPUExecutionProvider"])
    output_names = {output.name for output in session.get_outputs()}
    note_output = "StatefulPartitionedCall:1"
    if note_output not in output_names:
        raise RuntimeError("The installed Basic Pitch ONNX graph does not expose the expected note activation output")

    model_input = session.get_inputs()[0]
    shape = model_input.shape
    fixed_dimensions = [int(item) for item in shape if isinstance(item, int) and item >= 4096]
    required_samples = fixed_dimensions[-1] if fixed_dimensions else 43844
    hop_samples = 22050
    frame_seconds = 256 / 22050
    frames_per_hop = round(hop_samples / 256)
    chunk_count = max(1, math.ceil(len(mono) / hop_samples))
    update_every = max(1, chunk_count // 24)
    activation_chunks: list[np.ndarray] = []
    if progress_callback:
        progress_callback("loading_melody_model", 9)

    for chunk_index, start in enumerate(range(0, max(1, len(mono)), hop_samples)):
        chunk = mono[start:start + required_samples]
        if len(chunk) < required_samples:
            chunk = np.pad(chunk, (0, required_samples - len(chunk)))
        else:
            chunk = chunk[:required_samples]
        value = chunk.astype(np.float32)
        if len(shape) == 3:
            value = value[None, :, None]
        elif len(shape) == 2:
            value = value[None, :]
        note_activations = session.run([note_output], {model_input.name: value})[0]
        activation = np.asarray(note_activations).squeeze()
        if activation.ndim != 2:
            raise RuntimeError("Unexpected Basic Pitch ONNX output rank; expected frames × pitches")
        if activation.shape[0] < activation.shape[1] and activation.shape[0] <= 128:
            activation = activation.T
        if activation.shape[-1] < 88:
            raise RuntimeError("Unexpected Basic Pitch ONNX output; expected an 88-key piano-roll head")
        activation_chunks.append(activation[:frames_per_hop, :88])
        if progress_callback and (chunk_index % update_every == 0 or chunk_index + 1 == chunk_count):
            progress_callback("transcribing_melody_notes", 10 + 31 * (chunk_index + 1) / chunk_count)

    piano_roll = np.concatenate(activation_chunks, axis=0)
    expected_frames = int(math.ceil(len(mono) / 256))
    piano_roll = piano_roll[:expected_frames]
    confidence = np.max(piano_roll, axis=1)
    dominant = np.argmax(piano_roll, axis=1).astype(np.int16) + 21
    # Basic Pitch activations on accompaniment stems are often quieter than on
    # isolated piano. A hysteresis-like floor plus temporal cleanup keeps usable
    # phrases without treating every low-confidence frame as a note.
    dominant[confidence < 0.20] = -1
    for index in range(1, len(dominant) - 1):
        if dominant[index - 1] >= 0 and dominant[index - 1] == dominant[index + 1]:
            dominant[index] = dominant[index - 1]

    notes: list[dict[str, Any]] = []
    cursor = 0
    while cursor < len(dominant):
        if dominant[cursor] < 0:
            cursor += 1
            continue
        pitch = int(dominant[cursor])
        first = cursor
        while cursor < len(dominant) and int(dominant[cursor]) == pitch:
            cursor += 1
        if cursor - first < 5:
            continue
        notes.append({
            "start": round(first * frame_seconds, 5),
            "end": round(cursor * frame_seconds, 5),
            "pitch": pitch,
            "velocity": max(48, min(116, int(np.mean(confidence[first:cursor]) * 118))),
            "bends": [],
        })

    if not notes:
        raise RuntimeError(
            "No stable melody notes were detected in this phrase. Choose a cleaner melodic phrase or a separated instrument stem; a full mixed song may not contain a single trackable melody line."
        )
    if progress_callback:
        progress_callback("cleaning_melody_notes", 45)

    contour: list[dict[str, Any]] = []
    expression: list[dict[str, Any]] = []
    if supports_bend:
        try:
            import torch
            import torchcrepe
            from scipy.signal import medfilt
        except ImportError as exc:
            raise RuntimeError("torch and torchcrepe are required only for detailed meend/bend extraction") from exc
        if progress_callback:
            progress_callback("tracking_pitch_bends", 49)
        tensor = torch.tensor(mono, dtype=torch.float32)[None, :]
        pitch_hop = 220
        pitch_hz, periodicity = torchcrepe.predict(
            tensor, 22050, pitch_hop, 50, 1100, model="full", batch_size=512,
            device="cuda" if torch.cuda.is_available() else "cpu", return_periodicity=True,
        )
        f0 = pitch_hz[0].detach().cpu().numpy()
        periodicity_values = periodicity[0].detach().cpu().numpy()
        hop_count = len(mono) // pitch_hop
        framed_audio = mono[:hop_count * pitch_hop].reshape(-1, pitch_hop)
        frame_rms = np.sqrt(np.mean(np.square(framed_audio), axis=1)) if hop_count else np.zeros(0)
        count = min(len(f0), len(frame_rms))
        f0, periodicity_values, frame_rms = f0[:count], periodicity_values[:count], frame_rms[:count]
        loudness_floor = max(0.0035, float(np.percentile(frame_rms, 30)) * 0.45) if len(frame_rms) else 0.0035
        voiced = (periodicity_values > 0.21) & (frame_rms > loudness_floor) & (f0 > 0)
        contour_values = np.full(count, np.nan, dtype=np.float32)
        contour_values[voiced] = 69 + 12 * np.log2(f0[voiced] / 440.0)
        valid = np.where(voiced, contour_values, np.nan)
        finite = np.where(np.isfinite(valid))[0]
        filtered = valid.copy()
        if len(finite) >= 3:
            filled = np.interp(np.arange(count), finite, valid[finite])
            filtered = medfilt(filled, kernel_size=5)
            filtered[~voiced] = np.nan
        contour = [{"time": round(index * 0.01, 4), "midi": round(float(value), 3)}
                   for index, value in enumerate(filtered) if np.isfinite(value)]
        if progress_callback:
            progress_callback("mapping_pitch_bends", 56)
        from swarcraft.services.music import map_meend_contour
        mapped_notes: list[dict[str, Any]] = []
        for note in notes:
            points = [point for point in contour if note["start"] <= point["time"] < note["end"]]
            mapped_notes.extend(map_meend_contour(note, points, playable_range))
        notes = mapped_notes
        if len(frame_rms):
            low_level, high_level = np.percentile(frame_rms, [15, 95])
            scale = max(float(high_level - low_level), 1e-5)
            for index in range(0, len(frame_rms), 3):
                if voiced[index]:
                    value = int(max(0, min(127, 24 + (frame_rms[index] - low_level) / scale * 103)))
                    expression.append({"time": round(index * 0.01, 4), "value": value})

    if not notes:
        raise RuntimeError("Pitch-bend mapping left no playable notes in the instrument's range")
    if progress_callback:
        progress_callback("melody_notes_ready", 58)
    return notes, contour, expression


def encode_export(source: Path, output: Path, output_format: str, loop_start: float | None = None,
                  loop_end: float | None = None) -> Path:
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise RuntimeError("ffmpeg is required for export encoding")
    output.parent.mkdir(parents=True, exist_ok=True)
    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(source)]
    if loop_start is not None and loop_end is not None:
        command.extend(["-ss", str(loop_start), "-t", str(loop_end - loop_start)])
    if output_format == "wav24":
        command.extend(["-c:a", "pcm_s24le", "-ar", "48000", "-ac", "2"])
    elif output_format == "mp3_320":
        command.extend(["-c:a", "libmp3lame", "-b:a", "320k"])
    else:
        raise ValueError("encode_export supports wav24 or mp3_320; stems_zip is assembled by the worker")
    command.append(str(output))
    completed = subprocess.run(command, check=False, capture_output=True, text=True, timeout=900)
    if completed.returncode != 0 or not output.is_file():
        raise RuntimeError(f"ffmpeg export failed: {completed.stderr[-1200:]}")
    return output
