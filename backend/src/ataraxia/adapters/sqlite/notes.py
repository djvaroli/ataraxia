"""Notes on lessons and the owner's messages in them.

Each change runs in one transaction with its activity events. IDs come from the
client, so a request sent twice finds the stored rows and changes nothing.
"""

import sqlite3
from collections.abc import Sequence
from datetime import date, datetime

from ataraxia.adapters.sqlite import rows
from ataraxia.adapters.sqlite.database import Database
from ataraxia.application.errors import ConflictError, NotFoundError
from ataraxia.application.models import NoteChange
from ataraxia.application.views import ListedNote, Note, NoteKind, NoteMessage
from ataraxia.domain.notes import NewMessage, Passage, searchable
from ataraxia.domain.subjects import SubjectId

Cursor = tuple[datetime, str]
"""Position after a note in latest-first order: its (updated_at, id)."""

_LISTED = """
    SELECT n.*, l.title AS lesson_title, l.subject FROM notes AS n
    JOIN lessons AS l ON l.id = n.lesson_id
"""
_HAS_MESSAGE = "EXISTS (SELECT 1 FROM note_messages AS m WHERE m.note_id = n.id {condition})"
_KINDS: dict[NoteKind, str] = {
    "highlight": "NOT " + _HAS_MESSAGE.format(condition=""),
    "note": _HAS_MESSAGE.format(condition=""),
}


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

    def for_lesson(self, lesson_id: str) -> list[Note]:
        """A lesson's notes, oldest first."""
        with self._database.connect() as connection:
            found = connection.execute(
                "SELECT * FROM notes WHERE lesson_id = ? ORDER BY created_at, id", (lesson_id,)
            ).fetchall()
            messages = _messages(connection, [row["id"] for row in found])
        return [_note(row, messages) for row in found]

    def all_notes(self) -> list[Note]:
        with self._database.connect() as connection:
            found = connection.execute("SELECT * FROM notes ORDER BY created_at, id").fetchall()
            messages = _messages(connection, None)
        return [_note(row, messages) for row in found]

    def page(
        self,
        *,
        kind: NoteKind | None,
        subject: SubjectId | None,
        query: str | None,
        after: Cursor | None,
        limit: int,
    ) -> list[ListedNote]:
        """Notes with their lesson, latest activity first; ties are broken by ID."""
        conditions: list[str] = []
        params: list[str | int] = []
        if kind is not None:
            conditions.append(_KINDS[kind])
        if subject is not None:
            conditions.append("l.subject = ?")
            params.append(subject)
        if query:
            in_message = _HAS_MESSAGE.format(condition="AND instr(searchable(m.text), ?)")
            conditions.append(
                f"(instr(searchable(n.quote), ?) OR instr(searchable(l.title), ?) OR {in_message})"
            )
            params.extend([searchable(query)] * 3)
        if after is not None:
            conditions.append("(n.updated_at < ? OR (n.updated_at = ? AND n.id < ?))")
            updated_at = rows.timestamp(after[0])
            params.extend([updated_at, updated_at, after[1]])
        where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        with self._database.connect() as connection:
            connection.create_function("searchable", 1, _searchable, deterministic=True)
            found = connection.execute(
                f"{_LISTED} {where} ORDER BY n.updated_at DESC, n.id DESC LIMIT ?",
                (*params, limit),
            ).fetchall()
            messages = _messages(connection, [row["id"] for row in found])
        return [
            ListedNote(
                **dict(_note(row, messages)),
                lesson_title=row["lesson_title"],
                subject=rows.subject_id(row["subject"]),
            )
            for row in found
        ]

    # Writing

    def put(self, change: NoteChange, passage: Passage | None, message: NewMessage | None) -> Note:
        """Store a note on a passage or on the whole lesson, and its message if given.

        Raises `ConflictError` when the note's ID is used on another lesson or passage,
        or the message's in another note.
        """
        with self._database.transaction() as connection:
            existing = _note_row(connection, change.note_id)
            if existing is None:
                _insert_note(connection, change, passage)
            elif existing["lesson_id"] != change.lesson_id or _passage(existing) != passage:
                raise ConflictError("This note is on another passage.")
            if message is not None:
                _put_message(connection, change, message)
            return _one(connection, change.note_id)

    def put_message(self, change: NoteChange, message: NewMessage) -> Note:
        """Add the owner's message, or change its text when the note already has it.

        Raises `NotFoundError`, or `ConflictError` when the ID is used in another note.
        """
        with self._database.transaction() as connection:
            if _note_row(connection, change.note_id) is None:
                raise NotFoundError("No such note.")
            _put_message(connection, change, message)
            return _one(connection, change.note_id)

    def delete_message(self, change: NoteChange, message_id: str) -> Note | None:
        """Remove a message, and with its last message a note about the lesson as a
        whole. Returns what is left; None once the note is gone."""
        with self._database.transaction() as connection:
            removed = connection.execute(
                "DELETE FROM note_messages WHERE id = ? AND note_id = ?",
                (message_id, change.note_id),
            ).rowcount
            if removed:
                _touch(connection, change)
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


def _put_message(connection: sqlite3.Connection, change: NoteChange, message: NewMessage) -> None:
    stamp = rows.timestamp(change.now)
    existing = connection.execute(
        "SELECT note_id, text FROM note_messages WHERE id = ?", (message.id,)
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
        rows.insert_event(connection, change.event("note.written", message_id=message.id))
    elif existing["note_id"] != change.note_id:
        raise ConflictError("This message belongs to another note.")
    elif existing["text"] == message.text:
        return
    else:
        connection.execute(
            "UPDATE note_messages SET text = ?, edited_at = ? WHERE id = ?",
            (message.text, stamp, message.id),
        )
    _touch(connection, change)


def _touch(connection: sqlite3.Connection, change: NoteChange) -> None:
    connection.execute(
        "UPDATE notes SET updated_at = ? WHERE id = ?",
        (rows.timestamp(change.now), change.note_id),
    )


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
    where = "" if note_ids is None else f"WHERE note_id IN ({rows.placeholders(note_ids)})"
    found = connection.execute(
        f"SELECT * FROM note_messages {where} ORDER BY note_id, position", tuple(note_ids or ())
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
    )


def _note(row: sqlite3.Row, messages: dict[str, list[NoteMessage]]) -> Note:
    return Note(
        id=row["id"],
        lesson_id=row["lesson_id"],
        passage=_passage(row),
        created_at=rows.parse_timestamp(row["created_at"]),
        updated_at=rows.parse_timestamp(row["updated_at"]),
        local_date=date.fromisoformat(row["local_date"]),
        messages=messages.get(row["id"], []),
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
