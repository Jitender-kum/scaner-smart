import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { handleCorsOptions, withCors } from "@/lib/apiSecurity";
import { getBatchSummariesAsync, listSyncCursorsAsync } from "@/lib/db";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsOptions(req);
}

export async function GET(req: NextRequest) {
  try {
    const rawLimit = Number(req.nextUrl.searchParams.get("limit") ?? 30);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), 90) : 30;

    const [batches, cursors] = await Promise.all([
      getBatchSummariesAsync(limit),
      listSyncCursorsAsync(),
    ]);

    const panelBlockers = cursors
      .filter((c) => c.last_status === "FAILED")
      .map((c) => `${c.panel_id}: ${c.last_status}`);

    const payload = JSON.stringify({
      ok: true,
      panelBlockers,
      batches,
    });
    const etag = `W/"${crypto.createHash("sha1").update(payload).digest("hex").slice(0, 16)}"`;
    const ifNoneMatch = req.headers.get("if-none-match")?.trim();

    if (ifNoneMatch && ifNoneMatch === etag) {
      return withCors(
        new NextResponse(null, {
          status: 304,
          headers: {
            ETag: etag,
            "Cache-Control": "private, must-revalidate",
          },
        }),
        req
      );
    }

    return withCors(
      new NextResponse(payload, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          ETag: etag,
          "Cache-Control": "private, must-revalidate",
        },
      }),
      req
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to load batch reports.";
    return withCors(
      NextResponse.json(
        { ok: false, errorCode: "REPORTS_ERROR", error: msg },
        { status: 500 }
      ),
      req
    );
  }
}
