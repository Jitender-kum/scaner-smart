import { apiHeaders, apiUrl } from "@/lib/apiClient";
import { SheetConfig } from "@/lib/sheetConfig";
import { ScannedItem, updateItemsSyncStatus } from "@/lib/storage";

export const SYNC_CHUNK_SIZE = 100;
export const AUTO_SYNC_DEBOUNCE_MS = 5000;
export const AUTO_SYNC_ITEM_THRESHOLD = 10;

export interface TestConnectionResponse {
  ok: boolean;
  sheetTitle?: string;
  tabName?: string;
  existingRowCount?: number;
  errorCode?: string;
  error?: string;
}

export interface SyncBatchResult {
  ok: boolean;
  appendedCount: number;
  duplicateCount: number;
  syncedAt: string | null;
  error?: string;
  errorCode?: string;
  items: ScannedItem[];
  skippedInFlight?: boolean;
}

// Client-side mutex preventing overlapping sync requests during burst scans
let inFlight = false;

export async function testSheetConnection(
  config: Pick<SheetConfig, "sheetId" | "tabName">
): Promise<TestConnectionResponse> {
  try {
    const res = await fetch(apiUrl("/api/sheets/sync"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        action: "test",
        sheetId: config.sheetId,
        tabName: config.tabName,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as TestConnectionResponse;
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        errorCode: data.errorCode || "UPSTREAM_ERROR",
        error: data.error || `Connection failed (${res.status}).`,
      };
    }
    return data;
  } catch (err) {
    return {
      ok: false,
      errorCode: "NETWORK",
      error: err instanceof Error ? err.message : "Network error (offline?).",
    };
  }
}

export interface FetchSheetScansResult {
  ok: boolean;
  count: number;
  totalInSheet: number;
  startDate: string | null;
  endDate: string | null;
  items: ScannedItem[];
  error?: string;
  errorCode?: string;
}

export async function fetchSheetScans(params: {
  config: Pick<SheetConfig, "sheetId" | "tabName">;
  startDate?: string;
  endDate?: string;
}): Promise<FetchSheetScansResult> {
  const { config, startDate = "", endDate = "" } = params;
  try {
    const res = await fetch(apiUrl("/api/sheets/sync"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        action: "fetch",
        sheetId: config.sheetId,
        tabName: config.tabName,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<FetchSheetScansResult>;
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        count: 0,
        totalInSheet: 0,
        startDate: startDate || null,
        endDate: endDate || null,
        items: [],
        errorCode: data.errorCode || "UPSTREAM_ERROR",
        error: data.error || `Failed to fetch scans (${res.status}).`,
      };
    }
    return {
      ok: true,
      count: data.count ?? 0,
      totalInSheet: data.totalInSheet ?? 0,
      startDate: data.startDate ?? null,
      endDate: data.endDate ?? null,
      items: Array.isArray(data.items) ? data.items : [],
    };
  } catch (err) {
    return {
      ok: false,
      count: 0,
      totalInSheet: 0,
      startDate: startDate || null,
      endDate: endDate || null,
      items: [],
      errorCode: "NETWORK",
      error: err instanceof Error ? err.message : "Network error (offline?).",
    };
  }
}

export function isPart1CacheEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_PART1_CACHE === "true";
}

/**
 * Fire-and-forget Part 1 backend ingest hook (only active when
 * NEXT_PUBLIC_ENABLE_PART1_CACHE=true). Never blocks camera scanning.
 */
export async function ingestScanToLocalCache(item: {
  id: string;
  awb: string;
  scannedAt?: string;
}): Promise<void> {
  if (!isPart1CacheEnabled()) return;
  try {
    await fetch(apiUrl("/api/scans/ingest"), {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        scan_id: item.id,
        raw_barcode: item.awb,
        scanned_at: item.scannedAt,
      }),
    });
  } catch {
    // Non-blocking: localStorage remains the primary capture buffer
  }
}

export async function syncPendingItems(params: {
  config: SheetConfig;
  batchName: string;
  items: ScannedItem[];
  includeFailed?: boolean;
}): Promise<SyncBatchResult> {
  const { config, batchName, items, includeFailed = true } = params;

  if (inFlight) {
    return {
      ok: true,
      appendedCount: 0,
      duplicateCount: 0,
      syncedAt: null,
      items,
      skippedInFlight: true,
    };
  }

  const targets = items.filter((item) => {
    if (item.syncStatus === "PENDING" || item.syncStatus === "LOCAL") {
      return true;
    }
    if (includeFailed && item.syncStatus === "FAILED") {
      return true;
    }
    return false;
  });

  if (targets.length === 0) {
    return {
      ok: true,
      appendedCount: 0,
      duplicateCount: 0,
      syncedAt: config.lastSyncedAt,
      items,
    };
  }

  inFlight = true;
  let totalAppended = 0;
  let totalDuplicates = 0;
  let lastSyncedAt: string | null = config.lastSyncedAt;
  let latestItems = items;

  try {
    for (let i = 0; i < targets.length; i += SYNC_CHUNK_SIZE) {
      const chunk = targets.slice(i, i + SYNC_CHUNK_SIZE);
      const chunkIds = new Set(chunk.map((c) => c.id));

      const res = await fetch(apiUrl("/api/sheets/sync"), {
        method: "POST",
        headers: apiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          action: "sync",
          sheetId: config.sheetId,
          tabName: config.tabName,
          batchName,
          items: chunk.map((c) => ({
            id: c.id,
            awb: c.awb,
            scanDate: c.scanDate,
            scanTime: c.scanTime,
            status: c.status,
          })),
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        syncedIds?: string[];
        duplicateAwbs?: string[];
        appendedCount?: number;
        syncedAt?: string;
        errorCode?: string;
        error?: string;
      };

      if (!res.ok || !data.ok) {
        const msg = data.error || `Sync failed (${res.status}).`;
        latestItems = updateItemsSyncStatus({
          failedIds: chunkIds,
          errorMessage: msg,
          incrementAttemptIds: chunkIds,
        });
        return {
          ok: false,
          appendedCount: totalAppended,
          duplicateCount: totalDuplicates,
          syncedAt: lastSyncedAt,
          error: msg,
          errorCode: data.errorCode || "UPSTREAM_ERROR",
          items: latestItems,
        };
      }

      const syncedIds = new Set(data.syncedIds || []);
      const duplicateAwbs = new Set(data.duplicateAwbs || []);
      lastSyncedAt = data.syncedAt || new Date().toISOString();
      totalAppended += data.appendedCount ?? 0;
      totalDuplicates += duplicateAwbs.size;

      // Mark both newly appended and already-present AWBs as SYNCED
      latestItems = updateItemsSyncStatus({
        syncedIds,
        duplicateAwbs,
        syncedAt: lastSyncedAt,
        incrementAttemptIds: chunkIds,
      });
    }

    return {
      ok: true,
      appendedCount: totalAppended,
      duplicateCount: totalDuplicates,
      syncedAt: lastSyncedAt,
      items: latestItems,
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Network error while syncing (offline?).";
    const allIds = new Set(targets.map((t) => t.id));
    latestItems = updateItemsSyncStatus({
      failedIds: allIds,
      errorMessage: msg,
      incrementAttemptIds: allIds,
    });
    return {
      ok: false,
      appendedCount: totalAppended,
      duplicateCount: totalDuplicates,
      syncedAt: lastSyncedAt,
      error: msg,
      errorCode: "NETWORK",
      items: latestItems,
    };
  } finally {
    inFlight = false;
  }
}
