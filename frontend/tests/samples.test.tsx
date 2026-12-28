/** The demo's notes are on words its lessons really have. */
import { waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
import { addSampleNotes } from '../src/fake/sampleNotes';
import { newServer } from './reader';
import { renderApp } from './render';

const server = newServer();
addSampleNotes(server);
const marked = server.notes.all().filter(({ passage }) => passage);

test.each([...new Set(marked.map(({ lesson_id }) => lesson_id))])(
  '%s has its notes',
  async (lesson) => {
    renderApp({ server, path: `/lessons/${lesson}` });
    await waitFor(() =>
      expect(document.querySelectorAll('mark[data-ends]')).toHaveLength(
        marked.filter(({ lesson_id }) => lesson_id === lesson).length,
      ),
    );
    expect(document.querySelector('mark[data-lost]')).toBeNull();
  },
);
