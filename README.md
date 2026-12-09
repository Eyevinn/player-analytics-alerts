# player-analytics-alerts

Threshold alerts for [Open Analytics](https://analytics.apps.osaas.io), the open video player
analytics product built on the Eyevinn Player Analytics Specification (EPAS).

A small checker that runs as a scheduled OSC My Job **in the customer's own workspace**. On each
run it evaluates the customer's alert rules against their own analytics pipeline (ClickHouse,
read-only) and posts a message to a webhook the customer chose when a rule starts or stops firing.
Data and credentials stay in the customer's workspace.

Rules are created in the Open Analytics dashboard (`Eyevinn/open-analytics-site`), which renders
each rule's SQL from its own dashboard query builder. **This repo holds no metric logic** — it only
evaluates thresholds and tracks state transitions. This repo is public so that a My Job in any
customer workspace can clone it with no git credential.

## How it runs

The My Job worker command is:

```sh
sh -c 'npm ci && node dist/check.js'
```

> `dist/` is gitignored; it is built automatically by the `prepare` script that `npm ci` runs, so
> the command above works as-is. If the job installs with dev dependencies omitted (so `tsc` is
> absent), build explicitly instead: `npm ci && npm run build && node dist/check.js`.

On each run the checker:

1. Loads config from environment variables injected from the tenant parameter store `oaparamstore`.
2. For each rule, runs its `sql` against the pipeline's ClickHouse over HTTP with `readonly=1` and
   reads `valueColumn` and `viewsColumn`.
3. Computes a per-rule state: `firing`, `ok`, or `insufficient` (fewer than `minViews` views;
   `minViews: 0` disables the guard).
4. Posts **exactly one** webhook when a rule changes `ok → firing` or `firing → ok`. Nothing is
   posted while the state is unchanged or while it is `insufficient`.
5. Persists `{state, value, views, checkedAt, firingSince}` per rule back to the param store entry
   `<pipeline>_alertstate`, which the dashboard reads to show each rule's last check.
6. Evaluates every rule even if one fails, logs a failing rule's id and HTTP status (never the
   password). The job exits `0` for success or partial success (so one bad rule never fails the
   whole job), and exits non-zero only when the whole run is broken: a config/startup error, or a
   run in which **every** rule failed (a systemic ClickHouse/webhook outage worth surfacing).

## Environment / parameter contract

The My Job binds to the tenant's `oaparamstore` (an Eyevinn `app-config-svc` parameter store) and
injects these as environment variables. Required unless noted.

| Env var | Required | Meaning |
|---|---|---|
| `OA_PIPELINE` | yes | Pipeline name. Used for the ClickHouse/param-store key prefixes. |
| `OA_ALERT_RULES` | yes | JSON array of rules (see below). Max 10 rules; the site enforces the cap. |
| `OA_WEBHOOK_URL` | yes | Webhook URL the customer chose (a secret). Logged by host only. |
| `OA_WEBHOOK_TEXT_ONLY` | no | Truthy (`1`/`true`/`yes`/`on`) => post `text` only, for receivers that reject the extra `oa_alert` key. Unset/falsey => post the full `{ text, oa_alert }` body. |
| `OA_CLICKHOUSE_URL` | yes | ClickHouse HTTP endpoint, e.g. `https://<pipeline>.clickhouse.osaas.io`. Must be an `http(s)` URL; `http://` is allowed but warned about, since it sends the credentials in clear text. |
| `OA_CLICKHOUSE_USER` | no | ClickHouse user. Default `analytics`. |
| `OA_CLICKHOUSE_PASSWORD` | yes | From the param-store key `<pipeline>_clickhousepassword` (secret). |
| `OA_DASHBOARD_URL` | no | Dashboard link in the message. Default `https://analytics.apps.osaas.io/#dashboard`. |
| `OA_PARAMSTORE_URL` | no* | Base URL of the `app-config-svc` store, for persisting state. |
| `OA_PARAMSTORE_API_KEY` | no* | The store's config API key (the "runner token"). |

\* `OA_PARAMSTORE_URL` **and** `OA_PARAMSTORE_API_KEY` together enable stateful persistence. If
either is missing, the checker runs in the **stateless fallback** (see below).

### Rule shape

Each entry in `OA_ALERT_RULES`:

```json
{
  "id": "r1",
  "metric": "playbackFailure",
  "label": "Playback failure rate",
  "direction": "above",
  "threshold": 5,
  "unit": "%",
  "windowMinutes": 15,
  "checkMinutes": 5,
  "minViews": 100,
  "sql": "SELECT round(100*countIf(event='error')/count(),1) AS value, count() AS views FROM events WHERE ...",
  "valueColumn": "value",
  "viewsColumn": "views"
}
```

