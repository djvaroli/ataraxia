"""Questions to Claude: asking, the worker's queue, limits, and unread answers."""

from dataclasses import replace
from datetime import timedelta
from pathlib import Path

import pytest
from support import (
    World,
    all_text,
    event_types,
    make_world,
    message,
    new_id,
    passage,
    prepare_lesson,
    question,
)

from ataraxia.application.errors import ConflictError, LimitReachedError, NotFoundError
from ataraxia.application.ports import Exchange, GenerationError, GenerationUsage
from ataraxia.application.views import Note, NoteQuestion
from ataraxia.domain.notes import NewMessage


@pytest.fixture
def world(tmp_path: Path) -> World:
    return make_world(tmp_path)


def ask(world: World, lesson_id: str, text: str = "Why?", quote: str = "words") -> Note:
    """Ask in a new note, a second after whatever happened before."""
    world.clock.advance(seconds=1)
    return world.api.notes.put(lesson_id, new_id(), passage(quote), question(text))


def ask_and_answer(world: World, lesson_id: str, text: str = "Why?") -> Note:
    note = ask(world, lesson_id, text)
    assert world.questions.step()
    return stored(world, note)


def stored(world: World, note: Note) -> Note:
    return next(item for item in world.api.notes.for_lesson(note.lesson_id) if item.id == note.id)


def only(note: Note) -> NoteQuestion:
    """The question in a note's last message."""
    found = note.messages[-1].question
    assert found is not None
    return found


def note_events(world: World) -> list[str]:
    return [kind for kind in event_types(world) if kind.startswith("note.")]


def calls(world: World) -> list[str | None]:
    return [call.outcome for call in world.api.export.export().answer_calls]


