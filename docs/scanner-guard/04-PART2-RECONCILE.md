# Part 2 Architecture & API Contract — 48h Grace-Window Reconciliation

**Status:** Approved spec (DB foundation columns migrated in `lib/localDb.ts`; API routes & UI planned next).  
**Branch Policy:** Local only (`main`) — **NO `git push`**, CRM untouched.

---

## 1. 48h Grace Window & Bounded Micro-Batch Flow
Courier updates can lag behind physical warehouse scans. Part 2 avoids false disputes by evaluating scans over a **48-hour grace window** using bounded micro-batches:

1. **Cache-First Check (`awb_map`):** Resolve `awb_normalized` against the local SQLite `awb_map` first (zero external API cost).
2. **Single-AWB Fallback (`nimbusClient.ts`):** Only for unresolved `PENDING` / `GRACE_WAIT` scans due for retry (`next_check_at <= now`), query NimbusPost for that single AWB.
3. **Per-Panel Failure Isolation:** If a panel returns `401`/`403`/`429`/timeout, record the failure on that panel without failing other panels or losing scan rows.
4. **Backoff Schedule & Attempt Cap:**
   - Initial miss → `GRACE_WAIT`, `next_check_at = +6h`, `attempt_count = 1`.
   - Subsequent misses → backoff `6h` → `24h` (capped at `48h` total window or max attempt cap, e.g. `4` attempts).
   - Once window/cap expires with no match → `EXPIRED_UNMATCHED`, `reconciled_at = now`.
5. **Terminal Statuses (settle immediately, set `reconciled_at = now`):**
   - `RTO_DELIVERED` → `MATCHED_OK`
   - `DELIVERED` → `CONFLICT_STATUS` *(courier claims delivered to customer, but warehouse scanned packet)*
   - `RTO_LOST` → `CONFLICT_STATUS` *(courier marked lost, but warehouse scanned packet)*
   - `DAMAGED` → `CONFLICT_STATUS` *(flag for claim review)*

---

## 2. Mixed-Panel Handling & Known Blocker
- **Alias Priority:** `RTO_SECONDARY` (`6xxxxxxx` DTDC re-label) > `FORWARD` (`7D*` / primary) > `UNKNOWN`, then `updated_at DESC` (aligned in both `lookupAwbMapping()` and `resolvePendingFromCache()`).
- **`order_id` Deduplication:** Secondary and forward AWBs belonging to the same `order_id` collapse to one order for reconciliation counts.
- **Cross-Panel Conflict Rule:** If the same `awb` maps to **distinct** `order_id`s across two panels (`COUNT(DISTINCT order_id) > 1`), flag as `CONFLICT_STATUS` instead of silently picking a winner.
- **Known Credential Blocker:** `panel-1` currently returns `HTTP 401` (`UNAUTHORIZED: Invalid API key.`) on `api-v2.nimbuspost.com/v2/orders`. Only `panel-2` is syncing live (`92` cached records) until `panel-1`'s v2 API key/secret is regenerated in `.env.local`.

---

## 3. Planned `scan_logs` Columns (Already Migrated in `lib/localDb.ts`)
| Column | Type | Purpose |
| --- | --- | --- |
| `match_state` | `TEXT` | `MATCHED_OK` \| `GRACE_WAIT` \| `CONFLICT_STATUS` \| `EXPIRED_UNMATCHED` |
| `nimbus_status` | `TEXT` | Raw courier/order status at last check |
| `next_check_at` | `TEXT` | ISO timestamp for next eligible retry (`idx_scan_logs_next_check`) |
| `attempt_count` | `INTEGER` | Retry counter (default `0`, capped) |
| `reconciled_at` | `TEXT` | ISO timestamp when terminal state settled |

---

## 4. Planned API Contracts (`runtime = "nodejs"`)

### `POST /api/reconcile/run`
Runs one bounded reconciliation pass over due scans (`next_check_at <= now` or never checked).
- **Request:** `{ "limit": 25, "force": false }` *(optional; capped)*
- **Response (`200 OK`):**
  ```json
  {
    "ok": true,
    "checked": 12,
    "matchedOk": 8,
    "graceWait": 2,
    "conflictStatus": 1,
    "expiredUnmatched": 1,
    "panelErrors": [{ "panel_id": "panel-1", "error": "HTTP 401" }]
  }
  ```

### `GET /api/reports/batches`
Returns per-batch summary cards and report readiness state.
- **Batch Readiness States:**
  - `REPORT_PENDING` — scans still inside initial pass / not yet checked
  - `PARTIAL_READY` — some rows settled, others still in `GRACE_WAIT`
  - `REPORT_READY` — all rows in batch reached a terminal state (`MATCHED_OK`, `CONFLICT_STATUS`, or `EXPIRED_UNMATCHED`)
- **Response (`200 OK`):**
  ```json
  {
    "ok": true,
    "batches": [
      {
        "batch_date": "2026-12-31",
        "status": "PARTIAL_READY",
        "total": 50,
        "matchedOk": 42,
        "graceWait": 5,
        "conflictStatus": 2,
        "expiredUnmatched": 1,
        "panelBlockers": ["panel-1: HTTP 401"]
      }
    ]
  }
  ```
