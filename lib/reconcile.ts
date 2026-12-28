import * as XLSX from "xlsx";
import {
  formatDateDDMMYYYY,
  isTruncatedScientific,
  normalizeAwb,
  ScannedItem,
} from "@/lib/storage";

export interface ParsedSpreadsheet {
  fileName: string;
  headers: string[];
  rows: Record<string, unknown>[];
}

export interface DisputeRecord {
  awb: string;
  orderId: string;
  courierStatus: string;
  row: Record<string, unknown>;
}

export interface MatchedRecord {
  awb: string;
  orderId: string;
  courierStatus: string;
  scannedAt: string;
}

export interface ReconciliationResult {
  courierTotal: number;
  matched: MatchedRecord[];
  dispute: DisputeRecord[];
  extra: ScannedItem[];
  truncatedSciCount: number;
}

// Note: "order id" intentionally excluded to prevent mis-mapping Order ID as AWB
export const AWB_COLUMN_KEYWORDS = [
  "awb number",
  "waybill no",
  "waybill",
  "awb",
  "tracking number",
  "tracking",
  "airway",
  "cn no",
  "docket",
  "barcode",
];

export const ORDER_ID_KEYWORDS = [
  "order id",
  "order_id",
  "order no",
  "order number",
  "orderid",
  "reference no",
  "reference",
];

export const STATUS_KEYWORDS = [
  "rto status",
  "shipment status",
  "current status",
  "status",
];

/**
 * Exact case-insensitive header match first, then substring match.
 */
export function detectColumn(
  headers: string[],
  keywords: string[],
  fallback = ""
): string {
  const normalized = headers.map((h) => ({ orig: h, low: h.toLowerCase().trim() }));
  for (const kw of keywords) {
    const exact = normalized.find((h) => h.low === kw);
    if (exact) return exact.orig;
  }
  for (const kw of keywords) {
    const match = normalized.find((h) => h.low.includes(kw));
    if (match) return match.orig;
  }
  return fallback;
}

/**
 * Checks whether a column contains Excel-corrupted scientific notation AWBs (e.g. 4.95788E+13).
 */
export function countTruncatedSciInColumn(
  rows: Record<string, unknown>[],
  col: string
): number {
  if (!col) return 0;
  let count = 0;
  for (let i = 0; i < rows.length; i++) {
    const raw = String(rows[i][col] ?? "").trim();
    if (raw && isTruncatedScientific(raw)) count += 1;
  }
  return count;
}

export async function parseSpreadsheetFile(
  file: File
): Promise<ParsedSpreadsheet> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: "array" });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error("No sheets found in uploaded file.");
  }

  const worksheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(worksheet, {
    defval: "",
  });

  if (rows.length === 0) {
    throw new Error("The uploaded file is empty.");
  }

  return {
    fileName: file.name,
    headers: Object.keys(rows[0]),
    rows,
  };
}

export function extractScannedItemsFromSheet(
  parsed: ParsedSpreadsheet
): ScannedItem[] {
  const awbCol = detectColumn(
    parsed.headers,
    AWB_COLUMN_KEYWORDS,
    parsed.headers[0] || ""
  );
  const dateCol = detectColumn(parsed.headers, ["scan date", "date"], "");
  const timeCol = detectColumn(parsed.headers, ["scan time", "time"], "");

  const items: ScannedItem[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < parsed.rows.length; i++) {
    const row = parsed.rows[i];
    const awb = normalizeAwb(String(row[awbCol] ?? ""));
    if (!awb || seen.has(awb) || isTruncatedScientific(awb)) continue;
    seen.add(awb);

    const scanDate = dateCol ? String(row[dateCol] ?? "").trim() : "";
    const scanTime = timeCol ? String(row[timeCol] ?? "").trim() : "";

    items.push({
      id: `${awb}-${i}`,
      awb,
      scannedAt: "",
      scanDate,
      scanTime,
      dateFormatted: `${scanDate} ${scanTime}`.trim() || "Imported",
      status: "RECEIVED",
      syncStatus: "LOCAL",
      syncedAt: null,
      syncError: null,
      syncAttempts: 0,
    });
  }

  return items;
}

