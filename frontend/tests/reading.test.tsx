import { render } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { InertMarkdown } from '../src/components/InertMarkdown';
import { SAMPLE_LESSONS } from '../src/fake/lessons';
import { LessonBody } from '../src/features/lesson/LessonBody';
import { Glossary, KeyIdeas } from '../src/features/lesson/LessonEnd';
import { partMarks, segments, type TextMark } from '../src/lib/marks';
import { readPage, selectedSpan, type Span } from '../src/lib/readingText';
import { splitSections } from '../src/lib/sections';

const RICH = `First *words* with \`code\`, $x^2$, and "quotes".
Same paragraph, new line.

## A heading

- one
- two **bold**
  - nested

  after

| Name | Value |
|---|---|
| pi | $\\pi$ |
| e | 2.718 |

$$
\\int_0^1 f
$$

\`\`\`py
def f():
    return 1
\`\`\`

> Quoted *here*

Broken $\\frac{$ and <b>raw</b> ![alt](https://x.example/a.png) end.[^1]

[^1]: A footnote.`;

const RICH_TEXT = [
  'First words with code, \\(x^2\\), and “quotes”. Same paragraph, new line.',
  'A heading',
  'one',
  'two bold',
  'nested',
  'after',
  'Name',
  'Value',
  'pi',
  '\\(\\pi\\)',
  'e',
  '2.718',
  '\\(\\int_0^1 f\\)',
  'def f():\n    return 1',
  'Quoted here',
  'Broken \\(\\frac{\\) and raw  end.1',
  'Footnotes',
  'A footnote. ↩',
].join('\n');

function show(markdown: string, marks: TextMark[] = []) {
  const { container } = render(
    <div data-part="text">
      <InertMarkdown markdown={markdown} marks={marks} />
    </div>,
  );
  return container;
}

/** What each `<mark>` of a note covers, as reading text. */
function marked(container: HTMLElement, note: string): string[] {
  return [...container.querySelectorAll('mark')]
    .filter((mark) => mark.dataset.notes?.split(' ').includes(note))
    .map((mark) => readPage(wrap(mark)).text);
}

function wrap(node: Node): HTMLElement {
  const page = document.createElement('div');
  const part = document.createElement('div');
  part.dataset.part = 'text';
  part.append(node.cloneNode(true));
  page.append(part);
  return page;
}

describe('reading text', () => {
  test('is the text as displayed, with a line for each block and formulas as TeX', () => {
    const page = readPage(show(RICH));
    expect(page.text).toBe(RICH_TEXT);
    const words = ({ start, end }: Span) => page.text.slice(start, end);
    expect(page.blocks.map(words)).toHaveLength(18);
    expect(page.blocks.filter(({ cell }) => cell).map(words)).toEqual([
      'Name',
      'Value',
      'pi',
      '\\(\\pi\\)',
      'e',
      '2.718',
    ]);
  });

  test('is the same with and without marks, wherever they are', () => {
    const page = readPage(show(RICH));
    // Spans that begin and end inside words, blocks, and formulas.
    for (let start = 0; start < page.text.length; start += 7) {
      const end = Math.min(page.text.length, start + 3 + ((start * 13) % 90));
      const container = show(RICH, [{ note: 'n', start, end }]);
      expect(readPage(container).text).toBe(page.text);
      // Formulas are marked whole.
      const cut = page.pieces.filter(
        (piece) => piece.formula && piece.start < end && piece.end > start,
      );
      const from = Math.min(start, ...cut.map((piece) => piece.start));
      const to = Math.max(end, ...cut.map((piece) => piece.end));
      expect(flat(marked(container, 'n').join(''))).toBe(
        flat(page.text.slice(from, to)),
      );
    }
  });

  test('joins the parts of a page in order', () => {
    const { container } = render(
      <>
        <div data-part="body-0">
          <p>One</p>
        </div>
        <p>Not part of the lesson text</p>
        <ol data-part="ideas">
          <li>Two</li>
          <li>Three</li>
        </ol>
      </>,
    );
    const page = readPage(container);
    expect(page.text).toBe('One\nTwo\nThree');
    expect(page.parts).toEqual({
      'body-0': { start: 0, end: 3 },
      ideas: { start: 4, end: 13 },
    });
  });
});

/** White space between blocks is not marked, so it is left out of comparisons. */
function flat(text: string): string {
  return text.replace(/\s/g, '');
}

describe('marks', () => {
  test('cover formulas whole, displayed ones too', () => {
    const { text } = readPage(show(RICH));
    const inline = text.indexOf('x^2') + 1;
    const display = text.indexOf('int_0') + 1;
    const container = show(RICH, [
      { note: 'a', start: inline, end: inline + 1 },
      { note: 'b', start: display, end: display + 1 },
    ]);
    expect(marked(container, 'a')).toEqual(['\\(x^2\\)']);
    expect(marked(container, 'b')).toEqual(['\\(\\int_0^1 f\\)']);
    expect(container.querySelector('mark .katex-display')).not.toBeNull();
  });

  test('of overlapping notes keep apart, the shortest passage first', () => {
    const container = show('one two three four', [
      { note: 'long', start: 0, end: 13 },
      { note: 'short', start: 4, end: 7 },
      { note: 'late', start: 8, end: 18 },
    ]);
    const marks = [...container.querySelectorAll('mark')].map((mark) => [
      mark.textContent,
      mark.dataset.notes,
      mark.dataset.ends,
    ]);
    expect(marks).toEqual([
      ['one ', 'long', undefined],
      ['two', 'short long', 'short'],
      [' ', 'long', undefined],
      ['three', 'late long', 'long'],
      [' four', 'late', 'late'],
    ]);
  });

  test('of a passage that is gone stand after its paragraph, without text', () => {
    const container = show('First.\n\nSecond *part*.\n\nThird.', [
      { note: 'n', start: 19, end: 19, lost: true },
    ]);
    const mark = container.querySelector('mark');
    expect(mark).toHaveAttribute('data-lost');
    expect(mark).toBeEmptyDOMElement();
    expect(mark?.parentElement).toHaveTextContent('Second part.');
    expect(mark?.parentElement?.lastChild).toBe(mark);
    expect(readPage(container).text).toBe('First.\nSecond part.\nThird.');
  });
});

