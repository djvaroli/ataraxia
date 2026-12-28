"""Notes on lessons and the owner's messages in them.

Each change runs in one transaction with its activity events. IDs come from the
client, so a request sent twice finds the stored rows and changes nothing.
"""

import sqlite3
from collections.abc import Sequence
from datetime import date, datetime

from ataraxia.adapters.sqlite import questions, rows
from ataraxia.adapters.sqlite.database import Database
from ataraxia.application.errors import ConflictError, NotFoundError
from ataraxia.application.models import DailyCap, NoteChange
from ataraxia.application.views import ListedNote, Note, NoteKind, NoteMessage
from ataraxia.domain.notes import NewMessage, Passage, searchable
from ataraxia.domain.subjects import SubjectId

Cursor = tuple[datetime, str]
"""Position after a note in latest-first order: its (updated_at, id)."""

_LISTED = """
    SELECT n.*, l.title AS lesson_title, l.subject FROM notes AS n
    JOIN lessons AS l ON l.id = n.lesson_id
"""
_HAS_MESSAGE = "EXISTS (SELECT 1 FROM note_messages AS m WHERE m.note_id = n.id{condition})"
_HAS_QUESTION = "EXISTS (SELECT 1 FROM note_questions AS q WHERE q.note_id = n.id{condition})"
_KINDS: dict[NoteKind, str] = {
    "highlight": "NOT " + _HAS_MESSAGE.format(condition=""),
    "note": _HAS_MESSAGE.format(
        condition=" AND m.id NOT IN (SELECT message_id FROM note_questions)"
    ),
    "question": _HAS_QUESTION.format(condition=""),
}
_MATCHES = " OR ".join(
    (
        "instr(searchable(n.quote), :query)",
        "instr(searchable(l.title), :query)",
        _HAS_MESSAGE.format(condition=" AND instr(searchable(m.text), :query)"),
        _HAS_QUESTION.format(
            condition=" AND (instr(searchable(q.answer), :query)"
            " OR instr(searchable(q.title), :query))"
        ),
    )
)


