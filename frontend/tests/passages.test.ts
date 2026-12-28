import { describe, expect, test } from 'vitest';
import { findPassage, passageAt } from '../src/lib/passages';
import type { Reading, Span } from '../src/lib/readingText';

type Text = Pick<Reading<unknown>, 'text' | 'blocks' | 'pieces'>;

/**
 * Reading text with one paragraph per argument, or a table cell if that begins with `|`.
 * In it `\(TeX\)` is a formula.
 */
function text(...paragraphs: string[]): Text {
  let start = 0;
  const blocks = paragraphs.map((paragraph) => {
    const cell = paragraph.startsWith('|');
    const block = { start, end: start + paragraph.length - Number(cell), cell };
    start = block.end + 1;
    return block;
  });
  const words = paragraphs.map((words) => words.replace(/^\|/, '')).join('\n');
  const pieces = [...words.matchAll(/\\\(.*?\\\)/g)].map((found) => ({
    node: null,
    formula: true,
    skipped: 0,
    start: found.index,
    end: found.index + found[0].length,
  }));
  return { text: words, blocks, pieces };
}

/** The same text, with a `\(` that is only that, as in code. */
const withoutFormulas = (within: Text): Text => ({ ...within, pieces: [] });

function spanOf(within: Text, words: string, occurrence = 1) {
  let start = -1;
  for (let count = 0; count < occurrence; count += 1) {
    start = within.text.indexOf(words, start + 1);
  }
  expect(start).toBeGreaterThanOrEqual(0);
  return { start, end: start + words.length };
}

const mark = (within: Text, words: string, occurrence?: number) =>
  passageAt(within, spanOf(within, words, occurrence));

const lostBy = ({ start, end }: Span) => ({ start, end, lost: true });

/** Numbers below a limit that look random and are the same in every run. */
function numbers(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
}

const OPENING = 'Vermeer gives the scene one source of light, a window.';
const WALL = 'The whitewashed wall is not white at all. The wall is grey.';
const BLUE = 'The apron is painted with natural ultramarine, a costly blue.';

describe('a passage', () => {
  test('keeps its words, what is around them, and the paragraph it starts in', () => {
    const lesson = text(OPENING, WALL, BLUE);
    expect(mark(lesson, 'not white at all')).toEqual({
      quote: 'not white at all',
      prefix: `${OPENING}\nThe whitewashed wall is `.slice(-40),
      suffix: `. The wall is grey.\n${BLUE}`.slice(0, 40),
      start: OPENING.length + 1 + 24,
      paragraph: WALL,
      paragraph_index: 1,
    });
  });

  test('across paragraphs belongs to the first of them', () => {
    const lesson = text(OPENING, WALL, BLUE);
    const passage = mark(lesson, 'grey.\nThe apron');
    expect(passage.paragraph_index).toBe(1);
    expect(findPassage(passage, lesson)).toEqual({
      ...spanOf(lesson, 'grey.\nThe apron'),
      lost: false,
    });
  });

  test('never cuts a character in half', () => {
    // Each 𝒳 takes two UTF-16 units, so cuts at 40 and 4,000 would split one.
    const long = `a${'𝒳'.repeat(2500)}`;
    const lesson = text(`${long} here ${long}`);
    const passage = mark(lesson, 'here');
    for (const part of [passage.prefix, passage.suffix, passage.paragraph]) {
      // Half a character cannot be encoded.
      expect(() => encodeURIComponent(part)).not.toThrow();
    }
    expect(passage.prefix.length).toBeLessThanOrEqual(40);
    expect(passage.paragraph.length).toBeLessThanOrEqual(4000);
  });
});

