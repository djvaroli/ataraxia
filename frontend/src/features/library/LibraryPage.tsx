import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { keys, useMe } from '../../app/queries';
import { useApi } from '../../app/services';
import { LessonRow } from '../../components/LessonRow';
import {
  FilterChips,
  ListControls,
  SearchField,
} from '../../components/ListControls';
import { PagedList } from '../../components/PagedList';
import { PageHeader } from '../../components/PageHeader';
import ui from '../../components/ui.module.css';
import { useSearchText } from '../../components/useSearchText';
import type { LessonFilters, SubjectId } from '../../lib/api';
import { formatMonth } from '../../lib/format';
import { runs } from '../../lib/runs';
import styles from './library.module.css';

type Filter = 'all' | 'saved' | SubjectId;

const PAGE_SIZE = 20;

export function LibraryPage() {
  const api = useApi();
  const me = useMe();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const q = useSearchText(search);

  const filters: LessonFilters = {
    ...(filter === 'saved' ? { saved: true } : {}),
    ...(filter !== 'all' && filter !== 'saved' ? { subject: filter } : {}),
    ...(q ? { q } : {}),
  };
  const lessons = useInfiniteQuery({
    queryKey: keys.lessons({ ...filters, limit: PAGE_SIZE }),
    queryFn: ({ pageParam, signal }) =>
      api.listLessons(
        { ...filters, cursor: pageParam, limit: PAGE_SIZE },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader title="Library" />
      <ListControls>
        <SearchField
          label="Search the library"
          placeholder="Search titles, hooks, and tags"
          value={search}
          onChange={setSearch}
        />
        <FilterChips<Filter>
          options={[
            { value: 'all', label: 'All' },
            { value: 'saved', label: 'Saved' },
            ...(me.data?.catalog ?? []).map(({ id, label }) => ({
              value: id,
              label,
              subject: id,
            })),
          ]}
          value={filter}
          onChange={setFilter}
        />
      </ListControls>
      <PagedList
        query={lessons}
        opening="Opening the library…"
        empty={
          q
            ? `Nothing matches “${q}”.`
            : filter === 'saved'
              ? 'Nothing saved yet. Use the bookmark in a lesson to keep it here.'
              : filter === 'all'
                ? 'No lessons yet. The first one will appear here.'
                : 'No lessons in this subject yet.'
        }
      >
        {(items) =>
          runs(items, (lesson) => formatMonth(lesson.local_date)).map(
            (month) => (
              <section key={month[0].id} className={styles.month}>
                <h2 className={ui.sectionTitle}>
                  {formatMonth(month[0].local_date)}
                </h2>
                <ul className={styles.list}>
                  {month.map((lesson) => (
                    <LessonRow key={lesson.id} lesson={lesson} />
                  ))}
                </ul>
              </section>
            ),
          )
        }
      </PagedList>
    </>
  );
}
