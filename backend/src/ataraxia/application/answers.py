"""Answering questions: recovery and one question at a time.

As with lessons, the call to Claude happens outside any transaction, and starting an
attempt and storing its result are one transaction each. Unlike a lesson, a question can
be deleted by the owner at any moment.
"""

import logging
from collections.abc import Sequence
from uuid import uuid4

from ataraxia.adapters.sqlite.lessons import LessonRepository
from ataraxia.adapters.sqlite.notes import NoteRepository
from ataraxia.adapters.sqlite.questions import QuestionRepository
from ataraxia.adapters.sqlite.status import WorkerStatusRepository
from ataraxia.application.models import DailyCap, PendingQuestion
from ataraxia.application.ports import (
    Answerer,
    Exchange,
    GeneratedAnswer,
    GenerationError,
    LessonText,
    QuestionBrief,
)
from ataraxia.application.settings import PreferencesService
from ataraxia.application.views import NoteMessage
from ataraxia.domain.jobs import after_failure

logger = logging.getLogger(__name__)

EARLIER_CHARS = 24_000
"""How much of a note goes to Claude with a question. The longest message and the longest
answer together are shorter, so the latest exchange always fits."""


class QuestionWorker:
    def __init__(
        self,
        questions: QuestionRepository,
        notes: NoteRepository,
        lessons: LessonRepository,
        status: WorkerStatusRepository,
        preferences: PreferencesService,
        answerer: Answerer,
        questions_per_day: int,
    ) -> None:
        self._questions = questions
        self._notes = notes
        self._lessons = lessons
        self._status = status
        self._preferences = preferences
        self._answerer = answerer
        self._questions_per_day = questions_per_day

    def recover(self) -> int:
        """Requeue or fail questions a previous worker left running; returns how many."""
        moment = self._preferences.owner_time()
        return self._questions.recover(moment.now, moment.today)

    def step(self) -> bool:
        """Attempt the oldest ready question. Returns False when there was none."""
        moment = self._preferences.owner_time()
        question = self._questions.next_ready(moment.now)
        if question is None:
            return False
        call_id = str(uuid4())
        cap = DailyCap(local_date=moment.today, limit=self._questions_per_day)
        change = question.change(moment.now, moment.today)
        if not self._questions.start(question, call_id, change, cap):
            logger.info("Question %s not asked: deleted, or daily limit", question.message_id)
            return True
        logger.info("Question %s attempt %d started", question.message_id, question.attempts + 1)
        try:
            answer = self._answer(question)
        except GenerationError as error:
            self._fail_attempt(question, call_id, error)
            return True
        finished = self._preferences.owner_time()
        stored = self._questions.publish(
            question, call_id, answer, question.change(finished.now, finished.today)
        )
        self._status.record_call(finished.now, None, answer.usage)
        outcome = "answered" if stored else "deleted before its answer arrived"
        logger.info("Question %s %s", question.message_id, outcome)
        return True

    def _answer(self, question: PendingQuestion) -> GeneratedAnswer:
        """Ask Claude. Raises only `GenerationError`: a question that cannot be handled
        must fail like any other, or it would hold up the ones behind it."""
        try:
            return self._answerer.answer(self._brief(question))
        except GenerationError:
            raise
        except Exception as error:
            # The type only: messages can contain what the owner wrote.
            logger.error("Answering failed unexpectedly: %s", type(error).__name__)
            raise GenerationError("claude_error", "Unexpected failure") from error

    def _fail_attempt(
        self, question: PendingQuestion, call_id: str, error: GenerationError
    ) -> None:
        moment = self._preferences.owner_time()
        attempts = question.attempts + 1
        self._questions.record_failure(
            question,
            call_id,
            error.code,
            error.usage,
            after_failure(error.code, attempts, question.queued_at, moment.now),
            question.change(moment.now, moment.today),
        )
        self._status.record_call(moment.now, error.code, error.usage)
        logger.info("Question %s attempt %d failed: %s", question.message_id, attempts, error.code)

    def _brief(self, question: PendingQuestion) -> QuestionBrief:
        """The lesson and this note up to the question. Raises `GenerationError` when the
        question was deleted a moment ago."""
        lesson = self._lessons.get(question.lesson_id)
        note = self._notes.get(question.note_id)
        messages = [] if note is None else note.messages
        position = next(
            (at for at, message in enumerate(messages) if message.id == question.message_id), None
        )
        if lesson is None or note is None or position is None:
            raise GenerationError("interrupted", "The question was deleted")
        return QuestionBrief(
            lesson=LessonText(
                title=lesson.title,
                subject=lesson.subject,
                body_markdown=lesson.body_markdown,
                key_ideas=lesson.key_ideas,
                glossary=lesson.glossary,
            ),
            passage=note.passage,
            earlier=_latest(messages[:position]),
            question=messages[position].text,
        )


def _latest(messages: Sequence[NoteMessage]) -> list[Exchange]:
    """The last messages with their answers, as many as fit in `EARLIER_CHARS`."""
    kept: list[Exchange] = []
    room = EARLIER_CHARS
    for message in reversed(messages):
        answer = None if message.question is None else message.question.answer_markdown
        room -= len(message.text) + len(answer or "")
        if room < 0:
            break
        kept.append(Exchange(text=message.text, answer=answer))
    return kept[::-1]