class TestAsking:
    def test_a_question_waits_for_its_answer(self, world: World) -> None:
        note = ask(world, prepare_lesson(world))
        waiting = only(note)
        assert (waiting.status, waiting.answer_markdown, waiting.attempts) == ("queued", None, 0)
        assert (note.title, note.unread_at) == (None, None)
        assert note_events(world) == ["note.created", "note.asked"]

    def test_a_plain_message_is_not_a_question(self, world: World) -> None:
        note = world.api.notes.put(prepare_lesson(world), new_id(), None, message("Reread"))
        assert note.messages[0].question is None
        assert not world.questions.step()

    def test_repeating_a_question_changes_nothing(self, tmp_path: Path) -> None:
        world = make_world(tmp_path, max_questions_per_day=1)
        lesson_id, note_id, first = prepare_lesson(world), new_id(), question("Why?")
        asked = world.api.notes.put(lesson_id, note_id, passage("words"), first)
        # Neither the open question nor the used-up limit refuses the same question.
        assert world.api.notes.put_message(note_id, first) == asked
        world.questions.step()
        answered = stored(world, asked)
        assert world.api.notes.put(lesson_id, note_id, passage("words"), first) == answered
        assert note_events(world) == ["note.created", "note.asked", "note.answered"]

    def test_a_note_has_one_open_question(self, world: World) -> None:
        note = ask(world, prepare_lesson(world))
        with pytest.raises(ConflictError):
            world.api.notes.put_message(note.id, question("And how?"))
        world.api.notes.put_message(note.id, message("Meanwhile"))
        world.questions.step()
        replied = world.api.notes.put_message(note.id, question("And how?"))
        assert [m.text for m in replied.messages] == ["Why?", "Meanwhile", "And how?"]
        # Another note can ask at the same time.
        assert only(ask(world, note.lesson_id)).status == "queued"

    def test_a_question_keeps_its_words(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        note_id, plain, asked = new_id(), message("A thought"), question("Why?")
        world.api.notes.put(lesson_id, note_id, passage("words"), plain)
        world.api.notes.put_message(note_id, asked)
        for change in (
            replace(asked, text="Why not?"),
            replace(asked, ask=False),
            replace(plain, ask=True),
        ):
            with pytest.raises(ConflictError):
                world.api.notes.put_message(note_id, change)
        kept = world.api.notes.for_lesson(lesson_id)[0]
        assert [(m.text, m.question is not None) for m in kept.messages] == [
            ("A thought", False),
            ("Why?", True),
        ]

    def test_a_question_over_the_daily_limit_is_kept(self, tmp_path: Path) -> None:
        world = make_world(tmp_path, max_questions_per_day=1)
        lesson_id = prepare_lesson(world)
        ask_and_answer(world, lesson_id)
        note = ask(world, lesson_id, "One too many")
        refused = only(note)
        assert (refused.status, refused.error_code) == ("failed", "daily_limit")
        assert refused.error_message is not None and "tomorrow" in refused.error_message
        assert note.unread_at is None  # The owner is looking at it.
        assert note_events(world)[-2:] == ["note.asked", "note.failed"]
        assert not world.questions.step()

        with pytest.raises(LimitReachedError) as still:
            world.api.notes.retry(note.id, note.messages[0].id)
        assert still.value.code == "daily_limit"
        world.clock.advance(days=1)
        world.api.notes.retry(note.id, note.messages[0].id)
        assert world.questions.step()
        assert only(stored(world, note)).status == "answered"

    def test_waiting_questions_count_toward_the_limit(self, tmp_path: Path) -> None:
        world = make_world(tmp_path, max_questions_per_day=2)
        lesson_id = prepare_lesson(world)
        statuses = [only(ask(world, lesson_id)).status for _ in range(3)]
        assert statuses == ["queued", "queued", "failed"]

    def test_deleting_does_not_reset_the_limit(self, tmp_path: Path) -> None:
        world = make_world(tmp_path, max_questions_per_day=1)
        lesson_id = prepare_lesson(world)
        world.api.notes.delete(ask_and_answer(world, lesson_id).id)
        assert only(ask(world, lesson_id)).error_code == "daily_limit"

    def test_lessons_and_questions_have_their_own_limits(self, tmp_path: Path) -> None:
        world = make_world(tmp_path, max_lessons_per_day=1, max_questions_per_day=1)
        lesson_id = prepare_lesson(world)
        assert only(ask_and_answer(world, lesson_id)).status == "answered"
        allowance = world.api.today.allowance(world.api.preferences.owner_time())
        assert allowance.used == 1


class TestAnswering:
    def test_an_answer_is_stored_with_its_question(self, world: World) -> None:
        note = ask(world, prepare_lesson(world), "Why?", quote="blank paper")
        world.clock.advance(seconds=8)
        assert world.questions.step()
        answered = stored(world, note)
        found = only(answered)
        assert found.status == "answered"
        assert found.answer_markdown is not None and "blank paper" in found.answer_markdown
        assert (found.model, found.prompt_version, found.attempts) == ("fake", "fake-1", 1)
        assert found.finished_at == world.clock.now()
        assert answered.title == "On blank paper"
        assert answered.unread_at == answered.updated_at == world.clock.now()
        event = world.api.activity.page(None, 100).items[-1]
        assert (event.type, event.lesson_id, event.subject) == (
            "note.answered",
            note.lesson_id,
            "art",
        )
        assert event.data == {
            "note_id": note.id,
            "message_id": note.messages[0].id,
            "model": "fake",
        }
        assert calls(world) == ["succeeded"]
        assert not world.questions.step()

    def test_claude_gets_the_lesson_and_this_note_only(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        world.api.notes.put(lesson_id, new_id(), passage("elsewhere"), message("Private"))
        note_id = new_id()
        world.api.notes.put(lesson_id, note_id, passage("words"), message("A thought"))
        note = world.api.notes.put_message(note_id, question("Why?"))
        world.questions.step()
        world.api.notes.put_message(note_id, question("And how?"))
        world.api.notes.put_message(note_id, message("Written after asking"))
        world.questions.step()

        brief = world.answerer.briefs[-1]
        lesson = world.api.library.get(lesson_id)
        assert (brief.lesson.title, brief.lesson.subject) == (lesson.title, lesson.subject)
        assert brief.lesson.body_markdown == lesson.body_markdown
        assert list(brief.lesson.key_ideas) == lesson.key_ideas
        assert list(brief.lesson.glossary) == lesson.glossary
        assert brief.passage == passage("words")
        assert brief.question == "And how?"
        first_answer = stored(world, note).messages[1].question
        assert first_answer is not None
        assert list(brief.earlier) == [
            Exchange(text="A thought", answer=None),
            Exchange(text="Why?", answer=first_answer.answer_markdown),
        ]

    def test_a_long_note_sends_its_latest_messages(self, world: World) -> None:
        lesson_id, note_id = prepare_lesson(world), new_id()
        world.api.notes.put(lesson_id, note_id, None, message("oldest " + "x" * 9_000))
        for name in ("second", "third"):
            world.api.notes.put_message(note_id, message(f"{name} " + "x" * 9_000))
        world.api.notes.put_message(note_id, question("Why?"))
        world.questions.step()
        earlier = world.answerer.briefs[-1].earlier
        assert [said.text.split()[0] for said in earlier] == ["second", "third"]

    def test_a_failure_is_tried_again_then_reported(self, world: World) -> None:
        note = ask(world, prepare_lesson(world))
        world.answerer.errors = [
            GenerationError("claude_timeout", "slow", GenerationUsage(duration_ms=180_000)),
            GenerationError("claude_error", "broken"),
        ]
        assert world.questions.step()
        waiting = only(stored(world, note))
        assert (waiting.status, waiting.error_code, waiting.attempts) == (
            "queued",
            "claude_timeout",
            1,
        )
        assert waiting.next_attempt_at == world.clock.now() + timedelta(seconds=30)
        assert stored(world, note).unread_at is None
        assert not world.questions.step()

        world.clock.advance(seconds=30)
        assert world.questions.step()
        failed = stored(world, note)
        assert (only(failed).status, only(failed).error_code) == ("failed", "claude_error")
        assert only(failed).error_message == "Claude could not answer."
        assert failed.unread_at == failed.updated_at == world.clock.now()
        assert note_events(world) == ["note.created", "note.asked", "note.failed"]
        assert calls(world) == ["claude_timeout", "claude_error"]

    def test_a_usage_limit_waits_without_using_an_attempt(self, world: World) -> None:
        note = ask(world, prepare_lesson(world))
        world.answerer.errors = [GenerationError("claude_usage_limit", "limit")] * 2
        assert world.questions.step()
        waiting = only(stored(world, note))
        assert (waiting.status, waiting.attempts) == ("queued", 0)
        assert waiting.error_code == "claude_usage_limit"
        assert waiting.next_attempt_at == world.clock.now() + timedelta(minutes=30)
        world.clock.advance(hours=24)
        assert world.questions.step()
        assert only(stored(world, note)).status == "failed"

    def test_login_problems_reach_today(self, world: World) -> None:
        ask(world, prepare_lesson(world))
        refused = GenerationUsage(logged_in=False)
        world.answerer.errors = [GenerationError("claude_auth", "Not logged in", refused)]
        world.questions.step()
        assert world.api.today.today().worker.claude_logged_in is False
        assert world.workers.status.get().last_error_code == "claude_auth"

    def test_the_limit_also_holds_for_second_attempts(self, tmp_path: Path) -> None:
        world = make_world(tmp_path, max_questions_per_day=1)
        note = ask(world, prepare_lesson(world))
        world.answerer.errors = [GenerationError("claude_error", "broken")]
        world.questions.step()
        world.clock.advance(seconds=30)
        assert world.questions.step()
        assert only(stored(world, note)).error_code == "daily_limit"
        assert len(world.answerer.briefs) == 1

    def test_an_unexpected_error_does_not_hold_up_the_queue(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        first, second = ask(world, lesson_id), ask(world, lesson_id)
        world.answerer.errors = [RuntimeError("a bug")]
        assert world.questions.step() and world.questions.step()
        assert only(stored(world, first)).error_code == "claude_error"
        assert only(stored(world, second)).status == "answered"

    def test_a_question_deleted_while_being_answered(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        note = ask(world, lesson_id, "zebra?", quote="zebra")
        world.answerer.meanwhile = lambda: world.api.notes.delete(note.id)
        assert world.questions.step()
        assert world.api.notes.for_lesson(lesson_id) == []
        assert "zebra" not in all_text(world)
        assert note_events(world) == ["note.created", "note.asked", "note.deleted"]
        assert calls(world) == ["succeeded"]  # The call was made, so it still counts.

        kept = ask(world, lesson_id)
        world.answerer.errors = [GenerationError("claude_error", "broken")]
        world.answerer.meanwhile = lambda: world.api.notes.delete_message(
            kept.id, kept.messages[0].id
        )
        assert world.questions.step()
        assert stored(world, kept).messages == []
        assert calls(world) == ["succeeded", "claude_error"]
        assert not world.questions.step()

    def test_a_question_deleted_before_its_turn(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        world.api.notes.delete(ask(world, lesson_id).id)
        assert not world.questions.step()
        assert calls(world) == []

    def test_recovery_covers_questions_only(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        note = ask(world, lesson_id)
        world.api.requests.request_surprise()
        with world.api.database.transaction() as connection:
            connection.execute("UPDATE note_questions SET status = 'running', attempts = 1")
            connection.execute("UPDATE generation_jobs SET status = 'running' WHERE attempts = 0")
            connection.execute(
                """
                INSERT INTO answer_calls (id, note_id, message_id, local_date, started_at)
                VALUES ('call', 'n', 'm', '2026-11-24', '2026-11-24T15:00:00.000000+00:00')
                """
            )
        assert world.questions.recover() == 1
        assert only(stored(world, note)).status == "queued"
        assert calls(world) == ["interrupted"]
        assert world.api.today.today().jobs[0].status == "running"

        with world.api.database.transaction() as connection:
            connection.execute("UPDATE note_questions SET status = 'running', attempts = 2")
        assert world.questions.recover() == 1
        failed = stored(world, note)
        assert (only(failed).status, only(failed).error_code) == ("failed", "interrupted")
        assert failed.unread_at is not None
        assert note_events(world)[-1] == "note.failed"
        assert world.worker.recover() == 1  # The lesson's own thread recovers it.


class TestRetrying:
    def failed(self, world: World) -> Note:
        note = ask(world, prepare_lesson(world))
        world.answerer.errors = [GenerationError("claude_auth", "Not logged in")]
        world.questions.step()
        return stored(world, note)

    def test_a_failed_question_can_be_asked_again(self, world: World) -> None:
        note = self.failed(world)
        assert note.unread_at is not None
        again = world.api.notes.retry(note.id, note.messages[0].id)
        waiting = only(again)
        assert (waiting.status, waiting.attempts, waiting.error_code) == ("queued", 0, None)
        assert again.unread_at is None
        event = world.api.activity.page(None, 100).items[-1]
        assert (event.type, event.data.get("retry")) == ("note.asked", True)
        world.questions.step()
        assert only(stored(world, note)).status == "answered"

    def test_what_cannot_be_asked_again(self, world: World) -> None:
        note = self.failed(world)
        with pytest.raises(NotFoundError):
            world.api.notes.retry(note.id, new_id())
        with pytest.raises(NotFoundError):
            world.api.notes.retry(new_id(), note.messages[0].id)
        plain = world.api.notes.put_message(note.id, message("Plain")).messages[-1]
        with pytest.raises(NotFoundError):
            world.api.notes.retry(note.id, plain.id)
        world.api.notes.put_message(note.id, question("Something else?"))
        with pytest.raises(ConflictError):  # One open question per note.
            world.api.notes.retry(note.id, note.messages[0].id)
        world.questions.step()
        answered = stored(world, note).messages[-1]
        with pytest.raises(ConflictError):
            world.api.notes.retry(note.id, answered.id)


class TestTitles:
    def test_the_first_answer_names_the_note(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        note = world.api.notes.put(lesson_id, new_id(), passage("fog"), question("Why?"))
        world.questions.step()
        assert stored(world, note).title == "On fog"
        with world.api.database.transaction() as connection:
            connection.execute("UPDATE note_questions SET title = 'The first name'")
        world.api.notes.put_message(note.id, question("And how?"))
        world.questions.step()
        assert stored(world, note).title == "The first name"
        # A title goes with the answer it came from.
        left = world.api.notes.delete_message(note.id, note.messages[0].id)
        assert left is not None and left.title == "On fog"
        emptied = world.api.notes.delete_message(note.id, left.messages[0].id)
        assert emptied is not None
        assert (emptied.title, emptied.unread_at) == (None, None)


class TestUnread:
    def test_opening_a_note_clears_its_mark(self, world: World) -> None:
        note = ask_and_answer(world, prepare_lesson(world))
        assert note.unread_at is not None
        seen = world.api.notes.mark_seen(note.id, note.unread_at)
        assert seen.unread_at is None
        assert seen.updated_at == note.updated_at  # Reading is not activity.
        assert world.api.notes.mark_seen(note.id, note.unread_at) == seen
        with pytest.raises(NotFoundError):
            world.api.notes.mark_seen(new_id(), note.unread_at)

    def test_an_answer_that_arrives_meanwhile_stays_unread(self, world: World) -> None:
        note = ask_and_answer(world, prepare_lesson(world))
        assert note.unread_at is not None
        world.clock.advance(minutes=1)
        world.api.notes.put_message(note.id, question("And how?"))
        world.questions.step()
        later = world.api.notes.mark_seen(note.id, note.unread_at)
        assert later.unread_at == world.clock.now()

    def test_counts_for_the_notes_tab(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        before = world.api.notes.status()
        assert (before.unread, before.waiting) == (0, 0)
        assert before.worker == world.api.today.today().worker
        first = ask(world, lesson_id)
        ask(world, lesson_id)
        assert (world.api.notes.status().unread, world.api.notes.status().waiting) == (0, 2)
        world.questions.step()
        assert (world.api.notes.status().unread, world.api.notes.status().waiting) == (1, 1)
        world.api.notes.delete(first.id)
        world.questions.step()
        assert (world.api.notes.status().unread, world.api.notes.status().waiting) == (1, 0)


class TestFinding:
    def test_filters_and_search(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        marked = world.api.notes.put(lesson_id, new_id(), passage("fog"), None).id
        written = world.api.notes.put(lesson_id, new_id(), None, message("A thought")).id
        asked = ask(world, lesson_id, "Why?", quote="blank paper").id
        both = world.api.notes.put(lesson_id, new_id(), None, message("Mine too")).id
        world.clock.advance(seconds=1)
        world.api.notes.put_message(both, question("Is it?"))
        notes = world.api.notes

        def ids(**filters: object) -> set[str]:
            return {item.id for item in notes.page(**filters).items}  # type: ignore[arg-type]

        assert ids(kind="highlight") == {marked}
        assert ids(kind="note") == {written, both}
        assert ids(kind="question") == {asked, both}
        assert ids(unread=True) == set()
        world.questions.step()
        assert ids(unread=True) == {asked}
        assert ids(unread=True, kind="note") == set()
        assert ids(query="SAMPLE ANSWER, written") == {asked}  # In the answer.
        assert ids(query="on blank") == {asked}  # In the title.

    def test_the_export_has_answers_and_calls(self, world: World) -> None:
        lesson_id = prepare_lesson(world)
        note = ask_and_answer(world, lesson_id)
        exported = world.api.export.export()
        assert exported.notes == [note]
        [call] = exported.answer_calls
        assert (call.note_id, call.message_id) == (note.id, note.messages[0].id)
        assert (call.model, call.outcome) == ("fake", "succeeded")


def test_the_activity_record_never_quotes_questions_or_answers(world: World) -> None:
    lesson_id = prepare_lesson(world)
    first = NewMessage(id=new_id(), text="zebra?", ask=True)
    world.api.notes.put(lesson_id, new_id(), passage("zebra"), first)
    world.questions.step()
    events = [
        event for event in world.api.activity.page(None, 100).items if event.type[:5] == "note."
    ]
    assert len(events) == 3
    assert "zebra" not in str([event.model_dump() for event in events])
