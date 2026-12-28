/** `items` in order, with neighbours that share a key put together. */
export function runs<Item>(
  items: readonly Item[],
  key: (item: Item) => string,
): Item[][] {
  const found: Item[][] = [];
  for (const item of items) {
    const last = found.at(-1);
    if (last && key(last[0]) === key(item)) last.push(item);
    else found.push([item]);
  }
  return found;
}
