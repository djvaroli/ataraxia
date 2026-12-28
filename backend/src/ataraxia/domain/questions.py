"""Questions to Claude about a lesson: their states, what an answer is, and failures.

What follows a failed attempt is the same as for lessons; see `domain.jobs`.
"""

from typing import Annotated, Literal, get_args

from pydantic import BaseModel, ConfigDict, StringConstraints

from ataraxia.domain.jobs import ERROR_MESSAGES, JobErrorCode

QuestionStatus = Literal["queued", "running", "answered", "failed"]
QUESTION_STATUSES: tuple[QuestionStatus, ...] = get_args(QuestionStatus)

QUESTION_ERRORS: dict[JobErrorCode, str] = {
    "claude_auth": ERROR_MESSAGES["claude_auth"],
    "claude_usage_limit": (
        "Claude's usage limit was reached. The question is asked again every half hour for "
        "up to a day."
    ),
    "claude_timeout": "Claude took too long to answer.",
    "invalid_output": "Claude's answer came back incomplete or in the wrong form.",
    "claude_error": "Claude could not answer.",
    "daily_limit": "Today's limit for questions was reached. Ask again tomorrow.",
    "interrupted": "The worker stopped while Claude was answering.",
}


class AnswerContent(BaseModel):
    """What Claude must return for a question. The title comes last, once the answer it
    names is written."""

    model_config = ConfigDict(extra="forbid")

    answer_markdown: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=12_000)
    ]
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
