// Minimal client for the OSC parameter store (Eyevinn app-config-svc), used only
// to persist alert state between runs. Reads of config/credentials happen from
// env vars that the My Job injects from the store, so this client is used solely
// for the state round-trip and is entirely best-effort: any failure makes the
// checker fall back to the stateless comparison (see check.ts / README).
//
// Endpoint shape (app-config-svc): GET/PUT `{baseUrl}/api/v1/config/{key}` with
// `Authorization: Bearer <configApiKey>`, JSON body `{ value, secret }`. This is
// isolated here and marked as the one assumption to confirm against the live
// service; if it is wrong, writes fail and the checker uses the stateless path.

import { requestTimeout } from './http.js';

export interface ParamStoreConfig {
  baseUrl: string;
  apiKey: string;
}

function endpoint(cfg: ParamStoreConfig, key: string): string {
  return `${cfg.baseUrl.replace(/\/+$/, '')}/api/v1/config/${encodeURIComponent(key)}`;
}

function authHeaders(cfg: ParamStoreConfig): Record<string, string> {
  return {
    Authorization: `Bearer ${cfg.apiKey}`,
    'Content-Type': 'application/json',
  };
}

/** Returns the stored string value, or null if the key does not exist. Throws on transport/auth errors. */
export async function getParameter(cfg: ParamStoreConfig, key: string): Promise<string | null> {
  const res = await fetch(endpoint(cfg, key), {
    headers: authHeaders(cfg),
    signal: requestTimeout(),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`param store GET HTTP ${res.status}`);
  const body = (await res.json()) as { value?: unknown };
  return typeof body?.value === 'string' ? body.value : null;
}

/** Writes a non-secret value. Throws if the runner token cannot write. */
export async function setParameter(
  cfg: ParamStoreConfig,
  key: string,
  value: string,
): Promise<void> {
  const res = await fetch(endpoint(cfg, key), {
    method: 'PUT',
    headers: authHeaders(cfg),
    body: JSON.stringify({ value, secret: false }),
    signal: requestTimeout(),
  });
  if (!res.ok) throw new Error(`param store PUT HTTP ${res.status}`);
}
