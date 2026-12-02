# Weekly D1 remediation — 2026-12-02

## Why

The complete seven-day D1 Insights window (2026-11-25T00:00:00Z to 2026-12-02T00:00:00Z) attributed 949,992 estimated rows read to the full database identity/schema check across 92 executions. The points overview also computed a second spending wallet and several counters that were not returned in its response.

## Changes

- Evaluate all 29 sqlite_master structural predicates in one aggregate scan. Keep every migration, column, exact object count and SQL-definition guard, the binding identity check, the existing 15-second cache and fail-closed behavior.
- Reuse the member wallet computed within the same points request. No financial value is cached between requests.
- Remove unused household/routine totals, lifetime pet-care and streak reads. Keep monthly badges, current challenge, privacy filters, annual JST reset, contribution formulas and spending-wallet calculations unchanged.
- Cron, bindings, R2, observability opt-out and notification rules are unchanged.

## Read-only production comparison

Both variants were run against the same production database on 2026-12-02. No writes were performed. Account/household/user identifiers and business values are not recorded here.

| Query | Before rows read | After rows read |
| --- | ---: | ---: |
| Full health/schema check | 10783 | 564 |
| Points totals statement | 2030 | 501 |
| Complete points overview | 8618 across 6 statements | 6982 across 5 statements |

All health-result fields matched. All retained points fields and the separately checked spending wallet matched. The health scan reduction was 94.77%; the points overview reduction was 18.98% for this sample. These are query-shape measurements, not a forecast of cash savings or a guarantee about future Worker CPU percentiles. SQL latency is intentionally not used as a stable benchmark because cache and execution conditions differed.

## Regression coverage

- Real SQLite execution over the complete migration manifest.
- Query planner regression: exactly one sqlite_master scan for a full health check.
- Reject missing indexes, triggers, views, tables and stale view definitions.
- Full financial contribution, wallet, privacy, dual-assignee and cross-application tests.
- Verify a subsequent points request recomputes the updated live balance with five reads.
- Preserve existing CI, migration manifest checks, production binding checks and Wrangler dry-run before release.

Official SQL references: https://developers.cloudflare.com/d1/best-practices/query-d1/ and https://www.sqlite.org/lang_aggfunc.html .

