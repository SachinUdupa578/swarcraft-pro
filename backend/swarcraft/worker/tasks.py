"""Celery workers for analysis, separation, MIDI rendering, taal and export jobs."""
from __future__ import annotations

import json
import math
import shutil
import subprocess
import uuid
import zipfile
from pathlib import Path
from typing import Any

from celery import shared_task

from swarcraft.core.config import get_settings
from swarcraft.core.database import database_from_settings
from swarcraft.services.audio import analyze_audio, encode_export, inspect_stem_separation, separate_stems, transcribe_melody
from swarcraft.services.catalogue import instrument as get_instrument
from swarcraft.services.jobs import save_generated_asset, update_job
from swarcraft.services.music import notes_to_midi, render_midi
from swarcraft.services.taal import generate_bol_events


def _asset_path(asset_id: str) -> tuple[Path, dict[str, Any]]:
    db = database_from_settings()
    with db.connect() as connection:
        row = connection.execute("SELECT * FROM assets WHERE id=?", (asset_id,)).fetchone()
        table = "assets"
        if row is None:
            row = connection.execute("SELECT * FROM generated_assets WHERE id=?", (asset_id,)).fetchone()
            table = "generated_assets"
    if row is None:
        raise ValueError(f"Unknown asset ID: {asset_id}")
    path = get_settings().project_data_dir / ("assets" if table == "assets" else "generated") / row["stored_name"]
    if not path.is_file():
        raise FileNotFoundError("Stored asset is missing")
    return path, dict(row)


def _register_generated(job_id: str, project_id: str, path: Path, kind: str,
                        mime: str, duration: float = 0.0) -> str:
    target_dir = get_settings().project_data_dir / "generated"
    target_dir.mkdir(parents=True, exist_ok=True)
    stored_name = f"{uuid.uuid4()}{path.suffix.lower()}"
    target = target_dir / stored_name
    shutil.copy2(path, target)
    return save_generated_asset(project_id, job_id, path.name, stored_name, kind, mime,
                                target.stat().st_size, duration)


def _save_project(project_id: str, data: dict[str, Any]) -> None:
    db = database_from_settings()
    with db.connect() as connection:
        connection.execute("UPDATE projects SET data_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
                           (json.dumps(data), project_id))
        connection.commit()


def _project_bpm(project_id: str, target_track_id: str | None = None) -> float:
    db = database_from_settings()
    with db.connect() as connection:
        row = connection.execute("SELECT data_json FROM projects WHERE id=?", (project_id,)).fetchone()
    if row is None:
        raise ValueError("Project does not exist")
    project = json.loads(row["data_json"])
    if target_track_id:
        target = next((item for item in project.get("tracks", []) if item.get("id") == target_track_id), None)
        if target:
            deck_id = target.get("deckId", "A")
            board = next((item for item in project.get("soundboards", []) if item.get("id") == deck_id), None)
            if board:
                return float(board.get("bpm", project.get("bpm", 120)))
    return float(project.get("bpm", 120))


def _add_track_clip(project_id: str, track_type: str, track_name: str, asset_id: str,
                    duration: float, midi: dict[str, Any] | None = None,
                    target_track_id: str | None = None, start_seconds: float = 0.0) -> None:
    """Append a rendered clip using one locked read-modify-write transaction."""
    db = database_from_settings()
    with db.connect() as connection:
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute("SELECT data_json FROM projects WHERE id=?", (project_id,)).fetchone()
        if row is None:
            raise ValueError("Project does not exist")
        project = json.loads(row["data_json"])
        track = next((item for item in project["tracks"] if target_track_id and item["id"] == target_track_id), None)
        if target_track_id and track is None:
            raise ValueError(f"Target track does not exist in this project: {target_track_id}")
        if track is None:
            track = next((item for item in project["tracks"] if item["name"] == track_name), None)
        if track is None:
            track = {"id": str(uuid.uuid4()), "name": track_name, "type": track_type,
                     "gainDb": 0, "pan": 0, "mute": False, "solo": False, "arm": False,
                     "fx": [], "clips": []}
            project["tracks"].append(track)
        track.setdefault("clips", [])
        if not any(clip.get("assetId") == asset_id for clip in track["clips"]):
            track["clips"].append({"id": str(uuid.uuid4()), "assetId": asset_id,
                                   "start": max(0.0, float(start_seconds)), "offset": 0,
                                   "duration": duration, "gainDb": 0, "fadeIn": 0, "fadeOut": 0,
                                   "pitchShift": 0, "muted": False, "midi": midi})
        connection.execute("UPDATE projects SET data_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
                           (json.dumps(project), project_id))
        connection.commit()


