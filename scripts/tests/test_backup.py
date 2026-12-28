"""Copying the database out of Docker: scripts/backup.py with Docker faked."""

import os
import shutil
import sqlite3
import stat
import subprocess
import sys
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path

import backup
import pytest
from backup import ToolError
from fake_docker import FakeDocker
from support import make_world, prepare_lesson

NOW = datetime(2026, 12, 28, 9, 15, tzinfo=UTC)
NAME = "ataraxia-2026-12-28T091500Z.db"


class Clock:
    """Time that passes only while the tool sleeps."""

    def __init__(self) -> None:
        self.now = NOW
        self.pauses: list[float] = []

    def __call__(self) -> datetime:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.pauses.append(seconds)
        self.now += timedelta(seconds=seconds)


def make_database(folder: Path, lessons: int) -> Path:
    """A database written by the real application, holding this many lessons."""
    folder.mkdir()
    world = make_world(folder, database_path=folder / "ataraxia.db", max_lessons_per_day=20)
    for _ in range(lessons):
        prepare_lesson(world)
    return folder / "ataraxia.db"


@pytest.fixture
def app(tmp_path: Path) -> FakeDocker:
    """Docker with a running app that holds two lessons."""
    make_database(tmp_path / "volume", lessons=2)
    (tmp_path / "container-tmp").mkdir()
    return FakeDocker(tmp_path / "volume", tmp_path / "container-tmp")


@pytest.fixture
def docker(app: FakeDocker) -> FakeDocker:
    """The same, sending a finished copy without running the app's command each time."""
    app.sent = (app.data / "ataraxia.db").read_bytes()
    return app


def run(docker: FakeDocker, folder: Path, *options: str, clock: Clock | None = None) -> int:
    clock = clock or Clock()
    arguments = [str(folder), "--project", "ataraxia-test", *options]
    return backup.main(arguments, docker=docker, clock=clock, sleep=clock.sleep)


def scalar(database: Path, statement: str) -> object:
    with closing(sqlite3.connect(database)) as connection:
        return connection.execute(statement).fetchone()[0]


def names(folder: Path) -> list[str]:
    return sorted(path.name for path in folder.iterdir()) if folder.exists() else []


