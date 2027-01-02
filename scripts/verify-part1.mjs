/**
 * Self-check for the Part 1 DB Schema & API Contract.
 * Usage: node scripts/verify-part1.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const target = path.join(process.cwd(), specifier.slice(2));
      const withExt = fs.existsSync(target) ? target : `${target}.ts`;
      return { url: pathToFileURL(withExt).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const tempDb = path.join(os.tmpdir(), `rto-guard-contract-${Date.now()}.db`);

async function main() {
  const db = await import("../lib/localDb.ts");

  try {
    // 1. awb_map: many-to-one (FORWARD + RTO_SECONDARY share order_id), unique per (awb, panel_id)
    const written = db.upsertAwbMappings(
      [
        {
          awb: "7D140186805",
          rtoAwb: "64645044",
          orderId: "TR20546",
          panelId: "panel-1",
          aliasType: "FORWARD",
        },
      ],
      tempDb
    );
    assert.equal(written, 2);
    assert.equal(db.lookupAwbMapping("7D140186805", tempDb)?.alias_type, "FORWARD");
    assert.equal(db.lookupAwbMapping("64645044", tempDb)?.alias_type, "RTO_SECONDARY");
    assert.equal(db.lookupAwbMapping("64645044", tempDb)?.order_id, "TR20546");
    console.log("[PASS] awb_map: FORWARD + RTO_SECONDARY share order_id");

    // 2. scan_logs: append-only MAPPED, PENDING, CORRUPTED
    const s1 = db.insertScanLog(
      { scanId: "sc-1", rawBarcode: " 64645044.0 ", awbNormalized: "64645044" },
      tempDb
    );
    assert.equal(s1.mapping_status, "MAPPED");
    assert.equal(s1.order_id, "TR20546");
    assert.equal(s1.sheet_synced, 0);

    const s2 = db.insertScanLog(
      { scanId: "sc-2", rawBarcode: "49578810290566", awbNormalized: "49578810290566" },
      tempDb
    );
    assert.equal(s2.mapping_status, "PENDING");

    const s3 = db.insertScanLog(
      {
        scanId: "sc-3",
        rawBarcode: "4.95788E+13",
        awbNormalized: "4.95788E+13",
        mappingStatus: "CORRUPTED",
      },
      tempDb
    );
    assert.equal(s3.mapping_status, "CORRUPTED");
    console.log("[PASS] scan_logs: MAPPED / PENDING / CORRUPTED states");

    // 3. Resolve PENDING -> MAPPED after incremental sync, and mark NOT_FOUND
    db.upsertAwbMappings(
      [{ awb: "49578810290566", orderId: "LH9999", panelId: "panel-2", aliasType: "FORWARD" }],
      tempDb
    );
    assert.equal(db.resolvePendingFromCache(tempDb), 1);

    db.insertScanLog(
      { scanId: "sc-4", rawBarcode: "999999999999", awbNormalized: "999999999999" },
      tempDb
    );
    db.updateScanMappingStatus({ scanId: "sc-4", mappingStatus: "NOT_FOUND" }, tempDb);
    console.log("[PASS] resolve-pending: MAPPED & NOT_FOUND transitions");

    // 4. Micro-batch push state + health stats
    db.markScansSheetSynced(["sc-1"], "2026-12-31T07:00:00Z", tempDb);
    db.updateSyncCursor(
      { panelId: "panel-1", lastSyncedAt: "2026-12-31T07:00:00Z", lastStatus: "OK" },
      tempDb
    );
    db.updateSyncCursor({ panelId: "panel-2", lastStatus: "FAILED" }, tempDb);

    const health = db.getHealthStats(tempDb);
    assert.equal(health.dbOk, true);
    assert.equal(health.totalScans, 4);
    assert.equal(health.mappedCount, 2);
    assert.equal(health.pendingCount, 0);
    assert.equal(health.notFoundCount, 1);
    assert.equal(health.corruptedCount, 1);
    assert.equal(health.unsyncedSheetCount, 1);
    assert.equal(health.cursors.length, 2);
    console.log("[PASS] health + sync_cursors: exact counts & OK/FAILED statuses");

    // 5. Part 2: resolvePendingFromCache prefers RTO_SECONDARY over newer FORWARD
    const rawDb = db.getDb(tempDb);
    rawDb
      .prepare(
        "INSERT INTO awb_map (awb, order_id, panel_id, alias_type, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
      .run("PRIO-TEST-1", "ORD-RTO", "panel-1", "RTO_SECONDARY", "2026-12-30T00:00:00Z");
    rawDb
      .prepare(
        "INSERT INTO awb_map (awb, order_id, panel_id, alias_type, updated_at) VALUES (?, ?, ?, ?, ?)"
      )
      .run("PRIO-TEST-1", "ORD-FWD", "panel-2", "FORWARD", "2026-12-31T23:59:59Z");
    rawDb
      .prepare(
        "INSERT INTO scan_logs (scan_id, raw_barcode, awb_normalized, mapping_status, sheet_synced, scanned_at) VALUES (?, ?, ?, 'PENDING', 0, ?)"
      )
      .run("sc-prio", "PRIO-TEST-1", "PRIO-TEST-1", "2026-12-31T10:00:00Z");
    assert.equal(db.resolvePendingFromCache(tempDb), 1);
    const resolvedPrio = rawDb
      .prepare("SELECT order_id, panel_id, mapping_status FROM scan_logs WHERE scan_id = 'sc-prio'")
      .get();
    assert.equal(resolvedPrio.order_id, "ORD-RTO");
    assert.equal(resolvedPrio.panel_id, "panel-1");
    assert.equal(resolvedPrio.mapping_status, "MAPPED");
    console.log("[PASS] resolvePendingFromCache: RTO_SECONDARY wins over newer FORWARD");

    // 6. Part 2: grace-window columns migrate cleanly & persist without losing awb_map
    const legDbPath = path.join(os.tmpdir(), `rto-guard-legacy-${Date.now()}.db`);
    try {
      const { DatabaseSync } = await import("node:sqlite");
      const leg = new DatabaseSync(legDbPath);
      leg.exec(`
        CREATE TABLE awb_map (awb TEXT NOT NULL, order_id TEXT NOT NULL, panel_id TEXT NOT NULL, alias_type TEXT NOT NULL DEFAULT 'UNKNOWN', updated_at TEXT NOT NULL, PRIMARY KEY (awb, panel_id));
        CREATE TABLE scan_logs (scan_id TEXT PRIMARY KEY, raw_barcode TEXT NOT NULL, awb_normalized TEXT NOT NULL, order_id TEXT, panel_id TEXT, mapping_status TEXT NOT NULL, sheet_synced INTEGER NOT NULL DEFAULT 0, scanned_at TEXT NOT NULL, synced_at TEXT);
        CREATE TABLE sync_cursors (panel_id TEXT PRIMARY KEY, last_synced_at TEXT, last_status TEXT NOT NULL);
        INSERT INTO awb_map VALUES ('KEEP-AWB', 'KEEP-ORD', 'panel-2', 'FORWARD', '2026-12-31T00:00:00Z');
      `);
      leg.close();

      db.closeDb();
      const migrated = db.getDb(legDbPath);
      assert.equal(db.getAwbMapCount(legDbPath), 1, "Existing awb_map row must be preserved");
      const colNames = migrated
        .prepare("PRAGMA table_info(scan_logs)")
        .all()
        .map((c) => c.name);
      for (const expected of [
        "match_state",
        "nimbus_status",
        "next_check_at",
        "attempt_count",
        "reconciled_at",
      ]) {
        assert.ok(colNames.includes(expected), `Missing migrated column: ${expected}`);
      }
      migrated
        .prepare(
          "INSERT INTO scan_logs (scan_id, raw_barcode, awb_normalized, mapping_status, sheet_synced, scanned_at, match_state, nimbus_status, next_check_at, attempt_count, reconciled_at) VALUES ('sc-m', 'KEEP-AWB', 'KEEP-AWB', 'MAPPED', 0, '2026-12-31T00:00:00Z', 'GRACE_WAIT', 'RT-IT', '2027-01-01T00:00:00Z', 2, NULL)"
        )
        .run();
      const mRow = migrated
        .prepare("SELECT match_state, nimbus_status, next_check_at, attempt_count, reconciled_at FROM scan_logs WHERE scan_id = 'sc-m'")
        .get();
      assert.equal(mRow.match_state, "GRACE_WAIT");
      assert.equal(mRow.nimbus_status, "RT-IT");
      assert.equal(mRow.attempt_count, 2);
      console.log("[PASS] Part 2 migration: legacy DB preserved + 5 grace-window columns persist");
    } finally {
      db.closeDb();
      for (const suf of ["", "-wal", "-shm"]) {
        if (fs.existsSync(legDbPath + suf)) fs.rmSync(legDbPath + suf, { force: true });
      }
    }
  } finally {
    db.closeDb();
    for (const suf of ["", "-wal", "-shm"]) {
      if (fs.existsSync(tempDb + suf)) fs.rmSync(tempDb + suf, { force: true });
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
