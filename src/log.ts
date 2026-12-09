// Logging helpers. The hard rule: logs must never contain the ClickHouse
// password or a webhook URL's path/query. Log the host only.

/** Host (and port) of a URL, for safe logging. Never includes path, query or creds. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '<invalid-url>';
  }
}

export function info(message: string): void {
  console.log(message);
}

export function warn(message: string): void {
  console.warn(message);
}

export function error(message: string): void {
  console.error(message);
}
