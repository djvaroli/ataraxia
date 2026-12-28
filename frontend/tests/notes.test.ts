import { describe, expect, test } from 'vitest';
import type {
  Note,
  NoteMessage,
  NoteQuestion,
  Passage,
  WorkerStatus,
} from '../src/lib/api';
import {
  choose,
  createDraftStore,
  isStored,
  prepare,
  type,
  type Draft,
} from '../src/lib/drafts';
import {
  followUpQuestion,
  notesPollInterval,
  openQuestion,
  readMessage,
  repliesGoToClaude,
  waitingReason,
} from '../src/lib/notes';

const NOW = new Date('2026-11-24T10:00:00Z');

function question(fields: Partial<NoteQuestion> = {}): NoteMessage {
  return {
    id: 'm-1',
    text: 'Why?',
    created_at: NOW.toISOString(),
    edited_at: null,
    question: {
      status: 'queued',
      answer_markdown: null,
      title: null,
      unread: false,
      attempts: 0,
      error_code: null,
      error_message: null,
      queued_at: NOW.toISOString(),
      next_attempt_at: null,
      started_at: null,
      finished_at: null,
      model: null,
      prompt_version: null,
      ...fields,
    },
  };
}

const plain: NoteMessage = { ...question(), id: 'm-2', question: null };
const note = (...messages: NoteMessage[]) => ({ messages }) as Note;
const answered = question({ status: 'answered', answer_markdown: 'Because.' });

describe('@ai', () => {
  test.each([
    ['@ai why is this grey?', 'why is this grey?'],
    ['  @AI: why?', 'why?'],
    ['why is this grey? @ai', 'why is this grey?'],
    ['why is this grey @ai?', 'why is this grey?'],
    ['why,\n@ai\n', 'why,'],
    ['hey @ai why is this', 'hey @ai why is this'],
    ['@ai', ''],
  ])('in %j asks Claude %j', (typed, text) => {
    expect(readMessage(typed)).toEqual({ text, asks: true });
  });

  test.each(['why is this grey?', 'mail me@ai.example', 'the @aircraft', ''])(
    'is not in %j',
    (typed) => {
      expect(readMessage(typed)).toEqual({ text: typed, asks: false });
    },
  );
});

describe('a note', () => {
  test('has the question that waits for its answer', () => {
    expect(openQuestion(note(answered, plain))).toBeNull();
    const waiting = question({ status: 'running' });
    expect(openQuestion(note(answered, waiting, plain))).toBe(waiting);
  });

  test('sends replies to Claude once there is an answer', () => {
    expect(repliesGoToClaude(note(plain))).toBe(false);
    expect(repliesGoToClaude(note(question({ status: 'failed' })))).toBe(false);
    expect(repliesGoToClaude(note(answered, plain))).toBe(true);
    // One question at a time.
    expect(repliesGoToClaude(note(answered, question()))).toBe(false);
  });
});

describe('waiting for an answer', () => {
  const later = question({
    error_code: 'claude_usage_limit',
    next_attempt_at: '2026-11-24T10:30:00Z',
  });
  const worker = { online: true } as WorkerStatus;

  test('polls only while an answer can come, and rarely until a later try', () => {
    const interval = (...notes: Note[]) => notesPollInterval(notes, NOW, 4000);
    expect(notesPollInterval(undefined, NOW, 4000)).toBe(false);
    expect(interval(note(answered, plain), note())).toBe(false);
    expect(interval(note(answered), note(question()))).toBe(4000);
    expect(interval(note(later))).toBe(60_000);
    expect(interval(note(later), note(question()))).toBe(4000);
  });

  test('says why it takes longer than usual', () => {
    const reason = (message: NoteMessage, status?: WorkerStatus) =>
      waitingReason(message.question!, status, NOW, 'Europe/Paris');
    expect(reason(question(), worker)).toBeNull();
    expect(reason(question(), undefined)).toBeNull();
    expect(reason(later, worker)).toBe(
      'Claude’s usage limit was reached. Next try at 11:30.',
    );
    expect(reason(question(), { ...worker, online: false })).toMatch(
      /worker isn’t running/,
    );
  });
});

