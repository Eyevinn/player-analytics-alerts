import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig } from '../src/config.js';

function rule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'r1',
    metric: 'playbackFailure',
    label: 'Playback failure rate',
    direction: 'above',
    threshold: 5,
    unit: '%',
    windowMinutes: 15,
    checkMinutes: 5,
    minViews: 100,
    sql: 'SELECT 1 AS value, 1 AS views',
    valueColumn: 'value',
    viewsColumn: 'views',
    ...overrides,
  };
}

function env(
  rules: unknown[] = [rule()],
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  return {
    OA_PIPELINE: 'mypipeline',
    OA_ALERT_RULES: JSON.stringify(rules),
    OA_WEBHOOK_URL: 'https://hook.example/abc',
    OA_CLICKHOUSE_URL: 'https://mypipeline.clickhouse.example',
    OA_CLICKHOUSE_PASSWORD: 'secret',
    ...overrides,
  } as NodeJS.ProcessEnv;
}

test('loadConfig: valid env yields a config with no param store by default', () => {
  const cfg = loadConfig(env());
  assert.equal(cfg.pipeline, 'mypipeline');
  assert.equal(cfg.rules.length, 1);
  assert.equal(cfg.paramStore, null);
  assert.equal(cfg.clickhouse.user, 'analytics');
  assert.equal(cfg.textOnly, false);
});

test('loadConfig: OA_WEBHOOK_TEXT_ONLY toggles the text-only body', () => {
  assert.equal(loadConfig(env([rule()], { OA_WEBHOOK_TEXT_ONLY: 'true' })).textOnly, true);
  assert.equal(loadConfig(env([rule()], { OA_WEBHOOK_TEXT_ONLY: '0' })).textOnly, false);
});

test('loadConfig: both param-store vars present enables stateful mode', () => {
  const cfg = loadConfig(
    env([rule()], {
      OA_PARAMSTORE_URL: 'https://store.example',
      OA_PARAMSTORE_API_KEY: 'k',
    }),
  );
  assert.deepEqual(cfg.paramStore, { baseUrl: 'https://store.example', apiKey: 'k' });
});

test('loadConfig: one param-store var alone stays stateless', () => {
  const cfg = loadConfig(env([rule()], { OA_PARAMSTORE_URL: 'https://store.example' }));
  assert.equal(cfg.paramStore, null);
});

test('loadConfig: missing required env throws', () => {
  assert.throws(() => loadConfig(env([rule()], { OA_PIPELINE: undefined })), /OA_PIPELINE/);
  assert.throws(() => loadConfig(env([rule()], { OA_WEBHOOK_URL: undefined })), /OA_WEBHOOK_URL/);
});

test('loadConfig: OA_ALERT_RULES must be valid JSON array', () => {
  assert.throws(() => loadConfig(env([rule()], { OA_ALERT_RULES: 'not json' })), /not valid JSON/);
  assert.throws(() => loadConfig(env([rule()], { OA_ALERT_RULES: '{}' })), /must be a JSON array/);
});

test('loadConfig: rejects a non-http(s) ClickHouse URL', () => {
  assert.throws(
    () => loadConfig(env([rule()], { OA_CLICKHOUSE_URL: 'ftp://x.example' })),
    /must be an http\(s\) URL/,
  );
  assert.throws(
    () => loadConfig(env([rule()], { OA_CLICKHOUSE_URL: 'not a url' })),
    /not a valid URL/,
  );
});

test('loadConfig: accepts http ClickHouse URL (warns, does not throw)', () => {
  const cfg = loadConfig(env([rule()], { OA_CLICKHOUSE_URL: 'http://x.example' }));
  assert.equal(cfg.clickhouse.url, 'http://x.example');
});

test('loadConfig: rejects duplicate rule ids', () => {
  assert.throws(() => loadConfig(env([rule(), rule()])), /duplicate rule id "r1"/);
});

test('loadConfig: rejects non-positive windowMinutes / checkMinutes', () => {
  assert.throws(() => loadConfig(env([rule({ windowMinutes: 0 })])), /windowMinutes must be greater than 0/);
  assert.throws(() => loadConfig(env([rule({ checkMinutes: -5 })])), /checkMinutes must be greater than 0/);
});

test('loadConfig: rejects negative minViews', () => {
  assert.throws(() => loadConfig(env([rule({ minViews: -1 })])), /minViews must be 0 or greater/);
});

test('loadConfig: rejects a non-finite threshold', () => {
  // JSON cannot carry Infinity, so inject it through a raw rules string.
  const raw = '[{"id":"r1","metric":"m","label":"l","direction":"above","threshold":1e400,' +
    '"unit":"","windowMinutes":15,"checkMinutes":5,"minViews":0,"sql":"SELECT 1",' +
    '"valueColumn":"value","viewsColumn":"views"}]';
  assert.throws(() => loadConfig(env([rule()], { OA_ALERT_RULES: raw })), /threshold must be a finite number/);
});

test('loadConfig: minViews 0 is allowed', () => {
  const cfg = loadConfig(env([rule({ minViews: 0 })]));
  assert.equal(cfg.rules[0].minViews, 0);
});

test('loadConfig: rejects a bad direction', () => {
  assert.throws(() => loadConfig(env([rule({ direction: 'sideways' })])), /direction must be/);
});
