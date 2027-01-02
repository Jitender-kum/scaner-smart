import { NextRequest, NextResponse } from "next/server";
import { checkOptionalPasscode, handleCorsOptions, withCors } from "@/lib/apiSecurity";
import { getHealthStatsAsync } from "@/lib/db";
import {
  isSheetBatchWorkerRunning,
  pushMappedScansToSheet,
  startSheetBatchWorker,
  stopSheetBatchWorker,
} from "@/lib/sheetBatchWorker";
import { isValidSheetId } from "@/lib/sheetConfig";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsOptions(req);
}

export async function GET(req: NextRequest) {
  return withCors(
    NextResponse.json({
      ok: true,
      workerRunning: isSheetBatchWorkerRunning(),
      stats: await getHealthStatsAsync(),
    }),
    req
  );
}

export async function POST(req: NextRequest) {
  try {
    const authErr = checkOptionalPasscode(req);
    if (authErr) return authErr;

    const body = (await req.json().catch(() => ({}))) as {
      action?: "push" | "start-worker" | "stop-worker";
      sheetId?: string;
      tabName?: string;
      limit?: number;
      intervalMs?: number;
    };

    const action = body.action || "push";
    if (action === "start-worker") {
      const started = startSheetBatchWorker(body.intervalMs ?? 12_000);
      return withCors(
        NextResponse.json({
          ok: true,
          started,
          workerRunning: isSheetBatchWorkerRunning(),
        }),
        req
      );
    }

    if (action === "stop-worker") {
      const stopped = stopSheetBatchWorker();
      return withCors(
        NextResponse.json({
          ok: true,
          stopped,
          workerRunning: isSheetBatchWorkerRunning(),
        }),
        req
      );
    }

    const sheetId = String(body.sheetId ?? process.env.RTO_DEFAULT_SHEET_ID ?? "").trim();
    if (!sheetId || !isValidSheetId(sheetId)) {
      return withCors(
        NextResponse.json(
          {
            ok: false,
            errorCode: "INVALID_INPUT",
            error: "Valid sheetId is required (pass in body or set RTO_DEFAULT_SHEET_ID).",
          },
          { status: 400 }
        ),
        req
      );
    }

    const res = await pushMappedScansToSheet({
      sheetId,
      tabName: body.tabName,
      limit: body.limit,
    });

    return withCors(
      NextResponse.json(
        { ...res, stats: await getHealthStatsAsync() },
        { status: res.ok ? 200 : 502 }
      ),
      req
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Sheet push error.";
    return withCors(
      NextResponse.json(
        { ok: false, errorCode: "SHEET_PUSH_ERROR", error: msg },
        { status: 500 }
      ),
      req
    );
  }
}
