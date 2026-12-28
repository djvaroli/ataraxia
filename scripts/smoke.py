"""Exercise the real stack in a unique disposable project and data volume."""

import argparse
import base64
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
PROJECT = f"ataraxia-smoke-{uuid4().hex[:12]}"
COMPOSE = [
    "docker",
    "compose",
    "--project-name",
    PROJECT,
    "-f",
    str(ROOT / "compose.yaml"),
]
# Local mode and the fake generator, so a lesson is prepared without Firebase or Claude.
ENV = {
    **os.environ,
    "ATARAXIA_HTTP_PORT": "0",
    "ATARAXIA_AUTH_MODE": "local",
    "ATARAXIA_GENERATOR": "fake",
}


def compose(*args: str) -> str:
    result = subprocess.run(
        COMPOSE + list(args), env=ENV, check=True, text=True, capture_output=True
    )
    return result.stdout.strip()


def request(
    base: str,
    path: str,
    *,
    method: str = "GET",
    body: object = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, str]:
    data = None if body is None else json.dumps(body).encode()
    sent = Request(base + path, data=data, method=method, headers=headers or {})
    if data is not None:
        sent.add_header("Content-Type", "application/json")
    try:
        with urlopen(sent, timeout=5) as response:
            return response.status, response.read().decode()
    except HTTPError as error:
        return error.code, error.read().decode()


def api(base: str, path: str, *, method: str = "GET", body: object = None) -> object:
    """Call the API with the Host a local browser sends; nginx passes it through."""
    host = "localhost:" + base.rsplit(":", 1)[1]
    code, text = request(base, path, method=method, body=body, headers={"Host": host})
    assert code in (200, 202), f"{method} {path} returned {code}: {text}"
    return json.loads(text)


def check_lesson_flow(base: str) -> str:
    """Request a lesson, wait for the worker to prepare it, and read it."""
    config = api(base, "/api/v1/client-config")
    assert config == {"auth_mode": "local", "firebase": None}, config
    job = api(base, "/api/v1/lessons/requests", method="POST", body={"kind": "surprise"})
    assert isinstance(job, dict) and job["status"] == "queued", job
    prepared: dict[str, object] = {}

    def ready() -> bool:
        current = api(base, f"/api/v1/jobs/{job['id']}")
        assert isinstance(current, dict) and current["status"] != "failed", current
        prepared.update(current)
        return bool(current["status"] == "succeeded")

    wait_for(ready, "the lesson to be prepared")
    lesson = api(base, f"/api/v1/lessons/{prepared['lesson_id']}")
    assert isinstance(lesson, dict) and lesson["body_markdown"].startswith("## "), lesson
    forged = request(base, "/api/v1/me", headers={"Host": "attacker.example"})
    assert forged[0] == 403, forged
    return str(lesson["id"])


def check_note_flow(base: str, lesson_id: str) -> None:
    """Mark a passage, ask about it, and wait for the worker's answer."""
    note = f"/api/v1/lessons/{lesson_id}/notes/{uuid4()}"
    passage = {
        "quote": "something concrete",
        "prefix": "Every good lesson starts with ",
        "suffix": ".",
        "start": 60,
        "paragraph": "Every good lesson starts with something concrete.",
        "paragraph_index": 1,
    }
    question = {"id": str(uuid4()), "text": "Why?", "ask": True}
    api(base, note, method="PUT", body={"passage": passage, "message": question})

    def answered() -> bool:
        state = stored_question(base, lesson_id)
        assert state["status"] != "failed", state
        return state["status"] == "answered"

    wait_for(answered, "the question to be answered")


def stored_question(base: str, lesson_id: str) -> dict[str, object]:
    notes = api(base, f"/api/v1/lessons/{lesson_id}/notes")
    assert isinstance(notes, list) and len(notes) == 1, notes
    question = notes[0]["messages"][0]["question"]
    assert isinstance(question, dict), notes
    return question


def host_tool(name: str, *args: str) -> str:
    """Run a tool that works on this stack from outside; return what it prints."""
    command = [sys.executable, str(ROOT / "scripts" / name), *args, "--project", PROJECT]
    return subprocess.run(command, check=True, text=True, stdout=subprocess.PIPE).stdout.strip()


def check_backup_and_restore(base: str, lesson_id: str) -> None:
    """Copy the database out, delete the note, and get it back with its answer."""
    notes = f"/api/v1/lessons/{lesson_id}/notes"
    host = {"Host": "localhost:" + base.rsplit(":", 1)[1]}
    with tempfile.TemporaryDirectory() as folder:
        copy = host_tool("backup.py", folder)
        [note] = json.loads(request(base, notes, headers=host)[1])
        gone = request(base, f"/api/v1/notes/{note['id']}", method="DELETE", headers=host)
        assert gone[0] == 204, gone
        host_tool("restore.py", copy, "--dry-run")
        assert api(base, notes) == [], "The dry run brought the note back"
        host_tool("restore.py", copy)
        wait_ready(base)
        assert stored_question(base, lesson_id)["answer_markdown"]
        assert len(list(Path(folder).glob("*-before-restore.db"))) == 1


def status(base: str, path: str) -> int:
    try:
        return request(base, path)[0]
    except (URLError, TimeoutError):
        return 0


def sql(statement: str) -> str:
    """Run SQL in the API container against the stack's own database volume."""
    return compose(
        "exec", "-T", "api", "python", "-m", "sqlite3", "/data/ataraxia.db", statement
    ).strip("()', \n")


