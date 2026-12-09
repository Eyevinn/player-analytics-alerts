import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildBody, isSlackWebhook, renderForTarget } from '../src/payload.js';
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

test('isSlackWebhook detects Slack incoming webhook hosts', () => {
  assert.equal(isSlackWebhook('https://hooks.slack.com/services/T000/B000/XXXX'), true);
  assert.equal(isSlackWebhook('https://example.com/webhook'), false);
  assert.equal(isSlackWebhook('not a url'), false);
});

test('renderForTarget drops oa_alert for Slack, keeps it for others', () => {
  const body = buildBody(failureRule, 'firing', 8.3, 214, CTX);

  const slack = renderForTarget(body, 'https://hooks.slack.com/services/T000/B000/XXXX');
  assert.deepEqual(Object.keys(slack), ['text']);

  const other = renderForTarget(body, 'https://requestcatcher.example/abc');
  assert.ok('oa_alert' in other);
  assert.equal((other as typeof body).oa_alert.status, 'firing');
});
