# Sprint Ledger — RTO Scanner Guard (Part 1)

**Branch Policy:** Local only (`main`) — **NO `git push`**

## Sprint 1: Docs, Hygiene & DB Foundation
- [x] T1.1: Saved `01-PRD.md`, `02-DB-AND-API.md`, `03-SPRINT-LEDGER.md` under `docs/scanner-guard/`.
- [x] T1.2: Sanitized `.env.example` placeholder (`.env.local` untouched; `/data/` added to `.gitignore`).
- [x] T1.3: Provisioned standalone `node:sqlite` DB (`lib/localDb.ts`) with `awb_map`, `scan_logs`, `sync_cursors` & indexes.

## Sprint 2: Ingest & Local Hash Lookup
- [x] T2.1: Implemented `POST /api/scans/ingest` wired to `awb_map` lookup (`CORRUPTED` guard included).
- [x] T2.2: Verified multi-AWB (`7D*` + `6xxxxxxx`) resolution sharing the same `order_id` (`scripts/verify-part1.mjs`).

## Sprint 3: Multi-Panel Nimbus Sync & Fallback
- [x] T3.1: Added multi-panel Nimbus env loader (`lib/nimbusClient.ts`) + `sync_cursors` incremental sync (`POST /api/sync/nimbus`).
- [x] T3.2: Added single-AWB fallback resolver (`POST /api/scans/resolve-pending`).

## Sprint 4: Micro-Batch Sheet Push & Controlled Hookup
- [x] T4.1: Added `10–15s` micro-batch worker (`lib/sheetBatchWorker.ts`) using `googleSheetsServer.ts` (`MAPPED` & `!sheet_synced`).
- [x] T4.2: Wired `ScannerTab.tsx` / `sheetSyncClient.ts` behind opt-in flag `NEXT_PUBLIC_ENABLE_PART1_CACHE=true` (default OFF so live scanner is unaffected).

## Part 2: 48h Grace-Window Reconciliation (See `04-PART2-RECONCILE.md`)
- [x] T5.1: Migrated 5 `scan_logs` grace-window columns + aligned `resolvePendingFromCache()` (`RTO_SECONDARY > FORWARD`).
- [x] T5.2: Implemented `lib/reconciler.ts`, `scripts/verify-reconciler.mjs`, and `POST /api/reconcile/run`.
- [x] T5.3: Implemented `GET /api/reports/batches` (`REPORT_PENDING` | `PARTIAL_READY` | `REPORT_READY`).
