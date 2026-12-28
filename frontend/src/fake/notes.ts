/**
 * The notes part of the in-memory API: the rules the reader relies on, as
 * `docs/notes.md` gives them.
 */
import type {
  Lesson,
  ListedNote,
  Note,
  NoteMessage,
  NotePage,
  NoteQuestion,
  NotesStatus,
  Passage,
  WorkerStatus,
} from '../lib/api';
import { deferredUntil, isActive } from '../lib/jobs';
import { asRecord, HttpError } from './http';

export interface FakeAnswer {
  title: string;
  markdown: string;
}

export const CANNED_ANSWER: FakeAnswer = {
  title: 'What this passage means',
  markdown:
    'In short, **the passage says what it seems to say**, and a real answer would ' +
    'take it apart here.\n\nThis one comes from the demo, which does not ask Claude.',
};

interface FakeNotesOptions {
  now: () => Date;
  lesson: (id: string) => Lesson;
  worker: () => WorkerStatus;
}

type Failed = NonNullable<NoteQuestion['error_code']>;

export class FakeNotes {
  /** How many more questions the day allows. */
  questionsLeft = 50;
  private readonly notes = new Map<string, Note>();
  private readonly options: FakeNotesOptions;
  private arrivals = 0;

  constructor(options: FakeNotesOptions) {
    this.options = options;
  }

  get(id: string): Note | undefined {
    return this.notes.get(id);
  }

  all(): Note[] {
    return [...this.notes.values()];
  }

  /** A note made before `day`; the real API chooses another one each day. */
  earlier(day: string): ListedNote | null {
    const note = this.all().find(({ local_date }) => local_date < day);
    return note ? this.listed(note) : null;
  }

  /** Store a note as if the owner had made it earlier. Its title and unread mark come
   * from the questions in it. */
  add(fields: Pick<Note, 'id' | 'lesson_id'> & Partial<Note>): Note {
    const now = this.now();
    const note: Note = {
      title: null,
      passage: null,
      created_at: now,
      updated_at: now,
      unread_at: null,
      local_date: now.slice(0, 10),
      messages: [],
      ...fields,
    };
    this.refresh(note);
    this.notes.set(note.id, note);
    return note;
  }

  /** Answer a note's open question, as the worker would. */
  answer(noteId: string, answer = CANNED_ANSWER): void {
    this.finish(noteId, {
      ...answered(answer),
      error_code: null,
      error_message: null,
    });
  }

  fail(noteId: string, code: Failed, message: string): void {
    this.finish(noteId, {
      status: 'failed',
      error_code: code,
      error_message: message,
    });
  }

  /** Put a note's open question off, as after a usage limit. */
  defer(noteId: string, code: Failed, until: string): void {
    const { question } = this.open(noteId);
    question.status = 'queued';
    question.error_code = code;
    question.next_attempt_at = until;
  }

  /** Move every open question one step, with a canned answer at the end. */
  advance(): void {
    for (const note of this.notes.values()) {
      const question = openQuestion(note)?.question;
      if (!question || deferredUntil(question, this.options.now())) continue;
      if (question.status === 'running') this.answer(note.id);
      else question.status = 'running';
    }
  }

