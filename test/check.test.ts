import assert from 'node:assert/strict';
import { test } from 'node:test';

import { run } from '../src/check.js';
import type { Config } from '../src/config.js';
import type { Rule, StateStore } from '../src/types.js';

const RULE: Rule = {
  id: 'r1',
  metric: 'playbackFailure',
  label: 'Playback failure rate',
  direction: 'above',
  threshold: 5,
  unit: '%',
  windowMinutes: 15,
  checkMinutes: 5,
  minViews: 100,
  // {{OFFSET_MINUTES}} present so the stateless replay re-queries a prior window.
  sql: 'SELECT value, views WHERE t > now() - {{OFFSET_MINUTES}}',
  valueColumn: 'value',
  viewsColumn: 'views',
};

function config(overrides: Partial<Config> = {}): Config {
  return {
    pipeline: 'mypipeline',
    rules: [RULE],
    webhookUrl: 'https://hook.example/abc',
    clickhouse: { url: 'https://ch.example/', user: 'analytics', password: 'p' },
    dashboardUrl: 'https://dash.example/#dashboard',
    textOnly: false,
    paramStore: { baseUrl: 'https://store.example', apiKey: 'k' },
    ...overrides,
  };
}

type Resp = { ok: boolean; status: number; json: () => Promise<unknown> };
function resp(status: number, body: unknown = {}): Resp {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

interface MockOpts {
  measurement: { value: number | null; views: number };
  get: () => Resp; // param-store GET
  put: () => Resp; // param-store PUT
}

interface MockHandle {
  fetch: typeof fetch;
  posts: unknown[];
}

function mockFetch(opts: MockOpts): MockHandle {
  const posts: unknown[] = [];
  const fetchImpl = (async (input: unknown, init?: { method?: string; body?: string }) => {
    const url = typeof input === 'string' ? input : String(input);
    const host = new URL(url).host;
    const method = (init?.method ?? 'GET').toUpperCase();
    if (host === 'ch.example') return resp(200, { data: [opts.measurement] });
    if (host === 'store.example') {
      return method === 'PUT' ? opts.put() : opts.get();
    }
    if (host === 'hook.example') {
      posts.push(JSON.parse(init?.body ?? '{}'));
      return resp(200);
    }
    throw new Error(`unexpected fetch to ${host}`);
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, posts };
}

async function withFetch<T>(f: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = f;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test('run: read-only token (GET ok, PUT fails) downgrades to replay and does not spam', async () => {
  // A classic read-only runner token: the store reads (empty / first run) but the
  // write-probe PUT is rejected. The checker must NOT treat empty state as a first
  // run and re-post `firing`; it falls back to the stateless replay instead.
  const m = mockFetch({
    measurement: { value: 9, views: 500 }, // firing now, and firing in the replay window
    get: () => resp(404), // nothing persisted
    put: () => resp(403), // read-only token
  });
  const summary = await withFetch(m.fetch, () => run(config()));
  assert.equal(summary.mode, 'replay');
  assert.equal(summary.posted, 0, 'must not re-post firing when it cannot persist state');
  assert.equal(summary.failed, 0);
  assert.equal(m.posts.length, 0);
});

test('run: healthy stateful first run posts firing exactly once', async () => {
  const m = mockFetch({
    measurement: { value: 9, views: 500 }, // firing
    get: () => resp(404), // first run, no prior
    put: () => resp(200), // writable
  });
  const summary = await withFetch(m.fetch, () => run(config()));
  assert.equal(summary.mode, 'stateful');
  assert.equal(summary.posted, 1);
  assert.equal(m.posts.length, 1);
  assert.equal((m.posts[0] as { oa_alert: { status: string } }).oa_alert.status, 'firing');
});

test('run: stateful firing -> ok posts resolved', async () => {
  const priorState: StateStore = {
    r1: { state: 'firing', value: 9, views: 500, checkedAt: '2026-12-07T14:30:00Z', firingSince: '2026-12-07T14:30:00Z' },
  };
  const m = mockFetch({
    measurement: { value: 1, views: 500 }, // below threshold -> ok
    get: () => resp(200, { value: JSON.stringify(priorState) }),
    put: () => resp(200),
  });
  const summary = await withFetch(m.fetch, () => run(config()));
  assert.equal(summary.mode, 'stateful');
  assert.equal(summary.posted, 1);
  assert.equal((m.posts[0] as { oa_alert: { status: string } }).oa_alert.status, 'resolved');
});

test('run: unreadable store (GET throws) falls back to replay', async () => {
  const m = mockFetch({
    measurement: { value: 9, views: 500 },
    get: () => resp(500), // getParameter throws on non-404 !ok
    put: () => resp(200),
  });
  const summary = await withFetch(m.fetch, () => run(config()));
  assert.equal(summary.mode, 'replay');
  assert.equal(summary.posted, 0);
});