def _attach_separated_stems(project_id: str, source_asset_id: str,
                            stem_assets: dict[str, str], duration: float, deck_id: str = "A") -> None:
    """Attach four stems to fixed original slots on one soundboard atomically."""
    expected = ("vocals", "drums", "bass", "other")
    if set(stem_assets) != set(expected):
        raise RuntimeError(f"Expected four separated assets; received: {sorted(stem_assets)}")
    if deck_id not in {"A", "B"}:
        raise ValueError("deck_id must be A or B")
    db = database_from_settings()
    with db.connect() as connection:
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute("SELECT data_json FROM projects WHERE id=?", (project_id,)).fetchone()
        if row is None:
            raise ValueError("Project does not exist")
        project = json.loads(row["data_json"])
        project.setdefault("tracks", [])
        boards = project.setdefault("soundboards", [
            {"id": "A", "name": "Soundboard A", "bpm": float(project.get("bpm", 120)), "beatOffset": 0, "taalId": project.get("taalId"), "sourceAssetId": None, "sourceFilename": None, "gainDb": 0},
            {"id": "B", "name": "Soundboard B", "bpm": 120, "beatOffset": 0, "taalId": "teentaal", "sourceAssetId": None, "sourceFilename": None, "gainDb": 0},
        ])
        board = next((item for item in boards if item.get("id") == deck_id), None)
        if board is None:
            board = {"id": deck_id, "name": f"Soundboard {deck_id}", "bpm": 120, "beatOffset": 0, "taalId": "teentaal", "sourceAssetId": None, "sourceFilename": None, "gainDb": 0}
            boards.append(board)
        board["sourceAssetId"] = source_asset_id
        asset_row = connection.execute("SELECT filename FROM assets WHERE id=? AND project_id=?", (source_asset_id, project_id)).fetchone()
        if asset_row:
            board["sourceFilename"] = str(asset_row["filename"])

        # The full mix is preserved as a hidden reference, never mixed by default.
        reference = next((item for item in project["tracks"]
                          if item.get("deckId", "A") == deck_id and item.get("isReference")), None)
        if reference is None:
            reference = {"id": str(uuid.uuid4()), "name": f"{deck_id} · Source reference", "type": "other",
                         "deckId": deck_id, "isReference": True, "gainDb": 0, "pan": 0,
                         "mute": True, "solo": False, "arm": False, "fx": [], "clips": []}
            project["tracks"].append(reference)
        reference["clips"] = [clip for clip in reference.get("clips", []) if clip.get("assetId") != source_asset_id]
        reference["clips"].append({"id": str(uuid.uuid4()), "assetId": source_asset_id,
                                   "start": 0.0, "offset": 0.0, "duration": duration,
                                   "gainDb": 0.0, "fadeIn": 0.0, "fadeOut": 0.0,
                                   "pitchShift": 0, "muted": False, "midi": None})
        reference["mute"] = True
        reference["solo"] = False

        definitions = {
            "vocals": ("vocals", "vocals", 0, "Original Vocal"),
            "drums": ("percussion", "percussion", 0, "Original Percussion"),
            "bass": ("bass", "bass", 0, "Original Bass"),
            "other": ("melodic", "melodic", 0, "Original Instrument Mix"),
        }
        old_rows = connection.execute(
            "SELECT id FROM generated_assets WHERE project_id=? AND kind='stem'", (project_id,)
        ).fetchall()
        old_generated_ids = {str(item["id"]) for item in old_rows} - set(stem_assets.values())
        for stem in expected:
            track_type, category, slot_index, name = definitions[stem]
            track = next((item for item in project["tracks"]
                          if item.get("deckId", "A") == deck_id and item.get("slotCategory") == category
                          and int(item.get("slotIndex", -1)) == slot_index), None)
            if track is None:
                track = {"id": str(uuid.uuid4()), "name": name, "type": track_type,
                         "deckId": deck_id, "slotCategory": category, "slotIndex": slot_index,
                         "instrumentId": None, "gainDb": 0, "pan": 0, "mute": False,
                         "solo": False, "arm": False, "fx": [], "clips": [], "isReference": False}
                project["tracks"].append(track)
            track.setdefault("clips", [])
            # Keep user's imported clips and edits; replace only older generated stem clips in this slot.
            track["clips"] = [clip for clip in track["clips"] if clip.get("assetId") not in old_generated_ids]
            track["mute"] = False
            track["solo"] = False
            track["clips"].append({"id": str(uuid.uuid4()), "assetId": stem_assets[stem],
                                   "start": 0.0, "offset": 0.0, "duration": duration,
                                   "gainDb": 0.0, "fadeIn": 0.0, "fadeOut": 0.0,
                                   "pitchShift": 0, "muted": False, "midi": None})

        connection.execute("UPDATE projects SET data_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
                           (json.dumps(project), project_id))
        connection.commit()


