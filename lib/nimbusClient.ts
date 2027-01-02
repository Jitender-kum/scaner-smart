import type { AwbMapInput } from "@/lib/localDb";
import { isTruncatedScientific, normalizeAwb } from "@/lib/storage";

export interface NimbusPanelConfig {
  id: string;
  apiKey: string;
  apiSecret: string;
}

const NIMBUS_BASE = "https://api-v2.nimbuspost.com";

export function parseNimbusPanels(): NimbusPanelConfig[] {
  const raw = process.env.NIMBUS_PANELS_JSON?.trim() || "";
  if (!raw) return [];
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("NIMBUS_PANELS_JSON must be a JSON array.");
  }
  return parsed
    .map((p) => {
      const obj = p as Partial<NimbusPanelConfig>;
      return {
        id: String(obj.id ?? "").trim(),
        apiKey: String(obj.apiKey ?? "").trim(),
        apiSecret: String(obj.apiSecret ?? "").trim(),
      };
    })
    .filter((p) => p.id && p.apiKey && p.apiSecret);
}

function extractOrdersArray(json: unknown): Record<string, unknown>[] {
  if (!json || typeof json !== "object") return [];
  const obj = json as { data?: unknown; orders?: unknown };
  if (Array.isArray(obj.data)) return obj.data as Record<string, unknown>[];
  if (obj.data && typeof obj.data === "object") {
    const inner = obj.data as { orders?: unknown; data?: unknown };
    if (Array.isArray(inner.orders)) return inner.orders as Record<string, unknown>[];
    if (Array.isArray(inner.data)) return inner.data as Record<string, unknown>[];
  }
  if (Array.isArray(obj.orders)) return obj.orders as Record<string, unknown>[];
  return [];
}

function isReversePickup(rec: Record<string, unknown>): boolean {
  const orderType = String(rec.order_type ?? rec.shipment_type ?? rec.payment_type ?? "")
    .trim()
    .toLowerCase();
  if (orderType === "rvp" || orderType === "reverse") return true;
  return rec.is_rvp === true || rec.is_reverse === true;
}

function mapNimbusOrder(
  rec: Record<string, unknown>,
  panelId: string
): { entry: AwbMapInput; rawUpdatedAt: string | null; status: string | null } | null {
  if (isReversePickup(rec)) return null;

  const ship =
    rec.shipment && typeof rec.shipment === "object"
      ? (rec.shipment as Record<string, unknown>)
      : {};
  const orderId = String(rec.order_number ?? rec.order_id ?? rec.reference_no ?? "").trim();
  const awb = normalizeAwb(String(ship.awb ?? ship.awb_number ?? rec.awb_number ?? rec.awb ?? rec.waybill ?? ""));
  const rtoAwb = normalizeAwb(String(ship.rto_awb ?? ship.rto_awb_number ?? rec.rto_awb_number ?? rec.rto_awb ?? ""));
  if (!orderId || (!awb && !rtoAwb)) return null;
  if (awb && isTruncatedScientific(awb)) return null;
  if (rtoAwb && isTruncatedScientific(rtoAwb)) return null;

  const rawUpdatedAt = String(rec.updated_at ?? ship.updated_at ?? rec.created_at ?? "").trim() || null;
  const status = String(ship.status ?? ship.current_status ?? rec.status ?? rec.order_status ?? "").trim() || null;
  return {
    entry: {
      awb: awb || rtoAwb,
      rtoAwb: rtoAwb || null,
      orderId,
      panelId,
      aliasType: awb ? "FORWARD" : "RTO_SECONDARY",
    },
    rawUpdatedAt,
    status,
  };
}

export async function fetchNimbusOrdersIncremental(params: {
  panel: NimbusPanelConfig;
  sinceIso?: string | null;
  maxPages?: number;
}): Promise<{ entries: AwbMapInput[]; latestCursor: string | null; pagesFetched: number }> {
  const { panel, sinceIso, maxPages = 10 } = params;
  const entries: AwbMapInput[] = [];
  let latestCursor: string | null = sinceIso ?? null;
  let pagesFetched = 0;

  const fromDate = sinceIso ? sinceIso.slice(0, 10) : "";

  for (let page = 1; page <= maxPages; page++) {
    const qs = new URLSearchParams({ page: String(page), limit: "100" });
    if (fromDate) qs.set("from", fromDate);

    const res = await fetch(`${NIMBUS_BASE}/v2/orders?${qs.toString()}`, {
      method: "GET",
      headers: {
        "x-api-key": panel.apiKey,
        "x-api-secret": panel.apiSecret,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });

    if (!res.ok) {
      throw new Error(`Nimbus panel "${panel.id}" HTTP ${res.status}`);
    }

    const json = (await res.json().catch(() => null)) as { success?: boolean } | null;
    if (json && json.success === false) {
      throw new Error(`Nimbus panel "${panel.id}" returned success=false`);
    }

    const rows = extractOrdersArray(json);
    pagesFetched += 1;
    if (rows.length === 0) break;

    for (const rec of rows) {
      const mapped = mapNimbusOrder(rec, panel.id);
      if (!mapped) continue;
      entries.push(mapped.entry);
      if (mapped.rawUpdatedAt && (!latestCursor || mapped.rawUpdatedAt > latestCursor)) {
        latestCursor = mapped.rawUpdatedAt;
      }
    }

    if (rows.length < 100) break;
  }

  return { entries, latestCursor, pagesFetched };
}

export async function lookupNimbusByAwb(
  panels: NimbusPanelConfig[],
  rawAwb: string
): Promise<(AwbMapInput & { status?: string | null }) | null> {
  const awb = normalizeAwb(rawAwb);
  if (!awb || isTruncatedScientific(awb)) return null;

  for (const panel of panels) {
    const qs = new URLSearchParams({ awb_number: awb, limit: "5" });
    try {
      const res = await fetch(`${NIMBUS_BASE}/v2/orders?${qs.toString()}`, {
        method: "GET",
        headers: {
          "x-api-key": panel.apiKey,
          "x-api-secret": panel.apiSecret,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      });
      if (!res.ok) continue;
      const json = await res.json().catch(() => null);
      const rows = extractOrdersArray(json);
      for (const rec of rows) {
        const mapped = mapNimbusOrder(rec, panel.id);
        if (!mapped) continue;
        if (mapped.entry.awb === awb || mapped.entry.rtoAwb === awb) {
          return { ...mapped.entry, status: mapped.status };
        }
      }
    } catch {
      // try next panel
    }
  }
  return null;
}
