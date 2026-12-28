import { describe, expect, test, vi } from 'vitest';
import { createApiClient, type FetchLike } from '../src/lib/api';

/** A connection that hangs: `fetch` returns only once the request is given up. */
const silent: FetchLike = (_, init) =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener('abort', () => reject(signal.reason as Error));
  });

describe('a request that gets no answer', () => {
  const api = createApiClient(silent, () => Promise.resolve(null));

  test('is given up like one that cannot be made', async () => {
    vi.useFakeTimers();
    const asked = expect(api.getMe()).rejects.toMatchObject({
      status: 0,
      message: 'Ataraxia could not be reached.',
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await asked;
  });

  test('can be cancelled by the screen that made it', async () => {
    const screen = new AbortController();
    const asked = api.getMe(screen.signal);
    await Promise.resolve();
    screen.abort();
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
  });
});
