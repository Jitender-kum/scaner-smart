export const SHEET_CONFIG_KEY = "rto_sheet_config";
export const DEFAULT_SHEET_TAB = "RTO_Scans";

export interface SheetConfig {
  sheetUrl: string;
  sheetId: string;
  tabName: string;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
}

const SHEET_ID_RE = /^[a-zA-Z0-9_-]{20,80}$/;

export function getDefaultSheetConfig(): SheetConfig {
  return {
    sheetUrl: "",
    sheetId: "",
    tabName: DEFAULT_SHEET_TAB,
    enabled: false,
    lastSyncedAt: null,
    lastSyncError: null,
  };
}

/**
 * Extracts a Google Spreadsheet ID from either a full URL or a bare ID.
 */
export function parseSheetIdFromUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";

  const urlMatch = /\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,80})/i.exec(trimmed);
  if (urlMatch) return urlMatch[1];

  if (SHEET_ID_RE.test(trimmed)) return trimmed;
  return "";
}

export function isValidSheetId(sheetId: string): boolean {
  return SHEET_ID_RE.test(sheetId.trim());
}

export function isSheetLinked(config: SheetConfig): boolean {
  return Boolean(
    config.enabled && isValidSheetId(config.sheetId) && config.tabName.trim()
  );
}

export function buildSheetOpenUrl(config: SheetConfig): string {
  if (config.sheetUrl.trim().startsWith("http")) {
    return config.sheetUrl.trim();
  }
  if (isValidSheetId(config.sheetId)) {
    return `https://docs.google.com/spreadsheets/d/${config.sheetId}/edit`;
  }
  return "";
}

export function getSheetConfig(): SheetConfig {
  if (typeof window === "undefined") return getDefaultSheetConfig();
  try {
    const raw = window.localStorage.getItem(SHEET_CONFIG_KEY);
    if (!raw) return getDefaultSheetConfig();
    const parsed = JSON.parse(raw) as Partial<SheetConfig>;
    const sheetUrl = typeof parsed.sheetUrl === "string" ? parsed.sheetUrl : "";
    const sheetId =
      typeof parsed.sheetId === "string" && parsed.sheetId.trim()
        ? parsed.sheetId.trim()
        : parseSheetIdFromUrl(sheetUrl);
    const tabName =
      typeof parsed.tabName === "string" && parsed.tabName.trim()
        ? parsed.tabName.trim()
        : DEFAULT_SHEET_TAB;
    return {
      sheetUrl,
      sheetId,
      tabName,
      enabled: Boolean(parsed.enabled && isValidSheetId(sheetId)),
      lastSyncedAt:
        typeof parsed.lastSyncedAt === "string" ? parsed.lastSyncedAt : null,
      lastSyncError:
        typeof parsed.lastSyncError === "string" ? parsed.lastSyncError : null,
    };
  } catch {
    return getDefaultSheetConfig();
  }
}

export function saveSheetConfig(config: SheetConfig): SheetConfig {
  const normalized: SheetConfig = {
    ...config,
    sheetUrl: config.sheetUrl.trim(),
    sheetId: config.sheetId.trim() || parseSheetIdFromUrl(config.sheetUrl),
    tabName: config.tabName.trim() || DEFAULT_SHEET_TAB,
  };
  if (typeof window !== "undefined") {
    window.localStorage.setItem(SHEET_CONFIG_KEY, JSON.stringify(normalized));
  }
  return normalized;
}

export function clearSheetConfig(): SheetConfig {
  const fresh = getDefaultSheetConfig();
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(SHEET_CONFIG_KEY);
  }
  return fresh;
}
