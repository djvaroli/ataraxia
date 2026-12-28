/** One message of the owner's in a note, with Claude's answer when it asked for one. */
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { keys, useTimeZone } from '../../../app/queries';
import { useServices } from '../../../app/services';
import { Icon } from '../../../components/Icon';
import { InertMarkdown } from '../../../components/InertMarkdown';
import { InkLine } from '../../../components/InkLine';
import ui from '../../../components/ui.module.css';
import type { Note, NoteMessage, NoteQuestion } from '../../../lib/api';
import { EMPTY_DRAFT } from '../../../lib/drafts';
import { formatMoment } from '../../../lib/format';
import {
  followUpQuestion,
  notesPollInterval,
  openQuestion,
  waitingReason,
} from '../../../lib/notes';
import { MAX_MESSAGE } from './Composer';
import { Confirm } from './Confirm';
import styles from './notes.module.css';
import type { LessonNotes } from './useLessonNotes';
import { useNoteChange } from './useNoteChange';

interface MessageProps {
  notes: LessonNotes;
  note: Note;
  /** A changed message is a new component, which ends its editing wherever that began. */
  message: NoteMessage;
  /** Prepare a lesson that goes on from a question. */
  onGoDeeper: (question: string) => void;
}

export function Message({ notes, note, message, onGoDeeper }: MessageProps) {
  const timeZone = useTimeZone();
  const change = useNoteChange(notes.lessonId);
  const [state, setState] = useState<'shown' | 'editing' | 'deleting'>(() =>
    // A change that was typed and not saved comes back as it was left.
    message.id in notes.drafts ? 'editing' : 'shown',
  );
  const { question } = message;

  return (
    <li className={styles.entry}>
      <p className={ui.meta}>
        {question ? 'You asked' : 'You'} ·{' '}
        {formatMoment(message.created_at, timeZone)}
        {message.edited_at && ' · edited'}
      </p>
      {state === 'editing' ? (
        <EditMessage
          notes={notes}
          note={note}
          message={message}
          onDone={() => setState('shown')}
        />
      ) : (
        <>
          <p className={styles.words}>{message.text}</p>
          {state === 'deleting' ? (
            <Confirm
              question={
                question?.answer_markdown
                  ? 'Delete this question and its answer?'
                  : 'Delete this message?'
              }
              confirm="Delete message"
              pending={change.isPending}
              onConfirm={() =>
                change.mutate({
                  kind: 'delete-message',
                  note: note.id,
                  message: message.id,
                })
              }
              onCancel={() => setState('shown')}
            />
          ) : (
            <div className={styles.entryActions}>
              {!question && (
                <button
                  type="button"
                  className={styles.small}
                  onClick={() => setState('editing')}
                >
                  Edit
                </button>
              )}
              <button
                type="button"
                className={styles.small}
                onClick={() => setState('deleting')}
              >
                Delete
              </button>
            </div>
          )}
        </>
      )}
      {question && (
        <Answer
          note={note}
          question={question}
          pending={change.isPending}
          onAskAgain={() =>
            change.mutate({
              kind: 'ask-again',
              note: note.id,
              message: message.id,
            })
          }
          onGoDeeper={() =>
            onGoDeeper(followUpQuestion(message.text, note.passage))
          }
        />
      )}
      {change.error && (
        <p className={ui.error} role="alert">
          {change.error.message}
        </p>
      )}
    </li>
  );
}

function EditMessage({
  notes,
  note,
  message,
  onDone,
}: Pick<MessageProps, 'notes' | 'note' | 'message'> & { onDone: () => void }) {
  const { mutate } = useNoteChange(notes.lessonId);
  const draft = notes.drafts[message.id];
  const attempt = notes.attempts.get(message.id);
  const pending = attempt?.pending ?? false;
  // An empty box is not a draft, and neither is the message as it is.
  const [rest, setRest] = useState(message.text);
  // Whether saving was tried in this editing. Why it failed in an earlier one is old news.
  const [tried, setTried] = useState(Boolean(draft?.sent));
  const text = draft?.text ?? rest;
  const words = text.trim();

  function write(typed: string) {
    const isDraft = !['', message.text].includes(typed.trim());
    setRest(isDraft ? message.text : typed);
    notes.keep(message.id, { ...(draft ?? EMPTY_DRAFT), text: typed });
  }

  function save(event: FormEvent) {
    event.preventDefault();
    // Words that seemed not to arrive may have, and are taken back then.
    if (words === message.text && !attempt?.error) {
      onDone();
      return;
    }
    setTried(true);
    const sent = { id: message.id, text: words, ask: false };
    notes.keep(message.id, { ...EMPTY_DRAFT, text: words, sent });
    const change = { note: note.id, message: message.id, text: words };
    mutate({ kind: 'edit', ...change }, { onSuccess: onDone });
  }

  return (
    <form className={styles.edit} onSubmit={save}>
      <textarea
        className={`${ui.textarea} ${styles.message}`}
        aria-label="Edit message"
        maxLength={MAX_MESSAGE}
        autoFocus
        disabled={pending}
        value={text}
        onChange={({ target }) => write(target.value)}
      />
      {attempt?.error && tried && (
        <p className={ui.error} role="alert">
          {attempt.error} What you wrote is kept here.
        </p>
      )}
      <div className={styles.entryActions}>
        <button
          type="submit"
          className={ui.button}
          disabled={words === '' || pending}
        >
          Save change
        </button>
        <button
          type="button"
          className={ui.quiet}
          disabled={pending}
          onClick={() => {
            notes.drop(message.id);
            onDone();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

interface AnswerProps {
  note: Note;
  question: NoteQuestion;
  /** It is being asked again. */
  pending: boolean;
  onAskAgain: () => void;
  onGoDeeper: () => void;
}

function Answer({
  note,
  question,
  pending,
  onAskAgain,
  onGoDeeper,
}: AnswerProps) {
  if (question.status === 'answered') {
    return (
      <div className={styles.answer}>
        <p className={ui.meta}>Claude</p>
        <InertMarkdown
          className={styles.answerText}
          markdown={question.answer_markdown ?? ''}
        />
        <button type="button" className={ui.quiet} onClick={onGoDeeper}>
          Go deeper
          <Icon name="arrow" size={18} />
        </button>
      </div>
    );
  }
  if (question.status === 'failed') {
    return (
      <div className={styles.answer}>
        <p className={ui.notice}>
          {question.error_message ?? 'Claude couldn’t answer this.'}
        </p>
        <button
          type="button"
          className={ui.button}
          disabled={pending || openQuestion(note) !== null}
          onClick={onAskAgain}
        >
          Ask again
        </button>
      </div>
    );
  }
  return <Waiting note={note} question={question} />;
}

function Waiting({ note, question }: Pick<AnswerProps, 'note' | 'question'>) {
  const { api, now, pollMs } = useServices();
  const timeZone = useTimeZone();
  // Only the server knows whether anyone is there to answer.
  const status = useQuery({
    queryKey: keys.notesStatus,
    queryFn: ({ signal }) => api.getNotesStatus(signal),
    staleTime: 0,
    refetchInterval: notesPollInterval([note], now(), pollMs),
  });
  const reason = waitingReason(question, status.data?.worker, now(), timeZone);
  return (
    <div className={styles.answer}>
      <InkLine />
      <p className={styles.waiting} role="status">
        {reason ??
          'Claude is answering. You can read on, or leave and come back.'}
      </p>
    </div>
  );
}
