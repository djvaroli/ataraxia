"""Answering questions with Claude: the lesson, the note so far, and the question."""

from collections.abc import Sequence
from importlib import resources

from ataraxia.adapters.claude_cli import ClaudeCliConfig, CliRunner, ask_claude, output_schema
from ataraxia.application.ports import Exchange, GeneratedAnswer, LessonText, QuestionBrief
from ataraxia.domain.notes import Passage
from ataraxia.domain.questions import AnswerContent
from ataraxia.domain.subjects import subject

PROMPT_VERSION = "answer-2026-12-27"
SYSTEM_PROMPT = resources.files("ataraxia.adapters.prompts").joinpath("answer_system.md")


class ClaudeCliAnswerer:
    """`Answerer` backed by `claude -p`."""

    def __init__(self, config: ClaudeCliConfig, runner: CliRunner) -> None:
        self._config = config
        self._runner = runner

    def answer(self, brief: QuestionBrief) -> GeneratedAnswer:
        content, usage = ask_claude(
            self._config,
            self._runner,
            system_prompt=SYSTEM_PROMPT.read_text(encoding="utf-8"),
            prompt=build_prompt(brief),
            schema=output_schema(AnswerContent),
            content=AnswerContent,
        )
        return GeneratedAnswer(content=content, usage=usage, prompt_version=PROMPT_VERSION)


def build_prompt(brief: QuestionBrief) -> str:
    """The user message. Every text is fenced, and the question comes last."""
    sections = [
        _lesson(brief.lesson),
        _place(brief.passage),
        _earlier(brief.earlier),
        "The reader's question:\n" + _fenced("question", brief.question),
    ]
    return "\n\n".join(section for section in sections if section) + "\n"


def _lesson(lesson: LessonText) -> str:
    parts = [
        f'The lesson, "{lesson.title}" ({subject(lesson.subject).label}):',
        _fenced("lesson", lesson.body_markdown),
        "Its key ideas:\n" + "\n".join(f"- {idea}" for idea in lesson.key_ideas),
    ]
    if lesson.glossary:
        entries = "\n".join(f"- {entry.term}: {entry.definition}" for entry in lesson.glossary)
        parts.append("Its glossary:\n" + entries)
    return "\n\n".join(parts)


def _place(passage: Passage | None) -> str:
    if passage is None:
        return "The reader's note is about the lesson as a whole."
    return (
        "The reader marked this passage:\n"
        + _fenced("passage", passage.quote)
        + "\n\nIt starts in this paragraph:\n"
        + _fenced("paragraph", passage.paragraph)
    )


def _earlier(exchanges: Sequence[Exchange]) -> str:
    """What the reader wrote in this note before the question, with your answers."""
    if not exchanges:
        return ""
    said: list[str] = []
    for exchange in exchanges:
        said.append(_fenced("reader", exchange.text))
        if exchange.answer is not None:
            said.append(_fenced("you", exchange.answer))
    return "Earlier in the same note:\n" + "\n".join(said)


def _fenced(tag: str, text: str) -> str:
    return f"<{tag}>\n{text}\n</{tag}>"
