"""The owner's highlights and notes: writing, finding, and deleting them."""

from ataraxia.adapters.sqlite.lessons import LessonRepository
from ataraxia.adapters.sqlite.notes import NoteRepository
from ataraxia.application.errors import NotFoundError
from ataraxia.application.library import decode_cursor, encode_cursor
from ataraxia.application.models import NoteChange
from ataraxia.application.settings import PreferencesService
from ataraxia.application.views import Note, NoteKind, NotePage
from ataraxia.domain.errors import InvalidInputError
from ataraxia.domain.notes import NewMessage, Passage
from ataraxia.domain.subjects import SubjectId


class NotesService:
    def __init__(
        self, notes: NoteRepository, lessons: LessonRepository, preferences: PreferencesService
    ) -> None:
        self._notes = notes
        self._lessons = lessons
        self._preferences = preferences

    # Finding

    def for_lesson(self, lesson_id: str) -> list[Note]:
        """A lesson's notes, oldest first. Raises `NotFoundError`."""
        self._subject(lesson_id)
        return self._notes.for_lesson(lesson_id)

    def page(
        self,
        *,
        kind: NoteKind | None = None,
        subject: SubjectId | None = None,
        query: str | None = None,
        cursor: str | None = None,
        limit: int = 20,
    ) -> NotePage:
        """Every lesson's notes, latest activity first. A `highlight` is only marked; a
        `note` has something the owner wrote. `query` matches passages, messages, and
        lesson titles, ignoring case, accents, and typographic punctuation."""
        found = self._notes.page(
            kind=kind,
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

    # Writing

    def put(
        self, lesson_id: str, note_id: str, passage: Passage | None, message: NewMessage | None
    ) -> Note:
        """Store a note on a passage or, without one, on the lesson as a whole.

        Sending the same note again changes nothing, except that its message takes the
        text now given. Raises `InvalidInputError` when there is neither a passage nor
        a message, `NotFoundError`, and `ConflictError` when an ID is used elsewhere.
        """
        if passage is None and message is None:
            raise InvalidInputError("message", "Mark a passage or write something.")
        return self._notes.put(self._change(note_id, lesson_id), passage, message)

    def put_message(self, note_id: str, message: NewMessage) -> Note:
        """Add a message, or change the text of one the note already has.

        Raises `NotFoundError`, and `ConflictError` when the ID is used in another note.
        """
        lesson_id = self._notes.lesson_of(note_id)
        if lesson_id is None:
            raise NotFoundError("No such note.")
        return self._notes.put_message(self._change(note_id, lesson_id), message)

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
