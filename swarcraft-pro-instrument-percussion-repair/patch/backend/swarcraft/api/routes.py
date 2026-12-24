"""Project, upload, asset streaming, AI jobs, MIDI render, taal and export endpoints."""
from __future__ import annotations

import asyncio
import json
import mimetypes
import os
import re
import shutil
import tempfile
import uuid
from pathlib import Path
from typing import Any, AsyncIterator
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import Response, StreamingResponse

from swarcraft.core.config import get_settings
from swarcraft.core.database import database_from_settings
from swarcraft.core.schemas import (
    AnalyzeRequest, EncodeRequest, MelodyRequest, Project, ProjectCreate, ProjectUpdate,
    RenderRequest, SeparationRequest, TaalPreviewRequest, TaalRequest, VocalOctaveRequest,
)
from swarcraft.services.audio import AudioValidationError, _decoded_audio, analyze_audio, ffprobe, inspect_stem_separation
from swarcraft.services.catalogue import instruments, ragas, taals
from swarcraft.services.jobs import create_job, get_job, update_job
from swarcraft.services.queue import enqueue

router = APIRouter(tags=["studio"])
AUDIO_EXTENSIONS = {".wav", ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".webm", ".aiff", ".aif"}


def _project_or_404(project_id: str) -> dict[str, Any]:
    db = database_from_settings()
    with db.connect() as connection:
        row = connection.execute("SELECT data_json FROM projects WHERE id=?", (project_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Project not found")
    try:
        return json.loads(row["data_json"])
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=500, detail="Stored project data is corrupt") from exc


def _asset_row(asset_id: str) -> tuple[dict[str, Any], str] | None:
    db = database_from_settings()
    with db.connect() as connection:
        row = connection.execute("SELECT * FROM assets WHERE id=?", (asset_id,)).fetchone()
        table = "assets"
        if row is None:
            row = connection.execute("SELECT * FROM generated_assets WHERE id=?", (asset_id,)).fetchone()
            table = "generated_assets"
        if row is None:
            row = connection.execute("SELECT * FROM raga_auditions WHERE id=?", (asset_id,)).fetchone()
            table = "raga_auditions"
    return (dict(row), table) if row is not None else None


def _asset_path(asset_id: str) -> tuple[Path, dict[str, Any]]:
    found = _asset_row(asset_id)
    if found is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    row, table = found
    folder = "assets" if table == "assets" else "raga-auditions" if table == "raga_auditions" else "generated"
    path = get_settings().project_data_dir / folder / row["stored_name"]
    if not path.is_file():
        raise HTTPException(status_code=410, detail="Asset file is no longer available")
    return path, row


def _project_asset_path(project_id: str, asset_id: str) -> tuple[Path, dict[str, Any]]:
    """Resolve an opaque asset ID only when it belongs to the requested project."""
    _project_or_404(project_id)
    path, row = _asset_path(asset_id)
    if row.get("project_id") != project_id:
        raise HTTPException(status_code=404, detail="Asset not found in this project")
    return path, row


def _enqueue(project_id: str, kind: str, task: str, arguments: dict[str, Any]) -> dict[str, str]:
    _project_or_404(project_id)
    if kind == "separation":
        db = database_from_settings()
        with db.connect() as connection:
            active = connection.execute(
                "SELECT id FROM jobs WHERE project_id=? AND kind='separation' "
                "AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1",
                (project_id,),
            ).fetchone()
        if active is not None:
            return {"job_id": str(active["id"])}
    job_id = str(uuid.uuid4())
    create_job(job_id, project_id, kind)
    try:
        enqueue(task, job_id, arguments)
    except RuntimeError as exc:
        update_job(job_id, "unavailable", 0, "failed", error=str(exc))
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"job_id": job_id}


@router.post("/projects", response_model=Project, status_code=201)
async def create_project(payload: ProjectCreate) -> Project:
    project_id = str(uuid.uuid4())
    project = Project(id=project_id, name=payload.name, bpm=payload.bpm, tonic=payload.tonic)
    db = database_from_settings()
    with db.connect() as connection:
        connection.execute("INSERT INTO projects(id,name,data_json) VALUES (?,?,?)",
                           (project.id, project.name, project.model_dump_json()))
        connection.commit()
    return project


@router.get("/projects", response_model=list[Project])
async def list_projects() -> list[Project]:
    db = database_from_settings()
    with db.connect() as connection:
        rows = connection.execute("SELECT data_json FROM projects ORDER BY updated_at DESC").fetchall()
    return [Project.model_validate_json(row["data_json"]) for row in rows]


