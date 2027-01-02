import { Pool } from "pg";
import * as localDb from "@/lib/localDb";
import type {
  AwbMapInput,
  AwbMapRow,
  CursorStatus,
  MappingStatus,
  MatchState,
  ScanLogRow,
  SyncCursorRow,
} from "@/lib/localDb";
import { normalizeAwb } from "@/lib/storage";

export type {
  AliasType,
  AwbMapInput,
  AwbMapRow,
  CursorStatus,
  MappingStatus,
  MatchState,
  ScanLogRow,
  SyncCursorRow,
} from "@/lib/localDb";

export interface BatchSummaryRow {
  batch_date: string;
  report_status: "REPORT_PENDING" | "PARTIAL_READY" | "REPORT_READY";
  total_scans: number;
  matched_ok: number;
  grace_wait: number;
  conflict_count: number;
  expired_unmatched: number;
  unsynced_sheet_count: number;
  last_updated_at: string;
}

let pgPool: Pool | null = null;

export function isPostgresMode(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getPgPool(): Pool {
  if (!pgPool) {
    const connectionString = process.env.DATABASE_URL?.trim();
    if (!connectionString) {
      throw new Error("DATABASE_URL is not set.");
    }
    pgPool = new Pool({
      connectionString,
      max: 5, // Supabase pooler-friendly cap
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: connectionString.includes("localhost") || connectionString.includes("127.0.0.1")
        ? false
        : { rejectUnauthorized: false },
    });
  }
  return pgPool;
}

function toIso(val: unknown): string {
  if (!val) return "";
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function mapPgScanRow(r: Record<string, unknown>): ScanLogRow {
  return {
    scan_id: String(r.scan_id),
    raw_barcode: String(r.raw_barcode),
    awb_normalized: String(r.awb_normalized),
    order_id: r.order_id ? String(r.order_id) : null,
    panel_id: r.panel_id ? String(r.panel_id) : null,
    mapping_status: String(r.mapping_status) as MappingStatus,
    sheet_synced: r.sheet_synced ? 1 : 0,
    scanned_at: toIso(r.scanned_at),
    synced_at: toIsoOrNull(r.synced_at),
    match_state: r.match_state ? (String(r.match_state) as ScanLogRow["match_state"]) : null,
    nimbus_status: r.nimbus_status ? String(r.nimbus_status) : null,
    next_check_at: toIsoOrNull(r.next_check_at),
    attempt_count: Number(r.attempt_count ?? 0),
    reconciled_at: toIsoOrNull(r.reconciled_at),
  };
}

function toIstDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10) || "unknown";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export async function upsertAwbMappingsAsync(
  entries: AwbMapInput[],
  dbPath?: string
): Promise<number> {
  if (dbPath || !isPostgresMode()) return localDb.upsertAwbMappings(entries, dbPath);
  if (entries.length === 0) return 0;

  const pool = getPgPool();
  const client = await pool.connect();
  let written = 0;
  try {
    await client.query("BEGIN");
    const sql = `
      INSERT INTO awb_map (awb, order_id, panel_id, alias_type, updated_at)
      VALUES ($1, $2, $3, $4, NOW())
      ON CONFLICT (awb, panel_id) DO UPDATE SET
        order_id = EXCLUDED.order_id,
        alias_type = EXCLUDED.alias_type,
        updated_at = NOW()
    `;
    for (const e of entries) {
      const fwd = normalizeAwb(e.awb);
      const rto = e.rtoAwb ? normalizeAwb(e.rtoAwb) : "";
      const orderId = String(e.orderId ?? "").trim();
      const panelId = String(e.panelId ?? "").trim();
      if (!orderId || !panelId) continue;

      if (fwd) {
        await client.query(sql, [fwd, orderId, panelId, e.aliasType || "FORWARD"]);
        written += 1;
      }
      if (rto && rto !== fwd) {
        await client.query(sql, [rto, orderId, panelId, "RTO_SECONDARY"]);
        written += 1;
      }
    }
    await client.query("COMMIT");
    return written;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function lookupAwbMappingAsync(rawAwb: string): Promise<AwbMapRow | null> {
  if (!isPostgresMode()) return localDb.lookupAwbMapping(rawAwb);
  const awb = normalizeAwb(rawAwb);
  if (!awb) return null;
  const { rows } = await getPgPool().query(
    `SELECT awb, order_id, panel_id, alias_type, updated_at
     FROM awb_map
     WHERE awb = $1
     ORDER BY CASE alias_type WHEN 'RTO_SECONDARY' THEN 0 WHEN 'FORWARD' THEN 1 ELSE 2 END,
              updated_at DESC
     LIMIT 1`,
    [awb]
  );
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    awb: String(r.awb),
    order_id: String(r.order_id),
    panel_id: String(r.panel_id),
    alias_type: String(r.alias_type) as AwbMapRow["alias_type"],
    updated_at: toIso(r.updated_at),
  };
}

export async function getAwbMapCountAsync(): Promise<number> {
  if (!isPostgresMode()) return localDb.getAwbMapCount();
  const { rows } = await getPgPool().query("SELECT COUNT(*)::int AS cnt FROM awb_map");
  return Number(rows[0]?.cnt ?? 0);
}

export async function getSyncCursorAsync(panelId: string): Promise<SyncCursorRow | null> {
  if (!isPostgresMode()) return localDb.getSyncCursor(panelId);
  const { rows } = await getPgPool().query(
    "SELECT panel_id, last_synced_at, last_status FROM sync_cursors WHERE panel_id = $1 LIMIT 1",
    [panelId]
  );
  if (!rows[0]) return null;
  return {
    panel_id: String(rows[0].panel_id),
    last_synced_at: toIsoOrNull(rows[0].last_synced_at),
    last_status: String(rows[0].last_status) as CursorStatus,
  };
}

export async function listSyncCursorsAsync(): Promise<SyncCursorRow[]> {
  if (!isPostgresMode()) return localDb.listSyncCursors();
  const { rows } = await getPgPool().query(
    "SELECT panel_id, last_synced_at, last_status FROM sync_cursors ORDER BY panel_id ASC"
  );
  return rows.map((r) => ({
    panel_id: String(r.panel_id),
    last_synced_at: toIsoOrNull(r.last_synced_at),
    last_status: String(r.last_status) as CursorStatus,
  }));
}

export async function updateSyncCursorAsync(params: {
  panelId: string;
  lastSyncedAt?: string | null;
  lastStatus: CursorStatus;
}): Promise<void> {
  if (!isPostgresMode()) return localDb.updateSyncCursor(params);
  await getPgPool().query(
    `INSERT INTO sync_cursors (panel_id, last_synced_at, last_status)
     VALUES ($1, $2, $3)
     ON CONFLICT (panel_id) DO UPDATE SET
       last_synced_at = COALESCE(EXCLUDED.last_synced_at, sync_cursors.last_synced_at),
       last_status = EXCLUDED.last_status`,
    [params.panelId, params.lastSyncedAt ?? null, params.lastStatus]
  );
}

export async function insertScanLogAsync(input: {
  scanId: string;
  rawBarcode: string;
  awbNormalized: string;
  mappingStatus?: MappingStatus;
  scannedAt?: string;
}): Promise<ScanLogRow> {
  if (!isPostgresMode()) return localDb.insertScanLog(input);
  const scannedAt = input.scannedAt || new Date().toISOString();
  const isCorrupted = input.mappingStatus === "CORRUPTED";
  const mapped = isCorrupted ? null : await lookupAwbMappingAsync(input.awbNormalized);
  const status: MappingStatus = isCorrupted
    ? "CORRUPTED"
    : mapped
      ? "MAPPED"
      : input.mappingStatus || "PENDING";

  const { rows } = await getPgPool().query(
    `INSERT INTO scan_logs (
       scan_id, raw_barcode, awb_normalized, order_id, panel_id,
       mapping_status, sheet_synced, scanned_at, synced_at
     ) VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7, NULL)
     RETURNING *`,
    [
      input.scanId,
      input.rawBarcode,
      input.awbNormalized,
      mapped?.order_id ?? null,
      mapped?.panel_id ?? null,
      status,
      scannedAt,
    ]
  );
  return mapPgScanRow(rows[0]);
}

export async function resolvePendingFromCacheAsync(): Promise<number> {
  if (!isPostgresMode()) return localDb.resolvePendingFromCache();
  const res = await getPgPool().query(`
    UPDATE scan_logs s
    SET order_id = m.order_id,
        panel_id = m.panel_id,
        mapping_status = 'MAPPED'
    FROM (
      SELECT DISTINCT ON (awb) awb, order_id, panel_id
      FROM awb_map
      ORDER BY awb,
               CASE alias_type WHEN 'RTO_SECONDARY' THEN 0 WHEN 'FORWARD' THEN 1 ELSE 2 END,
               updated_at DESC
    ) m
    WHERE s.mapping_status = 'PENDING'
      AND s.awb_normalized = m.awb
  `);
  return Number(res.rowCount ?? 0);
}

export async function getHealthStatsAsync() {
  if (!isPostgresMode()) return localDb.getHealthStats();
  const pool = getPgPool();
  const [countsRes, awbRes, cursors] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*)::int AS "totalScans",
        COUNT(*) FILTER (WHERE mapping_status = 'PENDING')::int AS "pendingCount",
        COUNT(*) FILTER (WHERE mapping_status = 'MAPPED')::int AS "mappedCount",
        COUNT(*) FILTER (WHERE mapping_status = 'NOT_FOUND')::int AS "notFoundCount",
        COUNT(*) FILTER (WHERE mapping_status = 'CORRUPTED')::int AS "corruptedCount",
        COUNT(*) FILTER (WHERE mapping_status = 'MAPPED' AND sheet_synced = FALSE)::int AS "unsyncedSheetCount"
      FROM scan_logs
    `),
    pool.query('SELECT COUNT(*)::int AS cnt FROM awb_map'),
    listSyncCursorsAsync(),
  ]);
  const r = countsRes.rows[0] || {};
  return {
    dbOk: true,
    awbMapCount: Number(awbRes.rows[0]?.cnt ?? 0),
    totalScans: Number(r.totalScans ?? 0),
    pendingCount: Number(r.pendingCount ?? 0),
    mappedCount: Number(r.mappedCount ?? 0),
    notFoundCount: Number(r.notFoundCount ?? 0),
    corruptedCount: Number(r.corruptedCount ?? 0),
    unsyncedSheetCount: Number(r.unsyncedSheetCount ?? 0),
    cursors,
  };
}

/**
 * SQL-side Asia/Kolkata daily batch aggregation for Postgres (keeps Render bandwidth minimal).
 */
export async function getBatchSummariesAsync(limit = 30): Promise<BatchSummaryRow[]> {
  if (isPostgresMode()) {
    const { rows } = await getPgPool().query(
      `SELECT
         ((scanned_at AT TIME ZONE 'Asia/Kolkata')::date)::text AS batch_date,
         COUNT(*)::int AS total_scans,
         COUNT(*) FILTER (WHERE match_state = 'MATCHED_OK')::int AS matched_ok,
         COUNT(*) FILTER (WHERE match_state = 'GRACE_WAIT')::int AS grace_wait,
         COUNT(*) FILTER (WHERE match_state = 'CONFLICT_STATUS')::int AS conflict_count,
         COUNT(*) FILTER (WHERE match_state = 'EXPIRED_UNMATCHED')::int AS expired_unmatched,
         COUNT(*) FILTER (WHERE mapping_status = 'MAPPED' AND sheet_synced = FALSE)::int AS unsynced_sheet_count,
         COUNT(*) FILTER (WHERE match_state IS NULL AND mapping_status != 'CORRUPTED')::int AS pending_initial,
         MAX(COALESCE(reconciled_at, scanned_at)) AS last_updated_at
       FROM scan_logs
       GROUP BY (scanned_at AT TIME ZONE 'Asia/Kolkata')::date
       ORDER BY batch_date DESC
       LIMIT $1`,
      [Math.min(Math.max(limit, 1), 90)]
    );

    return rows.map((r) => {
      const matchedOk = Number(r.matched_ok ?? 0);
      const conflictCount = Number(r.conflict_count ?? 0);
      const expiredUnmatched = Number(r.expired_unmatched ?? 0);
      const graceWait = Number(r.grace_wait ?? 0);
      const pendingInitial = Number(r.pending_initial ?? 0);
      const settled = matchedOk + conflictCount + expiredUnmatched;
      const unsettled = graceWait + pendingInitial;

      let reportStatus: BatchSummaryRow["report_status"] = "REPORT_PENDING";
      if (unsettled === 0 && settled > 0) reportStatus = "REPORT_READY";
      else if (settled > 0 && unsettled > 0) reportStatus = "PARTIAL_READY";

      return {
        batch_date: String(r.batch_date),
        report_status: reportStatus,
        total_scans: Number(r.total_scans ?? 0),
        matched_ok: matchedOk,
        grace_wait: graceWait,
        conflict_count: conflictCount,
        expired_unmatched: expiredUnmatched,
        unsynced_sheet_count: Number(r.unsynced_sheet_count ?? 0),
        last_updated_at: toIso(r.last_updated_at),
      };
    });
  }

  // Local SQLite fallback
  const db = localDb.getDb();
  const rows = db
    .prepare(
      `SELECT scanned_at, reconciled_at, mapping_status, match_state, sheet_synced
       FROM scan_logs ORDER BY scanned_at DESC`
    )
    .all() as unknown as Array<{
    scanned_at: string;
    reconciled_at: string | null;
    mapping_status: string;
    match_state: string | null;
    sheet_synced: number;
  }>;

  const groups = new Map<string, BatchSummaryRow & { pending_initial: number }>();
  for (const r of rows) {
    const day = toIstDay(r.scanned_at);
    let g = groups.get(day);
    if (!g) {
      g = {
        batch_date: day,
        report_status: "REPORT_PENDING",
        total_scans: 0,
        matched_ok: 0,
        grace_wait: 0,
        conflict_count: 0,
        expired_unmatched: 0,
        unsynced_sheet_count: 0,
        pending_initial: 0,
        last_updated_at: r.reconciled_at || r.scanned_at,
      };
      groups.set(day, g);
    }
    g.total_scans += 1;
    if (r.mapping_status === "MAPPED" && !r.sheet_synced) g.unsynced_sheet_count += 1;
    if (r.match_state === "MATCHED_OK") g.matched_ok += 1;
    else if (r.match_state === "GRACE_WAIT") g.grace_wait += 1;
    else if (r.match_state === "CONFLICT_STATUS") g.conflict_count += 1;
    else if (r.match_state === "EXPIRED_UNMATCHED") g.expired_unmatched += 1;
    else if (r.mapping_status !== "CORRUPTED") g.pending_initial += 1;

    const ts = r.reconciled_at || r.scanned_at;
    if (ts && ts > g.last_updated_at) g.last_updated_at = ts;
  }

  return Array.from(groups.values())
    .sort((a, b) => (a.batch_date < b.batch_date ? 1 : -1))
    .slice(0, Math.min(Math.max(limit, 1), 90))
    .map((g) => {
      const settled = g.matched_ok + g.conflict_count + g.expired_unmatched;
      const unsettled = g.grace_wait + g.pending_initial;
      let report_status: BatchSummaryRow["report_status"] = "REPORT_PENDING";
      if (unsettled === 0 && settled > 0) report_status = "REPORT_READY";
      else if (settled > 0 && unsettled > 0) report_status = "PARTIAL_READY";
      return {
        batch_date: g.batch_date,
        report_status,
        total_scans: g.total_scans,
        matched_ok: g.matched_ok,
        grace_wait: g.grace_wait,
        conflict_count: g.conflict_count,
        expired_unmatched: g.expired_unmatched,
        unsynced_sheet_count: g.unsynced_sheet_count,
        last_updated_at: g.last_updated_at,
      };
    });
}

/**
 * Guarded batch delete filtering by Asia/Kolkata date directly in SQL for Postgres.
 */
export async function deleteBatchByDateAsync(cleanDate: string): Promise<
  | { status: "ok"; deletedCount: number }
  | { status: "not_found" }
  | { status: "conflict"; conflictCount: number; unsettledCount: number }
> {
  if (isPostgresMode()) {
    const pool = getPgPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE match_state = 'CONFLICT_STATUS')::int AS conflict_count,
           COUNT(*) FILTER (
             WHERE match_state = 'GRACE_WAIT'
                OR (match_state IS NULL AND mapping_status != 'CORRUPTED')
           )::int AS unsettled_count
         FROM scan_logs
         WHERE (scanned_at AT TIME ZONE 'Asia/Kolkata')::date = $1::date`,
        [cleanDate]
      );
      const r = rows[0];
      const total = Number(r?.total ?? 0);
      if (total === 0) {
        await client.query("ROLLBACK");
        return { status: "not_found" };
      }
      const conflictCount = Number(r?.conflict_count ?? 0);
      const unsettledCount = Number(r?.unsettled_count ?? 0);
      if (conflictCount > 0 || unsettledCount > 0) {
        await client.query("ROLLBACK");
        return { status: "conflict", conflictCount, unsettledCount };
      }
      const del = await client.query(
        `DELETE FROM scan_logs WHERE (scanned_at AT TIME ZONE 'Asia/Kolkata')::date = $1::date`,
        [cleanDate]
      );
      await client.query("COMMIT");
      return { status: "ok", deletedCount: Number(del.rowCount ?? 0) };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  // Local SQLite fallback
  const db = localDb.getDb();
  const allRows = db.prepare("SELECT * FROM scan_logs").all() as unknown as ScanLogRow[];
  const batchRows = allRows.filter((r) => toIstDay(r.scanned_at) === cleanDate);
  if (batchRows.length === 0) return { status: "not_found" };

  let conflictCount = 0;
  let unsettledCount = 0;
  for (const r of batchRows) {
    if (r.match_state === "CONFLICT_STATUS") conflictCount += 1;
    else if (
      r.match_state === "GRACE_WAIT" ||
      (r.match_state === null && r.mapping_status !== "CORRUPTED")
    ) {
      unsettledCount += 1;
    }
  }
  if (conflictCount > 0 || unsettledCount > 0) {
    return { status: "conflict", conflictCount, unsettledCount };
  }

  const stmt = db.prepare("DELETE FROM scan_logs WHERE scan_id = ?");
  db.exec("BEGIN");
  try {
    for (const r of batchRows) stmt.run(r.scan_id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return { status: "ok", deletedCount: batchRows.length };
}

export async function listPendingScansAsync(
  limit = 25,
  awb?: string,
  dbPath?: string
): Promise<ScanLogRow[]> {
  if (dbPath || !isPostgresMode()) return localDb.listPendingScans(limit, awb, dbPath);
  if (awb) {
    const clean = normalizeAwb(awb);
    const { rows } = await getPgPool().query(
      "SELECT * FROM scan_logs WHERE mapping_status = 'PENDING' AND awb_normalized = $1 ORDER BY scanned_at ASC",
      [clean]
    );
    return rows.map((r) => mapPgScanRow(r as Record<string, unknown>));
  }
  const { rows } = await getPgPool().query(
    "SELECT * FROM scan_logs WHERE mapping_status = 'PENDING' ORDER BY scanned_at ASC LIMIT $1",
    [limit]
  );
  return rows.map((r) => mapPgScanRow(r as Record<string, unknown>));
}

export async function updateScanMappingStatusAsync(
  params: {
    scanId: string;
    mappingStatus: MappingStatus;
    orderId?: string | null;
    panelId?: string | null;
  },
  dbPath?: string
): Promise<void> {
  if (dbPath || !isPostgresMode()) return localDb.updateScanMappingStatus(params, dbPath);
  await getPgPool().query(
    `UPDATE scan_logs
     SET mapping_status = $1, order_id = $2, panel_id = $3
     WHERE scan_id = $4`,
    [params.mappingStatus, params.orderId ?? null, params.panelId ?? null, params.scanId]
  );
}

export async function listUnsyncedMappedScansAsync(
  limit = 100,
  dbPath?: string
): Promise<ScanLogRow[]> {
  if (dbPath || !isPostgresMode()) return localDb.listUnsyncedMappedScans(limit, dbPath);
  const { rows } = await getPgPool().query(
    `SELECT * FROM scan_logs
     WHERE mapping_status = 'MAPPED' AND sheet_synced = FALSE
     ORDER BY scanned_at ASC
     LIMIT $1`,
    [limit]
  );
  return rows.map((r) => mapPgScanRow(r as Record<string, unknown>));
}

export async function markScansSheetSyncedAsync(
  scanIds: string[],
  syncedAt: string,
  dbPath?: string
): Promise<void> {
  if (scanIds.length === 0) return;
  if (dbPath || !isPostgresMode()) return localDb.markScansSheetSynced(scanIds, syncedAt, dbPath);
  await getPgPool().query(
    `UPDATE scan_logs
     SET sheet_synced = TRUE, synced_at = $1
     WHERE scan_id = ANY($2::text[])`,
    [syncedAt, scanIds]
  );
}

export async function listScanLogsForExportAsync(params: {
  date?: string;
  state?: string;
}): Promise<ScanLogRow[]> {
  const { date, state } = params;
  if (isPostgresMode()) {
    const conds: string[] = [];
    const values: unknown[] = [];
    if (state) {
      values.push(state);
      conds.push(`match_state = $${values.length}`);
    }
    if (date) {
      values.push(date);
      conds.push(`(scanned_at AT TIME ZONE 'Asia/Kolkata')::date = $${values.length}::date`);
    }
    const where = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
    const { rows } = await getPgPool().query(
      `SELECT * FROM scan_logs ${where} ORDER BY scanned_at DESC`,
      values
    );
    return rows.map((r) => mapPgScanRow(r as Record<string, unknown>));
  }

  const db = localDb.getDb();
  const rows = (
    state
      ? db
          .prepare("SELECT * FROM scan_logs WHERE match_state = ? ORDER BY scanned_at DESC")
          .all(state)
      : db.prepare("SELECT * FROM scan_logs ORDER BY scanned_at DESC").all()
  ) as unknown as ScanLogRow[];

  return date ? rows.filter((r) => toIstDay(r.scanned_at) === date) : rows;
}

export async function listEligibleScansForReconcileAsync(params: {
  force?: boolean;
  cutoffIso: string;
  nowIso: string;
  limit: number;
  dbPath?: string;
}): Promise<ScanLogRow[]> {
  const { force, cutoffIso, nowIso, limit, dbPath } = params;
  if (dbPath || !isPostgresMode()) {
    const db = localDb.getDb(dbPath);
    return (
      force
        ? db
            .prepare(
              `SELECT * FROM scan_logs
               WHERE mapping_status != 'CORRUPTED'
                 AND (match_state IS NULL OR match_state = 'GRACE_WAIT')
                 AND (next_check_at IS NULL OR next_check_at <= ?)
               ORDER BY scanned_at ASC
               LIMIT ?`
            )
            .all(nowIso, limit)
        : db
            .prepare(
              `SELECT * FROM scan_logs
               WHERE mapping_status != 'CORRUPTED'
                 AND scanned_at <= ?
                 AND (match_state IS NULL OR match_state = 'GRACE_WAIT')
                 AND (next_check_at IS NULL OR next_check_at <= ?)
               ORDER BY scanned_at ASC
               LIMIT ?`
            )
            .all(cutoffIso, nowIso, limit)
    ) as unknown as ScanLogRow[];
  }

  const { rows } = force
    ? await getPgPool().query(
        `SELECT * FROM scan_logs
         WHERE mapping_status != 'CORRUPTED'
           AND (match_state IS NULL OR match_state = 'GRACE_WAIT')
           AND (next_check_at IS NULL OR next_check_at <= $1::timestamptz)
         ORDER BY scanned_at ASC
         LIMIT $2`,
        [nowIso, limit]
      )
    : await getPgPool().query(
        `SELECT * FROM scan_logs
         WHERE mapping_status != 'CORRUPTED'
           AND scanned_at <= $1::timestamptz
           AND (match_state IS NULL OR match_state = 'GRACE_WAIT')
           AND (next_check_at IS NULL OR next_check_at <= $2::timestamptz)
         ORDER BY scanned_at ASC
         LIMIT $3`,
        [cutoffIso, nowIso, limit]
      );
  return rows.map((r) => mapPgScanRow(r as Record<string, unknown>));
}

export async function getAllMappingsForAwbAsync(
  awb: string,
  dbPath?: string
): Promise<AwbMapRow[]> {
  if (dbPath || !isPostgresMode()) {
    const db = localDb.getDb(dbPath);
    return db
      .prepare(
        `SELECT * FROM awb_map
         WHERE awb = ?
         ORDER BY CASE alias_type WHEN 'RTO_SECONDARY' THEN 0 WHEN 'FORWARD' THEN 1 ELSE 2 END,
                  updated_at DESC`
      )
      .all(awb) as unknown as AwbMapRow[];
  }

  const { rows } = await getPgPool().query(
    `SELECT awb, order_id, panel_id, alias_type, updated_at
     FROM awb_map
     WHERE awb = $1
     ORDER BY CASE alias_type WHEN 'RTO_SECONDARY' THEN 0 WHEN 'FORWARD' THEN 1 ELSE 2 END,
              updated_at DESC`,
    [awb]
  );
  return rows.map((r) => ({
    awb: String(r.awb),
    order_id: String(r.order_id),
    panel_id: String(r.panel_id),
    alias_type: String(r.alias_type) as AwbMapRow["alias_type"],
    updated_at: toIso(r.updated_at),
  }));
}

export async function updateReconcileRowAsync(
  params: {
    scanId: string;
    matchState: MatchState;
    nimbusStatus: string | null;
    nextCheckAt: string | null;
    attemptCount: number;
    reconciledAt: string | null;
    orderId?: string | null;
    panelId?: string | null;
    mappingStatus?: MappingStatus;
  },
  dbPath?: string
): Promise<void> {
  if (dbPath || !isPostgresMode()) {
    const db = localDb.getDb(dbPath);
    db.prepare(
      `UPDATE scan_logs
       SET match_state = ?,
           nimbus_status = COALESCE(NULLIF(?, ''), nimbus_status),
           next_check_at = ?,
           attempt_count = ?,
           reconciled_at = ?,
           order_id = COALESCE(?, order_id),
           panel_id = COALESCE(?, panel_id),
           mapping_status = COALESCE(?, mapping_status)
       WHERE scan_id = ?`
    ).run(
      params.matchState,
      params.nimbusStatus,
      params.nextCheckAt,
      params.attemptCount,
      params.reconciledAt,
      params.orderId ?? null,
      params.panelId ?? null,
      params.mappingStatus ?? null,
      params.scanId
    );
    return;
  }

  await getPgPool().query(
    `UPDATE scan_logs
     SET match_state = $1,
         nimbus_status = COALESCE(NULLIF($2, ''), nimbus_status),
         next_check_at = $3::timestamptz,
         attempt_count = $4,
         reconciled_at = $5::timestamptz,
         order_id = COALESCE($6, order_id),
         panel_id = COALESCE($7, panel_id),
         mapping_status = COALESCE($8, mapping_status)
     WHERE scan_id = $9`,
    [
      params.matchState,
      params.nimbusStatus,
      params.nextCheckAt,
      params.attemptCount,
      params.reconciledAt,
      params.orderId ?? null,
      params.panelId ?? null,
      params.mappingStatus ?? null,
      params.scanId,
    ]
  );
}