describe('going deeper from an answer', () => {
  const passage = { quote: 'The wall is \\(x^2\\)\nnot white.' } as Passage;

  test('takes the question and the passage along', () => {
    expect(followUpQuestion('Why?', passage)).toBe(
      'Why?\n\nAbout “The wall is \\(x^2\\) not white.”',
    );
    expect(followUpQuestion('Explain this', passage)).toBe(
      'Explain “The wall is \\(x^2\\) not white.” in depth.',
    );
    expect(followUpQuestion('Why?', null)).toBe('Why?');
  });

  test('fits what a follow-up accepts', () => {
    const long = { quote: 'colour 𝒳 '.repeat(200) } as Passage;
    for (const text of ['Why?', 'Explain this', 'why '.repeat(300)]) {
      const asked = followUpQuestion(text, long);
      expect(asked.length).toBeLessThanOrEqual(500);
      expect(asked.length).toBeGreaterThan(400);
      expect(() => encodeURIComponent(asked)).not.toThrow();
    }
  });
});

const draft = (text: string, fields: Partial<Draft> = {}): Draft => ({
  passage: null,
  highlight: false,
  text,
  ask: null,
  otherwise: null,
  sent: null,
  ...fields,
});

describe('typing a message', () => {
  const typed = (from: Draft, ...texts: string[]) =>
    texts.reduce((before, text) => type(before, text, false), from);

  test('settles whether it asks Claude by what is usual at that moment', () => {
    expect(type(draft(''), 'S', true).ask).toBe(true);
    const begun = type(draft(''), 'S', false);
    expect(begun.ask).toBe(false);
    expect(type(begun, 'So', true).ask).toBe(false);
    expect(type(draft('', { ask: true }), 'S', false).ask).toBe(true);
  });

  test('asks Claude with an @ai, and goes back to what it was without it', () => {
    for (const ask of [true, false]) {
      const called = typed(draft('why ', { ask }), 'why @ai', 'why @ai now');
      expect(called.ask).toBe(true);
      expect(typed(called, 'why now').ask).toBe(ask);
    }
  });

  test('leaves the last word to the owner', () => {
    const called = typed(draft(''), '@ai');
    for (const ask of [true, false]) {
      const chosen = typed(choose(called, ask), '@ai why');
      expect(chosen.ask).toBe(ask);
      expect(typed(chosen, 'why').ask).toBe(ask);
    }
  });
});

describe('sending a message', () => {
  const ids = ['new-1', 'new-2'];
  const newId = () => ids[0];

  test('sends the words without the @ai, and Explain without words', () => {
    const sent = (typed: string, ask: boolean) =>
      prepare(draft(typed, { ask }), newId).sent;
    expect(sent(' @ai why? ', true)).toEqual({
      id: 'new-1',
      text: 'why?',
      ask: true,
    });
    expect(sent('@ai', true)?.text).toBe('Explain this');
    expect(sent(' @ai why? ', false)?.text).toBe('@ai why?');
  });

  test('keeps the ID when tried again, so that no copy is added', () => {
    const first = prepare(draft('One', { ask: false }), () => 'id-1');
    const again = (text: string, ask: boolean) =>
      prepare({ ...first, text, ask }, () => 'id-2').sent;
    expect(again('One', false)?.id).toBe('id-1');
    // More words change the message, if it did arrive. Other words must not.
    expect(again('One more', false)).toEqual({
      id: 'id-1',
      text: 'One more',
      ask: false,
    });
    expect(again('Two', false)?.id).toBe('id-2');
    // A question cannot be changed, nor a message become one.
    expect(again('One', true)?.id).toBe('id-2');
    const question = prepare(draft('Why?', { ask: true }), () => 'id-1');
    const retried = (text: string) =>
      prepare({ ...question, text }, () => 'id-2').sent?.id;
    expect([retried('Why?'), retried('Why not?')]).toEqual(['id-1', 'id-2']);
  });
});

describe('a draft', () => {
  const stored = (...messages: NoteMessage[]) => [
    { id: 'n-1', messages } as Note,
  ];

  test('is done with once the server has its message', () => {
    const sent = { id: 'm-1', text: 'Why?', ask: true };
    const waiting = draft('@ai Why?', { sent });
    expect(isStored('n-1', waiting, [])).toBe(false);
    expect(isStored('n-1', waiting, stored(plain))).toBe(false);
    expect(isStored('n-1', waiting, stored(question()))).toBe(true);
    const goneOn = { ...waiting, text: '@ai Why? And how?' };
    expect(isStored('n-1', goneOn, stored(question()))).toBe(false);
    expect(isStored('n-1', draft('Never sent'), stored())).toBe(false);
  });

  test('of a change is done with once the message says it', () => {
    expect(isStored('m-2', draft('Why?'), stored(plain))).toBe(true);
    expect(isStored('m-2', draft('Because.'), stored(plain))).toBe(false);
  });

  test('of a highlight is done with once the note is there', () => {
    const highlight = draft('', { highlight: true });
    expect(isStored('n-1', highlight, [])).toBe(false);
    expect(isStored('n-1', highlight, stored())).toBe(true);
    const written = { ...highlight, text: 'And this' };
    expect(isStored('n-1', written, stored())).toBe(false);
  });
});

