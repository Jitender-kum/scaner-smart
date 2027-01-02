import {
  getAllMappingsForAwbAsync,
  listEligibleScansForReconcileAsync,
  updateReconcileRowAsync,
  upsertAwbMappingsAsync,
} from "@/lib/db";
import { lookupNimbusByAwb, type NimbusPanelConfig, parseNimbusPanels } from "@/lib/nimbusClient";
import { isTruncatedScientific, normalizeAwb } from "@/lib/storage";

export const GRACE_WINDOW_MS = 48 * 60 * 60 * 1000;
export const BACKOFF_FIRST_MS = 6 * 60 * 60 * 1000;
export const BACKOFF_LATER_MS = 24 * 60 * 60 * 1000;
export const MAX_RECONCILE_ATTEMPTS = 4;

const TERMINAL_STATUSES = new Set([
  "RTO_DELIVERED",
  "DELIVERED",
  "RTO_LOST",
  "DAMAGED",
  "RT-DL",
  "DL",
]);

export function isTerminalStatus(rawStatus: string | null | undefined): boolean {
  const s = String(rawStatus ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "_");
  return TERMINAL_STATUSES.has(s);
}

export interface ReconcilePanelError {
  panel_id: string;
  error: string;
}

export interface ReconcileRunResult {
  ok: boolean;
  checked: number;
  matchedOk: number;
  graceWait: number;
  stillPending: number;
  conflictStatus: number;
  expiredUnmatched: number;
  panelErrors: ReconcilePanelError[];
}

export interface ReconcileRunOptions {
  limit?: number;
  force?: boolean;
  now?: Date;
  dbPath?: string;
  panels?: NimbusPanelConfig[];
  lookupFn?: (
    panels: NimbusPanelConfig[],
    awb: string
  ) => Promise<{
    awb: string;
    rtoAwb?: string | null;
    orderId: string;
    panelId: string;
    aliasType?: "FORWARD" | "RTO_SECONDARY" | "UNKNOWN";
    status?: string | null;
  } | null>;
}

/**
 * Bounded micro-batch 48h reconciler:
 * - Eligible: scanned_at <= now - 48h (unless force), match_state != 'MATCHED_OK',
 *   and (next_check_at IS NULL OR next_check_at <= now).
 * - Cache-first lookup in awb_map with cross-panel order_id conflict detection.
 * - Single-AWB Nimbus fallback with per-panel error isolation.
 * - Terminal statuses -> MATCHED_OK; misses/delays -> GRACE_WAIT (6h -> 24h) -> EXPIRED_UNMATCHED.
 */