class NoteRepository:
    def __init__(self, database: Database) -> None:
        self._database = database

    # Reading

    def lesson_of(self, note_id: str) -> str | None:
        """The ID of the lesson a note is on."""
        with self._database.connect() as connection:
            row = connection.execute(
                "SELECT lesson_id FROM notes WHERE id = ?", (note_id,)
            ).fetchone()
        return None if row is None else str(row["lesson_id"])

    def get(self, note_id: str) -> Note | None:
        with self._database.connect() as connection:
            return _find(connection, note_id)

    def for_lesson(self, lesson_id: str) -> list[Note]:
        """A lesson's notes, oldest first."""
        with self._database.connect() as connection:
            found = connection.execute(
                "SELECT * FROM notes WHERE lesson_id = ? ORDER BY created_at, id", (lesson_id,)
            ).fetchall()
            messages = _messages(connection, [row["id"] for row in found])
        return [_note(row, messages) for row in found]

    def listed(self, note_id: str) -> ListedNote | None:
        with self._database.connect() as connection:
            row = connection.execute(f"{_LISTED} WHERE n.id = ?", (note_id,)).fetchone()
            return None if row is None else _listed(row, _messages(connection, [note_id]))

    def made_before(self, day: date) -> list[str]:
        """The IDs of the notes from the owner's days before `day`."""
        with self._database.connect() as connection:
            found = connection.execute(
                "SELECT id FROM notes WHERE local_date < ?", (day.isoformat(),)
            ).fetchall()
        return [str(row["id"]) for row in found]

    def all_notes(self) -> list[Note]:
        with self._database.connect() as connection:
            found = connection.execute("SELECT * FROM notes ORDER BY created_at, id").fetchall()
            messages = _messages(connection, None)
        return [_note(row, messages) for row in found]

    def page(
        self,
        *,
        kind: NoteKind | None,
        unread: bool,
        subject: SubjectId | None,
        query: str | None,
        after: Cursor | None,
        limit: int,
    ) -> list[ListedNote]:
        """Notes with their lesson, latest activity first; ties are broken by ID."""
        conditions: list[str] = []
        params: dict[str, str | int] = {"limit": limit}
        if kind is not None:
            conditions.append(_KINDS[kind])
        if unread:
            conditions.append(_HAS_QUESTION.format(condition=" AND q.unread"))
        if subject is not None:
            conditions.append("l.subject = :subject")
            params["subject"] = subject
        if query:
            conditions.append(f"({_MATCHES})")
            params["query"] = searchable(query)
        if after is not None:
            conditions.append("(n.updated_at, n.id) < (:updated_at, :id)")
            params |= {"updated_at": rows.timestamp(after[0]), "id": after[1]}
        where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        with self._database.connect() as connection:
            connection.create_function("searchable", 1, _searchable, deterministic=True)
            found = connection.execute(
                f"{_LISTED} {where} ORDER BY n.updated_at DESC, n.id DESC LIMIT :limit", params
            ).fetchall()
            messages = _messages(connection, [row["id"] for row in found])
        return [_listed(row, messages) for row in found]

    # Writing

    def put(
        self,
        change: NoteChange,
        passage: Passage | None,
        message: NewMessage | None,
        cap: DailyCap,
    ) -> Note:
        """Store a note on a passage or on the whole lesson, and its message if given.

        Raises `ConflictError` when the note's ID is used on another lesson or passage,
        and as `put_message` does.
        """
        with self._database.transaction() as connection:
            existing = _note_row(connection, change.note_id)
            if existing is None:
                _insert_note(connection, change, passage)
            elif existing["lesson_id"] != change.lesson_id or _passage(existing) != passage:
                raise ConflictError("This note is on another passage.")
            if message is not None:
                _put_message(connection, change, message, cap)
            return _one(connection, change.note_id)

    def put_message(self, change: NoteChange, message: NewMessage, cap: DailyCap) -> Note:
        """Add the owner's message, queueing it if it is a question, or change the text of
        a plain message the note already has.

        Raises `NotFoundError`, or `ConflictError` when the ID is used in another note,
        when a stored question would change, or when the note has an open question.
        """
        with self._database.transaction() as connection:
            if _note_row(connection, change.note_id) is None:
                raise NotFoundError("No such note.")
            _put_message(connection, change, message, cap)
            return _one(connection, change.note_id)

    def retry(self, change: NoteChange, message_id: str, cap: DailyCap) -> Note:
        """Queue a failed question again. Raises as `questions.retry` does."""
        with self._database.transaction() as connection:
            questions.retry(connection, change, message_id, cap)
            questions.touch(connection, change)
            return _one(connection, change.note_id)

    def mark_seen(self, note_id: str, through: datetime) -> Note:
        """Clear the unread mark of everything that arrived up to `through`, so an answer
        the owner has not been shown keeps it. Raises `NotFoundError`."""
        with self._database.transaction() as connection:
            connection.execute(
                "UPDATE note_questions SET unread = 0 WHERE note_id = ? AND finished_at <= ?",
                (note_id, rows.timestamp(through)),
            )
            return _one(connection, note_id)

    def delete_message(self, change: NoteChange, message_id: str) -> Note | None:
        """Remove a message, and with its last message a note about the lesson as a
        whole. Returns what is left; None once the note is gone."""
        with self._database.transaction() as connection:
            removed = connection.execute(
                "DELETE FROM note_messages WHERE id = ? AND note_id = ?",
                (message_id, change.note_id),
            ).rowcount
            if removed:
                questions.touch(connection, change)
            left = _find(connection, change.note_id)
            if left is not None and left.passage is None and not left.messages:
                _delete(connection, change)
                return None
            return left

    def delete(self, change: NoteChange) -> None:
        """Remove a note with its messages; nothing happens when it is already gone."""
        with self._database.transaction() as connection:
            _delete(connection, change)


def _searchable(text: str | None) -> str | None:
    return None if text is None else searchable(text)


def _insert_note(
    connection: sqlite3.Connection, change: NoteChange, passage: Passage | None
) -> None:
    stamp = rows.timestamp(change.now)
    connection.execute(
        """
        INSERT INTO notes (
            id, lesson_id, created_at, updated_at, local_date,
            quote, prefix, suffix, start, paragraph, paragraph_index
        ) VALUES (
            :id, :lesson_id, :now, :now, :local_date,
            :quote, :prefix, :suffix, :start, :paragraph, :paragraph_index
        )
        """,
        {
            "id": change.note_id,
            "lesson_id": change.lesson_id,
            "now": stamp,
            "local_date": change.local_date.isoformat(),
            **(dict.fromkeys(Passage.model_fields) if passage is None else passage.model_dump()),
        },
    )
    on = "lesson" if passage is None else "passage"
    rows.insert_event(connection, change.event("note.created", on=on))


