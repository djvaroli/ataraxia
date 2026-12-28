"""The Today screen: the daily lesson's slot, other work, an old note, and what can still
be asked."""

from datetime import date, timedelta

from ataraxia.adapters.sqlite.jobs import JobRepository
from ataraxia.adapters.sqlite.lessons import LessonRepository
from ataraxia.adapters.sqlite.notes import NoteRepository
from ataraxia.adapters.sqlite.status import WorkerStatusRepository
from ataraxia.application.availability import worker_status
from ataraxia.application.settings import OwnerTime, PreferencesService
from ataraxia.application.views import (
    Allowance,
    DailySlot,
    DailySlotStatus,
    Job,
    ListedNote,
    Today,
)
from ataraxia.domain.jobs import WAITING_LIMIT
from ataraxia.domain.notes import note_of_the_day

UNFINISHED_WINDOW = timedelta(days=14)
UNFINISHED_LIMIT = 5


class TodayService:
    def __init__(
        self,
        jobs: JobRepository,
        lessons: LessonRepository,
        notes: NoteRepository,
        status: WorkerStatusRepository,
        preferences: PreferencesService,
        lessons_per_day: int,
    ) -> None:
        self._jobs = jobs
        self._lessons = lessons
        self._notes = notes
        self._status = status
        self._preferences = preferences
        self._lessons_per_day = lessons_per_day

    def today(self) -> Today:
        moment = self._preferences.owner_time()
        daily = self.daily_slot(moment)
        daily_id = daily.job.id if daily.job else None
        others = [
            job
            for job in self._jobs.jobs_for_today(moment.today)
            if job.id != daily_id and job.status in ("queued", "running", "failed")
        ]
        return Today(
            local_date=moment.today,
            daily=daily,
            jobs=others,
            unfinished=self._lessons.unfinished(moment.now - UNFINISHED_WINDOW, UNFINISHED_LIMIT),
            earlier_note=self._earlier_note(moment.today),
            allowance=self.allowance(moment),
            worker=worker_status(self._status, moment.now),
        )

    def daily_slot(self, moment: OwnerTime | None = None) -> DailySlot:
        """The daily lesson's state. Without a job, `waiting` until the morning hour
        when the morning lesson is on, otherwise `not_scheduled`."""
        moment = moment or self._preferences.owner_time()
        preferences = moment.preferences
        morning_hour = preferences.morning_hour if preferences.morning_lesson else None
        job = self._jobs.daily_job(moment.today)
        if job is None:
            waiting = morning_hour is not None and moment.hour < morning_hour
            return DailySlot(
                status="waiting" if waiting else "not_scheduled",
                lesson=None,
                job=None,
                morning_hour=morning_hour,
            )
        lesson = None
        if job.lesson_id is not None:
            lesson = self._lessons.summaries([job.lesson_id]).get(job.lesson_id)
        return DailySlot(
            status=_slot_status(job),
            lesson=lesson,
            job=job,
            morning_hour=morning_hour,
        )

    def _earlier_note(self, today: date) -> ListedNote | None:
        chosen = note_of_the_day(self._notes.made_before(today), today)
        return None if chosen is None else self._notes.listed(chosen)

    def allowance(self, moment: OwnerTime) -> Allowance:
        usage = self._jobs.usage(moment.today)
        return Allowance(
            used=usage.used,
            limit=self._lessons_per_day,
            remaining=max(0, self._lessons_per_day - usage.used - usage.queued),
            waiting=usage.queued + usage.running,
            waiting_limit=WAITING_LIMIT,
        )


def _slot_status(job: Job) -> DailySlotStatus:
    return "ready" if job.status == "succeeded" else job.status
