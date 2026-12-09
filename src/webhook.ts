// Webhook delivery. One POST per state change.

import { requestTimeout } from './http.js';

export class WebhookError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'WebhookError';
    this.status = status;
  }
}

export async function postWebhook(url: string, body: unknown): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: requestTimeout(),
    });
  } catch {
    throw new WebhookError('webhook request failed');
  }
  if (!res.ok) {
    throw new WebhookError(`webhook HTTP ${res.status}`, res.status);
  }
}
