import crypto from "node:crypto";

export type SheetErrorCode =
  | "INVALID_INPUT"
  | "AUTH_CONFIG"
  | "PERMISSION_DENIED"
  | "NOT_FOUND"
  | "RATE_LIMIT"
  | "UPSTREAM_ERROR";

export class SheetApiError extends Error {
  status: number;
  code: SheetErrorCode;

  constructor(code: SheetErrorCode, message: string, status: number) {
    super(message);
    this.name = "SheetApiError";
    this.code = code;
    this.status = status;
  }
}

const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";

export const SHEET_HEADERS = [
  "AWB Number",
  "Scan Date",
  "Scan Time",
  "Status",
  "Batch Name",
  "Client Item ID",
  "Synced At",
];

let cachedToken: { token: string; expiresAt: number } | null = null;

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function getServiceAccountCreds(): { email: string; privateKey: string } {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() || "";
  const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim() || "";

  if (!email || !rawKey) {
    throw new SheetApiError(
      "AUTH_CONFIG",
      "Missing GOOGLE_SERVICE_ACCOUNT_EMAIL or GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY in .env.local.",
      401
    );
  }

  // Handle escaped \n from single-line .env values and strip accidental surrounding quotes
  const privateKey = rawKey
    .replace(/^["']|["']$/g, "")
    .replace(/\\n/g, "\n");

  if (!privateKey.includes("BEGIN PRIVATE KEY")) {
    throw new SheetApiError(
      "AUTH_CONFIG",
      "GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY is malformed (expected PEM private key).",
      401
    );
  }

  return { email, privateKey };
}

async function getAccessToken(): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expiresAt > nowSec + 60) {
    return cachedToken.token;
  }

  const { email, privateKey } = getServiceAccountCreds();

  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: email,
      scope: SHEETS_SCOPE,
      aud: TOKEN_ENDPOINT,
      exp: nowSec + 3600,
      iat: nowSec,
    })
  );

  const unsignedJwt = `${header}.${payload}`;
  let signature: string;
  try {
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(unsignedJwt);
    signer.end();
    signature = base64UrlEncode(signer.sign(privateKey));
  } catch (err) {
    throw new SheetApiError(
      "AUTH_CONFIG",
      err instanceof Error
        ? `Failed to sign JWT: ${err.message}`
        : "Failed to sign Google Service Account JWT.",
      401
    );
  }

  const assertion = `${unsignedJwt}.${signature}`;
  let res: Response;
  try {
    res = await fetch(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      cache: "no-store",
    });
  } catch (err) {
    throw new SheetApiError(
      "UPSTREAM_ERROR",
      err instanceof Error ? `OAuth network error: ${err.message}` : "OAuth network error.",
      503
    );
  }

  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  };

  if (!res.ok || !data.access_token) {
    throw new SheetApiError(
      "AUTH_CONFIG",
      data.error_description || data.error || "Google OAuth token exchange failed.",
      401
    );
  }

  const expiresIn = typeof data.expires_in === "number" ? data.expires_in : 3600;
  cachedToken = {
    token: data.access_token,
    expiresAt: nowSec + expiresIn,
  };
  return data.access_token;
}

function mapGoogleHttpError(status: number, bodyText: string, emailHint?: string): SheetApiError {
  if (status === 401) {
    cachedToken = null;
    return new SheetApiError("AUTH_CONFIG", "Google auth failed. Check Service Account credentials.", 401);
  }
  if (status === 403) {
    const shareHint = emailHint ? ` Share the Sheet as Editor with ${emailHint}.` : "";
    return new SheetApiError(
      "PERMISSION_DENIED",
      `Permission denied by Google Sheets.${shareHint}`,
      403
    );
  }
  if (status === 404) {
    return new SheetApiError(
      "NOT_FOUND",
      "Spreadsheet or tab not found. Check the Sheet URL and Tab Name.",
      404
    );
  }
  if (status === 429) {
    return new SheetApiError(
      "RATE_LIMIT",
      "Google Sheets rate limit reached. Wait a few seconds and retry Sync Now.",
      429
    );
  }
  let detail = bodyText.slice(0, 220);
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string } };
    if (parsed.error?.message) detail = parsed.error.message;
  } catch {
    // keep raw snippet
  }
  if (status === 400 && detail.toLowerCase().includes("unable to parse range")) {
    return new SheetApiError(
      "NOT_FOUND",
      `Tab not found or invalid range (${detail}).`,
      404
    );
  }
  return new SheetApiError("UPSTREAM_ERROR", `Google Sheets error (${status}): ${detail}`, 502);
}

async function sheetsFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = await getAccessToken();
  const emailHint = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() || "";
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      cache: "no-store",
    });
  } catch (err) {
    throw new SheetApiError(
      "UPSTREAM_ERROR",
      err instanceof Error ? `Network error contacting Google Sheets: ${err.message}` : "Network error.",
      503
    );
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw mapGoogleHttpError(res.status, text, emailHint);
  }
  return res;
}

