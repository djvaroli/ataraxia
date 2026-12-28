/** Asking Claude in the reader, and finding notes there again. Rules are in `docs/notes.md`. */
import { act, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { describe, expect, test } from 'vitest';
import type { Note } from '../src/lib/api';
import { bodies } from './render';
import {
  LESSON,
  WALL,
  NOTE,
  NOT_SAVED,
  newServer,
  openLesson,
  passage,
  wall,
  message,
  serverWithNote,
  ask,
  select,
  choose,
  marked,
  mark,
  panel,
  box,
  puts,
  reopen,
  toClaude,
} from './reader';

describe('asking Claude', () => {
  test('with @ai, and reading the answer without a reload', async () => {
    const { server, user } = await openLesson();
    await choose(user, 'Note');
    await user.type(box(), '@ai why not?');
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(/Claude is answering/)).toBeVisible();
    expect(puts(server)).toEqual([
      expect.objectContaining({
        message: expect.objectContaining({
          text: 'why not?',
          ask: true,
        }) as unknown,
      }),
    ]);

    const [note] = server.notes.all();
    server.notes.answer(note.id, {
      title: 'Why white is never white',
      markdown:
        'Because *light* has a colour, $x^2$.\n\n[link](https://evil.example/) ![i](https://evil.example/i.png) <b>raw</b>',
    });
    expect(await screen.findByText('light')).toBeVisible();
    const answer = within(await panel());
    expect(answer.getByText('Why white is never white')).toBeVisible();
    // Model output stays inert here too.
    expect(
      document.querySelector('[href*="evil"], [src*="evil"], b'),
    ).toBeNull();
    // Read as it arrived: nothing is left unread, up to the exact time given.
    await waitFor(() =>
      expect(bodies(server, 'PUT', /\/seen$/)).toEqual([
        { through: note.messages[0].question!.finished_at },
      ]),
    );
    expect(note.unread_at).toBeNull();
  });

  test('to explain a passage takes one tap', async () => {
    const { server, user } = await openLesson();
    await choose(user, 'Explain');
    expect(await screen.findByText(/Claude is answering/)).toBeVisible();
    expect(puts(server)).toEqual([
      expect.objectContaining({
        message: expect.objectContaining({
          text: 'Explain this',
          ask: true,
        }) as unknown,
      }),
    ]);
    // There is nothing to type, so no keyboard comes up and nothing is refused.
    expect(await panel()).toHaveFocus();
    expect(screen.queryByText(/still on your last question/)).toBeNull();
  });

  test('to explain a passage can be tried again, still as a question', async () => {
    const server = newServer();
    server.failNext(NOT_SAVED);
    const { user } = await openLesson(server);
    await choose(user, 'Explain');
    await user.click(await screen.findByRole('button', { name: 'Ask' }));
    expect(await screen.findByText(/Claude is answering/)).toBeVisible();
    const [first, second] = server.requestsTo('PUT', /\/notes\//);
    expect(second).toEqual(first);
  });

  test('is possible about a passage whose note is open', async () => {
    const { user } = await openLesson(
      serverWithNote({ messages: [message('2', 'Already here.')] }),
    );
    await user.click(await mark(WALL));
    await user.type(box(), 'Is it?');
    await choose(user, 'Ask');
    expect(toClaude()).toBeChecked();
    expect(box()).toHaveFocus();
    expect(box()).toHaveValue('Is it?');
  });

  test('is what the Ask button does, also while a note is being saved', async () => {
    const server = serverWithNote();
    const release = server.hold('PUT', /\/notes\//);
    const { user } = await openLesson(server);
    await mark(WALL);
    await choose(user, 'Note');
    await user.type(box(), 'Mine.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await choose(user, 'Ask');
    release();
    await screen.findByText('Mine.', { selector: 'p' });
    expect(toClaude()).toBeChecked();
  });

  test('is not what the Note button does, also after an answer', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    server.notes.answer(NOTE);
    const { user } = await openLesson(server);
    await mark(WALL);
    await choose(user, 'Note');
    expect(toClaude()).not.toBeChecked();
    await user.click(toClaude());
    await user.type(box(), 'And in the shade');
    await choose(user, 'Note');
    expect(toClaude()).not.toBeChecked();
    expect(box()).toHaveValue('And in the shade');
  });

  test('goes on as a conversation, unless the owner only notes something', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    server.notes.answer(NOTE);
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));

    expect(toClaude()).toBeChecked();
    await user.click(toClaude());
    await user.type(box(), 'So that is why.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText('So that is why.', { selector: 'p' });

    expect(toClaude()).toBeChecked();
    await user.type(box(), 'And in the shade?');
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    await screen.findByText(/Claude is answering/);
    expect(puts(server).slice(-2)).toEqual([
      expect.objectContaining({
        message: expect.objectContaining({
          text: 'So that is why.',
          ask: false,
        }) as unknown,
      }),
      expect.objectContaining({
        message: expect.objectContaining({
          text: 'And in the shade?',
          ask: true,
        }) as unknown,
      }),
    ]);
  });

  test('does not take a note that is being typed when an answer arrives', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.type(box(), 'To self: ');
    server.notes.answer(NOTE);
    await screen.findByRole('button', { name: /Go deeper/ });
    await user.type(box(), 'look it up.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText('To self: look it up.', { selector: 'p' });
    // The next message is a reply to Claude again.
    expect(toClaude()).toBeChecked();
  });

  test('does not take it after the note was closed and opened either', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    const view = await openLesson(server);
    await view.user.click(await mark(WALL));
    await view.user.type(box(), 'To self: private');
    await view.user.click(screen.getByRole('button', { name: 'Close' }));
    server.notes.answer(NOTE);
    await screen.findByRole('button', { name: 'Notes: 1, 1 unread' });
    await view.user.click(await mark(WALL));
    expect(toClaude()).not.toBeChecked();

    const { user } = await reopen(view);
    await user.click(await mark(WALL));
    expect(toClaude()).not.toBeChecked();
    await user.type(box(), '{Meta>}{Enter}{/Meta}');
    await screen.findByText('To self: private', { selector: 'p' });
    expect(puts(server).at(-1)).toMatchObject({ message: { ask: false } });
  });

  describe('does not change when the text is typed again', () => {
    const answered = async () => {
      const server = serverWithNote();
      await ask(server, 'q-1', 'Why?');
      server.notes.answer(NOTE);
      return server;
    };
    const again = async (user: UserEvent, words: string) => {
      await user.clear(box());
      await user.type(box(), words);
    };

    test('after a note could not be saved', async () => {
      const server = await answered();
      const { user } = await openLesson(server);
      await mark(WALL);
      await choose(user, 'Note');
      await user.type(box(), 'Private');
      server.failNext(NOT_SAVED);
      await user.click(screen.getByRole('button', { name: 'Save note' }));
      await screen.findByText(/What you wrote is kept here/);
      await again(user, 'Still private');
      expect(toClaude()).not.toBeChecked();
      await user.type(box(), '{Meta>}{Enter}{/Meta}');
      await screen.findByText('Still private', { selector: 'p' });
      expect(puts(server).at(-1)).toMatchObject({ message: { ask: false } });
    });

    test('after a question could not be sent', async () => {
      const server = newServer();
      const { user } = await openLesson(server);
      await choose(user, 'Ask');
      await user.type(box(), 'Why?');
      server.failNext(NOT_SAVED);
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      await screen.findByText(/What you wrote is kept here/);
      await again(user, 'Why not?');
      expect(toClaude()).toBeChecked();
    });

    test('after a note turns out to have arrived', async () => {
      const server = await answered();
      const { user } = await openLesson(server);
      await mark(WALL);
      await choose(user, 'Note');
      await user.type(box(), 'Private');
      server.failNext({ ...NOT_SAVED, afterwards: true });
      const release = server.hold('GET', /\/lessons\/.*\/notes$/);
      await user.click(screen.getByRole('button', { name: 'Save note' }));
      await screen.findByText(/What you wrote is kept here/);
      await user.clear(box());
      release();
      await screen.findByText('Private', { selector: 'p' });
      expect(toClaude()).not.toBeChecked();
    });

    test('until the question turns out to have arrived', async () => {
      const server = serverWithNote();
      const { user } = await openLesson(server);
      await mark(WALL);
      await choose(user, 'Ask');
      await user.type(box(), 'Why?');
      server.failNext({ ...NOT_SAVED, afterwards: true });
      const release = server.hold('GET', /\/lessons\/.*\/notes$/);
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      await screen.findByText(/What you wrote is kept here/);
      // Whatever the owner does with the switch meanwhile.
      await user.dblClick(toClaude());
      await user.clear(box());
      expect(toClaude()).toBeChecked();
      release();
      await screen.findByText('Why?', { selector: 'p' });
      expect(toClaude()).not.toBeChecked();

      await user.click(screen.getByRole('button', { name: 'Delete' }));
      await user.click(screen.getByRole('button', { name: 'Delete message' }));
      await waitFor(() =>
        expect(screen.queryByText('Why?', { selector: 'p' })).toBeNull(),
      );
      expect(toClaude()).not.toBeChecked();
    });

    test('until the question takes the place of another message', async () => {
      const server = serverWithNote({ messages: [message('2', 'Old.')] });
      const { user } = await openLesson(server);
      await mark(WALL);
      await choose(user, 'Ask');
      await user.type(box(), 'Why?');
      server.failNext({ ...NOT_SAVED, afterwards: true });
      server.hold('GET', /\/lessons\/.*\/notes$/);
      await user.click(screen.getByRole('button', { name: 'Ask' }));
      await screen.findByText(/What you wrote is kept here/);
      await user.clear(box());
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      await user.click(screen.getByRole('button', { name: 'Delete message' }));
      await screen.findByText('Why?', { selector: 'p' });
      expect(toClaude()).not.toBeChecked();
    });

    test('after a note failed that another question came before', async () => {
      const server = await answered();
      const { user } = await openLesson(server);
      await user.click(await mark(WALL));
      await user.click(toClaude());
      await user.type(box(), 'Private');
      await ask(server, 'q-2', 'Why not?');
      server.failNext(NOT_SAVED);
      await user.click(screen.getByRole('button', { name: 'Save note' }));
      await screen.findByText('Why not?', { selector: 'p' });
      await user.clear(box());
      server.notes.answer(NOTE);
      await waitFor(() =>
        expect(
          screen.getAllByRole('button', { name: /Go deeper/ }),
        ).toHaveLength(2),
      );
      expect(toClaude()).not.toBeChecked();
    });

    test('after a note was closed or the page left', async () => {
      const view = await openLesson(await answered());
      await view.user.click(await mark(WALL));
      await view.user.click(toClaude());
      await view.user.type(box(), 'Private');
      await view.user.click(screen.getByRole('button', { name: 'Close' }));
      await view.user.click(await mark(WALL));
      await again(view.user, 'Still private');
      expect(toClaude()).not.toBeChecked();

      const { user } = await reopen(view);
      await user.click(await mark(WALL));
      await again(user, 'As private');
      expect(toClaude()).not.toBeChecked();
    });

    test('after an answer arrived', async () => {
      const server = serverWithNote();
      await ask(server, 'q-1', 'Why?');
      const { user } = await openLesson(server);
      await user.click(await mark(WALL));
      await user.type(box(), 'Private');
      server.notes.answer(NOTE);
      await screen.findByRole('button', { name: /Go deeper/ });
      await again(user, 'Still private');
      expect(toClaude()).not.toBeChecked();
    });
  });

  test('is what an answer brings back to an empty box', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.type(box(), 'On second thought');
    await user.clear(box());
    expect(toClaude()).not.toBeChecked();
    server.notes.answer(NOTE);
    await screen.findByRole('button', { name: /Go deeper/ });
    expect(toClaude()).toBeChecked();
  });

  test('goes on after an explanation, whatever was begun before it', async () => {
    const { server, user } = await openLesson();
    await choose(user, 'Note');
    await choose(user, 'Explain');
    await screen.findByText(/Claude is answering/);
    server.notes.answer(server.notes.all()[0].id);
    await screen.findByRole('button', { name: /Go deeper/ });
    expect(toClaude()).toBeChecked();
  });

  test('waits for one answer at a time, while notes can be added', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.type(box(), '@ai and also?');
    expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
    expect(screen.getByText(/still on your last question/)).toBeVisible();
    await user.click(toClaude());
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    // As typed, because it was not sent to Claude.
    expect(
      await screen.findByText('@ai and also?', { selector: 'p' }),
    ).toBeVisible();
  });

  test('shows an answer that arrives while the note is closed', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    const { user } = await openLesson(server);
    expect(await mark(WALL)).not.toHaveAttribute('data-unread');
    expect(screen.getByRole('button', { name: 'Notes: 1' })).toBeVisible();

    server.notes.answer(NOTE);
    expect(
      await screen.findByRole('button', { name: 'Notes: 1, 1 unread' }),
    ).toBeVisible();
    expect(await mark(WALL)).toHaveAttribute('data-unread');

    await user.click(await mark(WALL));
    await waitFor(() =>
      expect(document.querySelector('mark')).not.toHaveAttribute('data-unread'),
    );
    expect(screen.getByRole('button', { name: 'Notes: 1' })).toBeVisible();
  });

  test('stops looking for answers once there is nothing to wait for', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    await openLesson(server);
    server.notes.answer(NOTE);
    await screen.findByRole('button', { name: 'Notes: 1, 1 unread' });
    const looked = () => server.requestsTo('GET', /\/l-vermeer\/notes$/).length;
    const before = looked();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(looked()).toBe(before);
  });

  test('says why it failed, and can be tried again', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    server.notes.fail(
      NOTE,
      'claude_timeout',
      'Claude took too long to answer.',
    );
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    expect(screen.getByText('Claude took too long to answer.')).toBeVisible();
    const release = server.hold('POST', /\/retry$/);
    await user.dblClick(screen.getByRole('button', { name: 'Ask again' }));
    release();
    expect(await screen.findByText(/Claude is answering/)).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.requestsTo('POST', /\/messages\/q-1\/retry$/)).toHaveLength(
      1,
    );
  });

  test('says when Claude’s limit is in the way, or nobody is there', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why?');
    server.notes.defer(NOTE, 'claude_usage_limit', '2026-11-24T10:30:00Z');
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    expect(await screen.findByText(/Next try at 10:30/)).toBeVisible();
    server.worker = { ...server.worker, online: false };
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(await mark(WALL));
    expect(await screen.findByText(/worker isn’t running/)).toBeVisible();
  });

  test('can lead to a lesson that goes on from it', async () => {
    const server = serverWithNote();
    await ask(server, 'q-1', 'Why is that?');
    server.notes.answer(NOTE);
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    await user.click(
      within(await panel()).getByRole('button', { name: /Go deeper/ }),
    );
    const sheet = screen.getByRole('dialog', { name: 'Go deeper' });
    expect(
      within(sheet).getByRole('textbox', { name: 'Your question' }),
    ).toHaveValue(`Why is that?\n\nAbout “${WALL}”`);
    await user.click(
      within(sheet).getByRole('button', { name: 'Prepare part 2' }),
    );
    expect(bodies(server, 'POST', /\/follow-ups$/)).toEqual([
      { question: `Why is that?\n\nAbout “${WALL}”` },
    ]);
  });
});

