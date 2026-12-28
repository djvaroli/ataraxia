/** What the device can do and its owner prefers, as the style sheets ask it too. */
const matches = (query: string) => window.matchMedia(query).matches;

/** Typing brings up a keyboard on the screen. */
export const usesTouch = () => matches('(pointer: coarse)');

export const prefersStillness = () =>
  matches('(prefers-reduced-motion: reduce)');
