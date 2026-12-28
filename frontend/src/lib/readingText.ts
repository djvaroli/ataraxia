/**
 * A lesson's reading text: the characters that notes count positions in.
 *
 * It is read from the page, to learn what was selected and to find passages, and from
 * the parsed Markdown, to put marks in it before React renders it. Both use the walk
 * below, so that they count alike. `docs/notes.md` defines the text.
 */

/** The nodes of either tree, as the walk needs to see them. */
export interface Tree<N> {
  kind: (node: N) => 'text' | 'formula' | 'element';
  /** Whether the node stands apart from the text around it. */
  isBlock: (node: N) => boolean;
  isTableCell: (node: N) => boolean;
  /** Whether line breaks in the node are displayed. */
  isCode: (node: N) => boolean;
  children: (node: N) => Iterable<N>;
  /** The characters of a text node, or the TeX of a formula. */
  value: (node: N) => string;
}

export interface Span {
  start: number;
  end: number;
}

/** A paragraph, heading, list item, table cell, code block, or displayed formula. */
export interface Block extends Span {
  /** It is a table cell, or in one. */
  cell: boolean;
}

export interface Piece<N> extends Span {
  node: N;
  /** A formula counts as `\(TeX\)` and is marked whole. */
  formula: boolean;
  /** White space at the start of the node that is not displayed. */
  skipped: number;
}

export interface Reading<N> {
  text: string;
  blocks: Block[];
  pieces: Piece<N>[];
}

/** Read the text under `roots`, and where each of them is in it. */
export function read<N>(
  roots: Iterable<N>,
  tree: Tree<N>,
): Reading<N> & { spans: Span[] } {
  let text = '';
  const blocks: Block[] = [];
  const pieces: Piece<N>[] = [];
  let open: Omit<Block, 'end'> | null = null;

  const add = (node: N, value: string, formula: boolean, cell: boolean) => {
    let shown = value;
    if (open === null) {
      shown = value.trimStart();
      if (!shown) return;
      if (text) text += '\n';
      open = { start: text.length, cell };
    }
    if (!shown) return;
    const start = text.length;
    text += shown;
    const skipped = value.length - shown.length;
    pieces.push({ node, formula, skipped, start, end: text.length });
  };

  const close = () => {
    if (open === null) return;
    text = text.trimEnd();
    while (pieces.length > 0 && pieces[pieces.length - 1].start >= text.length)
      pieces.pop();
    const last = pieces[pieces.length - 1];
    last.end = Math.min(last.end, text.length);
    blocks.push({ ...open, end: text.length });
    open = null;
  };

  const visit = (node: N, code: boolean, cell: boolean) => {
    const kind = tree.kind(node);
    if (kind === 'text') {
      const value = tree.value(node);
      add(node, code ? value : oneLine(value), false, cell);
      return;
    }
    const block = tree.isBlock(node);
    if (block) close();
    if (kind === 'formula') {
      add(node, `\\(${oneLine(tree.value(node))}\\)`, true, cell);
    } else {
      const inCode = code || tree.isCode(node);
      const inCell = cell || tree.isTableCell(node);
      for (const child of tree.children(node)) visit(child, inCode, inCell);
    }
    if (block) close();
  };

  const spans = Array.from(roots, (root) => {
    const first = blocks.length;
    visit(root, false, false);
    close();
    return { start: blocks[first]?.start ?? text.length, end: text.length };
  });
  return { text, blocks, pieces, spans };
}

/** Where each of `texts` starts when every one of them is a block. */
export function blockStarts(texts: readonly string[]): number[] {
  let next = 0;
  return texts.map((text) => {
    const start = next;
    next += text.length + 1;
    return start;
  });
}

/** Line breaks in the source are displayed as spaces. The text stays as long as it is. */
export function oneLine(text: string): string {
  return text.replace(/[\n\r\t]/g, ' ');
}

export const BLOCK_TAGS: ReadonlySet<string> = new Set(
  (
    'address article aside blockquote dd div dl dt figure footer h1 h2 h3 h4 h5 h6 ' +
    'header hr li main nav ol p pre section table tbody td tfoot th thead tr ul'
  ).split(' '),
);

export const CELL_TAGS: ReadonlySet<string> = new Set(['td', 'th']);

const PAGE: Tree<Node> = {
  kind: (node) => {
    if (node.nodeType === Node.TEXT_NODE) return 'text';
    return hasClass(node, 'katex', 'katex-display', 'katex-error')
      ? 'formula'
      : 'element';
  },
  isBlock: (node) =>
    BLOCK_TAGS.has(tagOf(node)) || hasClass(node, 'katex-display'),
  isTableCell: (node) => CELL_TAGS.has(tagOf(node)),
  isCode: (node) => tagOf(node) === 'pre',
  children: (node) => node.childNodes,
  // KaTeX keeps the source in an annotation; one it could not read is shown as it is.
  value: (node) => {
    const source =
      node instanceof Element ? node.querySelector('annotation') : null;
    return (source ?? node).textContent ?? '';
  },
};

function tagOf(node: Node): string {
  return node instanceof Element ? node.localName : '';
}

function hasClass(node: Node, ...names: string[]): boolean {
  return (
    node instanceof Element &&
    names.some((name) => node.classList.contains(name))
  );
}

export interface PageText extends Reading<Node> {
  /** Where each element with a `data-part` begins and ends. */
  parts: Record<string, Span>;
}

/** The reading text of a page: its elements with a `data-part`, in order. */
export function readPage(page: ParentNode): PageText {
  const elements = [...page.querySelectorAll<HTMLElement>('[data-part]')];
  const { spans, ...reading } = read(elements, PAGE);
  const parts = Object.fromEntries(
    elements.map((element, index) => [element.dataset.part, spans[index]]),
  );
  return { ...reading, parts };
}

/** The reading text that a selection covers, or null when it covers none. */
export function selectedSpan(range: Range, page: PageText): Span | null {
  let start = Infinity;
  let end = -1;
  for (const piece of page.pieces) {
    if (!range.intersectsNode(piece.node)) continue;
    const covered = piece.formula
      ? coversPart(range, piece.node) && piece
      : coveredText(range, piece);
    if (!covered) continue;
    start = Math.min(start, covered.start);
    end = Math.max(end, covered.end);
  }
  if (end === -1) return null;
  const words = page.text.slice(start, end);
  const leading = words.length - words.trimStart().length;
  if (leading === words.length) return null;
  return { start: start + leading, end: start + words.trimEnd().length };
}

function coveredText(range: Range, piece: Piece<Node>): Span | null {
  const at = (offset: number) =>
    Math.min(
      piece.end,
      Math.max(piece.start, piece.start + offset - piece.skipped),
    );
  const start =
    range.startContainer === piece.node ? at(range.startOffset) : piece.start;
  const end =
    range.endContainer === piece.node ? at(range.endOffset) : piece.end;
  return start < end ? { start, end } : null;
}

/** Whether a selection holds some of a formula, and does not only touch it. */
function coversPart(range: Range, node: Node): boolean {
  const overlap = document.createRange();
  overlap.selectNodeContents(node);
  if (range.compareBoundaryPoints(Range.START_TO_START, overlap) > 0)
    overlap.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, overlap) < 0)
    overlap.setEnd(range.endContainer, range.endOffset);
  return overlap.toString() !== '';
}
