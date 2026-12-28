/** Marking and writing notes in the reader, as the owner does it. Rules are in `docs/notes.md`. */
import { onlineManager } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, test } from 'vitest';
import {
  LESSON,
  WALL,
  NOTE,
  NOT_SAVED,
  UUID,
  newServer,
  openLesson,
  reopen,
  message,
  serverWithNote,
  select,
  choose,
  marked,
  mark,
  panel,
  box,
  puts,
  wall,
} from './reader';

afterEach(() => onlineManager.setOnline(true));

describe('marking', () => {
  test('a passage keeps it marked, also after a reload', async () => {
    const view = await openLesson();
    await choose(view.user, 'Highlight');

    expect(marked()).toEqual([WALL]);
    expect(screen.queryByRole('toolbar')).toBeNull();
    const [request] = view.server.requestsTo('PUT', /\/notes\//);
    expect(request.path.split('/').at(-1)).toMatch(UUID);
    expect(request.body).toEqual({
      passage: expect.objectContaining({
        quote: WALL,
        prefix: expect.stringMatching(/The whitewashed wall is $/),
        suffix: expect.stringMatching(/^: it moves from a warm grey/),
        paragraph_index: 2,
      }) as unknown,
    });

    await reopen(view);
    await waitFor(() => expect(marked()).toEqual([WALL]));
  });

  test('works across paragraphs, in key ideas, and in the glossary', async () => {
    const { server, user } = await openLesson();
    await choose(user, 'Highlight', 'nothing else needs to', 'A room built');
    const { key_ideas: ideas, glossary } = server.lesson(LESSON)!;
    await choose(user, 'Highlight', ideas[0]);
    await choose(user, 'Highlight', glossary[0].term);
    expect(marked()).toEqual([
      'nothing else needs to.',
      'A room built',
      ideas[0],
      glossary[0].term,
    ]);
    await waitFor(() => expect(server.notes.all()).toHaveLength(3));
  });

  test('offers nothing for text that is not the lesson’s', async () => {
    const { server } = await openLesson();
    select(server.lesson(LESSON)!.hook);
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(screen.queryByRole('toolbar')).toBeNull();
    // The same wait is enough for words that do belong to it.
    select(WALL);
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(screen.getByRole('toolbar')).toBeVisible();
  });

  test('refuses more than a note can hold', async () => {
    const server = newServer();
    const lesson = server.lesson(LESSON)!;
    lesson.body_markdown += `\n\nSTART ${'word '.repeat(900)} STOP`;
    await openLesson(server);
    select('START', 'STOP');
    expect(await screen.findByText(/too long/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Highlight' })).toBeNull();
  });

  test('can be tried again when it was not saved', async () => {
    const view = await openLesson();
    view.server.failNext({
      method: 'PUT',
      path: /\/notes\//,
      status: 500,
      code: 'unavailable',
      message: 'Ataraxia had a problem.',
    });
    await choose(view.user, 'Highlight');
    expect(await screen.findByText(/isn’t saved/)).toBeVisible();
    expect(marked()).toEqual([WALL]);
    await view.user.click(await mark(WALL));
    expect(screen.queryByText(/What you wrote/)).toBeNull();

    // It is still there after a reload, and keeps its ID.
    const { user, server } = await reopen(view);
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(/isn’t saved/)).toBeNull());
    expect(marked()).toEqual([WALL]);
    const [first, second] = server.requestsTo('PUT', /\/notes\//);
    expect(second.path).toBe(first.path);
  });

  test('can be undone only once it is saved', async () => {
    const server = newServer();
    const release = server.hold('PUT', /\/notes\//);
    const { user } = await openLesson(server);
    await choose(user, 'Highlight');
    await user.click(await mark(WALL));
    const remove = () =>
      screen.getByRole('button', { name: 'Remove highlight' });
    expect(remove()).toBeDisabled();
    release();
    await waitFor(() => expect(remove()).toBeEnabled());
    await user.click(remove());
    await waitFor(() => expect(marked()).toEqual([]));
    expect(server.notes.all()).toEqual([]);
  });

  test('is undone with one tap', async () => {
    const { server, user } = await openLesson(serverWithNote());
    await user.click(await mark(WALL));
    await user.click(
      within(await panel()).getByRole('button', { name: 'Remove highlight' }),
    );
    await waitFor(() => expect(marked()).toEqual([]));
    expect(server.notes.all()).toEqual([]);
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  test('works on a computer without a network, where the app is', async () => {
    onlineManager.setOnline(false);
    const { server, user } = await openLesson();
    await choose(user, 'Highlight');
    await waitFor(() => expect(server.notes.all()).toHaveLength(1));
  });
});

describe('writing', () => {
  test('a note on a passage', async () => {
    const { server, user } = await openLesson();
    await choose(user, 'Note');
    expect(within(await panel()).getByText(/not white at all/)).toBeVisible();
    // The passage is marked while the note is being written.
    expect(marked()).toEqual([WALL]);
    expect(box()).toHaveFocus();
    await user.type(box(), 'Look for this at the museum.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    const note = within(await panel());
    expect(
      await note.findByText('Look for this at the museum.', { selector: 'p' }),
    ).toBeVisible();
    expect(box()).toHaveValue('');
    // Ready for more.
    expect(box()).toHaveFocus();
    expect(puts(server)).toEqual([
      {
        passage: expect.objectContaining({ quote: WALL }) as unknown,
        message: {
          id: expect.stringMatching(UUID) as unknown,
          text: 'Look for this at the museum.',
          ask: false,
        },
      },
    ]);
  });

  test('can begin while the highlight is still being saved', async () => {
    const server = newServer();
    const release = server.hold('PUT', /\/notes\//);
    const { user } = await openLesson(server);
    await choose(user, 'Highlight');
    await choose(user, 'Note');
    await user.type(box(), 'My first words');
    release();
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText('My first words', { selector: 'p' });
    expect(server.notes.all()).toHaveLength(1);
  });

  test('nothing leaves nothing behind', async () => {
    const { server, user } = await openLesson();
    await choose(user, 'Note');
    await user.type(box(), 'x{Backspace}');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(marked()).toEqual([]);
    expect(puts(server)).toEqual([]);
  });

  test('a note on the lesson as a whole', async () => {
    const { server, user } = await openLesson();
    await user.click(screen.getByRole('button', { name: 'Notes' }));
    await user.click(
      within(await panel()).getByRole('button', {
        name: 'Note on the whole lesson',
      }),
    );
    await user.type(box(), 'My favourite so far.{Meta>}{Enter}{/Meta}');
    await waitFor(() => expect(box()).toHaveValue(''));
    expect(puts(server)).toEqual([
      {
        passage: null,
        message: expect.objectContaining({
          text: 'My favourite so far.',
        }) as unknown,
      },
    ]);
    expect(
      screen.getByRole('button', { name: 'Notes: 1' }),
    ).toBeInTheDocument();
  });

  test('on the lesson as a whole goes on where it was left', async () => {
    const { user } = await openLesson(serverWithNote());
    const begin = () =>
      user.click(screen.getByRole('button', { name: 'Add a note' }));
    await begin();
    await user.type(box(), 'Half a thou');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    // The one that is stored, and this one.
    expect(screen.getByRole('button', { name: 'Notes: 2' })).toBeVisible();
    await begin();
    expect(box()).toHaveValue('Half a thou');
    await user.type(box(), 'ght.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText('Half a thought.', { selector: 'p' });
    // It is stored now, so this begins another.
    await begin();
    expect(screen.queryByText('Half a thought.')).toBeNull();
  });

  test('on the lesson as a whole is not taken for a change begun before', async () => {
    const server = serverWithNote({ messages: [message('2', 'Before.')] });
    const view = await openLesson(server);
    await view.user.click(await mark(WALL));
    await view.user.click(screen.getByRole('button', { name: 'Edit' }));
    await view.user.keyboard(' After.');
    // Until the notes are there, nothing says what the change belongs to.
    const release = server.hold('GET', /\/lessons\/.*\/notes$/);
    const { user } = await reopen(view);
    await user.click(screen.getByRole('button', { name: 'Add a note' }));
    expect(box()).toHaveValue('');
    release();
  });

  test('more in a note, changing it, and taking it back', async () => {
    const { server, user } = await openLesson(
      serverWithNote({ messages: [message('2', 'Frist thought.')] }),
    );
    await user.click(await mark(WALL));
    await user.type(box(), 'Second thought.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText('Second thought.', { selector: 'p' });

    const [edit] = screen.getAllByRole('button', { name: 'Edit' });
    await user.click(edit);
    const field = screen.getByRole('textbox', { name: 'Edit message' });
    expect(field).toHaveValue('Frist thought.');
    await user.clear(field);
    await user.type(field, 'First thought.');
    await user.click(screen.getByRole('button', { name: 'Save change' }));
    expect(
      await screen.findByText('First thought.', { selector: 'p' }),
    ).toBeVisible();

    const [remove] = screen.getAllByRole('button', { name: 'Delete' });
    await user.click(remove);
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    await user.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    await user.click(screen.getByRole('button', { name: 'Delete message' }));
    await waitFor(() =>
      expect(screen.queryByText('First thought.')).toBeNull(),
    );
    expect(server.notes.get(NOTE)?.messages).toEqual([
      expect.objectContaining({ text: 'Second thought.' }),
    ]);
  });

  test('is asked about when typed text would go with the highlight', async () => {
    const { server, user } = await openLesson(serverWithNote());
    await user.click(await mark(WALL));
    await user.type(box(), 'Not saved yet.');
    await user.click(screen.getByRole('button', { name: 'Delete note' }));
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(box()).toHaveValue('Not saved yet.');
    expect(server.notes.get(NOTE)).toBeDefined();
  });

  test('leaves nothing of it behind when the note is deleted', async () => {
    const server = serverWithNote({ messages: [message('2', 'Before.')] });
    const release = server.hold('DELETE', /\/notes\//);
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Edit message' }),
      ' Private.',
    );
    await user.type(box(), 'Private too.');
    await user.click(screen.getByRole('button', { name: 'Delete note' }));
    await user.click(screen.getByRole('button', { name: 'Delete it all' }));
    // Its panel is gone before the note is.
    await user.click(screen.getByRole('button', { name: 'All notes' }));
    release();
    await waitFor(() => expect(marked()).toEqual([]));
    expect(within(await panel()).queryAllByRole('listitem')).toEqual([]);
    expect(localStorage).toHaveLength(0);
  });

  test('closes with the note when that is deleted', async () => {
    const { user } = await openLesson(
      serverWithNote({ messages: [message('2', 'Before.')] }),
    );
    await user.click(await mark(WALL));
    await user.type(box(), 'Not saved yet.');
    await user.click(screen.getByRole('button', { name: 'Delete note' }));
    await user.click(screen.getByRole('button', { name: 'Delete it all' }));
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
    expect(localStorage).toHaveLength(0);
  });

  test('takes a change of a message with it, also one typed meanwhile', async () => {
    const server = serverWithNote({ messages: [message('2', 'Before.')] });
    const release = server.hold('DELETE', /\/notes\//);
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Delete note' }));
    await user.click(screen.getByRole('button', { name: 'Delete it all' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Edit message' }),
      ' After.',
    );
    release();
    await waitFor(() => expect(marked()).toEqual([]));
    expect(localStorage).toHaveLength(0);
  });

  test('while the note is being deleted begins it again', async () => {
    const server = serverWithNote();
    const release = server.hold('DELETE', /\/notes\//);
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'Remove highlight' }));
    await user.type(box(), 'On second thought.');
    release();
    // Only what is not stored can be discarded.
    await screen.findByRole('button', { name: 'Discard' });
    expect(server.notes.all()).toEqual([]);
    expect(box()).toHaveValue('On second thought.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText('On second thought.', { selector: 'p' });
    expect(server.notes.get(NOTE)?.passage?.quote).toBe(WALL);
  });

  test('is kept when it is saved during that, and fails', async () => {
    const server = serverWithNote();
    const release = server.hold('DELETE', /\/notes\//);
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'Remove highlight' }));
    await user.type(box(), 'On second thought.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    server.failNext(NOT_SAVED);
    release();
    await screen.findByText(/What you wrote is kept here/);
    expect(server.notes.all()).toEqual([]);
    expect(box()).toHaveValue('On second thought.');
  });

  test('closes with a note on the whole lesson when its last message goes', async () => {
    const { server, user } = await openLesson();
    await user.click(screen.getByRole('button', { name: 'Add a note' }));
    await user.type(box(), 'Never mind.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete message' }));
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
    expect(server.notes.all()).toEqual([]);
  });

  test('is asked about before a written note goes', async () => {
    const { server, user } = await openLesson(
      serverWithNote({ messages: [message('2', 'Keep me?')] }),
    );
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'Delete note' }));
    expect(server.notes.get(NOTE)).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Delete it all' }));
    await waitFor(() => expect(marked()).toEqual([]));
    expect(server.notes.get(NOTE)).toBeUndefined();
  });
});

describe('typed text', () => {
  const failing = (afterwards = false) => {
    const server = newServer();
    server.failNext({ ...NOT_SAVED, afterwards });
    return server;
  };

  test('survives a failed save, and is stored once', async () => {
    const { server, user } = await openLesson(failing());
    await choose(user, 'Note');
    await user.type(box(), 'Do not lose this.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ataraxia had a problem.',
    );
    expect(box()).toHaveValue('Do not lose this.');

    const field = box();
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(box()).toHaveValue(''));
    expect(box() === field).toBe(true);
    expect(field).toHaveFocus();
    const [first, second] = server.requestsTo('PUT', /\/notes\//);
    expect(second).toEqual(first);
    expect(server.notes.all()[0].messages).toHaveLength(1);
  });

  test('is not sent twice when only the response was lost', async () => {
    const { server, user } = await openLesson(failing(true));
    await choose(user, 'Note');
    await user.type(box(), 'It did arrive.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    expect(
      await screen.findByText('It did arrive.', { selector: 'p' }),
    ).toBeVisible();
    expect(box()).toHaveValue('');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.notes.all()[0].messages).toHaveLength(1);
  });

  test('is not kept once it is stored, wherever the owner is by then', async () => {
    const server = newServer();
    const release = server.hold('PUT', /\/notes\//);
    const { user } = await openLesson(server);
    await choose(user, 'Note');
    await user.type(box(), 'Stored on the way out.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
    expect(localStorage).toHaveLength(1);
    release();
    await waitFor(() => expect(localStorage).toHaveLength(0));
    expect(server.notes.all()).toHaveLength(1);
  });

  test('is a message of its own when the last one did arrive', async () => {
    const server = failing(true);
    const release = server.hold('GET', /\/lessons\/.*\/notes$/);
    const { user } = await openLesson(server);
    await choose(user, 'Note');
    await user.type(box(), 'It did arrive.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText(/What you wrote is kept here/);
    await user.type(box(), ' Another one.');
    release();
    await screen.findByText('It did arrive.', { selector: 'p' });
    await user.type(box(), '{Backspace}', {
      initialSelectionStart: 0,
      initialSelectionEnd: 'It did arrive. '.length,
    });
    expect(box()).toHaveValue('Another one.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText('Another one.', { selector: 'p' });
    const [{ messages }] = server.notes.all();
    expect(messages.map(({ text }) => text)).toEqual([
      'It did arrive.',
      'Another one.',
    ]);
  });

  test('survives closing the note and a reload', async () => {
    const view = await openLesson();
    await choose(view.user, 'Note');
    await view.user.type(box(), 'Half a thou');
    await view.user.click(screen.getByRole('button', { name: 'Close' }));
    expect(marked()).toEqual([WALL]);

    const { user, server } = await reopen(view);
    expect(puts(server)).toEqual([]);
    await user.click(await mark(WALL));
    expect(box()).toHaveValue('Half a thou');
    await user.type(box(), 'ght.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText('Half a thought.', { selector: 'p' });
    expect(localStorage).toHaveLength(0);
  });

  describe('that is cleared leaves the note open to write in', () => {
    const again = async (user: UserEvent) => {
      await user.clear(box());
      expect(marked()).toEqual([WALL]);
      await user.click(await mark(WALL));
      await user.type(box(), 'Other words');
      expect(box()).toHaveValue('Other words');
      await user.click(screen.getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(marked()).toEqual([]));
    };

    test('after the page was left', async () => {
      const view = await openLesson();
      await choose(view.user, 'Note');
      await view.user.type(box(), 'First words');
      const { user } = await reopen(view);
      await user.click(await mark(WALL));
      await again(user);
    });

    test('after the note was deleted', async () => {
      const server = serverWithNote();
      const release = server.hold('DELETE', /\/notes\//);
      const { user } = await openLesson(server);
      await user.click(await mark(WALL));
      await user.click(
        screen.getByRole('button', { name: 'Remove highlight' }),
      );
      await user.type(box(), 'On second thought');
      release();
      await screen.findByRole('button', { name: 'Discard' });
      await again(user);
    });

    test('after an explanation could not be asked for', async () => {
      const server = newServer();
      server.failNext(NOT_SAVED);
      const { user } = await openLesson(server);
      await choose(user, 'Explain');
      await screen.findByRole('button', { name: 'Ask' });
      await again(user);
    });
  });

  /** What the browser tells this tab when another one changes a draft, or drops it. */
  const elsewhere = (key: string, newValue: string | null) =>
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
    });

  test('is the same in another tab', async () => {
    const { server, user } = await openLesson();
    await choose(user, 'Note');
    await user.type(box(), 'Begun here');
    const [key] = Object.keys(localStorage);
    const draft = localStorage.getItem(key)!;
    elsewhere(key, draft.replace('Begun here', 'Begun here, finished there'));
    expect(box()).toHaveValue('Begun here, finished there');
    // It was saved there.
    const id = key.slice(-36);
    const { text } = message('2', 'Begun here, finished there');
    server.notes.add({
      id,
      lesson_id: LESSON,
      passage: wall,
      messages: [message('2', text)],
    });
    elsewhere(key, null);
    expect(box()).toHaveValue('');
    expect(await screen.findByText(text, { selector: 'p' })).toBeVisible();
  });

  test('that is not wanted can be thrown away', async () => {
    const { server, user } = await openLesson();
    await choose(user, 'Note');
    await user.type(box(), 'Never mind.');
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(marked()).toEqual([]));
    expect(localStorage).toHaveLength(0);
    expect(puts(server)).toEqual([]);
  });

  test('of a change survives a reload too', async () => {
    const view = await openLesson(
      serverWithNote({ messages: [message('2', 'Before.')] }),
    );
    await view.user.click(await mark(WALL));
    await view.user.click(screen.getByRole('button', { name: 'Edit' }));
    await view.user.type(
      screen.getByRole('textbox', { name: 'Edit message' }),
      ' After.',
    );
    const { user } = await reopen(view);
    await user.click(await mark(WALL));
    expect(screen.getByRole('textbox', { name: 'Edit message' })).toHaveValue(
      'Before. After.',
    );
    // Clearing it to write something else does not end the change.
    const field = screen.getByRole('textbox', { name: 'Edit message' });
    await user.clear(field);
    await user.type(field, 'Instead.');
    expect(field).toHaveValue('Instead.');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Before.', { selector: 'p' })).toBeVisible();
    expect(localStorage).toHaveLength(0);
  });

  test('of a change cannot be taken back while it is being saved', async () => {
    const server = serverWithNote({ messages: [message('2', 'Before.')] });
    const release = server.hold('PUT', /\/messages\//);
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const field = screen.getByRole('textbox', { name: 'Edit message' });
    await user.type(field, ' After.');
    await user.click(screen.getByRole('button', { name: 'Save change' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(await mark(WALL));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    release();
    await screen.findByText('Before. After.', { selector: 'p' });
    expect(screen.queryByRole('textbox', { name: 'Edit message' })).toBeNull();
  });

  test('of a change that failed is kept, with the reason until it is given up', async () => {
    const server = serverWithNote({ messages: [message('2', 'Before.')] });
    const { user } = await openLesson(server);
    const edit = async (words: string) => {
      const field = screen.getByRole('textbox', { name: 'Edit message' });
      await user.type(field, words);
      return field;
    };
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await edit(' After.');
    server.failNext(NOT_SAVED);
    await user.click(screen.getByRole('button', { name: 'Save change' }));
    await screen.findByText(/What you wrote is kept here/);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(await mark(WALL));
    expect(await edit(' That.')).toHaveValue('Before. After. That.');
    expect(screen.getByText(/What you wrote is kept here/)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(await edit(' Again.')).toHaveValue('Before. Again.');
    expect(screen.queryByText(/What you wrote is kept here/)).toBeNull();
  });

  test('of a change that seemed to fail can be taken back', async () => {
    const server = serverWithNote({ messages: [message('2', 'Before.')] });
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const field = screen.getByRole('textbox', { name: 'Edit message' });
    await user.type(field, ' After.');
    server.failNext({ ...NOT_SAVED, afterwards: true });
    const release = server.hold('GET', /\/lessons\/.*\/notes$/);
    await user.click(screen.getByRole('button', { name: 'Save change' }));
    await screen.findByText(/What you wrote is kept here/);
    await user.clear(field);
    await user.type(field, 'Before.');
    // Nor does that go wrong unseen.
    server.failNext({ ...NOT_SAVED, message: 'Still not there.' });
    await user.click(screen.getByRole('button', { name: 'Save change' }));
    await screen.findByText(/Still not there/);
    expect(field).toHaveValue('Before.');
    await user.click(screen.getByRole('button', { name: 'Save change' }));
    release();
    await waitFor(() =>
      expect(server.notes.get(NOTE)?.messages[0].text).toBe('Before.'),
    );
    expect(await screen.findByText('Before.', { selector: 'p' })).toBeVisible();
    expect(localStorage).toHaveLength(0);
  });

  test('of a change can be taken back while something else is saved', async () => {
    const server = serverWithNote({ messages: [message('2', 'Before.')] });
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const field = screen.getByRole('textbox', { name: 'Edit message' });
    await user.type(field, ' After.');
    server.failNext(NOT_SAVED);
    await user.click(screen.getByRole('button', { name: 'Save change' }));
    await screen.findByText(/What you wrote is kept here/);
    await user.clear(field);
    await user.type(field, 'Before.');
    const release = server.hold('PUT', /\/messages\//);
    await user.click(screen.getByRole('button', { name: 'Save change' }));
    await user.type(box(), 'More.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    release();
    await screen.findByText('More.', { selector: 'p' });
    expect(screen.queryByRole('textbox', { name: 'Edit message' })).toBeNull();
  });

  test('of a change is the same in another tab', async () => {
    const server = serverWithNote({ messages: [message('2', 'Before.')] });
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const field = screen.getByRole('textbox', { name: 'Edit message' });
    await user.type(field, ' After');
    const [key] = Object.keys(localStorage);
    const draft = localStorage.getItem(key)!;
    elsewhere(key, draft.replace('Before. After', 'Before. After that.'));
    expect(field).toHaveValue('Before. After that.');
    // It was saved there: what was typed here must not replace it.
    const release = server.hold('GET', /\/lessons\/.*\/notes$/);
    await server.fetch(
      `/api/v1/notes/${NOTE}/messages/${message('2', '').id}`,
      {
        method: 'PUT',
        body: JSON.stringify({ text: 'Before. After that.', ask: false }),
      },
    );
    elsewhere(key, null);
    expect(field).toHaveValue('Before.');
    release();
    await screen.findByText('Before. After that.', { selector: 'p' });
    expect(screen.queryByRole('textbox', { name: 'Edit message' })).toBeNull();
  });
});
