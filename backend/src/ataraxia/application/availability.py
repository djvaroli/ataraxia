"""Whether the worker can be expected to prepare lessons and answer questions now."""

from datetime import datetime, timedelta

from ataraxia.adapters.sqlite.status import WorkerStatusRepository
from ataraxia.application.views import WorkerStatus

ONLINE_WITHIN = timedelta(seconds=30)


def worker_status(status: WorkerStatusRepository, now: datetime) -> WorkerStatus:
    record = status.get()
    online = record.heartbeat_at is not None and now - record.heartbeat_at < ONLINE_WITHIN
    return WorkerStatus(
        online=online,
        heartbeat_at=record.heartbeat_at,
        login_expires_at=record.login_expires_at,
        claude_logged_in=record.logged_in,
    )
