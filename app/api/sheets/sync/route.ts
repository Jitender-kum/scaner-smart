import { NextRequest, NextResponse } from "next/server";
import { checkOptionalPasscode, handleCorsOptions, withCors } from "@/lib/apiSecurity";
import {
  appendSheetRows,
  ensureHeaderRow,
  ensureTabExists,
  getSpreadsheetMeta,
  readExistingSheetKeys,
  readSheetRows,
  SheetApiError,
} from "@/lib/googleSheetsServer";
import { isValidSheetId } from "@/lib/sheetConfig";
import { isTruncatedScientific, normalizeAwb } from "@/lib/storage";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsOptions(req);
}

interface SyncItemPayload {
  id: string;
  awb: string;
  scanDate: string;
  scanTime: string;
  status?: string;
}

interface SyncRequestBody {
  action?: "test" | "sync" | "fetch";
  sheetId?: string;
  tabName?: string;
  batchName?: string;
  startDate?: string; // YYYY-MM-DD (inclusive, 00:00:00 IST)
  endDate?: string;   // YYYY-MM-DD (inclusive, 23:59:59 IST)
  items?: SyncItemPayload[];
}

/**
 * Parses DD-MM-YYYY, DD/MM/YYYY, YYYY-MM-DD, or ISO timestamps into YYYY-MM-DD
 * (using Asia/Kolkata for UTC ISO strings so IST day boundaries match scans).
 */
function toIstDateKey(rawDate: string, fallbackIso = ""): string | null {
  const s = rawDate.trim();
  if (s) {
    const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(s);
    if (dmy) {
      return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    }
    const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
    if (ymd) {
      return `${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`;
    }
  }

  const candidate = s || fallbackIso.trim();
  if (!candidate) return null;
  const parsed = new Date(candidate);
  if (Number.isNaN(parsed.getTime())) return null;

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(parsed);
  return /^\d{4}-\d{2}-\d{2}$/.test(parts) ? parts : null;
}

function isValidIsoDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

