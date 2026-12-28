"""Application routes under /api/v1.

Every route except `client-config` depends on `require_owner`. Handlers translate
HTTP to use-case calls; errors become `ErrorBody` responses in `api.errors`.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from ataraxia.api.auth import authenticate
from ataraxia.api.schemas import (
    UUID_PATTERN,
    ClientConfig,
    ClientEvent,
    ErrorBody,
    FinishedUpdate,
    FlagUpdate,
    FollowUpRequest,
    LessonRequest,
    Me,
    MessageUpdate,
    NoteUpdate,
    PreferencesUpdate,
    RatingUpdate,
    ReadingReport,
    SavedUpdate,
    SeenUpdate,
    SubjectInfo,
    SubjectRequest,
    SurpriseRequest,
)
from ataraxia.application.views import (
    ActivityPage,
    DailySlot,
    ExportDocument,
    Job,
    Lesson,
    LessonPage,
    LessonState,
    Note,
    NoteKind,
    NotePage,
    NotesStatus,
    Progress,
    Today,
)
from ataraxia.bootstrap import ApiServices
from ataraxia.domain.notes import NewMessage
from ataraxia.domain.subjects import SUBJECTS, SubjectId

bearer = HTTPBearer(auto_error=False)

ERRORS: dict[int | str, dict[str, object]] = {
    401: {"model": ErrorBody},
    403: {"model": ErrorBody},
    422: {"model": ErrorBody},
}
NOT_FOUND: dict[int | str, dict[str, object]] = {404: {"model": ErrorBody}}
CONFLICT: dict[int | str, dict[str, object]] = {409: {"model": ErrorBody}}

# Notes and messages get their IDs from the client, so that a retry adds nothing.
ClientId = Annotated[str, Path(pattern=UUID_PATTERN)]


def get_services(request: Request) -> ApiServices:
    """The services built at startup by the app's lifespan."""
    services = request.app.state.services
    if not isinstance(services, ApiServices):
        raise RuntimeError("The API started without its services")
    return services


Services = Annotated[ApiServices, Depends(get_services)]


def require_owner(
    request: Request,
    services: Services,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> str:
    """Return the owner's UID or raise 401/403."""
    token = None if credentials is None else credentials.credentials
    return authenticate(services.owner, request.headers, token)


public = APIRouter(prefix="/api/v1")
router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_owner)], responses=ERRORS)


@public.get("/client-config", response_model=ClientConfig)
def client_config(services: Services) -> ClientConfig:
    return services.client_config


def _me(services: ApiServices) -> Me:
    return Me(
        auth_mode=services.owner.mode,
        preferences=services.preferences.get(),
        catalog=[
            SubjectInfo(id=entry.id, label=entry.label, description=entry.description)
            for entry in SUBJECTS
        ],
        lessons_per_day=services.lessons_per_day,
    )


@router.get("/me", response_model=Me)
def get_me(services: Services) -> Me:
    return _me(services)


@router.patch("/me", response_model=Me)
def update_me(update: PreferencesUpdate, services: Services) -> Me:
    services.preferences.update(
        time_zone=update.time_zone,
        subjects=update.subjects,
        lesson_length=update.lesson_length,
        morning_lesson=update.morning_lesson,
        morning_hour=update.morning_hour,
    )
    return _me(services)


@router.get("/today", response_model=Today)
def get_today(services: Services) -> Today:
    return services.today.today()


@router.post(
    "/today/lesson",
    response_model=DailySlot,
    status_code=status.HTTP_202_ACCEPTED,
    responses={429: {"model": ErrorBody}},
)
def ensure_daily_lesson(services: Services) -> DailySlot:
    """Queue today's daily lesson unless it exists or is already queued."""
    services.requests.ensure_daily()
    return services.today.daily_slot()


@router.post(
    "/lessons/requests",
    response_model=Job,
    status_code=status.HTTP_202_ACCEPTED,
    responses={429: {"model": ErrorBody}},
)
def request_lesson(request: LessonRequest, services: Services) -> Job:
    if isinstance(request, SurpriseRequest):
        return services.requests.request_surprise()
    if isinstance(request, SubjectRequest):
        return services.requests.request_subject(request.subject)
    return services.requests.request_topic(request.topic)


