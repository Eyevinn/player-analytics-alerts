// Webhook payload builder (v1). Pure and network-free so it can be unit tested.

import type { Direction, Rule } from './types.js';

export type AlertStatus = 'firing' | 'resolved';

export interface OaAlert {
  status: AlertStatus;
  pipeline: string;
  ruleId: string;
  metric: string;
  direction: Direction;
  threshold: number;
  value: number;
  unit: string;
  views: number;
  windowMinutes: number;
  checkedAt: string;
}

export interface WebhookBody {
  text: string;
  oa_alert: OaAlert;
}

export interface PayloadContext {
  pipeline: string;
  dashboardUrl: string;
  checkedAt: string;
}

/** "8.3 %" when a unit is set, "1" when it is empty. */
function withUnit(n: number, unit: string): string {
  return unit ? `${n} ${unit}` : `${n}`;
}

/**
 * Build the full webhook body. `text` is Slack-incoming-webhook compatible; the
 * structured `oa_alert` object carries machine-readable fields for other receivers.
 */
export function buildBody(
  rule: Rule,
  status: AlertStatus,
  value: number,
  views: number,
  ctx: PayloadContext,
): WebhookBody {
  const emoji = status === 'firing' ? '\u{1F534}' : '\u{1F7E2}'; // red / green circle
  const measured =
    status === 'firing'
      ? `is ${withUnit(value, rule.unit)}`
      : `is back to ${withUnit(value, rule.unit)}`;

  const text =
    `${emoji} Open Analytics alert: ${rule.label} ${measured} ` +
    `(${rule.direction} ${withUnit(rule.threshold, rule.unit)}) ` +
    `over the last ${rule.windowMinutes} min, ${views} views. ` +
    `Pipeline: ${ctx.pipeline}. Dashboard: ${ctx.dashboardUrl}`;

  return {
    text,
    oa_alert: {
      status,
      pipeline: ctx.pipeline,
      ruleId: rule.id,
      metric: rule.metric,
      direction: rule.direction,
      threshold: rule.threshold,
      value,
      unit: rule.unit,
      views,
      windowMinutes: rule.windowMinutes,
      checkedAt: ctx.checkedAt,
    },
  };
}

/** True for Slack incoming webhooks, which may reject the extra `oa_alert` key. */
export function isSlackWebhook(url: string): boolean {
  try {
    return new URL(url).host === 'hooks.slack.com';
  } catch {
    return false;
  }
}

/**
 * Pick what actually goes on the wire for a given webhook URL. Slack incoming
 * webhooks get `text` only; every other receiver gets the full structured body.
 */
export function renderForTarget(body: WebhookBody, url: string): { text: string } | WebhookBody {
  return isSlackWebhook(url) ? { text: body.text } : body;
}
