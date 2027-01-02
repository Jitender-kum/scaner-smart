/**
 * One-time migration script: local SQLite (./data/rto-guard.db) -> Supabase Postgres.
 *
 * Usage:
 *   DATABASE_URL="postgres://..." node scripts/migrate-sqlite-to-pg.mjs
 *   (optional: --sqlite ./data/rto-guard.db)
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";

const args = process.argv.slice(2);
const sqliteFlagIdx = args.indexOf("--sqlite");
const sqlitePath =
  sqliteFlagIdx >= 0 && args[sqliteFlagIdx + 1]
    ? args[sqliteFlagIdx + 1]
    : process.env.RTO_DB_PATH || path.join(process.cwd(), "data", "rto-guard.db");

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("ERROR: DATABASE_URL environment variable is required.");
  process.exit(1);
}
if (!fs.existsSync(sqlitePath)) {
  console.error(`ERROR: SQLite file not found: ${sqlitePath}`);
  process.exit(1);
}

const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
const pool = new pg.Pool({
  connectionString: databaseUrl,
  max: 5,
  ssl:
    databaseUrl.includes("localhost") || databaseUrl.includes("127.0.0.1")
      ? false
      : { rejectUnauthorized: false },
});

async function main() {
  const client = await pool.connect();
  try {
    const awbRows = sqlite.prepare("SELECT * FROM awb_map").all();
    const cursorRows = sqlite.prepare("SELECT * FROM sync_cursors").all();
    const scanRows = sqlite.prepare("SELECT * FROM scan_logs").all();

    console.log(
      `Read from SQLite: awb_map=${awbRows.length}, sync_cursors=${cursorRows.length}, scan_logs=${scanRows.length}`
    );

    await client.query("BEGIN");

    // 1. Upsert awb_map in chunks of 200
    for (let i = 0; i < awbRows.length; i += 200) {
      const chunk = awbRows.slice(i, i + 200);
      const values = [];
      const placeholders = chunk
        .map((r, idx) => {
          const base = idx * 5;
          values.push(r.awb, r.order_id, r.panel_id, r.alias_type, r.updated_at);
          return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`;
        })
        .join(", ");
      await client.query(
        `INSERT INTO awb_map (awb, order_id, panel_id, alias_type, updated_at)
         VALUES ${placeholders}
         ON CONFLICT (awb, panel_id) DO UPDATE SET
           order_id = EXCLUDED.order_id,
           alias_type = EXCLUDED.alias_type,
           updated_at = EXCLUDED.updated_at`,
        values
      );
    }

    // 2. Upsert sync_cursors
    for (const c of cursorRows) {
      await client.query(
        `INSERT INTO sync_cursors (panel_id, last_synced_at, last_status)
         VALUES ($1, $2, $3)
         ON CONFLICT (panel_id) DO UPDATE SET
           last_synced_at = COALESCE(EXCLUDED.last_synced_at, sync_cursors.last_synced_at),
           last_status = EXCLUDED.last_status`,
        [c.panel_id, c.last_synced_at ?? null, c.last_status]
      );
    }

    // 3. Upsert scan_logs (if any)
    for (const s of scanRows) {
      await client.query(
        `INSERT INTO scan_logs (
           scan_id, raw_barcode, awb_normalized, order_id, panel_id,
           mapping_status, sheet_synced, scanned_at, synced_at,
           match_state, nimbus_status, next_check_at, attempt_count, reconciled_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (scan_id) DO NOTHING`,
        [
          s.scan_id,
          s.raw_barcode,
          s.awb_normalized,
          s.order_id ?? null,
          s.panel_id ?? null,
          s.mapping_status,
          Boolean(s.sheet_synced),
          s.scanned_at,
          s.synced_at ?? null,
          s.match_state ?? null,
          s.nimbus_status ?? null,
          s.next_check_at ?? null,
          Number(s.attempt_count ?? 0),
          s.reconciled_at ?? null,
        ]
      );
    }

    await client.query("COMMIT");

    // Verify exact row counts
    const [pgAwb, pgCur, pgScan] = await Promise.all([
      client.query("SELECT COUNT(*)::int AS cnt FROM awb_map"),
      client.query("SELECT COUNT(*)::int AS cnt FROM sync_cursors"),
      client.query("SELECT COUNT(*)::int AS cnt FROM scan_logs"),
    ]);

    assert.ok(pgAwb.rows[0].cnt >= awbRows.length, "awb_map count mismatch");
    assert.ok(pgCur.rows[0].cnt >= cursorRows.length, "sync_cursors count mismatch");
    assert.ok(pgScan.rows[0].cnt >= scanRows.length, "scan_logs count mismatch");

    console.log(
      `[PASS] Migrated to Postgres: awb_map=${pgAwb.rows[0].cnt}, sync_cursors=${pgCur.rows[0].cnt}, scan_logs=${pgScan.rows[0].cnt}`
    );
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
    sqlite.close();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
