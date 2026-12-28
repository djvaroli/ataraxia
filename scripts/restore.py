"""Put a copy of Ataraxia's database in place of the one the app uses.

Before anything stops, the copy is checked here, and the app's own code opens and
upgrades it in a throwaway container; --dry-run ends there. Then the API and the worker
stop, the copy takes the database's place, and both start again. The earlier database is
kept beside the copy as ataraxia-<UTC time>-before-restore.db, and this tool can put it
back in the same way. After an interruption the app runs again with one of the two; the
earlier one may then still be in its volume, in /data/backups.

The app's containers must exist, running or not. On a new computer, start the app first.

Exit codes: 0 the app uses the copy (after a dry run: it could), 1 failure (reason on
stderr), 2 usage error.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import secrets
import sys
import tempfile
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import IO

from backup import (
    KEPT_NAME,
    TRANSFER_SECONDS,
    Contents,
    Docker,
    ToolError,
    check,
    containers,
    fetch,
    partial_file,
    run,
    run_docker,
    utc_now,
)

HEALTHY_SECONDS = 90

# Copy in, upgraded copy out.
REHEARSE = """
import sys, tempfile
from pathlib import Path
from ataraxia.adapters.sqlite.database import Database
from ataraxia.adapters.sqlite.migrations import migrate

with tempfile.TemporaryDirectory() as folder:
    copy = Path(folder, "copy.db")
    copy.write_bytes(sys.stdin.buffer.read())
    try:
        migrate(Database(copy))
    except Exception as error:
        sys.exit(str(error))
    sys.stdout.buffer.write(copy.read_bytes())
"""

# Where the swap puts the earlier database, for as long as it is in the volume.
KEPT_INSIDE = "/data/backups"

# Copy in; $1 is its SHA-256 and $2 the name for the earlier database, printed if there was
# one. The database's name always leads to a whole file: the old one, then the new one.
SWAP = """
set -eu
cd /data
rm -f .ataraxia-*
new=$(mktemp .ataraxia-XXXXXX)
trap 'rm -f "$new"' EXIT
cat > "$new"
if ! echo "$1  $new" | sha256sum --check --status; then
  echo "The copy did not arrive whole" >&2
  exit 1
fi
mkdir -p backups
if [ -e ataraxia.db ]; then
  # Take in what the write-ahead log still holds. A damaged database stays as it is.
  python -m sqlite3 ataraxia.db "PRAGMA journal_mode = DELETE" > /dev/null 2>&1 || true
  cp ataraxia.db "backups/$2"
  echo "$2"
fi
# SQLite would apply a log that stayed behind to the new database.
for end in -wal -shm -journal; do
  [ ! -e "ataraxia.db$end" ] || mv "ataraxia.db$end" "backups/$2$end"