@router.get("/lessons", response_model=LessonPage)
def list_lessons(
    services: Services,
    saved: bool | None = None,
    subject: SubjectId | None = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> LessonPage:
    return services.library.page(saved=saved, subject=subject, query=q, cursor=cursor, limit=limit)


@router.get("/lessons/{lesson_id}", response_model=Lesson, responses=NOT_FOUND)
def get_lesson(lesson_id: str, services: Services) -> Lesson:
    return services.library.get(lesson_id)


@router.post(
    "/lessons/{lesson_id}/follow-ups",
    response_model=Job,
    status_code=status.HTTP_202_ACCEPTED,
    responses={404: {"model": ErrorBody}, 429: {"model": ErrorBody}},
)
def request_follow_up(lesson_id: str, request: FollowUpRequest, services: Services) -> Job:
    return services.requests.request_follow_up(
        lesson_id, direction=request.direction, question=request.question
    )


@router.put("/lessons/{lesson_id}/saved", response_model=LessonState, responses=NOT_FOUND)
def set_saved(lesson_id: str, update: SavedUpdate, services: Services) -> LessonState:
    return services.reading.set_saved(lesson_id, update.saved)


@router.put("/lessons/{lesson_id}/rating", response_model=LessonState, responses=NOT_FOUND)
def set_rating(lesson_id: str, update: RatingUpdate, services: Services) -> LessonState:
    return services.reading.set_rating(lesson_id, update.rating)


@router.put("/lessons/{lesson_id}/finished", response_model=LessonState, responses=NOT_FOUND)
def set_finished(lesson_id: str, update: FinishedUpdate, services: Services) -> LessonState:
    return services.reading.set_finished(lesson_id, update.finished)


@router.put("/lessons/{lesson_id}/flag", response_model=LessonState, responses=NOT_FOUND)
def set_flag(lesson_id: str, update: FlagUpdate, services: Services) -> LessonState:
    return services.reading.flag(lesson_id, update.note)


@router.post("/lessons/{lesson_id}/opened", response_model=LessonState, responses=NOT_FOUND)
def record_opened(lesson_id: str, services: Services) -> LessonState:
    return services.reading.record_open(lesson_id)


@router.post(
    "/lessons/{lesson_id}/reading",
    response_model=LessonState,
    responses={404: {"model": ErrorBody}, 409: {"model": ErrorBody}},
)
def record_reading(lesson_id: str, report: ReadingReport, services: Services) -> LessonState:
    """409 when the session ID was already used for another lesson."""
    return services.reading.record_reading(
        lesson_id, report.session_id, report.seconds, report.scroll
    )


@router.get("/jobs/{job_id}", response_model=Job, responses=NOT_FOUND)
def get_job(job_id: str, services: Services) -> Job:
    return services.requests.get(job_id)


@router.post(
    "/jobs/{job_id}/retry",
    response_model=Job,
    status_code=status.HTTP_202_ACCEPTED,
    responses={404: {"model": ErrorBody}, 409: {"model": ErrorBody}, 429: {"model": ErrorBody}},
)
def retry_job(job_id: str, services: Services) -> Job:
    return services.requests.retry(job_id)


@router.get("/lessons/{lesson_id}/notes", response_model=list[Note], responses=NOT_FOUND)
def list_lesson_notes(lesson_id: str, services: Services) -> list[Note]:
    """Oldest first; the reader places them by their passages."""
    return services.notes.for_lesson(lesson_id)


@router.put(
    "/lessons/{lesson_id}/notes/{note_id}",
    response_model=Note,
    responses={**NOT_FOUND, **CONFLICT},
)
def put_note(lesson_id: str, note_id: ClientId, update: NoteUpdate, services: Services) -> Note:
    """Store a note; sending it again changes nothing but a plain message's text. 409
    when the note or message ID is already used elsewhere, or as for a message."""
    first = update.message
    message = None if first is None else NewMessage(first.id, first.text, first.ask)
    return services.notes.put(lesson_id, note_id, update.passage, message)


@router.put(
    "/notes/{note_id}/messages/{message_id}",
    response_model=Note,
    responses={**NOT_FOUND, **CONFLICT},
)
def put_message(
    note_id: ClientId, message_id: ClientId, update: MessageUpdate, services: Services
) -> Note:
    """Add a message or a question, or change the text of a plain message. 409 when a
    question would change, or while Claude has not answered the note's last question.
    A question over the daily limit is stored as failed."""
    return services.notes.put_message(note_id, NewMessage(message_id, update.text, update.ask))


@router.post(
    "/notes/{note_id}/messages/{message_id}/retry",
    response_model=Note,
    status_code=status.HTTP_202_ACCEPTED,
    responses={**NOT_FOUND, **CONFLICT, 429: {"model": ErrorBody}},
)
def retry_question(note_id: ClientId, message_id: ClientId, services: Services) -> Note:
    """Ask a question that failed again."""
    return services.notes.retry(note_id, message_id)


@router.put("/notes/{note_id}/seen", response_model=Note, responses=NOT_FOUND)
def mark_note_seen(note_id: ClientId, update: SeenUpdate, services: Services) -> Note:
    """Clear the unread mark, except for an answer that arrived after `through`."""
    return services.notes.mark_seen(note_id, update.through)


@router.delete("/notes/{note_id}/messages/{message_id}", response_model=Note | None)
def delete_message(note_id: ClientId, message_id: ClientId, services: Services) -> Note | None:
    """What is left of the note; null when it is gone, as a note about the whole lesson
    is without its last message. A message already deleted is not an error."""
    return services.notes.delete_message(note_id, message_id)


@router.delete("/notes/{note_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_note(note_id: ClientId, services: Services) -> None:
    """Delete a note and its text for good; one already deleted is not an error."""
    services.notes.delete(note_id)


@router.get("/notes", response_model=NotePage)
def list_notes(
    services: Services,
    kind: NoteKind | None = None,
    unread: bool = False,
    subject: SubjectId | None = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> NotePage:
    return services.notes.page(
        kind=kind, unread=unread, subject=subject, query=q, cursor=cursor, limit=limit
    )


@router.get("/notes/status", response_model=NotesStatus)
def get_notes_status(services: Services) -> NotesStatus:
    return services.notes.status()


@router.get("/progress", response_model=Progress)
def get_progress(services: Services) -> Progress:
    return services.progress.progress()


@router.post("/activity", status_code=status.HTTP_204_NO_CONTENT)
def record_client_event(event: ClientEvent, services: Services) -> None:
    services.activity.record(event.type)


@router.get("/activity", response_model=ActivityPage)
def list_activity(
    services: Services,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> ActivityPage:
    return services.activity.page(cursor, limit)


@router.get("/export", response_model=ExportDocument)
def export(services: Services) -> ExportDocument:
    return services.export.export()
