/**
 * Two corrections to Markdown before remark-math reads it, for lessons and answers:
 *
 * - A formula that fills a line (`$$x$$`) is meant to be displayed, but remark-math
 *   displays only formulas whose `$$` stand on lines of their own.
 * - In "from $5 to $10", remark-math sees the formula "5 to ".
 */
import { markdownLines } from './fences';

/** Commands that define others. A few that use each other make a short formula endless. */
const DEFINITIONS = [
  'def',
  'gdef',
  'edef',
  'xdef',
  'let',
  'futurelet',
  'global',
  'newcommand',
  'renewcommand',
  'providecommand',
];

/**
 * TeX from Claude cannot make links, run anything, or define commands; what is wrong in
 * it is shown.
 */
export const KATEX_OPTIONS = {
  throwOnError: false,
  strict: 'ignore',
  trust: false,
  macros: {
    ...Object.fromEntries(
      DEFINITIONS.map((name) => [
        `\\${name}`,
        `\\text{\\textbackslash ${name}}`,
      ]),
    ),
    // KaTeX itself numbers equations with a definition. Here the number that `\tag` gives
    // one stands where it is written, and the automatic ones, which `\notag` is for, are
    // hidden.
    '\\tag@literal': '\\qquad\\text{#1}',
    '\\nonumber': '',
  },
} as const;

export function prepareMath(markdown: string): string {
  const out: string[] = [];
  let paragraph: string[] = [];
  const finish = () => {
    if (paragraph.length === 0) return;
    const text = escapeMoney(paragraph.join('\n'));
    out.push(...text.split('\n').map(displayFormula));
    paragraph = [];
  };
  for (const { line, code } of markdownLines(markdown)) {
    if (!code && line.trim()) {
      paragraph.push(line);
    } else {
      // A formula cannot reach past a blank line or into a code block.
      finish();
      out.push(line);
    }
  }
  finish();
  return out.join('\n');
}

function displayFormula(line: string): string {
  const match = /^([\s>]*)\$\$([^$]+)\$\$\s*$/.exec(line);
  if (!match) return line;
  const [, indent, formula] = match;
  return `${indent}$$\n${indent}${formula}\n${indent}$$`;
}

/** Escape each dollar sign that would open a formula but starts an amount of money. */
function escapeMoney(text: string): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const run = /^(?:`+|\$+)/.exec(text.slice(index))?.[0];
    if (!run) {
      // A backslash takes the next character with it.
      const length = text[index] === '\\' ? 2 : 1;
      out += text.slice(index, index + length);
      index += length;
      continue;
    }
    const start = index + run.length;
    const end = closing(text, run, start);
    if (run === '$' && end !== -1 && isMoney(text, start, end)) {
      out += '\\$';
      index = start;
    } else {
      // A formula or inline code, or a mark that opens nothing.
      const next = end === -1 ? start : end + run.length;
      out += text.slice(index, next);
      index = next;
    }
  }
  return out;
}

/** Where inline code or a formula opened by `run` ends: at the next run as long. */
function closing(text: string, run: string, from: number): number {
  const runs = run.startsWith('$') ? /\$+/g : /`+/g;
  runs.lastIndex = from;
  for (let match = runs.exec(text); match; match = runs.exec(text)) {
    if (match[0].length === run.length) return match.index;
  }
  return -1;
}

/** "5 to " before another "$": a digit first, then a space or the next amount. */
function isMoney(text: string, start: number, end: number): boolean {
  return (
    /\d/.test(text.charAt(start)) &&
    (/\s/.test(text.charAt(end - 1)) || /\d/.test(text.charAt(end + 1)))
  );
}
