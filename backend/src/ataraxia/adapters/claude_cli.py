"""Calling Claude through the Claude Code CLI in print mode, on the owner's subscription.

The CLI runs with no tools, MCP servers, project settings, or session history; an
empty working directory; an explicit environment that never contains API keys (so
the subscription is always what pays); and a hard timeout that ends the whole
process group. The answer comes back as structured output validated against a
Pydantic model.

The CLI still expands `@path` mentions in the prompt into file contents, even with
tools disabled, and prompts carry owner text and stored lessons. Every `@` is
therefore sent with a zero-width space after it, and the space is removed from the
answer, so no prompt can make the worker read its own files (such as its login).
"""

import json
import os
import re
import signal
import subprocess
import tempfile
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol

from pydantic import BaseModel, ConfigDict, ValidationError

from ataraxia.application.ports import GenerationError, GenerationUsage, LoginStatus
from ataraxia.domain.jobs import JobErrorCode

JsonSchema = dict[str, object]

MAX_MESSAGE_CHARS = 300
SAFE_PATH = "/usr/local/bin:/usr/bin:/bin"
AT = "@"
INERT_AT = "@\u200b"  # "@" followed by a zero-width space: not a file mention


@dataclass(frozen=True)
class CliResult:
    returncode: int | None
    stdout: str
    stderr: str
    timed_out: bool
    duration_ms: int


class CliRunner(Protocol):
    def run(
        self, args: Sequence[str], stdin: str, env: Mapping[str, str], timeout: float
    ) -> CliResult:
        """Run a command with exactly `env`, feeding `stdin`; never raises on failure."""
        ...


class SubprocessCliRunner:
    """Runs the CLI in a fresh empty directory in its own process group.

    On timeout the group gets SIGTERM, then SIGKILL after `grace_seconds`.
    """

    def __init__(self, grace_seconds: float = 10) -> None:
        self._grace_seconds = grace_seconds

    def run(
        self, args: Sequence[str], stdin: str, env: Mapping[str, str], timeout: float
    ) -> CliResult:
        started = time.monotonic()
        with tempfile.TemporaryDirectory(prefix="ataraxia-claude-") as workdir:
            try:
                process = subprocess.Popen(
                    list(args),
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    cwd=workdir,
                    env=dict(env),
                    text=True,
                    start_new_session=True,
                )
            except OSError as error:
                return CliResult(None, "", str(error), False, _elapsed_ms(started))
            timed_out = False
            try:
                stdout, stderr = process.communicate(stdin, timeout=timeout)
            except subprocess.TimeoutExpired:
                timed_out = True
                stdout, stderr = _stop(process, self._grace_seconds)
        return CliResult(process.returncode, stdout, stderr, timed_out, _elapsed_ms(started))


def _stop(process: subprocess.Popen[str], grace_seconds: float) -> tuple[str, str]:
    """Ask the process group to stop, then kill it if it does not in time."""
    try:
        os.killpg(process.pid, signal.SIGTERM)
        return process.communicate(timeout=grace_seconds)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        return process.communicate()
    except ProcessLookupError:
        return process.communicate()


def _elapsed_ms(started: float) -> int:
    return int((time.monotonic() - started) * 1000)


@dataclass(frozen=True)
class ClaudeCliConfig:
    """Where the CLI is, what it runs, and how it authenticates. Without an `effort` the
    CLI uses the model's own default; `oauth_token` overrides the login."""

    executable: str
    model: str
    timeout_seconds: float
    home: str
    effort: str | None = None
    config_dir: str | None = None
    oauth_token: str | None = field(default=None, repr=False)


def ask_claude[Content: BaseModel](
    config: ClaudeCliConfig,
    runner: CliRunner,
    *,
    system_prompt: str,
    prompt: str,
    schema: JsonSchema,
    content: type[Content],
) -> tuple[Content, GenerationUsage]:
    """One call to Claude whose structured output must satisfy `schema` and `content`.

    Raises `GenerationError` with the code that decides whether to try again.
    """
    result = runner.run(
        command(config, system_prompt, schema),
        defuse_mentions(prompt),
        environment(config),
        config.timeout_seconds,
    )
    return parse_result(result, content)


class ClaudeCliLogin:
    """`LoginProbe` backed by `claude auth status`, which makes no model request."""

    def __init__(self, config: ClaudeCliConfig, runner: CliRunner) -> None:
        self._config = config
        self._runner = runner

    def status(self) -> LoginStatus | None:
        result = self._runner.run(
            [self._config.executable, "auth", "status"], "", environment(self._config), 30
        )
        if result.timed_out:
            return None
        try:
            payload = _AuthStatus.model_validate_json(result.stdout)
        except ValidationError:
            return None
        return LoginStatus(logged_in=payload.loggedIn, expires_at=payload.loginExpiresAt)


class _AuthStatus(BaseModel):
    model_config = ConfigDict(extra="ignore")

    loggedIn: bool  # the CLI's own camelCase names
    loginExpiresAt: datetime | None = None


def command(config: ClaudeCliConfig, system_prompt: str, schema: JsonSchema) -> list[str]:
    """The CLI arguments; flags verified against Claude Code 2.1.332."""
    return [
        config.executable,
        "--print",
        "--safe-mode",
        "--tools",
        "",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--max-turns",
        "3",
        "--model",
        config.model,
        *(() if config.effort is None else ("--effort", config.effort)),
        "--system-prompt",
        system_prompt,
        "--output-format",
        "json",
        "--json-schema",
        json.dumps(schema, separators=(",", ":")),
    ]


