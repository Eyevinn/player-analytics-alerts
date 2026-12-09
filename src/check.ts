// Entry point: compiled to dist/check.js and run by the My Job as
//   sh -c 'npm ci && node dist/check.js'
//
// Evaluates every rule independently, posts exactly one webhook on each state
// change, persists state for the next run, and always exits 0 so one bad rule
// never fails the whole job.

import { runRule, type ClickHouseConfig } from './clickhouse.js';
import { loadConfig, type Config } from './config.js';
import { error, hostOf, info, warn } from './log.js';
import { buildBody, renderForTarget } from './payload.js';
import { getParameter, setParameter, type ParamStoreConfig } from './paramStore.js';
import { classify, evaluate } from './stateMachine.js';
import type { Rule, StateStore, StoredState } from './types.js';
import { postWebhook } from './webhook.js';

const STATE_KEY_SUFFIX = '_alertstate';

async function loadPriorState(
  store: ParamStoreConfig,
  pipeline: string,
): Promise<StateStore> {
  try {
    const raw = await getParameter(store, `${pipeline}${STATE_KEY_SUFFIX}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as StateStore) : {};
  } catch {
    // Can read the store config but not this key (or it is malformed): start fresh.
    warn('could not read prior alert state; evaluating as if first run');
    return {};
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

async function run(cfg: Config): Promise<void> {
  const checkedAt = new Date().toISOString();
  const stateful = cfg.paramStore !== null;

  if (!stateful) {
    info(
      'no param-store write credentials; using stateless fallback ' +
        '(re-querying the previous window, needs {{OFFSET_MINUTES}} in rule SQL)',
    );
  }

  const prior: StateStore = stateful
    ? await loadPriorState(cfg.paramStore as ParamStoreConfig, cfg.pipeline)
    : {};
  const next: StateStore = { ...prior };

  let posted = 0;

  for (const rule of cfg.rules) {
    try {
      const current = await runRule(cfg.clickhouse, rule, 0);

      const prev = stateful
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
        await postWebhook(cfg.webhookUrl, renderForTarget(body, cfg.webhookUrl));
        posted += 1;
        info(`rule ${rule.id}: ${ev.notify} -> posted to ${hostOf(cfg.webhookUrl)}`);
      } else {
        info(`rule ${rule.id}: ${ev.state} (no change)`);
      }

      next[rule.id] = ev.stored;
    } catch (err) {
      // Log id + HTTP status only. Never the password, never a URL path.
      const status = (err as { status?: number }).status;
      error(`rule ${rule.id}: failed (${status !== undefined ? `HTTP ${status}` : 'error'}); sent nothing`);
      // Keep whatever prior state we had for this rule.
    }
  }

  if (stateful) {
    try {
      await setParameter(
        cfg.paramStore as ParamStoreConfig,
        `${cfg.pipeline}${STATE_KEY_SUFFIX}`,
        JSON.stringify(next),
      );
    } catch (err) {
      const status = (err as { status?: number }).status;
      warn(
        `could not persist alert state (${status !== undefined ? `HTTP ${status}` : 'error'}); ` +
          'the runner token may be read-only. Next run will re-evaluate from empty state. ' +
          'For a store without write access, unset OA_PARAMSTORE_* and add {{OFFSET_MINUTES}} to rule SQL.',
      );
    }
  }

  info(`done: ${cfg.rules.length} rule(s) evaluated, ${posted} webhook(s) posted`);
}

async function main(): Promise<void> {
  try {
    const cfg = loadConfig();
    await run(cfg);
  } catch (err) {
    // Config/startup failure. Report without leaking anything and still exit 0,
    // so a misconfigured job surfaces in the logs rather than as a job failure.
    error(`alert checker could not run: ${(err as Error).message}`);
  }
  process.exit(0);
}

void main();