describe('finding a note', () => {
  test('in the list, in the order of the text', async () => {
    const server = newServer();
    const add = (id: string, fields: Partial<Note>) =>
      server.notes.add({ id, lesson_id: LESSON, ...fields });
    add('late', {
      passage: passage('are painted with ', 'natural ultramarine'),
    });
    add('whole', { messages: [message('3', 'About all of it.')] });
    add('early', { passage: wall });
    const { user } = await openLesson(server);
    await user.click(await screen.findByRole('button', { name: 'Notes: 3' }));
    const rows = within(await panel()).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('About all of it.'),
      expect.stringContaining(WALL),
      expect.stringContaining('natural ultramarine'),
    ]);

    await user.click(within(rows[2]).getByRole('button'));
    expect(
      within(await panel()).getByRole('button', { name: 'Remove highlight' }),
    ).toBeVisible();
    expect(await mark('natural ultramarine')).toHaveAttribute('data-active');
    await user.click(screen.getByRole('button', { name: 'All notes' }));
    expect(within(await panel()).getAllByRole('listitem')).toHaveLength(3);
  });

  test('from a link to it', async () => {
    await openLesson(
      serverWithNote({ messages: [message('2', 'Found again.')] }),
      `?note=${NOTE}`,
    );
    expect(await screen.findByText('Found again.')).toBeVisible();
    const active = await mark(WALL);
    expect(active).toHaveAttribute('data-active');
    expect(active.scrollIntoView).toHaveBeenCalled();
  });

  test('that is gone says so', async () => {
    await openLesson(newServer(), `?note=${NOTE}`);
    expect(await screen.findByText(/no longer exists/)).toBeVisible();
  });

  test('under another: the shorter passage opens', async () => {
    const server = serverWithNote({ messages: [message('2', 'Short.')] });
    server.notes.add({
      id: 'long',
      lesson_id: LESSON,
      passage: passage(
        'answer it differently. ',
        `The whitewashed wall is ${WALL}`,
      ),
      messages: [message('3', 'Long.')],
    });
    const { user } = await openLesson(server);
    await user.click(await mark(WALL));
    expect(screen.getByText('Short.')).toBeVisible();
    expect(screen.queryByText('Long.')).toBeNull();
  });

  test('by selecting its passage again', async () => {
    const { server, user } = await openLesson(
      serverWithNote({ messages: [message('2', 'Already here.')] }),
    );
    await mark(WALL);
    await choose(user, 'Note');
    expect(screen.getByText('Already here.')).toBeVisible();
    await user.type(box(), 'More.');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText('More.', { selector: 'p' });
    expect(server.notes.all()).toHaveLength(1);
  });

  test('when the lesson has changed', async () => {
    const server = serverWithNote();
    server.notes.add({
      id: 'gone',
      lesson_id: LESSON,
      passage: {
        ...passage('', 'three of the servants laugh'),
        paragraph: 'A woman pours milk, and three of the servants laugh.',
        paragraph_index: 1,
      },
    });
    const lesson = server.lesson(LESSON)!;
    lesson.body_markdown = `A new beginning.\n\n${lesson.body_markdown}`;
    const { user } = await openLesson(server);
    await waitFor(() => expect(marked()).toEqual(['', WALL]));

    // The sign beside the paragraph still tells what the note was about.
    await user.click(document.querySelector('mark')!);
    const note = within(await panel());
    expect(note.getByText(/three of the servants laugh/)).toBeVisible();
    expect(note.getByText(/no longer in the lesson/)).toBeVisible();
  });
});

describe('the panel', () => {
  test('closes with Escape and gives the focus back', async () => {
    const { user } = await openLesson(serverWithNote());
    await user.click(await mark(WALL));
    await panel();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(await mark(WALL)).toHaveFocus();
  });

  test('opens from the keyboard', async () => {
    const { user } = await openLesson(serverWithNote());
    (await mark(WALL)).focus();
    await user.keyboard('{Enter}');
    expect(await panel()).toBeVisible();
  });

  test('takes the letters of the actions while text is selected', async () => {
    const { server, user } = await openLesson();
    select(WALL);
    await screen.findByRole('toolbar');
    await user.keyboard('h');
    await waitFor(() => expect(server.notes.all()).toHaveLength(1));
    // Nothing is selected any more, so this does not open the note.
    await user.keyboard('h');
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  test('stays when Escape closes a menu over it', async () => {
    const { user } = await openLesson(serverWithNote());
    await user.click(await mark(WALL));
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(await panel()).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary')).toBeNull();
  });
});
