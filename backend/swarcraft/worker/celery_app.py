"""Celery application configured for one CPU/GPU audio job at a time."""

from celery import Celery

from swarcraft.core.config import get_settings

settings = get_settings()
celery_app = Celery(
    "swarcraft",
    broker=settings.redis_url,
    backend=settings.redis_url,
    include=["swarcraft.worker.tasks"],
)
celery_app.conf.update(
    accept_content=["json"],
    task_serializer="json",
    result_serializer="json",
    task_track_started=True,
    task_acks_late=True,
    worker_prefetch_multiplier=1,
    task_reject_on_worker_lost=True,
    broker_connection_retry_on_startup=True,
    result_expires=86_400,
    timezone="UTC",
    enable_utc=True,
)
