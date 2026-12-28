/** Finding notes again: the Notes page, its tab, and the earlier note on Today. */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import katex from 'katex';
import { BrowserRouter } from 'react-router';
import { describe, expect, test, vi } from 'vitest';
import { App } from '../src/app/App';
import { answeredQuestion } from '../src/fake/notes';
import type { FakeServer } from '../src/fake/server';
import type { Note } from '../src/lib/api';
import { createLocalAuth } from '../src/lib/auth';
import {
  LESSON,
  NOTE,
  WALL,
  ask,
  mark,
  message,
  newServer,
  panel,
  serverWithNote,
  wall,
} from './reader';
import { renderApp } from './render';

const HASH = 'l-hash';

/** Store a note that last changed at this hour of the day before. */
function add(
  server: FakeServer,
  id: string,
  hour: number,
  fields: Pick<Note, 'lesson_id'> & Partial<Note>,
) {
  const updated_at = `2026-11-23T${String(hour).padStart(2, '0')}:00:00Z`;
  return server.notes.add({
    id,
    updated_at,
    local_date: '2026-11-23',
    ...fields,
  });
}

/** A highlight and a note on one lesson, and a question on another. */
function serverWithNotes() {
  const server = newServer();
  add(server, 'marked', 9, { lesson_id: LESSON, passage: wall });
  add(server, 'written', 8, {
    lesson_id: LESSON,
    messages: [message('1', 'Compare with the View of Delft')],
  });
  const answer = {
    title: 'What a tree is better at',
    markdown: 'A tree keeps its keys in order.',
  };
  const question = answeredQuestion('2026-11-23T07:00:00Z', answer, true);
  add(server, 'asked', 7, {
    lesson_id: HASH,
    messages: [{ ...message('2', 'Why not a tree?'), question }],
  });
  return server;
}

const main = () => within(screen.getByRole('main'));
/** The notes shown, in order, by their IDs. */
const shown = () =>
  main()
    .queryAllByRole('link')
    .flatMap((link) => /\?note=(.*)$/.exec(link.getAttribute('href')!) ?? [])
    .filter((id) => !id.startsWith('?'));

/** One of them, by its address: jsdom cannot tell the name of a link with MathML in it. */
async function row(id: string) {
  await waitFor(() => expect(shown()).toContain(id));
  return document.querySelector(`a[href$="?note=${id}"]`)!;
}

async function openNotes(server = serverWithNotes()) {
  const view = renderApp({ server, path: '/notes', pollMs: 10 });
  await screen.findByRole('option', { name: 'Art' });
  return view;
}

