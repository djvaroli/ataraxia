/**
 * Text typed in notes that the server has not confirmed. It is kept in the browser, so
 * that neither a failed request nor leaving the page loses it.
 */
import type { Note, Passage } from './api';
import { EXPLAIN, readMessage } from './notes';

export interface SentMessage {
  id: string;
  text: string;
  ask: boolean;
}

export interface Draft {
  /** What a note that is not stored yet is about; null for the lesson as a whole. */
  passage: Passage | null;
  /** The owner chose to mark the passage, whether or not anything is written. */
  highlight: boolean;
  text: string;
  /** Whether it asks Claude: settled once something is typed, and null before. */
  ask: boolean | null;
  /** What `ask` is again without the `@ai` in the text; null when there is none. */
  otherwise: boolean | null;
  /** The message as last sent. Sent again, it keeps its ID and so adds no copy. */
  sent: SentMessage | null;
}

/** Drafts by the ID of their note, or of the message they change. */
export type Drafts = Readonly<Record<string, Draft>>;

export const EMPTY_DRAFT: Draft = {
  passage: null,
  highlight: false,
  text: '',
  ask: null,
  otherwise: null,
  sent: null,
};

/** Whether there is nothing in a draft to lose. */
export function isEmpty(draft: Draft): boolean {
  return !draft.highlight && draft.text.trim() === '';
}

/**
 * The draft with other text. Whether it asks Claude is settled when typing begins: by the
 * owner's choice, or else by what is `usual` then, whatever arrives later. An `@ai` in it
 * asks Claude until it is taken out or the owner says no.
 */
export function type(draft: Draft, text: string, usual: boolean): Draft {
  const ask = draft.ask ?? usual;
  const { asks } = readMessage(text);
  if (asks && draft.otherwise === null) {
    return { ...draft, text, ask: true, otherwise: ask };
  }
  if (!asks && draft.otherwise !== null) {
    return { ...draft, text, ask: draft.otherwise, otherwise: null };
  }
  return { ...draft, text, ask };
}

/** The draft as a question to Claude, or not, as the owner says. */
export function choose(draft: Draft, ask: boolean): Draft {
  return { ...draft, ask, otherwise: draft.otherwise === null ? null : ask };
}

/** The draft with the message to send for it: again, or for the first time. */
export function prepare(
  draft: Draft,
  newId: () => string,
): Draft & { sent: SentMessage } {
  const { sent } = draft;
  const ask = draft.ask === true;
  const text = words(draft.text, ask);
  // It may have arrived. A plain message can be stored again with more after it; other
  // words would replace it, and a question stays as it was.
  const same =
    sent?.ask === ask &&
    (ask ? text === sent.text : text.startsWith(sent.text));
  return { ...draft, sent: { id: same ? sent.id : newId(), text, ask } };
}

/** What a message says, without the `@ai` that hands it to Claude. */
function words(typed: string, ask: boolean): string {
  return ask ? readMessage(typed).text || EXPLAIN : typed.trim();
}

/** Whether the server has everything in a draft, found under `key`. */
export function isStored(
  key: string,
  draft: Draft,
  notes: readonly Note[],
): boolean {
  const messages = notes.flatMap((note) => note.messages);
  const changed = messages.find(({ id }) => id === key);
  if (changed) return changed.text === draft.text.trim();
  if (!notes.some(({ id }) => id === key)) return false;
  if (draft.text.trim() === '') return true;
  const { sent } = draft;
  return (
    sent !== null &&
    sent.text === words(draft.text, sent.ask) &&
    messages.some(({ id, text }) => id === sent.id && text === sent.text)
  );
}

export interface DraftStore {
  /** A lesson's drafts: the same object, with the same drafts, until one changes. */
  of: (lessonId: string) => Drafts;
  save: (lessonId: string, key: string, draft: Draft) => void;
  drop: (lessonId: string, key: string) => void;
  /** Drop those that are done with. */
  settle: (
    lessonId: string,
    isDone: (key: string, draft: Draft) => boolean,
  ) => void;
  /** Take over what another tab stored. True when a draft is gone. */
  sync: (event: Pick<StorageEvent, 'key' | 'newValue'>) => boolean;
  /** How many are stored, for all lessons. */
  count: () => number;
  /** Drop those of all lessons. */
  clear: () => void;
  subscribe: (listener: () => void) => () => void;
}

