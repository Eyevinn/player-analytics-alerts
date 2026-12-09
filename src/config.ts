// Load and validate configuration from environment variables.
//
// The OSC My Job binds to the tenant's `oaparamstore` and injects these as env
// vars. See the README for the full env/parameter contract.

import type { ClickHouseConfig } from './clickhouse.js';
import { warn } from './log.js';
import { isTextOnlyWebhook } from './payload.js';
import type { ParamStoreConfig } from './paramStore.js';
import type { Direction, Rule } from './types.js';

export interface Config {
  pipeline: string;
  rules: Rule[];
  webhookUrl: string;
  clickhouse: ClickHouseConfig;
  dashboardUrl: string;
  /** True => post `text` only; false => post the full `{ text, oa_alert }` body. */
  textOnly: boolean;
  /** Present => persist state to the param store; absent => stateless fallback. */
  paramStore: ParamStoreConfig | null;
}

const DEFAULT_DASHBOARD_URL = 'https://analytics.apps.osaas.io/#dashboard';
const DEFAULT_CLICKHOUSE_USER = 'analytics';

function required(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key];
  if (v === undefined || v.trim() === '') {
    throw new Error(`missing required env var ${key}`);
  }
  return v;
}

/**
 * Require an http(s) URL. A non-URL or an unsupported scheme is a hard error; a
 * plain-http endpoint is allowed but warned about, since ClickHouse credentials
 * travel in request headers and `http://` sends them in clear text.
 */
function requiredHttpUrl(env: NodeJS.ProcessEnv, key: string): string {
  const raw = required(env, key);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${key} is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${key} must be an http(s) URL`);
  }
  if (url.protocol === 'http:') {
    warn(`${key} uses http://; credentials are sent in clear text — prefer https://`);
  }
  return raw;
}

const DIRECTIONS: readonly Direction[] = ['above', 'below'];

function parseRules(raw: string): Rule[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('OA_ALERT_RULES is not valid JSON');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('OA_ALERT_RULES must be a JSON array');
  }
  const rules = parsed.map((r, i) => validateRule(r, i));
  const seen = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.id)) {
      throw new Error(`OA_ALERT_RULES contains a duplicate rule id "${rule.id}"`);
    }
    seen.add(rule.id);
  }
  return rules;
}

function validateRule(r: unknown, index: number): Rule {
  if (!r || typeof r !== 'object') {
    throw new Error(`rule[${index}] is not an object`);
  }
  const o = r as Record<string, unknown>;
  const str = (k: string): string => {
    if (typeof o[k] !== 'string' || (o[k] as string).length === 0) {
      throw new Error(`rule[${index}].${k} must be a non-empty string`);
    }
    return o[k] as string;
  };
  const num = (k: string): number => {
    if (typeof o[k] !== 'number' || !Number.isFinite(o[k])) {
      throw new Error(`rule[${index}].${k} must be a finite number`);
    }
    return o[k] as number;
  };
  const positiveNum = (k: string): number => {
    const n = num(k);
    if (n <= 0) throw new Error(`rule[${index}].${k} must be greater than 0`);
    return n;
  };
  const nonNegativeNum = (k: string): number => {
    const n = num(k);
    if (n < 0) throw new Error(`rule[${index}].${k} must be 0 or greater`);
    return n;
  };
  const direction = str('direction') as Direction;
  if (!DIRECTIONS.includes(direction)) {
    throw new Error(`rule[${index}].direction must be "above" or "below"`);
  }
  return {
    id: str('id'),
    metric: str('metric'),
    label: str('label'),
    direction,
    threshold: num('threshold'),
    unit: typeof o.unit === 'string' ? (o.unit as string) : '',
    windowMinutes: positiveNum('windowMinutes'),
    checkMinutes: positiveNum('checkMinutes'),
    minViews: nonNegativeNum('minViews'),
    sql: str('sql'),
    valueColumn: str('valueColumn'),
    viewsColumn: str('viewsColumn'),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const pipeline = required(env, 'OA_PIPELINE');
  const rules = parseRules(required(env, 'OA_ALERT_RULES'));
  const webhookUrl = required(env, 'OA_WEBHOOK_URL');
  const textOnly = isTextOnlyWebhook(env.OA_WEBHOOK_TEXT_ONLY);

  const clickhouse: ClickHouseConfig = {
    url: requiredHttpUrl(env, 'OA_CLICKHOUSE_URL'),
    user: env.OA_CLICKHOUSE_USER?.trim() || DEFAULT_CLICKHOUSE_USER,
    password: required(env, 'OA_CLICKHOUSE_PASSWORD'),
  };

  const dashboardUrl = env.OA_DASHBOARD_URL?.trim() || DEFAULT_DASHBOARD_URL;

  const storeUrl = env.OA_PARAMSTORE_URL?.trim();
  const storeKey = env.OA_PARAMSTORE_API_KEY?.trim();
  const paramStore: ParamStoreConfig | null =
    storeUrl && storeKey ? { baseUrl: storeUrl, apiKey: storeKey } : null;

  return { pipeline, rules, webhookUrl, clickhouse, dashboardUrl, textOnly, paramStore };
}
