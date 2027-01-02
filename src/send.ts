import { errorFrom, YardError } from './error.js';

const ANSWER_TIMEOUT_MS = 30_000;
const MAX_WAITS = 2;

export type Send = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Sends each request with `ask`, and answers only a success: anything else is thrown as a
 * {@link YardError}. One refused for its rate is sent again after the wait Yard names, unless that
 * is over `maxWaitSeconds`. Yard did nothing for it, so that is safe whatever the request was.
 */
export function sender(ask: typeof fetch, maxWaitSeconds: number): Send {
  return async (url, init = {}) => {
    for (let waits = 0; ; waits++) {
      const response = await answerOf(ask, url, init);
      if (response.ok) {
        if (isFromYard(response)) return response;
        throw new YardError('Something other than Yard answered');
      }
      const error = await errorFrom(response);
      const wait = error.status === 429 ? error.retryAfter : null;
      if (wait === null || wait > maxWaitSeconds || waits === MAX_WAITS) throw error;
      await sleep(wait * 1000, init.signal);
    }
  };
}

/** Whether it is what the API answers: a file it redirected to, nothing, or JSON. */
function isFromYard({ redirected, status, headers }: Response): boolean {
  return redirected || status === 204 || !!headers.get('Content-Type')?.includes('json');
}

/** The time limit is for the whole answer, except a file's, which may take as long as it needs. */
export async function answerOf(
  ask: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const late = new AbortController();
  const timer = setTimeout(
    () => late.abort(new YardError("Yard didn't answer in time")),
    ANSWER_TIMEOUT_MS,
  );
  const signal = init.signal ? AbortSignal.any([init.signal, late.signal]) : late.signal;
  try {
    const response = await ask(url, { ...init, signal });
    if (response.redirected || response.status === 204) return response;
    return new Response(await response.text(), response);
  } catch (error) {
    if (init.signal?.aborted || error instanceof YardError) throw error;
    throw new YardError("Couldn't reach Yard", { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

export function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}