describe('the Notes page', () => {
  test('lists every note under its lesson, latest first', async () => {
    await openNotes();
    expect(
      await screen.findByRole('link', { name: new RegExp(WALL) }),
    ).toBeVisible();
    expect(
      main()
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([
      `/lessons/${LESSON}`,
      `/lessons/${LESSON}?note=marked`,
      `/lessons/${LESSON}?note=written`,
      `/lessons/${HASH}`,
      `/lessons/${HASH}?note=asked`,
    ]);
    const asked = screen.getByRole('link', { name: /What a tree/ });
    expect(within(asked).getByText('Why not a tree?')).toBeVisible();
    expect(within(asked).getByText('Unread')).toBeVisible();
    expect(within(asked).getByText('23 Nov 2026')).toBeVisible();
    expect(
      screen.getByRole('heading', { name: /^How a hash table/ }),
    ).toBeVisible();
  });

  test('typesets a formula in a passage', async () => {
    const server = newServer();
    const quote = 'steps of \\(\\tfrac12\\) each time';
    add(server, 'marked', 9, {
      lesson_id: LESSON,
      passage: { ...wall, quote },
    });
    await openNotes(server);
    const marked = await row('marked');
    await waitFor(() => expect(marked.querySelector('.katex')).toBeVisible());
    expect(marked).not.toHaveTextContent('\\(');
  });

  test('shows a formula as it was written when it cannot be typeset', async () => {
    // KaTeX marks what is wrong in a formula, but with a very deep one it throws.
    vi.spyOn(katex, 'render').mockImplementationOnce(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    const server = newServer();
    const quote = 'from \\(\\sqrt{a}\\) to \\(\\tfrac12\\)';
    add(server, 'marked', 9, {
      lesson_id: LESSON,
      passage: { ...wall, quote },
    });
    await openNotes(server);
    const marked = await row('marked');
    await waitFor(() => expect(marked.querySelector('.katex')).toBeVisible());
    expect(marked).toHaveTextContent('from \\sqrt{a} to');
  });

  test('filters by what a note is, and by subject', async () => {
    const { user } = await openNotes();
    await waitFor(() => expect(shown()).toHaveLength(3));
    for (const [filter, expected] of [
      ['Highlights', ['marked']],
      ['Notes', ['written']],
      ['Questions', ['asked']],
      ['Unread', ['asked']],
      ['All', ['marked', 'written', 'asked']],
    ] as const) {
      const chip = screen.getByRole('button', { name: filter });
      await user.click(chip);
      await waitFor(() => expect(shown()).toEqual(expected));
      expect(chip).toHaveAttribute('aria-pressed', 'true');
    }
    const subject = screen.getByRole('combobox', { name: 'Subject' });
    await user.selectOptions(subject, 'Art');
    await waitFor(() => expect(shown()).toEqual(['marked', 'written']));
    await user.click(screen.getByRole('button', { name: 'Questions' }));
    expect(await screen.findByText('Nothing here yet.')).toBeVisible();
    await user.selectOptions(subject, 'All subjects');
    await waitFor(() => expect(shown()).toEqual(['asked']));
  });

  test('searches once typing pauses', async () => {
    const { server, user } = await openNotes();
    const box = screen.getByRole('searchbox', { name: 'Search the notes' });
    await user.type(box, 'delft');
    await waitFor(() => expect(shown()).toEqual(['written']));
    const searches = server.requestsTo('GET', /\/notes\?.*q=/);
    expect(searches.map(({ path }) => path)).toEqual([
      '/api/v1/notes?q=delft&limit=20',
    ]);
    await user.clear(box);
    await user.type(box, 'zebra');
    expect(await screen.findByText('Nothing matches “zebra”.')).toBeVisible();
  });

  test('opens a note at its passage, and is as it was after Back', async () => {
    const { server, user } = await openNotes();
    await user.selectOptions(screen.getByRole('combobox'), 'Art');
    await user.click(screen.getByRole('button', { name: 'Highlights' }));
    await user.type(screen.getByRole('searchbox'), 'white');
    await waitFor(() =>
      expect(server.requestsTo('GET', /q=white/)).toHaveLength(1),
    );

    await user.click(screen.getByRole('link', { name: new RegExp(WALL) }));
    expect(await panel()).toBeVisible();
    expect(await mark(WALL)).toHaveAttribute('data-active');

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('searchbox')).toHaveValue('white');
    expect(screen.getByRole('combobox')).toHaveDisplayValue('Art');
    expect(screen.getByRole('button', { name: 'Highlights' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(shown()).toEqual(['marked']);
  });

  test('loads more with the cursor', async () => {
    const server = newServer();
    for (let index = 0; index < 25; index += 1) {
      add(server, `n-${index}`, 1, { lesson_id: LESSON, passage: wall });
    }
    const { user } = await openNotes(server);
    await waitFor(() => expect(shown()).toHaveLength(20));
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(new Set(shown()).size).toBe(25));
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  test('shows an answer that arrives', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    await openNotes(server);
    const row = await screen.findByRole('link', { name: /Why\?/ });
    expect(within(row).getByText('Waiting for Claude')).toBeVisible();
    server.notes.answer(NOTE);
    expect(await within(row).findByText('Unread')).toBeVisible();
    expect(within(row).queryByText('Waiting for Claude')).toBeNull();
  });

  test('says how to begin', async () => {
    await openNotes(newServer());
    expect(
      await screen.findByText(/Select any words in a lesson/),
    ).toBeVisible();
  });
});

describe('the Notes tab', () => {
  const tab = (name: string) =>
    within(screen.getByRole('navigation', { name: 'Sections' })).findByRole(
      'link',
      { name },
    );

  test('has a dot until what arrived is read', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    const { user } = renderApp({ server, path: '/library', pollMs: 10 });
    await screen.findByRole('heading', { name: 'November 2026' });
    expect(await tab('Notes')).toBeVisible();
    server.notes.answer(NOTE);
    await user.click(await tab('Notes, unread'));
    await user.click(await screen.findByRole('link', { name: /Why\?/ }));
    await waitFor(() => expect(server.notes.get(NOTE)!.unread_at).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByRole('heading', { level: 1, name: 'Notes' });
    expect(await tab('Notes')).toBeVisible();
  });

  test('leads to a list that has what arrived meanwhile', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    const { user } = await openNotes(server);
    expect(await screen.findByText('Waiting for Claude')).toBeVisible();
    await user.click(await tab('Library'));
    server.notes.answer(NOTE);
    await user.click(await tab('Notes, unread'));
    const row = await screen.findByRole('link', { name: /Why\?/ });
    expect(await within(row).findByText('Unread')).toBeVisible();
  });

  test('adds no step for the browser’s Back when it is open already', async () => {
    const { fetch } = serverWithNotes();
    const createAuth = () => Promise.resolve(createLocalAuth());
    window.history.replaceState(null, '', '/notes?show=highlight');
    render(
      <BrowserRouter>
        <App deps={{ fetch, createAuth }} />
      </BrowserRouter>,
    );
    await waitFor(() => expect(shown()).toEqual(['marked']));
    const steps = window.history.length;
    await userEvent.click(await tab('Notes, unread'));
    expect(window.location.search).toBe('?show=highlight');
    expect(window.history.length).toBe(steps);
  });

  test('looks for answers only while a question is waiting', async () => {
    const server = serverWithNote();
    const looked = () => server.requestsTo('GET', /\/notes\/status$/).length;
    const pause = () =>
      act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    const view = renderApp({ server, path: '/library', pollMs: 10 });
    await pause();
    expect(looked()).toBe(1);
    view.unmount();

    await ask(server, 'q-1', 'Why?');
    renderApp({ server, path: '/library', pollMs: 10 });
    await waitFor(() => expect(looked()).toBeGreaterThan(3));
    server.notes.answer(NOTE);
    await tab('Notes, unread');
    const before = looked();
    await pause();
    expect(looked()).toBe(before);
  });
});

describe('Today', () => {
  test('shows one note from an earlier day', async () => {
    const server = newServer();
    server.notes.add({ id: NOTE, lesson_id: LESSON, passage: wall });
    add(server, 'earlier', 9, {
      lesson_id: HASH,
      messages: [message('1', 'Look up cuckoo hashing')],
    });
    renderApp({ server });
    const section = await screen.findByRole('region', {
      name: 'From your notes',
    });
    const note = within(section).getByRole('link');
    expect(note).toHaveAttribute('href', `/lessons/${HASH}?note=earlier`);
    expect(note).toHaveTextContent('Look up cuckoo hashing');
    expect(note).toHaveTextContent('How a hash table finds anything');
    expect(within(section).getAllByRole('link')).toHaveLength(1);
  });

  test('leaves the section out without one', async () => {
    renderApp({ server: serverWithNote() });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText('From your notes')).toBeNull();
  });
});
