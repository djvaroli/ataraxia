"""The worker process: its health, and its two queues running side by side."""

import os
import sqlite3
import threading
import time
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

import pytest
from support import make_world, new_id, passage, prepare_lesson, question

from ataraxia.adapters.sqlite.database import Database
from ataraxia.adapters.sqlite.migrations import migrate
from ataraxia.application.ports import (
    GeneratedLesson,
    GenerationError,
    GenerationUsage,
    LoginStatus,
)
from ataraxia.worker.__main__ import LessonQueue, LoginChecks, record_heartbeat, run, run_queue
from ataraxia.worker.healthcheck import MAX_AGE_SECONDS, is_healthy

NOW = datetime(2026, 11, 24, 12, 0, tzinfo=UTC)


def test_heartbeat_recovers_after_storage_failure(tmp_path: Path) -> None:
    heartbeat = tmp_path / "heartbeat"
    database = Database(tmp_path / "app.db")
    migrate(database)
    assert not is_healthy(heartbeat)
    assert record_heartbeat(database, heartbeat, NOW)
    assert is_healthy(heartbeat)
    with database.connect() as connection:
        stored = connection.execute("SELECT heartbeat_at FROM worker_status").fetchone()
    assert datetime.fromisoformat(stored["heartbeat_at"]) == NOW

    database.path = tmp_path / "missing-directory" / "app.db"
    assert not record_heartbeat(database, heartbeat, NOW)
    assert not is_healthy(heartbeat)


def test_stale_heartbeat_is_unhealthy(tmp_path: Path) -> None:
    heartbeat = tmp_path / "heartbeat"
    heartbeat.touch()
    stale = time.time() - MAX_AGE_SECONDS - 1
    os.utime(heartbeat, (stale, stale))
    assert not is_healthy(heartbeat)


class Steps:
    """A queue that does what it is told, one entry per step, and then stops the loop."""

    def __init__(self, stop: threading.Event, *steps: bool | Exception) -> None:
        self._stop = stop
        self._steps = list(steps)
        self.recoveries = 0

    def recover(self) -> int:
        self.recoveries += 1
        return 0

    def step(self) -> bool:
        step = self._steps.pop(0)
        if not self._steps:
            self._stop.set()
        if isinstance(step, Exception):
            raise step
        return step


def test_a_queue_recovers_at_start_and_after_an_unexpected_error() -> None:
    stop = threading.Event()
    queue = Steps(stop, True, False, RuntimeError("a bug"), True)
    run_queue(stop, queue, "tests", pause=0)
    assert queue.recoveries == 2


def test_a_question_is_answered_while_a_lesson_is_being_written(tmp_path: Path) -> None:
    world = make_world(tmp_path)
    lesson_id = prepare_lesson(world)
    writing, answered, stop = threading.Event(), threading.Event(), threading.Event()

    def write_slowly(generated: GeneratedLesson) -> GeneratedLesson:
        """Finish only once the question has its answer."""
        writing.set()
        assert answered.wait(timeout=10), "The question waited for the lesson"
        return generated

    class Questions:
        def recover(self) -> int:
            return world.questions.recover()

        def step(self) -> bool:
            busy = world.questions.step()
            if busy:
                answered.set()
            return busy

    world.generator.change = write_slowly
    job = world.api.requests.ensure_daily()
    lessons = LessonQueue(world.worker, LoginChecks(None, world.workers.status))
    threads = [
        threading.Thread(target=run_queue, args=(stop, queue, name, 0.01), daemon=True)
        for queue, name in ((lessons, "lessons"), (Questions(), "questions"))
    ]
    for thread in threads:
        thread.start()
    assert writing.wait(timeout=10)
    note = world.api.notes.put(lesson_id, new_id(), passage("words"), question("Why?"))
    assert answered.wait(timeout=10)
    stop.set()
    for thread in threads:
        thread.join(timeout=10)
        assert not thread.is_alive()
    [stored] = world.api.notes.for_lesson(lesson_id)
    assert stored.id == note.id and stored.messages[0].question is not None
    assert stored.messages[0].question.status == "answered"
    assert world.api.requests.get(job.id).status == "succeeded"


def test_the_first_login_check_does_not_hide_a_login_refused_since_the_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It forgets a refusal from before the start, so it must be over before any question."""
    world = make_world(tmp_path)
    world.api.notes.put(prepare_lesson(world), new_id(), passage("words"), question("Why?"))
    refused = GenerationUsage(logged_in=False)
    world.answerer.errors = [GenerationError("claude_auth", "Not logged in", refused)]
    asked, stop = threading.Event(), threading.Event()
    step = world.questions.step

    def step_once() -> bool:
        busy = step()
        asked.set()
        stop.set()
        return busy

    class SlowCheck:
        def status(self) -> LoginStatus:
            if any(thread.name == "questions" for thread in threading.enumerate()):
                assert asked.wait(timeout=10)
            return LoginStatus(logged_in=True)

    monkeypatch.setattr(world.questions, "step", step_once)
    run(replace(world.workers, login=SlowCheck()), stop, tmp_path / "heartbeat")
    assert len(world.answerer.briefs) == 1
    assert world.workers.status.get().logged_in is False


def test_an_error_in_the_first_login_check_does_not_stop_the_worker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    world = make_world(tmp_path)
    world.api.notes.put(prepare_lesson(world), new_id(), passage("words"), question("Why?"))
    stop = threading.Event()
    step = world.questions.step

    def step_once() -> bool:
        busy = step()
        stop.set()
        return busy

    class BrokenCheck:
        def status(self) -> LoginStatus:
            raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(world.questions, "step", step_once)
    run(replace(world.workers, login=BrokenCheck()), stop, tmp_path / "heartbeat")
    assert len(world.answerer.briefs) == 1
