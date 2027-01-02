import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeAwb } from "@/lib/storage";

export type AliasType = "FORWARD" | "RTO_SECONDARY" | "UNKNOWN";
export type MappingStatus = "PENDING" | "MAPPED" | "NOT_FOUND" | "CORRUPTED";
export type MatchState =
  | "MATCHED_OK"
  | "GRACE_WAIT"
  | "CONFLICT_STATUS"
  | "EXPIRED_UNMATCHED";
export type CursorStatus = "OK" | "FAILED";

export interface AwbMapInput {
  awb: string;
  rtoAwb?: string | null;
  orderId: string;
  panelId: string;
  aliasType?: AliasType;
}

export interface AwbMapRow {
  awb: string;
  order_id: string;
  panel_id: string;
  alias_type: AliasType;
  updated_at: string;
}

export interface ScanLogRow {
  scan_id: string;
  raw_barcode: string;
  awb_normalized: string;
  order_id: string | null;
  panel_id: string | null;
  mapping_status: MappingStatus;
  sheet_synced: number;
  scanned_at: string;
  synced_at: string | null;
  match_state: MatchState | null;
  nimbus_status: string | null;
  next_check_at: string | null;
  attempt_count: number;
  reconciled_at: string | null;
}

export interface SyncCursorRow {
  panel_id: string;
  last_synced_at: string | null;
  last_status: CursorStatus;
}

let dbInstance: DatabaseSync | null = null;
let dbInstancePath: string | null = null;

function resolveDbPath(overridePath?: string): string {
  return (
    overridePath ||
    process.env.RTO_DB_PATH?.trim() ||
    path.join(process.cwd(), "data", "rto-guard.db")
  );
}

