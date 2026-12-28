import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Link,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
} from 'react-router';
import { keys } from '../../app/queries';
import { useApi } from '../../app/services';
import { Icon } from '../../components/Icon';
import { NoteMarksContext } from '../../components/noteMarks';
import { useDocumentTitle } from '../../components/useDocumentTitle';
import { Plate } from '../../components/Plate';
import { SubjectLabel } from '../../components/SubjectLabel';
import ui from '../../components/ui.module.css';
import { ApiError, type Lesson, type ReadingReport } from '../../lib/api';
import { formatMinutes, formatShortDate } from '../../lib/format';
import { FlagSheet } from './FlagSheet';
import { GoDeeperSheet, type FollowUpChoice } from './GoDeeperSheet';
import { LessonBody } from './LessonBody';
import { LessonEnd } from './LessonEnd';
import styles from './lesson.module.css';
import { NotesButton } from './notes/NotesButton';
import { NotesPanel } from './notes/NotesPanel';
import { SelectionBar } from './notes/SelectionBar';
import { UnsavedHighlights } from './notes/UnsavedHighlights';
import { useReaderNotes } from './notes/useReaderNotes';
import { useReadingReports, useScrollProgress } from './useReading';
import { useLessonState } from './useLessonState';

const NO_REF: RefObject<HTMLDivElement | null> = { current: null };

