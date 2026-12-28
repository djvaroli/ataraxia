/** A stored passage as the lesson shows it: formulas typeset, all else as plain text. */
import { lazy, Suspense } from 'react';

const Formula = lazy(() =>
  import('./Formula').catch(() => ({
    default: ({ tex }: { tex: string }) => tex,
  })),
);

export function Quote({ text }: { text: string }) {
  // Splitting at `\(TeX\)` leaves the TeX of a formula in every second place.
  return text.split(/\\\((.*?)\\\)/).map((part, index) =>
    index % 2 === 1 ? (
      <Suspense key={index} fallback={part}>
        <Formula tex={part} />
      </Suspense>
    ) : (
      part
    ),
  );
}