export function getDb(overridePath?: string): DatabaseSync {
  const targetPath = resolveDbPath(overridePath);
  if (dbInstance && dbInstancePath === targetPath) {
    return dbInstance;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const db = new DatabaseSync(targetPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS awb_map (
      awb TEXT NOT NULL,
      order_id TEXT NOT NULL,
      panel_id TEXT NOT NULL,
      alias_type TEXT NOT NULL DEFAULT 'UNKNOWN',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (awb, panel_id)
    );
    CREATE INDEX IF NOT EXISTS idx_awb_map_awb ON awb_map(awb);
    CREATE INDEX IF NOT EXISTS idx_awb_map_order_id ON awb_map(order_id);

    CREATE TABLE IF NOT EXISTS scan_logs (
      scan_id TEXT PRIMARY KEY,
      raw_barcode TEXT NOT NULL,
      awb_normalized TEXT NOT NULL,
      order_id TEXT,
      panel_id TEXT,
      mapping_status TEXT NOT NULL,
      sheet_synced INTEGER NOT NULL DEFAULT 0,
      scanned_at TEXT NOT NULL,
      synced_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_scan_logs_awb ON scan_logs(awb_normalized);
    CREATE INDEX IF NOT EXISTS idx_scan_logs_status ON scan_logs(mapping_status);
    CREATE INDEX IF NOT EXISTS idx_scan_logs_sheet_synced ON scan_logs(sheet_synced);

    CREATE TABLE IF NOT EXISTS sync_cursors (
      panel_id TEXT PRIMARY KEY,
      last_synced_at TEXT,
      last_status TEXT NOT NULL
    );
  `);

  // Idempotent Part 2 grace-window migration preserving existing awb_map & scan_logs
  const cols = new Set(
    (db.prepare("PRAGMA table_info(scan_logs)").all() as Array<{ name: string }>).map(
      (c) => c.name
    )
  );
  const migrations: Array<[string, string]> = [
    ["match_state", "ALTER TABLE scan_logs ADD COLUMN match_state TEXT"],
    ["nimbus_status", "ALTER TABLE scan_logs ADD COLUMN nimbus_status TEXT"],
    ["next_check_at", "ALTER TABLE scan_logs ADD COLUMN next_check_at TEXT"],
    ["attempt_count", "ALTER TABLE scan_logs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0"],
    ["reconciled_at", "ALTER TABLE scan_logs ADD COLUMN reconciled_at TEXT"],
  ];
  for (const [col, sql] of migrations) {
    if (!cols.has(col)) db.exec(sql);
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_scan_logs_next_check ON scan_logs(match_state, next_check_at)"
  );

  dbInstance = db;
  dbInstancePath = targetPath;
  return db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    dbInstancePath = null;
  }
}

/**
 * Upserts forward AWB (FORWARD) and any distinct secondary RTO re-label (RTO_SECONDARY,
 * e.g. DTDC 6xxxxxxx) so scanning either resolves to the same order_id.
 */
export function upsertAwbMappings(entries: AwbMapInput[], dbPath?: string): number {
  if (entries.length === 0) return 0;
  const db = getDb(dbPath);
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO awb_map (awb, order_id, panel_id, alias_type, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(awb, panel_id) DO UPDATE SET
      order_id = excluded.order_id,
      alias_type = excluded.alias_type,
      updated_at = excluded.updated_at
  `);

  let written = 0;
  db.exec("BEGIN");
  try {
    for (const e of entries) {
      const fwd = normalizeAwb(e.awb);
      const rto = e.rtoAwb ? normalizeAwb(e.rtoAwb) : "";
      const orderId = String(e.orderId ?? "").trim();
      const panelId = String(e.panelId ?? "").trim();
      if (!orderId || !panelId) continue;

      if (fwd) {
        stmt.run(fwd, orderId, panelId, e.aliasType || "FORWARD", now);
        written += 1;
      }
      if (rto && rto !== fwd) {
        stmt.run(rto, orderId, panelId, "RTO_SECONDARY", now);
        written += 1;
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  return written;
}

export function lookupAwbMapping(rawAwb: string, dbPath?: string): AwbMapRow | null {
  const awb = normalizeAwb(rawAwb);
  if (!awb) return null;
  const db = getDb(dbPath);
  const row = db
    .prepare(
      `SELECT * FROM awb_map
       WHERE awb = ?
       ORDER BY CASE alias_type WHEN 'RTO_SECONDARY' THEN 0 WHEN 'FORWARD' THEN 1 ELSE 2 END, updated_at DESC
       LIMIT 1`
    )
    .get(awb) as AwbMapRow | undefined;
  return row ?? null;
}

export function getAwbMapCount(dbPath?: string): number {
  const db = getDb(dbPath);
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM awb_map").get() as { cnt: number };
  return Number(row?.cnt ?? 0);
}

export function getSyncCursor(panelId: string, dbPath?: string): SyncCursorRow | null {
  const db = getDb(dbPath);
  const row = db
    .prepare("SELECT * FROM sync_cursors WHERE panel_id = ? LIMIT 1")
    .get(panelId) as SyncCursorRow | undefined;
  return row ?? null;
}

export function listSyncCursors(dbPath?: string): SyncCursorRow[] {
  const db = getDb(dbPath);
  return db
    .prepare("SELECT * FROM sync_cursors ORDER BY panel_id ASC")
    .all() as unknown as SyncCursorRow[];
}

export function updateSyncCursor(
  params: {
    panelId: string;
    lastSyncedAt?: string | null;
    lastStatus: CursorStatus;
  },
  dbPath?: string
): void {
  const db = getDb(dbPath);
  db.prepare(`
    INSERT INTO sync_cursors (panel_id, last_synced_at, last_status)
    VALUES (?, ?, ?)
    ON CONFLICT(panel_id) DO UPDATE SET
      last_synced_at = COALESCE(excluded.last_synced_at, sync_cursors.last_synced_at),
      last_status = excluded.last_status
  `).run(params.panelId, params.lastSyncedAt ?? null, params.lastStatus);
}

/**
 * Append-only scan insert into scan_logs. Checks awb_map immediately for valid AWBs.
 */
export function insertScanLog(
  input: {
    scanId: string;
    rawBarcode: string;
    awbNormalized: string;
    mappingStatus?: MappingStatus;
    scannedAt?: string;
  },
  dbPath?: string
): ScanLogRow {
  const db = getDb(dbPath);
  const scannedAt = input.scannedAt || new Date().toISOString();
  const isCorrupted = input.mappingStatus === "CORRUPTED";
  const mapped = isCorrupted ? null : lookupAwbMapping(input.awbNormalized, dbPath);
  const status: MappingStatus = isCorrupted
    ? "CORRUPTED"
    : mapped
      ? "MAPPED"
      : input.mappingStatus || "PENDING";

  db.prepare(`
    INSERT INTO scan_logs (
      scan_id, raw_barcode, awb_normalized, order_id, panel_id,
      mapping_status, sheet_synced, scanned_at, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL)
  `).run(
    input.scanId,
    input.rawBarcode,
    input.awbNormalized,
    mapped?.order_id ?? null,
    mapped?.panel_id ?? null,
    status,
    scannedAt
  );

  return db
    .prepare("SELECT * FROM scan_logs WHERE scan_id = ? LIMIT 1")
    .get(input.scanId) as unknown as ScanLogRow;
}

export function resolvePendingFromCache(dbPath?: string): number {
  const db = getDb(dbPath);
  const res = db.prepare(`
    UPDATE scan_logs
    SET
      order_id = (
        SELECT m.order_id FROM awb_map m
        WHERE m.awb = scan_logs.awb_normalized
        ORDER BY CASE m.alias_type WHEN 'RTO_SECONDARY' THEN 0 WHEN 'FORWARD' THEN 1 ELSE 2 END,
                 m.updated_at DESC
        LIMIT 1
      ),
      panel_id = (
        SELECT m.panel_id FROM awb_map m
        WHERE m.awb = scan_logs.awb_normalized
        ORDER BY CASE m.alias_type WHEN 'RTO_SECONDARY' THEN 0 WHEN 'FORWARD' THEN 1 ELSE 2 END,
                 m.updated_at DESC
        LIMIT 1
      ),
      mapping_status = 'MAPPED'
    WHERE mapping_status = 'PENDING'
      AND EXISTS (SELECT 1 FROM awb_map m WHERE m.awb = scan_logs.awb_normalized)
  `).run();
  return Number(res.changes ?? 0);
}

export function listPendingScans(limit = 25, awb?: string, dbPath?: string): ScanLogRow[] {
  const db = getDb(dbPath);
  if (awb) {
    const clean = normalizeAwb(awb);
    return db
      .prepare("SELECT * FROM scan_logs WHERE mapping_status = 'PENDING' AND awb_normalized = ? ORDER BY scanned_at ASC")
      .all(clean) as unknown as ScanLogRow[];
  }
  return db
    .prepare("SELECT * FROM scan_logs WHERE mapping_status = 'PENDING' ORDER BY scanned_at ASC LIMIT ?")
    .all(limit) as unknown as ScanLogRow[];
}

export function updateScanMappingStatus(
  params: {
    scanId: string;
    mappingStatus: MappingStatus;
    orderId?: string | null;
    panelId?: string | null;
  },
  dbPath?: string
): void {
  const db = getDb(dbPath);
  db.prepare(`
    UPDATE scan_logs
    SET mapping_status = ?, order_id = ?, panel_id = ?
    WHERE scan_id = ?
  `).run(
    params.mappingStatus,
    params.orderId ?? null,
    params.panelId ?? null,
    params.scanId
  );
}

export function listUnsyncedMappedScans(limit = 100, dbPath?: string): ScanLogRow[] {
  const db = getDb(dbPath);
  return db
    .prepare(
      "SELECT * FROM scan_logs WHERE mapping_status = 'MAPPED' AND sheet_synced = 0 ORDER BY scanned_at ASC LIMIT ?"
    )
    .all(limit) as unknown as ScanLogRow[];
}

export function markScansSheetSynced(scanIds: string[], syncedAt: string, dbPath?: string): void {
  if (scanIds.length === 0) return;
  const db = getDb(dbPath);
  const stmt = db.prepare(
    "UPDATE scan_logs SET sheet_synced = 1, synced_at = ? WHERE scan_id = ?"
  );
  db.exec("BEGIN");
  try {
    for (const id of scanIds) stmt.run(syncedAt, id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function getHealthStats(dbPath?: string): {
  dbOk: boolean;
  awbMapCount: number;
  totalScans: number;
  pendingCount: number;
  mappedCount: number;
  notFoundCount: number;
  corruptedCount: number;
  unsyncedSheetCount: number;
  cursors: SyncCursorRow[];
} {
  const db = getDb(dbPath);
  const row = db
    .prepare(`
      SELECT
        COUNT(*) AS totalScans,
        SUM(CASE WHEN mapping_status = 'PENDING' THEN 1 ELSE 0 END) AS pendingCount,
        SUM(CASE WHEN mapping_status = 'MAPPED' THEN 1 ELSE 0 END) AS mappedCount,
        SUM(CASE WHEN mapping_status = 'NOT_FOUND' THEN 1 ELSE 0 END) AS notFoundCount,
        SUM(CASE WHEN mapping_status = 'CORRUPTED' THEN 1 ELSE 0 END) AS corruptedCount,
        SUM(CASE WHEN mapping_status = 'MAPPED' AND sheet_synced = 0 THEN 1 ELSE 0 END) AS unsyncedSheetCount
      FROM scan_logs
    `)
    .get() as Record<string, number | null>;
  return {
    dbOk: true,
    awbMapCount: getAwbMapCount(dbPath),
    totalScans: Number(row?.totalScans ?? 0),
    pendingCount: Number(row?.pendingCount ?? 0),
    mappedCount: Number(row?.mappedCount ?? 0),
    notFoundCount: Number(row?.notFoundCount ?? 0),
    corruptedCount: Number(row?.corruptedCount ?? 0),
    unsyncedSheetCount: Number(row?.unsyncedSheetCount ?? 0),
    cursors: listSyncCursors(dbPath),
  };
}
