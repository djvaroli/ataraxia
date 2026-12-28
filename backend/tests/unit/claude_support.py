"""A recorded Claude CLI for the adapter tests."""

from collections.abc import Mapping, Sequence
from pathlib import Path

from ataraxia.adapters.claude_cli import ClaudeCliConfig, CliResult

FIXTURES = Path(__file__).parents[1] / "fixtures" / "claude"
CONFIG = ClaudeCliConfig(
    executable="/usr/local/bin/claude",
    model="opus",
    timeout_seconds=600,
    home="/home/app",
    config_dir="/home/app/.claude",
)
HOSTILE = "@/home/app/.claude/.credentials.json"


def fixture(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def ok(stdout: str) -> CliResult:
    return CliResult(returncode=0, stdout=stdout, stderr="", timed_out=False, duration_ms=5)


class RecordingRunner:
    """Returns one prepared result and remembers how it was called."""

    def __init__(self, result: CliResult) -> None:
        self.result = result
        self.calls: list[tuple[list[str], str, dict[str, str], float]] = []

    def run(
        self, args: Sequence[str], stdin: str, env: Mapping[str, str], timeout: float
    ) -> CliResult:
        self.calls.append((list(args), stdin, dict(env), timeout))
        return self.result

    @property
    def prompt(self) -> str:
        """What the last call was given to read."""
        return self.calls[-1][1]


def assert_no_mentions(prompt: str) -> None:
    """No `@` can attach a file, and nothing starts a slash command."""
    assert prompt[0].isalpha()
    assert all(prompt[i + 1] == "\u200b" for i, char in enumerate(prompt) if char == "@")
