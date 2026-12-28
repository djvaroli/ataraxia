"""Highlights and notes: writing, finding, and deleting them, against temporary storage."""

from pathlib import Path

import pytest
from support import (
    World,
    all_text,
    count,
    event_types,
    make_world,
    message,
    new_id,
    passage,
    prepare_lesson,
)

from ataraxia.application.errors import ConflictError, NotFoundError
from ataraxia.application.views import NoteKind
from ataraxia.domain.errors import InvalidInputError
from ataraxia.domain.notes import NewMessage, searchable


@pytest.fixture
def world(tmp_path: Path) -> World:
    return make_world(tmp_path)


def note_events(world: World) -> list[str]:
    return [kind for kind in event_types(world) if kind.startswith("note.")]


def highlight(world: World, lesson_id: str, quote: str = "the marked words") -> str:
    note_id = new_id()
    world.api.notes.put(lesson_id, note_id, passage(quote), None)
    return note_id


def lesson_note(world: World, lesson_id: str, text: str) -> str:
    note_id = new_id()
    world.api.notes.put(lesson_id, note_id, None, message(text))
    return note_id


class TestWriting:
    def test_a_highlight_keeps_its_passage(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        marked = passage("the marked words")
        stored = world.api.notes.put(lesson_id, new_id(), marked, None)
        assert (stored.passage, stored.messages) == (marked, [])
        assert world.api.notes.for_lesson(lesson_id) == [stored]
        assert note_events(world) == ["note.created"]

    def test_a_note_can_start_with_a_message(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        stored = world.api.notes.put(lesson_id, new_id(), None, message("Reread this"))
        assert stored.passage is None
        assert [(m.text, m.edited_at) for m in stored.messages] == [("Reread this", None)]
        assert note_events(world) == ["note.created", "note.written"]

    def test_an_empty_note_is_refused(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        with pytest.raises(InvalidInputError):
            world.api.notes.put(lesson_id, new_id(), None, None)
        assert count(world, "notes") == 0

    def test_repeating_a_request_changes_nothing(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        note_id, first, second = new_id(), message("Once"), message("Twice")
        created = world.api.notes.put(lesson_id, note_id, passage("words"), first)
        world.clock.advance(minutes=1)
        assert world.api.notes.put(lesson_id, note_id, passage("words"), first) == created
        written = world.api.notes.put_message(note_id, second)
        world.clock.advance(minutes=1)
        assert world.api.notes.put_message(note_id, second) == written
        assert note_events(world) == ["note.created", "note.written", "note.written"]

    def test_a_message_sent_again_with_other_words_is_an_edit(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        note_id, first = new_id(), message("Frist")
        world.api.notes.put(lesson_id, note_id, passage("words"), first)
        world.api.notes.put_message(note_id, message("Second"))
        world.clock.advance(minutes=2)
        better = NewMessage(id=first.id, text="First")
        edited = world.api.notes.put_message(note_id, better)
        assert [m.text for m in edited.messages] == ["First", "Second"]
        assert [m.edited_at for m in edited.messages] == [world.clock.now(), None]
        assert edited.updated_at == world.clock.now()
        # The whole note can be sent again too, when the first reply was lost.
        longer = NewMessage(id=first.id, text="First, and more")
        resent = world.api.notes.put(lesson_id, note_id, passage("words"), longer)
        assert [m.text for m in resent.messages] == ["First, and more", "Second"]
        assert note_events(world) == ["note.created", "note.written", "note.written"]

    def test_ids_belong_to_one_place(self, world: World) -> None:
        first, second = prepare_lesson(world), prepare_lesson(world, "music")
        note_id, used = new_id(), message("Here")
        world.api.notes.put(first, note_id, passage("words"), used)
        with pytest.raises(ConflictError):
            world.api.notes.put(second, note_id, passage("words"), None)
        with pytest.raises(ConflictError):
            world.api.notes.put(first, note_id, passage("other words"), None)
        with pytest.raises(ConflictError):
            world.api.notes.put_message(highlight(world, first), used)
        with pytest.raises(ConflictError):
            world.api.notes.put(first, new_id(), passage("words"), used)
        assert count(world, "notes") == 2 and count(world, "note_messages") == 1

    def test_messages_stay_in_the_order_written(self, world: World) -> None:
        note_id = highlight(world, prepare_lesson(world))
        for number in range(6):  # The clock does not move, so times cannot order them.
            note = world.api.notes.put_message(note_id, message(f"Message {number}"))
        assert [m.text for m in note.messages] == [f"Message {number}" for number in range(6)]

    def test_unknown_lessons_and_notes(self, world: World) -> None:
        notes = world.api.notes
        with pytest.raises(NotFoundError):
            notes.for_lesson("missing")
        with pytest.raises(NotFoundError):
            notes.put("missing", new_id(), passage("words"), None)
        with pytest.raises(NotFoundError):
            notes.put_message("missing", message("Lost"))
        assert count(world, "activity_events") == 0


class TestDeleting:
    def test_a_highlight_outlives_its_messages(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        first, second = message("On second thought"), message("Kept")
        note = world.api.notes.put(lesson_id, new_id(), passage("words"), first)
        world.api.notes.put_message(note.id, second)
        left = world.api.notes.delete_message(note.id, first.id)
        assert left is not None and [m.id for m in left.messages] == [second.id]
        assert world.api.notes.delete_message(note.id, first.id) == left  # A repeat is harmless.
        emptied = world.api.notes.delete_message(note.id, second.id)
        assert emptied is not None and emptied.messages == []

    def test_a_note_on_the_lesson_goes_with_its_last_message(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        only = message("On second thought")
        note = world.api.notes.put(lesson_id, new_id(), None, only)
        assert world.api.notes.delete_message(note.id, only.id) is None
        assert world.api.notes.for_lesson(lesson_id) == []
        assert world.api.notes.delete_message(note.id, only.id) is None
        assert note_events(world) == ["note.created", "note.written", "note.deleted"]

    def test_a_deleted_note_leaves_none_of_its_text(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        note_id = new_id()
        world.api.notes.put(lesson_id, note_id, passage("zebra-quote"), message("zebra-one"))
        world.api.notes.put_message(note_id, message("zebra-two"))
        assert "zebra" in all_text(world)
        world.api.notes.delete(note_id)
        world.api.notes.delete(note_id)
        assert "zebra" not in all_text(world)
        assert world.api.notes.for_lesson(lesson_id) == []
        assert note_events(world) == [
            "note.created",
            "note.written",
            "note.written",
            "note.deleted",
        ]

    def test_the_activity_record_names_notes_without_quoting_them(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        first = message("zebra")
        note = world.api.notes.put(lesson_id, new_id(), passage("zebra"), first)
        world.api.notes.put_message(note.id, NewMessage(id=first.id, text="zebra again"))
        second = message("zebra")
        about = world.api.notes.put(lesson_id, new_id(), None, second)
        events = [
            event
            for event in world.api.activity.page(None, 100).items
            if event.type.startswith("note.")
        ]
        assert "zebra" not in str([event.model_dump() for event in events])
        assert {(event.lesson_id, event.subject) for event in events} == {(lesson_id, "art")}
        assert [event.data for event in events] == [
            {"note_id": note.id, "on": "passage"},
            {"note_id": note.id, "message_id": first.id},
            {"note_id": about.id, "on": "lesson"},
            {"note_id": about.id, "message_id": second.id},
        ]


class TestFinding:
    def ids(self, world: World, **filters: object) -> list[str]:
        return [item.id for item in world.api.notes.page(**filters).items]  # type: ignore[arg-type]

    def test_latest_activity_first_with_the_lesson(self, world: World) -> None:
        art, music = prepare_lesson(world), prepare_lesson(world, "music")
        first = highlight(world, art)
        world.clock.advance(minutes=1)
        second = highlight(world, music)
        assert self.ids(world) == [second, first]
        world.clock.advance(minutes=1)
        world.api.notes.put_message(first, message("Back again"))
        listed = world.api.notes.page().items
        assert [item.id for item in listed] == [first, second]
        lesson = world.api.library.get(art)
        assert (listed[0].lesson_title, listed[0].subject) == (lesson.title, "art")

    def test_filters(self, world: World) -> None:
        art, music = prepare_lesson(world), prepare_lesson(world, "music")
        marked = highlight(world, art)
        written = lesson_note(world, music, "A thought")
        kinds: dict[NoteKind, list[str]] = {"highlight": [marked], "note": [written]}
        for kind, expected in kinds.items():
            assert self.ids(world, kind=kind) == expected
        assert self.ids(world, subject="music") == [written]
        assert self.ids(world, subject="music", kind="highlight") == []

    def test_search_covers_passages_messages_and_lesson_titles(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        quoted = highlight(world, lesson_id, "Vermeer’s “View of Delft”")
        written = lesson_note(world, lesson_id, "Ask about Épicure, 100% sure")
        assert self.ids(world, query="vermeer's \"view") == [quoted]
        assert self.ids(world, query="EPICURE") == [written]
        assert self.ids(world, query="100%") == [written]
        assert self.ids(world, query="%") == [written]
        title = world.api.library.get(lesson_id).title
        assert set(self.ids(world, query=title.upper())) == {quoted, written}
        assert self.ids(world, query="nowhere") == []

    def test_paging_with_equal_times(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        ids = {highlight(world, lesson_id) for _ in range(5)}  # The clock does not move.
        seen: list[str] = []
        cursor = None
        while True:
            page = world.api.notes.page(cursor=cursor, limit=2)
            seen += [item.id for item in page.items]
            cursor = page.next_cursor
            if cursor is None:
                break
        assert len(seen) == 5 and set(seen) == ids
        with pytest.raises(InvalidInputError):
            world.api.notes.page(cursor="not-a-cursor")

    def test_the_export_has_every_note(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        world.api.notes.put(lesson_id, new_id(), passage("words"), message("Why"))
        lesson_note(world, lesson_id, "Overall")
        exported = world.api.export.export().notes
        assert sorted(exported, key=lambda note: note.id) == sorted(
            world.api.notes.for_lesson(lesson_id), key=lambda note: note.id
        )


class TestToday:
    def highlights(self, world: World, lesson_id: str, number: int) -> set[str]:
        ids = {f"note-{index}" for index in range(number)}
        for note_id in ids:
            world.api.notes.put(lesson_id, note_id, passage("words"), None)
        return ids

    def test_shows_the_same_earlier_note_all_day(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        made = self.highlights(world, lesson_id, 5)
        assert world.api.today.today().earlier_note is None  # Nothing is from before today.
        world.clock.advance(hours=24)
        chosen = world.api.today.today().earlier_note
        assert chosen is not None and chosen.id in made
        assert chosen.subject == "art"
        assert chosen.lesson_title == world.api.library.get(lesson_id).title
        world.clock.advance(minutes=30)
        lesson_note(world, lesson_id, "Written today")
        assert world.api.today.today().earlier_note == chosen

    def test_shows_every_note_sooner_or_later(self, world: World) -> None:
        made = self.highlights(world, prepare_lesson(world), 4)
        shown = set()
        for _ in range(40):
            world.clock.advance(hours=24)
            note = world.api.today.today().earlier_note
            shown.add(None if note is None else note.id)
        assert shown == made

    def test_takes_another_when_the_note_is_deleted(self, world: World) -> None:
        self.highlights(world, prepare_lesson(world), 2)
        world.clock.advance(hours=24)
        for left in (1, 0):
            note = world.api.today.today().earlier_note
            assert note is not None
            world.api.notes.delete(note.id)
            assert count(world, "notes") == left
        assert world.api.today.today().earlier_note is None


def test_searchable_folds_case_accents_and_typography() -> None:
    assert searchable("L’Étranger — “Été”…") == 'l\'etranger - "ete"...'
    assert searchable("STRASSE") == searchable("Straße")
    assert searchable("non\u2011linear, 3 \u2212 2, co\u2010op") == "non-linear, 3 - 2, co-op"


def test_searchable_reads_a_line_break_as_a_space() -> None:
    """A passage has one between two paragraphs, and a message where the owner put it."""
    assert searchable("The haze.\nThe  pines\n") == "the haze. the pines"
