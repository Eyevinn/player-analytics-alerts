# player-analytics-alerts

Threshold alerts for [Open Analytics](https://analytics.apps.osaas.io), the open video player analytics product built on the Eyevinn Player Analytics Specification (EPAS).

A small checker that runs as a scheduled OSC My Job **in the customer's own workspace**. On each run it evaluates the customer's alert rules against their own analytics pipeline (ClickHouse, read-only) and posts a message to a webhook the customer chose when a rule starts or stops firing. Data and credentials stay in the customer's workspace.

Rules are created in the Open Analytics dashboard. This repo is public so that a My Job in any customer workspace can clone it.

Status: not built yet. The first implementation is tracked in this repo's issues.

## License

MIT