type DraftStorage = Pick<
  Storage,
  'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'
>;

const PREFIX = 'ataraxia.draft.';

/** Drafts last as long as the page, and with `storage` that works, longer. */
export function createDraftStore(storage: DraftStorage | null): DraftStore {
  const lessons = new Map<string, Drafts>();
  const listeners = new Set<() => void>();
  // One entry for each draft, so that two tabs do not overwrite each other's.
  const prefix = (lessonId: string) => `${PREFIX}${lessonId}.`;

  /** The names of the stored entries that begin like this. */
  const names = (start: string): string[] => {
    const found: string[] = [];
    for (let index = 0; index < (storage?.length ?? 0); index += 1) {
      const name = storage?.key(index);
      if (name?.startsWith(start)) found.push(name);
    }
    return found;
  };

  const stored = (lessonId: string): Drafts => {
    const drafts: Record<string, Draft> = {};
    for (const name of names(prefix(lessonId))) {
      const draft = parse(storage?.getItem(name) ?? '');
      if (draft) drafts[name.slice(prefix(lessonId).length)] = draft;
    }
    return drafts;
  };
  const of = (lessonId: string): Drafts => {
    let drafts = lessons.get(lessonId);
    if (!drafts) {
      drafts = attempt(() => stored(lessonId)) ?? {};
      lessons.set(lessonId, drafts);
    }
    return drafts;
  };
  const change = (lessonId: string, drafts: Drafts) => {
    lessons.set(lessonId, drafts);
    for (const listener of listeners) listener();
  };
  const drop = (lessonId: string, key: string) => {
    const { [key]: dropped, ...left } = of(lessonId);
    if (!dropped) return;
    attempt(() => storage?.removeItem(prefix(lessonId) + key));
    change(lessonId, left);
  };

  return {
    of,
    save: (lessonId, key, draft) => {
      const value = JSON.stringify(draft);
      attempt(() => storage?.setItem(prefix(lessonId) + key, value));
      change(lessonId, { ...of(lessonId), [key]: draft });
    },
    drop,
    settle: (lessonId, isDone) => {
      for (const [key, draft] of Object.entries(of(lessonId))) {
        if (isDone(key, draft)) drop(lessonId, key);
      }
    },
    sync: ({ key: name, newValue }) => {
      let gone = false;
      for (const [lessonId, drafts] of lessons) {
        if (!name?.startsWith(prefix(lessonId))) continue;
        const key = name.slice(prefix(lessonId).length);
        const { [key]: replaced, ...others } = drafts;
        const draft = parse(newValue ?? '');
        if (draft) change(lessonId, { ...others, [key]: draft });
        else if (replaced) {
          change(lessonId, others);
          gone = true;
        }
      }
      return gone;
    },
    count: () => attempt(() => names(PREFIX).length) ?? 0,
    clear: () => {
      attempt(() => names(PREFIX).forEach((name) => storage?.removeItem(name)));
      for (const lessonId of lessons.keys()) change(lessonId, {});
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The browser's storage, which throws when it is blocked. */
export function browserStorage(): DraftStorage | null {
  return attempt(() => window.localStorage) ?? null;
}

function attempt<T>(action: () => T): T | undefined {
  try {
    return action();
  } catch {
    return undefined;
  }
}

function parse(text: string): Draft | undefined {
  const value = attempt(() => JSON.parse(text) as unknown);
  return isDraft(value) ? value : undefined;
}

function isDraft(value: unknown): value is Draft {
  const draft = fields<Draft>(value);
  return (
    typeof draft.text === 'string' &&
    typeof draft.highlight === 'boolean' &&
    (draft.passage === null || isPassage(draft.passage)) &&
    [draft.ask, draft.otherwise].every(
      (choice) => choice === null || typeof choice === 'boolean',
    ) &&
    (draft.sent === null ||
      typeof fields<SentMessage>(draft.sent).id === 'string')
  );
}

function isPassage(value: unknown): value is Passage {
  const passage = fields<Passage>(value);
  const { quote, prefix, suffix, paragraph } = passage;
  return (
    [quote, prefix, suffix, paragraph].every(
      (text) => typeof text === 'string',
    ) &&
    typeof passage.start === 'number' &&
    typeof passage.paragraph_index === 'number'
  );
}

function fields<T>(value: unknown): Partial<Record<keyof T, unknown>> {
  return typeof value === 'object' && value !== null ? value : {};
}
