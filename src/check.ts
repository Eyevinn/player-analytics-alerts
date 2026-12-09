// Entry point: compiled to dist/check.js and run by the My Job as
//   sh -c 'npm ci && node dist/check.js'
//
// Evaluates every rule independently, posts exactly one webhook on each state
// change, persists state for the next run, and always exits 0 so one bad rule
// never fails the whole job.

import { pathToFileURL } from 'node:url';

import { runRule, type ClickHouseConfig } from './clickhouse.js';
import { loadConfig, type Config } from './config.js';
import { error, hostOf, info, warn } from './log.js';
import { buildBody, renderForTarget } from './payload.js';
import { getParameter, setParameter, type ParamStoreConfig } from './paramStore.js';
import { classify, evaluate } from './stateMachine.js';
import type { Rule, StateStore, StoredState } from './types.js';
import { postWebhook } from './webhook.js';

const STATE_KEY_SUFFIX = '_alertstate';

export interface RunSummary {
  evaluated: number;
  posted: number;
  failed: number;
  mode: 'stateful' | 'replay';
}

/**
 * Read prior state from the store. Returns the parsed state on success (an empty
 * object when the key is simply absent — a genuine "first run"), or `null` when the
 * store could not be read (transport/auth error) or holds a value we cannot trust
 * (malformed JSON, non-object). A `null` means we cannot trust prior state and must
 * not treat it as a first run — the caller downgrades to the stateless replay so a
 * still-firing rule is not re-posted as a fresh `firing`.
 */
async function loadPriorState(
  store: ParamStoreConfig,
  key: string,
): Promise<StateStore | null> {
  let raw: string | null;
  try {
    raw = await getParameter(store, key);
  } catch {
    return null;
  }
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object') return parsed as StateStore;
    warn('stored alert state is not an object; cannot trust it, using the stateless replay this run');
    return null;
  } catch {
    warn('stored alert state is malformed; cannot trust it, using the stateless replay this run');
    return null;
  }
}

/**
 * Probe whether the runner token can actually write the state key, by writing the
 * state we just read back (an idempotent no-op). A read-only token fails here, and
 * the caller then downgrades to the stateless replay for this run. Doing this up
 * front — rather than only discovering it when the end-of-run persist fails — is
 * what prevents a read-only token from re-posting `firing` on every scheduled run.
 */
async function canPersist(
  store: ParamStoreConfig,
  key: string,
  state: StateStore,
): Promise<boolean> {
  try {
    await setParameter(store, key, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/**
 * Stateless fallback: derive the previous state by re-querying the window one
 * check earlier in the same run. Requires the rule SQL to use `{{OFFSET_MINUTES}}`;
 * without it both queries cover the same window and no change is ever detected.
 */
async function priorFromReplay(
  ch: ClickHouseConfig,
  rule: Rule,
  checkedAt: string,
): Promise<StoredState> {
  const earlier = await runRule(ch, rule, rule.checkMinutes);
  return {
    state: classify(rule, earlier),
    value: earlier.value,
    views: earlier.views,
    checkedAt,
    firingSince: null,
  };
}

export async function run(cfg: Config): Promise<RunSummary> {
  const checkedAt = new Date().toISOString();
  const stateKey = `${cfg.pipeline}${STATE_KEY_SUFFIX}`;

  // Decide the persistence mode for THIS run. Stateful requires that we can both
  // read the store and write it back; if either fails (classically a read-only
  // runner token), we downgrade to the stateless replay for this run so we never
  // re-post `firing` on every scheduled run from state we cannot persist.
  let mode: 'stateful' | 'replay' = 'replay';
  let prior: StateStore = {};

  if (cfg.paramStore !== null) {
    const loaded = await loadPriorState(cfg.paramStore, stateKey);
    if (loaded === null) {
      warn(
        'could not read prior alert state; using the stateless replay this run ' +
          '(needs {{OFFSET_MINUTES}} in rule SQL) to avoid duplicate alerts',
      );
    } else if (!(await canPersist(cfg.paramStore, stateKey, loaded))) {
      warn(
        'param store is not writable (the runner token may be read-only); using ' +
          'the stateless replay this run (needs {{OFFSET_MINUTES}} in rule SQL) to ' +
          'avoid re-posting the same alert every run',
      );
    } else {
      mode = 'stateful';
      prior = loaded;
    }
  } else {
    info(
      'no param-store write credentials; using stateless fallback ' +
        '(re-querying the previous window, needs {{OFFSET_MINUTES}} in rule SQL)',
    );
  }

  const next: StateStore = { ...prior };
  let posted = 0;
  let failed = 0;

  for (const rule of cfg.rules) {
    try {
      const current = await runRule(cfg.clickhouse, rule, 0);

      const prev =
        mode === 'stateful'
          ? prior[rule.id]
          : await priorFromReplay(cfg.clickhouse, rule, checkedAt);

      const ev = evaluate(rule, current, prev, checkedAt);

      if (ev.notify) {
        const body = buildBody(
          rule,
          ev.notify,
          current.value as number,
          current.views,
          { pipeline: cfg.pipeline, dashboardUrl: cfg.dashboardUrl, checkedAt },
        );
        await postWebhook(cfg.webhookUrl, renderForTarget(body, cfg.textOnly));
        posted += 1;
        info(`rule ${rule.id}: ${ev.notify} -> posted to ${hostOf(cfg.webhookUrl)}`);
      } else {
        info(`rule ${rule.id}: ${ev.state} (no change)`);
      }

      next[rule.id] = ev.stored;
    } catch (err) {
      // Log id + HTTP status only. Never the password, never a URL path.
      failed += 1;
      const status = (err as { status?: number }).status;
      error(`rule ${rule.id}: failed (${status !== undefined ? `HTTP ${status}` : 'error'}); sent nothing`);
      // Keep whatever prior state we had for this rule.
    }
  }

  if (mode === 'stateful') {
    try {
      await setParameter(cfg.paramStore as ParamStoreConfig, stateKey, JSON.stringify(next));
    } catch (err) {
      // We probed writability up front, so this is an unexpected transient write
      // failure rather than a read-only token. Log it; the next run re-probes.
      const status = (err as { status?: number }).status;
      warn(
        `could not persist alert state (${status !== undefined ? `HTTP ${status}` : 'error'}); ` +
          'the next run will re-evaluate from the last persisted state',
      );
    }
  }

  info(
    `done: ${cfg.rules.length} rule(s) evaluated, ${posted} webhook(s) posted, ` +
      `${failed} rule(s) failed (mode: ${mode})`,
  );
  return { evaluated: cfg.rules.length, posted, failed, mode };
}

async function main(): Promise<void> {
  let summary: RunSummary;
  try {
    const cfg = loadConfig();
    summary = await run(cfg);
  } catch (err) {
    // Config/startup failure: the whole job is misconfigured, so surface it as a
    // job failure (non-zero) rather than a silent success. Nothing is leaked.
    error(`alert checker could not run: ${(err as Error).message}`);
    process.exit(1);
  }

  // One bad rule must not fail the job (partial success stays exit 0), but a run
  // where every rule failed is a systemic outage worth surfacing as a failure.
  if (summary.evaluated > 0 && summary.failed === summary.evaluated) {
    error('alert checker: every rule failed this run; exiting non-zero');
    process.exit(1);
  }
  process.exit(0);
}

// Only run when executed directly (node dist/check.js), not when imported by a
// test — importing must not call process.exit and tear down the test runner.
const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  void main();
}
