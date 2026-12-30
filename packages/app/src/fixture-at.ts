/** Fail at fixture selection when a test assumes a row, result or control exists. */
export function fixtureAt<T>(items: ArrayLike<T>, index: number): T {
  const item = items[index];
  if (item === undefined)
    throw Error(`Expected fixture at index ${index} in ${items.length} items`);
  return item;
}
