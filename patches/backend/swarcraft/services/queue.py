"""Celery dispatch boundary; the API returns 503 when the worker dependency is absent."""
from __future__ import annotations

from typing import Any


def enqueue(task_name: str, job_id: str, arguments: dict[str, Any]) -> None:
    try:
        from swarcraft.worker.celery_app import celery_app
        celery_app.send_task(task_name, kwargs={"job_id": job_id, **arguments}, task_id=job_id)
    except ImportError as exc:
        raise RuntimeError("Celery is not installed in this API runtime") from exc
    except Exception as exc:
        raise RuntimeError(f"Could not enqueue background job: {type(exc).__name__}") from exc
