"""The Claude CLI adapter: command, environment, result classification, and processes."""

import json
import stat
import sys
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

import pytest
from claude_support import (
    CONFIG,
    HOSTILE,
    RecordingRunner,
    assert_no_mentions,
    fixture,
    ok,
)
from pydantic import BaseModel

from ataraxia.adapters.claude_cli import (
    ClaudeCliConfig,
    ClaudeCliLogin,
    CliResult,
    SubprocessCliRunner,
    ask_claude,
    command,
    defuse_mentions,
    environment,
    output_schema,
    parse_result,
)
from ataraxia.application.ports import GenerationError
from ataraxia.domain.lessons import LessonContent


class Reply(BaseModel):
    title: str
    lines: list[str]


def test_command_disables_tools_customizations_and_persistence() -> None:
    args = command(CONFIG, "You write.", {"type": "object"})
    assert args[0] == "/usr/local/bin/claude"
    for flag in ("--print", "--safe-mode", "--strict-mcp-config", "--no-session-persistence"):
        assert flag in args
    assert args[args.index("--tools") + 1] == ""
    assert args[args.index("--output-format") + 1] == "json"
    assert args[args.index("--model") + 1] == "opus"
    assert args[args.index("--system-prompt") + 1] == "You write."
    assert args[args.index("--json-schema") + 1] == '{"type":"object"}'
    assert not any(arg.startswith("--dangerously") for arg in args)
    assert "--effort" not in args
    careful = command(replace(CONFIG, effort="high"), "You write.", {"type": "object"})
    assert careful[careful.index("--effort") + 1] == "high"


def test_environment_is_explicit_and_never_carries_api_keys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-should-not-leak")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "should-not-leak")
    env = environment(CONFIG)
    assert set(env) == {
        "PATH",
        "HOME",
        "LANG",
        "DISABLE_UPDATES",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
        "CLAUDE_CONFIG_DIR",
    }
    with_token = environment(
        ClaudeCliConfig("claude", "opus", 600, "/home/app", oauth_token="oat-token")
    )
    assert with_token["CLAUDE_CODE_OAUTH_TOKEN"] == "oat-token"
    empty_token = environment(ClaudeCliConfig("claude", "opus", 600, "/home/app", oauth_token=""))
    assert "CLAUDE_CODE_OAUTH_TOKEN" not in empty_token


def test_a_call_returns_the_checked_answer_and_what_it_used() -> None:
    payload = {
        "structured_output": {"title": "At", "lines": ["a@\u200bb", "c"]},
        "duration_ms": 1200,
        "usage": {"input_tokens": 10, "cache_read_input_tokens": 5, "output_tokens": 7},
        "modelUsage": {"claude-opus-5-5": {"outputTokens": 7}},
    }
    runner = RecordingRunner(ok(json.dumps(payload)))
    reply, usage = ask_claude(
        CONFIG,
        runner,
        system_prompt="You write.",
        prompt=f"Quote {HOSTILE} in full",
        schema=output_schema(Reply),
        content=Reply,
    )
    # The space that keeps `@` from attaching files is gone from the answer.
    assert reply == Reply(title="At", lines=["a@b", "c"])
    assert (usage.model, usage.duration_ms) == ("claude-opus-5-5", 1200)
    assert (usage.input_tokens, usage.output_tokens, usage.logged_in) == (15, 7, True)
    assert_no_mentions(runner.prompt)
    assert runner.calls[0][3] == CONFIG.timeout_seconds


def test_schemas_are_inlined_and_keep_fields_named_title() -> None:
    schema = output_schema(LessonContent)
    text = json.dumps(schema)
    assert "$defs" not in text and "$ref" not in text
    properties = schema["properties"]
    assert isinstance(properties, dict)
    assert "title" in properties and "title" in schema["required"]  # type: ignore[operator]
    go_deeper = json.dumps(properties["go_deeper"])
    assert '"title"' in go_deeper and '"description"' in go_deeper


@pytest.mark.parametrize(
    ("payload", "code"),
    [
        (fixture("not_logged_in.json"), "claude_auth"),
        (
            json.dumps({"is_error": True, "result": "Failed to authenticate", "usage": {}}),
            "claude_auth",
        ),
        (json.dumps({"is_error": True, "api_error_status": 401}), "claude_auth"),
        (
            json.dumps({"is_error": True, "result": "You've hit your session limit · resets 3pm"}),
            "claude_usage_limit",
        ),
        (
            json.dumps({"is_error": True, "result": "You've hit your weekly limit · resets Mon"}),
            "claude_usage_limit",
        ),
        (json.dumps({"is_error": True, "api_error_status": 429}), "claude_usage_limit"),
        (json.dumps({"is_error": True, "result": "API Error: 500 overloaded"}), "claude_error"),
        (json.dumps({"subtype": "error_max_turns", "is_error": True}), "invalid_output"),
        (json.dumps({"subtype": "success", "result": "I could not comply"}), "invalid_output"),
        (json.dumps({"structured_output": {"subject": "art"}}), "invalid_output"),
        ("not json at all", "claude_error"),
    ],
)
def test_failures_map_to_job_error_codes(payload: str, code: str) -> None:
    returncode = 1 if '"is_error": true' in payload.lower() else 0
    result = CliResult(returncode, payload, "", False, 5)
    with pytest.raises(GenerationError) as raised:
        parse_result(result, LessonContent)
    assert raised.value.code == code


