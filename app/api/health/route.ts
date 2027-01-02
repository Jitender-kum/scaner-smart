import { NextRequest, NextResponse } from "next/server";
import { handleCorsOptions, withCors } from "@/lib/apiSecurity";
import { getHealthStatsAsync } from "@/lib/db";
import { isSheetBatchWorkerRunning } from "@/lib/sheetBatchWorker";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsOptions(req);
}

export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get("lite") === "1") {
    return withCors(NextResponse.json({ ok: true }), req);
  }
  try {
    const stats = await getHealthStatsAsync();
    return withCors(
      NextResponse.json({
        ok: true,
        db: "connected",
        workerRunning: isSheetBatchWorkerRunning(),
        pendingCount: stats.pendingCount,
        mappedCount: stats.mappedCount,
        notFoundCount: stats.notFoundCount,
        corruptedCount: stats.corruptedCount,
        unsyncedSheetCount: stats.unsyncedSheetCount,
        awbMapCount: stats.awbMapCount,
        totalScans: stats.totalScans,
        cursors: stats.cursors,
      }),
      req
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "DB health check failed.";
    return withCors(
      NextResponse.json({ ok: false, db: "error", error: msg }, { status: 500 }),
      req
    );
  }
}
