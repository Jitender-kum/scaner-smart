import { NextRequest, NextResponse } from "next/server";
import { checkOptionalPasscode, handleCorsOptions, withCors } from "@/lib/apiSecurity";
import { runReconcileBatch } from "@/lib/reconciler";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsOptions(req);
}

export async function POST(req: NextRequest) {
  try {
    const authErr = checkOptionalPasscode(req);
    if (authErr) return authErr;

    const body = (await req.json().catch(() => ({}))) as {
      limit?: number;
      force?: boolean;
    };

    const rawLimit = Number(body.limit ?? 25);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.floor(rawLimit), 1), 50)
      : 25;
    const force = body.force === true;

    const result = await runReconcileBatch({ limit, force });
    return withCors(NextResponse.json(result), req);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Reconcile run failed.";
    return withCors(
      NextResponse.json(
        { ok: false, errorCode: "RECONCILE_ERROR", error: msg },
        { status: 500 }
      ),
      req
    );
  }
}