  /** The response to a request for notes; undefined when it is for something else. */
  route(
    method: string,
    path: string,
    query: URLSearchParams,
    body: unknown,
  ): { body: unknown } | undefined {
    const update = asRecord(body);
    if (method === 'GET' && path === '/notes') {
      return { body: this.page(query) };
    }
    if (method === 'GET' && path === '/notes/status') {
      return { body: this.status() };
    }
    const [, lessonId, lessonNote] =
      /^\/lessons\/([^/]+)\/notes(?:\/([^/]+))?$/.exec(path) ?? [];
    if (lessonId) {
      const lesson = this.options.lesson(decodeURIComponent(lessonId));
      if (method === 'GET' && !lessonNote) {
        const own = this.all().filter((note) => note.lesson_id === lesson.id);
        return { body: own };
      }
      if (method === 'PUT' && lessonNote) {
        return { body: this.put(lesson.id, lessonNote, update) };
      }
    }
    const [, noteId, messageId, action] =
      /^\/notes\/([^/]+)(?:\/messages\/([^/]+))?(?:\/(retry|seen))?$/.exec(
        path,
      ) ?? [];
    if (!noteId) return undefined;
    if (method === 'DELETE' && !messageId) {
      this.notes.delete(noteId);
      return { body: undefined };
    }
    if (method === 'DELETE') {
      return { body: this.deleteMessage(noteId, messageId) };
    }
    const note = this.notes.get(noteId);
    if (!note) throw new HttpError(404, 'not_found', 'No such note.');
    if (method === 'PUT' && action === 'seen') this.seen(note, update);
    else if (method === 'PUT') this.putMessage(note, messageId, update);
    else if (method === 'POST' && action === 'retry')
      this.retry(note, messageId);
    else return undefined;
    return { body: note };
  }

  private now(): string {
    return this.options.now().toISOString();
  }

  private listed(note: Note): ListedNote {
    const { title, subject } = this.options.lesson(note.lesson_id);
    return { ...note, lesson_title: title, subject };
  }

  private page(query: URLSearchParams): NotePage {
    const [kind, subject] = [query.get('kind'), query.get('subject')];
    const q = query.get('q')?.toLowerCase();
    const found = this.all()
      .map((note) => this.listed(note))
      .filter((note) => {
        if (query.get('unread') === 'true' && !note.unread_at) return false;
        if (subject && note.subject !== subject) return false;
        if (q && !textOf(note).toLowerCase().includes(q)) return false;
        return !kind || kindsOf(note).includes(kind);
      })
      .sort(
        (a, b) =>
          b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id),
      );
    const start = Number(query.get('cursor') ?? 0);
    const end = start + Number(query.get('limit') ?? 20);
    return {
      items: found.slice(start, end),
      next_cursor: end < found.length ? String(end) : null,
    };
  }

  private status(): NotesStatus {
    const notes = this.all();
    return {
      unread: notes.filter((note) => note.unread_at).length,
      waiting: notes.filter(openQuestion).length,
      worker: this.options.worker(),
    };
  }

  private put(
    lessonId: string,
    id: string,
    update: Record<string, unknown>,
  ): Note {
    const passage = (update.passage ?? null) as Passage | null;
    const message = update.message ? asRecord(update.message) : null;
    if (!passage && !message) {
      throw new HttpError(
        422,
        'validation_failed',
        'Mark a passage or write something.',
      );
    }
    const stored = this.notes.get(id);
    if (
      stored &&
      (stored.lesson_id !== lessonId ||
        JSON.stringify(stored.passage) !== JSON.stringify(passage))
    ) {
      throw new HttpError(409, 'conflict', 'This note is on another passage.');
    }
    const note = stored ?? this.add({ id, lesson_id: lessonId, passage });
    if (message) this.putMessage(note, String(message.id), message);
    return note;
  }

  private putMessage(
    note: Note,
    id: string,
    update: Record<string, unknown>,
  ): void {
    const text = String(update.text);
    const ask = update.ask === true;
    const stored = note.messages.find((message) => message.id === id);
    if (stored && !stored.question && !ask) {
      if (stored.text === text) return;
      stored.text = text;
      stored.edited_at = this.now();
      return;
    }
    if (stored) {
      if (stored.question && ask && stored.text === text) return;
      throw new HttpError(
        409,
        'conflict',
        'A question cannot be changed after it is asked.',
      );
    }
    if (ask && openQuestion(note)) {
      throw new HttpError(
        409,
        'conflict',
        'Claude has not answered the last question yet.',
      );
    }
    const now = this.now();
    note.messages.push({
      id,
      text,
      created_at: now,
      edited_at: null,
      question: ask ? newQuestion(now) : null,
    });
    note.updated_at = now;
    if (ask) this.spendQuestion(note);
  }

  /** A question over the daily limit is kept as failed. */
  private spendQuestion(note: Note): void {
    if (this.questionsLeft > 0) {
      this.questionsLeft -= 1;
      return;
    }
    this.fail(
      note.id,
      'daily_limit',
      'Today’s questions are used up. Ask it again tomorrow.',
    );
  }

  private retry(note: Note, id: string): void {
    const message = note.messages.find((item) => item.id === id);
    if (message?.question?.status !== 'failed' || openQuestion(note)) {
      throw new HttpError(
        409,
        'conflict',
        'Only a failed question can be asked again.',
      );
    }
    if (this.questionsLeft <= 0) {
      throw new HttpError(
        429,
        'daily_limit',
        'Today’s questions are used up. Ask it again tomorrow.',
      );
    }
    this.questionsLeft -= 1;
    message.question = newQuestion(this.now());
    this.refresh(note);
  }

  private seen(note: Note, update: Record<string, unknown>): void {
    const through = String(update.through);
    for (const { question } of note.messages) {
      if (question?.finished_at && question.finished_at <= through) {
        question.unread = false;
      }
    }
    this.refresh(note);
  }

  private deleteMessage(noteId: string, id: string): Note | null {
    const note = this.notes.get(noteId);
    if (!note) return null;
    note.messages = note.messages.filter((message) => message.id !== id);
    if (!note.passage && note.messages.length === 0) {
      this.notes.delete(noteId);
      return null;
    }
    this.refresh(note);
    return note;
  }

  private open(noteId: string): { note: Note; question: NoteQuestion } {
    const note = this.notes.get(noteId);
    const question = note && openQuestion(note)?.question;
    if (!question) throw new Error(`No open question in ${noteId}`);
    return { note, question };
  }

  private finish(noteId: string, fields: Partial<NoteQuestion>): void {
    const { note, question } = this.open(noteId);
    // Finer than JavaScript's milliseconds, as the server's times are.
    this.arrivals += 1;
    const time = this.now().replace(
      'Z',
      `${String(this.arrivals).padStart(3, '0')}Z`,
    );
    Object.assign(question, fields, {
      unread: true,
      finished_at: time,
      next_attempt_at: null,
    });
    note.updated_at = time;
    this.refresh(note);
  }

  /** The title and the unread mark of a note are those of its questions. */
  private refresh(note: Note): void {
    const questions = note.messages.flatMap(({ question }) => question ?? []);
    note.title = questions.find(({ title }) => title)?.title ?? null;
    note.unread_at =
      questions
        .filter(({ unread }) => unread)
        .map(({ finished_at }) => finished_at)
        .sort()
        .at(-1) ?? null;
  }
}

