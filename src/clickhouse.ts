// ClickHouse HTTP client. Read-only by construction: every request carries
// `readonly=1`, so the server rejects any statement that would write.

import { requestTimeout } from './http.js';
import type { Rule } from './types.js';

export interface ClickHouseConfig {
  url: string;
  user: string;
  password: string;
}

export interface Measurement {
  value: number | null;
  views: number;
}

/** Error carrying the HTTP status so callers can log it without the password. */
export class ClickHouseError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'ClickHouseError';
    this.status = status;
  }
}

/**
 * Run a rule's SQL read-only and read out `valueColumn` / `viewsColumn`.
 *
 * `offsetMinutes` is substituted for the `{{OFFSET_MINUTES}}` token in the SQL
 * (0 for the current window). It is only meaningful in the stateless fallback,
 * where the previous window is re-queried with offset = `checkMinutes`.
 */
export async function runRule(
  ch: ClickHouseConfig,
  rule: Rule,
  offsetMinutes = 0,
): Promise<Measurement> {
  const sql = rule.sql.replace(/\{\{OFFSET_MINUTES\}\}/g, String(offsetMinutes));

  const endpoint = new URL(ch.url);
  endpoint.searchParams.set('readonly', '1');
  endpoint.searchParams.set('default_format', 'JSON');

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        // Credentials go in headers, never in the URL, so logs that show the
        // host/path cannot leak them.
        'X-ClickHouse-User': ch.user,
        'X-ClickHouse-Key': ch.password,
        'Content-Type': 'text/plain; charset=utf-8',
      },
      body: sql,
      signal: requestTimeout(),
    });
  } catch {
    // Network-level failure. Deliberately swallow the underlying message, which
    // we do not control and will not vet for credentials.
    throw new ClickHouseError('ClickHouse request failed');
  }

  if (!res.ok) {
    throw new ClickHouseError(`ClickHouse HTTP ${res.status}`, res.status);
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ClickHouseError('ClickHouse returned a non-JSON body');
  }

  const row = firstRow(body);
  const value = readNumber(row, rule.valueColumn);
  const views = readNumber(row, rule.viewsColumn) ?? 0;
  return { value, views };
}

function firstRow(body: unknown): Record<string, unknown> {
  if (
    body &&
    typeof body === 'object' &&
    'data' in body &&
    Array.isArray((body as { data: unknown[] }).data)
  ) {
    const data = (body as { data: unknown[] }).data;
    const first = data[0];
    if (first && typeof first === 'object') return first as Record<string, unknown>;
  }
  return {};
}

function readNumber(row: Record<string, unknown>, column: string): number | null {
  const raw = row[column];
  if (raw === undefined || raw === null) return null;
  const n = Number(raw);
  return Number.isNaN(n) ? null : n;
}
