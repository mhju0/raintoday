# Duplicate performance indexes — evaluation (2026-12-13)

Version 3.3.2 stops creating both secondary indexes. Existing production indexes remain in place.
A PostgreSQL 18 check on the actual new schema showed a backward primary-key scan for the
latest 30 of 9,000 synthetic seed rows, with no sort.

## What is duplicated

`PostgresPerformanceStore.initialize()` (`lib/performance/postgres.ts`) previously created two secondary
indexes that cover the same columns as their table's primary key:

| Index | Primary key it repeats | Difference |
| --- | --- | --- |
| `performance_observations_station_date (station_id, date)` | `performance_observations_pkey (station_id, date)` | None |
| `performance_seed_station_date (station_id, target_date desc)` | `performance_seed_comparisons_pkey (station_id, target_date)` | Sort direction only; a B-tree scans either way |

This was found with `pg_index` (same `indrelid`, same `indkey` as the primary key). The other
secondary index, `performance_captures_station_cohort_date (station_id, cohort, target_date)`,
has a different column order from its key `(station_id, target_date, cohort)`. It is used and
is **not** a duplicate.

## Measurements

The measurements ran on PostgreSQL 16.15 in a disposable local cluster (`rt_index_eval`). The
schema is a hand-written subset of `initialize()`, with the same keys, indexes and column types
for the four tables involved; it was not created by `initialize()` itself. The
fixtures use 97 stations, with 70,810 daily observations and 70,810 seed comparisons, about two
years each, plus 137,934 captures.

**Plans.** These queries were checked with `EXPLAIN (ANALYZE, BUFFERS)`:
- `loadSeedComparisons`
- the `loadDailyGradingWindow` join
- the recent-dates join behind the performance profile

Every plan kept its shape after the drop. Where a duplicate index had been used, the planner
used the primary key instead. `loadSeedComparisons` already used the primary key with the
duplicate present.

| | With duplicates | Without |
| --- | --- | --- |
| Seed read, 2,000× | 27–37 ms | 27–28 ms |
| Grading-window join, 2,000× | 102–104 ms | 108–128 ms (warm runs 108–111 ms) |
| Bulk insert, 70,810 observations (3 runs) | 455–468 ms | 387–399 ms |
| Upsert of 20 × 30 days × 97 stations | 961 ms | 953 ms |
| Index size, `performance_observations` | 5.0 MB | 2.5 MB |
| Index size, `performance_seed_comparisons` | 3.5 MB | 2.0 MB |

The read differences are a few microseconds per query, within run-to-run noise, and these
fixtures have one heap row per key either way. The benefit of dropping is small: about 4 MB at
two years of data, and roughly 15% on bulk inserts. Day-to-day collection writes about 97 rows
per day and sees no difference. **Recommendation:** drop the indexes at the next planned
maintenance window. Do not schedule one for this.

## Manual migration (owner, not automated)

1. **Check the release.** Confirm all collectors run 3.3.2 or later. Older versions recreate both indexes.
2. **Backup.** Confirm a fresh backup exists, following the procedure in
   [OPERATIONS.md](../OPERATIONS.md#backup-and-restore).
3. **Drop.** Connect with the collector (owner) role. The SELECT-only serving role cannot drop
   indexes. Run each statement on its own, outside a transaction block:

   ```sql
   drop index concurrently if exists performance_observations_station_date;
   drop index concurrently if exists performance_seed_station_date;
   ```

   `CONCURRENTLY` avoids blocking reads or collector writes while each index is dropped.
4. **Verify.**
   - Rerun the `pg_index` duplicate query; it should return no rows.
   - Load `/grades` and confirm the output matches what it showed before the drop.
5. **Rollback.** Recreate either index with `create index concurrently` using its old
   definition from the table above. Nothing depends on the name.
