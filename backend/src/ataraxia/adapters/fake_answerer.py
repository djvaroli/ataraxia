"""A deterministic answerer for development, tests, and the smoke check.

It answers at once and repeats enough of the brief to show what Claude would have been
given, so notes can be tried end to end without Claude.
"""

from ataraxia.application.ports import GeneratedAnswer, GenerationUsage, QuestionBrief
from ataraxia.domain.questions import AnswerContent

PROMPT_VERSION = "fake-1"
MODEL = "fake"


class FakeAnswerer:
    """Implements `Answerer` without any external call."""

    def answer(self, brief: QuestionBrief) -> GeneratedAnswer:
        about = brief.lesson.title if brief.passage is None else brief.passage.quote
        paragraphs = [
            f"A sample answer, written without Claude, about “{_clip(about, 200)}”.",
            f"You asked: *{_clip(brief.question, 300)}*",
        ]
        if brief.earlier:
            paragraphs.append(f"Earlier messages in this note: {len(brief.earlier)}.")
        return GeneratedAnswer(
            content=AnswerContent(
                answer_markdown="\n\n".join(paragraphs), title=_clip(f"On {about}", 60)
            ),
            usage=GenerationUsage(model=MODEL, duration_ms=0, input_tokens=0, output_tokens=0),
            prompt_version=PROMPT_VERSION,
        )


def _clip(text: str, limit: int) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"
