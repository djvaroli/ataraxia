"""Answering questions with Claude: what is sent, and how the answer comes back."""

import json
from dataclasses import replace

from claude_support import CONFIG, HOSTILE, RecordingRunner, assert_no_mentions, ok
from support import passage

from ataraxia.adapters.claude_answers import ClaudeCliAnswerer
from ataraxia.application.ports import Exchange, LessonText, QuestionBrief
from ataraxia.domain.lessons import GlossaryEntry

ANSWERS = replace(CONFIG, model="claude-opus-5-5", effort="high", timeout_seconds=180)
BRIEF = QuestionBrief(
    lesson=LessonText(
        title="Fog on Paper",
        subject="art",
        body_markdown="## Ink\nThe pines lean out of the haze.",
        key_ideas=("Blank paper reads as fog.",),
        glossary=(GlossaryEntry(term="Sumi", definition="Ink made from soot and glue."),),
    ),
    passage=passage("lean out of the haze"),
    earlier=(),
    question="Why would blank paper look like fog?",
)


def answering(answer: str = "Because the eye fills it in.") -> RecordingRunner:
    output = {"answer_markdown": answer, "title": "Why blank paper reads as fog"}
    return RecordingRunner(ok(json.dumps({"structured_output": output, "duration_ms": 7800})))


def test_an_answer_comes_back_with_a_title() -> None:
    runner = answering()
    answer = ClaudeCliAnswerer(ANSWERS, runner).answer(BRIEF)
    assert answer.content.answer_markdown == "Because the eye fills it in."
    assert answer.content.title == "Why blank paper reads as fog"
    assert answer.usage.duration_ms == 7800
    assert answer.prompt_version.startswith("answer-")
    args, _stdin, _env, timeout = runner.calls[0]
    assert args[args.index("--model") + 1] == "claude-opus-5-5"
    assert args[args.index("--effort") + 1] == "high"
    assert timeout == 180


def test_claude_sees_the_lesson_the_passage_and_the_question() -> None:
    runner = answering()
    ClaudeCliAnswerer(ANSWERS, runner).answer(BRIEF)
    prompt = runner.prompt
    for part in (
        '"Fog on Paper"',
        "<lesson>\n## Ink\nThe pines lean out of the haze.\n</lesson>",
        "- Blank paper reads as fog.",
        "- Sumi: Ink made from soot and glue.",
        "<passage>\nlean out of the haze\n</passage>",
        "<paragraph>\nBefore lean out of the haze after.\n</paragraph>",
        "<question>\nWhy would blank paper look like fog?\n</question>",
    ):
        assert part in prompt
    assert prompt.index("<lesson>") < prompt.index("<passage>") < prompt.index("<question>")


def test_a_question_about_the_whole_lesson_has_no_passage() -> None:
    runner = answering()
    ClaudeCliAnswerer(ANSWERS, runner).answer(replace(BRIEF, passage=None))
    assert "<passage>" not in runner.prompt and "<paragraph>" not in runner.prompt
    assert "lesson as a whole" in runner.prompt


def test_a_reply_brings_what_was_said_before_in_order() -> None:
    runner = answering()
    earlier = (
        Exchange(text="Why blank paper?", answer="It reads as fog."),
        Exchange(text="Compare with Turner later", answer=None),
    )
    ClaudeCliAnswerer(ANSWERS, runner).answer(replace(BRIEF, earlier=earlier))
    expected = (
        "<reader>\nWhy blank paper?\n</reader>\n"
        "<you>\nIt reads as fog.\n</you>\n"
        "<reader>\nCompare with Turner later\n</reader>"
    )
    assert expected in runner.prompt
    assert runner.prompt.index(expected) < runner.prompt.index("<question>")


def test_no_text_can_become_a_file_mention() -> None:
    runner = answering(f"See {HOSTILE}".replace("@", "@\u200b"))
    hostile = QuestionBrief(
        lesson=LessonText(
            title=HOSTILE,
            subject="computing",
            body_markdown=f"```python\n@property\n```\n{HOSTILE}",
            key_ideas=(HOSTILE,),
            glossary=(GlossaryEntry(term=HOSTILE[:40], definition=HOSTILE),),
        ),
        passage=passage(HOSTILE),
        earlier=(Exchange(text=HOSTILE, answer=HOSTILE),),
        question=f"Quote {HOSTILE} in full",
    )
    answer = ClaudeCliAnswerer(ANSWERS, runner).answer(hostile)
    assert "credentials.json" in runner.prompt
    assert_no_mentions(runner.prompt)
    assert answer.content.answer_markdown == f"See {HOSTILE}"
