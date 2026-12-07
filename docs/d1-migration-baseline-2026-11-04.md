# D1 migration tracking notes

This document describes the repository's migration-tracking convention. It intentionally omits production database identifiers, environment-specific migration counts, and operational inspection results.

## Canonical migration list

The migration names defined in `scripts/check_migrations.py` are the canonical repository-level manifest. CI verifies that each tracked SQL filename appears exactly once and matches the checked-in migration files.

## Historical tracking semantics

Some legacy databases may have been reconciled by recording an administrative baseline after read-only schema checks. Such tracking reconciliation does not mean the historical SQL files were executed by Wrangler. Historical SQL statements were **not replayed** as part of that reconciliation.

## Safe migration workflow

1. Add a new immutable, numbered, additive SQL migration.
2. Update the canonical manifest and disposable SQLite integration fixtures.
3. Validate the clean migration chain in CI.
4. Apply only a new, reviewed migration to the explicitly intended environment after verifying the target database identity and a recoverable backup.
5. Treat Worker deployment and D1 schema migration as separate operations. Rolling back Worker code does not roll back a database schema.
6. Never replay all historical SQL files against an existing database, and never blindly retry a non-idempotent migration.

## Read-only verification query

```sql
SELECT name, applied_at FROM d1_migrations ORDER BY id;
```

The query is for an authorized operator to run against the intended environment. CI migration replay must use only an empty, disposable SQLite database.