describe('drafts', () => {
  /** What another visit finds, after a reload. */
  const reloaded = (lessonId: string) =>
    createDraftStore(localStorage).of(lessonId);

  test('are kept for each lesson until they are dropped', () => {
    const store = createDraftStore(localStorage);
    store.save('l-1', 'n-1', draft('One'));
    store.save('l-1', 'n-2', draft('Two'));
    store.save('l-2', 'n-3', draft('Three'));
    expect(reloaded('l-1')).toEqual({
      'n-1': draft('One'),
      'n-2': draft('Two'),
    });
    store.drop('l-1', 'n-1');
    expect(store.of('l-1')).toEqual({ 'n-2': draft('Two') });
    expect(reloaded('l-1')).toEqual({ 'n-2': draft('Two') });
    expect(reloaded('l-3')).toEqual({});
  });

  test('tell when they change, and are the same object until then', () => {
    const store = createDraftStore(localStorage);
    let changes = 0;
    const stop = store.subscribe(() => (changes += 1));
    const before = store.of('l-1');
    expect(store.of('l-1')).toBe(before);
    store.save('l-1', 'n-1', draft('One'));
    expect(store.of('l-1')).not.toBe(before);
    store.drop('l-1', 'n-1');
    store.drop('l-1', 'n-1');
    expect(changes).toBe(2);
    stop();
    store.save('l-1', 'n-1', draft('One'));
    expect(changes).toBe(2);
  });

  test('follow what another tab does with them', () => {
    const [here, there] = [1, 2].map(() => createDraftStore(localStorage));
    here.save('l-1', 'n-1', draft('One'));
    expect(there.of('l-1')).toEqual({ 'n-1': draft('One') });
    let changes = 0;
    there.subscribe(() => (changes += 1));
    /** What the browser tells the other tab about an entry. */
    const tell = (key: string) =>
      there.sync({ key, newValue: localStorage.getItem(key) });

    here.save('l-1', 'n-1', draft('One more'));
    const [key] = Object.keys(localStorage);
    tell(key);
    expect(there.of('l-1')).toEqual({ 'n-1': draft('One more') });
    here.drop('l-1', 'n-1');
    tell(key);
    expect(there.of('l-1')).toEqual({});
    expect(changes).toBe(2);
    // Not a draft, and not for a lesson that is open here.
    tell('something else');
    tell('ataraxia.draft.l-2.n-1');
    expect(changes).toBe(2);
  });

  test('can be counted and dropped all together', () => {
    localStorage.setItem('something else', '1');
    const store = createDraftStore(localStorage);
    store.save('l-1', 'n-1', draft('One'));
    createDraftStore(localStorage).save('l-2', 'n-2', draft('Two'));
    expect(store.count()).toBe(2);
    store.clear();
    expect(store.count()).toBe(0);
    expect(store.of('l-1')).toEqual({});
    expect(Object.keys(localStorage)).toEqual(['something else']);
  });

  test('that cannot be read are ignored', () => {
    createDraftStore(localStorage).save('l-1', 'n-1', draft('One'));
    const [key] = Object.keys(localStorage);
    for (const broken of ['{', 'null', '{"text": 3}', '[]']) {
      localStorage.setItem(key, broken);
      expect(reloaded('l-1')).toEqual({});
    }
  });

  test('last as long as the page without storage, or with a full one', () => {
    const refuse = () => {
      throw new DOMException('Full', 'QuotaExceededError');
    };
    const full = {
      length: 0,
      key: refuse,
      getItem: refuse,
      setItem: refuse,
      removeItem: refuse,
    };
    for (const storage of [full, null]) {
      const store = createDraftStore(storage);
      store.save('l-1', 'n-1', draft('One'));
      expect(store.of('l-1')).toEqual({ 'n-1': draft('One') });
      store.drop('l-1', 'n-1');
      expect(store.of('l-1')).toEqual({});
      store.save('l-1', 'n-1', draft('One'));
      store.clear();
      expect(store.of('l-1')).toEqual({});
      expect(store.count()).toBe(0);
    }
  });
});
