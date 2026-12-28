"""Putting a copy of the database back: scripts/restore.py with Docker faked."""

import itertools
import shutil
import sqlite3
import stat
from contextlib import closing
from pathlib import Path

import pytest
import restore
from backup import ToolError
from fakes import Clock, FakeDocker, add_event, make_database, names, rows, snapshot

from ataraxia.adapters.sqlite.database import Database
from ataraxia.adapters.sqlite.migrations import MIGRATIONS, SCHEMA_VERSION, migrate

KEPT = "ataraxia-2026-12-28T091500Z-before-restore.db"


@pytest.fixture
def docker(tmp_path: Path) -> FakeDocker:
    """Docker with a running app that holds three lessons."""
    make_database(tmp_path / "volume", lessons=3)
    (tmp_path / "container-tmp").mkdir()
    return FakeDocker(tmp_path / "volume", tmp_path / "container-tmp")


@pytest.fixture
def copy(tmp_path: Path) -> Path:
    """A copy that holds two lessons and a question with its answer."""
    made = make_database(tmp_path / "earlier", lessons=2, answers=1)
    (tmp_path / "copies").mkdir()
    return Path(shutil.copy(made, tmp_path / "copies" / "ataraxia-2026-12-27T200000Z.db"))


def run(docker: FakeDocker, copy: Path, *options: str) -> int:
    clock = Clock()
    arguments = [str(copy), "--project", "ataraxia-test", *options]
    return restore.main(arguments, docker=docker, clock=clock, sleep=clock.sleep)


