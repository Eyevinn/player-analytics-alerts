// Load and validate configuration from environment variables.
//
// The OSC My Job binds to the tenant's `oaparamstore` and injects these as env
// vars. See the README for the full env/parameter contract.

import type { ClickHouseConfig } from './clickhouse.js';
import type { ParamStoreConfig } from './paramStore.js';
import type { Direction, Rule } from './types.js';

export interface Config {
  pipeline: string;
  rules: Rule[];
  webhookUrl: string;
  clickhouse: ClickHouseConfig;
  dashboardUrl: string;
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
  return parsed.map((r, i) => validateRule(r, i));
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
    if (typeof o[k] !== 'number' || Number.isNaN(o[k])) {
      throw new Error(`rule[${index}].${k} must be a number`);
    }
    return o[k] as number;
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
    windowMinutes: num('windowMinutes'),
    checkMinutes: num('checkMinutes'),
    minViews: num('minViews'),
    sql: str('sql'),
    valueColumn: str('valueColumn'),
    viewsColumn: str('viewsColumn'),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const pipeline = required(env, 'OA_PIPELINE');
  const rules = parseRules(required(env, 'OA_ALERT_RULES'));
  const webhookUrl = required(env, 'OA_WEBHOOK_URL');

  const clickhouse: ClickHouseConfig = {
    url: required(env, 'OA_CLICKHOUSE_URL'),
    user: env.OA_CLICKHOUSE_USER?.trim() || DEFAULT_CLICKHOUSE_USER,
    password: required(env, 'OA_CLICKHOUSE_PASSWORD'),
  };

  const dashboardUrl = env.OA_DASHBOARD_URL?.trim() || DEFAULT_DASHBOARD_URL;

  const storeUrl = env.OA_PARAMSTORE_URL?.trim();
  const storeKey = env.OA_PARAMSTORE_API_KEY?.trim();
  const paramStore: ParamStoreConfig | null =
    storeUrl && storeKey ? { baseUrl: storeUrl, apiKey: storeKey } : null;

  return { pipeline, rules, webhookUrl, clickhouse, dashboardUrl, paramStore };
}