The six v1 metrics (playback failure rate, rebuffering % of views, startup time p50, startup time
p95, views in progress, exits before start) are set by the site; this repo does not define them.

Rules are validated on load: `id`/`metric`/`label`/`sql`/`valueColumn`/`viewsColumn` must be
non-empty strings, `direction` must be `above`/`below`, every numeric field must be finite,
`windowMinutes` and `checkMinutes` must be greater than `0`, `minViews` must be `0` or greater, and
rule ids must be unique. Any violation fails the whole run (non-zero exit) rather than silently
skipping a rule.

## State persistence and the stateless fallback

**Preferred (stateful):** with `OA_PARAMSTORE_URL` + `OA_PARAMSTORE_API_KEY`, state is read from and
written to the param-store entry `<pipeline>_alertstate` (non-secret) via the `app-config-svc` HTTP
API (`GET`/`PUT /api/v1/config/<key>`, bearer auth). This is the one external API shape assumed by
this repo; it is isolated in `src/paramStore.ts`.

At the start of each stateful run the checker reads the stored state **and** writes it straight
back as a write-probe. If either the read or the probe-write fails — the classic case is a
**read-only runner token** — the checker does **not** silently keep running stateful (which would
make the next run read empty state as a "first run" and re-post every still-firing alert on every
schedule). Instead it downgrades to the stateless replay below **for that run**, so no alert is
duplicated.

**Fallback (stateless):** if the store credentials are absent — or the store could not be read or
written this run (see above) — the checker derives each rule's previous state by re-querying the
window one check earlier in the **same** run. For this to detect a change, the rule's `sql` must use
the token `{{OFFSET_MINUTES}}` wherever it offsets "now" — the current window substitutes `0`, the
previous window substitutes `checkMinutes`. For example:

```sql
... WHERE timestamp >= now() - INTERVAL {{OFFSET_MINUTES}} + windowMinutes MINUTE
      AND timestamp <  now() - INTERVAL {{OFFSET_MINUTES}} MINUTE
```

Without the token both queries cover the same window and no change is ever detected (so nothing is
posted — safe, but changes are missed). Prefer the stateful mode.

> **Note (stateless mode):** the stateless replay keeps no state between runs, so if a webhook POST
> fails for a state change it has computed, that notification is simply lost — there is no persisted
> transition to retry on the next run, and the failure is only visible in the logs. This is another
> reason to prefer the stateful mode, where a failed delivery is retried as long as the state differs.

## Webhook payload (v1)

A plain-text `text` summary compatible with text-only incoming webhooks, plus a structured
`oa_alert` object for other receivers:

```json
{"text": "🔴 Open Analytics alert: Playback failure rate is 8.3 % (above 5 %) over the last 15 min, 214 views. Pipeline: mypipeline. Dashboard: https://analytics.apps.osaas.io/#dashboard",
 "oa_alert": {"status": "firing", "pipeline": "mypipeline", "ruleId": "r1", "metric": "playbackFailure",
   "direction": "above", "threshold": 5, "value": 8.3, "unit": "%", "views": 214,
   "windowMinutes": 15, "checkedAt": "2026-12-07T14:35:00Z"}}
```

When a rule clears, `status` is `resolved` and the text reads `🟢 … is back to 3.1 % …`.

Set `OA_WEBHOOK_TEXT_ONLY` to a truthy value (`1`, `true`, `yes`, `on`) to send `text` only, for
receivers that reject the extra `oa_alert` key (some text-only incoming webhooks do). When the flag
is unset or falsey the checker sends the full `{ text, oa_alert }` body. This choice is implemented
in `src/payload.ts`.

## Develop and run locally

```sh
npm install
npm run build        # tsc -> dist/
npm test             # type-check + node:test (no network)
npm run lint         # tsc --noEmit
```

Run against a ClickHouse by exporting the env contract and invoking the built entry point:

```sh
export OA_PIPELINE=mypipeline
export OA_CLICKHOUSE_URL=https://mypipeline.clickhouse.osaas.io
export OA_CLICKHOUSE_PASSWORD=...        # the <pipeline>_clickhousepassword value
export OA_WEBHOOK_URL=https://<your-request-catcher>/hook
export OA_ALERT_RULES='[{"id":"r1","metric":"playbackFailure","label":"Playback failure rate","direction":"above","threshold":0,"unit":"%","windowMinutes":15,"checkMinutes":5,"minViews":1,"sql":"SELECT 100.0 AS value, 5 AS views","valueColumn":"value","viewsColumn":"views"}]'
# optional, for stateful persistence:
# export OA_PARAMSTORE_URL=https://<store>.app-config.osaas.io
# export OA_PARAMSTORE_API_KEY=...

node dist/check.js
```

Logs show each rule's state and, on a change, the webhook host — never the password and never the
webhook URL's path.

## License

MIT