@shared_task(name="swarcraft.runtime.ping")
def runtime_ping() -> dict[str, str | int]:
    import os
    import platform
    from datetime import datetime, timezone
    return {"status": "ok", "worker_pid": os.getpid(), "python": platform.python_version(),
            "checked_at": datetime.now(timezone.utc).isoformat()}


@shared_task(bind=True, name="swarcraft.jobs.separate_stems")
def separate_stems_task(self, job_id: str, project_id: str, asset_id: str, quality: str, deck_id: str = "A") -> dict[str, Any]:
    try:
        source, metadata = _asset_path(asset_id)
        root = get_settings().project_data_dir / "jobs" / job_id
        root.mkdir(parents=True, exist_ok=True)
        def report_progress(stage: str, progress: float) -> None:
            update_job(job_id, stage, progress)

        outputs = separate_stems(source, root / "separation", quality, progress_callback=report_progress)
        # Audit signal content before registering it. Four different filenames are
        # not sufficient: reject a model output that is effectively the full mix.
        update_job(job_id, "validating_stems", 78)
        diagnostics = inspect_stem_separation(source, outputs)
        result_assets: dict[str, str] = {}
        for index, stem in enumerate(("vocals", "drums", "bass", "other"), start=1):
            path = outputs[stem]
            update_job(job_id, f"registering_{stem}", 80 + index * 3)
            asset_id_out = _register_generated(job_id, project_id, path, "stem", "audio/wav", float(metadata["duration"]))
            result_assets[stem] = asset_id_out
        # One project write attaches all four clips and mutes the source reference.
        update_job(job_id, "attaching_stems", 95)
        _attach_separated_stems(project_id, asset_id, result_assets, float(metadata["duration"]), deck_id)
        result = {"assets": result_assets, "duration": float(metadata["duration"]),
                  "sample_aligned": True, "quality": quality, "diagnostics": diagnostics,
                  "original_reference_muted": True, "deck_id": deck_id, "source_asset_id": asset_id}
        update_job(job_id, "complete", 100, "completed", result=result)
        return result
    except Exception as exc:
        update_job(job_id, "failed", 100, "failed", error=f"{type(exc).__name__}: {exc}")
        raise


