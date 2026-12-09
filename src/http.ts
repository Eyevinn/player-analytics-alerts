// Shared network-request timeout. Without a per-request deadline an unreachable
// ClickHouse, webhook or param store could hang the scheduled job past its own
// interval; and because the job always exits with a success code for partial
// failures, such a hang would never surface. Each fetch below carries its own
// AbortSignal.timeout so a stuck connection fails fast instead of blocking.

export const REQUEST_TIMEOUT_MS = 10_000;

/** Fresh abort signal that fires after `REQUEST_TIMEOUT_MS`. One per request. */
export function requestTimeout(): AbortSignal {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}
