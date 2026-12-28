/** A list loaded page by page, and what to say while there is nothing in it. */
import type {
  InfiniteData,
  UseInfiniteQueryResult,
} from '@tanstack/react-query';
import type { ReactNode } from 'react';
import styles from './PagedList.module.css';
import ui from './ui.module.css';

interface PagedListProps<Item> {
  query: UseInfiniteQueryResult<InfiniteData<{ items: Item[] }>>;
  opening: string;
  empty: string;
  children: (items: Item[]) => ReactNode;
}

export function PagedList<Item>({
  query,
  opening,
  empty,
  children,
}: PagedListProps<Item>) {
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const more = () => void query.fetchNextPage();
  return (
    <>
      <div aria-busy={query.isFetching} aria-live="polite">
        {items.length > 0
          ? children(items)
          : !query.isError && (
              <p className={styles.empty}>
                {query.isPending ? opening : empty}
              </p>
            )}
      </div>
      {query.isError ? (
        <div className={styles.failed}>
          <p className={ui.notice} role="alert">
            {query.error.message}
          </p>
          <button
            type="button"
            className={ui.button}
            onClick={
              query.isFetchNextPageError ? more : () => void query.refetch()
            }
          >
            Try again
          </button>
        </div>
      ) : (
        query.hasNextPage && (
          <div className={styles.more}>
            <button
              type="button"
              className={ui.button}
              disabled={query.isFetchingNextPage}
              onClick={more}
            >
              {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
            </button>
          </div>
        )
      )}
    </>
  );
}
