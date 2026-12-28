/**
 * Keeping a note with the words it was made on: what is stored of a passage, and how it
 * is found again in a lesson that has changed since. See `docs/notes.md`.
 */
import type { Passage } from './api';
import { oneLine, type Reading, type Span } from './readingText';

/** The longest passage the API stores. */
export const MAX_QUOTE = 4000;
const MAX_PARAGRAPH = 4000;
const MAX_AROUND = 40;

/** A paragraph that shares half its words with the stored one is taken for it. */
const LIKE = 0.5;
/** Words this long do not turn up somewhere else by accident. */
const DISTINCTIVE = 20;
/** With this many characters around it as they were, it is the same place in the text. */
const ENOUGH = 12;

type Text = Pick<Reading<unknown>, 'text' | 'blocks' | 'pieces'>;

/** Where a passage is now, or, when it is lost, the paragraph it was in. */
export interface Place extends Span {
  lost: boolean;
}

export function passageAt({ text, blocks }: Text, span: Span): Passage {
  const index = blocks.findIndex((block) => span.start < block.end);
  return {
    quote: cut(text, span.start, span.end),
    prefix: cut(text, Math.max(0, span.start - MAX_AROUND), span.start),
    suffix: cut(text, span.end, span.end + MAX_AROUND),
    start: span.start,
    paragraph: paragraphText(text, blocks[index]),
    paragraph_index: index,
  };
}

/** What is stored of a paragraph: its beginning, when it is long. */
function paragraphText(text: string, { start, end }: Span): string {
  return cut(text, start, Math.min(end, start + MAX_PARAGRAPH));
}

/** Like `slice`, without the half of a character that a cut would leave. */
function cut(text: string, start: number, end: number): string {
  return text
    .slice(start, end)
    .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
}

/** Null only for a lesson without any text. */
export function findPassage(passage: Passage, reading: Text): Place | null {
  const { blocks, text } = reading;
  if (blocks.length === 0) return null;
  const at = (start: number): Place => ({
    start,
    end: start + passage.quote.length,
    lost: false,
  });
  if (isUnchanged(passage, text)) return at(passage.start);
  const paragraph = paragraphLike(passage, reading);
  const start = findWords(passage, reading, paragraph);
  if (start !== null) return at(start);

  const last = blocks.length - 1;
  const beside = paragraph ?? blocks[Math.min(passage.paragraph_index, last)];
  return { start: beside.start, end: beside.end, lost: true };
}

/** Where each of several passages is, by the ID of its note. */
export function findPassages(
  passages: Iterable<readonly [string, Passage | null | undefined]>,
  reading: Text | null,
): Map<string, Place> {
  const places = new Map<string, Place>();
  for (const [note, passage] of passages) {
    const place = passage && reading && findPassage(passage, reading);
    if (place) places.set(note, place);
  }
  return places;
}

/** Whether the words are where they were, with the same text around them. */
function isUnchanged(
  { quote, prefix, suffix, start }: Passage,
  text: string,
): boolean {
  const from = start - prefix.length;
  const words = prefix + quote + suffix;
  // The lesson ended there when less was stored of what follows.
  const complete =
    suffix.length === MAX_AROUND || from + words.length === text.length;
  return complete && text.startsWith(words, from);
}

/**
 * Where the words are now, or null when they are gone. Every character around them that
 * is as it was speaks for a place. So does the paragraph they were in, if they were in it
 * once. The nearest of equals is taken, and a short phrase only with enough of this, for
 * otherwise it was found by accident.
 */