def test_the_copy_takes_the_place_of_the_database_which_is_kept(
    docker: FakeDocker, copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    before, wanted = rows(docker.live), rows(copy)
    assert run(docker, copy) == 0
    assert rows(docker.live) == wanted
    assert len(wanted["lessons"]) == 2 and len(wanted["note_questions"]) == 1
    assert names(copy.parent) == [copy.name, KEPT]
    kept = copy.parent / KEPT
    assert rows(kept) == before
    assert str(kept) in capsys.readouterr().out
    for private in (docker.live, kept):
        assert stat.S_IMODE(private.stat().st_mode) == 0o600
    assert docker.states == {"api": "running", "worker": "running"}
    assert docker.log.index("start api") < docker.log.index("start worker")
    assert list(snapshot(docker.data)) == ["ataraxia.db"]
    assert names(docker.temporary) == []


def test_a_dry_run_changes_nothing(
    docker: FakeDocker, copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    before = snapshot(docker.data)
    assert run(docker, copy, "--dry-run") == 0
    assert snapshot(docker.data) == before
    assert docker.log == []
    assert names(copy.parent) == [copy.name]
    printed = capsys.readouterr().out
    assert "Lessons 3," in printed and "Lessons 2," in printed


@pytest.mark.parametrize("size", [0, 20000])
def test_a_bad_copy_is_refused_before_anything_stops(
    size: int, docker: FakeDocker, copy: Path
) -> None:
    """The app would take an empty file for a new database and fill in the tables."""
    before = snapshot(docker.data)
    copy.write_bytes(copy.read_bytes()[:size])
    assert run(docker, copy) == 1
    assert docker.log == []
    assert snapshot(docker.data) == before


def test_a_copy_from_a_newer_app_is_refused_before_anything_stops(
    docker: FakeDocker, copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    with closing(sqlite3.connect(copy)) as connection:
        connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
    assert run(docker, copy) == 1
    assert "newer" in capsys.readouterr().err
    assert docker.log == []


def test_a_copy_from_an_older_app_is_upgraded(docker: FakeDocker, tmp_path: Path) -> None:
    copy = tmp_path / "older.db"
    migrate(Database(copy), MIGRATIONS[:3])  # The last version without notes.
    add_event(copy)
    assert run(docker, copy) == 0
    restored = rows(docker.live)
    assert len(restored["activity_events"]) == 1
    assert restored["notes"] == []


def test_a_copy_that_arrives_cut_short_changes_nothing(
    docker: FakeDocker, copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    before = rows(docker.live)
    docker.cuts_input = True
    assert run(docker, copy) == 1
    assert "whole" in capsys.readouterr().err
    assert rows(docker.live) == before
    assert list(snapshot(docker.data)) == ["ataraxia.db"]
    assert docker.states == {"api": "running", "worker": "running"}


def test_interrupted_at_any_moment_it_leaves_the_app_running(
    docker: FakeDocker, copy: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Tried at every Docker command: the database is whole, and the earlier one is where
    the tool said."""
    before, wanted = rows(docker.live), rows(copy)
    volume = shutil.copytree(docker.data, tmp_path / "volume-before")
    beside, inside = copy.parent / KEPT, docker.data / "backups" / KEPT
    for moment in itertools.count(1):
        docker.calls, docker.interrupted_at = 0, moment
        try:
            assert run(docker, copy) == 0
            break  # There was no such moment any more.
        except SystemExit:
            assert docker.states == {"api": "running", "worker": "running"}, moment
        printed, held = capsys.readouterr().out, rows(docker.live)
        assert held in (before, wanted), moment
        if held == wanted:
            assert rows(beside if beside.exists() else inside) == before, moment
            assert str(beside) in printed or f"/data/backups/{KEPT}" in printed, moment
        beside.unlink(missing_ok=True)
        shutil.rmtree(docker.data)
        shutil.copytree(volume, docker.data)
    assert moment > 15


def test_what_a_killed_restore_left_is_cleared(docker: FakeDocker, copy: Path) -> None:
    (docker.data / ".ataraxia-abc123").write_bytes(b"half a copy")
    assert run(docker, copy) == 0
    assert list(snapshot(docker.data)) == ["ataraxia.db"]


def test_the_kept_file_has_what_the_log_still_held(docker: FakeDocker, copy: Path) -> None:
    """An app that was killed leaves its last writes in the write-ahead log."""
    with closing(sqlite3.connect(docker.live)) as reader:
        reader.execute("SELECT count(*) FROM lessons").fetchone()
        add_event(docker.live)
        killed = snapshot(docker.data)
    assert killed["ataraxia.db-wal"]
    for name, content in killed.items():
        (docker.data / name).write_bytes(content)
    docker.states = {"api": "exited", "worker": "exited"}
    before = len(rows(copy)["activity_events"])
    assert run(docker, copy) == 0
    # Three lessons make two events each; the last one is from the log.
    assert len(rows(copy.parent / KEPT)["activity_events"]) == 7
    assert len(rows(docker.live)["activity_events"]) == before


def test_a_log_without_its_database_does_not_reach_the_copy(docker: FakeDocker, copy: Path) -> None:
    """SQLite would apply it to whatever database has the name."""
    with closing(sqlite3.connect(docker.live)) as reader:
        reader.execute("SELECT count(*) FROM lessons").fetchone()
        with closing(sqlite3.connect(docker.live)) as writer, writer:
            writer.execute("UPDATE lessons SET hook = 'from the old log'")
        log = (docker.data / "ataraxia.db-wal").read_bytes()
    docker.live.unlink()
    (docker.data / "ataraxia.db-wal").write_bytes(log)
    docker.states = {"api": "exited", "worker": "exited"}
    wanted = rows(copy)
    assert run(docker, copy) == 0
    assert rows(docker.live) == wanted


def test_a_damaged_database_can_be_replaced_and_stays_in_the_volume(
    docker: FakeDocker, copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.live.write_bytes(b"damaged" * 1000)
    docker.states["api"] = "restarting"
    assert run(docker, copy) == 0
    assert rows(docker.live) == rows(copy)
    assert (docker.data / "backups" / KEPT).read_bytes() == b"damaged" * 1000
    assert f"/data/backups/{KEPT}" in capsys.readouterr().out
    assert names(copy.parent) == [copy.name]


def test_an_empty_volume_has_nothing_to_keep(
    docker: FakeDocker, copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.live.unlink()
    docker.states = {"api": "exited", "worker": "exited"}
    assert run(docker, copy) == 0
    assert rows(docker.live) == rows(copy)
    assert names(copy.parent) == [copy.name]
    assert "is kept as" not in capsys.readouterr().out


def test_rows_missing_afterwards_are_reported(
    docker: FakeDocker, copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    def lose_the_answer() -> None:
        with closing(sqlite3.connect(docker.live)) as connection, connection:
            connection.execute("DELETE FROM note_questions")

    docker.after_start = lose_the_answer
    assert run(docker, copy) == 1
    printed = capsys.readouterr()
    assert "note_questions" in printed.err and "lessons" not in printed.err
    assert KEPT in printed.out
    assert docker.states == {"api": "running", "worker": "running"}


@pytest.mark.parametrize("service", ["api", "worker"])
def test_an_app_that_does_not_come_back_is_reported(
    service: str, docker: FakeDocker, copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.after_start = lambda: docker.health.update({service: ["starting"]})
    assert run(docker, copy) == 1
    printed = capsys.readouterr()
    assert "did not become healthy" in printed.err and f"{service}-container" in printed.err
    assert str(copy.parent / KEPT) in printed.out
    assert docker.states == {"api": "running", "worker": "running"}


@pytest.mark.parametrize("service", ["api", "worker"])
def test_a_project_without_its_containers_is_refused(
    service: str, docker: FakeDocker, copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    del docker.states[service]
    assert run(docker, copy) == 1
    error = capsys.readouterr().err
    assert "ataraxia-test" in error and service in error
    assert docker.log == []


def test_a_second_worker_is_refused(docker: FakeDocker, copy: Path) -> None:
    """It would go on writing while the file is replaced."""
    docker.scaled = "worker"
    assert run(docker, copy) == 1
    assert docker.log == []


def test_docker_not_running(
    docker: FakeDocker, copy: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    docker.outages = [ToolError("failed to connect to the docker API")]
    assert run(docker, copy) == 1
    assert "Docker is not running" in capsys.readouterr().err


def test_the_project_must_be_named(copy: Path) -> None:
    with pytest.raises(SystemExit) as stopped:
        restore.main([str(copy)])
    assert stopped.value.code == 2
