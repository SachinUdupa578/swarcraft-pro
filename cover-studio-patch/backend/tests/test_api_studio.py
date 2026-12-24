from __future__ import annotations

import io
from pathlib import Path

import numpy as np
import soundfile as sf
import pytest
from fastapi.testclient import TestClient


def _wav_bytes(seconds: float = 0.6) -> bytes:
    buffer = io.BytesIO()
    t = np.arange(int(48_000 * seconds), dtype=np.float32) / 48_000
    signal = (0.18 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    sf.write(buffer, signal, 48_000, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def _project(client: TestClient) -> dict:
    response = client.post("/api/projects", json={"name": "API test", "bpm": 96, "tonic": 62})
    assert response.status_code == 201
    return response.json()


def test_project_create_get_update_and_list(api_client: TestClient) -> None:
    project = _project(api_client)
    assert api_client.get(f"/api/projects/{project['id']}").json()["bpm"] == 96
    project["name"] = "Autosaved session"
    project["tracks"] = [{"id": "track-1", "name": "Vocals", "type": "vocals", "clips": [], "fx": []}]
    saved = api_client.put(f"/api/projects/{project['id']}", json=project)
    assert saved.status_code == 200
    assert api_client.get(f"/api/projects/{project['id']}").json()["name"] == "Autosaved session"
    assert any(row["id"] == project["id"] for row in api_client.get("/api/projects").json())


def test_project_update_rejects_path_body_id_mismatch(api_client: TestClient) -> None:
    project = _project(api_client)
    path_id = project["id"]
    project["id"] = "different"
    response = api_client.put(f"/api/projects/{path_id}", json=project)
    assert response.status_code == 422
    assert api_client.get(f"/api/projects/{path_id}").status_code == 200


def test_audio_upload_and_byte_range_stream(api_client: TestClient) -> None:
    project = _project(api_client)
    payload = _wav_bytes()
    upload = api_client.post(f"/api/projects/{project['id']}/assets",
                             files={"file": ("source.wav", payload, "audio/wav")},
                             data={"kind": "source"})
    assert upload.status_code == 201, upload.text
    asset_id = upload.json()["asset_id"]
    partial = api_client.get(f"/api/assets/{asset_id}", headers={"Range": "bytes=0-7"})
    assert partial.status_code == 206
    assert partial.headers["content-range"].startswith("bytes 0-7/")
    assert len(partial.content) == 8
    complete = api_client.get(f"/api/assets/{asset_id}")
    assert complete.status_code == 200
    assert complete.content == payload


def test_audio_upload_rejects_invalid_media_and_unknown_project(api_client: TestClient) -> None:
    missing = api_client.post("/api/projects/missing/assets",
                              files={"file": ("song.wav", _wav_bytes(), "audio/wav")})
    assert missing.status_code == 404
    project = _project(api_client)
    invalid = api_client.post(f"/api/projects/{project['id']}/assets",
                              files={"file": ("song.wav", b"not audio", "audio/wav")})
    assert invalid.status_code == 422


def test_api_exposes_required_routes_and_catalogues(api_client: TestClient) -> None:
    project = _project(api_client)
    paths = set(api_client.app.openapi().get("paths", {}))
    expected = {"/api/ai/analyze", "/api/ai/separate-stems", "/api/ai/melody-to-instrument",
                "/api/render", "/api/taal/generate", "/api/export/encode", "/api/jobs/{job_id}",
                "/api/assets/{asset_id}", "/api/assets/{asset_id}/waveform",
                "/api/jobs/{job_id}/cancel",
                "/api/projects/{project_id}", "/api/projects/{project_id}/stem-audit"}
    assert expected.issubset(paths)
    assert len(api_client.get("/api/instruments").json()["instruments"]) >= 20
    assert len(api_client.get("/api/ragas").json()["ragas"]) == 12
    assert len(api_client.get("/api/taals").json()["taals"]) == 7
    assert api_client.get(f"/api/projects/{project['id']}").status_code == 200


def test_job_cancel_revokes_worker_and_marks_job_terminal(api_client: TestClient, monkeypatch) -> None:
    import uuid

    from swarcraft.services.jobs import create_job
    from swarcraft.worker.celery_app import celery_app

    project = _project(api_client)
    job_id = str(uuid.uuid4())
    create_job(job_id, project["id"], "melody_to_instrument")
    revoked: list[tuple[str, bool, str]] = []
    monkeypatch.setattr(
        celery_app.control,
        "revoke",
        lambda task_id, terminate=False, signal="SIGTERM": revoked.append(
            (task_id, terminate, signal)
        ),
    )

    response = api_client.post(f"/api/jobs/{job_id}/cancel")
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "cancelled"
    assert revoked == [(job_id, True, "SIGTERM")]

    # A completed job is idempotent and must not be revoked a second time.
    repeated = api_client.post(f"/api/jobs/{job_id}/cancel")
    assert repeated.status_code == 200
    assert repeated.json()["status"] == "cancelled"
    assert len(revoked) == 1


def test_health_reports_limits_and_degraded_optional_services(api_client: TestClient) -> None:
    result = api_client.get("/api/health").json()
    assert result["limits"] == {
        "source_upload_bytes": 100_000_000,
        "export_upload_bytes": 536_870_912,
        "audio_duration_seconds": 900,
    }
    assert result["status"] in {"healthy", "degraded"}
    assert "fluidsynth" in result["services"] and "redis" in result["services"]


def test_invalid_audio_range_returns_416(api_client: TestClient) -> None:
    project = _project(api_client)
    payload = _wav_bytes()
    upload = api_client.post(f"/api/projects/{project['id']}/assets",
                             files={"file": ("range.wav", payload, "audio/wav")})
    asset_id = upload.json()["asset_id"]
    response = api_client.get(f"/api/assets/{asset_id}", headers={"Range": "bytes=999999-"})
    assert response.status_code == 416


def test_background_ai_job_rejects_asset_from_another_project(api_client: TestClient) -> None:
    first = _project(api_client)
    second = _project(api_client)
    upload = api_client.post(f"/api/projects/{first['id']}/assets",
                             files={"file": ("source.wav", _wav_bytes(), "audio/wav")})
    assert upload.status_code == 201
    response = api_client.post("/api/ai/separate-stems", json={
        "project_id": second["id"], "asset_id": upload.json()["asset_id"], "quality": "fast",
    })
    assert response.status_code == 404
    assert response.json()["detail"] == "Asset not found in this project"


def test_analyze_endpoint_response_contract(api_client: TestClient, monkeypatch) -> None:
    from swarcraft.api import routes
    project = _project(api_client)
    upload = api_client.post(f"/api/projects/{project['id']}/assets",
                             files={"file": ("analysis.wav", _wav_bytes(), "audio/wav")})
    assert upload.status_code == 201
    monkeypatch.setattr(routes, "analyze_audio", lambda _path: {
        "bpm": 120.0, "beats": [0.0, 0.5], "tonic": 0, "tonic_confidence": 0.8,
        "ragas": [{"id": "yaman", "confidence": 0.7}],
        "caveat": "Pitch-class histogram suggestions only.",
    })
    response = api_client.post("/api/ai/analyze", json={"asset_id": upload.json()["asset_id"]})
    assert response.status_code == 200
    assert response.json()["bpm"] == 120.0
    assert response.json()["beats"] == [0.0, 0.5]
    assert response.json()["ragas"][0]["id"] == "yaman"


def test_project_schema_rejects_clips_and_sections_beyond_fifteen_minutes():
    from pydantic import ValidationError
    from swarcraft.core.schemas import Project

    with pytest.raises(ValidationError, match="clip end"):
        Project.model_validate({
            "id": "limit", "name": "Too long", "tracks": [{
                "id": "track", "name": "Audio", "type": "vocals", "clips": [{
                    "id": "clip", "assetId": "asset", "start": 899, "duration": 2,
                }],
            }],
        })
    with pytest.raises(ValidationError, match="sections cannot extend"):
        Project.model_validate({
            "id": "limit", "name": "Too long", "bpm": 20,
            "sections": [{"id": "section", "kind": "verse", "startBar": 0, "endBar": 101}],
        })


def test_clip_schema_rejects_midi_events_outside_clip():
    from pydantic import ValidationError
    from swarcraft.core.schemas import Clip

    with pytest.raises(ValidationError, match="fit inside their clip"):
        Clip.model_validate({
            "id": "clip", "assetId": "asset", "start": 0, "duration": 2,
            "midi": {"instrumentId": "sitar", "notes": [{
                "start": 0, "end": 3, "pitch": 60,
            }]},
        })


def test_render_taal_and_export_schemas_enforce_fifteen_minutes():
    from pydantic import ValidationError
    from swarcraft.core.schemas import EncodeRequest, RenderRequest, TaalRequest

    with pytest.raises(ValidationError, match="MIDI notes cannot extend"):
        RenderRequest.model_validate({"project_id": "p", "instrument_id": "sitar", "notes": [
            {"start": 0, "end": 901, "pitch": 60},
        ]})
    with pytest.raises(ValidationError, match="generated taal cannot exceed"):
        TaalRequest.model_validate({"project_id": "p", "taal_id": "teentaal", "bpm": 20, "bars": 20})
    with pytest.raises(ValidationError, match="export loop cannot exceed"):
        EncodeRequest.model_validate({
            "project_id": "p", "asset_id": "a", "loop_start": 800, "loop_end": 901,
        })
