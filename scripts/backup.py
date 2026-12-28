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
from contextlib import closing, contextmanager, suppress
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import IO, NoReturn, Protocol

NAME = "ataraxia-%Y-%m-%dT%H%M%SZ.db"
# What scripts/restore.py calls the database it replaced; it ages like any other copy.
KEPT_NAME = "ataraxia-%Y-%m-%dT%H%M%SZ-before-restore.db"
RETRY_SECONDS = 60
TRANSFER_SECONDS = 600

# Runs in the API container. The app's command writes a file, so the copy passes through
# a private folder there, which goes away whether or not the command succeeds. Docker
# kills all this when its command line is stopped; the next run clears what that leaves.
SEND_COPY = """
set -e
temporary=${TMPDIR:-/tmp}
find "$temporary" -maxdepth 1 -name 'ataraxia-copy.*' -mmin +60 -exec rm -rf {} +
folder=$(mktemp -d "$temporary/ataraxia-copy.XXXXXX")
trap 'rm -rf "$folder"' EXIT
python -m ataraxia.tools backup "$folder/copy.db"
cat "$folder/copy.db"
"""


class ToolError(Exception):
    """A failure to report in one line, without a traceback."""


class NotRunning(ToolError):
    """Docker or the app is not running: the one failure that waiting can end."""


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
            # Ctrl-C is for the tool alone, which then decides what Docker still has to do.
            start_new_session=True,
        )
    except FileNotFoundError:
        raise FileNotFoundError("Docker is not installed, or `docker` is not on the PATH") from None
    except subprocess.TimeoutExpired:
        raise ToolError(f"Docker did not answer within {timeout:g} seconds") from None
    if done.returncode != 0:
        printed = done.stderr.decode(errors="replace").splitlines()
        # `docker run` ends its errors with advice to read its help.
        reasons = [line for line in printed if line.strip() and not line.startswith("Run 'docker ")]
        raise ToolError(reasons[-1] if reasons else f"docker {args[0]}: exit {done.returncode}")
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


def check(copy: Path) -> Contents:
    """Count what a copy holds; raise if it is damaged or not from Ataraxia."""
    try:
        # Immutable, because SQLite must neither change a copy nor put files beside it.
        uri = f"{copy.resolve().as_uri()}?immutable=1"
        with closing(sqlite3.connect(uri, uri=True)) as database:
            found = str(database.execute("PRAGMA integrity_check").fetchone()[0])
            if found != "ok":
                raise ToolError(f"The copy is damaged: {' '.join(found.split())}")
            schema = int(database.execute("PRAGMA user_version").fetchone()[0])
            tables = database.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
            ).fetchall()
            rows = {}
            for (name,) in tables:
                quoted = name.replace('"', '""')
                counted = database.execute(f'SELECT count(*) FROM "{quoted}"').fetchone()
                rows[name] = int(counted[0])
            answers = 0
            if "note_questions" in rows:
                counted = database.execute("SELECT count(answer) FROM note_questions").fetchone()
                answers = int(counted[0])
    except sqlite3.Error as error:
        raise ToolError(f"The copy cannot be read: {error}") from error
    if schema < 1 or not {"lessons", "activity_events"} <= rows.keys():
        raise ToolError("The copy is not of Ataraxia's database")
    return Contents(schema, rows, answers)


def containers(docker: Docker, project: str, service: str, *options: str) -> list[str]:
    """The IDs of a service's containers; raise if Docker cannot be asked."""
    labels = {"project": project, "service": service, "oneoff": "False"}
    filters = [
        part
        for label, value in labels.items()
        for part in ("--filter", f"label=com.docker.compose.{label}={value}")
    ]
    try:
        return docker("ps", "--quiet", *filters, *options).split()
    except ToolError as error:
        raise NotRunning(f"Docker is not running or cannot be reached: {error}") from error


def fetch(docker: Docker, api: str, target: Path) -> None:
    """Have the running app write a copy of its database into a file here."""
    with target.open("wb") as file:
        docker("exec", api, "sh", "-c", SEND_COPY, stdout=file, timeout=TRANSFER_SECONDS)
        file.flush()
        os.fsync(file.fileno())