function findWords(
  passage: Passage,
  { text: lines, pieces }: Text,
  paragraph: Span | null,
): number | null {
  // Paragraphs may have been split or joined anywhere in this.
  const text = oneLine(lines);
  const quote = oneLine(passage.quote);
  const before = oneLine(passage.prefix);
  const after = oneLine(passage.suffix);

  // A short phrase is not a part of a word, as "art" is of "heart", unless it was one.
  const original = before + quote + after;
  const cut = {
    start: splitsWord(original, before.length),
    end: splitsWord(original, before.length + quote.length),
  };
  // Nor of a formula, which is always marked whole.
  const isWhole = (
    within: string,
    formulas: readonly Span[],
    start: number,
  ) => {
    const end = start + quote.length;
    return (
      (cut.start || !splitsWord(within, start)) &&
      (cut.end || !splitsWord(within, end)) &&
      !formulas.some((formula) =>
        [start, end].some((at) => formula.start < at && at < formula.end),
      )
    );
  };
  const formulas = pieces.filter((piece) => piece.formula);
  const own = oneLine(passage.paragraph);
  const ownFormulas = formulasIn(own);
  const [, again] = [...occurrences(own, quote)].filter((start) =>
    isWhole(own, ownFormulas, start),
  );

  let best: { start: number; support: number; distance: number } | null = null;
  for (const start of occurrences(text, quote)) {
    const end = start + quote.length;
    const inside =
      paragraph && start >= paragraph.start && start < paragraph.end;
    const support =
      sameAtEnd(before, text.slice(0, start)) +
      sameAtStart(after, text.slice(end)) +
      (inside && again === undefined ? ENOUGH : 0);
    const distance = Math.abs(start - passage.start);
    const better =
      !best ||
      support > best.support ||
      (support === best.support && distance < best.distance);
    const counts =
      quote.length >= DISTINCTIVE ||
      (support >= ENOUGH && isWhole(text, formulas, start));
    if (better && counts) best = { start, support, distance };
  }
  return best?.start ?? null;
}

function* occurrences(text: string, words: string): Generator<number> {
  let at = text.indexOf(words);
  while (at !== -1) {
    yield at;
    at = text.indexOf(words, at + 1);
  }
}

/** The formulas in a stored paragraph, or what looks like one in code. */
function formulasIn(paragraph: string): Span[] {
  return [...paragraph.matchAll(/\\\(.*?\\\)/g)].map((found) => ({
    start: found.index,
    end: found.index + found[0].length,
  }));
}

function sameAtStart(a: string, b: string): number {
  let count = 0;
  while (count < a.length && a[count] === b[count]) count += 1;
  return count;
}

function sameAtEnd(a: string, b: string): number {
  let count = 0;
  while (count < a.length && a.at(-1 - count) === b.at(-1 - count)) count += 1;
  return count;
}

const WORDS = new Intl.Segmenter(undefined, { granularity: 'word' });

/** Whether a word or a number goes on past a position, as in "ar|t" and "5|,000". */
function splitsWord(text: string, at: number): boolean {
  // An apostrophe only adds to a word: "wall" is still whole in "wall’s".
  if (/['’]/.test(text.slice(Math.max(0, at - 1), at + 1))) return false;
  const word = WORDS.segment(text).containing(at);
  return word !== undefined && word.index < at;
}

/** The paragraph most like the stored one, if any is like it; the nearest of equals. */
function paragraphLike(
  { paragraph, paragraph_index: number }: Passage,
  { text, blocks }: Text,
): Span | null {
  const words = countWords(paragraph);
  const isShort = paragraph.length < DISTINCTIVE;
  let best: { block: Span; likeness: number; distance: number } | null = null;
  for (const [index, block] of blocks.entries()) {
    const current = paragraphText(text, block);
    const likeness =
      current === paragraph ? 1 : sharedWords(words, countWords(current));
    const distance = Math.abs(index - number);
    // A table often has the same in several cells, and only their number tells them apart.
    const ofTable = block.cell || blocks[number]?.cell;
    if (likeness < LIKE || (isShort && ofTable && distance > 0)) continue;
    if (
      !best ||
      likeness > best.likeness ||
      (likeness === best.likeness && distance < best.distance)
    ) {
      best = { block, likeness, distance };
    }
  }
  return best?.block ?? null;
}

function countWords(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
}

/** The share of words two paragraphs have in common, from 0 to 1. */
function sharedWords(a: Map<string, number>, b: Map<string, number>): number {
  const total = (counts: Map<string, number>) =>
    [...counts.values()].reduce((sum, count) => sum + count, 0);
  let shared = 0;
  for (const [word, count] of a) shared += Math.min(count, b.get(word) ?? 0);
  return (2 * shared) / Math.max(1, total(a) + total(b));
}
