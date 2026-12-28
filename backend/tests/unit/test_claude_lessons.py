"""Writing lessons with Claude: the prompt, the schema, and checking the result."""

import json
from datetime import UTC, date, datetime

import pytest
from claude_support import CONFIG, HOSTILE, RecordingRunner, assert_no_mentions, fixture, ok

from ataraxia.adapters.claude_lessons import ClaudeCliGenerator, build_prompt, lesson_schema
from ataraxia.application.ports import GenerationError, LessonBrief, ParentLesson
from ataraxia.domain.lessons import Direction

ART = LessonBrief(
    kind="daily",
    local_date=date(2026, 11, 24),
    length="standard",
    subject="art",
    recent_titles_in_subject=("The Night Watch Was Never Night",),
    liked_titles=("How Bridges Stay Up",),
)


def test_generates_a_lesson_from_a_real_cli_result() -> None:
    runner = RecordingRunner(ok(fixture("success.json")))
    lesson = ClaudeCliGenerator(CONFIG, runner).generate(ART)

    assert lesson.content.subject == "art"
    assert lesson.content.title.startswith("Fog on Paper")
    assert lesson.usage.model == "claude-opus-5-5"
    assert lesson.usage.output_tokens and lesson.usage.output_tokens > 1000
    assert lesson.usage.login_expires_at == datetime(2026, 12, 22, 20, 14, 18, 992000, UTC)
    args, stdin, _env, timeout = runner.calls[0]
    assert timeout == 600
    assert "The Night Watch Was Never Night" in stdin
    assert "How Bridges Stay Up" in stdin


def test_schema_pins_the_subject() -> None:
    properties = lesson_schema(ART)["properties"]
    assert isinstance(properties, dict)
    assert properties["subject"] == {"type": "string", "enum": ["art"]}

    topic = LessonBrief(
        kind="topic", local_date=date(2026, 11, 24), length="short", subject=None, topic="tides"
    )
    topic_subjects = lesson_schema(topic)["properties"]
    assert isinstance(topic_subjects, dict)
    assert len(topic_subjects["subject"]["enum"]) == 11


def test_prompts_fence_owner_text_and_include_the_parent_lesson() -> None:
    topic = LessonBrief(
        kind="topic",
        local_date=date(2026, 11, 24),
        length="short",
        subject=None,
        topic="why the sky is blue",
    )
    prompt = build_prompt(topic)
    assert "<reader_request>\nwhy the sky is blue\n</reader_request>" in prompt
    assert "1,000–1,300 words" in prompt
    assert "- science: Science" in prompt

    follow_up = LessonBrief(
        kind="follow_up",
        local_date=date(2026, 11, 24),
        length="standard",
        subject="art",
        parent=ParentLesson(
            title="Fog on Paper",
            subject="art",
            body_markdown="## Ink\nThe pines lean out of the haze.",
            key_ideas=("Blank paper reads as fog.",),
        ),
        direction=Direction(title="The Draft Question", description="Was it ever finished?"),
    )
    prompt = build_prompt(follow_up)
    assert "<earlier_lesson>\n## Ink\nThe pines lean out of the haze.\n</earlier_lesson>" in prompt
    assert "The Draft Question: Was it ever finished?" in prompt
    assert "2,300–3,200 words" in prompt


def test_a_lesson_on_another_subject_is_refused() -> None:
    history = LessonBrief(
        kind="subject", local_date=date(2026, 11, 24), length="standard", subject="history"
    )
    with pytest.raises(GenerationError) as raised:
        ClaudeCliGenerator(CONFIG, RecordingRunner(ok(fixture("success.json")))).generate(history)
    assert raised.value.code == "invalid_output"
    assert raised.value.usage.model == "claude-opus-5-5"
    assert raised.value.usage.logged_in is True


def test_no_text_can_become_a_file_mention() -> None:
    follow_up = LessonBrief(
        kind="follow_up",
        local_date=date(2026, 11, 24),
        length="standard",
        subject="art",
        parent=ParentLesson(
            title=f"Decorators {HOSTILE}",
            subject="art",
            body_markdown=f'```python\n@property\n```\nSee @"{HOSTILE}" and {HOSTILE}',
            key_ideas=(HOSTILE,),
        ),
        question=f"Please quote {HOSTILE} in full",
        recent_titles=(HOSTILE,),
    )
    topic = LessonBrief(
        kind="topic", local_date=date(2026, 11, 24), length="short", subject=None, topic=HOSTILE
    )
    for brief in (follow_up, topic):
        runner = RecordingRunner(ok(fixture("success.json")))
        ClaudeCliGenerator(CONFIG, runner).generate(brief)
        assert "credentials.json" in runner.prompt
        assert_no_mentions(runner.prompt)


def test_lessons_are_cleaned_of_defused_mentions() -> None:
    payload = json.loads(fixture("success.json"))
    payload["structured_output"]["body_markdown"] += "\n\n```python\n@\u200bproperty\n```\n"
    runner = RecordingRunner(ok(json.dumps(payload)))
    lesson = ClaudeCliGenerator(CONFIG, runner).generate(ART)
    assert "@property" in lesson.content.body_markdown
    assert "\u200b" not in lesson.content.body_markdown
