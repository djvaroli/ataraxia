/** A stored passage as the lesson shows it: formulas typeset, all else as plain text. */
import 'katex/dist/katex.min.css';
import katex from 'katex';
import { useLayoutEffect, useRef } from 'react';
import { KATEX_OPTIONS } from '../lib/math';

export function Quote({ text }: { text: string }) {
  // Splitting at `\(TeX\)` leaves the TeX of a formula in every second place.
  return text
    .split(/\\\((.*?)\\\)/)
    .map((part, index) =>
      index % 2 === 1 ? <Formula key={index} tex={part} /> : part,
    );
}

function Formula({ tex }: { tex: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current) katex.render(tex, ref.current, KATEX_OPTIONS);
  }, [tex]);
  return <span ref={ref} />;
}