describe('lesson text', () => {
  const lesson = SAMPLE_LESSONS.find(({ id }) => id === 'l-harmonic')!;
  const page = (marks: Record<string, TextMark[]>) =>
    render(
      <>
        <LessonBody markdown={lesson.body} illustrations={[]} marks={marks} />
        <KeyIdeas ideas={lesson.keyIdeas} marks={marks.ideas} />
        <Glossary entries={lesson.glossary} marks={marks.glossary} />
      </>,
    ).container;

  test('is the body, then the key ideas, then the glossary', () => {
    const { text, parts } = readPage(page({}));
    expect(Object.keys(parts)).toEqual([
      ...splitSections(lesson.body).map((_, index) => `body-${index}`),
      'ideas',
      'glossary',
    ]);
    const end = [
      ...lesson.keyIdeas,
      ...lesson.glossary.flatMap(({ term, definition }) => [term, definition]),
    ];
    expect(text.endsWith(end.join('\n'))).toBe(true);
  });

  test('is marked in every part, in the part’s own positions', () => {
    const { text, parts } = readPage(page({}));
    const phrases = Object.entries(parts).map(([part, { start, end }]) => {
      // A few words from the last paragraph of the part.
      const line = text.slice(start, end).split('\n').at(-1)!;
      const words = line.split(' ').slice(0, 3).join(' ');
      const at = text.lastIndexOf(line, end) - start;
      return { part, words, at };
    });
    const marks = Object.fromEntries(
      phrases.map(({ part, words, at }) => [
        part,
        [{ note: part, start: at, end: at + words.length }],
      ]),
    );
    const container = page(marks);
    expect(readPage(container).text).toBe(text);
    for (const { part, words } of phrases) {
      expect(marked(container, part).join(' ')).toBe(words);
    }
  });
});

describe('the marks for a lesson', () => {
  const parts = {
    one: { start: 0, end: 10 },
    two: { start: 11, end: 20 },
    none: { start: 20, end: 20 },
  };

  test('are given to the parts they are in, in the part’s positions', () => {
    const places = new Map([
      ['a', { start: 2, end: 5, lost: false }],
      ['b', { start: 11, end: 20, lost: true }],
    ]);
    expect(partMarks(places, parts)).toEqual({
      one: [{ note: 'a', start: 2, end: 5, lost: false }],
      two: [{ note: 'b', start: 0, end: 9, lost: true }],
      none: [],
    });
  });

  test('end once, also when a passage goes on in the next part', () => {
    const places = new Map([['a', { start: 8, end: 14, lost: false }]]);
    const { one, two } = partMarks(places, parts);
    const ends = (marks: readonly TextMark[] = [], end: number) =>
      segments({ start: 0, end }, marks).flatMap((part) => part.ends);
    expect(ends(one, 10)).toEqual([]);
    expect(ends(two, 9)).toEqual(['a']);
  });
});

describe('selections', () => {
  function range(from: [Node, number], to: [Node, number]): Range {
    const selected = document.createRange();
    selected.setStart(...from);
    selected.setEnd(...to);
    return selected;
  }
  const words = (container: HTMLElement, selected: Range) => {
    const page = readPage(container);
    const span = selectedSpan(selected, page);
    return span && page.text.slice(span.start, span.end);
  };

  test('are found from text to text, without white space at the ends', () => {
    const container = show('One two.\n\nThree *four* five.');
    const [first, second] = container.querySelectorAll('p');
    const one = first.firstChild!;
    expect(words(container, range([one, 3], [one, 8]))).toBe('two.');
    expect(
      words(container, range([one, 4], [second.querySelector('em')!, 1])),
    ).toBe('two.\nThree four');
    // A triple click ends at the start of the next paragraph.
    expect(words(container, range([one, 0], [second, 0]))).toBe('One two.');
    expect(words(container, range([one, 3], [one, 4]))).toBeNull();
  });

  test('take in a formula whole when part of it is selected', () => {
    const container = show('Let $x^2$ be.');
    const paragraph = container.querySelector('p')!;
    const inside = container.querySelector('.katex-html .mord')!;
    const [before, , after] = paragraph.childNodes;
    expect(words(container, range([before, 0], [inside, 1]))).toBe(
      'Let \\(x^2\\)',
    );
    expect(words(container, range([after, 1], [after, 3]))).toBe('be');
    // Starting right behind the formula does not take it in.
    const formula = container.querySelector('.katex')!;
    expect(
      words(container, range([formula, formula.childNodes.length], [after, 3])),
    ).toBe('be');
  });

  test('outside the lesson text are nothing', () => {
    const { container } = render(
      <>
        <p>Title</p>
        <div data-part="body-0">
          <p>Words</p>
        </div>
      </>,
    );
    const title = container.querySelector('p')!;
    expect(words(container, range([title, 0], [title, 1]))).toBeNull();
  });
});
