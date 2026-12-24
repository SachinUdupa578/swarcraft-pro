"""Celery workers for analysis, separation, MIDI rendering, taal and export jobs."""
from __future__ import annotations

import json
import shutil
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


def _project_bpm(project_id: str) -> float:
    db = database_from_settings()
    with db.connect() as connection:
        row = connection.execute("SELECT data_json FROM projects WHERE id=?", (project_id,)).fetchone()
    if row is None:
        raise ValueError("Project does not exist")
    return float(json.loads(row["data_json"]).get("bpm", 120))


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
                            stem_assets: dict[str, str], duration: float) -> None:
    """Attach all four stem clips atomically and mute the full-mix reference.

    A single transaction avoids the old four sequential project writes, which
    could be overwritten by a concurrent browser autosave between stem inserts.
    """
    expected = ("vocals", "drums", "bass", "other")
    if set(stem_assets) != set(expected):
        raise RuntimeError(f"Expected four separated assets; received: {sorted(stem_assets)}")
    db = database_from_settings()
    with db.connect() as connection:
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute("SELECT data_json FROM projects WHERE id=?", (project_id,)).fetchone()
        if row is None:
            raise ValueError("Project does not exist")
        project = json.loads(row["data_json"])
        project.setdefault("tracks", [])

        # Always preserve the imported full mix as a reference lane. It is
        # muted after separation so the reference is never summed with its stems.
        original = next((item for item in project["tracks"]
                         if str(item.get("name", "")).lower().startswith("original")), None)
        if original is None:
            original = {"id": str(uuid.uuid4()), "name": "Original · Reference", "type": "vocals",
                        "gainDb": 0, "pan": 0, "mute": True, "solo": False, "arm": False,
                        "fx": [], "clips": []}
            project["tracks"].insert(0, original)
        original.setdefault("clips", [])
        if not any(clip.get("assetId") == source_asset_id for clip in original["clips"]):
            original["clips"].append({"id": str(uuid.uuid4()), "assetId": source_asset_id,
                                      "start": 0.0, "offset": 0.0, "duration": duration,
                                      "gainDb": 0.0, "fadeIn": 0.0, "fadeOut": 0.0,
                                      "pitchShift": 0, "muted": False, "midi": None})
        original["mute"] = True
        original["solo"] = False

        definitions = {
            "vocals": ("vocals", "Vocals"),
            "drums": ("percussion", "Percussion"),
            "bass": ("bass", "Bass"),
            "other": ("other", "Other"),
        }
        # Previous generated stems are replaced on the primary stem lanes only.
        # User-imported/recorded clips and custom duplicate lanes are preserved.
        generated_rows = connection.execute(
            "SELECT id FROM generated_assets WHERE project_id=? AND kind='stem'", (project_id,)
        ).fetchall()
        old_generated_ids = {str(item["id"]) for item in generated_rows} - set(stem_assets.values())
        for stem in expected:
            track_type, preferred_name = definitions[stem]
            candidates = [item for item in project["tracks"]
                          if item.get("type") == track_type
                          and not str(item.get("name", "")).lower().startswith("original")]
            track = next((item for item in candidates if item.get("name") == preferred_name), None)
            if track is None:
                track = next((item for item in candidates if not item.get("clips")), None)
            if track is None:
                track = {"id": str(uuid.uuid4()), "name": preferred_name, "type": track_type,
                         "gainDb": 0, "pan": 0, "mute": False, "solo": False, "arm": False,
                         "fx": [], "clips": []}
                project["tracks"].append(track)
            track.setdefault("clips", [])
            # Ensure generated stems are enabled on first playback. Auditioning
            # one lane is a separate exclusive-solo operation in the frontend.
            track["mute"] = False
            track["solo"] = False
            # The old UI called the general percussion stem "Drums". If a
            # dedicated empty Percussion lane now exists, discard only the
            # obsolete generated stem from the legacy lane and remove it when empty.
            if stem == "drums":
                for item in list(project["tracks"]):
                    if item is not track and str(item.get("name", "")).lower() == "drums":
                        item["clips"] = [clip for clip in item.get("clips", [])
                                         if clip.get("assetId") not in old_generated_ids]
                        if not item["clips"]:
                            project["tracks"].remove(item)
            if track.get("name") == "Drums":
                track["name"] = "Percussion"
            # Remove only older generated stem clips from the selected primary
            # lane; retain voice takes, imported loops, MIDI phrases and effects.
            track["clips"] = [clip for clip in track["clips"]
                              if clip.get("assetId") not in old_generated_ids]
            asset_id = stem_assets[stem]
            track["clips"].append({"id": str(uuid.uuid4()), "assetId": asset_id,
                                   "start": 0.0, "offset": 0.0, "duration": duration,
                                   "gainDb": 0.0, "fadeIn": 0.0, "fadeOut": 0.0,
                                   "pitchShift": 0, "muted": False, "midi": None})

        # Stems are intended to replace the reference mix in the active mix.
        # Keeping the original as a muted reference prevents the source plus
        # its four components from being summed and sounding like another copy.
        for track in project["tracks"]:
            if str(track.get("name", "")).lower().startswith("original"):
                if any(clip.get("assetId") == source_asset_id for clip in track.get("clips", [])) or track.get("name") == "Original":
                    track["mute"] = True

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
def separate_stems_task(self, job_id: str, project_id: str, asset_id: str, quality: str) -> dict[str, Any]:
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
        _attach_separated_stems(project_id, asset_id, result_assets, float(metadata["duration"]))
        result = {"assets": result_assets, "duration": float(metadata["duration"]),
                  "sample_aligned": True, "quality": quality, "diagnostics": diagnostics,
                  "original_reference_muted": True}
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
        update_job(job_id, "transcribing_basic_pitch", 8)
        instrument = get_instrument(instrument_id)
        notes, contour, expression = transcribe_melody(
            source, supports_bend=bool(instrument["supports_bend"]),
            playable_range=instrument["playable_range"],
        )
        instrument = get_instrument(instrument_id)
        from swarcraft.services.music import normalize_pitch
        for note in notes:
            note["pitch"] = normalize_pitch(int(note["pitch"]), instrument["playable_range"])
            if not instrument["supports_bend"]:
                note["bends"] = []
        update_job(job_id, "writing_midi", 52)
        root = get_settings().project_data_dir / "jobs" / job_id
        midi_path = root / f"{instrument_id}.mid"
        wav_path = root / f"{instrument_id}.wav"
        project_bpm = _project_bpm(project_id)
        notes_to_midi(notes, instrument_id, midi_path, bpm=project_bpm, expression=expression)
        update_job(job_id, "rendering_fluidsynth", 70)
        render_midi(midi_path, wav_path, instrument_id)
        wav_asset = _register_generated(job_id, project_id, wav_path, "instrument_render", "audio/wav", float(metadata["duration"]))
        midi_asset = _register_generated(job_id, project_id, midi_path, "midi", "audio/midi", float(metadata["duration"]))
        midi_data = {"instrumentId": instrument_id, "notes": notes, "expression": expression}
        _add_track_clip(project_id, "melodic", instrument["name"], wav_asset,
                        float(metadata["duration"]), midi_data,
                        target_track_id=target_track_id, start_seconds=start_seconds)
        result = {"audio_asset_id": wav_asset, "midi_asset_id": midi_asset, "instrument_id": instrument_id,
                  "notes": notes, "pitch_contour": contour, "expression": expression, "supports_bend": instrument["supports_bend"]}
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
                       tihai: dict[str, int] | None = None) -> dict[str, Any]:
    try:
        from swarcraft.services.catalogue import taal as get_taal
        from swarcraft.services.taal import tihai_strokes
        instrument = get_instrument(instrument_id)
        spec = get_taal(taal_id)
        update_job(job_id, "generating_bol_grid", 20)
        events = generate_bol_events(taal_id, instrument, bpm, bars, tonic, sections, variation)
        notes = [{"start": event.start, "end": event.end, "pitch": event.pitch, "velocity": 92, "bol": event.bol}
                 for event in events]
        if tihai:
            phrase = int(tihai["phrase_matras"])
            gap = int(tihai.get("gap_matras", 0))
            strokes = tihai_strokes(int(spec["matras"]), phrase, gap, sam_index=bars * int(spec["matras"]))
            if not strokes or strokes[0] < 0:
                raise ValueError("Tihai phrase and gap must fit before the next sam within one taal cycle")
            beat_seconds = 60.0 / bpm
            for stroke in strokes:
                bol = "Dha"
                native = int(instrument.get("native_pitch", 60))
                low, high = (int(value) for value in instrument.get("playable_range", [0, 127]))
                pitch = int(instrument.get("bol_to_midi", {}).get(bol, 36)) + int(tonic) - native
                pitch = max(low, min(high, pitch))
                notes.append({"start": stroke * beat_seconds,
                              "end": (stroke + 0.8) * beat_seconds,
                              "pitch": pitch, "velocity": 112, "bol": "Tihai"})
        notes.sort(key=lambda item: item["start"])
        root = get_settings().project_data_dir / "jobs" / job_id
        midi_path, wav_path = root / "taal.mid", root / "taal.wav"
        update_job(job_id, "rendering_taal_midi", 45)
        notes_to_midi(notes, instrument_id, midi_path, bpm=bpm)
        update_job(job_id, "rendering_fluidsynth", 65)
        render_midi(midi_path, wav_path, instrument_id)
        duration = max(bars * spec["matras"] * 60 / bpm, max((note["end"] for note in notes), default=0.0))
        wav_asset = _register_generated(job_id, project_id, wav_path, "taal_render", "audio/wav", duration)
        midi_asset = _register_generated(job_id, project_id, midi_path, "midi", "audio/midi", duration)
        midi_data = {"instrumentId": instrument_id, "notes": notes, "expression": []}
        _add_track_clip(project_id, "percussion", f"{spec['name']} · {instrument['name']}", wav_asset, duration, midi_data)
        result = {"audio_asset_id": wav_asset, "midi_asset_id": midi_asset, "notes": notes,
                  "taal_id": taal_id, "matras": spec["matras"], "verified": spec["verified"]}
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
