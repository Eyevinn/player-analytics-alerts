import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classify, evaluate } from '../src/stateMachine.js';
import type { Rule, StoredState } from '../src/types.js';

const AT = '2026-12-07T14:35:00Z';
const EARLIER = '2026-12-07T14:30:00Z';

function rule(overrides: Partial<Rule> = {}): Rule {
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
    sql: 'SELECT 1',
    valueColumn: 'value',
    viewsColumn: 'views',
    ...overrides,
  };
}

function stored(state: StoredState['state'], firingSince: string | null = null): StoredState {
  return { state, value: 0, views: 200, checkedAt: EARLIER, firingSince };
}

test('classify: above threshold with enough views -> firing', () => {
  assert.equal(classify(rule(), { value: 8.3, views: 214 }), 'firing');
});

test('classify: at or below threshold with enough views -> ok', () => {
  assert.equal(classify(rule(), { value: 5, views: 214 }), 'ok');
  assert.equal(classify(rule(), { value: 3.1, views: 214 }), 'ok');
});

test('classify: below-direction fires when under the threshold', () => {
  const r = rule({ direction: 'below', threshold: 1, minViews: 0 });
  assert.equal(classify(r, { value: 0, views: 0 }), 'firing');
  assert.equal(classify(r, { value: 2, views: 0 }), 'ok');
});

test('classify: fewer than minViews -> insufficient', () => {
  assert.equal(classify(rule({ minViews: 100 }), { value: 99, views: 42 }), 'insufficient');
});

test('classify: minViews 0 disables the guard', () => {
  assert.equal(classify(rule({ minViews: 0 }), { value: 8.3, views: 0 }), 'firing');
});

test('classify: null/NaN value -> insufficient', () => {
  assert.equal(classify(rule({ minViews: 0 }), { value: null, views: 10 }), 'insufficient');
  assert.equal(classify(rule({ minViews: 0 }), { value: NaN, views: 10 }), 'insufficient');
});

test('evaluate: first-ever firing (no prior state) notifies once', () => {
  const ev = evaluate(rule(), { value: 8.3, views: 214 }, undefined, AT);
  assert.equal(ev.state, 'firing');
  assert.equal(ev.notify, 'firing');
  assert.equal(ev.stored.firingSince, AT);
});

test('evaluate: still firing -> no notify, firingSince preserved', () => {
  const prev = stored('firing', EARLIER);
  const ev = evaluate(rule(), { value: 9.1, views: 214 }, prev, AT);
  assert.equal(ev.state, 'firing');
  assert.equal(ev.notify, null);
  assert.equal(ev.stored.firingSince, EARLIER);
});

test('evaluate: firing -> ok notifies resolved and clears firingSince', () => {
  const prev = stored('firing', EARLIER);
  const ev = evaluate(rule(), { value: 3.1, views: 214 }, prev, AT);
  assert.equal(ev.state, 'ok');
  assert.equal(ev.notify, 'resolved');
  assert.equal(ev.stored.firingSince, null);
});

test('evaluate: ok -> firing notifies firing', () => {
  const ev = evaluate(rule(), { value: 8.3, views: 214 }, stored('ok'), AT);
  assert.equal(ev.notify, 'firing');
});

test('evaluate: first ok run (no prior state) sends nothing', () => {
  const ev = evaluate(rule(), { value: 3.1, views: 214 }, undefined, AT);
  assert.equal(ev.state, 'ok');
  assert.equal(ev.notify, null);
});

test('evaluate: insufficient never notifies', () => {
  const ev = evaluate(rule({ minViews: 100 }), { value: 8.3, views: 42 }, stored('ok'), AT);
  assert.equal(ev.state, 'insufficient');
  assert.equal(ev.notify, null);
  assert.equal(ev.stored.firingSince, null);
});

test('evaluate: ok -> ok sends nothing', () => {
  const ev = evaluate(rule(), { value: 3.1, views: 214 }, stored('ok'), AT);
  assert.equal(ev.notify, null);
});

test('evaluate: firing -> insufficient holds the firing state and firingSince', () => {
  // Traffic dips below minViews while the alert is active: the stored state must
  // stay `firing` (with its firingSince) so the alert is neither lost nor resent.
  const prev = stored('firing', EARLIER);
  const ev = evaluate(rule({ minViews: 100 }), { value: 8.3, views: 42 }, prev, AT);
  assert.equal(ev.state, 'insufficient');
  assert.equal(ev.notify, null);
  assert.equal(ev.stored.state, 'firing');
  assert.equal(ev.stored.firingSince, EARLIER);
});

test('evaluate: firing -> insufficient -> ok still emits resolved', () => {
  const prev = stored('firing', EARLIER);
  const held = evaluate(rule({ minViews: 100 }), { value: 8.3, views: 42 }, prev, EARLIER);
  assert.equal(held.notify, null);
  // The held `firing` state now drives the next evaluation back to ok.
  const ev = evaluate(rule(), { value: 3.1, views: 214 }, held.stored, AT);
  assert.equal(ev.state, 'ok');
  assert.equal(ev.notify, 'resolved');
  assert.equal(ev.stored.firingSince, null);
});

test('evaluate: firing -> insufficient -> firing does not re-send a duplicate', () => {
  const prev = stored('firing', EARLIER);
  const held = evaluate(rule({ minViews: 100 }), { value: 8.3, views: 42 }, prev, EARLIER);
  const ev = evaluate(rule(), { value: 9.1, views: 214 }, held.stored, AT);
  assert.equal(ev.state, 'firing');
  assert.equal(ev.notify, null);
  assert.equal(ev.stored.firingSince, EARLIER);
});

test('evaluate: first-ever insufficient (no prior) persists insufficient', () => {
  const ev = evaluate(rule({ minViews: 100 }), { value: 8.3, views: 42 }, undefined, AT);
  assert.equal(ev.state, 'insufficient');
  assert.equal(ev.notify, null);
  assert.equal(ev.stored.state, 'insufficient');
  assert.equal(ev.stored.firingSince, null);
});