describe('finding a passage again', () => {
  const before = text(OPENING, WALL, BLUE);

  test('in the same text gives the same place, also for repeated words', () => {
    for (const occurrence of [1, 2]) {
      const passage = mark(before, 'wall', occurrence);
      expect(findPassage(passage, before)).toEqual({
        ...spanOf(before, 'wall', occurrence),
        lost: false,
      });
    }
  });

  test('follows words that moved', () => {
    const after = text('A new first paragraph.', BLUE, OPENING, WALL);
    const passage = mark(before, 'natural ultramarine');
    expect(findPassage(passage, after)).toEqual({
      ...spanOf(after, 'natural ultramarine'),
      lost: false,
    });
  });

  test('tells repeated words apart by what is around them', () => {
    const after = text(
      OPENING,
      'A wall. The whitewashed wall is not white at all. The wall is dark grey.',
      BLUE,
    );
    for (const [occurrence, moved] of [
      [1, 2],
      [2, 3],
    ]) {
      expect(findPassage(mark(before, 'wall', occurrence), after)).toEqual({
        ...spanOf(after, 'wall', moved),
        lost: false,
      });
    }
  });

  test.each([
    [
      'its own',
      ['The whitewashed wall is not white at all.', 'The wall is grey.'],
    ],
    [
      'another',
      [
        'The whitewashed wall is not white at all.',
        `${BLUE} The wall is grey.`,
      ],
    ],
  ])('goes with its sentence into %s paragraph', (_, paragraphs) => {
    // The longer sentence, with the same word in it, is more like the old paragraph.
    const after = text(OPENING, ...paragraphs);
    expect(findPassage(mark(before, 'wall', 2), after)).toEqual({
      ...spanOf(after, 'wall', 2),
      lost: false,
    });
  });

  test('goes with its sentence, also when another begins alike', () => {
    const first =
      'The first wall is grey in the morning, when the sun is behind the house.';
    const second = 'The second wall is grey in the evening.';
    const passage = mark(text(OPENING, `${first} ${second}`, BLUE), 'wall', 2);
    const after = text(OPENING, first, second, BLUE);
    expect(findPassage(passage, after)).toEqual({
      ...spanOf(after, 'wall', 2),
      lost: false,
    });
  });

  test('does not mind where paragraphs begin and end', () => {
    const [holes, grey, map] = [
      'The plaster is uneven and full of small holes.',
      'It is grey.',
      'Vermeer painted over a map.',
    ];
    const joined = text(OPENING, `${holes} ${grey} ${map}`, BLUE);
    const split = text(OPENING, holes, grey, map, BLUE);
    for (const words of [grey, `${grey} Vermeer`, `holes. ${grey} Vermeer`]) {
      const span = spanOf(joined, words);
      const place = { ...span, lost: false };
      expect(findPassage(passageAt(joined, span), split)).toEqual(place);
      expect(findPassage(passageAt(split, span), joined)).toEqual(place);
    }
  });

  test('prefers the paragraph it was in', () => {
    const passage = mark(before, 'light, a window');
    const after = text(
      'Look for the light, a window.',
      'Vermeer now gives the whole scene one source: the light, a window.',
      WALL,
    );
    expect(findPassage(passage, after)).toEqual({
      ...spanOf(after, 'light, a window', 2),
      lost: false,
    });
  });

  test.each(['daylight', 'mornings'])(
    'knows the paragraph by its words, also with “%s” in it',
    (other) => {
      const room = (light: string) =>
        text(
          WALL,
          `In this room ${light} from the left. The painter knew ${other} well and trusted it.`,
        );
      const after = room('soft light comes');
      const passage = mark(room('the light falls'), 'light');
      expect(findPassage(passage, after)).toEqual({
        ...spanOf(after, 'light'),
        lost: false,
      });
    },
  );

  test.each(['3', '3 rooms'])(
    'does not take anything else for a table cell with “%s” in it',
    (words) => {
      const cell = `|${words}`;
      const rooms = (delft: string) =>
        text(OPENING, '|Delft', delft, '|Gouda', cell, BLUE, words);
      const passage = mark(rooms(cell), '3');
      const changed = rooms('|4');
      expect(findPassage(passage, changed)).toEqual(lostBy(changed.blocks[2]));
      // It is still the third paragraph, whatever is around it now.
      const around = text(BLUE, '|Leiden', cell, '|The Hague', cell, OPENING);
      expect(findPassage(passage, around)).toEqual({
        ...spanOf(around, '3'),
        lost: false,
      });
    },
  );

  test('does not take a table cell for a heading either', () => {
    const headed = (heading: string) => text(OPENING, heading, BLUE, '|Delft');
    const changed = headed('Leiden');
    expect(findPassage(mark(headed('Delft'), 'Delft'), changed)).toEqual(
      lostBy(changed.blocks[1]),
    );
  });

  test('knows a short heading by its words, wherever it is', () => {
    const passage = mark(text(OPENING, 'The wall', BLUE), 'The wall');
    const between = text(OPENING, 'New.', 'The wall', `Look: ${BLUE}`);
    expect(findPassage(passage, between)).toEqual({
      ...spanOf(between, 'The wall'),
      lost: false,
    });
    const reworded = text('New.', OPENING, 'The grey wall', BLUE);
    expect(findPassage(passage, reworded)).toEqual(lostBy(reworded.blocks[2]));
  });

  test('knows a number by its paragraph, also with it in a formula there', () => {
    const lasted = (time: string) =>
      text(OPENING, `It took ${time}. The share is \\(3 + n\\) in all.`, BLUE);
    const after = lasted('almost 3 months');
    const passage = mark(lasted('about 3 weeks'), '3');
    expect(findPassage(passage, after)).toEqual({
      ...spanOf(after, '3'),
      lost: false,
    });
  });

  test('does not take a paragraph that begins alike for a short one', () => {
    const headed = text('The wall', WALL, 'Blue', BLUE);
    const passage = mark(headed, 'The wall', 1);
    const after = text('The wall and the window', 'The wall', WALL);
    expect(findPassage(passage, after)).toEqual({
      ...spanOf(after, 'The wall', 2),
      lost: false,
    });
  });

  test('finds long words anywhere, even when the paragraph is new', () => {
    const quote = 'painted with natural ultramarine, a costly blue';
    const after = text(
      OPENING,
      `Everything else was cheap, but this, ${quote}`,
    );
    expect(findPassage(mark(before, quote), after)).toEqual({
      ...spanOf(after, quote),
      lost: false,
    });
  });

  test('finds a phrase of its own anywhere, also a heading', () => {
    const heading = 'Light has a colour here';
    const after = text(BLUE, `${WALL} ${heading}, as we saw.`);
    expect(
      findPassage(mark(text(OPENING, heading, WALL), heading), after),
    ).toEqual({ ...spanOf(after, heading), lost: false });
  });

  test('does not take the same word next to it once its sentence is gone', () => {
    const passage = mark(before, 'wall', 2);
    const after = text(
      OPENING,
      'The whitewashed wall is not white at all.',
      BLUE,
    );
    expect(findPassage(passage, after)).toEqual(lostBy(after.blocks[1]));
  });

  test('stays by its paragraph when the words are gone', () => {
    const passage = mark(before, 'not white at all');
    const after = text(
      'A new first paragraph.',
      OPENING,
      'The whitewashed wall is warm near the window. The wall is grey.',
      BLUE,
    );
    expect(findPassage(passage, after)).toEqual(lostBy(after.blocks[2]));
  });

  test('stays at the paragraph’s number when that is gone too', () => {
    const passage = mark(before, 'grey');
    const other = text('One.', 'Two.', 'Three.');
    expect(findPassage(passage, other)).toEqual(lostBy(other.blocks[1]));
    const shorter = text('One.');
    expect(findPassage(passage, shorter)).toEqual(lostBy(shorter.blocks[0]));
    expect(findPassage(passage, text())).toBeNull();
  });

  test('does not jump to the same short word somewhere else', () => {
    const passage = mark(before, 'the', 1);
    const after = text('Into the garden.', 'And the sea.', 'By the way.');
    expect(findPassage(passage, after)?.lost).toBe(true);
  });

  test.each([
    [
      'The craft of seeing starts with patience.',
      'other words that contain it',
    ],
    ['The heart of seeing starts with patience.', 'the same surroundings too'],
    ['Seeing \\(a + art\\) starts with patience, and with time.', 'a formula'],
  ])('does not mark a part of something else: %s (%s)', (changed) => {
    const lesson = text(OPENING, 'The art of seeing starts with patience.');
    const after = text(OPENING, changed);
    expect(findPassage(mark(lesson, 'art'), after)).toEqual(
      lostBy(after.blocks[1]),
    );
  });

  test.each([
    ['about 3 km long', 'about 3', 'about 3.5 km long'],
    ['cost 5 guilders', 'cost 5', 'cost 5,000 guilders'],
    ['the cafe is', 'cafe', 'the cafe\u0301 is'],
    ['यह क है', 'क', 'यह की है'],
  ])('knows a word or number that goes on: %s, %s, %s', (old, words, now) => {
    const around = (middle: string) =>
      text(OPENING, `As we saw, ${middle}, or so they say.`);
    const place = findPassage(mark(around(old), words), around(now));
    expect(place?.lost).toBe(true);
  });

  test.each([
    ['Vermeer painted the wall.', 'Vermeer', 'Vermeer’s wall is painted.'],
    ['光很重要。画家知道。', '光很重要', '因此光很重要。画家知道。'],
  ])('knows a whole word by itself: %s, %s, %s', (old, words, now) => {
    const after = text(OPENING, `Look here. ${now}`);
    const passage = mark(text(OPENING, `Look here. ${old}`), words);
    expect(findPassage(passage, after)).toEqual({
      ...spanOf(after, words),
      lost: false,
    });
  });

  test('knows that the lesson ended there', () => {
    const passage = mark(text(OPENING, 'This is the art'), 'art');
    const after = text(OPENING, 'This is the artist at work.');
    expect(findPassage(passage, after)?.lost).toBe(true);
  });

  test.each([
    ['Use \\(\\d+\\) to match digits.', 'd+'],
    ['Write \\( before a formula and \\) after it.', 'a formula'],
    ['Here \\( only matches a bracket.', 'bracket'],
  ])('does not take code for a formula: %s', (code, words) => {
    const later = 'And here is \\(x^2\\).';
    const lesson = withoutFormulas(text(OPENING, code, later));
    const after = withoutFormulas(text(BLUE, OPENING, code, later));
    expect(findPassage(mark(lesson, words), after)).toEqual({
      ...spanOf(after, words),
      lost: false,
    });
  });

  test('marks a part of a word again when it was one', () => {
    const passage = mark(before, 'white', 1);
    const after = text(OPENING, `Look: ${WALL}`);
    expect(findPassage(passage, after)).toEqual({
      ...spanOf(after, 'white', 1),
      lost: false,
    });
  });

  test('finds the very same words for as long as their paragraph is there', () => {
    const words = `${OPENING} ${WALL} ${BLUE}`.split(' ');
    const next = numbers(7);
    let found = 0;
    let lost = 0;
    for (let round = 0; round < 400; round += 1) {
      const paragraphs = Array.from({ length: 4 }, () =>
        Array.from({ length: 12 }, () => words[next(words.length)]).join(' '),
      );
      const original = text(...paragraphs);
      const own = next(4);
      const block = original.blocks[own];
      const start = block.start + next(block.end - block.start - 4);
      const end = Math.min(block.end, start + 4 + next(25));
      const quote = original.text.slice(start, end);
      if (quote.trim() !== quote) continue;

      const edited = [...paragraphs];
      const [at, removed] = [next(4), next(2)];
      edited.splice(at, removed, `${words[next(words.length)]} inserted`);
      const after = text(...edited);
      const place = findPassage(passageAt(original, { start, end }), after);
      if (removed === 1 && at === own) {
        if (place?.lost) lost += 1;
        else expect(after.text.slice(place?.start, place?.end)).toBe(quote);
      } else {
        const moved = after.blocks[at <= own && removed === 0 ? own + 1 : own];
        const shift = moved.start - block.start;
        expect(place).toEqual({
          start: start + shift,
          end: end + shift,
          lost: false,
        });
        found += 1;
      }
    }
    expect(found).toBeGreaterThan(200);
    expect(lost).toBeGreaterThan(10);
  });
});
