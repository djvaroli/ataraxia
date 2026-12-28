"""A stand-in for Docker with one Compose project, and what the host tools' tests share."""

import os
import sqlite3
import subprocess
from collections.abc import Callable
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import IO

import backup
from backup import ToolError
from support import make_world, new_id, passage, prepare_lesson, question

from ataraxia.adapters.sqlite.database import Database
from ataraxia.adapters.sqlite.migrations import migrate

NOW = datetime(2026, 12, 28, 9, 15, tzinfo=UTC)
IMAGE = "sha256:the-image"


class Clock:
    """Time that passes only while a tool sleeps."""

    def __init__(self) -> None:
        self.now = NOW
        self.pauses: list[float] = []

    def __call__(self) -> datetime:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.pauses.append(seconds)
        self.now += timedelta(seconds=seconds)


class FakeDocker:
    """A project with an API and a worker container whose /data volume is a folder here.

    Commands "inside" a container run on this machine with /data replaced by that folder,
    so the tests exercise the real shell lines and the real `ataraxia` package. A Docker
    command that the tools are not known to use fails the test, and so does changing the
    volume while the app is running.
    """

    def __init__(self, data: Path, temporary: Path) -> None:
        self.data = data
        self.temporary = temporary  # the containers' /tmp
        self.states = {"api": "running", "worker": "running"}
        self.scaled: str | None = None  # a service with a second container
        self.log: list[str] = []  # what was stopped and started
        # Raised by the next commands, one each, before Docker "answers" again.
        self.outages: list[Exception] = []
        # What the API container sends instead of the copy it was asked for.
        self.sent: bytes | None = None
        # Whether that copy comes from the app's own command, which takes a while to start.
        self.runs_the_app = False
        # Loses the second half of what is sent to a container that may change the volume.
        self.cuts_input = False
        # During which command, counted from 1, someone stops the tool. Docker itself goes
        # on: a container may still be stopping, or a helper still changing the volume.
        self.interrupted_at = 0
        self.calls = 0
        self.still_changing: set[str] = set()
        self.after_start: Callable[[], None] = lambda: None
        self.health: dict[str, list[str]] = {}

    def __call__(
        self,
        *args: str,
        stdin: IO[bytes] | None = None,
        stdout: IO[bytes] | None = None,
        timeout: float = 60,
    ) -> str:
        if self.outages:
            raise self.outages.pop(0)
        command, *rest = args
        self.calls += 1
        if self.calls == self.interrupted_at:
            if command == "stop":
                self.states[rest[0].removesuffix("-container")] = "stopping"
            if command == "run" and "api-container" in rest:
                self.still_changing.add(rest[rest.index("--name") + 1])
            raise SystemExit(143)
        if command == "ps":
            return self._ps(rest)
        if command == "exec":
            return self._exec(rest, stdin, stdout)
        if command == "run":
            return self._helper(rest, stdin, stdout)
        if command == "inspect":
            return self._inspect(*rest)
        if command in ("stop", "start"):
            for container in rest:
                self._switch(command, container.removesuffix("-container"))
            return ""
        if command == "rm":
            assert rest[0] == "--force"
            self.still_changing.discard(rest[1])
            return ""
        raise AssertionError(f"Unexpected Docker command: {args}")

    def _ps(self, options: list[str]) -> str:
        filters = {options[i + 1] for i, option in enumerate(options) if option == "--filter"}
        assert "label=com.docker.compose.project=ataraxia-test" in filters, options
        assert "label=com.docker.compose.oneoff=False" in filters, options
        wanted = {each.removeprefix("status=") for each in filters if each.startswith("status=")}
        return "".join(
            f"{service}-container\n" * (2 if service == self.scaled else 1)
            for service, state in self.states.items()
            if f"label=com.docker.compose.service={service}" in filters
            and ("--all" in options or state != "exited")
            and (not wanted or state in wanted)
        )

    def _exec(self, rest: list[str], stdin: IO[bytes] | None, stdout: IO[bytes] | None) -> str:
        container, *inside = rest
        assert container == "api-container", rest
        if self.states["api"] != "running":
            raise ToolError(f"Error response from daemon: container is {self.states['api']}")
        if inside == ["sh", "-c", backup.SEND_COPY] and not self.runs_the_app:
            assert stdout is not None
            stdout.write(self.sent if self.sent is not None else copy_of(self.live))
            return ""
        return self._run(inside, stdin, stdout)

    def _helper(self, rest: list[str], stdin: IO[bytes] | None, stdout: IO[bytes] | None) -> str:
        at = rest.index(IMAGE)
        options, inside = rest[:at], rest[at + 1 :]
        given = " ".join(options)
        assert "--rm" in given and "--user app" in given, options
        assert "--network none" in given and "--cap-drop ALL" in given, options
        assert "--log-driver none" in given, "Docker would keep what passes through in a log"
        volumes = options[options.index("--volumes-from") + 1]
        if volumes == "api-container:ro":
            before = snapshot(self.data)
            output = self._run(inside, stdin, stdout)
            assert snapshot(self.data) == before, "a read-only container changed the volume"
            return output
        assert volumes == "api-container"
        assert set(self.states.values()) == {"exited"}, "the volume was changed under the app"
        if self.cuts_input and stdin is not None:
            half = self.temporary / "half"
            content = stdin.read()
            half.write_bytes(content[: len(content) // 2])
            with half.open("rb") as cut:
                return self._run(inside, cut, stdout)
        return self._run(inside, stdin, stdout)

    def _inspect(self, option: str, template: str, container: str) -> str:
        assert option == "--format"
        if template == "{{.Image}}":
            return f"{IMAGE}\n"
        assert template == "{{.State.Health.Status}}"
        coming = self.health[container.removesuffix("-container")]
        return f"{coming.pop(0) if len(coming) > 1 else coming[0]}\n"

    def _switch(self, command: str, service: str) -> None:
        self.log.append(f"{command} {service}")
        if command == "stop" or self.states[service] == "stopping":
            # Starting a container that is still stopping does nothing.
            self.states[service] = "exited"
            return
        assert not self.still_changing, "the app was started while its volume was changing"
        self.states[service] = "running"
        self.health[service] = ["starting", "healthy"]
        try:
            # Both services bring the database up to date when they start.
            migrate(Database(self.live))
        except Exception:
            self.health[service] = ["starting", "unhealthy"]
        self.after_start()

    def _run(self, command: list[str], stdin: IO[bytes] | None, stdout: IO[bytes] | None) -> str:
        done = subprocess.run(
            [part.replace("/data", str(self.data)) for part in command],
            env={
                **os.environ,
                "ATARAXIA_DATABASE_PATH": str(self.live),
                "TMPDIR": str(self.temporary),
            },
            stdin=stdin or subprocess.DEVNULL,
            stdout=stdout or subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        if done.returncode != 0:
            raise ToolError(done.stderr.decode().strip().splitlines()[-1])
        return (done.stdout or b"").decode()

    @property
    def live(self) -> Path:
        """The database that the app uses."""
        return self.data / "ataraxia.db"


def make_database(folder: Path, lessons: int, answers: int = 0) -> Path:
    """A database written by the real application, with this much in it."""
    folder.mkdir()
    world = make_world(folder, database_path=folder / "ataraxia.db", max_lessons_per_day=20)
    lesson_ids = [prepare_lesson(world) for _ in range(lessons)]
    for _ in range(answers):
        world.clock.advance(seconds=1)
        world.api.notes.put(lesson_ids[0], new_id(), passage("words"), question("Why?"))
        assert world.questions.step()
    return folder / "ataraxia.db"


def add_event(database: Path) -> None:
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(
            "INSERT INTO activity_events (occurred_at, local_date, type)"
            " VALUES ('2026-12-28T09:00:00Z', '2026-12-28', 'app.opened')"
        )


def copy_of(database: Path) -> bytes:
    """What the app's backup command would write."""
    with closing(sqlite3.connect(database)) as source, closing(sqlite3.connect(":memory:")) as copy:
        source.backup(copy)
        return copy.serialize()


def rows(database: Path) -> dict[str, list[tuple[object, ...]]]:
    """Every row of every table."""
    with closing(sqlite3.connect(database)) as connection:
        tables = connection.execute("SELECT name FROM sqlite_schema WHERE type = 'table'")
        return {
            name: connection.execute(f'SELECT * FROM "{name}"').fetchall()
            for (name,) in tables.fetchall()
        }


def snapshot(folder: Path) -> dict[str, bytes]:
    return {
        str(path.relative_to(folder)): path.read_bytes()
        for path in sorted(folder.rglob("*"))
        if path.is_file()
    }


def names(folder: Path) -> list[str]:
    return sorted(path.name for path in folder.iterdir()) if folder.exists() else []
