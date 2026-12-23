// AP-06 crypto: the one error of the unit (specs/16 "## AP-06", Errors).

/**
 * Any failure of a crypto primitive. It is an internal error: the HTTP layer answers 500 and
 * sends no detail to the client. The message is a fixed text; it never holds a plaintext, a key,
 * a token or a blob. `cause` may carry the underlying error for the server log.
 */
export class CryptoError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CryptoError";
  }
}