def environment(config: ClaudeCliConfig) -> dict[str, str]:
    """An explicit environment. Nothing is inherited, so API keys can never leak in."""
    env = {
        "PATH": SAFE_PATH,
        "HOME": config.home,
        "LANG": "C.UTF-8",
        "DISABLE_UPDATES": "1",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
    }
    if config.config_dir:
        env["CLAUDE_CONFIG_DIR"] = config.config_dir
    if config.oauth_token:
        env["CLAUDE_CODE_OAUTH_TOKEN"] = config.oauth_token
    return env


def output_schema(content: type[BaseModel]) -> JsonSchema:
    """A model's JSON schema with references inlined and the `title` keyword removed."""
    schema = content.model_json_schema()
    definitions = schema.pop("$defs", {})

    def inline(node: object, field_names: bool = False) -> object:
        # Inside a `properties` mapping the keys are field names (one is "title"),
        # not schema keywords, so they are all kept.
        if isinstance(node, dict):
            if "$ref" in node:
                return inline(definitions[str(node["$ref"]).rsplit("/", 1)[-1]])
            return {
                key: inline(value, field_names=key == "properties")
                for key, value in node.items()
                if field_names or key != "title"
            }
        if isinstance(node, list):
            return [inline(item) for item in node]
        return node

    inlined = inline(schema)
    if not isinstance(inlined, dict):
        raise TypeError(f"{content.__name__} has no object schema")
    return inlined


def defuse_mentions(prompt: str) -> str:
    """Make every `@` inert so the CLI cannot treat text as a file to attach."""
    return prompt.replace(AT, INERT_AT)


def _restore_mentions(value: object) -> object:
    """Undo `defuse_mentions` in the answer, in case the writer copied the space."""
    if isinstance(value, str):
        return value.replace(INERT_AT, AT)
    if isinstance(value, list):
        return [_restore_mentions(item) for item in value]
    if isinstance(value, dict):
        return {key: _restore_mentions(item) for key, item in value.items()}
    return value


class _CliPayload(BaseModel):
    """The fields of `claude -p --output-format json` this adapter relies on."""

    model_config = ConfigDict(extra="ignore")

    is_error: bool = False
    subtype: str | None = None
    result: str | None = None
    api_error_status: int | None = None
    structured_output: dict[str, object] | None = None
    duration_ms: int | None = None
    total_cost_usd: float | None = None
    credential_expires_at: datetime | None = None
    usage: dict[str, object] = {}
    modelUsage: dict[str, dict[str, object]] = {}  # the CLI's own camelCase name


_AUTH_TEXT = re.compile(
    r"not logged in|login expired|failed to authenticate|invalid authentication|/login"
)
_LIMIT_TEXT = re.compile(r"hit your .*limit|usage limit|limit reached|limit will reset")
_NO_VALID_OUTPUT = frozenset({"error_max_turns", "error_max_structured_output_retries"})


def parse_result[Content: BaseModel](
    result: CliResult, content: type[Content]
) -> tuple[Content, GenerationUsage]:
    """Turn a CLI run into validated content, or raise `GenerationError` with a code."""
    if result.timed_out:
        raise GenerationError("claude_timeout", "Claude did not finish within the time limit")
    try:
        payload = _CliPayload.model_validate(json.loads(result.stdout))
    except (json.JSONDecodeError, ValidationError):
        detail = _first_line(result.stderr) or f"exit status {result.returncode}"
        raise GenerationError("claude_error", f"The CLI returned no result ({detail})") from None
    if payload.is_error or result.returncode != 0:
        code = _classify(payload)
        answered = {"claude_auth": False, "claude_usage_limit": True, "invalid_output": True}.get(
            code
        )
        usage = _usage(payload, result.duration_ms, logged_in=answered)
        raise GenerationError(code, _first_line(payload.result or ""), usage)
    usage = _usage(payload, result.duration_ms, logged_in=True)
    if payload.structured_output is None:
        raise GenerationError(
            "invalid_output", f"No structured output ({payload.subtype or 'unknown'})", usage
        )
    try:
        return content.model_validate(_restore_mentions(payload.structured_output)), usage
    except ValidationError as error:
        fields = sorted({".".join(str(part) for part in e["loc"]) for e in error.errors()})
        raise GenerationError(
            "invalid_output", f"Output failed validation: {', '.join(fields)}", usage
        ) from None


def _classify(payload: _CliPayload) -> JobErrorCode:
    text = (payload.result or "").lower()
    if payload.api_error_status in (401, 403) or _AUTH_TEXT.search(text):
        return "claude_auth"
    if payload.api_error_status == 429 or _LIMIT_TEXT.search(text):
        return "claude_usage_limit"
    if payload.subtype in _NO_VALID_OUTPUT:
        # The writer kept producing output that failed the schema.
        return "invalid_output"
    return "claude_error"


def _usage(payload: _CliPayload, measured_ms: int, logged_in: bool | None) -> GenerationUsage:
    def count(key: str) -> int:
        value = payload.usage.get(key)
        return value if isinstance(value, int) else 0

    model = max(
        payload.modelUsage,
        key=lambda name: _int(payload.modelUsage[name].get("outputTokens")),
        default=None,
    )
    input_tokens = sum(
        count(key)
        for key in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")
    )
    return GenerationUsage(
        model=model,
        duration_ms=payload.duration_ms if payload.duration_ms is not None else measured_ms,
        input_tokens=input_tokens or None,
        output_tokens=count("output_tokens") or None,
        cost_usd=payload.total_cost_usd,
        login_expires_at=payload.credential_expires_at,
        logged_in=logged_in,
    )


def _int(value: object) -> int:
    return value if isinstance(value, int) else 0


def _first_line(text: str) -> str:
    line = next((line.strip() for line in text.splitlines() if line.strip()), "")
    return line[:MAX_MESSAGE_CHARS]