def _median_voice_f0(path: Path, max_seconds: float = 35.0) -> float | None:
    """Best-effort median fundamental estimate used to reject wrong-register renders."""
    try:
        import librosa
        import numpy as np
        import soundfile as sf
        with sf.SoundFile(str(path)) as source:
            samples = source.read(frames=min(len(source), int(source.samplerate * max_seconds)), dtype="float32", always_2d=True)
            sample_rate = source.samplerate
        mono = samples.mean(axis=1)
        if sample_rate != 22050:
            mono = librosa.resample(mono, orig_sr=sample_rate, target_sr=22050)
        if len(mono) < 4096:
            return None
        f0 = librosa.yin(mono, fmin=28.0, fmax=1400.0, sr=22050, frame_length=2048, hop_length=512)
        energy = librosa.feature.rms(y=mono, frame_length=2048, hop_length=512)[0]
        count = min(len(f0), len(energy))
        f0, energy = f0[:count], energy[:count]
        floor = max(0.002, float(np.percentile(energy, 35)) * 0.55)
        voiced = f0[(energy > floor) & np.isfinite(f0) & (f0 >= 28) & (f0 <= 1400)]
        if len(voiced) < 6:
            return None
        return float(np.median(voiced))
    except Exception:
        return None


def _pad_audio_to_duration(path: Path, duration: float) -> None:
    """Keep a synthesized phrase aligned to the source clip, including silent gaps."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg is required to align the instrument render to its source phrase")
    padded = path.with_name(f"{path.stem}-aligned.wav")
    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(path),
               "-af", "apad", "-t", f"{max(0.12, duration):.6f}", "-ar", "48000", "-ac", "2",
               "-c:a", "pcm_s24le", str(padded)]
    completed = subprocess.run(command, check=False, capture_output=True, text=True, timeout=240)
    if completed.returncode != 0 or not padded.is_file() or padded.stat().st_size < 4096:
        detail = (completed.stderr or completed.stdout or "FFmpeg could not align the rendered phrase").strip()
        raise RuntimeError(detail[-1200:])
    padded.replace(path)


def _assert_audio_not_silent(path: Path) -> float:
    import numpy as np
    import soundfile as sf
    square_sum = 0.0
    sample_count = 0
    with sf.SoundFile(str(path)) as audio:
        duration = float(audio.frames / audio.samplerate)
        while True:
            block = audio.read(32768, dtype="float32", always_2d=True)
            if block.size == 0:
                break
            square_sum += float(np.square(block).sum())
            sample_count += int(block.size)
    rms = (square_sum / max(1, sample_count)) ** 0.5
    if rms < 0.00012:
        raise RuntimeError("The selected phrase rendered as silence. No playable notes were produced for this instrument.")
    return duration


@shared_task(bind=True, name="swarcraft.jobs.vocal_octave_shift")
def vocal_octave_shift_task(self, job_id: str, project_id: str, asset_id: str, semitones: int) -> dict[str, Any]:
    """Render a verified one-octave vocal transpose with R3 formant preservation."""
    try:
        import soundfile as sf
        from swarcraft.services.audio import _decoded_audio, render_vocal_octave

        source, metadata = _asset_path(asset_id)
        root = get_settings().project_data_dir / "jobs" / job_id
        root.mkdir(parents=True, exist_ok=True)
        output = root / f"vocal-octave-{semitones:+d}.wav"
        update_job(job_id, "decoding_vocal_phrase", 8)
        measured_source = None
        with _decoded_audio(source) as decoded:
            measured_source = _median_voice_f0(decoded)
            if not measured_source:
                raise RuntimeError(
                    "The selected phrase has no stable vocal fundamental. Choose a clean vocal clip, not a full instrumental mix."
                )
            update_job(job_id, "high_quality_formant_processing", 26)
            processor = render_vocal_octave(decoded, output, semitones)
        if not output.is_file() or output.stat().st_size < 4096:
            raise RuntimeError("Formant-preserving octave render produced no valid WAV file")
        info = sf.info(str(output))
        if abs(float(info.duration) - float(metadata["duration"])) > 0.12:
            raise RuntimeError("Octave render changed the vocal phrase duration unexpectedly")

        update_job(job_id, "verifying_octave_register", 82)
        measured_output = _median_voice_f0(output)
        if not measured_source or not measured_output:
            raise RuntimeError("The octave verifier could not find a stable vocal fundamental. Select a longer, cleaner vocal phrase so the register change can be verified.")
        measured_shift = 12.0 * math.log2(measured_output / measured_source)
        if abs(measured_shift - semitones) > 2.0:
            raise RuntimeError(
                f"Octave verification failed: expected {semitones:+d} semitones, measured about {measured_shift:+.1f}. The render was rejected instead of adding a same-register pitch change."
            )
        update_job(job_id, "registering_octave_vocal", 92)
        rendered_asset = _register_generated(job_id, project_id, output, "vocal_octave", "audio/wav", float(info.duration))
        result = {"audio_asset_id": rendered_asset, "source_asset_id": asset_id,
                  "semitones": semitones, "octaves": 1 if semitones > 0 else -1,
                  "formant_preserved": True, "quality_engine": processor["engine"],
                  "frequency_ratio": processor["frequency_ratio"], "measured_semitone_shift": measured_shift,
                  "duration": float(info.duration)}
        update_job(job_id, "complete", 100, "completed", result=result)
        return result
    except Exception as exc:
        update_job(job_id, "failed", 100, "failed", error=f"{type(exc).__name__}: {exc}")
        raise


@shared_task(bind=True, name="swarcraft.jobs.melody_to_instrument")
def melody_to_instrument_task(self, job_id: str, project_id: str, asset_id: str,
                              instrument_id: str, tonic: int,
                              target_track_id: str | None = None,
                              start_seconds: float = 0.0) -> dict[str, Any]:
    try:
        source, metadata = _asset_path(asset_id)
        update_job(job_id, "preparing_melodic_phrase", 4)
        instrument = get_instrument(instrument_id)

        def report_transcription(stage: str, progress: float) -> None:
            update_job(job_id, stage, min(58, int(progress)))

        # The fast, bounded pass extracts note events only. Running full torchcrepe
        # tracking over an entire 4–5 minute song on a CPU laptop is what left the
        # old task apparently frozen at 8%; expressive bends are an optional pass.
        notes, contour, expression = transcribe_melody(
            source, supports_bend=False,
            playable_range=instrument["playable_range"],
            progress_callback=report_transcription,
            max_polyphony=int(instrument.get("max_polyphony", 4)),
        )
        if not notes:
            raise RuntimeError("No playable melody notes were detected. Select a cleaner, isolated melody phrase and try again.")
        low_pitch, high_pitch = (int(value) for value in instrument["playable_range"])
        for note in notes:
            pitch = int(note["pitch"])
            if not low_pitch <= pitch <= high_pitch:
                raise RuntimeError(
                    f"Transcription returned MIDI note {pitch} outside {instrument['name']}'s playable range "
                    f"({low_pitch}–{high_pitch}). The note was rejected instead of octave-wrapped."
                )
            note["pitch"] = pitch
            note["bends"] = []
        update_job(job_id, "writing_instrument_midi", 62)
        root = get_settings().project_data_dir / "jobs" / job_id
        root.mkdir(parents=True, exist_ok=True)
        midi_path = root / f"{instrument_id}.mid"
        wav_path = root / f"{instrument_id}.wav"
        project_bpm = _project_bpm(project_id, target_track_id)
        notes_to_midi(notes, instrument_id, midi_path, bpm=project_bpm, expression=expression)
        update_job(job_id, "rendering_instrument_audio", 76)
        render_midi(midi_path, wav_path, instrument_id)
        update_job(job_id, "aligning_instrument_phrase", 88)
        _pad_audio_to_duration(wav_path, float(metadata["duration"]))
        actual_duration = _assert_audio_not_silent(wav_path)
        wav_asset = _register_generated(job_id, project_id, wav_path, "instrument_render", "audio/wav", actual_duration)
        midi_asset = _register_generated(job_id, project_id, midi_path, "midi", "audio/midi", float(metadata["duration"]))
        midi_data = {"instrumentId": instrument_id, "notes": notes, "expression": expression}
        _add_track_clip(project_id, "melodic", instrument["name"], wav_asset,
                        actual_duration, midi_data,
                        target_track_id=target_track_id, start_seconds=start_seconds)
        result = {"audio_asset_id": wav_asset, "midi_asset_id": midi_asset, "instrument_id": instrument_id,
                  "notes": notes, "pitch_contour": contour, "expression": expression,
                  "supports_bend": False, "expressive_bends_extracted": False,
                  "rendered_duration": actual_duration, "rms_validated": True,
                  "target_track_id": target_track_id, "start_seconds": start_seconds}
        update_job(job_id, "complete", 100, "completed", result=result)
        return result
    except Exception as exc:
        update_job(job_id, "failed", 100, "failed", error=f"{type(exc).__name__}: {exc}")
        raise


@shared_task(bind=True, name="swarcraft.jobs.render_midi")
def render_midi_task(self, job_id: str, project_id: str, instrument_id: str,
                     notes: list[dict], tonic: int, output_name: str,
                     expression: list[dict] | None = None) -> dict[str, Any]:
    try:
        update_job(job_id, "writing_midi", 15)
        root = get_settings().project_data_dir / "jobs" / job_id
        root.mkdir(parents=True, exist_ok=True)
        midi_path = root / f"{output_name}.mid"
        wav_path = root / f"{output_name}.wav"
        project_bpm = _project_bpm(project_id)
        instrument = get_instrument(instrument_id)
        from swarcraft.services.music import normalize_pitch
        rendered_notes = []
        for note in notes:
            normalized = {**note, "pitch": normalize_pitch(int(note["pitch"]), instrument["playable_range"])}
            if not instrument["supports_bend"]:
                normalized["bends"] = []
            rendered_notes.append(normalized)
        notes_to_midi(rendered_notes, instrument_id, midi_path, bpm=project_bpm, expression=expression or [])
        update_job(job_id, "rendering_fluidsynth", 55)
        render_midi(midi_path, wav_path, instrument_id)
        wav_asset = _register_generated(job_id, project_id, wav_path, "instrument_render", "audio/wav")
        midi_asset = _register_generated(job_id, project_id, midi_path, "midi", "audio/midi")
        result = {"audio_asset_id": wav_asset, "midi_asset_id": midi_asset, "notes": rendered_notes,
                  "expression": expression or [], "instrument_id": instrument_id,
                  "supports_bend": instrument["supports_bend"]}
        update_job(job_id, "complete", 100, "completed", result=result)
        return result
    except Exception as exc:
        update_job(job_id, "failed", 100, "failed", error=f"{type(exc).__name__}: {exc}")
        raise


@shared_task(bind=True, name="swarcraft.jobs.generate_taal")
def generate_taal_task(self, job_id: str, project_id: str, taal_id: str, instrument_id: str,
                       bpm: float, bars: int, tonic: int, sections: list[dict], variation: bool,
                       tihai: dict[str, int] | None = None, target_track_id: str | None = None,
                       start_seconds: float = 0.0, duration_seconds: float | None = None) -> dict[str, Any]:
    try:
        from swarcraft.services.catalogue import taal as get_taal
        from swarcraft.services.taal import tihai_strokes
        instrument = get_instrument(instrument_id)
        spec = get_taal(taal_id)
        update_job(job_id, "generating_bol_grid", 20)
        events = generate_bol_events(taal_id, instrument, bpm, bars, tonic, sections, variation)
        requested_duration = float(duration_seconds) if duration_seconds is not None else None
        notes = []
        for event in events:
            if requested_duration is not None and event.start >= requested_duration:
                continue
            event_end = min(event.end, requested_duration) if requested_duration is not None else event.end
            if event_end <= event.start:
                continue
            notes.append({"start": event.start, "end": event_end, "pitch": event.pitch,
                          "velocity": 92, "bol": event.bol})
        if not notes:
            raise ValueError("The selected time range is too short for a playable taal phrase")
        if tihai:
            phrase = int(tihai["phrase_matras"])
            gap = int(tihai.get("gap_matras", 0))
            strokes = tihai_strokes(int(spec["matras"]), phrase, gap, sam_index=bars * int(spec["matras"]))
            if not strokes or strokes[0] < 0:
                raise ValueError("Tihai phrase and gap must fit before the next sam within one taal cycle")
            beat_seconds = 60.0 / bpm
            for stroke in strokes:
                bol = "Dha"
                low, high = (int(value) for value in instrument.get("playable_range", [0, 127]))
                raw_pitches = instrument.get("bol_to_midi", {}).get(bol, 36)
                pitches = raw_pitches if isinstance(raw_pitches, list) else [raw_pitches]
                tonic_shift = 0 if instrument_id == "tabla" else int(tonic) - int(instrument.get("native_pitch", 60))
                for raw_pitch in pitches:
                    pitch = max(low, min(high, int(raw_pitch) + tonic_shift))
                    notes.append({"start": stroke * beat_seconds,
                                  "end": (stroke + 0.8) * beat_seconds,
                                  "pitch": pitch, "velocity": 112, "bol": "Tihai"})
        if requested_duration is not None:
            bounded_notes = []
            for note in notes:
                note_start = float(note["start"])
                note_end = min(float(note["end"]), requested_duration)
                if note_start < requested_duration and note_end > note_start:
                    bounded_notes.append({**note, "end": note_end})
            notes = bounded_notes
        notes.sort(key=lambda item: item["start"])
        root = get_settings().project_data_dir / "jobs" / job_id
        midi_path, wav_path = root / "taal.mid", root / "taal.wav"
        update_job(job_id, "rendering_taal_midi", 45)
        notes_to_midi(notes, instrument_id, midi_path, bpm=bpm)
        update_job(job_id, "rendering_fluidsynth", 65)
        render_midi(midi_path, wav_path, instrument_id)
        duration = requested_duration if requested_duration is not None else max(
            bars * spec["matras"] * 60 / bpm,
            max((note["end"] for note in notes), default=0.0),
        )
        wav_asset = _register_generated(job_id, project_id, wav_path, "taal_render", "audio/wav", duration)
        midi_asset = _register_generated(job_id, project_id, midi_path, "midi", "audio/midi", duration)
        midi_data = {"instrumentId": instrument_id, "notes": notes, "expression": []}
        _add_track_clip(project_id, "percussion", f"{spec['name']} · {instrument['name']}", wav_asset, duration, midi_data,
                        target_track_id=target_track_id, start_seconds=start_seconds)
        result = {"audio_asset_id": wav_asset, "midi_asset_id": midi_asset, "notes": notes,
                  "taal_id": taal_id, "matras": spec["matras"], "verified": spec["verified"],
                  "target_track_id": target_track_id, "start_seconds": start_seconds,
                  "duration_seconds": duration}
        update_job(job_id, "complete", 100, "completed", result=result)
        return result
    except Exception as exc:
        update_job(job_id, "failed", 100, "failed", error=f"{type(exc).__name__}: {exc}")
        raise


@shared_task(bind=True, name="swarcraft.jobs.encode_export")
def encode_export_task(self, job_id: str, project_id: str, asset_id: str, output_format: str,
                       loop_start: float | None, loop_end: float | None, stems: list[str]) -> dict[str, Any]:
    try:
        source, source_metadata = _asset_path(asset_id)
        root = get_settings().project_data_dir / "jobs" / job_id
        root.mkdir(parents=True, exist_ok=True)
        if output_format == "stems_zip":
            if not stems:
                raise ValueError("stems_zip requires one or more stem asset IDs")
            archive = root / "swarcraft-stems.zip"
            with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=5) as bundle:
                for stem_id in stems:
                    stem_path, stem_metadata = _asset_path(stem_id)
                    encoded = root / f"{Path(stem_metadata['filename']).stem}-24bit.wav"
                    encode_export(stem_path, encoded, "wav24", loop_start, loop_end)
                    bundle.write(encoded, arcname=encoded.name)
            output = archive
            mime = "application/zip"
        else:
            ext = "wav" if output_format == "wav24" else "mp3"
            output = root / f"swarcraft-export.{ext}"
            update_job(job_id, "encoding_export", 30)
            encode_export(source, output, output_format, loop_start, loop_end)
            mime = "audio/wav" if ext == "wav" else "audio/mpeg"
        asset = _register_generated(job_id, project_id, output, "export", mime, float(source_metadata["duration"]))
        result = {"asset_id": asset, "filename": output.name, "format": output_format}
        update_job(job_id, "complete", 100, "completed", result=result)
        return result
    except Exception as exc:
        update_job(job_id, "failed", 100, "failed", error=f"{type(exc).__name__}: {exc}")
        raise

@shared_task(name="swarcraft.catalogue.render_raga_auditions")
def render_raga_auditions_task() -> dict[str, Any]:
    """Render short, server-side FluidSynth previews for the bundled raga suggestions."""
    from swarcraft.services.catalogue import ragas
    from swarcraft.core.database import database_from_settings

    intervals = {
        "yaman": [0, 2, 4, 6, 7, 9, 11], "bhairavi": [0, 1, 3, 5, 7, 8, 10],
        "bhupali": [0, 2, 4, 7, 9], "desh": [0, 2, 5, 7, 9, 10],
        "shivaranjani": [0, 2, 3, 7, 9], "charukesi": [0, 2, 4, 5, 7, 8, 11],
        "kafi": [0, 2, 3, 5, 7, 9, 10], "bhairav": [0, 1, 4, 5, 7, 8, 11],
        "darbari-kanada": [0, 2, 3, 5, 7, 9, 10], "pahadi": [0, 2, 4, 7, 9, 10, 11],
        "kirwani": [0, 2, 3, 5, 7, 8, 11], "hamsadhwani": [0, 2, 4, 7, 11],
    }
    settings = get_settings()
    destination = settings.project_data_dir / "raga-auditions"
    work = settings.project_data_dir / "raga-audition-work"
    destination.mkdir(parents=True, exist_ok=True)
    work.mkdir(parents=True, exist_ok=True)
    db = database_from_settings()
    db.initialize()
    rendered = 0
    failures: list[str] = []
    for raga in ragas():
        try:
            with db.connect() as connection:
                existing = connection.execute("SELECT id FROM raga_auditions WHERE raga_id=?", (raga["id"],)).fetchone()
            if existing and (destination / f"{raga['id']}.wav").is_file():
                continue
            pitches = [60 + value for value in intervals[raga["id"]]] + [72]
            notes = [{"start": index * 0.36, "end": index * 0.36 + 0.30,
                      "pitch": pitch, "velocity": 83, "bends": []}
                     for index, pitch in enumerate(pitches)]
            midi_path = work / f"{raga['id']}.mid"
            wav_path = work / f"{raga['id']}.wav"
            notes_to_midi(notes, "bansuri", midi_path, bpm=112)
            render_midi(midi_path, wav_path, "bansuri")
            stored_name = f"{raga['id']}.wav"
            target = destination / stored_name
            shutil.copy2(wav_path, target)
            audition_id = str(uuid.uuid4())
            with db.connect() as connection:
                connection.execute(
                    "INSERT INTO raga_auditions(id,raga_id,filename,stored_name,mime_type,size_bytes,duration) "
                    "VALUES(?,?,?,?,?,?,?) ON CONFLICT(raga_id) DO UPDATE SET id=excluded.id, "
                    "filename=excluded.filename,stored_name=excluded.stored_name,mime_type=excluded.mime_type, "
                    "size_bytes=excluded.size_bytes,duration=excluded.duration",
                    (audition_id, raga["id"], f"{raga['name']} audition.wav", stored_name,
                     "audio/wav", target.stat().st_size, len(notes) * 0.36),
                )
                connection.commit()
            rendered += 1
        except Exception as exc:
            failures.append(f"{raga['id']}: {type(exc).__name__}: {exc}")
    return {"rendered": rendered, "failures": failures}


try:
    from celery.signals import worker_ready
except ImportError:
    worker_ready = None

if worker_ready is not None:
    @worker_ready.connect
    def enqueue_raga_auditions(sender=None, **kwargs):  # type: ignore[no-untyped-def]
        if sender is not None:
            sender.app.send_task("swarcraft.catalogue.render_raga_auditions")
