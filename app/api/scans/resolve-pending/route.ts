import { NextRequest, NextResponse } from "next/server";
import { checkOptionalPasscode, handleCorsOptions, withCors } from "@/lib/apiSecurity";
import {
  listPendingScansAsync,
  lookupAwbMappingAsync,
  updateScanMappingStatusAsync,
  upsertAwbMappingsAsync,
} from "@/lib/db";
import { lookupNimbusByAwb, parseNimbusPanels } from "@/lib/nimbusClient";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsOptions(req);
}

export async function POST(req: NextRequest) {
  try {
    const authErr = checkOptionalPasscode(req);
    if (authErr) return authErr;

    const body = (await req.json().catch(() => ({}))) as {
      awb?: string;
      limit?: number;
    };

    const panels = parseNimbusPanels();
    if (panels.length === 0) {
      return withCors(
        NextResponse.json(
          {
            ok: false,
            errorCode: "MISSING_NIMBUS_CONFIG",
            error: "Set NIMBUS_PANELS_JSON in .env.local to run single-AWB fallback.",
          },
          { status: 400 }
        ),
        req
      );
    }

    const limit = Math.min(Math.max(Number(body.limit ?? 10), 1), 25);
    const pending = await listPendingScansAsync(limit, body.awb);

    let mappedCount = 0;
    let notFoundCount = 0;
    const results: Array<{
      scan_id: string;
      awb_normalized: string;
      mapping_status: "MAPPED" | "NOT_FOUND";
      order_id: string | null;
      panel_id: string | null;
    }> = [];

    for (const scan of pending) {
      let hit = await lookupAwbMappingAsync(scan.awb_normalized);
      if (!hit) {
        const fetched = await lookupNimbusByAwb(panels, scan.awb_normalized);
        if (fetched) {
          await upsertAwbMappingsAsync([fetched]);
          hit = await lookupAwbMappingAsync(scan.awb_normalized);
        }
      }

      if (hit) {
        await updateScanMappingStatusAsync({
          scanId: scan.scan_id,
          mappingStatus: "MAPPED",
          orderId: hit.order_id,
          panelId: hit.panel_id,
        });
        mappedCount += 1;
        results.push({
          scan_id: scan.scan_id,
          awb_normalized: scan.awb_normalized,
          mapping_status: "MAPPED",
          order_id: hit.order_id,
          panel_id: hit.panel_id,
        });
      } else {
        await updateScanMappingStatusAsync({
          scanId: scan.scan_id,
          mappingStatus: "NOT_FOUND",
        });
        notFoundCount += 1;
        results.push({
          scan_id: scan.scan_id,
          awb_normalized: scan.awb_normalized,
          mapping_status: "NOT_FOUND",
          order_id: null,
          panel_id: null,
        });
      }
    }

    return withCors(
      NextResponse.json({
        ok: true,
        checked: pending.length,
        mapped: mappedCount,
        notFound: notFoundCount,
        results,
      }),
      req
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Resolve-pending error.";
    return withCors(
      NextResponse.json(
        { ok: false, errorCode: "RESOLVE_PENDING_ERROR", error: msg },
        { status: 500 }
      ),
      req
    );
  }
}
