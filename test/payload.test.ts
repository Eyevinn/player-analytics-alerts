import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildBody, isTextOnlyWebhook, renderForTarget } from '../src/payload.js';
import type { Rule } from '../src/types.js';

const CTX = {
  pipeline: 'mypipeline',
  dashboardUrl: 'https://analytics.apps.osaas.io/#dashboard',
  checkedAt: '2026-12-07T14:35:00Z',
};

const failureRule: Rule = {
  id: 'r1',
  metric: 'playbackFailure',
  label: 'Playback failure rate',
  direction: 'above',
  threshold: 5,
  unit: '%',
  windowMinutes: 15,
  checkMinutes: 5,
  minViews: 100,
  sql: 'SELECT 1',
  valueColumn: 'value',
  viewsColumn: 'views',
};

test('firing text matches the v1 spec example exactly', () => {
  const body = buildBody(failureRule, 'firing', 8.3, 214, CTX);
  assert.equal(
    body.text,
    '\u{1F534} Open Analytics alert: Playback failure rate is 8.3 % (above 5 %) ' +
      'over the last 15 min, 214 views. Pipeline: mypipeline. ' +
      'Dashboard: https://analytics.apps.osaas.io/#dashboard',
  );
});

test('resolved text says "is back to" and sets status resolved', () => {
  const body = buildBody(failureRule, 'resolved', 3.1, 214, CTX);
  assert.ok(body.text.startsWith('\u{1F7E2} Open Analytics alert: Playback failure rate is back to 3.1 %'));
  assert.equal(body.oa_alert.status, 'resolved');
});

test('oa_alert carries the structured fields', () => {
  const body = buildBody(failureRule, 'firing', 8.3, 214, CTX);
  assert.deepEqual(body.oa_alert, {
    status: 'firing',
    pipeline: 'mypipeline',
    ruleId: 'r1',
    metric: 'playbackFailure',
    direction: 'above',
    threshold: 5,
    value: 8.3,
    unit: '%',
    views: 214,
    windowMinutes: 15,
    checkedAt: '2026-12-07T14:35:00Z',
  });
});

test('a unit-less rule omits the unit spacing', () => {
  const r: Rule = {
    ...failureRule,
    id: 'r2',
    metric: 'viewsInProgress',
    label: 'Views in progress',
    direction: 'below',
    threshold: 1,
    unit: '',
    minViews: 0,
  };
  const body = buildBody(r, 'firing', 0, 0, CTX);
  assert.ok(body.text.includes('is 0 (below 1) over the last 15 min, 0 views.'));
});

test('isTextOnlyWebhook reads the truthy env flag', () => {
  assert.equal(isTextOnlyWebhook('1'), true);
  assert.equal(isTextOnlyWebhook('true'), true);
  assert.equal(isTextOnlyWebhook('YES'), true);
  assert.equal(isTextOnlyWebhook(' on '), true);
  assert.equal(isTextOnlyWebhook('0'), false);
  assert.equal(isTextOnlyWebhook('false'), false);
  assert.equal(isTextOnlyWebhook(''), false);
  assert.equal(isTextOnlyWebhook(undefined), false);
});

test('renderForTarget drops oa_alert in text-only mode, keeps it otherwise', () => {
  const body = buildBody(failureRule, 'firing', 8.3, 214, CTX);

  const textOnly = renderForTarget(body, true);
  assert.deepEqual(Object.keys(textOnly), ['text']);

  const full = renderForTarget(body, false);
  assert.ok('oa_alert' in full);
  assert.equal((full as typeof body).oa_alert.status, 'firing');
});
