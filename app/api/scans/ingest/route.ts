import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { checkOptionalPasscode, handleCorsOptions, withCors } from "@/lib/apiSecurity";
import { getHealthStatsAsync, insertScanLogAsync } from "@/lib/db";
import { validateAwb } from "@/lib/storage";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsOptions(req);
}

export async function GET(req: NextRequest) {
  return withCors(
    NextResponse.json({
      ok: true,
      stats: await getHealthStatsAsync(),
    }),
    req
  );
}

export async function POST(req: NextRequest) {
  try {
    const authErr = checkOptionalPasscode(req);
    if (authErr) return authErr;

    const body = (await req.json().catch(() => null)) as {
      scan_id?: string;
      scanId?: string;
      raw_barcode?: string;
      rawBarcode?: string;
      awb?: string;
      scanned_at?: string;
      scannedAt?: string;
    } | null;

    const rawBarcode = String(
      body?.raw_barcode ?? body?.rawBarcode ?? body?.awb ?? ""
    ).trim();

    if (!rawBarcode) {
      return withCors(
        NextResponse.json(
          { ok: false, errorCode: "INVALID_INPUT", error: "raw_barcode (or awb) is required." },
          { status: 400 }
        ),
        req
      );
    }

    const scanId = String(body?.scan_id ?? body?.scanId ?? "").trim() || crypto.randomUUID();
    const scannedAt = String(body?.scanned_at ?? body?.scannedAt ?? "").trim() || new Date().toISOString();
    const check = validateAwb(rawBarcode);

    const row = await insertScanLogAsync({
      scanId,
      rawBarcode,
      awbNormalized: check.awb || rawBarcode.toUpperCase(),
      mappingStatus: check.valid ? "PENDING" : "CORRUPTED",
      scannedAt,
    });

    return withCors(
      NextResponse.json({
        ok: true,
        scan_id: row.scan_id,
        raw_barcode: row.raw_barcode,
        awb_normalized: row.awb_normalized,
        order_id: row.order_id,
        panel_id: row.panel_id,
        mapping_status: row.mapping_status,
        sheet_synced: Boolean(row.sheet_synced),
        scanned_at: row.scanned_at,
        synced_at: row.synced_at,
        ...(check.valid ? {} : { warning: check.reason }),
      }),
      req
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Scan ingest error.";
    return withCors(
      NextResponse.json(
        { ok: false, errorCode: "INGEST_ERROR", error: msg },
        { status: 500 }
      ),
      req
    );
  }
}
