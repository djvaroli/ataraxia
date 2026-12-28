import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

// The first lesson a test opens loads the reader, which takes a while on a busy machine.
configure({ asyncUtilTimeout: 4000 });

beforeEach(() => {
  // jsdom does not implement scrolling, layout, or media queries.
  window.matchMedia = () => ({ matches: false }) as MediaQueryList;
  window.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  if (!window.requestAnimationFrame) {
    window.requestAnimationFrame = (callback) =>
      window.setTimeout(() => callback(performance.now()), 0);
    window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  }
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
