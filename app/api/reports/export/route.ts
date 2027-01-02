import { NextRequest, NextResponse } from "next/server";
import { handleCorsOptions, withCors } from "@/lib/apiSecurity";
import { listScanLogsForExportAsync } from "@/lib/db";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsOptions(req);
}

const ALLOWED_STATES = new Set([
  "CONFLICT_STATUS",
  "EXPIRED_UNMATCHED",
  "MATCHED_OK",
  "GRACE_WAIT",
]);

function csvCell(val: unknown): string {
  let s = val === null || val === undefined ? "" : String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    s = `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function GET(req: NextRequest) {
  try {
    const dateParam = req.nextUrl.searchParams.get("date")?.trim() || "";
    const stateParam = req.nextUrl.searchParams.get("state")?.trim().toUpperCase() || "";

    if (dateParam && !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      return withCors(
        NextResponse.json(
          { ok: false, errorCode: "INVALID_INPUT", error: "date must be YYYY-MM-DD." },
          { status: 400 }
        ),
        req
      );
    }
    if (stateParam && !ALLOWED_STATES.has(stateParam)) {
      return withCors(
        NextResponse.json(
          {
            ok: false,
            errorCode: "INVALID_INPUT",
            error: "state must be CONFLICT_STATUS, EXPIRED_UNMATCHED, MATCHED_OK, or GRACE_WAIT.",
          },
          { status: 400 }
        ),
        req
      );
    }

    const filtered = await listScanLogsForExportAsync({
      date: dateParam || undefined,
      state: stateParam || undefined,
    });

    const headers = [
      "scan_id",
      "awb_normalized",
      "raw_barcode",
      "order_id",
      "panel_id",
      "mapping_status",
      "match_state",
      "nimbus_status",
      "attempt_count",
      "sheet_synced",
      "scanned_at",
      "reconciled_at",
      "next_check_at",
      "synced_at",
    ];

    const lines = [headers.join(",")];
    for (const r of filtered) {
      lines.push(
        [
          r.scan_id,
          r.awb_normalized,
          r.raw_barcode,
          r.order_id,
          r.panel_id,
          r.mapping_status,
          r.match_state,
          r.nimbus_status,
          r.attempt_count,
          r.sheet_synced ? "true" : "false",
          r.scanned_at,
          r.reconciled_at,
          r.next_check_at,
          r.synced_at,
        ]
          .map(csvCell)
          .join(",")
      );
    }

    const suffix = dateParam || new Date().toISOString().slice(0, 10);
    const filename = stateParam
      ? `rto-report-${suffix}-${stateParam.toLowerCase()}.csv`
      : `rto-report-${suffix}.csv`;

    return withCors(
      new NextResponse(lines.join("\r\n") + "\r\n", {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
        },
      }),
      req
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "CSV export failed.";
    return withCors(
      NextResponse.json(
        { ok: false, errorCode: "EXPORT_ERROR", error: msg },
        { status: 500 }
      ),
      req
    );
  }
}
