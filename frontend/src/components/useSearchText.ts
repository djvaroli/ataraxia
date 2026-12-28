import { useDebounced } from '../lib/useDebounced';

/** The longest search the API accepts. */
export const MAX_SEARCH = 100;
const DELAY_MS = 300;

/** What to search for: the typed text, once typing pauses. */
export function useSearchText(typed: string): string {
  return useDebounced(typed.trim().slice(0, MAX_SEARCH), DELAY_MS);
}