def wait_for(check: Callable[[], bool], what: str) -> None:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(1)
    raise AssertionError(f"Timed out waiting for {what}")


IDLE_SOCKET_SECONDS = 35


def vite_socket_stays_open(base: str, seconds: float) -> bool:
    """Open Vite's development WebSocket through nginx; False if it closes while idle.

    Vite reloads the page whenever this socket drops, so an edge timeout shorter
    than a reader's pause makes pages reload on their own.
    """
    token = re.search(r'const wsToken = "([^"]+)"', request(base, "/@vite/client")[1])
    assert token, "Vite client has no WebSocket token"
    host, port = base.removeprefix("http://").rsplit(":", 1)
    key = base64.b64encode(os.urandom(16)).decode()
    handshake = (
        f"GET /?token={token.group(1)} HTTP/1.1\r\nHost: localhost:{port}\r\n"
        "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
        f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n"
    )
    with socket.create_connection((host, int(port)), timeout=5) as connection:
        connection.sendall(handshake.encode())
        assert connection.recv(4096).startswith(b"HTTP/1.1 101"), "WebSocket refused"
        deadline = time.monotonic() + seconds
        while (left := deadline - time.monotonic()) > 0:
            connection.settimeout(left)
            try:
                if not connection.recv(4096):
                    return False
            except TimeoutError:
                return True
    return True


def wait_ready(base: str) -> None:
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            if request(base, "/api/health/ready") == (200, '{"status":"ok"}'):
                return
        except (URLError, TimeoutError):
            pass
        time.sleep(1)
    raise AssertionError("Readiness did not recover")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dev", action="store_true", help="also use the development override")
    args = parser.parse_args()
    if args.dev:
        COMPOSE.extend(["-f", str(ROOT / "compose.dev.yaml")])
    print(f"Checking isolated project {PROJECT}", flush=True)
    try:
        subprocess.run(
            COMPOSE + ["up", "--build", "--detach", "--wait", "--wait-timeout", "120"],
            env=ENV,
            check=True,
        )
        base = "http://" + compose("port", "nginx", "80")
        assert "Ataraxia" in request(base, "/")[1]
        if args.dev:
            assert request(base, "/@vite/client")[0] == 200
            assert request(base, "/src/main.tsx")[0] == 200
            print("Vite development modules are served through nginx", flush=True)
            assert vite_socket_stays_open(base, IDLE_SOCKET_SECONDS), (
                "nginx closed Vite's idle WebSocket, which makes the page reload"
            )
            print(f"Vite's WebSocket stayed open for {IDLE_SOCKET_SECONDS}s idle", flush=True)
        assert request(base, "/api/health/live") == (200, '{"status":"ok"}')
        wait_ready(base)
        assert request(base, "/api/v1/missing")[0] == 404
        lesson_id = check_lesson_flow(base)
        print("Lesson prepared and read through nginx; forged Host refused", flush=True)
        check_note_flow(base, lesson_id)
        print("Question about a passage answered by the worker", flush=True)
        check_backup_and_restore(base, lesson_id)
        print("Deleted note restored from a copy, with its answer", flush=True)
        for service in ("frontend", "api", "worker"):
            container = compose("ps", "--quiet", service)
            ports = subprocess.check_output(
                [
                    "docker",
                    "inspect",
                    "--format",
                    "{{json .HostConfig.PortBindings}}",
                    container,
                ],
                text=True,
            )
            assert not json.loads(ports), f"Unexpected published ports: {service}"
        print("Routing and private ports passed", flush=True)

        # Only the worker carries the Claude CLI; the API never does.
        assert "Claude Code" in compose("exec", "-T", "worker", "claude", "--version")
        api_cli = subprocess.run(
            COMPOSE + ["exec", "-T", "api", "sh", "-c", "command -v claude"],
            env=ENV,
            capture_output=True,
            text=True,
        )
        assert api_cli.returncode != 0, "The API image must not contain the Claude CLI"
        print("Claude CLI present only in the worker", flush=True)

        assert sql("PRAGMA journal_mode") == "wal"
        wait_for(lambda: sql("SELECT COUNT(*) FROM worker_status") == "1", "worker heartbeat")
        sql("CREATE TABLE smoke_sentinel (value TEXT)")
        sql("INSERT INTO smoke_sentinel VALUES ('survives')")
        compose("up", "--detach", "--no-deps", "--force-recreate", "api", "worker")
        compose("up", "--detach", "--wait", "--wait-timeout", "60")
        wait_ready(base)
        assert sql("SELECT value FROM smoke_sentinel") == "survives"
        assert api(base, f"/api/v1/lessons/{lesson_id}")
        assert stored_question(base, lesson_id)["answer_markdown"]
        print("Database persistence across container recreation passed", flush=True)

        compose("up", "--detach", "--no-deps", "--force-recreate", "api", "frontend")
        wait_ready(base)
        # nginx re-resolves upstream addresses every few seconds.
        wait_for(lambda: status(base, "/") == 200, "frontend through nginx")
        print("nginx recovered after upstream recreation", flush=True)
    except BaseException:
        subprocess.run(COMPOSE + ["logs", "--no-color", "--tail", "60"], env=ENV, check=False)
        raise
    finally:
        subprocess.run(
            COMPOSE + ["down", "--volumes", "--remove-orphans", "--rmi", "local"],
            env=ENV,
            check=True,
        )


if __name__ == "__main__":
    main()
