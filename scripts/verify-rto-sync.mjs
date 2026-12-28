/**
 * Local end-to-end verification script for RTO Guard v2.
 *
 * Usage:
 *   node scripts/verify-rto-sync.mjs
 *   node scripts/verify-rto-sync.mjs --base-url http://127.0.0.1:3001 --sheet-id <SHEET_ID> --tab RTO_Scans
 *
 * Optional env vars:
 *   VERIFY_BASE_URL   - e.g. http://127.0.0.1:3001 (auto-probes 3001 then 3000)
 *   VERIFY_SHEET_ID   - Google Spreadsheet ID for live Sheet sync tests
 *   VERIFY_TAB_NAME   - Target tab name (default: RTO_Scans)
 *   VERIFY_PASSCODE   - Optional x-rto-passcode header value if RTO_SYNC_PASSCODE is enabled
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--") && argv[i + 1] && !argv[i + 1].startsWith("--")) {
      out[a.slice(2)] = argv[i + 1];
      i++;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const sheetId = args["sheet-id"] || process.env.VERIFY_SHEET_ID || "";
const tabName = args["tab"] || process.env.VERIFY_TAB_NAME || "RTO_Scans";
const passcode = args["passcode"] || process.env.VERIFY_PASSCODE || "";

const results = [];
const addedMockAwbs = [];

function record(check, status, detail) {
  results.push({ check, status, detail });
}

async function runCheck(name, fn) {
  try {
    const detail = await fn();
    record(name, "PASS", detail || "");
  } catch (err) {
    record(name, "FAIL", err instanceof Error ? err.message : String(err));
  }
}

async function findRtoGuardBaseUrl() {
  const explicit = args["base-url"] || process.env.VERIFY_BASE_URL;
  const candidates = explicit
    ? [explicit.replace(/\/$/, "")]
    : ["http://127.0.0.1:3001", "http://127.0.0.1:3000"];

  for (const base of candidates) {
    try {
      const res = await fetch(`${base}/api/sheets/sync`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(passcode ? { "x-rto-passcode": passcode } : {}),
        },
        body: JSON.stringify({ action: "test", sheetId: "bad", tabName: "" }),
      });
      // Expect our route handler JSON (400 INVALID_INPUT or 401 passcode error)
      const data = await res.json().catch(() => null);
      if (data && typeof data === "object" && "errorCode" in data) {
        return base;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function postSync(baseUrl, body, extraHeaders = {}) {
  const res = await fetch(`${baseUrl}/api/sheets/sync`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(passcode ? { "x-rto-passcode": passcode } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function main() {
  // 1. Unit / logic checks directly against lib/storage.ts & lib/sheetConfig.ts
  const storage = await import("../lib/storage.ts");
  const sheetConfig = await import("../lib/sheetConfig.ts");

  await runCheck("normalizeAwb: trim, quotes, .0, uppercase", () => {
    assert.equal(storage.normalizeAwb("  '49578810290566.0'  "), "49578810290566");
    assert.equal(storage.normalizeAwb('"sf123456.00"'), "SF123456");
    assert.equal(storage.normalizeAwb("  7d140186805 "), "7D140186805");
    assert.equal(storage.normalizeAwb("null"), "");
    return "whitespace/quotes/.0/case OK";
  });

  await runCheck("normalizeAwb: exact vs truncated scientific notation", () => {
    assert.equal(storage.isTruncatedScientific("4.95788E+13"), true);
    assert.equal(storage.normalizeAwb("4.95788E+13"), "4.95788E+13");
    assert.equal(storage.isTruncatedScientific("1.234567E+6"), false);
    assert.equal(storage.normalizeAwb("1.234567E+6"), "1234567");
    return "truncated flagged; exact expanded";
  });

  await runCheck("validateAwb: rejects garbage/short/truncated barcodes", () => {
    assert.equal(storage.validateAwb("49578810290566").valid, true);
    assert.equal(storage.validateAwb("ab").valid, false);
    assert.equal(storage.validateAwb("").valid, false);
    assert.equal(storage.validateAwb("4.95788E+13").valid, false);
    assert.equal(storage.validateAwb("https://example.com").valid, false);
    return "all invalid cases rejected";
  });

  await runCheck("sheetConfig: URL parsing & link detection", () => {
    const id = sheetConfig.parseSheetIdFromUrl(
      "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0"
    );
    assert.equal(id, "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
    assert.equal(sheetConfig.isValidSheetId("bad"), false);
    return "URL extraction + validation OK";
  });

  await runCheck("reconcile.ts: AWB_COLUMN_KEYWORDS excludes 'order id'", () => {
    const src = fs.readFileSync(path.join(ROOT, "lib/reconcile.ts"), "utf8");
    const m = /export const AWB_COLUMN_KEYWORDS\s*=\s*\[([\s\S]*?)\];/.exec(src);
    assert.ok(m, "AWB_COLUMN_KEYWORDS array not found");
    assert.ok(!m[1].toLowerCase().includes('"order id"'), '"order id" still in AWB_COLUMN_KEYWORDS');
    assert.ok(src.includes("isTruncatedScientific"), "truncated sci-notation guard missing");
    return '"order id" excluded; sci-notation guard present';
  });

  await runCheck("storage.ts: exportScansToExcel is non-destructive", () => {
    const src = fs.readFileSync(path.join(ROOT, "lib/storage.ts"), "utf8");
    const fnMatch = /export function exportScansToExcel[\s\S]*?\n\}/.exec(src);
    assert.ok(fnMatch, "exportScansToExcel not found");
    assert.ok(
      !fnMatch[0].includes("clearScannedItems"),
      "exportScansToExcel must NOT call clearScannedItems"
    );
    return "does not clear localStorage";
  });

  // 2. Live API verification
  const baseUrl = await findRtoGuardBaseUrl();
  if (!baseUrl) {
    record(
      "API server reachability",
      "FAIL",
      "Could not reach RTO Guard /api/sheets/sync on 3001 or 3000"
    );
  } else {
    record("API server reachability", "PASS", `Detected at ${baseUrl}`);

    await runCheck("API error mapping: invalid sheetId -> 400", async () => {
      const { status, data } = await postSync(baseUrl, {
        action: "test",
        sheetId: "invalid-short-id",
        tabName: "RTO_Scans",
      });
      assert.equal(status, 400, `Expected 400, got ${status}: ${JSON.stringify(data)}`);
      assert.equal(data.errorCode, "INVALID_INPUT");
      return `status=400 errorCode=${data.errorCode}`;
    });

    await runCheck("API error mapping: empty tabName -> 400", async () => {
      const { status, data } = await postSync(baseUrl, {
        action: "test",
        sheetId: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
        tabName: "",
      });
      assert.equal(status, 400, `Expected 400, got ${status}: ${JSON.stringify(data)}`);
      assert.equal(data.errorCode, "INVALID_INPUT");
      return `status=400 errorCode=${data.errorCode}`;
    });

    if (!sheetId) {
      record(
        "Live Google Sheet test & idempotent sync",
        "SKIP",
        "Pass --sheet-id <ID> (or VERIFY_SHEET_ID env) to run live Sheet write tests"
      );
    } else {
      await runCheck("API live test: action='test'", async () => {
        const { status, data } = await postSync(baseUrl, {
          action: "test",
          sheetId,
          tabName,
        });
        assert.equal(status, 200, `Expected 200, got ${status}: ${JSON.stringify(data)}`);
        assert.equal(data.ok, true);
        return `title="${data.sheetTitle}" tab="${data.tabName}" rows=${data.existingRowCount}`;
      });

      const ts = Date.now();
      const mockItems = [1, 2, 3].map((n) => ({
        id: `verify-${ts}-${n}`,
        awb: `TESTRTO-${ts}-${n}`,
        scanDate: "28-12-2026",
        scanTime: "13:35:00",
        status: "RECEIVED",
      }));

      await runCheck("API live sync: append 3 mock TESTRTO AWBs", async () => {
        const { status, data } = await postSync(baseUrl, {
          action: "sync",
          sheetId,
          tabName,
          batchName: `VERIFY_${ts}`,
          items: mockItems,
        });
        assert.equal(status, 200, `Expected 200, got ${status}: ${JSON.stringify(data)}`);
        assert.equal(data.ok, true);
        assert.equal(data.appendedCount, 3);
        assert.equal(data.syncedIds.length, 3);
        addedMockAwbs.push(...mockItems.map((m) => m.awb));
        return `appended=${data.appendedCount} syncedIds=${data.syncedIds.length}`;
      });

      await runCheck("API idempotency: re-send same AWBs with new client IDs", async () => {
        const retryItems = mockItems.map((m, idx) => ({
          ...m,
          id: `verify-retry-${ts}-${idx + 1}`,
        }));
        const { status, data } = await postSync(baseUrl, {
          action: "sync",
          sheetId,
          tabName,
          batchName: `VERIFY_RETRY_${ts}`,
          items: retryItems,
        });
        assert.equal(status, 200, `Expected 200, got ${status}: ${JSON.stringify(data)}`);
        assert.equal(data.ok, true);
        assert.equal(data.appendedCount, 0, `Expected 0 appended, got ${data.appendedCount}`);
        assert.equal(data.duplicateAwbs.length, 3);
        assert.equal(data.syncedIds.length, 3);
        return `appended=0 duplicateAwbs=3 syncedIds=3`;
      });
    }
  }

  // 3. Summary table
  console.log("\n================ RTO GUARD V2 VERIFICATION ================");
  for (const r of results) {
    console.log(`  [${r.status.padEnd(4)}] ${r.check}${r.detail ? ` — ${r.detail}` : ""}`);
  }
  const fails = results.filter((r) => r.status === "FAIL").length;
  const passes = results.filter((r) => r.status === "PASS").length;
  const skips = results.filter((r) => r.status === "SKIP").length;
  console.log("-----------------------------------------------------------");
  console.log(`  PASS: ${passes} | FAIL: ${fails} | SKIP: ${skips}`);
  if (addedMockAwbs.length > 0) {
    console.log(`  Mock rows added to Sheet tab "${tabName}" (delete manually):`);
    for (const awb of addedMockAwbs) console.log(`    - ${awb}`);
  }
  console.log("===========================================================\n");

  // 4. Manual browser verification fallback (Playwright not installed)
  console.log("Manual Browser Verification (Playwright not installed):");
  console.log("  1. Open the app, click top-right Settings gear, link your Sheet & tap Test & Link Sheet.");
  console.log("  2. Tap 'Start New Batch', add 2-3 mock AWBs (e.g. TESTRTO-1, TESTRTO-2).");
  console.log("  3. Wait 10 seconds — confirm badges stay PENDING (no background auto-push).");
  console.log("  4. Tap 'Push to Sheet' -> confirm modal -> confirm badges flip to SYNCED & localStorage is NOT cleared.");
  console.log("  5. Tap 'Download Excel' -> confirm filename prompt appears & local scans remain intact.");

  if (fails > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
