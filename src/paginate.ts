/** Where the next page is. Spread it into the call's parameters. */
export interface PageAt {
  page?: number;
  cursor?: string;
}

/** A list that comes in pages, by number or by cursor. */
export type Page<T> = { items: T[] } & (
  { nextCursor: string | null } | { page: number; limit: number; total: number }
);

/**
 * Goes through every entry of a list, asking for the next page when it gets there.
 *
 * ```ts
 * for await (const sale of paginate((at) => yard.transactions.listTransactions({ team, ...at }))) {
 *   console.log(sale.transactionId);
 * }
 * ```
 *
 * A list in numbered pages moves while it is read: an entry added at its start puts one you
 * already had on the next page. Go by the entries' IDs when that matters.
 */
export async function* paginate<T>(
  ask: (at: PageAt) => Promise<Page<T>>,
): AsyncGenerator<T, void, undefined> {
  let at: PageAt | null = {};
  while (at) {
    const page: Page<T> = await ask(at);
    yield* page.items;
    at = after(page);
  }
}

function after(page: Page<unknown>): PageAt | null {
  if ('nextCursor' in page) return page.nextCursor ? { cursor: page.nextCursor } : null;
  const more = page.items.length > 0 && page.page * page.limit < page.total;
  return more ? { page: page.page + 1 } : null;
}
