import { NextRequest, NextResponse } from "next/server";
import { checkOptionalPasscode, handleCorsOptions, withCors } from "@/lib/apiSecurity";
import { deleteBatchByDateAsync } from "@/lib/db";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsOptions(req);
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ date: string }> }
) {
  try {
    const authErr = checkOptionalPasscode(req);
    if (authErr) return authErr;

    const { date } = await context.params;
    const cleanDate = String(date ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      return withCors(
        NextResponse.json(
          { ok: false, errorCode: "INVALID_INPUT", error: "Batch date must be YYYY-MM-DD." },
          { status: 400 }
        ),
        req
      );
    }

    const result = await deleteBatchByDateAsync(cleanDate);
    if (result.status === "not_found") {
      return withCors(
        NextResponse.json(
          { ok: false, errorCode: "NOT_FOUND", error: `No scans found for batch ${cleanDate}.` },
          { status: 404 }
        ),
        req
      );
    }

    if (result.status === "conflict") {
      const reasons: string[] = [];
      if (result.conflictCount > 0) reasons.push(`${result.conflictCount} conflict(s)`);
      if (result.unsettledCount > 0) reasons.push(`${result.unsettledCount} unsettled/pending row(s)`);
      return withCors(
        NextResponse.json(
          {
            ok: false,
            errorCode: "BATCH_NOT_CLEARABLE",
            error: `Cannot delete ${cleanDate}: batch has ${reasons.join(" and ")}. Only settled REPORT_READY batches with 0 conflicts can be cleared.`,
            conflict_count: result.conflictCount,
            unsettled_count: result.unsettledCount,
          },
          { status: 409 }
        ),
        req
      );
    }

    return withCors(
      NextResponse.json({
        ok: true,
        date: cleanDate,
        deletedCount: result.deletedCount,
      }),
      req
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to delete batch.";
    return withCors(
      NextResponse.json(
        { ok: false, errorCode: "DELETE_BATCH_ERROR", error: msg },
        { status: 500 }
      ),
      req
    );
  }
}
