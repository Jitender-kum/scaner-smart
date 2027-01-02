# DB Schema & API Contract — RTO Scanner Guard (Part 1)

Implementation: `lib/localDb.ts` (built-in `node:sqlite`, WAL mode, `RTO_DB_PATH` defaults to `./data/rto-guard.db`).

## 1. Tables

### `awb_map` (Many-to-One Lookup Cache)
- `awb` (`TEXT`, normalized uppercase, indexed, unique per `panel_id`)
- `order_id` (`TEXT`, indexed, non-unique — allows DTDC forward + `6xxxxxxx` secondary aliases)
- `panel_id` (`TEXT`)
- `alias_type` (`FORWARD` | `RTO_SECONDARY` | `UNKNOWN`)
- `updated_at` (`TEXT`, ISO timestamp)
- Primary key: `(awb, panel_id)`

### `scan_logs` (Append-Only Scan State)
- `scan_id` (`TEXT`, UUID, primary key)
- `raw_barcode` (`TEXT`)
- `awb_normalized` (`TEXT`, indexed)
- `order_id` (`TEXT`, nullable)
- `panel_id` (`TEXT`, nullable)
- `mapping_status` (`PENDING` | `MAPPED` | `NOT_FOUND` | `CORRUPTED`)
- `sheet_synced` (`INTEGER`, boolean `0`/`1`, default `0`)
- `scanned_at` (`TEXT`, ISO timestamp)
- `synced_at` (`TEXT`, nullable)

### `sync_cursors` (Per-Panel Bandwidth Cursor)
- `panel_id` (`TEXT`, primary key)
- `last_synced_at` (`TEXT`, nullable ISO timestamp)
- `last_status` (`OK` | `FAILED`)

## 2. Next.js App Router Endpoints (`runtime = "nodejs"`)
| Method & Path | File | Behavior |
| --- | --- | --- |
| `POST /api/scans/ingest` | `app/api/scans/ingest/route.ts` | Validate/normalize AWB, insert `scan_logs` (`CORRUPTED` if invalid/truncated sci), lookup `awb_map`, return instant status. |
| `POST /api/sync/nimbus` | `app/api/sync/nimbus/route.ts` | Incremental multi-panel Nimbus sync using `sync_cursors`, upserts `awb_map`, resolves `PENDING` scans from cache. |
| `POST /api/scans/resolve-pending` | `app/api/scans/resolve-pending/route.ts` | Single-AWB Nimbus fallback for `PENDING` rows → `MAPPED` or `NOT_FOUND`. |
| `POST /api/sheets/push` | `app/api/sheets/push/route.ts` | Micro-batch push of `MAPPED` & `!sheet_synced` rows (`RAW`/text, dedupe, optional `RTO_SYNC_PASSCODE`, `start-worker`/`stop-worker`). |
| `GET /api/health` | `app/api/health/route.ts` | DB connectivity, `pendingCount`, `mappedCount`, `notFoundCount`, `corruptedCount`, `unsyncedSheetCount`, `awbMapCount`, `cursors`. |
| `POST /api/sheets/sync` | `app/api/sheets/sync/route.ts` | Existing direct Sheet link route (`test`, `sync`, `fetch` by date range). |
