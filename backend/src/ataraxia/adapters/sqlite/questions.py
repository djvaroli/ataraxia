"""Questions to Claude: the queue the worker answers from, and the calls made for them.

A question belongs to one of the owner's messages and goes with it, also while Claude is
answering. The worker therefore always checks that its question is still there. Rows in
`answer_calls` stay, so deleting a note never frees part of the daily limit.
"""

import sqlite3
from datetime import date, datetime

from ataraxia.adapters.sqlite import calls, rows
from ataraxia.adapters.sqlite.database import Database
from ataraxia.application.errors import ConflictError, LimitReachedError, NotFoundError
from ataraxia.application.models import DailyCap, NoteChange, PendingQuestion
from ataraxia.application.ports import GeneratedAnswer, GenerationUsage
from ataraxia.application.views import AnswerCall
from ataraxia.domain.jobs import MAX_ATTEMPTS, FailureDecision, JobErrorCode, Requeue

_PENDING = """
    SELECT q.*, n.lesson_id, l.subject FROM note_questions AS q
    JOIN notes AS n ON n.id = q.note_id
    JOIN lessons AS l ON l.id = n.lesson_id
"""


class QuestionRepository:
    def __init__(self, database: Database) -> None:
        self._database = database

    # Reading

    def counts(self) -> tuple[int, int]:
        """How many notes have something unread, and how many questions are open."""
        with self._database.connect() as connection:
            row = connection.execute(
                """
                SELECT count(DISTINCT CASE WHEN unread THEN note_id END) AS unread,
                    count(CASE WHEN status IN ('queued', 'running') THEN 1 END) AS waiting
                FROM note_questions
                """
            ).fetchone()
        return row["unread"], row["waiting"]

    def all_calls(self) -> list[AnswerCall]:
        with self._database.connect() as connection:
            found = connection.execute(
                "SELECT * FROM answer_calls ORDER BY started_at, id"
            ).fetchall()
        return [rows.answer_call(row) for row in found]

    # The worker

    def recover(self, now: datetime, local_date: date) -> int:
        """Return questions left running by a stopped worker to the queue, or fail them
        when no attempt remains. Calls without an outcome are marked interrupted."""
        stamp = rows.timestamp(now)
        with self._database.transaction() as connection:
            calls.interrupt(connection, "answer_calls", stamp)
            running = connection.execute(f"{_PENDING} WHERE q.status = 'running'").fetchall()
            for row in running:
                question = _pending(row)
                if question.attempts < MAX_ATTEMPTS:
                    _requeue(connection, question, "interrupted", stamp)
                else:
                    _fail(connection, question, "interrupted", question.change(now, local_date))
            return len(running)

    def next_ready(self, now: datetime) -> PendingQuestion | None:
        """The oldest queued question whose next attempt time has passed."""
        with self._database.connect() as connection:
            row = connection.execute(
                f"""
                {_PENDING} WHERE q.status = 'queued' AND q.next_attempt_at <= ?
                ORDER BY q.queued_at, q.message_id LIMIT 1
                """,
                (rows.timestamp(now),),
            ).fetchone()
        return None if row is None else _pending(row)

    def start(
        self, question: PendingQuestion, call_id: str, change: NoteChange, cap: DailyCap
    ) -> bool:
        """Begin an attempt: check the cap, mark the question running, record the call.

        Returns False without a call when the question has been deleted, and when today's
        counted calls have reached the cap, which fails the question.
        """
        stamp = rows.timestamp(change.now)
        with self._database.transaction() as connection:
            if calls.counted(connection, "answer_calls", cap.local_date) >= cap.limit:
                _fail(connection, question, "daily_limit", change)
                return False
            started = connection.execute(
                """
                UPDATE note_questions SET status = 'running', attempts = attempts + 1,
                    error_code = NULL, started_at = ?
                WHERE message_id = ? AND status = 'queued'
                """,
                (stamp, question.message_id),
            ).rowcount
            if not started:
                return False
            connection.execute(
                """
                INSERT INTO answer_calls (id, note_id, message_id, local_date, started_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    call_id,
                    question.note_id,
                    question.message_id,
                    cap.local_date.isoformat(),
                    stamp,
                ),
            )
            return True

    def publish(
        self, question: PendingQuestion, call_id: str, answer: GeneratedAnswer, change: NoteChange
    ) -> bool:
        """Store the answer, the unread mark, the call's usage, and `note.answered` in one
        transaction. Returns False when the question has been deleted meanwhile; then only
        the call is finished."""
        stamp = rows.timestamp(change.now)
        with self._database.transaction() as connection:
            calls.finish(connection, "answer_calls", call_id, "succeeded", answer.usage, stamp)
            stored = connection.execute(
                """
                UPDATE note_questions SET status = 'answered', answer = ?, title = ?,
                    model = ?, prompt_version = ?, error_code = NULL, next_attempt_at = NULL,
                    finished_at = ?, unread = 1
                WHERE message_id = ? AND status = 'running'
                """,
                (
                    answer.content.answer_markdown,
                    answer.content.title,
                    answer.usage.model,
                    answer.prompt_version,
                    stamp,
                    question.message_id,
                ),
            ).rowcount
            if not stored:
                return False
            touch(connection, change)
            rows.insert_event(
                connection,
                change.event(
                    "note.answered", message_id=question.message_id, model=answer.usage.model
                ),
            )
            return True

    def record_failure(
        self,
        question: PendingQuestion,
        call_id: str,
        code: JobErrorCode,
        usage: GenerationUsage,
        decision: FailureDecision,
        change: NoteChange,
    ) -> None:
        """Record the call's outcome and queue the question again or fail it."""
        with self._database.transaction() as connection:
            stamp = rows.timestamp(change.now)
            calls.finish(connection, "answer_calls", call_id, code, usage, stamp)
            if isinstance(decision, Requeue):
                next_attempt = rows.timestamp(decision.at)
                _requeue(connection, question, code, next_attempt, refund=decision.refund)
            else:
                _fail(connection, question, code, change)


# Asking, inside the transaction that stores the owner's message


def ask(connection: sqlite3.Connection, change: NoteChange, message_id: str, cap: DailyCap) -> None:
    """Make a message that was just stored a question.

    Over the daily cap it is stored as failed, so that the owner's words are kept and it
    can be asked again later. Raises `ConflictError` while the note has an open question.
    """
    _refuse_second(connection, change.note_id)
    stamp = rows.timestamp(change.now)
    connection.execute(
        """
        INSERT INTO note_questions (message_id, note_id, status, queued_at, next_attempt_at)
        VALUES (?, ?, 'queued', ?, ?)
        """,
        (message_id, change.note_id, stamp, stamp),
    )
    rows.insert_event(connection, change.event("note.asked", message_id=message_id))
    # The question itself is already among those waiting.
    if _spoken_for(connection, cap) > cap.limit:
        connection.execute(
            """
            UPDATE note_questions SET status = 'failed', error_code = 'daily_limit',
                next_attempt_at = NULL, finished_at = ?
            WHERE message_id = ?
            """,
            (stamp, message_id),
        )
        rows.insert_event(
            connection, change.event("note.failed", message_id=message_id, error_code="daily_limit")
        )


def retry(
    connection: sqlite3.Connection, change: NoteChange, message_id: str, cap: DailyCap
) -> None:
    """Queue a failed question again with fresh attempts.

    Raises `NotFoundError`, `ConflictError` unless it failed and the note has no other
    open question, or `LimitReachedError`.
    """
    row = connection.execute(
        "SELECT status FROM note_questions WHERE message_id = ? AND note_id = ?",
        (message_id, change.note_id),
    ).fetchone()
    if row is None:
        raise NotFoundError("No such question.")
    if row["status"] != "failed":
        raise ConflictError("Only a question that failed can be asked again.")
    _refuse_second(connection, change.note_id)
    if _spoken_for(connection, cap) >= cap.limit:
        raise LimitReachedError(
            "daily_limit", f"Today's limit of {cap.limit} questions is reached. Try tomorrow."
        )
    stamp = rows.timestamp(change.now)
    connection.execute(
        """
        UPDATE note_questions SET status = 'queued', attempts = 0, error_code = NULL,
            queued_at = ?, next_attempt_at = ?, started_at = NULL, finished_at = NULL,
            unread = 0
        WHERE message_id = ?
        """,
        (stamp, stamp, message_id),
    )
    rows.insert_event(connection, change.event("note.asked", message_id=message_id, retry=True))


def touch(connection: sqlite3.Connection, change: NoteChange) -> None:
    """Move a note to the top of the latest-activity order."""
    connection.execute(
        "UPDATE notes SET updated_at = ? WHERE id = ?",
        (rows.timestamp(change.now), change.note_id),
    )


def _refuse_second(connection: sqlite3.Connection, note_id: str) -> None:
    open_question = connection.execute(
        "SELECT 1 FROM note_questions WHERE note_id = ? AND status IN ('queued', 'running')",
        (note_id,),
    ).fetchone()
    if open_question is not None:
        raise ConflictError("Claude has not answered the last question in this note yet.")


def _spoken_for(connection: sqlite3.Connection, cap: DailyCap) -> int:
    """Today's calls plus one for each question still waiting for its first or next call.
    A running question's call is already counted."""
    queued = connection.execute(
        "SELECT count(*) FROM note_questions WHERE status = 'queued'"
    ).fetchone()[0]
    return calls.counted(connection, "answer_calls", cap.local_date) + int(queued)


def _requeue(
    connection: sqlite3.Connection,
    question: PendingQuestion,
    code: JobErrorCode,
    next_attempt: str,
    *,
    refund: bool = False,
) -> None:
    connection.execute(
        """
        UPDATE note_questions SET status = 'queued', error_code = ?, next_attempt_at = ?,
            attempts = attempts - ?
        WHERE message_id = ? AND status = 'running'
        """,
        (code, next_attempt, int(refund), question.message_id),
    )


def _fail(
    connection: sqlite3.Connection,
    question: PendingQuestion,
    code: JobErrorCode,
    change: NoteChange,
) -> None:
    """Fail an open question for good and mark its note unread; nothing happens when the
    question has been deleted."""
    failed = connection.execute(
        """
        UPDATE note_questions SET status = 'failed', error_code = ?, next_attempt_at = NULL,
            finished_at = ?, unread = 1
        WHERE message_id = ? AND status IN ('queued', 'running')
        """,
        (code, rows.timestamp(change.now), question.message_id),
    ).rowcount
    if failed:
        touch(connection, change)
        rows.insert_event(
            connection,
            change.event("note.failed", message_id=question.message_id, error_code=code),
        )


def _pending(row: sqlite3.Row) -> PendingQuestion:
    return PendingQuestion(
        message_id=row["message_id"],
        note_id=row["note_id"],
        lesson_id=row["lesson_id"],
        subject=rows.subject_id(row["subject"]),
        attempts=row["attempts"],
        queued_at=rows.parse_timestamp(row["queued_at"]),
    )