export async function POST(req: NextRequest) {
  try {
    const authErr = checkOptionalPasscode(req);
    if (authErr) return authErr;

    const body = (await req.json().catch(() => null)) as SyncRequestBody | null;
    if (!body) {
      throw new SheetApiError("INVALID_INPUT", "Invalid JSON body.", 400);
    }

    const action = body.action || "sync";
    const sheetId = String(body.sheetId ?? "").trim();
    const tabName = String(body.tabName ?? "").trim();

    if (!isValidSheetId(sheetId)) {
      throw new SheetApiError(
        "INVALID_INPUT",
        "Invalid Google Sheet ID. Paste the full spreadsheet URL.",
        400
      );
    }

    if (!tabName || tabName.length > 80) {
      throw new SheetApiError(
        "INVALID_INPUT",
        "Tab Name must be between 1 and 80 characters.",
        400
      );
    }

    if (action === "fetch") {
      const startDate = String(body.startDate ?? "").trim();
      const endDate = String(body.endDate ?? "").trim();
      if (startDate && !isValidIsoDate(startDate)) {
        throw new SheetApiError(
          "INVALID_INPUT",
          "startDate must be YYYY-MM-DD.",
          400
        );
      }
      if (endDate && !isValidIsoDate(endDate)) {
        throw new SheetApiError(
          "INVALID_INPUT",
          "endDate must be YYYY-MM-DD.",
          400
        );
      }
      if (startDate && endDate && startDate > endDate) {
        throw new SheetApiError(
          "INVALID_INPUT",
          "startDate cannot be after endDate.",
          400
        );
      }

      const { rows } = await readSheetRows(sheetId, tabName);
      const seenAwbs = new Set<string>();
      const fetched: Array<{
        id: string;
        awb: string;
        scannedAt: string;
        scanDate: string;
        scanTime: string;
        dateFormatted: string;
        status: string;
        syncStatus: "SYNCED";
        syncedAt: string | null;
      }> = [];

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const awb = normalizeAwb(r.awb);
        if (!awb || isTruncatedScientific(awb) || seenAwbs.has(awb)) continue;

        if (startDate || endDate) {
          const rowDateKey = toIstDateKey(r.scanDate, r.syncedAt);
          if (!rowDateKey) continue;
          if (startDate && rowDateKey < startDate) continue;
          if (endDate && rowDateKey > endDate) continue;
        }

        seenAwbs.add(awb);
        fetched.push({
          id: r.clientItemId || `sheet-${awb}-${i}`,
          awb,
          scannedAt: r.syncedAt || "",
          scanDate: r.scanDate,
          scanTime: r.scanTime,
          dateFormatted: `${r.scanDate} ${r.scanTime}`.trim() || r.syncedAt || "Sheet",
          status: r.status || "RECEIVED",
          syncStatus: "SYNCED",
          syncedAt: r.syncedAt || null,
        });
      }

      return withCors(
        NextResponse.json({
          ok: true,
          count: fetched.length,
          totalInSheet: rows.length,
          startDate: startDate || null,
          endDate: endDate || null,
          items: fetched,
        }),
        req
      );
    }

    const meta = await getSpreadsheetMeta(sheetId);
    await ensureTabExists(sheetId, tabName, meta.tabs);
    const existing = await readExistingSheetKeys(sheetId, tabName);

    if (!existing.hasHeader) {
      await ensureHeaderRow(sheetId, tabName);
    }

    if (action === "test") {
      return withCors(
        NextResponse.json({
          ok: true,
          sheetTitle: meta.title,
          tabName,
          existingRowCount: existing.existingRowCount,
        }),
        req
      );
    }

    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) {
      return withCors(
        NextResponse.json({
          ok: true,
          syncedIds: [],
          duplicateAwbs: [],
          appendedCount: 0,
          existingRowCount: existing.existingRowCount,
          syncedAt: new Date().toISOString(),
        }),
        req
      );
    }

    if (items.length > 500) {
      throw new SheetApiError(
        "INVALID_INPUT",
        "Batch too large (max 500 items per request).",
        400
      );
    }

    const batchName = String(body.batchName ?? "").trim() || "RTO_Batch";
    const syncedAt = new Date().toISOString();

    const rowsToAppend: string[][] = [];
    const syncedIds: string[] = [];
    const duplicateAwbs: string[] = [];

    for (const item of items) {
      const id = String(item.id ?? "").trim();
      const awb = normalizeAwb(String(item.awb ?? ""));
      if (!awb || !id) continue;

      // Idempotency: if AWB or client item ID already exists in the sheet,
      // treat it as already synced so the client never gets stuck in PENDING.
      if (existing.awbSet.has(awb) || existing.idSet.has(id)) {
        syncedIds.push(id);
        duplicateAwbs.push(awb);
        continue;
      }

      existing.awbSet.add(awb);
      existing.idSet.add(id);
      syncedIds.push(id);
      rowsToAppend.push([
        awb,
        String(item.scanDate ?? "").trim(),
        String(item.scanTime ?? "").trim(),
        String(item.status ?? "RECEIVED").trim() || "RECEIVED",
        batchName,
        id,
        syncedAt,
      ]);
    }

    await appendSheetRows(sheetId, tabName, rowsToAppend);

    return withCors(
      NextResponse.json({
        ok: true,
        syncedIds,
        duplicateAwbs,
        appendedCount: rowsToAppend.length,
        existingRowCount: existing.existingRowCount + rowsToAppend.length,
        syncedAt,
      }),
      req
    );
  } catch (err) {
    if (err instanceof SheetApiError) {
      return withCors(
        NextResponse.json(
          { ok: false, errorCode: err.code, error: err.message },
          { status: err.status }
        ),
        req
      );
    }
    const message = err instanceof Error ? err.message : "Unexpected sync error.";
    return withCors(
      NextResponse.json(
        { ok: false, errorCode: "UPSTREAM_ERROR", error: message },
        { status: 500 }
      ),
      req
    );
  }
}
