import {
  appendSheetRows,
  ensureHeaderRow,
  ensureTabExists,
  getSpreadsheetMeta,
  readExistingSheetKeys,
} from "@/lib/googleSheetsServer";
import { listUnsyncedMappedScansAsync, markScansSheetSyncedAsync } from "@/lib/db";
import { normalizeAwb } from "@/lib/storage";

let workerTimer: ReturnType<typeof setInterval> | null = null;
let pushInFlight = false;

export interface PushMappedResult {
  ok: boolean;
  appendedCount: number;
  duplicateCount: number;
  skippedInFlight?: boolean;
  syncedAt?: string;
  error?: string;
}

export async function pushMappedScansToSheet(params?: {
  sheetId?: string;
  tabName?: string;
  limit?: number;
  dbPath?: string;
}): Promise<PushMappedResult> {
  if (pushInFlight) {
    return { ok: true, appendedCount: 0, duplicateCount: 0, skippedInFlight: true };
  }

  const sheetId = (params?.sheetId || process.env.RTO_DEFAULT_SHEET_ID || "").trim();
  const tabName = (params?.tabName || process.env.RTO_DEFAULT_SHEET_TAB || "RTO_Scans").trim();
  const limit = Math.min(Math.max(params?.limit ?? 100, 1), 250);

  if (!sheetId) {
    return {
      ok: false,
      appendedCount: 0,
      duplicateCount: 0,
      error: "Missing sheetId (pass in body or set RTO_DEFAULT_SHEET_ID in .env.local).",
    };
  }

  const pending = await listUnsyncedMappedScansAsync(limit, params?.dbPath);
  if (pending.length === 0) {
    return { ok: true, appendedCount: 0, duplicateCount: 0, syncedAt: new Date().toISOString() };
  }

  pushInFlight = true;
  try {
    const meta = await getSpreadsheetMeta(sheetId);
    await ensureTabExists(sheetId, tabName, meta.tabs);
    const existing = await readExistingSheetKeys(sheetId, tabName);
    if (!existing.hasHeader) {
      await ensureHeaderRow(sheetId, tabName);
    }

    const syncedAt = new Date().toISOString();
    const rowsToAppend: string[][] = [];
    const syncedIds: string[] = [];
    let duplicateCount = 0;

    for (const row of pending) {
      const awb = normalizeAwb(row.awb_normalized);
      if (existing.awbSet.has(awb) || existing.idSet.has(row.scan_id)) {
        syncedIds.push(row.scan_id);
        duplicateCount += 1;
        continue;
      }
      existing.awbSet.add(awb);
      existing.idSet.add(row.scan_id);
      syncedIds.push(row.scan_id);

      const dt = new Date(row.scanned_at);
      const scanDate = Number.isNaN(dt.getTime())
        ? row.scanned_at.slice(0, 10)
        : dt.toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" }).replace(/\//g, "-");
      const scanTime = Number.isNaN(dt.getTime())
        ? ""
        : dt.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour12: false });

      rowsToAppend.push([
        awb,
        scanDate,
        scanTime,
        "MAPPED",
        row.order_id ? `${row.order_id} (${row.panel_id || ""})` : row.panel_id || "",
        row.scan_id,
        syncedAt,
      ]);
    }

    await appendSheetRows(sheetId, tabName, rowsToAppend);
    await markScansSheetSyncedAsync(syncedIds, syncedAt, params?.dbPath);

    return { ok: true, appendedCount: rowsToAppend.length, duplicateCount, syncedAt };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Micro-batch Sheet push failed.";
    return { ok: false, appendedCount: 0, duplicateCount: 0, error: msg };
  } finally {
    pushInFlight = false;
  }
}

export function startSheetBatchWorker(intervalMs = 12_000): boolean {
  if (workerTimer) return false;
  const safeMs = Math.min(Math.max(intervalMs, 10_000), 15_000);
  workerTimer = setInterval(() => {
    void pushMappedScansToSheet();
  }, safeMs);
  return true;
}

export function stopSheetBatchWorker(): boolean {
  if (!workerTimer) return false;
  clearInterval(workerTimer);
  workerTimer = null;
  return true;
}

export function isSheetBatchWorkerRunning(): boolean {
  return workerTimer !== null;
}
