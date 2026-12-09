// Pure, network-free state machine. This is the heart of the checker and the
// main thing the unit tests pin down.

import type { Rule, RuleState, StoredState } from './types.js';

export interface Measurement {
  value: number | null;
  views: number;
}

export type Notification = 'firing' | 'resolved' | null;

export interface Evaluation {
  state: RuleState;
  /** Exactly one webhook POST is sent iff this is non-null. */
  notify: Notification;
  stored: StoredState;
}

/**
 * Decide a rule's state from a single measurement.
 * - `insufficient` when the view guard is not met, or the query returned no value.
 * - otherwise `firing`/`ok` from the threshold comparison.
 */
export function classify(rule: Rule, m: Measurement): RuleState {
  if (rule.minViews > 0 && m.views < rule.minViews) return 'insufficient';
  if (m.value === null || Number.isNaN(m.value)) return 'insufficient';
  const breached =
    rule.direction === 'above' ? m.value > rule.threshold : m.value < rule.threshold;
  return breached ? 'firing' : 'ok';
}

/**
 * Evaluate a rule against the current measurement and its previous stored state,
 * returning the new state, whether to notify, and the state to persist.
 *
 * Notify-on-change only:
 * - `firing` is sent when the rule becomes firing and was not firing before
 *   (including the first-ever run, where there is no previous state).
 * - `resolved` is sent when a firing rule returns to `ok`.
 * - `insufficient` never notifies, and no notification is sent while unchanged.
 */
export function evaluate(
  rule: Rule,
  m: Measurement,
  prev: StoredState | undefined,
  checkedAt: string,
): Evaluation {
  const state = classify(rule, m);
  const prevState = prev?.state;

  let notify: Notification = null;
  if (state === 'firing' && prevState !== 'firing') {
    notify = 'firing';
  } else if (state === 'ok' && prevState === 'firing') {
    notify = 'resolved';
  }

  let firingSince: string | null = null;
  if (state === 'firing') {
    firingSince = prevState === 'firing' ? prev?.firingSince ?? checkedAt : checkedAt;
  }

  const stored: StoredState = {
    state,
    value: m.value,
    views: m.views,
    checkedAt,
    firingSince,
  };

  return { state, notify, stored };
}
