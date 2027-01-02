import { NextRequest, NextResponse } from "next/server";
import { checkOptionalPasscode, handleCorsOptions, withCors } from "@/lib/apiSecurity";
import {
  getAwbMapCountAsync,
  getSyncCursorAsync,
  listSyncCursorsAsync,
  resolvePendingFromCacheAsync,
  updateSyncCursorAsync,
  upsertAwbMappingsAsync,
} from "@/lib/db";
import { fetchNimbusOrdersIncremental, parseNimbusPanels } from "@/lib/nimbusClient";

export const runtime = "nodejs";

export function OPTIONS(req: NextRequest) {
  return handleCorsOptions(req);
}

export async function GET(req: NextRequest) {
  const [awbMapCount, cursors] = await Promise.all([
    getAwbMapCountAsync(),
    listSyncCursorsAsync(),
  ]);
  return withCors(
    NextResponse.json({
      ok: true,
      awbMapCount,
      cursors,
      configuredPanels: parseNimbusPanels().map((p) => p.id),
    }),
    req
  );
}

export async function POST(req: NextRequest) {
  try {
    const authErr = checkOptionalPasscode(req);
    if (authErr) return authErr;

    const body = (await req.json().catch(() => ({}))) as {
      panel_id?: string;
      panelId?: string;
      maxPages?: number;
    };

    const allPanels = parseNimbusPanels();
    if (allPanels.length === 0) {
      return withCors(
        NextResponse.json(
          {
            ok: false,
            errorCode: "MISSING_NIMBUS_CONFIG",
            error: "Set NIMBUS_PANELS_JSON in .env.local to sync Nimbus panels.",
          },
          { status: 400 }
        ),
        req
      );
    }

    const filterPanelId = String(body.panel_id ?? body.panelId ?? "").trim();
    const targets = filterPanelId
      ? allPanels.filter((p) => p.id === filterPanelId)
      : allPanels;

    if (targets.length === 0) {
      return withCors(
        NextResponse.json(
          { ok: false, errorCode: "PANEL_NOT_FOUND", error: `Unknown panel "${filterPanelId}".` },
          { status: 404 }
        ),
        req
      );
    }

    const maxPages = Math.min(Math.max(Number(body.maxPages ?? 10), 1), 50);
    const panelResults: Array<{
      panel_id: string;
      last_status: "OK" | "FAILED";
      last_synced_at: string | null;
      fetched: number;
      upserted: number;
      pages: number;
      error?: string;
    }> = [];

    for (const panel of targets) {
      const cursor = await getSyncCursorAsync(panel.id);
      try {
        const res = await fetchNimbusOrdersIncremental({
          panel,
          sinceIso: cursor?.last_synced_at ?? null,
          maxPages,
        });
        const upserted = await upsertAwbMappingsAsync(res.entries);
        const nextCursor = res.latestCursor || new Date().toISOString();
        await updateSyncCursorAsync({
          panelId: panel.id,
          lastSyncedAt: nextCursor,
          lastStatus: "OK",
        });
        panelResults.push({
          panel_id: panel.id,
          last_status: "OK",
          last_synced_at: nextCursor,
          fetched: res.entries.length,
          upserted,
          pages: res.pagesFetched,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Nimbus sync failed.";
        await updateSyncCursorAsync({
          panelId: panel.id,
          lastStatus: "FAILED",
        });
        panelResults.push({
          panel_id: panel.id,
          last_status: "FAILED",
          last_synced_at: cursor?.last_synced_at ?? null,
          fetched: 0,
          upserted: 0,
          pages: 0,
          error: msg,
        });
      }
    }

    const [resolvedPending, awbMapCount] = await Promise.all([
      resolvePendingFromCacheAsync(),
      getAwbMapCountAsync(),
    ]);
    const anyFailed = panelResults.some((r) => r.last_status === "FAILED");
    const allFailed = panelResults.every((r) => r.last_status === "FAILED");

    return withCors(
      NextResponse.json(
        {
          ok: !anyFailed,
          partial: anyFailed && !allFailed,
          resolvedPending,
          awbMapCount,
          panels: panelResults,
        },
        { status: allFailed ? 502 : 200 }
      ),
      req
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Nimbus sync error.";
    return withCors(
      NextResponse.json(
        { ok: false, errorCode: "NIMBUS_SYNC_ERROR", error: msg },
        { status: 500 }
      ),
      req
    );
  }
}
