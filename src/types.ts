// Core domain types for the Open Analytics alert checker.
//
// Note: this repo holds NO metric logic. Each rule carries the `sql` that the
// Open Analytics site rendered from its own dashboard query builder, plus the
// column names to read out of the result. The checker only evaluates thresholds
// and tracks state transitions.

export type Direction = 'above' | 'below';

export type RuleState = 'firing' | 'ok' | 'insufficient';

export interface Rule {
  id: string;
  metric: string;
  label: string;
  direction: Direction;
  threshold: number;
  unit: string;
  windowMinutes: number;
  checkMinutes: number;
  /** Fewer than this many views in the window -> `insufficient`. 0 disables the guard. */
  minViews: number;
  /** Read-only SELECT rendered by the site. May contain `{{OFFSET_MINUTES}}` (see README, stateless fallback). */
  sql: string;
  valueColumn: string;
  viewsColumn: string;
}

/** Persisted per-rule, round-tripped through the `<pipeline>_alertstate` parameter. */
export interface StoredState {
  state: RuleState;
  value: number | null;
  views: number;
  checkedAt: string;
  firingSince: string | null;
}

export type StateStore = Record<string, StoredState>;