/** Everything a search looks at. */
function textOf(note: ListedNote): string {
  return [
    note.lesson_title,
    note.passage?.quote,
    ...note.messages.flatMap(({ text, question }) => [
      text,
      question?.title,
      question?.answer_markdown,
    ]),
  ].join('\n');
}

function kindsOf({ messages }: Note): string[] {
  if (messages.length === 0) return ['highlight'];
  return messages.map(({ question }) => (question ? 'question' : 'note'));
}

function openQuestion(note: Note): NoteMessage | undefined {
  return note.messages.find(({ question }) => question && isActive(question));
}

function answered(answer: FakeAnswer): Partial<NoteQuestion> {
  return {
    status: 'answered',
    answer_markdown: answer.markdown,
    title: answer.title,
    model: 'claude-opus-5-5',
    prompt_version: 'answer-1',
  };
}

/** A question that was asked and answered `at` the same time. */
export function answeredQuestion(
  at: string,
  answer: FakeAnswer,
  unread = false,
): NoteQuestion {
  return {
    ...newQuestion(at),
    ...answered(answer),
    unread,
    attempts: 1,
    finished_at: at,
  };
}

function newQuestion(now: string): NoteQuestion {
  return {
    status: 'queued',
    answer_markdown: null,
    title: null,
    unread: false,
    attempts: 0,
    error_code: null,
    error_message: null,
    queued_at: now,
    next_attempt_at: null,
    started_at: null,
    finished_at: null,
    model: null,
    prompt_version: null,
  };
}
