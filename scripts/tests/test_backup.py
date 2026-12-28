"""Copying the database out of Docker: scripts/backup.py with Docker faked."""

import os
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import time
from contextlib import closing
from datetime import timedelta
from pathlib import Path

import backup
import pytest
from backup import ToolError
from fakes import NOW, Clock, FakeDocker, add_event, make_database, names

NAME = "ataraxia-2026-12-28T091500Z.db"


@pytest.fixture
def docker(tmp_path: Path) -> FakeDocker:
    """Docker with a running app that holds two lessons."""
    make_database(tmp_path / "volume", lessons=2)
    (tmp_path / "container-tmp").mkdir()
    return FakeDocker(tmp_path / "volume", tmp_path / "container-tmp")


def run(docker: FakeDocker, folder: Path, *options: str, clock: Clock | None = None) -> int:
    clock = clock or Clock()
    arguments = [str(folder), "--project", "ataraxia-test", *options]
    return backup.main(arguments, docker=docker, clock=clock, sleep=clock.sleep)


def scalar(database: Path, statement: str) -> object:
    with closing(sqlite3.connect(database)) as connection:
        return connection.execute(statement).fetchone()[0]


def test_a_copy_has_the_same_rows_and_only_the_owner_can_read_it(
    docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.runs_the_app = True
    folder = tmp_path / "new" / "copies"
    assert run(docker, folder) == 0
    assert names(folder) == [NAME]
    copy = folder / NAME
    source = docker.live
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
    assert names(docker.temporary) == []


def test_docker_not_running(
    docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.outages = [ToolError("failed to connect to the docker API")]
    assert run(docker, tmp_path / "copies") == 1
    error = capsys.readouterr().err
    assert "Docker is not running" in error
    assert "failed to connect to the docker API" in error
    assert names(tmp_path / "copies") == []


@pytest.mark.parametrize("state", ["exited", "restarting"])
def test_app_not_running(
    state: str, docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.states["api"] = state
    assert run(docker, tmp_path / "copies") == 1
    error = capsys.readouterr().err
    assert "not running" in error and "ataraxia-test" in error
    assert names(tmp_path / "copies") == []


def test_what_the_app_refuses_to_copy_leaves_nothing_behind(
    docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.runs_the_app = True
    with closing(sqlite3.connect(docker.live)) as connection:
        connection.execute("PRAGMA user_version = 4")
    assert run(docker, tmp_path / "copies") == 1
    assert "Database schema is 4" in capsys.readouterr().err
    assert names(tmp_path / "copies") == []
    assert names(docker.temporary) == []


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
    source = docker.live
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


def test_a_table_name_is_never_read_as_sql(docker: FakeDocker) -> None:
    """A copy may come from a synced folder, where not only this tool writes."""
    with closing(sqlite3.connect(docker.live)) as connection:
        connection.execute('CREATE TABLE "a"" WHERE 0 --" (id INTEGER)')
        connection.execute('INSERT INTO "a"" WHERE 0 --" VALUES (1)')
        connection.commit()
    assert backup.check(docker.live).rows['a" WHERE 0 --'] == 1


def test_only_copies_past_their_time_are_removed(docker: FakeDocker, tmp_path: Path) -> None:
    folder = tmp_path / "copies"
    folder.mkdir()
    expired = [
        "ataraxia-2026-11-28T091459Z.db",
        "ataraxia-2026-11-28T091459Z-before-restore.db",
    ]
    kept = [
        "2026-10-01-before-notes.db",
        "ataraxia-2026-10-01.db",
        "ataraxia-2026-11-28T091500Z.db",
        "ataraxia-2026-12-27T091500Z.db",
    ]
    for name in [*expired, *kept]:
        shutil.copy(docker.live, folder / name)
    assert run(docker, folder) == 0
    assert names(folder) == [*kept, NAME]


def test_the_age_limit_can_be_changed(docker: FakeDocker, tmp_path: Path) -> None:
    folder = tmp_path / "copies"
    folder.mkdir()
    for name in ("ataraxia-2026-12-25T091500Z.db", "ataraxia-2026-12-27T091500Z.db"):
        shutil.copy(docker.live, folder / name)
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
        with closing(sqlite3.connect(old)) as connection, connection:
            connection.execute("DELETE FROM activity_events")
    else:
        shutil.copy(docker.live, old)
        add_event(old)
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


def test_what_cannot_be_removed_does_not_spoil_the_run(
    docker: FakeDocker,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """For example a copy that was locked in the Finder, to keep it for good."""
    folder = tmp_path / "copies"
    folder.mkdir()
    partial = folder / ".ataraxia-1.partial"
    locked = folder / "ataraxia-2026-11-01T090000Z.db"
    old = folder / "ataraxia-2026-11-02T090000Z.db"
    for path in (partial, locked, old):
        shutil.copy(docker.live, path)
    os.utime(partial, (0, 0))
    unlink = Path.unlink

    def refuse(path: Path, missing_ok: bool = False) -> None:
        if path in (partial, locked):
            raise PermissionError(1, "Operation not permitted")
        unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", refuse)
    assert run(docker, folder) == 0
    assert names(folder) == [partial.name, locked.name, NAME]
    error = capsys.readouterr().err
    assert f"Kept {partial.name}" in error and f"Kept {locked.name}" in error


def test_waits_until_the_app_can_be_reached(docker: FakeDocker, tmp_path: Path) -> None:
    docker.outages = [ToolError("no connection"), ToolError("no connection")]
    clock = Clock()
    assert run(docker, tmp_path / "copies", "--wait", "5", clock=clock) == 0
    assert clock.pauses == [60, 60]
    assert names(tmp_path / "copies") == ["ataraxia-2026-12-28T091700Z.db"]


@pytest.mark.parametrize("lasting", ["damaged database", "no docker command", "no folder"])
def test_does_not_wait_for_what_waiting_cannot_change(
    lasting: str, docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The daily schedule tells the owner about a failure only when the tool ends."""
    folder = tmp_path / "copies"
    if lasting == "damaged database":
        docker.sent = b"damaged" * 1000
    elif lasting == "no docker command":
        docker.outages = [FileNotFoundError("Docker is not installed")]
    else:
        folder.write_text("a file with the name of the folder")
    clock = Clock()
    assert run(docker, folder, "--wait", "600", clock=clock) == 1
    assert clock.pauses == []
    assert len(capsys.readouterr().err.splitlines()) == 1


def test_gives_up_when_the_wait_is_over(
    docker: FakeDocker, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.states["api"] = "exited"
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
    # Listed, but not there any more, as when another run finishes at that moment.
    finished = folder / ".ataraxia-3.partial"
    finished.symlink_to("gone")
    assert run(docker, folder) == 0
    assert names(folder) == [in_use.name, finished.name, NAME]


def test_clears_what_a_killed_run_left_in_the_container(docker: FakeDocker, tmp_path: Path) -> None:
    docker.runs_the_app = True
    abandoned = docker.temporary / "ataraxia-copy.abandoned"
    in_use = docker.temporary / "ataraxia-copy.in-use"
    for folder in (abandoned, in_use):
        folder.mkdir()
        (folder / "copy.db").write_bytes(b"half a copy")
    two_hours_ago = time.time() - 7200
    os.utime(abandoned, (two_hours_ago, two_hours_ago))
    assert run(docker, tmp_path / "copies") == 0
    assert names(docker.temporary) == [in_use.name]


@pytest.mark.parametrize(
    "options",
    [["--keep-days", "0"], ["--keep-days", "x"], ["--keep-days", "1000000"], ["--wait", "-1"]],
)
def test_usage_errors(options: list[str], docker: FakeDocker, tmp_path: Path) -> None:
    with pytest.raises(SystemExit) as stopped:
        run(docker, tmp_path / "copies", *options)
    assert stopped.value.code == 2
    assert names(tmp_path / "copies") == []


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


@pytest.mark.parametrize("stop", ["SIGHUP", "SIGINT", "SIGTERM"])
def test_stopping_a_tool_again_does_not_cut_its_cleanup_short(stop: str) -> None:
    script = f"""
import os, signal, backup

def tool():
    try:
        os.kill(os.getpid(), signal.{stop})
        print("went on")
    finally:
        os.kill(os.getpid(), signal.{stop})
        print("cleaned up")

backup.run(tool)
"""
    done = subprocess.run(
        [sys.executable, "-c", script],
        env={"PYTHONPATH": str(Path(backup.__file__).parent)},
        capture_output=True,
        text=True,
    )
    assert done.stdout == "cleaned up\n"
    assert done.returncode == 128 + signal.Signals[stop]


def test_docker_is_out_of_the_terminals_reach(docker_command: Path) -> None:
    """A terminal sends Ctrl-C to every process of its session. A second one must not cut
    short the commands that start the app again."""
    write_command(docker_command, f"exec {sys.executable} -c 'import os; print(os.getsid(0))'")
    assert int(backup.run_docker("start")) != os.getsid(0)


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


def test_docker_failure_leaves_out_the_advice(docker_command: Path) -> None:
    write_command(
        docker_command,
        "echo 'docker: Error response from daemon: No such image' >&2",
        "echo >&2",
        "echo \"Run 'docker run --help' for more information\" >&2",
        "exit 125",
    )
    with pytest.raises(ToolError, match="No such image$"):
        backup.run_docker("run", "x")


def test_docker_failure_without_a_message(docker_command: Path) -> None:
    write_command(docker_command, "exit 3")
    with pytest.raises(ToolError, match="3"):
        backup.run_docker("exec", "x")


def test_docker_not_installed(docker_command: Path) -> None:
    with pytest.raises(FileNotFoundError, match="not installed"):
        backup.run_docker("ps")


def test_docker_that_hangs(docker_command: Path) -> None:
    write_command(docker_command, "exec /bin/sleep 30")
    with pytest.raises(ToolError, match="did not answer"):
        backup.run_docker("ps", timeout=0.05)