export function LessonPage() {
  const { lessonId = '' } = useParams();
  const api = useApi();
  const lesson = useQuery({
    queryKey: keys.lesson(lessonId),
    queryFn: ({ signal }) => api.getLesson(lessonId, signal),
  });

  if (lesson.isPending) {
    return (
      <div className={styles.page}>
        <TopBar />
        <p className={styles.status}>Opening the lesson…</p>
      </div>
    );
  }
  if (lesson.isError) {
    const missing =
      lesson.error instanceof ApiError && lesson.error.status === 404;
    return (
      <div className={styles.page}>
        <TopBar />
        <div className={styles.status}>
          <p className={ui.notice} role="alert">
            {missing ? 'This lesson doesn’t exist.' : lesson.error.message}
          </p>
          {!missing && (
            <button
              type="button"
              className={ui.button}
              onClick={() => void lesson.refetch()}
            >
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }
  return <LessonView key={lesson.data.id} lesson={lesson.data} />;
}

function useBack() {
  const navigate = useNavigate();
  const location = useLocation();
  return () => {
    // Go back when the reader was opened from inside the app; otherwise to Today.
    if (location.key !== 'default') void navigate(-1);
    else void navigate('/');
  };
}

/** A lesson starts at its top. After Back or a reload, the browser knows the place. */
function useStartAtTop() {
  const arrived = useNavigationType();
  useLayoutEffect(() => {
    if (arrived !== 'POP') window.scrollTo(0, 0);
  }, [arrived]);
}

function TopBar({
  lesson,
  notesButton,
  onFlag,
  bodyRef,
}: {
  lesson?: Lesson;
  notesButton?: ReactNode;
  onFlag?: () => void;
  /** The lesson text, whose read fraction drives the progress line. */
  bodyRef?: RefObject<HTMLDivElement | null>;
}) {
  const back = useBack();
  const progress = useScrollProgress(bodyRef ?? NO_REF);
  const change = useLessonState(lesson?.id ?? '');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !menuRef.current?.contains(event.target as Node)
      ) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', close);
    };
  }, [menuOpen]);

  const saved = lesson?.state.saved ?? false;
  return (
    <header className={styles.topBar}>
      <div className={styles.topInner}>
        <button
          type="button"
          className={ui.iconButton}
          onClick={back}
          aria-label="Back"
        >
          <Icon name="back" />
        </button>
        {lesson && (
          <div className={styles.topActions}>
            {notesButton}
            <button
              type="button"
              className={ui.iconButton}
              aria-pressed={saved}
              aria-label={saved ? 'Saved' : 'Save'}
              onClick={() => change.mutate({ kind: 'saved', value: !saved })}
            >
              <Icon name={saved ? 'bookmarked' : 'bookmark'} />
            </button>
            <div className={styles.menu} ref={menuRef}>
              <button
                type="button"
                className={ui.iconButton}
                aria-label="More"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <Icon name="menu" />
              </button>
              {menuOpen && (
                <div className={styles.menuList} role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.menuItem}
                    onClick={() => {
                      setMenuOpen(false);
                      onFlag?.();
                    }}
                  >
                    {lesson.state.flagged
                      ? 'Flagged · add a note'
                      : 'Flag a problem'}
                  </button>
                  <Link
                    role="menuitem"
                    className={styles.menuItem}
                    to="/library"
                  >
                    Library
                  </Link>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      <div className={styles.progressTrack} aria-hidden="true">
        <div
          className={styles.progressLine}
          style={{ transform: `scaleX(${progress})` }}
        />
      </div>
    </header>
  );
}

function LessonView({ lesson }: { lesson: Lesson }) {
  useDocumentTitle(lesson.title);
  useStartAtTop();
  const api = useApi();
  const client = useQueryClient();
  const articleRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [flagOpen, setFlagOpen] = useState(false);
  const [followUp, setFollowUp] = useState<FollowUpChoice | null>(null);
  const reader = useReaderNotes(lesson, articleRef);
  const { notes, open, selected } = reader;
  const opened = useRef(false);

  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    api
      .recordOpened(lesson.id)
      .then((state) => {
        client.setQueryData<Lesson>(keys.lesson(lesson.id), (current) =>
          current ? { ...current, state } : current,
        );
        void client.invalidateQueries({ queryKey: keys.today });
      })
      .catch(() => {
        // Recording the open is best effort; reading continues.
      });
  }, [api, client, lesson.id]);

  const send = useCallback(
    (report: ReadingReport) => api.recordReading(lesson.id, report),
    [api, lesson.id],
  );
  useReadingReports(lesson.id, bodyRef, send);

  const first = lesson.illustrations.at(0);
  const rest = useMemo(
    () => lesson.illustrations.slice(1),
    [lesson.illustrations],
  );
  const total = lesson.thread.length;

  return (
    <NoteMarksContext value={reader.noteMarks}>
      <div
        className={styles.page}
        data-subject={lesson.subject}
        data-notes={open ? 'open' : undefined}
      >
        <TopBar
          lesson={lesson}
          notesButton={
            <NotesButton
              notes={notes}
              expanded={open !== null}
              onClick={() =>
                open?.view === 'list'
                  ? reader.close()
                  : reader.show({ view: 'list' })
              }
            />
          }
          onFlag={() => setFlagOpen(true)}
          bodyRef={bodyRef}
        />
        <article ref={articleRef} className={styles.article}>
          <header className={styles.header}>
            <p className={styles.kicker}>
              <SubjectLabel subject={lesson.subject} />
              {total > 1 && (
                <span className={ui.meta}>
                  Part {lesson.part} of {total}
                </span>
              )}
            </p>
            <h1 className={styles.title}>{lesson.title}</h1>
            <p className={styles.hook}>{lesson.hook}</p>
            <p className={`${ui.meta} ${styles.byline}`}>
              {formatMinutes(lesson.reading_minutes)} reading ·{' '}
              {formatShortDate(lesson.local_date)}
              {lesson.request_text && (
                <> · You asked: “{lesson.request_text}”</>
              )}
            </p>
          </header>
          {first && (
            <Plate illustration={first} eager className={styles.frontispiece} />
          )}
          <div ref={bodyRef}>
            <LessonBody
              markdown={lesson.body_markdown}
              illustrations={rest}
              marks={reader.marks}
            />
          </div>
          <LessonEnd
            lesson={lesson}
            marks={reader.marks}
            onNote={reader.writeOnLesson}
            onGoDeeper={setFollowUp}
          />
        </article>
        {selected && <SelectionBar selected={selected} onAction={reader.act} />}
        <FlagSheet
          lesson={lesson}
          open={flagOpen}
          onClose={() => setFlagOpen(false)}
        />
        <GoDeeperSheet
          lesson={lesson}
          choice={followUp}
          onClose={() => setFollowUp(null)}
        />
      </div>
      <UnsavedHighlights unsaved={reader.unsaved} onRetry={notes.mark} />
      {open && (
        <NotesPanel
          subject={lesson.subject}
          notes={notes}
          open={open}
          places={reader.places}
          onOpen={reader.show}
          onWrite={reader.writeOnLesson}
          onBegin={reader.begin}
          onClose={reader.close}
          onGoDeeper={(question) => setFollowUp({ kind: 'question', question })}
        />
      )}
    </NoteMarksContext>
  );
}