export async function runReconcileBatch(
  options: ReconcileRunOptions = {}
): Promise<ReconcileRunResult> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const cutoffIso = new Date(now.getTime() - GRACE_WINDOW_MS).toISOString();
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 25), 1), 50);
  const dbPath = options.dbPath;
  const panels = options.panels ?? parseNimbusPanels();
  const panelErrors: ReconcilePanelError[] = [];

  const eligible = await listEligibleScansForReconcileAsync({
    force: options.force,
    cutoffIso,
    nowIso,
    limit,
    dbPath,
  });

  let matchedOk = 0;
  let graceWait = 0;
  let conflictStatus = 0;
  let expiredUnmatched = 0;

  for (const scan of eligible) {
    const awb = normalizeAwb(scan.awb_normalized);
    if (!awb || isTruncatedScientific(awb)) continue;

    // 1. Cache-first lookup + cross-panel order_id conflict detection
    let mappings = await getAllMappingsForAwbAsync(awb, dbPath);
    let distinctOrderIds = new Set(mappings.map((m) => m.order_id));

    if (distinctOrderIds.size > 1) {
      await updateReconcileRowAsync(
        {
          scanId: scan.scan_id,
          matchState: "CONFLICT_STATUS",
          nimbusStatus: "CROSS_PANEL_ORDER_CONFLICT",
          nextCheckAt: null,
          attemptCount: (scan.attempt_count ?? 0) + 1,
          reconciledAt: nowIso,
        },
        dbPath
      );
      conflictStatus += 1;
      continue;
    }

    // 2. Single-AWB Nimbus fallback with per-panel failure isolation
    let nimbusStatus: string | null = null;
    if (mappings.length === 0 && panels.length > 0) {
      if (options.lookupFn) {
        try {
          const hit = await options.lookupFn(panels, awb);
          if (hit) {
            nimbusStatus = hit.status ?? null;
            await upsertAwbMappingsAsync([hit], dbPath);
            mappings = await getAllMappingsForAwbAsync(awb, dbPath);
            distinctOrderIds = new Set(mappings.map((m) => m.order_id));
          }
        } catch (err) {
          panelErrors.push({
            panel_id: "fallback",
            error: err instanceof Error ? err.message : "Fallback error",
          });
        }
      } else {
        for (const panel of panels) {
          try {
            const hit = await lookupNimbusByAwb([panel], awb);
            if (hit) {
              nimbusStatus = hit.status ?? null;
              await upsertAwbMappingsAsync([hit], dbPath);
              mappings = await getAllMappingsForAwbAsync(awb, dbPath);
              distinctOrderIds = new Set(mappings.map((m) => m.order_id));
              break;
            }
          } catch (err) {
            panelErrors.push({
              panel_id: panel.id,
              error: err instanceof Error ? err.message : "Panel lookup failed",
            });
          }
        }
      }

      if (distinctOrderIds.size > 1) {
        await updateReconcileRowAsync(
          {
            scanId: scan.scan_id,
            matchState: "CONFLICT_STATUS",
            nimbusStatus: "CROSS_PANEL_ORDER_CONFLICT",
            nextCheckAt: null,
            attemptCount: (scan.attempt_count ?? 0) + 1,
            reconciledAt: nowIso,
          },
          dbPath
        );
        conflictStatus += 1;
        continue;
      }
    }

    const nextAttempts = (scan.attempt_count ?? 0) + 1;
    const winner = mappings[0] ?? null;

    // 3. Terminal status settles immediately as MATCHED_OK
    if (winner && isTerminalStatus(nimbusStatus)) {
      await updateReconcileRowAsync(
        {
          scanId: scan.scan_id,
          matchState: "MATCHED_OK",
          nimbusStatus,
          nextCheckAt: null,
          attemptCount: nextAttempts,
          reconciledAt: nowIso,
          orderId: winner.order_id,
          panelId: winner.panel_id,
          mappingStatus: "MAPPED",
        },
        dbPath
      );
      matchedOk += 1;
      continue;
    }

    // 4. Max attempts reached -> EXPIRED_UNMATCHED
    if (nextAttempts >= MAX_RECONCILE_ATTEMPTS) {
      await updateReconcileRowAsync(
        {
          scanId: scan.scan_id,
          matchState: "EXPIRED_UNMATCHED",
          nimbusStatus,
          nextCheckAt: null,
          attemptCount: nextAttempts,
          reconciledAt: nowIso,
          orderId: winner?.order_id ?? null,
          panelId: winner?.panel_id ?? null,
          mappingStatus: winner ? "MAPPED" : "NOT_FOUND",
        },
        dbPath
      );
      expiredUnmatched += 1;
      continue;
    }

    // 5. Non-terminal or delayed -> GRACE_WAIT with 6h -> 24h backoff
    const backoffMs = nextAttempts === 1 ? BACKOFF_FIRST_MS : BACKOFF_LATER_MS;
    const nextCheckAt = new Date(now.getTime() + backoffMs).toISOString();
    await updateReconcileRowAsync(
      {
        scanId: scan.scan_id,
        matchState: "GRACE_WAIT",
        nimbusStatus,
        nextCheckAt,
        attemptCount: nextAttempts,
        reconciledAt: null,
        orderId: winner?.order_id ?? null,
        panelId: winner?.panel_id ?? null,
        mappingStatus: winner ? "MAPPED" : "PENDING",
      },
      dbPath
    );
    graceWait += 1;
  }

  return {
    ok: true,
    checked: eligible.length,
    matchedOk,
    graceWait,
    stillPending: graceWait,
    conflictStatus,
    expiredUnmatched,
    panelErrors,
  };
}
