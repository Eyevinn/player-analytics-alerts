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
 * Build the full webhook body. `text` is a plain human-readable summary compatible
 * with text-only incoming webhooks; the structured `oa_alert` object carries
 * machine-readable fields for other receivers.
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

/**
 * Interpret the `OA_WEBHOOK_TEXT_ONLY` flag. Truthy values ("1", "true", "yes",
 * "on", case-insensitive) opt into the text-only body for receivers that reject
 * the extra `oa_alert` key; anything else (including unset) keeps the full body.
 */
export function isTextOnlyWebhook(flag: string | undefined): boolean {
  if (!flag) return false;
  const v = flag.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

/**
 * Pick what actually goes on the wire. In text-only mode the receiver gets `text`
 * only; otherwise every receiver gets the full structured body.
 */
export function renderForTarget(
  body: WebhookBody,
  textOnly: boolean,
): { text: string } | WebhookBody {
  return textOnly ? { text: body.text } : body;
}
