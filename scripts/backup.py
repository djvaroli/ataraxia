"""Copy Ataraxia's database out of Docker into a folder on this computer.

The running app makes the copy with its own backup command. The copy is checked here
and gets its final name, ataraxia-<UTC time>.db, only when it is good. After that,
copies older than --keep-days are removed, except any that holds more lessons or events
than the new one: the app never deletes either, so that copy has something the new one
lost.

Exit codes: 0 a good copy is in place, 1 no copy was made (reason on stderr), 2 usage error.
"""

# The daily schedule runs a copy of this file outside the repository, with whichever
# Python 3 launchd finds: keep it in one file, on the standard library, for Python 3.9.
from __future__ import annotations

import argparse
import os
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import closing, suppress
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import IO, Protocol

NAME = "ataraxia-%Y-%m-%dT%H%M%SZ.db"
RETRY_SECONDS = 60
TRANSFER_SECONDS = 600

# Runs in the API container. The app's command writes a file, so the copy passes through
# a private folder there, which goes away whether or not the command succeeds.
SEND_COPY = """
set -e
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
python -m ataraxia.tools backup "$folder/copy.db"
cat "$folder/copy.db"
"""


class ToolError(Exception):
    """A failure to report in one line, without a traceback."""


class Docker(Protocol):
    """Runs one Docker command, such as `docker("ps", "--quiet")`, and returns its output."""

    def __call__(
        self,
        *args: str,
        stdin: IO[bytes] | None = None,
        stdout: IO[bytes] | None = None,
        timeout: float = 60,
    ) -> str: ...


def run_docker(
    *args: str,
    stdin: IO[bytes] | None = None,
    stdout: IO[bytes] | None = None,
    timeout: float = 60,
) -> str:
    """Run Docker's command line; a failure carries the last line it printed."""
    try:
        done = subprocess.run(
            ["docker", *args],
            stdin=stdin or subprocess.DEVNULL,
            stdout=stdout or subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
        )
    except FileNotFoundError:
        raise ToolError("Docker is not installed, or `docker` is not on the PATH") from None
    except subprocess.TimeoutExpired:
        raise ToolError(f"Docker did not answer within {timeout:g} seconds") from None
    if done.returncode != 0:
        lines = done.stderr.decode(errors="replace").strip().splitlines()
        raise ToolError(lines[-1] if lines else f"docker {args[0]} exited with {done.returncode}")
    return (done.stdout or b"").decode()


@dataclass(frozen=True)
class Contents:
    """What a copy holds: its schema version, the rows in each table, and the answers."""

    schema: int
    rows: dict[str, int]
    answers: int

    @property
    def lessons(self) -> int:
        return self.rows["lessons"]

    @property
    def events(self) -> int:
        return self.rows["activity_events"]

    def __str__(self) -> str:
        return (
            f"Lessons {self.lessons}, notes {self.rows.get('notes', 0)}, "
            f"messages {self.rows.get('note_messages', 0)}, answers {self.answers}, "
            f"events {self.events}, schema {self.schema}"
        )


def check(path: Path) -> Contents:
    """Count what a copy holds; raise if it is damaged or not from Ataraxia."""
    try:
        # Immutable, because SQLite must neither change a copy nor put files beside it.
        uri = f"{path.resolve().as_uri()}?immutable=1"
        with closing(sqlite3.connect(uri, uri=True)) as database:
            found = str(database.execute("PRAGMA integrity_check").fetchone()[0])
            if found != "ok":
                raise ToolError(f"{path.name} is damaged: {' '.join(found.split())}")
            schema = int(database.execute("PRAGMA user_version").fetchone()[0])
            tables = database.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
            ).fetchall()
            rows = {
                name: int(database.execute(f'SELECT count(*) FROM "{name}"').fetchone()[0])
                for (name,) in tables
            }
            answers = 0
            if "note_questions" in rows:
                counted = database.execute("SELECT count(answer) FROM note_questions").fetchone()
                answers = int(counted[0])
    except sqlite3.Error as error:
        raise ToolError(f"{path.name} cannot be read: {error}") from error
    if schema < 1 or not {"lessons", "activity_events"} <= rows.keys():
        raise ToolError(f"{path.name} is not a copy of Ataraxia's database")
    return Contents(schema, rows, answers)


