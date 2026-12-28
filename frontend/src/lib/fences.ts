/** Telling Markdown text from the code blocks in it. */

export interface MarkdownLine {
  line: string;
  /** Inside a fenced code block, or one of its fences. */
  code: boolean;
}

/** A fence, after what a line can begin with: list markers, and `>` for a quotation. */
const FENCE = /^((?:\s|>|(?:[-*+]|\d{1,9}[.)])\s)*)(`{3,}|~{3,})(.*)/;

export function* markdownLines(markdown: string): Generator<MarkdownLine> {
  let open: { before: string; mark: string } | null = null;
  for (const line of markdown.split('\n')) {
    const [, before = '', mark = '', rest = ''] = FENCE.exec(line) ?? [];
    if (open && leaves(line, open.before)) open = null;
    let code = open !== null;
    if (open) {
      // Only a fence of the same kind, as long, not much further in, and with nothing
      // after it ends the block.
      const same =
        mark.startsWith(open.mark) &&
        before.replace(/\s/g, '') === quotes(open.before) &&
        width(before) < width(open.before) + 4;
      if (same && !rest.trim()) open = null;
    } else if (mark && !(mark.startsWith('`') && rest.includes('`'))) {
      // Backticks that close on the same line are code within the text.
      open = { before, mark };
      code = true;
    }
    yield { line, code };
  }
}

/** Whether a line is outside the quotation or the list item that a block began in. */
function leaves(line: string, before: string): boolean {
  const lead = /^[\s>]*/.exec(line)?.[0] ?? '';
  const isBlank = lead === line;
  const inItem = /[^\s>]/.test(before);
  return (
    quotes(lead).length < quotes(before).length ||
    (inItem && !isBlank && width(lead) < width(before))
  );
}

/** How many columns a text takes up: a tab goes on to the next multiple of four. */
function width(text: string): number {
  let columns = 0;
  for (const character of text) {
    columns += character === '\t' ? 4 - (columns % 4) : 1;
  }
  return columns;
}

function quotes(text: string): string {
  return text.replace(/[^>]/g, '');
}
