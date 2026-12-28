/**
 * Renders model-written Markdown as inert text: no raw HTML, no images, and no
 * links (link syntax renders as its plain text). Math goes through KaTeX with
 * `trust: false`, so commands such as \href cannot create links either.
 */
import 'katex/dist/katex.min.css';
import { memo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { rehypeMarks, sameMarks, type TextMark } from '../lib/marks';
import { KATEX_OPTIONS, prepareMath } from '../lib/math';
import { remarkTypography } from '../lib/typography';
import styles from './InertMarkdown.module.css';
import { Mark } from './Mark';

const components: Components = {
  a: ({ children }) => <span>{children}</span>,
  h1: ({ children }) => <h2>{children}</h2>,
  h4: ({ children }) => <h4>{children}</h4>,
  h5: ({ children }) => <h4>{children}</h4>,
  h6: ({ children }) => <h4>{children}</h4>,
  table: ({ children }) => (
    <div
      className={styles.tableWrap}
      role="region"
      aria-label="Table"
      tabIndex={0}
    >
      <table>{children}</table>
    </div>
  ),
  pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
  // From `rehypeMarks`: the text itself cannot contain one, as HTML is skipped.
  mark: ({ node, children }) => (
    <Mark
      notes={idList(node?.properties.dataNotes)}
      ends={idList(node?.properties.dataEnds)}
      lost={node?.properties.dataLost === true}
    >
      {children}
    </Mark>
  ),
};

function idList(value: unknown): string[] {
  return typeof value === 'string' ? value.split(' ') : [];
}

const NO_MARKS: readonly TextMark[] = [];

interface InertMarkdownProps {
  markdown: string;
  className?: string;
  /** The name of this text as a part of the lesson, when notes can be made on it. */
  part?: string;
  marks?: readonly TextMark[];
}

/**
 * Memoized: parsing Markdown and typesetting math is the reader's costliest work, so a
 * new mark draws only its own section again, and typing a note draws none.
 */
export const InertMarkdown = memo(function InertMarkdown({
  markdown,
  className = '',
  part,
  marks = NO_MARKS,
}: InertMarkdownProps) {
  return (
    <div className={`${styles.prose} ${className}`} data-part={part}>
      <Markdown
        skipHtml
        disallowedElements={['img']}
        unwrapDisallowed
        remarkPlugins={[remarkGfm, remarkMath, remarkTypography]}
        rehypePlugins={[
          [rehypeMarks, { marks }],
          [rehypeKatex, KATEX_OPTIONS],
        ]}
        components={components}
      >
        {prepareMath(markdown)}
      </Markdown>
    </div>
  );
}, sameText);

function sameText(a: InertMarkdownProps, b: InertMarkdownProps): boolean {
  return (
    a.markdown === b.markdown &&
    a.className === b.className &&
    a.part === b.part &&
    sameMarks(a.marks ?? NO_MARKS, b.marks ?? NO_MARKS)
  );
}