def _put_message(
    connection: sqlite3.Connection, change: NoteChange, message: NewMessage, cap: DailyCap
) -> None:
    stamp = rows.timestamp(change.now)
    existing = connection.execute(
        """
        SELECT m.note_id, m.text, q.message_id IS NOT NULL AS asked FROM note_messages AS m
        LEFT JOIN note_questions AS q ON q.message_id = m.id
        WHERE m.id = ?
        """,
        (message.id,),
    ).fetchone()
    if existing is None:
        connection.execute(
            """
            INSERT INTO note_messages (id, note_id, position, text, created_at)
            SELECT ?, ?, coalesce(max(position), 0) + 1, ?, ?
            FROM note_messages WHERE note_id = ?
            """,
            (message.id, change.note_id, message.text, stamp, change.note_id),
        )
        if message.ask:
            questions.ask(connection, change, message.id, cap)
        else:
            rows.insert_event(connection, change.event("note.written", message_id=message.id))
    elif existing["note_id"] != change.note_id:
        raise ConflictError("This message belongs to another note.")
    elif bool(existing["asked"]) != message.ask:
        raise ConflictError("A message cannot become a question later, or stop being one.")
    elif existing["text"] == message.text:
        return
    elif message.ask:
        raise ConflictError("A question cannot be changed after it is asked.")
    else:
        connection.execute(
            "UPDATE note_messages SET text = ?, edited_at = ? WHERE id = ?",
            (message.text, stamp, message.id),
        )
    questions.touch(connection, change)


def _delete(connection: sqlite3.Connection, change: NoteChange) -> None:
    removed = connection.execute("DELETE FROM notes WHERE id = ?", (change.note_id,)).rowcount
    if removed:
        rows.insert_event(connection, change.event("note.deleted"))


def _note_row(connection: sqlite3.Connection, note_id: str) -> sqlite3.Row | None:
    row: sqlite3.Row | None = connection.execute(
        "SELECT * FROM notes WHERE id = ?", (note_id,)
    ).fetchone()
    return row


def _find(connection: sqlite3.Connection, note_id: str) -> Note | None:
    row = _note_row(connection, note_id)
    return None if row is None else _note(row, _messages(connection, [note_id]))


def _one(connection: sqlite3.Connection, note_id: str) -> Note:
    note = _find(connection, note_id)
    if note is None:
        raise NotFoundError("No such note.")
    return note


def _messages(
    connection: sqlite3.Connection, note_ids: Sequence[str] | None
) -> dict[str, list[NoteMessage]]:
    """Messages by note, in order; of every note when `note_ids` is None."""
    where = "" if note_ids is None else f"WHERE m.note_id IN ({rows.placeholders(note_ids)})"
    found = connection.execute(
        f"""
        SELECT m.id, m.note_id, m.text, m.created_at, m.edited_at,
            q.message_id IS NOT NULL AS asked, q.status, q.answer, q.title, q.unread,
            q.attempts, q.error_code, q.queued_at, q.next_attempt_at, q.started_at,
            q.finished_at, q.model, q.prompt_version
        FROM note_messages AS m LEFT JOIN note_questions AS q ON q.message_id = m.id
        {where} ORDER BY m.note_id, m.position
        """,
        tuple(note_ids or ()),
    ).fetchall()
    grouped: dict[str, list[NoteMessage]] = {}
    for row in found:
        grouped.setdefault(row["note_id"], []).append(_message(row))
    return grouped


def _message(row: sqlite3.Row) -> NoteMessage:
    return NoteMessage(
        id=row["id"],
        text=row["text"],
        created_at=rows.parse_timestamp(row["created_at"]),
        edited_at=rows.parse_optional_timestamp(row["edited_at"]),
        question=rows.note_question(row) if row["asked"] else None,
    )


def _note(row: sqlite3.Row, messages: dict[str, list[NoteMessage]]) -> Note:
    """A note with its messages. Its title and unread mark come from its questions, so
    they always go with the answers they belong to."""
    own = messages.get(row["id"], [])
    asked = [message.question for message in own if message.question is not None]
    return Note(
        id=row["id"],
        lesson_id=row["lesson_id"],
        title=next((question.title for question in asked if question.title is not None), None),
        passage=_passage(row),
        created_at=rows.parse_timestamp(row["created_at"]),
        updated_at=rows.parse_timestamp(row["updated_at"]),
        unread_at=max(
            (
                question.finished_at
                for question in asked
                if question.unread and question.finished_at
            ),
            default=None,
        ),
        local_date=date.fromisoformat(row["local_date"]),
        messages=own,
    )


def _listed(row: sqlite3.Row, messages: dict[str, list[NoteMessage]]) -> ListedNote:
    return ListedNote(
        **dict(_note(row, messages)),
        lesson_title=row["lesson_title"],
        subject=rows.subject_id(row["subject"]),
    )


def _passage(row: sqlite3.Row) -> Passage | None:
    if row["quote"] is None:
        return None
    return Passage(
        quote=row["quote"],
        prefix=row["prefix"],
        suffix=row["suffix"],
        start=row["start"],
        paragraph=row["paragraph"],
        paragraph_index=row["paragraph_index"],
    )
