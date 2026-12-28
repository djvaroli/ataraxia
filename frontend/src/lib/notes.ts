/** What notes and questions to Claude mean to the reader. Rules are in `docs/notes.md`. */
import type {
  Note,
  NoteMessage,
  NoteQuestion,
  Passage,
  WorkerStatus,
} from './api';
import { excerpt, formatTime } from './format';
import { DEFERRED_POLL_MS, deferredUntil, isActive } from './jobs';

/** What the Explain button asks. */
export const EXPLAIN = 'Explain this';

/** The longest question a follow-up lesson accepts. */
const FOLLOW_UP_MAX = 500;

/**
 * Whether typed text is meant for Claude, by an `@ai` in it, and what it says without
 * one that only addresses it: "@ai why?" and "why? @ai" both ask "why?".
 */
export function readMessage(typed: string): { text: string; asks: boolean } {
  if (!/(?:^|\s)@ai(?![\p{L}\p{N}_])/iu.test(typed)) {
    return { text: typed.trim(), asks: false };
  }
  const text = typed
    .replace(/^\s*@ai(?![\p{L}\p{N}_])[\s,:]*/iu, '')
    .replace(/\s+@ai(?=[\s?!.]*$)/iu, '')
    .trim();
  return { text, asks: true };
}

/** The question in a note that Claude has not answered yet: at most one. */
export function openQuestion(note: Pick<Note, 'messages'>): NoteMessage | null {
  return (
    note.messages.find(({ question }) => question && isActive(question)) ?? null
  );
}

/** After an answer the note is a conversation: what is written next asks Claude. */
export function repliesGoToClaude(note: Pick<Note, 'messages'>): boolean {
  const answered = note.messages.some(
    ({ question }) => question?.status === 'answered',
  );
  return answered && !openQuestion(note);
}

/** How often to look for answers: like `todayPollInterval`, never without a question. */
export function notesPollInterval(
  notes: readonly Pick<Note, 'messages'>[] | undefined,
  now: Date,
  pollMs: number,
): number | false {
  const waiting = (notes ?? []).flatMap((note) => {
    const question = openQuestion(note)?.question;
    return question ? [question] : [];
  });
  if (waiting.length === 0) return false;
  return waiting.every((question) => deferredUntil(question, now))
    ? DEFERRED_POLL_MS
    : pollMs;
}

/** Why an answer takes longer than usual, or null while Claude is at it. */
export function waitingReason(
  question: NoteQuestion,
  worker: WorkerStatus | undefined,
  now: Date,
  timeZone: string | undefined,
): string | null {
  if (worker && !worker.online) {
    return 'The worker isn’t running, so the answer comes after it starts again.';
  }
  const next = deferredUntil(question, now);
  if (!next) return null;
  const reason =
    question.error_code === 'claude_usage_limit'
      ? 'Claude’s usage limit was reached.'
      : 'Claude couldn’t answer yet.';
  return `${reason} Next try at ${formatTime(next, timeZone)}.`;
}

/** The question for a lesson that goes on from one in a note, ready to be edited. */
export function followUpQuestion(
  question: string,
  passage: Passage | null,
): string {
  const about = (before: string, after: string) => {
    const room = FOLLOW_UP_MAX - before.length - after.length;
    return `${before}${excerpt(passage?.quote ?? '', room)}${after}`;
  };
  if (!passage) return excerpt(question, FOLLOW_UP_MAX);
  if (question === EXPLAIN) return about('Explain “', '” in depth.');
  const enoughRoom = question.length < FOLLOW_UP_MAX - 60;
  return enoughRoom
    ? about(`${question}\n\nAbout “`, '”')
    : excerpt(question, FOLLOW_UP_MAX);
}
