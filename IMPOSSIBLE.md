# Verification history

## 2026-12-14 · PostgreSQL 18 restore before redundant index removal

Model: GPT-6 Codex

Owner prompt: “let's do all the above from start to finish. I give you full permission”

The task was to verify a private backup in an isolated cluster and rehearse
both index drops before production cleanup. The local check was
`node --env-file=.env.local .scratch/maintenance/backup.mjs`. The helper and
backup stay outside version control. See [Backup and restore](docs/OPERATIONS.md#backup-and-restore).

1. Startup failed with `FATAL: postmaster became multithreaded during startup`.
   Set `LC_ALL=C` in the PostgreSQL subprocess environment as well as
   initializing the cluster with `--locale=C`.
2. The comparison failed with `ERR_ASSERTION`. The seven per-table counts
   and checksums matched, but the two servers returned the summaries in
   different orders. Add an outer `ORDER BY 1` on table name to the
   `UNION ALL` query. Keep the deterministic row ordering inside each checksum.

### 2026-12-14 · Now possible

Reran `node --env-file=.env.local .scratch/maintenance/backup.mjs` with both
corrections. Output was `RESTORE AND DROP REHEARSAL PASS`. All seven tables
matched before and after the isolated drops. The restore cluster shut down.
Production then showed zero duplicates, unchanged observation and seed counts,
and identical rendered Seoul grades.
