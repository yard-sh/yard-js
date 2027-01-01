/** What a call throws when Yard refuses it, fails, or can't be reached. */
export class YardError extends Error {
  override name = 'YardError';
  /** The HTTP status Yard answered. Null when no answer came. */
  readonly status: number | null;
  /**
   * A stable code to branch on, such as `release_not_found`. Null when there is none. New codes are
   * added over time, so handle one you don't know by its `status`.
   */
  readonly code: string | null;
  /** The request's ID, for when you contact support. */
  readonly errorId: string | null;
  /** The seconds to wait before asking again. Null when Yard names no wait. */
  readonly retryAfter: number | null;

  constructor(
    message: string,
    about: {
      status?: number;
      code?: string | null;
      errorId?: string | null;
      retryAfter?: number | null;
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: about.cause });
    this.status = about.status ?? null;
    this.code = about.code ?? null;
    this.errorId = about.errorId ?? null;
    this.retryAfter = about.retryAfter ?? null;
  }
}

/** Reads the error Yard answered. A proxy on the way may have answered something else. */
export async function errorFrom(response: Response): Promise<YardError> {
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (typeof body?.error !== 'string') {
    return new YardError(`Yard answered ${response.status}`, { status: response.status });
  }
  return new YardError(body.error, {
    status: response.status,
    code: body.error_code as string | null,
    errorId: body.error_id as string | null,
    retryAfter: body.retry_after as number | null,
  });
}