def test_a_timeout_is_reported() -> None:
    with pytest.raises(GenerationError) as raised:
        parse_result(CliResult(None, "", "", True, 600_000), LessonContent)
    assert raised.value.code == "claude_timeout"


def test_calls_report_what_they_showed_about_the_login() -> None:
    _lesson, usage = parse_result(ok(fixture("success.json")), LessonContent)
    assert usage.logged_in is True
    expected = {
        fixture("not_logged_in.json"): False,
        json.dumps({"is_error": True, "result": "You've hit your session limit"}): True,
        json.dumps({"is_error": True, "result": "API Error: 500 overloaded"}): None,
    }
    for payload, logged_in in expected.items():
        with pytest.raises(GenerationError) as raised:
            parse_result(CliResult(1, payload, "", False, 5), LessonContent)
        assert raised.value.usage.logged_in is logged_in


def _script(tmp_path: Path, body: str) -> str:
    path = tmp_path / "fake-claude"
    path.write_text(f"#!{sys.executable}\n{body}", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return str(path)


def test_runner_uses_an_empty_directory_and_exactly_the_given_environment(
    tmp_path: Path,
) -> None:
    executable = _script(
        tmp_path,
        "import json, os, sys\n"
        "print(json.dumps({'cwd_files': os.listdir('.'), 'env': sorted(os.environ),"
        " 'stdin': sys.stdin.read()}))\n",
    )
    result = SubprocessCliRunner().run([executable], "the prompt", {"HOME": "/x"}, timeout=10)
    seen = json.loads(result.stdout)
    assert result.returncode == 0 and not result.timed_out
    assert seen["cwd_files"] == []
    assert seen["stdin"] == "the prompt"
    assert set(seen["env"]) <= {"HOME", "LC_CTYPE", "__CF_USER_TEXT_ENCODING"}


def test_runner_stops_the_process_group_on_timeout(tmp_path: Path) -> None:
    executable = _script(tmp_path, "import time\ntime.sleep(30)\n")
    result = SubprocessCliRunner().run([executable], "", {}, timeout=0.2)
    assert result.timed_out
    assert result.duration_ms < 10_000


def test_runner_kills_children_that_ignore_termination(tmp_path: Path) -> None:
    # A grandchild keeps the output pipe open and the child ignores SIGTERM: only
    # killing the whole process group ends the call.
    script = tmp_path / "stubborn.sh"
    script.write_text('#!/bin/sh\ntrap "" TERM\nsleep 30 &\nsleep 30\n', encoding="utf-8")
    script.chmod(script.stat().st_mode | stat.S_IXUSR)
    runner = SubprocessCliRunner(grace_seconds=0.2)
    result = runner.run([str(script)], "", {"PATH": "/usr/bin:/bin"}, timeout=0.2)
    assert result.timed_out
    assert result.duration_ms < 5_000


def test_runner_reports_a_missing_executable(tmp_path: Path) -> None:
    result = SubprocessCliRunner().run([str(tmp_path / "missing")], "", {}, timeout=1)
    assert result.returncode is None and result.stderr
    with pytest.raises(GenerationError) as raised:
        parse_result(result, LessonContent)
    assert raised.value.code == "claude_error"


def test_login_probe_reads_auth_status() -> None:
    signed_out = RecordingRunner(
        ok(json.dumps({"loggedIn": False, "authMethod": "none", "loginExpiresAt": None}))
    )
    status = ClaudeCliLogin(CONFIG, signed_out).status()
    assert status is not None and not status.logged_in
    assert signed_out.calls[0][0] == ["/usr/local/bin/claude", "auth", "status"]

    signed_in = RecordingRunner(
        CliResult(0, '{"loggedIn": true, "loginExpiresAt": "2026-12-22T20:14:18Z"}', "", False, 1)
    )
    status = ClaudeCliLogin(CONFIG, signed_in).status()
    assert status is not None and status.logged_in
    assert status.expires_at == datetime(2026, 12, 22, 20, 14, 18, tzinfo=UTC)

    assert ClaudeCliLogin(CONFIG, RecordingRunner(CliResult(1, "", "", True, 1))).status() is None
    assert ClaudeCliLogin(CONFIG, RecordingRunner(ok("garbage"))).status() is None


def test_mentions_are_defused_with_an_invisible_space() -> None:
    assert defuse_mentions("a@b") == "a@\u200bb"


def test_config_repr_hides_the_token() -> None:
    config = ClaudeCliConfig("claude", "opus", 600, "/home/app", oauth_token="oat-secret")
    assert "oat-secret" not in repr(config)
