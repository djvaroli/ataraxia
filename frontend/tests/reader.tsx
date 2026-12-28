/** The reader with notes, for its tests: opening it, selecting words, and what it shows. */
import { act, screen, within } from '@testing-library/react';
import { FakeServer } from '../src/fake/server';
import type { Note, NoteMessage, Passage } from '../src/lib/api';
import { NOW, bodies, renderApp } from './render';

export const LESSON = 'l-vermeer';
export const WALL = 'not white at all';
export const NOTE = '00000000-0000-4000-8000-000000000001';
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** For `failNext`: the next request that stores something in a note. */
export const NOT_SAVED = {
  method: 'PUT',
  path: /\/notes\//,
  status: 503,
  code: 'unavailable',
  message: 'Ataraxia had a problem.',
} as const;

export const newServer = () =>
  new FakeServer({ now: () => NOW, scenario: 'ready' });

export async function openLesson(server = newServer(), query = '') {
  const view = renderApp({
    server,
    path: `/lessons/${LESSON}${query}`,
    pollMs: 10,
  });
  await screen.findByRole('heading', { level: 1 });
  return view;
}

/** Leave the page and come back, as a reload does. */
export async function reopen(view: Awaited<ReturnType<typeof openLesson>>) {
  view.unmount();
  return openLesson(view.server);
}

/** The words of the lesson that `quote` stands for, after `before`. */
export function passage(before: string, quote: string): Passage {
  const paragraph = before + quote;
  return {
    quote,
    prefix: before.slice(-40),
    suffix: '',
    start: 0,
    paragraph,
    paragraph_index: 0,
  };
}
export const wall = passage('The whitewashed wall is ', WALL);

export function message(id: string, text: string): NoteMessage {
  return {
    id: `00000000-0000-4000-8000-00000000000${id}`,
    text,
    created_at: NOW.toISOString(),
    edited_at: null,
    question: null,
  };
}

/** A lesson with one note on the wall. */
export function serverWithNote(fields: Partial<Note> = {}) {
  const server = newServer();
  server.notes.add({ id: NOTE, lesson_id: LESSON, passage: wall, ...fields });
  return server;
}

/** Ask in the note as the reader does, without the reader. */
export async function ask(server: FakeServer, id: string, text: string) {
  await server.fetch(`/api/v1/notes/${NOTE}/messages/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ text, ask: true }),
  });
}

export function textNode(words: string): Text {
  const walker = document.createTreeWalker(
    document.querySelector('article')!,
    NodeFilter.SHOW_TEXT,
  );
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.includes(words)) return node;
  }
  throw new Error(`“${words}” is not in the lesson`);
}

export function select(from: string, to = from) {
  const [first, last] = [textNode(from), textNode(to)];
  document
    .getSelection()!
    .setBaseAndExtent(
      first,
      first.data.indexOf(from),
      last,
      last.data.indexOf(to) + to.length,
    );
  act(() => void document.dispatchEvent(new Event('selectionchange')));
}

/** Select words and press one of the buttons that this brings up. */
export async function choose(
  user: Awaited<ReturnType<typeof openLesson>>['user'],
  action: string,
  from = WALL,
  to = from,
) {
  select(from, to);
  const bar = await screen.findByRole('toolbar', { name: 'Selected text' });
  await user.click(within(bar).getByRole('button', { name: action }));
}

export const marked = () =>
  [...document.querySelectorAll('mark')].map((mark) => mark.textContent);
export const mark = (words: string) =>
  screen.findByRole('button', { name: words });
export const panel = () =>
  screen.findByRole('complementary', { name: 'Notes' });
export const box = () => screen.getByRole('textbox', { name: /^message/i });
/** The switch that hands what is typed to Claude. */
export const toClaude = () =>
  screen.getByRole('switch', { name: 'Ask Claude' });
export const puts = (server: FakeServer) => bodies(server, 'PUT', /\/notes\//);
