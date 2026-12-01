import * as XLSX from "xlsx";

export const SCANNED_ITEMS_KEY = "rto_scanned_items";
export const ACTIVE_BATCH_KEY = "rto_active_batch_name";

export interface ScannedItem {
  id: string;
  awb: string;
  scannedAt: string;
  scanDate: string; // DD-MM-YYYY
  scanTime: string; // HH:mm:ss
  dateFormatted: string; // DD-MM-YYYY HH:mm:ss
  status: string; // "RECEIVED"
}

function createItemId(awb: string, scannedAt: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${awb}-${scannedAt}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeAwb(raw: string): string {
  return raw
    .trim()
    .replace(/^['"\s]+|['"\s]+$/g, "")
    .toUpperCase();
}

export function formatDateDDMMYYYY(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const dd = pad(date.getDate());
  const mm = pad(date.getMonth() + 1);
  const yyyy = date.getFullYear();
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${dd}-${mm}-${yyyy} ${hh}:${min}:${ss}`;
}

export function getScanDateAndTime(date: Date): {
  scanDate: string;
  scanTime: string;
  dateFormatted: string;
} {
  const dateFormatted = formatDateDDMMYYYY(date);
  const [scanDate, scanTime] = dateFormatted.split(" ");
  return { scanDate, scanTime, dateFormatted };
}

export function generateDefaultBatchName(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const dd = pad(date.getDate());
  const mm = pad(date.getMonth() + 1);
  const yyyy = date.getFullYear();
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  return `RTO_Batch_${dd}${mm}${yyyy}_${hh}${min}`;
}

export function sanitizeBatchFilename(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[<>:"/\\|?*\s]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || generateDefaultBatchName();
}

export function getActiveBatchName(): string {
  if (typeof window === "undefined") return generateDefaultBatchName();
  try {
    const existing = window.localStorage.getItem(ACTIVE_BATCH_KEY);
    if (existing && existing.trim()) return existing.trim();
    const fresh = generateDefaultBatchName();
    window.localStorage.setItem(ACTIVE_BATCH_KEY, fresh);
    return fresh;
  } catch {
    return generateDefaultBatchName();
  }
}

export function saveActiveBatchName(name: string): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(ACTIVE_BATCH_KEY, name);
}

export function formatTimeOnly(isoString: string): string {
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return isoString;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function isSameLocalDay(isoString: string, refDate = new Date()): boolean {
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return false;
  return (
    d.getFullYear() === refDate.getFullYear() &&
    d.getMonth() === refDate.getMonth() &&
    d.getDate() === refDate.getDate()
  );
}

function hydrateItem(raw: Partial<ScannedItem>): ScannedItem | null {
  const awb = normalizeAwb(String(raw.awb ?? ""));
  if (!awb) return null;

  const scannedAt = raw.scannedAt || new Date().toISOString();
  const id = raw.id || `${awb}-${scannedAt}`;
  const fallback = getScanDateAndTime(new Date(scannedAt));
  const scanDate = raw.scanDate || fallback.scanDate;
  const scanTime = raw.scanTime || fallback.scanTime;
  const dateFormatted = raw.dateFormatted || `${scanDate} ${scanTime}`;
  const status = raw.status || "RECEIVED";

  return { id, awb, scannedAt, scanDate, scanTime, dateFormatted, status };
}

export function getScannedItems(): ScannedItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SCANNED_ITEMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => hydrateItem(entry as Partial<ScannedItem>))
      .filter((entry): entry is ScannedItem => entry !== null);
  } catch {
    return [];
  }
}

export function saveScannedItems(items: ScannedItem[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(SCANNED_ITEMS_KEY, JSON.stringify(items));
}

export function findDuplicateAwb(
  awb: string,
  items = getScannedItems()
): ScannedItem | undefined {
  const normalized = normalizeAwb(awb);
  return items.find((item) => normalizeAwb(item.awb) === normalized);
}

export function addScannedItem(
  rawAwb: string
):
  | { status: "added"; item: ScannedItem; items: ScannedItem[] }
  | { status: "duplicate"; existing: ScannedItem; items: ScannedItem[] } {
  const awb = normalizeAwb(rawAwb);
  const current = getScannedItems();
  const existing = findDuplicateAwb(awb, current);

  if (existing) {
    return { status: "duplicate", existing, items: current };
  }

  const now = new Date();
  const scannedAt = now.toISOString();
  const { scanDate, scanTime, dateFormatted } = getScanDateAndTime(now);
  const newItem: ScannedItem = {
    id: createItemId(awb, scannedAt),
    awb,
    scannedAt,
    scanDate,
    scanTime,
    dateFormatted,
    status: "RECEIVED",
  };

  const updated = [newItem, ...current];
  saveScannedItems(updated);
  return { status: "added", item: newItem, items: updated };
}

export function deleteScannedItem(
  awbToDelete: string,
  itemId?: string
): ScannedItem[] {
  const targetAwb = normalizeAwb(awbToDelete);
  const current = getScannedItems();
  const updated = current.filter((item) => {
    if (itemId && item.id === itemId) return false;
    return normalizeAwb(item.awb) !== targetAwb;
  });
  saveScannedItems(updated);
  return updated;
}

export function clearScannedItems(): void {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(SCANNED_ITEMS_KEY);
}

const IMPORT_AWB_KEYWORDS = [
  "awb",
  "waybill",
  "tracking",
  "airway",
  "cn no",
  "docket",
  "barcode",
];

function detectHeader(headers: string[], keywords: string[], fallback = ""): string {
  for (const kw of keywords) {
    const match = headers.find((h) => h.toLowerCase().includes(kw));
    if (match) return match;
  }
  return fallback;
}

export async function importScansFromExcel(file: File): Promise<{
  added: number;
  skippedDuplicates: number;
  items: ScannedItem[];
}> {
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
    throw new Error("The uploaded Excel/CSV file is empty.");
  }

  const headers = Object.keys(rows[0]);
  const awbCol = detectHeader(headers, IMPORT_AWB_KEYWORDS, headers[0] || "");
  const dateCol = detectHeader(headers, ["scan date", "date"], "");
  const timeCol = detectHeader(headers, ["scan time", "time"], "");
  const statusCol = detectHeader(headers, ["status"], "");

  const current = getScannedItems();
  const existingSet = new Set(current.map((i) => normalizeAwb(i.awb)));
  const now = new Date();
  const fallback = getScanDateAndTime(now);

  const imported: ScannedItem[] = [];
  let skippedDuplicates = 0;

  for (const row of rows) {
    const awb = normalizeAwb(String(row[awbCol] ?? ""));
    if (!awb) continue;

    if (existingSet.has(awb)) {
      skippedDuplicates += 1;
      continue;
    }

    existingSet.add(awb);
    const scanDate =
      (dateCol && String(row[dateCol] ?? "").trim()) || fallback.scanDate;
    const scanTime =
      (timeCol && String(row[timeCol] ?? "").trim()) || fallback.scanTime;
    const status =
      (statusCol && String(row[statusCol] ?? "").trim()) || "RECEIVED";

    const importedAt = now.toISOString();
    imported.push({
      id: createItemId(awb, importedAt),
      awb,
      scannedAt: importedAt,
      scanDate,
      scanTime,
      dateFormatted: `${scanDate} ${scanTime}`,
      status,
    });
  }

  const updated = [...imported, ...current];
  saveScannedItems(updated);

  return {
    added: imported.length,
    skippedDuplicates,
    items: updated,
  };
}

export function exportScansToExcel(
  items: ScannedItem[],
  batchName?: string
): boolean {
  if (items.length === 0) return false;

  const rows = items.map((item, idx) => ({
    "#": idx + 1,
    "AWB Number": item.awb,
    "Scan Date": item.scanDate,
    "Scan Time": item.scanTime,
    Status: item.status || "RECEIVED",
  }));

  const worksheet = XLSX.utils.json_to_sheet(rows);
  worksheet["!cols"] = [
    { wch: 6 },
    { wch: 24 },
    { wch: 15 },
    { wch: 13 },
    { wch: 14 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "RTO_Scans");

  const safeBatch = sanitizeBatchFilename(batchName || getActiveBatchName());
  XLSX.writeFile(workbook, `${safeBatch}_scans.xlsx`);

  // Clear localStorage session only after XLSX.writeFile succeeds without throwing
  clearScannedItems();
  return true;
}
