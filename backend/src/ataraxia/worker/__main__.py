"""The worker process: lessons, questions, and a heartbeat, each on its own thread.

A lesson takes minutes to write, so questions have their own queue and do not wait for
it, and the heartbeat keeps the container healthy through both. Each queue takes one
piece of work at a time. Only one worker may run against a database.
"""

import logging
import signal
import sqlite3
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from types import FrameType
from typing import Protocol

from ataraxia.adapters.sqlite.database import Database
from ataraxia.adapters.sqlite.migrations import migrate
from ataraxia.adapters.sqlite.status import WorkerStatusRepository
from ataraxia.application.ports import LoginProbe
from ataraxia.application.worker import LessonWorker
from ataraxia.bootstrap import WorkerServices, create_worker
from ataraxia.config import Settings
from ataraxia.worker.healthcheck import HEARTBEAT

logger = logging.getLogger(__name__)
LESSON_SECONDS = 2
QUESTION_SECONDS = 1
HEARTBEAT_SECONDS = 5
LOGIN_CHECK_SECONDS = 600


def record_heartbeat(database: Database, heartbeat: Path, now: datetime) -> bool:
    """Record contact in the database and the health file; clear the file on failure."""
    try:
        WorkerStatusRepository(database).heartbeat(now)
    except sqlite3.Error:
        heartbeat.unlink(missing_ok=True)
        return False
    heartbeat.touch()
    return True


def beat_until(stop: threading.Event, database: Database, heartbeat: Path) -> None:
    previous: bool | None = None
    while not stop.is_set():
        ready = record_heartbeat(database, heartbeat, datetime.now(UTC))
        if ready != previous:
            logger.info("Worker storage %s", "ready" if ready else "unavailable")
            previous = ready
        stop.wait(HEARTBEAT_SECONDS)


class LoginChecks:
    """Check the Claude login at start and then every `interval` seconds."""

    def __init__(
        self,
        probe: LoginProbe | None,
        status: WorkerStatusRepository,
        interval: float = LOGIN_CHECK_SECONDS,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._probe = probe
        self._status = status
        self._interval = interval
        self._monotonic = monotonic
        self._last: float | None = None

    def run_if_due(self) -> None:
        if self._probe is None:
            return
        now = self._monotonic()
        if self._last is not None and now - self._last < self._interval:
            return
        first = self._last is None
        self._last = now
        result = self._probe.status()
        if result is None:
            logger.warning("Could not check the Claude login")
            return
        self._status.record_login(datetime.now(UTC), result, confirm=first)
        if not result.logged_in:
            logger.warning(
                "Claude is not signed in; run: docker compose exec -it worker claude auth login"
            )


class Queue(Protocol):
    """Work taken one piece at a time."""

    def recover(self) -> int:
        """Return or fail what a stopped worker left unfinished; returns how many."""
        ...

    def step(self) -> bool:
        """Do the next piece of work. Returns False when there was none."""
        ...


@dataclass(frozen=True)
class LessonQueue:
    """Lesson jobs, with the login check and the morning lesson in between."""

    worker: LessonWorker
    login: LoginChecks

    def recover(self) -> int:
        return self.worker.recover()

    def step(self) -> bool:
        self.login.run_if_due()
        self.worker.ensure_morning_lesson()
        return self.worker.step()


def run_queue(stop: threading.Event, queue: Queue, name: str, pause: float) -> None:
    """Loop until `stop`: recover once, then work, waiting `pause` seconds when idle.

    After an unexpected error the next pass recovers again, which is safe because this
    loop is the only one on its queue and is not inside any of its work at that point.
    """
    recover = True
    while not stop.is_set():
        busy = False
        try:
            if recover:
                recovered = queue.recover()
                if recovered:
                    logger.info("Recovered %d interrupted %s", recovered, name)
                recover = False
            busy = queue.step()
        except Exception as error:
            # The type only: messages can contain lesson text or notes.
            logger.error("Working on %s failed with %s; retrying", name, type(error).__name__)
            recover = True
        if not busy:
            stop.wait(pause)


def run(services: WorkerServices, stop: threading.Event, heartbeat: Path) -> None:
    """Work until `stop`."""
    login = LoginChecks(services.login, services.status)
    beat = threading.Thread(
        target=beat_until,
        args=(stop, services.database, heartbeat),
        name="heartbeat",
        daemon=True,
    )
    questions = threading.Thread(
        target=run_queue,
        args=(stop, services.questions, "questions", QUESTION_SECONDS),
        name="questions",
        daemon=True,
    )
    beat.start()
    # The first check forgets a login refused before this start. It is over before
    # anything is asked, so that it cannot hide a login refused since.
    try:
        login.run_if_due()
    except Exception as error:
        logger.error("The first login check failed with %s", type(error).__name__)
    questions.start()
    try:
        run_queue(stop, LessonQueue(services.worker, login), "lessons", LESSON_SECONDS)
    finally:
        stop.set()
        # An answer still on its way after this is asked for again at the next start.
        for thread in (beat, questions):
            thread.join(timeout=HEARTBEAT_SECONDS)
        heartbeat.unlink(missing_ok=True)


def main() -> None:
    """Run until SIGINT/SIGTERM, recovering after database failures."""
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    stop = threading.Event()

    def request_stop(_signal: int, _frame: FrameType | None) -> None:
        stop.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, request_stop)

    HEARTBEAT.unlink(missing_ok=True)
    services = create_worker(Settings())
    migrate(services.database)
    logger.info("Worker started")
    run(services, stop, HEARTBEAT)
    logger.info("Worker stopped")


if __name__ == "__main__":
    main()
