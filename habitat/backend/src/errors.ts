// Error taxonomy (0.92.0): the one error class the engine classifies.
// Before this, `outcome` was decided by a regex on the message text —
// a provider error whose body happened to contain "abort" was misread
// as a user Stop. Now a Stop is a typed fact, not a word search.

/** A turn (or a tool call, or a model stream) that was stopped because
 *  the user/request aborted it — never an error. */
export class AbortError extends Error {
  constructor(message = 'aborted') {
    super(message);
    this.name = 'AbortError';
  }
}

/** True for our AbortError and for the platform's AbortError (the
 *  DOMException a fetch/reader throws when its signal is aborted). A
 *  plain Error that merely mentions "abort" is NOT an abort. */
export function isAbortError(err: unknown): boolean {
  if (err instanceof AbortError) return true;
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError';
}
