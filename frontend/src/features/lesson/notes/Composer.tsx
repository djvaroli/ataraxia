/** Where the owner writes in a note, or to Claude about it. */
import { type FormEvent, type KeyboardEvent, useRef, useState } from 'react';
import ui from '../../../components/ui.module.css';
import type { Note, Passage } from '../../../lib/api';
import { choose, EMPTY_DRAFT, type, type Draft } from '../../../lib/drafts';
import { usesTouch } from '../../../lib/media';
import { EXPLAIN, openQuestion, repliesGoToClaude } from '../../../lib/notes';
import styles from './notes.module.css';
import type { Writing } from './openNotes';
import type { LessonNotes } from './useLessonNotes';

/** The longest message the API stores. */
export const MAX_MESSAGE = 10_000;

interface ComposerProps {
  notes: LessonNotes;
  /** The ID of the note, which is not stored before its first message. */
  id: string;
  note: Note | undefined;
  passage: Passage | null;
  writing: Writing | undefined;
  /** Something is typed. */
  onBegin: () => void;
}

export function Composer({
  notes,
  id,
  note,
  passage,
  writing,
  onBegin,
}: ComposerProps) {
  const textRef = useRef<HTMLTextAreaElement>(null);
  const lastQuestion = note?.messages.findLast(({ question }) => question)?.id;
  // An empty box is not a draft. Whether it asks is remembered; null is as usual.
  const [blank, setBlank] = useState({
    text: '',
    ask: writing?.ask ?? null,
    lastQuestion,
  });
  if (lastQuestion !== blank.lastQuestion) {
    // A yes was for one question, which has arrived, even if it was cleared here.
    const ask = blank.ask === false ? false : null;
    setBlank({ ...blank, lastQuestion, ask });
  }
  const draft: Draft = notes.drafts[id] ?? {
    ...EMPTY_DRAFT,
    text: blank.text,
    ask: blank.ask,
  };
  const attempt = notes.attempts.get(id);
  // The mark is stored on its own, and typing need not wait for that.
  const pending = attempt?.pending === true && attempt.message;

  const typed = draft.text.trim() !== '';
  const usual = blank.ask ?? (note !== undefined && repliesGoToClaude(note));
  const asks = draft.ask ?? usual;
  const isFirst = !note?.messages.length;
  const explains = asks && isFirst && passage !== null;
  const waiting = asks && note !== undefined && openQuestion(note) !== null;
  const ready = !pending && !waiting && (typed || explains);

  function write(text: string) {
    const next = type(draft, text, usual);
    const cleared = text.trim() === '';
    // Cleared, it still asks or does not, where that is not as usual or was tried before.
    const stays = cleared && (next.ask !== usual || draft.sent !== null);
    const ask = stays ? next.ask : blank.ask;
    setBlank({ ...blank, text: cleared ? text : '', ask });
    notes.keep(id, { ...next, passage });
    onBegin();
  }

  function address(ask: boolean) {
    setBlank({ ...blank, ask });
    notes.keep(id, { ...choose(draft, ask), passage });
  }

  function submit() {
    if (!ready) return;
    const text = typed ? draft.text : EXPLAIN;
    notes.send(id, { ...draft, passage, text, ask: asks });
    setBlank({ ...blank, text: '', ask: null });
    // Ready for more, or without a keyboard in the way of what comes.
    if (usesTouch()) textRef.current?.blur();
    else textRef.current?.focus();
  }

  let action = asks ? 'Ask' : 'Save note';
  if (explains && !typed) action = 'Explain';
  if (pending) action = 'Saving…';
  return (
    <form
      className={styles.composer}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={textRef}
        className={`${ui.textarea} ${styles.message}`}
        aria-label={asks ? 'Message to Claude' : 'Message'}
        placeholder={placeholder(asks, explains, isFirst)}
        rows={2}
        maxLength={MAX_MESSAGE}
        autoFocus={writing !== undefined}
        readOnly={pending}
        value={draft.text}
        onChange={(event) => write(event.target.value)}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          }
        }}
      />
      {waiting && (
        <p className={ui.notice}>
          Claude is still on your last question. Ask the next one after the
          answer, or save this as a note.
        </p>
      )}
      {attempt?.error && typed && (
        <p className={ui.error} role="alert">
          {attempt.error} What you wrote is kept here.
        </p>
      )}
      <div className={styles.composerRow}>
        <label className={styles.switch}>
          <input
            type="checkbox"
            role="switch"
            checked={asks}
            disabled={pending}
            onChange={(event) => address(event.target.checked)}
          />
          Ask Claude
        </label>
        <button type="submit" className={ui.primary} disabled={!ready}>
          {action}
        </button>
      </div>
    </form>
  );
}

function placeholder(asks: boolean, explains: boolean, isFirst: boolean) {
  if (explains) return 'Your question, or nothing to have it explained';
  if (asks) return isFirst ? 'Your question' : 'Reply to Claude';
  return 'A note to yourself, or @ai and a question';
}
