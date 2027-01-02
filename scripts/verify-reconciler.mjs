/**
 * Self-check for Slice A: lib/reconciler.ts
 * Usage: node scripts/verify-reconciler.mjs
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

const tempDb = path.join(os.tmpdir(), `rto-guard-reconcile-${Date.now()}.db`);

async function main() {
  const db = await import("../lib/localDb.ts");
  const { runReconcileBatch, BACKOFF_FIRST_MS, BACKOFF_LATER_MS } = await import(
    "../lib/reconciler.ts"
  );

  try {
    const now = new Date("2026-12-31T12:00:00Z");
    const oldScanIso = "2026-12-28T10:00:00Z"; // > 48h old
    const freshScanIso = "2026-12-31T11:00:00Z"; // < 48h old (must be skipped)

    // 1. Fresh scan skipped; old conflict -> CONFLICT_STATUS
    db.insertScanLog(
      { scanId: "r-fresh", rawBarcode: "FRESH-AWB", awbNormalized: "FRESH-AWB", scannedAt: freshScanIso },
      tempDb
    );

    const rawDb = db.getDb(tempDb);
    rawDb
      .prepare("INSERT INTO awb_map VALUES ('CONF-1', 'ORD-A', 'panel-1', 'FORWARD', '2026-12-30T00:00:00Z')")
      .run();
    rawDb
      .prepare("INSERT INTO awb_map VALUES ('CONF-1', 'ORD-B', 'panel-2', 'RTO_SECONDARY', '2026-12-31T00:00:00Z')")
      .run();
    db.insertScanLog(
      { scanId: "r-conf", rawBarcode: "CONF-1", awbNormalized: "CONF-1", scannedAt: oldScanIso },
      tempDb
    );

    // 2. Terminal fallback status -> MATCHED_OK
    db.insertScanLog(
      { scanId: "r-term", rawBarcode: "TERM-1", awbNormalized: "TERM-1", scannedAt: oldScanIso },
      tempDb
    );

    // 3. Miss -> GRACE_WAIT (+6h), then (+24h), then EXPIRED_UNMATCHED at attempt 4
    db.insertScanLog(
      { scanId: "r-miss", rawBarcode: "MISS-1", awbNormalized: "MISS-1", scannedAt: oldScanIso },
      tempDb
    );

    const res1 = await runReconcileBatch({
      dbPath: tempDb,
      now,
      panels: [{ id: "panel-2", apiKey: "k", apiSecret: "s" }],
      lookupFn: async (_panels, awb) => {
        if (awb === "TERM-1") {
          return { awb: "TERM-1", orderId: "ORD-T", panelId: "panel-2", status: "RTO_DELIVERED" };
        }
        return null;
      },
    });
    assert.equal(res1.checked, 3, "Fresh scan (<48h) must be skipped");
    assert.equal(res1.conflictStatus, 1);
    assert.equal(res1.matchedOk, 1);
    assert.equal(res1.graceWait, 1);

    const miss1 = rawDb.prepare("SELECT * FROM scan_logs WHERE scan_id = 'r-miss'").get();
    assert.equal(miss1.attempt_count, 1);
    assert.equal(miss1.next_check_at, new Date(now.getTime() + BACKOFF_FIRST_MS).toISOString());
    console.log("[PASS] 48h gate, cross-panel CONFLICT_STATUS, terminal MATCHED_OK, +6h GRACE_WAIT");

    // Second pass at +6h -> +24h backoff
    const t2 = new Date(now.getTime() + BACKOFF_FIRST_MS);
    const res2 = await runReconcileBatch({
      dbPath: tempDb,
      now: t2,
      panels: [{ id: "panel-2", apiKey: "k", apiSecret: "s" }],
      lookupFn: async () => null,
    });
    assert.equal(res2.checked, 1);
    assert.equal(res2.graceWait, 1);
    const miss2 = rawDb.prepare("SELECT * FROM scan_logs WHERE scan_id = 'r-miss'").get();
    assert.equal(miss2.attempt_count, 2);
    assert.equal(miss2.next_check_at, new Date(t2.getTime() + BACKOFF_LATER_MS).toISOString());

    // Attempts 3 & 4 -> EXPIRED_UNMATCHED
    const t3 = new Date(t2.getTime() + BACKOFF_LATER_MS);
    await runReconcileBatch({ dbPath: tempDb, now: t3, panels: [{ id: "panel-2", apiKey: "k", apiSecret: "s" }], lookupFn: async () => null });
    const t4 = new Date(t3.getTime() + BACKOFF_LATER_MS);
    const res4 = await runReconcileBatch({ dbPath: tempDb, now: t4, panels: [{ id: "panel-2", apiKey: "k", apiSecret: "s" }], lookupFn: async () => null });
    assert.equal(res4.expiredUnmatched, 1);
    console.log("[PASS] 6h -> 24h backoff & max attempt EXPIRED_UNMATCHED");

    // 4. Regression: force:true on fresh scan with blank/unsettled response stays GRACE_WAIT & preserves nimbus_status
    db.insertScanLog(
      { scanId: "r-force-fresh", rawBarcode: "FORCE-AWB", awbNormalized: "FORCE-AWB", scannedAt: freshScanIso },
      tempDb
    );
    rawDb
      .prepare("UPDATE scan_logs SET nimbus_status = 'RT-IT' WHERE scan_id = 'r-force-fresh'")
      .run();
    const resForce = await runReconcileBatch({
      dbPath: tempDb,
      now,
      force: true,
      panels: [{ id: "panel-2", apiKey: "k", apiSecret: "s" }],
      lookupFn: async () => ({
        awb: "FORCE-AWB",
        orderId: "ORD-FRESH",
        panelId: "panel-2",
        status: "",
      }),
    });
    assert.equal(resForce.matchedOk, 0, "Blank/unsettled status under force:true must NOT mark MATCHED_OK");
    assert.equal(resForce.graceWait, 1);
    assert.equal(resForce.stillPending, 1);
    const freshAfter = rawDb.prepare("SELECT * FROM scan_logs WHERE scan_id = 'r-force-fresh'").get();
    assert.equal(freshAfter.match_state, "GRACE_WAIT");
    assert.equal(freshAfter.reconciled_at, null);
    assert.equal(freshAfter.nimbus_status, "RT-IT", "Must not overwrite non-empty nimbus_status with blank");
    console.log("[PASS] force:true unsettled/blank stays GRACE_WAIT & preserves nimbus_status");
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