def api_container(docker: Docker, project: str) -> str:
    """The ID of the project's running API container."""
    filters = (
        f"label=com.docker.compose.project={project}",
        "label=com.docker.compose.service=api",
        "label=com.docker.compose.oneoff=False",
        "status=running",
    )
    try:
        found = docker("ps", "--quiet", *(part for each in filters for part in ("--filter", each)))
    except ToolError as error:
        raise ToolError(f"Docker is not running or cannot be reached: {error}") from error
    if not found.split():
        raise ToolError(f"Ataraxia is not running: Compose project {project} has no running API")
    return found.split()[0]


def make_copy(docker: Docker, project: str, folder: Path, now: datetime) -> tuple[Path, Contents]:
    """Bring a checked copy into the folder, which gains nothing if anything fails."""
    container = api_container(docker, project)
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(dir=folder, prefix=".ataraxia-", suffix=".partial")
    partial = Path(name)
    try:
        with os.fdopen(handle, "wb") as file:
            docker("exec", container, "sh", "-c", SEND_COPY, stdout=file, timeout=TRANSFER_SECONDS)
            file.flush()
            os.fsync(file.fileno())
        contents = check(partial)
        copy = folder / now.strftime(NAME)
        os.replace(partial, copy)
    finally:
        partial.unlink(missing_ok=True)
    return copy, contents


def copies(folder: Path) -> Iterator[tuple[datetime, Path]]:
    """The copies in a folder, told from other files by their names."""
    for path in sorted(folder.iterdir()):
        with suppress(ValueError):
            yield datetime.strptime(path.name, NAME).replace(tzinfo=timezone.utc), path


def remove_old(folder: Path, new: Contents, before: datetime) -> Iterator[str]:
    """Remove copies made before that time unless they hold more; say what happened."""
    for made, path in copies(folder):
        if made >= before:
            continue
        try:
            old = check(path)
        except ToolError as error:
            yield f"Kept an old copy: {error}"
            continue
        if old.lessons > new.lessons or old.events > new.events:
            yield f"Kept {path.name}: it holds more lessons or events than the new copy"
            continue
        path.unlink()
        yield f"Removed {path.name}"


def clear_leftovers(folder: Path, now: datetime) -> None:
    """Remove what a run that was killed left behind, but not another run's work."""
    for partial in folder.glob(".ataraxia-*.partial"):
        with suppress(FileNotFoundError):
            if partial.stat().st_mtime < (now - timedelta(days=1)).timestamp():
                partial.unlink()


def at_least(minimum: int) -> Callable[[str], int]:
    """An argument type: a whole number that is not below the minimum."""

    def number(text: str) -> int:
        if not text.isdecimal() or int(text) < minimum:
            raise argparse.ArgumentTypeError(f"{text!r} is not a whole number from {minimum} up")
        return int(text)

    return number


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("folder", type=Path, help="where to put the copy; made if missing")
    parser.add_argument(
        "--project", default="ataraxia", help="Compose project to copy from (default: %(default)s)"
    )
    parser.add_argument(
        "--keep-days",
        type=at_least(1),
        default=30,
        metavar="DAYS",
        help="remove copies older than this (default: %(default)s)",
    )
    parser.add_argument(
        "--wait",
        type=at_least(0),
        default=0,
        metavar="MINUTES",
        help="keep trying this long, for example while Docker starts (default: %(default)s)",
    )
    return parser


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def main(
    argv: Sequence[str] | None = None,
    *,
    docker: Docker = run_docker,
    clock: Callable[[], datetime] = utc_now,
    sleep: Callable[[float], None] = time.sleep,
) -> int:
    options = build_parser().parse_args(argv)
    give_up = clock() + timedelta(minutes=options.wait)
    waiting = False
    while True:
        try:
            copy, contents = make_copy(docker, options.project, options.folder, clock())
            break
        except (ToolError, OSError) as error:
            if clock() >= give_up:
                print(f"error: {error}", file=sys.stderr)
                return 1
            if not waiting:
                print(f"Waiting up to {options.wait} minutes: {error}", file=sys.stderr)
                waiting = True
            sleep(RETRY_SECONDS)
    print(copy, flush=True)
    print(contents, file=sys.stderr)
    now = clock()
    clear_leftovers(options.folder, now)
    for line in remove_old(options.folder, contents, now - timedelta(days=options.keep_days)):
        print(line, file=sys.stderr)
    return 0


if __name__ == "__main__":
    # Leave through `finally` when stopped, so that nothing half-made stays behind.
    for stop in (signal.SIGINT, signal.SIGTERM):
        signal.signal(stop, lambda number, _: sys.exit(128 + number))
    sys.exit(main())
