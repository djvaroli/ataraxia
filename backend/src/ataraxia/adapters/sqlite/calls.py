"""Claude calls as they are counted: one row per call, inserted before the call is made.

Lessons and questions keep their calls in separate tables of the same shape, because
each has its own daily limit.
"""

import sqlite3
from datetime import date
from typing import Literal

from ataraxia.adapters.sqlite import rows
from ataraxia.application.ports import GenerationUsage
from ataraxia.domain.jobs import UNCOUNTED_OUTCOMES, JobErrorCode

CallTable = Literal["generation_calls", "answer_calls"]

_UNCOUNTED = tuple(sorted(UNCOUNTED_OUTCOMES))


def counted(connection: sqlite3.Connection, table: CallTable, local_date: date) -> int:
    """A day's calls that count toward its limit: not those refused for login or usage."""
    found = connection.execute(
        f"""
        SELECT count(*) FROM {table}
        WHERE local_date = ?
            AND (outcome IS NULL OR outcome NOT IN ({rows.placeholders(_UNCOUNTED)}))
        """,
        (local_date.isoformat(), *_UNCOUNTED),
    ).fetchone()
    return int(found[0])


def finish(
    connection: sqlite3.Connection,
    table: CallTable,
    call_id: str,
    outcome: JobErrorCode | Literal["succeeded"],
    usage: GenerationUsage,
    stamp: str,
) -> None:
    connection.execute(
        f"""
        UPDATE {table} SET finished_at = ?, outcome = ?, model = ?, duration_ms = ?,
            input_tokens = ?, output_tokens = ?, cost_usd = ?
        WHERE id = ?
        """,
        (
            stamp,
            outcome,
            usage.model,
            usage.duration_ms,
            usage.input_tokens,
            usage.output_tokens,
            usage.cost_usd,
            call_id,
        ),
    )


def interrupt(connection: sqlite3.Connection, table: CallTable, stamp: str) -> None:
    """Close the calls that a stopped worker left without an outcome."""
    connection.execute(
        f"UPDATE {table} SET outcome = 'interrupted', finished_at = ? WHERE outcome IS NULL",
        (stamp,),
    )