@contextmanager
def partial_file(folder: Path) -> Iterator[Path]:
    """A private file to rename once it is good; otherwise it goes away again."""
    handle, name = tempfile.mkstemp(dir=folder, prefix=".ataraxia-", suffix=".partial")
    os.close(handle)
    try:
        yield Path(name)
    finally:
        Path(name).unlink(missing_ok=True)


def make_copy(docker: Docker, project: str, folder: Path, now: datetime) -> tuple[Path, Contents]:
    """Bring a checked copy into the folder, which gains nothing if anything fails."""
    running = containers(docker, project, "api", "--filter", "status=running")
    if not running:
        raise NotRunning(f"Ataraxia is not running: Compose project {project} has no running API")
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    copy = folder / now.strftime(NAME)
    with partial_file(folder) as partial:
        fetch(docker, running[0], partial)
        contents = check(partial)
        os.replace(partial, copy)
    return copy, contents


def copies(folder: Path) -> Iterator[tuple[datetime, Path]]:
    """The copies in a folder, told from other files by their names."""
    for path in sorted(folder.iterdir()):
        for name in (NAME, KEPT_NAME):
            with suppress(ValueError):
                yield datetime.strptime(path.name, name).replace(tzinfo=timezone.utc), path


def remove(path: Path) -> str:
    """Remove a file if that is possible; say what happened."""
    try:
        path.unlink()
    except OSError as error:
        return f"Kept {path.name}: {error}"
    return f"Removed {path.name}"


def remove_old(folder: Path, new: Contents, before: datetime) -> Iterator[str]:
    """Remove copies made before that time unless they hold more; say what happened."""
    for made, path in copies(folder):
        if made >= before:
            continue
        try:
            old = check(path)
        except ToolError as error:
            yield f"Kept {path.name}: {error}"
            continue
        if old.lessons > new.lessons or old.events > new.events:
            yield f"Kept {path.name}: it holds more lessons or events than the new copy"
        else:
            yield remove(path)


def remove_leftovers(folder: Path, before: datetime) -> Iterator[str]:
    """Remove what runs that were killed before that time left; say what happened."""
    for partial in folder.glob(".ataraxia-*.partial"):
        with suppress(FileNotFoundError):
            if partial.stat().st_mtime < before.timestamp():
                yield remove(partial)


def between(low: int, high: int) -> Callable[[str], int]:
    """An argument type: a whole number within these limits."""

    def number(text: str) -> int:
        if not text.isdecimal() or not low <= int(text) <= high:
            raise argparse.ArgumentTypeError(f"{text!r} is not a whole number from {low} to {high}")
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
        type=between(1, 3650),
        default=30,
        metavar="DAYS",
        help="remove copies older than this (default: %(default)s)",
    )
    parser.add_argument(
        "--wait",
        type=between(0, 1440),
        default=0,
        metavar="MINUTES",
        help="how long to wait for Docker and the app to run (default: %(default)s)",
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
            if not isinstance(error, NotRunning) or clock() >= give_up:
                print(f"error: {error}", file=sys.stderr)
                return 1
            if not waiting:
                print(f"Waiting up to {options.wait} minutes: {error}", file=sys.stderr)
                waiting = True
            sleep(RETRY_SECONDS)
    print(copy, flush=True)
    print(contents, file=sys.stderr)
    now = clock()
    for line in (
        *remove_old(options.folder, contents, now - timedelta(days=options.keep_days)),
        # A younger one may belong to a run that is still going.
        *remove_leftovers(options.folder, now - timedelta(days=1)),
    ):
        print(line, file=sys.stderr)
    return 0


def run(tool: Callable[[], int]) -> NoReturn:
    """Run a tool and exit with its code; when stopped, leave through its `finally`s."""
    stops = (signal.SIGHUP, signal.SIGINT, signal.SIGTERM)

    def leave(number: int, _: object) -> None:
        # Once is enough: a second Ctrl-C must not cut the cleanup short.
        for stop in stops:
            signal.signal(stop, signal.SIG_IGN)
        sys.exit(128 + number)

    for stop in stops:
        signal.signal(stop, leave)
    sys.exit(tool())


if __name__ == "__main__":
    run(main)
