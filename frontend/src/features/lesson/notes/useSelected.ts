/** The words of the lesson that are selected, once the selection holds still. */
import { type RefObject, useCallback, useEffect, useState } from 'react';
import type { Passage } from '../../../lib/api';
import { MAX_QUOTE, passageAt } from '../../../lib/passages';
import { readPage, selectedSpan, type Span } from '../../../lib/readingText';

export interface Selected {
  span: Span;
  /** Null when it is more than a note can hold. */
  passage: Passage | null;
  /** Where buttons for it fit, from the top left of the page around the article. */
  x: number;
  y: number;
}

/**
 * Also how long the last selection outlives a tap: a phone clears the selection when a
 * button is tapped, before the button hears of it.
 */
const SETTLE_MS = 250;

export function useSelected(
  articleRef: RefObject<HTMLElement | null>,
): [Selected | null, () => void] {
  const [selected, setSelected] = useState<Selected | null>(null);

  useEffect(() => {
    let timer = 0;
    let dragging = false;
    const settle = () => {
      window.clearTimeout(timer);
      if (dragging) return;
      timer = window.setTimeout(
        () => setSelected(readSelection(articleRef.current)),
        SETTLE_MS,
      );
    };
    const press = (event: PointerEvent) => {
      dragging = event.pointerType === 'mouse';
    };
    const release = () => {
      dragging = false;
      settle();
    };
    document.addEventListener('selectionchange', settle);
    document.addEventListener('pointerdown', press);
    document.addEventListener('pointerup', release);
    document.addEventListener('pointercancel', release);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('selectionchange', settle);
      document.removeEventListener('pointerdown', press);
      document.removeEventListener('pointerup', release);
      document.removeEventListener('pointercancel', release);
    };
  }, [articleRef]);

  const clear = useCallback(() => {
    document.getSelection()?.removeAllRanges();
    setSelected(null);
  }, []);
  return [selected, clear];
}

function readSelection(article: HTMLElement | null): Selected | null {
  const selection = document.getSelection();
  if (!article?.parentElement || !selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!article.contains(range.commonAncestorContainer)) return null;
  const page = readPage(article);
  const span = selectedSpan(range, page);
  if (!span) return null;
  const { x, y } = besides(range.getBoundingClientRect());
  const origin = article.parentElement.getBoundingClientRect();
  return {
    span,
    passage: span.end - span.start <= MAX_QUOTE ? passageAt(page, span) : null,
    x: x - origin.left,
    y: y - origin.top,
  };
}

/** Half the width of the buttons, their height, and the top bar's, with some space. */
const HALF = 160;
const HEIGHT = 56;
const TOP = 60;

/** Above the selected words, else below them, else over them at the top of the screen. */
function besides(words: DOMRect): { x: number; y: number } {
  const width = document.documentElement.clientWidth;
  const center = words.left + words.width / 2;
  const x = Math.max(HALF, Math.min(width - HALF, center));
  if (words.top - HEIGHT >= TOP) return { x, y: words.top - HEIGHT };
  const below = words.bottom + 8;
  return { x, y: below + HEIGHT <= window.innerHeight ? below : TOP + 8 };
}
