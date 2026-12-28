import * as XLSX from "xlsx";

export const SCANNED_ITEMS_KEY = "rto_scanned_items";
export const ACTIVE_BATCH_KEY = "rto_active_batch_name";

export type SyncStatus = "LOCAL" | "PENDING" | "SYNCED" | "FAILED";

export interface ScannedItem {
  id: string;
  awb: string;
  scannedAt: string;
  scanDate: string; // DD-MM-YYYY
  scanTime: string; // HH:mm:ss
  dateFormatted: string; // DD-MM-YYYY HH:mm:ss
  status: string; // "RECEIVED"
  syncStatus: SyncStatus;
  syncedAt?: string | null;
  syncError?: string | null;
  syncAttempts?: number;
}

const SCI_RE = /^[+-]?(\d+(?:\.\d+)?)E[+-]?(\d+)$/i;

function createItemId(awb: string, scannedAt: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${awb}-${scannedAt}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Returns true if the string is scientific notation that likely lost integer
 * precision when exported/saved by Excel (e.g. "4.95788E+13").
 */
export function isTruncatedScientific(raw: string): boolean {
  const s = raw.trim().toUpperCase();
  const m = SCI_RE.exec(s);
  if (!m) return false;
  const mantissa = m[1];
  const exp = Number.parseInt(m[2], 10);
  if (!Number.isFinite(exp) || exp < 6) return false;
  const sigDigits = mantissa.replace(".", "").replace(/^0+/, "").length;
  return sigDigits <= exp;
}

function expandExactScientific(s: string): string | null {
  const m = /^(\d+)(?:\.(\d+))?E\+?(\d+)$/i.exec(s);
  if (!m) return null;
  const intPart = m[1];
  const fracPart = m[2] ?? "";
  const exp = Number.parseInt(m[3], 10);
  if (!Number.isFinite(exp) || exp < 0 || exp > 30) return null;
  const digits = intPart + fracPart;
  if (exp >= fracPart.length) {
    return digits + "0".repeat(exp - fracPart.length);
  }
  return null;
}

/**
 * Hardened AWB normalization:
 * - Trim whitespace & strip wrapping quotes/backticks
 * - Uppercase
 * - Strip trailing .0 / .00... from numeric Excel cells
 * - Expand exact scientific notation (without losing precision)
 * - Preserve truncated scientific notation as-is so callers can flag/warn
 */
export function normalizeAwb(raw: string): string {
  let s = String(raw ?? "")
    .trim()
    .replace(/^['"`\s]+|['"`\s]+$/g, "")
    .toUpperCase();

  if (!s || s === "NAN" || s === "NONE" || s === "NULL") return "";

  // Strip trailing .0 or .00...
  s = s.replace(/\.0+$/, "");

  if (SCI_RE.test(s) && !isTruncatedScientific(s)) {
    const expanded = expandExactScientific(s);
    if (expanded) return expanded;
  }

  return s;
}

export function validateAwb(raw: string): {
  valid: boolean;
  awb: string;
  reason?: string;
} {
  const awb = normalizeAwb(raw);
  if (!awb) {
    return { valid: false, awb: "", reason: "AWB is empty." };
  }
  if (isTruncatedScientific(awb)) {
    return {
      valid: false,
      awb,
      reason: `Corrupted scientific notation (${awb}). Re-export raw text without Excel.`,
    };
  }
  if (awb.length < 5) {
    return { valid: false, awb, reason: `AWB too short (${awb}).` };
  }
  if (/https?:\/\/|\s|[\u0000-\u001F\u007F]/i.test(awb)) {
    return { valid: false, awb, reason: "Invalid characters or URL in barcode." };
  }
  return { valid: true, awb };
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

function normalizeSyncStatus(raw: unknown): SyncStatus {
  if (raw === "PENDING" || raw === "SYNCED" || raw === "FAILED" || raw === "LOCAL") {
    return raw;
  }
  return "LOCAL";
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
  const syncStatus = normalizeSyncStatus(raw.syncStatus);
  const syncedAt = raw.syncedAt ?? null;
  const syncError = raw.syncError ?? null;
  const syncAttempts = typeof raw.syncAttempts === "number" ? raw.syncAttempts : 0;

  return {
    id,
    awb,
    scannedAt,
    scanDate,
    scanTime,
    dateFormatted,
    status,
    syncStatus,
    syncedAt,
    syncError,
    syncAttempts,
  };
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
  rawAwb: string,
  initialSyncStatus: SyncStatus = "LOCAL"
):
  | { status: "added"; item: ScannedItem; items: ScannedItem[] }
  | { status: "duplicate"; existing: ScannedItem; items: ScannedItem[] }
  | { status: "invalid"; reason: string; items: ScannedItem[] } {
  const check = validateAwb(rawAwb);
  const current = getScannedItems();

  if (!check.valid) {
    return { status: "invalid", reason: check.reason || "Invalid AWB.", items: current };
  }

  const existing = findDuplicateAwb(check.awb, current);
  if (existing) {
    return { status: "duplicate", existing, items: current };
  }

  const now = new Date();
  const scannedAt = now.toISOString();
  const { scanDate, scanTime, dateFormatted } = getScanDateAndTime(now);
  const newItem: ScannedItem = {
    id: createItemId(check.awb, scannedAt),
    awb: check.awb,
    scannedAt,
    scanDate,
    scanTime,
    dateFormatted,
    status: "RECEIVED",
    syncStatus: initialSyncStatus,
    syncedAt: null,
    syncError: null,
    syncAttempts: 0,
  };

  const updated = [newItem, ...current];
  saveScannedItems(updated);
  return { status: "added", item: newItem, items: updated };
}

export function updateItemsSyncStatus(
  updates: {
    syncedIds?: Set<string>;
    duplicateAwbs?: Set<string>;
    failedIds?: Set<string>;
    pendingIds?: Set<string>;
    syncedAt?: string;
    errorMessage?: string | null;
    incrementAttemptIds?: Set<string>;
  }
): ScannedItem[] {
  const {
    syncedIds,
    duplicateAwbs,
    failedIds,
    pendingIds,
    syncedAt = new Date().toISOString(),
    errorMessage = null,
    incrementAttemptIds,
  } = updates;

  const current = getScannedItems();
  const updated = current.map((item) => {
    const isSynced =
      (syncedIds && syncedIds.has(item.id)) ||
      (duplicateAwbs && duplicateAwbs.has(normalizeAwb(item.awb)));

    const nextAttempts =
      incrementAttemptIds && incrementAttemptIds.has(item.id)
        ? (item.syncAttempts ?? 0) + 1
        : item.syncAttempts ?? 0;

    if (isSynced) {
      return {
        ...item,
        syncStatus: "SYNCED" as SyncStatus,
        syncedAt,
        syncError: null,
        syncAttempts: nextAttempts,
      };
    }

    if (failedIds && failedIds.has(item.id)) {
      return {
        ...item,
        syncStatus: "FAILED" as SyncStatus,
        syncError: errorMessage || "Sync failed",
        syncAttempts: nextAttempts,
      };
    }

    if (pendingIds && pendingIds.has(item.id)) {
      return {
        ...item,
        syncStatus: "PENDING" as SyncStatus,
        syncError: null,
        syncAttempts: nextAttempts,
      };
    }

    return item;
  });

  saveScannedItems(updated);
  return updated;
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

function detectHeader(headers: string[], keywords: string[], fallback = ""): string {
  const lowerMap = headers.map((h) => ({ orig: h, low: h.toLowerCase().trim() }));
  for (const kw of keywords) {
    const exact = lowerMap.find((h) => h.low === kw);
    if (exact) return exact.orig;
  }
  for (const kw of keywords) {
    const sub = lowerMap.find((h) => h.low.includes(kw));
    if (sub) return sub.orig;
  }
  return fallback;
}

export async function importScansFromExcel(
  file: File,
  initialSyncStatus: SyncStatus = "LOCAL"
): Promise<{
  added: number;
  skippedDuplicates: number;
  skippedInvalid: number;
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
  let skippedInvalid = 0;

  for (const row of rows) {
    const check = validateAwb(String(row[awbCol] ?? ""));
    if (!check.valid) {
      if (String(row[awbCol] ?? "").trim() !== "") skippedInvalid += 1;
      continue;
    }

    if (existingSet.has(check.awb)) {
      skippedDuplicates += 1;
      continue;
    }

    existingSet.add(check.awb);
    const scanDate =
      (dateCol && String(row[dateCol] ?? "").trim()) || fallback.scanDate;
    const scanTime =
      (timeCol && String(row[timeCol] ?? "").trim()) || fallback.scanTime;
    const status =
      (statusCol && String(row[statusCol] ?? "").trim()) || "RECEIVED";

    const importedAt = now.toISOString();
    imported.push({
      id: createItemId(check.awb, importedAt),
      awb: check.awb,
      scannedAt: importedAt,
      scanDate,
      scanTime,
      dateFormatted: `${scanDate} ${scanTime}`,
      status,
      syncStatus: initialSyncStatus,
      syncedAt: null,
      syncError: null,
      syncAttempts: 0,
    });
  }

  const updated = [...imported, ...current];
  saveScannedItems(updated);

  return {
    added: imported.length,
    skippedDuplicates,
    skippedInvalid,
    items: updated,
  };
}

/**
 * Non-destructive Excel export: downloads `${safeBatch}_scans.xlsx` WITHOUT
 * clearing localStorage. Users must explicitly use Clear Batch to wipe scans.
 */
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
    "Sync Status": item.syncStatus || "LOCAL",
  }));

  const worksheet = XLSX.utils.json_to_sheet(rows);
  worksheet["!cols"] = [
    { wch: 6 },
    { wch: 24 },
    { wch: 15 },
    { wch: 13 },
    { wch: 14 },
    { wch: 14 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "RTO_Scans");

  const safeBatch = sanitizeBatchFilename(batchName || getActiveBatchName());
  XLSX.writeFile(workbook, `${safeBatch}_scans.xlsx`);
  return true;
}
