/** A formula, typeset. `Quote` loads this with the first formula, for KaTeX is large. */
import 'katex/dist/katex.min.css';
import katex from 'katex';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { KATEX_OPTIONS } from '../lib/math';

export default function Formula({ tex }: { tex: string }): ReactNode {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const place = ref.current;
    if (!place) return;
    try {
      katex.render(tex, place, KATEX_OPTIONS);
    } catch {
      // Mistakes are shown in the formula, but a very deep one runs out of stack.
      place.textContent = tex;
    }
  }, [tex]);
  return <span ref={ref} />;
}