@router.get("/projects/{project_id}", response_model=Project)
async def get_project(project_id: str) -> Project:
    return Project.model_validate(_project_or_404(project_id))


@router.put("/projects/{project_id}", response_model=Project)
async def update_project(project_id: str, payload: ProjectUpdate) -> Project:
    if payload.id != project_id:
        raise HTTPException(status_code=422, detail="Project ID in body must match URL")
    db = database_from_settings()
    with db.connect() as connection:
        cursor = connection.execute("UPDATE projects SET name=?, data_json=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
                                    (payload.name, payload.model_dump_json(), project_id))
        connection.commit()
    if cursor.rowcount == 0:
        raise HTTPException(status_code=404, detail="Project not found")
    return payload


@router.post("/projects/{project_id}/assets", status_code=201)
async def upload_asset(project_id: str, file: UploadFile = File(...), kind: str = Form(default="source")) -> dict[str, Any]:
    _project_or_404(project_id)
    if kind not in {"source", "recording", "export", "stem"}:
        raise HTTPException(status_code=422, detail="kind must be source, recording, export, or stem")
    settings = get_settings()
    filename = Path(file.filename or "upload.bin").name
    suffix = Path(filename).suffix.lower()
    if suffix not in AUDIO_EXTENSIONS and not (kind == "export" and suffix == ".zip"):
        raise HTTPException(status_code=415, detail="Unsupported audio file extension")
    byte_limit = settings.max_export_upload_bytes if kind == "export" else settings.max_source_upload_bytes
    asset_id = str(uuid.uuid4())
    folder = settings.project_data_dir / "assets"
    folder.mkdir(parents=True, exist_ok=True)
    stored_name = f"{asset_id}{suffix}"
    destination = folder / stored_name
    temp_path = folder / f".{asset_id}.upload"
    size = 0
    try:
        with temp_path.open("wb") as target:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > byte_limit:
                    raise HTTPException(status_code=413, detail=f"Upload exceeds {byte_limit} byte limit")
                target.write(chunk)
        if size == 0:
            raise HTTPException(status_code=400, detail="Uploaded file is empty")
        if suffix == ".zip":
            raise HTTPException(status_code=422, detail="ZIP imports are not accepted as audio assets; upload individual stems")
        try:
            probe = ffprobe(temp_path)
        except (AudioValidationError, RuntimeError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if probe["duration"] <= 0 or probe["duration"] > settings.max_audio_duration_seconds:
            raise HTTPException(status_code=413, detail=f"Audio duration must not exceed {settings.max_audio_duration_seconds} seconds")
        os.replace(temp_path, destination)
        db = database_from_settings()
        with db.connect() as connection:
            connection.execute(
                "INSERT INTO assets(id,project_id,filename,stored_name,kind,mime_type,size_bytes,duration,sample_rate,channels) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (asset_id, project_id, filename, stored_name, kind,
                 file.content_type or mimetypes.guess_type(filename)[0] or "application/octet-stream",
                 size, probe["duration"], probe["sample_rate"], probe["channels"]),
            )
            connection.commit()
        return {"asset_id": asset_id, "filename": filename, "kind": kind, "size_bytes": size,
                "duration": probe["duration"], "sample_rate": probe["sample_rate"], "channels": probe["channels"]}
    except Exception:
        temp_path.unlink(missing_ok=True)
        if destination.exists() and _asset_row(asset_id) is None:
            destination.unlink(missing_ok=True)
        raise
    finally:
        await file.close()


