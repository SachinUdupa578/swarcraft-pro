"""Persistent job status plus Redis pub/sub notifications (polling remains authoritative)."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from swarcraft.core.config import get_settings
from swarcraft.core.database import database_from_settings


def create_job(job_id: str, project_id: str, kind: str) -> None:
    db = database_from_settings()
    with db.connect() as connection:
        connection.execute(
            "INSERT INTO jobs(id, project_id, kind, stage, progress, status) VALUES (?, ?, ?, ?, ?, ?)",
            (job_id, project_id, kind, "queued", 0.0, "queued"),
        )
        connection.commit()


def get_job(job_id: str) -> dict[str, Any] | None:
    db = database_from_settings()
    with db.connect() as connection:
        row = connection.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
    if row is None:
        return None
    return {
        "job_id": row["id"], "project_id": row["project_id"], "kind": row["kind"],
        "stage": row["stage"], "progress": float(row["progress"]), "status": row["status"],
        "result": json.loads(row["result_json"]) if row["result_json"] else None,
        "error": row["error"], "updated_at": row["updated_at"],
    }


def update_job(job_id: str, stage: str, progress: float, status: str = "running",
               result: dict[str, Any] | None = None, error: str | None = None) -> dict[str, Any]:
    progress = max(0.0, min(100.0, float(progress)))
    if status in {"success", "completed"}:
        status = "completed"
        progress = 100.0
    db = database_from_settings()
    with db.connect() as connection:
        connection.execute(
            "UPDATE jobs SET stage=?, progress=?, status=?, result_json=?, error=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
            (stage, progress, status, json.dumps(result) if result is not None else None, error, job_id),
        )
        connection.commit()
    payload = get_job(job_id) or {"job_id": job_id, "stage": stage, "progress": progress, "status": status}
    _publish(job_id, payload)
    return payload


def _publish(job_id: str, payload: dict[str, Any]) -> None:
    try:
        import redis
        client = redis.Redis.from_url(get_settings().redis_url, socket_connect_timeout=0.5, socket_timeout=0.5)
        try:
            client.publish(f"swarcraft:jobs:{job_id}", json.dumps(payload))
        finally:
            client.close()
    except Exception:
        # Persisted polling status is always available if Redis notifications fail.
        return


def save_generated_asset(project_id: str, job_id: str, filename: str, stored_name: str,
                         kind: str, mime_type: str, size_bytes: int, duration: float) -> str:
    import uuid
    asset_id = str(uuid.uuid4())
    db = database_from_settings()
    with db.connect() as connection:
        connection.execute(
            "INSERT INTO generated_assets(id, project_id, job_id, filename, stored_name, kind, mime_type, size_bytes, duration) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (asset_id, project_id, job_id, filename, stored_name, kind, mime_type, size_bytes, duration),
        )
        connection.commit()
    return asset_id