done
mv "$new" ataraxia.db
"""


@dataclass(frozen=True)
class App:
    """The containers of one Compose project."""

    docker: Docker
    api: str
    worker: str
    image: str

    def beside(
        self,
        *command: str,
        writable: bool = False,
        stdin: IO[bytes] | None = None,
        stdout: IO[bytes] | None = None,
    ) -> str:
        """Run a command in a throwaway container with the API's image, user, and volumes.

        It works while the API is stopped, and has no network and no privileges. Docker
        keeps no log of it, for that would be another copy of the database.
        """
        name = f"ataraxia-restore-{secrets.token_hex(6)}"
        isolation = (
            "--network none --log-driver none --user app"
            " --cap-drop ALL --security-opt no-new-privileges"
        )
        volumes = self.api if writable else f"{self.api}:ro"
        try:
            return self.docker(
                *("run", "--rm", "--interactive", "--name", name, *isolation.split()),
                *("--volumes-from", volumes, self.image, *command),
                stdin=stdin,
                stdout=stdout,
                timeout=TRANSFER_SECONDS,
            )
        except BaseException:
            # The container goes on when only Docker's command line was stopped, and must
            # not touch the volume once the app is running again.
            with suppress(ToolError):
                self.docker("rm", "--force", name)
            raise

    def contents(self) -> Contents:
        """What the running app holds."""
        with tempfile.TemporaryDirectory() as folder:
            copy = Path(folder, "copy.db")
            fetch(self.docker, self.api, copy)
            return check(copy)

    @contextmanager
    def stopped(self, container: str) -> Iterator[None]:
        """Stop a container for a while; it starts again whatever happens."""
        try:
            self.docker("stop", container)
            yield
        finally:
            try:
                self.start_again(container)
            except SystemExit:
                # Someone stopped the tool at this very moment. `run` lets that happen only
                # once, so this time the container does start.
                self.start_again(container)
                raise

    def start_again(self, container: str) -> None:
        # A stop that was interrupted goes on, and would take an early start with it.
        with suppress(ToolError):
            self.docker("stop", container)
        self.docker("start", container)

    def wait_until_healthy(self, container: str, sleep: Callable[[float], None]) -> None:
        for _ in range(HEALTHY_SECONDS):
            health = self.docker("inspect", "--format", "{{.State.Health.Status}}", container)
            if health.strip() == "healthy":
                return
            sleep(1)
        raise ToolError(
            f"The app did not become healthy in {HEALTHY_SECONDS} seconds: docker logs {container}"
        )


def find_app(docker: Docker, project: str) -> App:
    found = []
    for service in ("api", "worker"):
        ids = containers(docker, project, service, "--all")
        if len(ids) != 1:
            raise ToolError(f"Compose project {project} has {len(ids)} {service} containers, not 1")
        found += ids
    api, worker = found
    return App(docker, api, worker, docker("inspect", "--format", "{{.Image}}", api).strip())


def rehearse(app: App, copy: Path) -> Contents:
    """What the copy will hold once the app has opened and upgraded it."""
    with tempfile.TemporaryDirectory() as folder:
        upgraded = Path(folder, "upgraded.db")
        with copy.open("rb") as given, upgraded.open("wb") as result:
            try:
                app.beside("python", "-c", REHEARSE, stdin=given, stdout=result)
            except ToolError as error:
                raise ToolError(f"This version of the app cannot use the copy: {error}") from error
        return check(upgraded)


def swap(app: App, copy: Path, kept: str) -> bool:
    """Put the copy in the database's place; return whether there was one to keep."""
    digest = hashlib.sha256(copy.read_bytes()).hexdigest()
    with copy.open("rb") as given:
        printed = app.beside("sh", "-c", SWAP, "swap", digest, kept, stdin=given, writable=True)
    return printed.strip() == kept


def bring_out(app: App, kept: str, folder: Path) -> str:
    """Move the earlier database out of the volume into the folder; say where it is."""
    inside = f"{KEPT_INSIDE}/{kept}"
    try:
        with partial_file(folder) as partial:
            with partial.open("wb") as file:
                app.beside("cat", inside, stdout=file)
            check(partial)
            os.replace(partial, folder / kept)
        app.beside("rm", inside, writable=True)
    except (ToolError, OSError) as error:
        return f"The earlier database stays in the app's volume as {inside}: {error}"
    return f"The earlier database is kept as {folder / kept}"


def restore(app: App, copy: Path, kept: str, dry_run: bool, sleep: Callable[[float], None]) -> None:
    expected = rehearse(app, copy)
    try:
        print(f"The app holds:   {app.contents()}")
    except ToolError as error:
        print(f"The app holds:   unknown: {error}")
    print(f"The copy brings: {expected}")
    if dry_run:
        print("This was a dry run; nothing was changed.")
        return
    print(
        "Replacing the database. An earlier one goes first to the app's volume, as"
        f" {KEPT_INSIDE}/{kept}, and then beside the copy."
    )
    with app.stopped(app.worker):
        with app.stopped(app.api):
            if swap(app, copy, kept):
                print(bring_out(app, kept, copy.parent))
        app.wait_until_healthy(app.api, sleep)
        held = app.contents()
        fewer = [table for table, rows in expected.rows.items() if held.rows.get(table, 0) < rows]
        if fewer:
            raise ToolError(f"The app now holds fewer rows than the copy in {', '.join(fewer)}")
    app.wait_until_healthy(app.worker, sleep)
    print(f"The app now holds: {held}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("copy", type=Path, help="a file made by scripts/backup.py")
    parser.add_argument(
        "--project", required=True, help="Compose project to change; the owner's app is `ataraxia`"
    )
    parser.add_argument(
        "--dry-run", action="store_true", help="check the copy and compare, but change nothing"
    )
    return parser


def main(
    argv: Sequence[str] | None = None,
    *,
    docker: Docker = run_docker,
    clock: Callable[[], datetime] = utc_now,
    sleep: Callable[[float], None] = time.sleep,
) -> int:
    options = build_parser().parse_args(argv)
    try:
        check(options.copy)
        app = find_app(docker, options.project)
        restore(app, options.copy, clock().strftime(KEPT_NAME), options.dry_run, sleep)
    except (ToolError, OSError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    run(main)