@router.get("/assets/{asset_id}/waveform")
async def get_asset_waveform(asset_id: str, buckets: int = Query(default=1600, ge=128, le=4096)) -> dict[str, Any]:
    """Return compact peak data without downloading/decoding a full browser AudioBuffer."""
    path, _ = _asset_path(asset_id)
    try:
        import numpy as np
        import soundfile as sf
        with _decoded_audio(path) as decoded_path:
            with sf.SoundFile(str(decoded_path)) as audio:
                frames = int(len(audio))
                rate = int(audio.samplerate)
                bucket_size = max(1, (frames + buckets - 1) // buckets)
                peaks: list[float] = []
                remaining = frames
                while remaining > 0 and len(peaks) < buckets:
                    count = min(bucket_size, remaining)
                    block = audio.read(frames=count, dtype="float32", always_2d=True)
                    if block.size == 0:
                        break
                    peaks.append(float(np.max(np.abs(block))))
                    remaining -= len(block)
        if not peaks:
            raise ValueError("Audio asset contains no readable samples")
        return {"asset_id": asset_id, "duration": frames / max(rate, 1),
                "sample_rate": rate, "peaks": peaks}
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Waveform could not be generated: {exc}") from exc


@router.get("/projects/{project_id}/stem-audit")
async def audit_project_stems(project_id: str, deck_id: str = Query(default="A", pattern="^[AB]$")) -> dict[str, Any]:
    """Audit the most recent completed four-stem set for one soundboard."""
    project = _project_or_404(project_id)
    boards = project.get("soundboards", [])
    board = next((item for item in boards if item.get("id") == deck_id), None)
    source_asset_id = (board or {}).get("sourceAssetId")
    if not source_asset_id:
        reference = next((track for track in project.get("tracks", [])
                          if track.get("deckId", "A") == deck_id and track.get("isReference")), None)
        source_asset_id = next((clip.get("assetId") for clip in (reference or {}).get("clips", []) if clip.get("assetId")), None)
    if not source_asset_id:
        raise HTTPException(status_code=409, detail=f"Soundboard {deck_id} has no source song to audit")

    db = database_from_settings()
    with db.connect() as connection:
        jobs = connection.execute(
            "SELECT id, result_json FROM jobs WHERE project_id=? AND kind='separation' AND status='completed' "
            "ORDER BY created_at DESC LIMIT 20", (project_id,)
        ).fetchall()
        latest_job = None
        for candidate in jobs:
            payload = json.loads(candidate["result_json"] or "{}")
            if payload.get("deck_id", "A") == deck_id and payload.get("source_asset_id", source_asset_id) == source_asset_id:
                latest_job = candidate
                break
        if latest_job is None:
            raise HTTPException(status_code=409, detail=f"No completed separation job exists for soundboard {deck_id}")
        rows = connection.execute(
            "SELECT id, filename FROM generated_assets WHERE project_id=? AND job_id=? AND kind='stem'",
            (project_id, str(latest_job["id"])),
        ).fetchall()

    stem_rows: dict[str, str] = {}
    for row in rows:
        key = Path(str(row["filename"])).stem.lower()
        if key in {"vocals", "drums", "bass", "other"}:
            stem_rows[key] = str(row["id"])
    expected = {"vocals", "drums", "bass", "other"}
    if set(stem_rows) != expected:
        missing = sorted(expected - set(stem_rows))
        raise HTTPException(status_code=409, detail=f"Soundboard {deck_id} is missing generated stems: {', '.join(missing)}")

    slot_map = {"vocals": ("vocals", 0), "drums": ("percussion", 0),
                "bass": ("bass", 0), "other": ("melodic", 0)}
    tracks = project.get("tracks", [])
    attached: dict[str, str] = {}
    for stem, asset_id in stem_rows.items():
        category, slot_index = slot_map[stem]
        found = any(
            track.get("deckId", "A") == deck_id and track.get("slotCategory") == category
            and track.get("slotIndex") == slot_index
            and any(str(clip.get("assetId", "")) == asset_id for clip in track.get("clips", []))
            for track in tracks
        )
        # Backward compatibility for a pre-soundboard project that was not migrated yet.
        if not found and not boards:
            fallback_type = {"vocals": "vocals", "drums": "percussion", "bass": "bass", "other": "other"}[stem]
            found = any(track.get("type") == fallback_type and any(str(clip.get("assetId", "")) == asset_id for clip in track.get("clips", [])) for track in tracks)
        if not found:
            raise HTTPException(status_code=409, detail=f"The {stem} stem is not attached to soundboard {deck_id}'s original slot")
        attached[stem] = asset_id

    source_path, _ = _project_asset_path(project_id, str(source_asset_id))
    stem_paths = {name: _project_asset_path(project_id, asset_id)[0] for name, asset_id in attached.items()}
    try:
        diagnostics = inspect_stem_separation(source_path, stem_paths)
    except (RuntimeError, ValueError, OSError) as exc:
        return {"status": "failed", "project_id": project_id, "deck_id": deck_id,
                "job_id": str(latest_job["id"]), "assets": attached, "error": str(exc)}
    return {"status": "passed", "project_id": project_id, "deck_id": deck_id,
            "job_id": str(latest_job["id"]), "assets": attached, "diagnostics": diagnostics,
            "note": "Signal-level checks detect missing, silent, duplicate, or near-identical full-mix outputs. They do not isolate individual instruments inside the Other stem."}


@router.get("/assets/{asset_id}")
async def get_asset(asset_id: str, request: Request, range_header: str | None = Query(default=None, alias="range")) -> Response:
    path, row = _asset_path(asset_id)
    size = path.stat().st_size
    filename = str(row.get("filename", "asset"))
    mime = str(row.get("mime_type", "application/octet-stream"))
    headers = {"Accept-Ranges": "bytes", "Content-Disposition": f"inline; filename*=UTF-8''{quote(filename)}"}
    # Starlette exposes the Range header through request.headers; this query alias is retained for clients
    # that cannot set it. The middleware-level request header is populated below by the injected Request.
    raw_range = request.headers.get("range") or range_header
    if raw_range is None:
        return _asset_full_response(path, mime, headers)
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", raw_range.strip())
    if not match:
        return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{size}"})
    first_text, last_text = match.groups()
    if not first_text:
        length = int(last_text or "0")
        if length <= 0:
            return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{size}"})
        start, end = max(0, size - length), size - 1
    else:
        start, end = int(first_text), min(int(last_text) if last_text else size - 1, size - 1)
    if start >= size or start > end:
        return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{size}"})
    length = end - start + 1
    def sync_chunks():
        with path.open("rb") as stream:
            stream.seek(start)
            remaining = length
            while remaining:
                chunk = stream.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk
    return StreamingResponse(sync_chunks(), status_code=206, media_type=mime,
                             headers={**headers, "Content-Length": str(length), "Content-Range": f"bytes {start}-{end}/{size}"})


def _asset_full_response(path: Path, mime: str, headers: dict[str, str]) -> Response:
    from fastapi.responses import FileResponse
    return FileResponse(path, media_type=mime, headers=headers, filename=None)


@router.post("/ai/analyze")
async def analyze(payload: AnalyzeRequest) -> dict[str, Any]:
    source, _ = _asset_path(payload.asset_id)
    try:
        return analyze_audio(source)
    except (RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/ai/separate-stems", status_code=202)
async def separate(payload: SeparationRequest) -> dict[str, str]:
    settings = get_settings()
    quality = payload.quality or settings.model_quality
    if quality not in {"fast", "best"}:
        raise HTTPException(status_code=422, detail="quality must be fast or best")
    _project_asset_path(payload.project_id, payload.asset_id)
    return _enqueue(payload.project_id, "separation", "swarcraft.jobs.separate_stems",
                    {"project_id": payload.project_id, "asset_id": payload.asset_id,
                     "quality": quality, "deck_id": payload.deck_id})


@router.post("/ai/vocal-octave", status_code=202)
async def vocal_octave(payload: VocalOctaveRequest) -> dict[str, str]:
    _project_asset_path(payload.project_id, payload.asset_id)
    return _enqueue(payload.project_id, "vocal_octave_shift", "swarcraft.jobs.vocal_octave_shift",
                    {"project_id": payload.project_id, "asset_id": payload.asset_id,
                     "semitones": payload.semitones})


@router.post("/ai/melody-to-instrument", status_code=202)
async def melody(payload: MelodyRequest) -> dict[str, str]:
    _project_asset_path(payload.project_id, payload.asset_id)
    if payload.target_track_id:
        project = _project_or_404(payload.project_id)
        if not any(track.get("id") == payload.target_track_id and track.get("type") == "melodic"
                   for track in project.get("tracks", [])):
            raise HTTPException(status_code=422, detail="target_track_id must identify a melodic lane in this project")
    return _enqueue(payload.project_id, "melody_to_instrument", "swarcraft.jobs.melody_to_instrument",
                    {"project_id": payload.project_id, "asset_id": payload.asset_id,
                     "instrument_id": payload.instrument_id, "tonic": payload.tonic,
                     "target_track_id": payload.target_track_id, "start_seconds": payload.start_seconds})


@router.post("/render", status_code=202)
async def render(payload: RenderRequest) -> dict[str, str]:
    return _enqueue(payload.project_id, "render_midi", "swarcraft.jobs.render_midi",
                    {"project_id": payload.project_id, "instrument_id": payload.instrument_id,
                     "notes": [note.model_dump() for note in payload.notes],
                     "expression": [point.model_dump() for point in payload.expression], "tonic": payload.tonic,
                     "output_name": re.sub(r"[^a-zA-Z0-9_-]", "_", payload.output_name)[:64] or "render"})


@router.post("/taal/preview")
async def preview_taal(payload: TaalPreviewRequest) -> Response:
    """Render one deterministic cycle using the dedicated Tabla SoundFont."""
    from swarcraft.services.catalogue import instrument as get_instrument
    from swarcraft.services.music import notes_to_midi, render_midi
    from swarcraft.services.taal import generate_bol_events

    try:
        tabla = get_instrument("tabla")
        events = generate_bol_events(
            payload.taal_id,
            tabla,
            payload.bpm,
            bars=1,
            tonic=60,
            sections=[],
            variation=False,
        )
        notes = [
            {"start": event.start, "end": event.end, "pitch": event.pitch,
             "velocity": 92, "bol": event.bol}
            for event in events
        ]
        with tempfile.TemporaryDirectory(prefix="swarcraft-taal-preview-") as directory:
            midi_path = Path(directory) / "preview.mid"
            wav_path = Path(directory) / "preview.wav"
            notes_to_midi(notes, "tabla", midi_path, bpm=payload.bpm)
            render_midi(midi_path, wav_path, "tabla")
            audio = wav_path.read_bytes()
        return Response(
            content=audio,
            media_type="audio/wav",
            headers={"Cache-Control": "no-store", "X-Taal-ID": payload.taal_id},
        )
    except (KeyError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.post("/taal/generate", status_code=202)
async def generate_taal(payload: TaalRequest) -> dict[str, str]:
    if payload.target_track_id:
        project = _project_or_404(payload.project_id)
        if not any(track.get("id") == payload.target_track_id and track.get("type") == "percussion"
                   for track in project.get("tracks", [])):
            raise HTTPException(status_code=422, detail="target_track_id must identify a percussion slot")
    return _enqueue(payload.project_id, "taal_generate", "swarcraft.jobs.generate_taal",
                    {"project_id": payload.project_id, "taal_id": payload.taal_id,
                     "instrument_id": payload.instrument_id, "bpm": payload.bpm,
                     "bars": payload.bars, "duration_seconds": payload.duration_seconds,
                     "tonic": payload.tonic,
                     "sections": [section.model_dump() for section in payload.sections],
                     "variation": payload.variation, "tihai": payload.tihai,
                     "target_track_id": payload.target_track_id, "start_seconds": payload.start_seconds})


@router.post("/export/encode", status_code=202)
async def export(payload: EncodeRequest) -> dict[str, str]:
    _project_asset_path(payload.project_id, payload.asset_id)
    for stem_id in payload.stems:
        _project_asset_path(payload.project_id, stem_id)
    return _enqueue(payload.project_id, "export", "swarcraft.jobs.encode_export",
                    {"project_id": payload.project_id, "asset_id": payload.asset_id,
                     "output_format": payload.format, "loop_start": payload.loop_start,
                     "loop_end": payload.loop_end, "stems": payload.stems})


@router.get("/jobs/{job_id}")
async def job_status(job_id: str) -> dict[str, Any]:
    job = get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@router.post("/jobs/{job_id}/cancel")
async def cancel_job(job_id: str) -> dict[str, Any]:
    """Revoke a queued/running Celery task and publish a terminal job state.

    This is intentionally scoped to an opaque job UUID.  It lets the UI release
    a stuck conversion without requiring a Docker restart or deleting assets.
    """
    job = get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    if job["status"] in {"completed", "failed", "cancelled"}:
        return job

    try:
        from swarcraft.worker.celery_app import celery_app

        celery_app.control.revoke(job_id, terminate=True, signal="SIGTERM")
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail=f"The worker could not be asked to cancel this job: {type(exc).__name__}",
        ) from exc

    update_job(
        job_id,
        "cancelled",
        100,
        "cancelled",
        error="Cancelled by the user. Existing clips, source recordings and project data were left unchanged.",
    )
    return get_job(job_id) or {**job, "status": "cancelled", "stage": "cancelled", "progress": 100.0}


@router.websocket("/ws/jobs/{job_id}")
async def job_socket(websocket: WebSocket, job_id: str) -> None:
    await websocket.accept()
    try:
        previous: str | None = None
        while True:
            job = get_job(job_id)
            if job is None:
                await websocket.send_json({"job_id": job_id, "status": "failed", "error": "Job not found"})
                await websocket.close(code=4404)
                return
            serialized = json.dumps(job, sort_keys=True)
            if serialized != previous:
                await websocket.send_text(serialized)
                previous = serialized
            if job["status"] in {"completed", "failed", "cancelled"}:
                await websocket.close(code=1000)
                return
            await asyncio.sleep(0.5)
    except WebSocketDisconnect:
        return


@router.get("/instruments")
async def get_instruments() -> dict[str, Any]:
    return {"instruments": instruments()}


@router.get("/ragas")
async def get_ragas() -> dict[str, Any]:
    values = ragas()
    db = database_from_settings()
    with db.connect() as connection:
        rows = connection.execute("SELECT raga_id,id FROM raga_auditions").fetchall()
    audition_ids = {row["raga_id"]: row["id"] for row in rows}
    for value in values:
        value["audition_asset_id"] = audition_ids.get(value["id"])
    return {"ragas": values}


@router.get("/taals")
async def get_taals() -> dict[str, Any]:
    return {"taals": taals()}
