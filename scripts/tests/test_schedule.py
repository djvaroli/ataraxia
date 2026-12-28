"""The daily schedule for macOS: infra/local.ataraxia.backup.plist, run as launchd would."""

import plistlib
import shutil
import subprocess
import sys
from pathlib import Path

import backup
import pytest
from fakes import make_database, names

AGENT = Path(backup.__file__).parents[1] / "infra" / "local.ataraxia.backup.plist"


@pytest.fixture
def settings() -> dict[str, object]:
    return dict(plistlib.loads(AGENT.read_bytes()))


@pytest.fixture
def home(tmp_path: Path) -> Path:
    """A home folder in which the tool was installed as docs/deployment.md says."""
    library = tmp_path / "home" / "Library"
    (library / "Logs").mkdir(parents=True)
    (library / "Application Support" / "Ataraxia").mkdir(parents=True)
    shutil.copy(backup.__file__, library / "Application Support" / "Ataraxia")
    return tmp_path / "home"


def run(settings: dict[str, object], home: Path, **commands: str) -> tuple[int, str]:
    """Run the agent's program with stand-ins for these commands; return its code and log."""
    folder = home.parent / "bin"
    folder.mkdir()
    for name, line in commands.items():
        (folder / name).write_text(f"#!/bin/sh\n{line}\n")
        (folder / name).chmod(0o755)
    program = settings["ProgramArguments"]
    assert isinstance(program, list)
    done = subprocess.run(
        program, env={"HOME": str(home), "PATH": f"{folder}:/usr/bin:/bin"}, cwd="/"
    )
    return done.returncode, (home / "Library" / "Logs" / "ataraxia-backup.log").read_text()


def test_it_runs_once_a_day_and_at_login(settings: dict[str, object]) -> None:
    assert settings["Label"] == AGENT.stem
    # Unlike with StartInterval, a time that passed while the Mac slept counts at wake.
    assert settings["StartCalendarInterval"] == {"Hour": 12, "Minute": 0}
    assert settings["RunAtLoad"] is True


def test_it_makes_a_copy_with_the_installed_tool(
    settings: dict[str, object], home: Path, tmp_path: Path
) -> None:
    database = make_database(tmp_path / "volume", lessons=1)
    code, log = run(
        settings,
        home,
        python3=f'exec {sys.executable} "$@"',
        docker=f'if [ "$1" = ps ]; then echo api; else cat {database}; fi',
        osascript="echo shown",
    )
    folder = home / "Library" / "Application Support" / "Ataraxia" / "backups"
    [copy] = names(folder)
    assert f"{folder / copy}\n" in log and "Lessons 1," in log
    assert "shown" not in log
    assert code == 0


def test_a_failure_is_shown_on_the_screen(settings: dict[str, object], home: Path) -> None:
    code, log = run(
        settings, home, python3="echo the reason >&2; exit 1", osascript='echo "shown: $*"'
    )
    assert "the reason\n" in log
    assert "shown: -e display notification" in log
    assert code == 1