def test_a_copy_has_the_same_rows_and_only_the_owner_can_read_it(
    app: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = tmp_path / "new" / "copies"
    assert run(app, folder) == 0
    assert names(folder) == [NAME]
    copy = folder / NAME
    source = app.data / "ataraxia.db"
    for statement in (
        "SELECT group_concat(id) FROM lessons",
        "SELECT count(*) FROM activity_events",
        "PRAGMA user_version",
    ):
        assert scalar(copy, statement) == scalar(source, statement)
    assert stat.S_IMODE(copy.stat().st_mode) == 0o600
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700
    printed = capsys.readouterr()
    assert printed.out == f"{copy}\n"
    assert "Lessons 2," in printed.err
    assert names(app.temporary) == []


def test_docker_not_running(
    docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.outages = [ToolError("failed to connect to the docker API")]
    assert run(docker, tmp_path / "copies") == 1
    error = capsys.readouterr().err
    assert "Docker is not running" in error
    assert "failed to connect to the docker API" in error
    assert names(tmp_path / "copies") == []


def test_app_not_running(
    docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.running.clear()
    assert run(docker, tmp_path / "copies") == 1
    assert "ataraxia-test" in capsys.readouterr().err
    assert names(tmp_path / "copies") == []


def test_what_the_app_refuses_to_copy_leaves_nothing_behind(
    app: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    with closing(sqlite3.connect(app.data / "ataraxia.db")) as connection:
        connection.execute("PRAGMA user_version = 4")
    assert run(app, tmp_path / "copies") == 1
    assert "Database schema is 4" in capsys.readouterr().err
    assert names(tmp_path / "copies") == []
    assert names(app.temporary) == []


def another_apps(folder: Path) -> bytes:
    path = folder / "other.db"
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("CREATE TABLE habits (id INTEGER)")
        connection.execute("PRAGMA user_version = 5")
    return path.read_bytes()


@pytest.mark.parametrize("kind", ["empty", "cut short", "inconsistent", "of another app"])
def test_a_bad_copy_is_not_kept_and_removes_nothing(
    kind: str, docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = docker.data / "ataraxia.db"
    whole = source.read_bytes()
    docker.sent = {
        "empty": b"",
        "cut short": whole[: len(whole) // 2],
        # The header counts a free page that is not there; every row can still be read.
        "inconsistent": whole[:36] + (1).to_bytes(4, "big") + whole[40:],
        "of another app": another_apps(tmp_path),
    }[kind]
    folder = tmp_path / "copies"
    folder.mkdir()
    old = folder / "ataraxia-2026-11-01T090000Z.db"
    shutil.copy(source, old)
    assert run(docker, folder) == 1
    assert capsys.readouterr().err.startswith("error: ")
    assert names(folder) == [old.name]


def test_only_copies_past_their_time_are_removed(docker: FakeDocker, tmp_path: Path) -> None:
    folder = tmp_path / "copies"
    folder.mkdir()
    expired = "ataraxia-2026-11-28T091459Z.db"
    kept = [
        "2026-10-01-before-notes.db",
        "ataraxia-2026-10-01.db",
        "ataraxia-2026-11-28T091500Z.db",
        "ataraxia-2026-12-27T091500Z.db",
    ]
    for name in [expired, *kept]:
        shutil.copy(docker.data / "ataraxia.db", folder / name)
    assert run(docker, folder) == 0
    assert names(folder) == [*kept, NAME]


def test_the_age_limit_can_be_changed(docker: FakeDocker, tmp_path: Path) -> None:
    folder = tmp_path / "copies"
    folder.mkdir()
    for name in ("ataraxia-2026-12-25T091500Z.db", "ataraxia-2026-12-27T091500Z.db"):
        shutil.copy(docker.data / "ataraxia.db", folder / name)
    assert run(docker, folder, "--keep-days", "2") == 0
    assert names(folder) == ["ataraxia-2026-12-27T091500Z.db", NAME]


@pytest.mark.parametrize("more", ["lessons", "events"])
def test_an_old_copy_that_holds_more_is_kept(
    more: str, docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Otherwise an emptied app would replace every real copy within a month."""
    folder = tmp_path / "copies"
    folder.mkdir()
    old = folder / "ataraxia-2026-11-01T090000Z.db"
    if more == "lessons":
        shutil.copy(make_database(tmp_path / "earlier", lessons=3), old)
        change = "DELETE FROM activity_events"
    else:
        shutil.copy(docker.data / "ataraxia.db", old)
        change = (
            "INSERT INTO activity_events (occurred_at, local_date, type)"
            " VALUES ('2026-11-01T09:00:00Z', '2026-11-01', 'app.opened')"
        )
    with closing(sqlite3.connect(old)) as connection, connection:
        connection.execute(change)
    assert run(docker, folder) == 0
    assert names(folder) == [old.name, NAME]
    assert old.name in capsys.readouterr().err


def test_an_old_copy_that_cannot_be_read_is_kept(docker: FakeDocker, tmp_path: Path) -> None:
    folder = tmp_path / "copies"
    folder.mkdir()
    old = folder / "ataraxia-2026-11-01T090000Z.db"
    old.write_bytes(b"not a database" * 100)
    assert run(docker, folder) == 0
    assert names(folder) == [old.name, NAME]


def test_waits_until_the_app_can_be_reached(docker: FakeDocker, tmp_path: Path) -> None:
    docker.outages = [ToolError("no connection"), ToolError("no connection")]
    clock = Clock()
    assert run(docker, tmp_path / "copies", "--wait", "5", clock=clock) == 0
    assert clock.pauses == [60, 60]
    assert names(tmp_path / "copies") == ["ataraxia-2026-12-28T091700Z.db"]


def test_gives_up_when_the_wait_is_over(
    docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.running.clear()
    clock = Clock()
    assert run(docker, tmp_path / "copies", "--wait", "5", clock=clock) == 1
    assert clock.now == NOW + timedelta(minutes=5)
    # One line when it starts waiting and one when it gives up, not one a minute.
    assert len(capsys.readouterr().err.splitlines()) == 2


def test_clears_what_a_killed_run_left(docker: FakeDocker, tmp_path: Path) -> None:
    folder = tmp_path / "copies"
    folder.mkdir()
    abandoned, in_use = folder / ".ataraxia-1.partial", folder / ".ataraxia-2.partial"
    for partial, age in ((abandoned, timedelta(days=2)), (in_use, timedelta(minutes=5))):
        partial.write_bytes(b"half a copy")
        moment = (NOW - age).timestamp()
        os.utime(partial, (moment, moment))
    assert run(docker, folder) == 0
    assert names(folder) == [in_use.name, NAME]


@pytest.mark.parametrize("options", [["--keep-days", "0"], ["--wait", "-1"], ["--keep-days", "x"]])
def test_usage_errors(options: list[str], docker: FakeDocker, tmp_path: Path) -> None:
    with pytest.raises(SystemExit) as stopped:
        run(docker, tmp_path / "copies", *options)
    assert stopped.value.code == 2


@pytest.fixture
def docker_command(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """An empty PATH with room for a `docker` command that a test writes."""
    commands = tmp_path / "bin"
    commands.mkdir()
    monkeypatch.setenv("PATH", str(commands))
    return commands / "docker"


def write_command(path: Path, *lines: str) -> None:
    path.write_text("\n".join(["#!/bin/sh", *lines]) + "\n")
    path.chmod(0o755)


def test_a_stopped_run_leaves_nothing_behind(docker_command: Path, tmp_path: Path) -> None:
    halfway = tmp_path / "halfway"
    os.mkfifo(halfway)
    write_command(
        docker_command,
        'if [ "$1" = ps ]; then echo api-container; exit; fi',
        "printf half",
        f"echo reached > {halfway}",
        "exec /bin/sleep 30",
    )
    folder = tmp_path / "copies"
    run = subprocess.Popen([sys.executable, backup.__file__, str(folder)])
    assert halfway.read_text() == "reached\n"
    assert len(names(folder)) == 1
    run.terminate()
    assert run.wait(timeout=10) == 143
    assert names(folder) == []


def test_docker_output_and_input(docker_command: Path, tmp_path: Path) -> None:
    write_command(docker_command, 'echo "$@"', "/bin/cat")
    given = tmp_path / "given"
    given.write_bytes(b"\x00\xff")
    with given.open("rb") as stdin, (tmp_path / "taken").open("wb") as stdout:
        assert backup.run_docker("exec", "x", stdin=stdin, stdout=stdout) == ""
    assert (tmp_path / "taken").read_bytes() == b"exec x\n\x00\xff"
    assert backup.run_docker("ps") == "ps\n"


def test_docker_failure_carries_the_last_line(docker_command: Path) -> None:
    write_command(docker_command, "echo Traceback >&2", "echo the reason >&2", "exit 1")
    with pytest.raises(ToolError, match="^the reason$"):
        backup.run_docker("exec", "x")


def test_docker_failure_without_a_message(docker_command: Path) -> None:
    write_command(docker_command, "exit 3")
    with pytest.raises(ToolError, match="3"):
        backup.run_docker("exec", "x")


def test_docker_not_installed(docker_command: Path) -> None:
    with pytest.raises(ToolError, match="not installed"):
        backup.run_docker("ps")


def test_docker_that_hangs(docker_command: Path) -> None:
    write_command(docker_command, "exec /bin/sleep 30")
    with pytest.raises(ToolError, match="did not answer"):
        backup.run_docker("ps", timeout=0.05)
