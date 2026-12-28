/** Notes for the demo and the screenshots, on passages of the sample lessons. */
import type { Passage } from '../lib/api';
import { EXPLAIN } from '../lib/notes';
import { answeredQuestion, type FakeAnswer } from './notes';
import type { FakeServer } from './server';

interface SampleNote {
  id: string;
  lesson: string;
  daysAgo: number;
  /** The words before the passage, and the passage; without them, the whole lesson. */
  on?: [before: string, quote: string];
  messages?: [text: string, answer?: FakeAnswer][];
  unread?: boolean;
}

const SAMPLE_NOTES: SampleNote[] = [
  {
    id: 'n-planks',
    lesson: 'l-theseus',
    daysAgo: 37,
    on: [
      'Now two ships have a claim to be the original. ',
      'The puzzle forces a choice between continuity of form and continuity of material.',
    ],
    messages: [['The same goes for a band that has replaced every member.']],
  },
  {
    id: 'n-pillow',
    lesson: 'l-ozu',
    daysAgo: 23,
    on: [
      'They give the film room to breathe and ',
      'let feelings settle without dialogue',
    ],
  },
  {
    id: 'n-half',
    lesson: 'l-harmonic',
    daysAgo: 3,
    on: [
      'Every group adds at least one half, and ',
      'there are infinitely many groups',
    ],
    messages: [
      [
        'Why is a half each time enough?',
        {
          title: 'Why adding a half forever has no limit',
          markdown:
            'Because you can pass any number you like. To get beyond 100, take 200 groups: each is worth at least $\\frac{1}{2}$, so together they add at least 100. For a million, take two million groups.\n\nThe single terms shrink towards zero, but the *groups* never get smaller than a half.',
        },
      ],
    ],
    unread: true,
  },
  {
    id: 'n-modulo',
    lesson: 'l-hash',
    daysAgo: 2,
    on: ['then takes that number ', 'modulo the array’s length'],
    messages: [['The remainder, so it is always a place in the array.']],
  },
  {
    id: 'n-visit',
    lesson: 'l-vermeer',
    daysAgo: 0,
    messages: [['Go and see it at the Rijksmuseum.']],
  },
  {
    id: 'n-blue',
    lesson: 'l-vermeer',
    daysAgo: 0,
    on: [
      'the cloth on the table are painted with ',
      'natural ultramarine, a pigment ground from lapis lazuli',
    ],
  },
  {
    id: 'n-wall',
    lesson: 'l-vermeer',
    daysAgo: 0,
    on: [
      'lets every surface answer it differently. ',
      'The whitewashed wall is not white at all',
    ],
    messages: [
      [
        EXPLAIN,
        {
          title: 'Why the white wall isn’t painted white',
          markdown:
            'A white wall shows the colour of the light that falls on it, and that light changes across the room: warmer near the window, cooler further in.\n\nVermeer painted those greys. Your eye allows for the light, as it does in a real room, and tells you the wall is **white**.',
        },
      ],
      [
        'So something white is the best place to see the colour of light?',
        {
          title: 'White things show the colour of light',
          markdown:
            'Yes. White reflects all visible colours about equally, so a tint on it comes from the light, or from something coloured nearby.',
        },
      ],
    ],
  },
];

/** Give the lessons that `server` has their notes. */
export function addSampleNotes(server: FakeServer): void {
  const now = server.now().getTime();
  SAMPLE_NOTES.forEach((sample, index) => {
    if (!server.lesson(sample.lesson)) return;
    const minutesAgo =
      sample.daysAgo * 24 * 60 + (SAMPLE_NOTES.length - index) * 5;
    const at = new Date(now - minutesAgo * 60_000).toISOString();
    server.notes.add({
      id: sample.id,
      lesson_id: sample.lesson,
      passage: sample.on ? passage(...sample.on) : null,
      created_at: at,
      updated_at: at,
      local_date: at.slice(0, 10),
      messages: (sample.messages ?? []).map(([text, answer], position) => ({
        id: `${sample.id}-${position}`,
        text,
        created_at: at,
        edited_at: null,
        question: answer ? answeredQuestion(at, answer, sample.unread) : null,
      })),
    });
  });
}

function passage(before: string, quote: string): Passage {
  return {
    quote,
    prefix: before.slice(-40),
    suffix: '',
    start: 0,
    paragraph: before + quote,
    paragraph_index: 0,
  };
}