/**
 * High-performance O(N + M) reconciliation using Set/Map lookups.
 */
export function reconcileAwbs(params: {
  scannedItems: ScannedItem[];
  courierRows: Record<string, unknown>[];
  awbCol: string;
  orderIdCol?: string;
  statusCol?: string;
}): ReconciliationResult {
  const { scannedItems, courierRows, awbCol, orderIdCol = "", statusCol = "" } =
    params;

  const scannedSet = new Set<string>();
  const scannedLookup = new Map<string, ScannedItem>();

  for (let i = 0; i < scannedItems.length; i++) {
    const item = scannedItems[i];
    const awb = normalizeAwb(item.awb);
    if (!awb || scannedSet.has(awb) || isTruncatedScientific(awb)) continue;
    scannedSet.add(awb);
    scannedLookup.set(awb, { ...item, awb });
  }

  const courierSet = new Set<string>();
  const matched: MatchedRecord[] = [];
  const dispute: DisputeRecord[] = [];
  let truncatedSciCount = 0;

  for (let i = 0; i < courierRows.length; i++) {
    const row = courierRows[i];
    const awb = normalizeAwb(String(row[awbCol] ?? ""));
    if (!awb) continue;
    if (isTruncatedScientific(awb)) {
      truncatedSciCount += 1;
      continue;
    }
    if (courierSet.has(awb)) continue;
    courierSet.add(awb);

    const orderId = orderIdCol ? String(row[orderIdCol] ?? "").trim() : "";
    const courierStatus = statusCol ? String(row[statusCol] ?? "").trim() : "";

    if (scannedSet.has(awb)) {
      const scan = scannedLookup.get(awb);
      matched.push({
        awb,
        orderId,
        courierStatus,
        scannedAt: scan?.dateFormatted || "Scanned",
      });
    } else {
      dispute.push({ awb, orderId, courierStatus, row });
    }
  }

  const extra: ScannedItem[] = [];
  for (const [awb, scan] of scannedLookup.entries()) {
    if (!courierSet.has(awb)) {
      extra.push(scan);
    }
  }

  return {
    courierTotal: courierSet.size,
    matched,
    dispute,
    extra,
    truncatedSciCount,
  };
}

function serializeRowInfo(row: Record<string, unknown>): string {
  return Object.entries(row)
    .filter(([, val]) => String(val ?? "").trim() !== "")
    .map(([key, val]) => `${key}: ${String(val).trim()}`)
    .join(" | ");
}

export function exportDisputeReport(
  disputeItems: DisputeRecord[],
  options: { orderIdCol?: string; statusCol?: string; format?: "xlsx" | "csv" } = {}
): void {
  const { orderIdCol = "", statusCol = "", format = "xlsx" } = options;
  const checkedDate = formatDateDDMMYYYY(new Date());

  const rows = disputeItems.map((d, idx) => ({
    "#": idx + 1,
    "AWB Number": d.awb,
    ...(orderIdCol ? { "Order ID": d.orderId } : {}),
    ...(statusCol ? { "Courier Status": d.courierStatus } : {}),
    "Courier Sheet Row Info": serializeRowInfo(d.row),
    "Dispute Reason":
      "Marked RTO by Courier - Not Physically Received in Warehouse",
    "Checked Date": checkedDate,
  }));

  const ws = XLSX.utils.json_to_sheet(
    rows.length
      ? rows
      : [
          {
            "AWB Number": "NONE",
            "Dispute Reason": "All courier RTO packets were physically received",
            "Checked Date": checkedDate,
          },
        ]
  );
  ws["!cols"] = [
    { wch: 6 },
    { wch: 24 },
    ...(orderIdCol ? [{ wch: 18 }] : []),
    ...(statusCol ? [{ wch: 18 }] : []),
    { wch: 48 },
    { wch: 52 },
    { wch: 22 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "RTO_Disputes");

  const today = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `rto-dispute-report-${today}.${format}`, {
    bookType: format,
  });
}