function quoteTab(tabName: string): string {
  return `'${tabName.replace(/'/g, "''")}'`;
}

export async function getSpreadsheetMeta(
  sheetId: string
): Promise<{ title: string; tabs: string[] }> {
  const url = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}?fields=properties.title,sheets.properties.title`;
  const res = await sheetsFetch(url, { method: "GET" });
  const data = (await res.json()) as {
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string } }>;
  };
  const title = data.properties?.title || "Untitled Spreadsheet";
  const tabs = (data.sheets || [])
    .map((s) => s.properties?.title)
    .filter((t): t is string => Boolean(t));
  return { title, tabs };
}

export async function ensureTabExists(sheetId: string, tabName: string, existingTabs: string[]): Promise<void> {
  if (existingTabs.includes(tabName)) return;
  const url = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}:batchUpdate`;
  await sheetsFetch(url, {
    method: "POST",
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title: tabName } } }],
    }),
  });
}

export async function readExistingSheetKeys(
  sheetId: string,
  tabName: string
): Promise<{
  hasHeader: boolean;
  awbSet: Set<string>;
  idSet: Set<string>;
  existingRowCount: number;
}> {
  const range = encodeURIComponent(`${quoteTab(tabName)}!A1:G`);
  const url = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values/${range}?majorDimension=ROWS`;
  const res = await sheetsFetch(url, { method: "GET" });
  const data = (await res.json()) as { values?: string[][] };
  const rows = data.values || [];

  if (rows.length === 0) {
    return { hasHeader: false, awbSet: new Set(), idSet: new Set(), existingRowCount: 0 };
  }

  const firstCell = String(rows[0][0] ?? "").trim().toLowerCase();
  const hasHeader = firstCell === "awb number" || firstCell === "awb" || firstCell === "waybill";
  const dataRows = hasHeader ? rows.slice(1) : rows;

  const awbSet = new Set<string>();
  const idSet = new Set<string>();
  for (const r of dataRows) {
    const awb = String(r[0] ?? "")
      .trim()
      .replace(/^['"`\s]+|['"`\s]+$/g, "")
      .replace(/\.0+$/, "")
      .toUpperCase();
    const clientId = String(r[5] ?? "").trim();
    if (awb) awbSet.add(awb);
    if (clientId) idSet.add(clientId);
  }

  return {
    hasHeader,
    awbSet,
    idSet,
    existingRowCount: dataRows.length,
  };
}

export async function ensureHeaderRow(sheetId: string, tabName: string): Promise<void> {
  const range = encodeURIComponent(`${quoteTab(tabName)}!A1:G1`);
  const url = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values/${range}?valueInputOption=RAW`;
  await sheetsFetch(url, {
    method: "PUT",
    body: JSON.stringify({ values: [SHEET_HEADERS] }),
  });
}

export interface RawSheetScanRow {
  awb: string;
  scanDate: string;
  scanTime: string;
  status: string;
  batchName: string;
  clientItemId: string;
  syncedAt: string;
}

export async function readSheetRows(
  sheetId: string,
  tabName: string
): Promise<{
  hasHeader: boolean;
  rows: RawSheetScanRow[];
}> {
  const range = encodeURIComponent(`${quoteTab(tabName)}!A1:G`);
  const url = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values/${range}?majorDimension=ROWS`;
  const res = await sheetsFetch(url, { method: "GET" });
  const data = (await res.json()) as { values?: string[][] };
  const rawRows = data.values || [];

  if (rawRows.length === 0) {
    return { hasHeader: false, rows: [] };
  }

  const firstCell = String(rawRows[0][0] ?? "").trim().toLowerCase();
  const hasHeader =
    firstCell === "awb number" || firstCell === "awb" || firstCell === "waybill";
  const dataRows = hasHeader ? rawRows.slice(1) : rawRows;

  const rows: RawSheetScanRow[] = dataRows.map((r) => ({
    awb: String(r[0] ?? "").trim(),
    scanDate: String(r[1] ?? "").trim(),
    scanTime: String(r[2] ?? "").trim(),
    status: String(r[3] ?? "").trim() || "RECEIVED",
    batchName: String(r[4] ?? "").trim(),
    clientItemId: String(r[5] ?? "").trim(),
    syncedAt: String(r[6] ?? "").trim(),
  }));

  return { hasHeader, rows };
}

/**
 * Appends rows using valueInputOption=RAW so 14-digit AWBs are never converted
 * to scientific notation by Google Sheets.
 */
export async function appendSheetRows(
  sheetId: string,
  tabName: string,
  rows: string[][]
): Promise<void> {
  if (rows.length === 0) return;
  const range = encodeURIComponent(`${quoteTab(tabName)}!A:G`);
  const url = `${SHEETS_BASE}/${encodeURIComponent(sheetId)}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  await sheetsFetch(url, {
    method: "POST",
    body: JSON.stringify({ values: rows }),
  });
}
