"""The owner's highlights, notes, and questions: writing, finding, and deleting them.

Asking only queues a question; the worker answers it.
"""

from datetime import datetime

from ataraxia.adapters.sqlite.lessons import LessonRepository
from ataraxia.adapters.sqlite.notes import NoteRepository
from ataraxia.adapters.sqlite.questions import QuestionRepository
from ataraxia.adapters.sqlite.status import WorkerStatusRepository
from ataraxia.application.availability import worker_status
from ataraxia.application.errors import NotFoundError
from ataraxia.application.library import decode_cursor, encode_cursor
from ataraxia.application.models import DailyCap, NoteChange
from ataraxia.application.settings import PreferencesService
from ataraxia.application.views import Note, NoteKind, NotePage, NotesStatus
from ataraxia.domain.errors import InvalidInputError
from ataraxia.domain.notes import NewMessage, Passage
from ataraxia.domain.subjects import SubjectId


class NotesService:
    def __init__(
        self,
        notes: NoteRepository,
        questions: QuestionRepository,
        lessons: LessonRepository,
        status: WorkerStatusRepository,
        preferences: PreferencesService,
        questions_per_day: int,
    ) -> None:
        self._notes = notes
        self._questions = questions
        self._lessons = lessons
        self._status = status
        self._preferences = preferences
        self._questions_per_day = questions_per_day

    # Finding

    def for_lesson(self, lesson_id: str) -> list[Note]:
        """A lesson's notes, oldest first. Raises `NotFoundError`."""
        self._subject(lesson_id)
        return self._notes.for_lesson(lesson_id)

    def page(
        self,
        *,
        kind: NoteKind | None = None,
        unread: bool = False,
        subject: SubjectId | None = None,
        query: str | None = None,
        cursor: str | None = None,
        limit: int = 20,
    ) -> NotePage:
        """Every lesson's notes, latest activity first. A `highlight` is only marked, a
        `note` has something the owner wrote, and a `question` asked Claude; one note can
        be both of the last two. `query` matches passages, messages, answers, and titles,
        ignoring case, accents, and typographic punctuation."""
        found = self._notes.page(
            kind=kind,
            unread=unread,
            subject=subject,
            query=query.strip() if query else None,
            after=None if cursor is None else decode_cursor(cursor),
            limit=limit + 1,
        )
        items = found[:limit]
        more = len(found) > limit
        return NotePage(
            items=items,
            next_cursor=encode_cursor((items[-1].updated_at, items[-1].id)) if more else None,
        )

    def status(self) -> NotesStatus:
        """What has arrived, what is on its way, and whether the worker is there to answer."""
        unread, waiting = self._questions.counts()
        worker = worker_status(self._status, self._preferences.owner_time().now)
        return NotesStatus(unread=unread, waiting=waiting, worker=worker)

    # Writing

    def put(
        self, lesson_id: str, note_id: str, passage: Passage | None, message: NewMessage | None
    ) -> Note:
        """Store a note on a passage or, without one, on the lesson as a whole.

        Sending the same note again changes nothing, except that a plain message takes the
        text now given. Raises `InvalidInputError` when there is neither a passage nor a
        message, `NotFoundError`, and `ConflictError` when an ID is used elsewhere or as
        `put_message` does.
        """
        if passage is None and message is None:
            raise InvalidInputError("message", "Mark a passage or write something.")
        change = self._change(note_id, lesson_id)
        return self._notes.put(change, passage, message, self._cap(change))

    def put_message(self, note_id: str, message: NewMessage) -> Note:
        """Add a message or a question, or change the text of a plain message.

        A question over the daily limit is kept as failed. Raises `NotFoundError`, and
        `ConflictError` when the ID is used in another note, when a question would change,
        or when Claude has not answered the note's last question.
        """
        change = self._existing(note_id)
        return self._notes.put_message(change, message, self._cap(change))

    def retry(self, note_id: str, message_id: str) -> Note:
        """Ask a failed question again, with fresh attempts; every call still counts.

        Raises `NotFoundError`, `ConflictError` unless it failed and no other question in
        the note is open, or `LimitReachedError`.
        """
        change = self._existing(note_id)
        return self._notes.retry(change, message_id, self._cap(change))

    def mark_seen(self, note_id: str, through: datetime) -> Note:
        """Clear the unread mark of what arrived up to `through`: the `unread_at` the owner
        was shown. Something newer keeps its mark. Raises `NotFoundError`."""
        return self._notes.mark_seen(note_id, through)

    def delete_message(self, note_id: str, message_id: str) -> Note | None:
        """Remove a message and return what is left of its note: None once the note is
        gone, as when a note about the whole lesson loses its last message."""
        lesson_id = self._notes.lesson_of(note_id)
        if lesson_id is None:
            return None
        return self._notes.delete_message(self._change(note_id, lesson_id), message_id)

    def delete(self, note_id: str) -> None:
        """Remove a note and all its text; a note already gone is not an error."""
        lesson_id = self._notes.lesson_of(note_id)
        if lesson_id is not None:
            self._notes.delete(self._change(note_id, lesson_id))

    def _cap(self, change: NoteChange) -> DailyCap:
        return DailyCap(local_date=change.local_date, limit=self._questions_per_day)

    def _existing(self, note_id: str) -> NoteChange:
        lesson_id = self._notes.lesson_of(note_id)
        if lesson_id is None:
            raise NotFoundError("No such note.")
        return self._change(note_id, lesson_id)

    def _change(self, note_id: str, lesson_id: str) -> NoteChange:
        moment = self._preferences.owner_time()
        return NoteChange(
            note_id=note_id,
            lesson_id=lesson_id,
            subject=self._subject(lesson_id),
            now=moment.now,
            local_date=moment.today,
        )

    def _subject(self, lesson_id: str) -> SubjectId:
        subject = self._lessons.subject_of(lesson_id)
        if subject is None:
            raise NotFoundError("No such lesson.")
        return subject
