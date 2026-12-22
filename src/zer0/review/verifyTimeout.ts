/**
 * How long a result-file read (and the ending card's pending verification) may take
 * before ZER0 says it couldn't confirm the result files. Nothing is retried automatically.
 * Applies only to result reads, never to approve, merge or other requests.
 */
export const RESULT_VERIFY_TIMEOUT_MS = 20_000;
