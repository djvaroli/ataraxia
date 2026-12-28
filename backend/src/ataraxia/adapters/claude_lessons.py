"""Writing lessons with Claude: the brief as a prompt, and the lesson's schema."""

from collections.abc import Sequence
from importlib import resources

from ataraxia.adapters.claude_cli import (
    ClaudeCliConfig,
    CliRunner,
    JsonSchema,
    ask_claude,
    output_schema,
)
from ataraxia.application.ports import GeneratedLesson, GenerationError, LessonBrief
from ataraxia.domain.lessons import WORD_TARGETS, LessonContent
from ataraxia.domain.subjects import SUBJECT_IDS, SUBJECTS, subject

PROMPT_VERSION = "lesson-2026-11-24"
SYSTEM_PROMPT = resources.files("ataraxia.adapters.prompts").joinpath("lesson_system.md")


class ClaudeCliGenerator:
    """`LessonGenerator` backed by `claude -p`."""

    def __init__(self, config: ClaudeCliConfig, runner: CliRunner) -> None:
        self._config = config
        self._runner = runner

    def generate(self, brief: LessonBrief) -> GeneratedLesson:
        content, usage = ask_claude(
            self._config,
            self._runner,
            system_prompt=SYSTEM_PROMPT.read_text(encoding="utf-8"),
            prompt=build_prompt(brief),
            schema=lesson_schema(brief),
            content=LessonContent,
        )
        if brief.subject is not None and content.subject != brief.subject:
            raise GenerationError("invalid_output", "Output used a different subject", usage)
        return GeneratedLesson(content=content, usage=usage, prompt_version=PROMPT_VERSION)


def lesson_schema(brief: LessonBrief) -> JsonSchema:
    """`LessonContent`'s schema. A non-topic brief allows only its own subject, so the
    writer cannot drift."""
    schema = output_schema(LessonContent)
    properties = schema["properties"]
    assert isinstance(properties, dict)
    allowed = list(SUBJECT_IDS) if brief.subject is None else [brief.subject]
    properties["subject"] = {"type": "string", "enum": allowed}
    return schema


def build_prompt(brief: LessonBrief) -> str:
    """The user message: the brief as plain sections. Owner text is fenced as data."""
    low, high = WORD_TARGETS[brief.length]
    parts: list[str] = []
    if brief.parent is not None:
        parts.append(_follow_up_section(brief))
    elif brief.topic is not None:
        catalog = "\n".join(f"- {item.id}: {item.label} ({item.description})" for item in SUBJECTS)
        parts.append(
            "Write a lesson on the topic the reader asked for. Interpret the request "
            "generously; if it is broad, choose a specific, rewarding angle on it.\n\n"
            f"<reader_request>\n{brief.topic}\n</reader_request>\n\n"
            "Set `subject` to the best fit from this catalog and follow that subject's "
            f"usual approach:\n{catalog}"
        )
    else:
        assert brief.subject is not None
        parts.append(
            "Write today's lesson. Choose the topic yourself: something specific (one "
            "work, person, event, idea, place, or theme) rather than a survey, and "
            "something this reader is unlikely to have studied closely."
        )
    if brief.subject is not None:
        info = subject(brief.subject)
        parts.append(f"Subject: {info.label} ({info.description}).\nGuidance: {info.guidance}")
    parts.append(
        f"Length: {low:,}–{high:,} words in `body_markdown`. Today's date is "
        f"{brief.local_date.isoformat()}; use it only if a real anniversary fits naturally."
    )
    parts.extend(
        section
        for section in (
            _titles(
                "Recent lessons in this subject; do not repeat or closely overlap them:",
                brief.recent_titles_in_subject,
            ),
            _titles("Recent lessons in other subjects; vary from them:", brief.recent_titles),
            _titles(
                "Lessons the reader liked (taste hints, not topics to repeat):", brief.liked_titles
            ),
            _titles("Lessons the reader did not enjoy:", brief.disliked_titles),
        )
        if section
    )
    return "\n\n".join(parts) + "\n"


def _follow_up_section(brief: LessonBrief) -> str:
    parent = brief.parent
    assert parent is not None
    ideas = "\n".join(f"- {idea}" for idea in parent.key_ideas)
    if brief.direction is not None:
        ask = (
            "The reader chose to go deeper in this direction:\n"
            f"{brief.direction.title}: {brief.direction.description}"
        )
    else:
        ask = (
            "The reader asked this question after reading it:\n"
            f"<reader_question>\n{brief.question}\n</reader_question>"
        )
    return (
        "Write a follow-up to a lesson the reader has just finished. Continue the thread: "
        "build on what it established, add a short bridge at the start, and do not "
        "re-explain what it already covered.\n\n"
        f'The earlier lesson, "{parent.title}", key ideas:\n{ideas}\n\n'
        f"Its full text:\n<earlier_lesson>\n{parent.body_markdown}\n</earlier_lesson>\n\n"
        f"{ask}"
    )


def _titles(heading: str, titles: Sequence[str]) -> str:
    if not titles:
        return ""
    return heading + "\n" + "\n".join(f"- {title}" for title in titles)
