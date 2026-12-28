/** The lesson's reading text as it is on the page; null until it is there. */
import { type RefObject, useLayoutEffect, useState } from 'react';
import type { Lesson } from '../../../lib/api';
import { readPage, type PageText } from '../../../lib/readingText';

export function usePageText(
  articleRef: RefObject<HTMLElement | null>,
  { body_markdown, key_ideas, glossary }: Lesson,
): PageText | null {
  const [page, setPage] = useState<PageText | null>(null);
  // Before the page is painted, so that a lesson never shows without its marks first.
  useLayoutEffect(() => {
    if (articleRef.current) setPage(readPage(articleRef.current));
  }, [articleRef, body_markdown, key_ideas, glossary]);
  return page;
}
