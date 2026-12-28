/**
 * Marks on passages of a lesson: which text belongs to which notes, and a rehype plugin
 * that wraps it in `<mark>` before React renders it.
 */
import type { Place } from './passages';
import {
  BLOCK_TAGS,
  CELL_TAGS,
  read,
  type Piece,
  type Span,
  type Tree,
} from './readingText';

/** A note's passage, in positions of the text it is drawn in. */
export interface TextMark extends Span {
  note: string;
  /** The passage is gone; the mark stands at `end`, after the paragraph it was in. */
  lost?: boolean;
}

/** The marks in each part of a lesson, in the part's own positions. */
export type PartMarks = Partial<Record<string, readonly TextMark[]>>;

/** The marks for the places of notes in the reading text whose `parts` are given. */
export function partMarks(
  places: ReadonlyMap<string, Place>,
  parts: Record<string, Span>,
): PartMarks {
  const marksIn = (part: Span) =>
    [...places]
      .filter(([, { start, end }]) => start < part.end && end > part.start)
      .map(([note, { start, end, lost }]) => ({
        // A passage that goes on in the next part keeps its end beyond this one, so
        // that it ends once.
        note,
        start: start - part.start,
        end: end - part.start,
        lost,
      }));
  return Object.fromEntries(
    Object.entries(parts).map(([name, part]) => [name, marksIn(part)]),
  );
}

export interface Segment extends Span {
  /** The notes it belongs to, the shortest passage first; empty for plain text. */
  notes: string[];
  /** The notes whose passage ends with it. */
  ends: string[];
}

/** Split a stretch of text wherever a passage begins or ends. */
export function segments(span: Span, marks: readonly TextMark[]): Segment[] {
  const inside = marks
    .flatMap((mark) => [mark.start, mark.end])
    .filter((cut) => cut > span.start && cut < span.end);
  const cuts = [...new Set([span.start, ...inside, span.end])].sort(
    (a, b) => a - b,
  );
  return cuts
    .slice(1)
    .map((end, index) => segment({ start: cuts[index], end }, marks));
}

function segment({ start, end }: Span, marks: readonly TextMark[]): Segment {
  const over = marks
    .filter((mark) => !mark.lost && mark.start < end && mark.end > start)
    .sort((a, b) => a.end - a.start - (b.end - b.start));
  return {
    start,
    end,
    notes: over.map((mark) => mark.note),
    ends: over.filter((mark) => mark.end <= end).map((mark) => mark.note),
  };
}

export function sameMarks(
  a: readonly TextMark[],
  b: readonly TextMark[],
): boolean {
  return (
    a.length === b.length &&
    a.every(({ note, start, end, lost }, index) => {
      const other = b[index];
      return (
        note === other.note &&
        start === other.start &&
        end === other.end &&
        lost === other.lost
      );
    })
  );
}

/** The notes whose passage is gone from the paragraph that ends at `end`. */
export function lostAt(end: number, marks: readonly TextMark[]): string[] {
  return marks
    .filter((mark) => mark.lost && mark.end === end)
    .map((mark) => mark.note);
}

/** The parts of a hast node used here. */
interface ParsedNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: ParsedNode[];
}

function isMath(node: ParsedNode | undefined): boolean {
  const classes = node?.properties?.className;
  return (
    node?.tagName === 'code' &&
    Array.isArray(classes) &&
    classes.includes('language-math')
  );
}

/** The parsed Markdown as it is before KaTeX, which looks for `code` in `pre`. */
const PARSED: Tree<ParsedNode> = {
  kind: (node) => {
    if (node.type === 'text') return 'text';
    const formula =
      isMath(node) || (node.tagName === 'pre' && isMath(node.children?.[0]));
    return formula ? 'formula' : 'element';
  },
  isBlock: (node) => BLOCK_TAGS.has(node.tagName ?? ''),
  isTableCell: (node) => CELL_TAGS.has(node.tagName ?? ''),
  isCode: (node) => node.tagName === 'pre',
  children: (node) => node.children ?? [],
  value: (node) =>
    node.value ??
    (node.children ?? []).map((child) => PARSED.value(child)).join(''),
};

/** Put `marks` into the parsed Markdown. Must run before `rehype-katex`. */
export function rehypeMarks(options: { marks: readonly TextMark[] }) {
  const { marks } = options;
  return (root: ParsedNode) => {
    if (marks.length === 0) return;
    const { blocks, pieces } = read([root], PARSED);
    const blockEnds = new Set(blocks.map((block) => block.end));
    const marked = new Map<ParsedNode, ParsedNode[]>();
    for (const piece of pieces) {
      const nodes = piece.formula
        ? [markNode(segment(piece, marks), piece.node)]
        : markText(piece, marks);
      const lost = blockEnds.has(piece.end) ? lostAt(piece.end, marks) : [];
      marked.set(piece.node, [...nodes, ...lost.map(lostNode)]);
    }
    replaceIn(root, marked);
  };
}

function markText(
  piece: Piece<ParsedNode>,
  marks: readonly TextMark[],
): ParsedNode[] {
  const source = piece.node.value ?? '';
  const at = (position: number) => piece.skipped + position - piece.start;
  const text = (from: number, to?: number): ParsedNode => ({
    type: 'text',
    value: source.slice(from, to),
  });
  return [
    text(0, piece.skipped),
    ...segments(piece, marks).map((part) =>
      markNode(part, text(at(part.start), at(part.end))),
    ),
    text(at(piece.end)),
  ].filter((node) => node.value !== '');
}

function markNode({ notes, ends }: Segment, node: ParsedNode): ParsedNode {
  if (notes.length === 0) return node;
  const properties: Record<string, unknown> = { dataNotes: notes.join(' ') };
  if (ends.length > 0) properties.dataEnds = ends.join(' ');
  return { type: 'element', tagName: 'mark', properties, children: [node] };
}

function lostNode(note: string): ParsedNode {
  const properties = { dataNotes: note, dataEnds: note, dataLost: true };
  return { type: 'element', tagName: 'mark', properties, children: [] };
}

function replaceIn(node: ParsedNode, marked: Map<ParsedNode, ParsedNode[]>) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    const nodes = marked.get(child);
    if (!nodes) replaceIn(child, marked);
    return nodes ?? [child];
  });
}
