"""Notes on a lesson: the passage a note is attached to, its messages, and searching them."""

import unicodedata
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date
from hashlib import sha256
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

_PUNCTUATION = str.maketrans(
    {
        **dict.fromkeys("‘’", "'"),
        **dict.fromkeys("“”", '"'),
        # Hyphens, dashes, and the minus sign.
        **dict.fromkeys("\u2010\u2011\u2013\u2014\u2212", "-"),
    }
)


class Passage(BaseModel):
    """Where a note belongs in a lesson, by the words it was made on.

    The reader defines the text that `start` and `paragraph_index` count in and is the
    only one that interprets them; the quote, its surroundings, and the paragraph let
    it find the passage again after the lesson changes. See `docs/notes.md`.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    # The pattern refuses a quote that is only white space.
    quote: Annotated[str, StringConstraints(max_length=4000, pattern=r"\S")]
    prefix: Annotated[str, StringConstraints(max_length=40)]
    suffix: Annotated[str, StringConstraints(max_length=40)]
    start: Annotated[int, Field(ge=0, le=1_000_000)]
    paragraph: Annotated[str, StringConstraints(max_length=4000, pattern=r"\S")]
    paragraph_index: Annotated[int, Field(ge=0, le=100_000)]


@dataclass(frozen=True)
class NewMessage:
    """What the owner wrote, and whether it asks Claude. The client chooses the ID, so
    sending it again adds nothing."""

    id: str
    text: str
    ask: bool = False


def note_of_the_day(note_ids: Iterable[str], today: date) -> str | None:
    """One of the notes: the same one all day, and any of them on another day. Nothing
    has to be stored, because each day gives every note another hash and the smallest
    one wins."""
    return min(
        note_ids,
        key=lambda note_id: sha256(f"{today.isoformat()} {note_id}".encode()).digest(),
        default=None,
    )


def searchable(text: str) -> str:
    """`text` without case, accents, line breaks, or typographic punctuation, so that what
    the owner types on a keyboard finds what a lesson displays."""
    decomposed = unicodedata.normalize("NFKD", text.translate(_PUNCTUATION))
    letters = "".join(char for char in decomposed if not unicodedata.combining(char))
    return " ".join(letters.split()).casefold()
