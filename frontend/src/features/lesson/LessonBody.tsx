/** The lesson's text in sections, with illustrations between them. */
import { Fragment, memo, type ReactNode } from 'react';
import { InertMarkdown } from '../../components/InertMarkdown';
import { Plate } from '../../components/Plate';
import type { Illustration } from '../../lib/api';
import { sameMarks, type PartMarks } from '../../lib/marks';
import { placements, splitSections } from '../../lib/sections';
import styles from './lesson.module.css';

/**
 * Memoized: parsing Markdown and typesetting math is the reader's costliest work, so
 * a new note draws only its own section again.
 */
const Section = memo(
  InertMarkdown,
  (previous, next) =>
    previous.markdown === next.markdown &&
    sameMarks(previous.marks ?? [], next.marks ?? []),
);

interface LessonBodyProps {
  markdown: string;
  /** Illustrations to place between sections (the first one is shown above the text). */
  illustrations: Illustration[];
  marks: PartMarks;
}

export const LessonBody = memo(function LessonBody({
  markdown,
  illustrations,
  marks,
}: LessonBodyProps) {
  const sections = splitSections(markdown);
  const after = placements(sections.length, illustrations.length);
  return (
    <div className={styles.body}>
      {sections.map((section, index) => {
        const part = `body-${index}`;
        const plates: ReactNode[] = illustrations
          .filter((_, i) => after[i] === index)
          .map((illustration) => (
            <Plate key={illustration.image_url} illustration={illustration} />
          ));
        return (
          <Fragment key={index}>
            <Section
              className={styles.section}
              markdown={section}
              part={part}
              marks={marks[part]}
            />
            {plates}
          </Fragment>
        );
      })}
    </div>
  );
});
