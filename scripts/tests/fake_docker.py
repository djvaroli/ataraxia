"""A stand-in for Docker with one Compose project, for the tests of the host tools."""

import os
import subprocess
from pathlib import Path
from typing import IO

from backup import ToolError


class FakeDocker:
    """A project with a running API container whose /data volume is a folder here.

    Commands "inside" the container run on this machine in that folder, so the tests
    exercise the real shell lines and the real `ataraxia` package. A Docker command that
    the tools are not known to use fails the test.
    """

    def __init__(self, data: Path, temporary: Path) -> None:
        self.data = data
        self.temporary = temporary  # the containers' /tmp
        self.running = {"api"}
        # Raised by the next commands, one each, before Docker "answers" again.
        self.outages: list[ToolError] = []
        # What the API container sends instead of the output of its command.
        self.sent: bytes | None = None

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
        if command == "ps":
            return self._ps(rest)
        if command == "exec":
            container, *inside = rest
            assert container == "api-container" and "api" in self.running, args
            if self.sent is not None:
                assert stdout is not None
                stdout.write(self.sent)
                return ""
            return self._run(inside, stdin, stdout)
        raise AssertionError(f"Unexpected Docker command: {args}")

    def _ps(self, options: list[str]) -> str:
        filters = {options[i + 1] for i, option in enumerate(options) if option == "--filter"}
        assert "label=com.docker.compose.project=ataraxia-test" in filters, options
        assert "label=com.docker.compose.oneoff=False" in filters, options
        return "".join(
            f"{service}-container\n"
            for service in ("api", "worker")
            if f"label=com.docker.compose.service={service}" in filters
            and (service in self.running or "status=running" not in filters)
        )

    def _run(self, command: list[str], stdin: IO[bytes] | None, stdout: IO[bytes] | None) -> str:
        done = subprocess.run(
            command,
            cwd=self.data,
            env={
                **os.environ,
                "ATARAXIA_DATABASE_PATH": str(self.data / "ataraxia.db"),
                "TMPDIR": str(self.temporary),
            },
            stdin=stdin or subprocess.DEVNULL,
            stdout=stdout or subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        if done.returncode != 0:
            raise ToolError(done.stderr.decode().strip().splitlines()[-1])
        return (done.stdout or b"").decode()
