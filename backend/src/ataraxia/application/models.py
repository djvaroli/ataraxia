"""Records passed between use cases and storage that the API never serves."""

from dataclasses import dataclass
from datetime import date, datetime

from pydantic import JsonValue

from ataraxia.domain.activity import EventType, NewEvent
from ataraxia.domain.jobs import JobKind
from ataraxia.domain.lessons import Direction, Illustration, LessonContent
from ataraxia.domain.subjects import SubjectId


@dataclass(frozen=True)
class NewJob:
    """A job to insert. A follow-up has `parent_lesson_id` and either a direction index
    (with its title as `request_text`) or the owner's question as `request_text`."""

    id: str
    kind: JobKind
    local_date: date
    created_at: datetime
    subject: SubjectId | None = None
    request_text: str | None = None
    parent_lesson_id: str | None = None
    direction_index: int | None = None


@dataclass(frozen=True)
class DailyCap:
    """The day the cap applies to and how many counted calls it allows."""

    local_date: date
    limit: int


@dataclass(frozen=True)
class Usage:
    """Today's counted calls and the jobs that have not finished yet."""

    used: int
    queued: int
    running: int


@dataclass(frozen=True)
class PendingJob:
    """A queued job the worker is about to attempt."""

    id: str
    kind: JobKind
    subject: SubjectId | None
    request_text: str | None
    parent_lesson_id: str | None
    direction_index: int | None
    attempts: int
    queued_at: datetime


@dataclass(frozen=True)
class ParentRecord:
    """What a follow-up needs from the lesson it continues."""

    id: str
    title: str
    subject: SubjectId
    body_markdown: str
    key_ideas: list[str]
    go_deeper: list[Direction]
    thread_root_id: str
    part: int


@dataclass(frozen=True)
class Publication:
    """A prepared lesson ready to store with its job's result."""

    lesson_id: str
    job: PendingJob
    call_id: str
    content: LessonContent
    illustrations: list[Illustration]
    local_date: date
    created_at: datetime
    model: str | None
    prompt_version: str
    parent: ParentRecord | None


@dataclass(frozen=True)
class SubjectTotals:
    """Per-subject counts over every stored lesson."""

    subject: SubjectId
    lessons: int
    finished: int
    saved: int
    read_seconds: int
    liked: int
    disliked: int
    last_finished_on: date | None


@dataclass(frozen=True)
class NoteChange:
    """Which note changes, on which lesson, and when."""

    note_id: str
    lesson_id: str
    subject: SubjectId
    now: datetime
    local_date: date

    def event(self, type: EventType, **data: JsonValue) -> NewEvent:
        """The record of the change, which names the note but never quotes it."""
        return NewEvent(
            type=type,
            occurred_at=self.now,
            local_date=self.local_date,
            lesson_id=self.lesson_id,
            subject=self.subject,
            data={"note_id": self.note_id, **data},
        )


@dataclass(frozen=True)
class PendingQuestion:
    """A question the worker is about to attempt or is answering."""

    message_id: str
    note_id: str
    lesson_id: str
    subject: SubjectId
    attempts: int
    queued_at: datetime

    def change(self, now: datetime, local_date: date) -> NoteChange:
        """A change to the question's note at `now`."""
        return NoteChange(
            note_id=self.note_id,
            lesson_id=self.lesson_id,
            subject=self.subject,
            now=now,
            local_date=local_date,
        )
