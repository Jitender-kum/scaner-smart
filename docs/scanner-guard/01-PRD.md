# PRD — RTO Scanner Guard (Part 1: Multi-Panel Nimbus Cache, DB Mapping & Sheet Push)

## 1. Objective
Standalone, low-bandwidth backend mapping & cache layer inside `D:\scanner` (`rto-scanner-pro`) that pulls incremental shipment data from multiple Nimbus panels, resolves scanned AWBs to `order_id` via a local SQLite DB hash map (`awb_map`), and pushes verified rows to the connected Google Sheet via micro-batching.

## 2. Hard Guardrails
- **NO `git push`:** Live scanner is active in real time; keep changes local until explicitly approved.
- **No CRM DB dependency:** Independent standalone SQLite DB (`node:sqlite`, `./data/rto-guard.db`); source-agnostic routes for future plug-and-play alignment.
- **Zero heavy lifting in UI/Sheet:** Existing capture (`ScannerTab.tsx`), normalization (`storage.ts`), and Sheets JWT/REST (`googleSheetsServer.ts`) remain intact; mapping & batch state live on the backend.
- **RTO-only scope:** Skip RVP/reverse pickups; support forward AWB = RTO AWB plus secondary RTO re-labels (e.g., DTDC `6xxxxxxx` 8-digit labels).
- **Secrets hygiene:** `.env.example` uses placeholders only; real secrets stay exclusively in `.env.local` (gitignored).

## 3. Data Flow
1. **Incremental Nimbus Sync (`POST /api/sync/nimbus`):** Pull only new/updated shipments per panel using `sync_cursors.last_synced_at`; upsert into `awb_map`.
2. **Scan Ingest (`POST /api/scans/ingest`):** Reuse `validateAwb` / scientific-notation guards, persist to `scan_logs`, check `awb_map` immediately, return fast `200 OK`.
3. **Single-AWB Fallback (`POST /api/scans/resolve-pending`):** For `PENDING` scans missing in `awb_map`, query Nimbus only for that AWB, persist hit to `awb_map`, update `scan_logs` (`MAPPED` or `NOT_FOUND`).
4. **Micro-Batch Sheet Push (`POST /api/sheets/push`):** Worker (`10–15s` interval, default `12s`) or explicit trigger reads `MAPPED` & `!sheet_synced` rows, appends via `googleSheetsServer.ts` (`RAW`/text), and marks `sheet_synced = true`.

## 4. Deferred to Part 2
- Expected vs. scanned RTO reconciliation & conflict detection (`CompareTab.tsx` / `reconcile.ts` parity).
- Cards-based summary reporting UI.
- Direct CRM database sync adapters.
