"use client";

import React, { useState } from "react";
import {
  CheckCircle2,
  Cloud,
  CloudOff,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
  Unlink,
  AlertTriangle,
} from "lucide-react";
import {
  buildSheetOpenUrl,
  clearSheetConfig,
  DEFAULT_SHEET_TAB,
  isSheetLinked,
  isValidSheetId,
  parseSheetIdFromUrl,
  saveSheetConfig,
  SheetConfig,
} from "@/lib/sheetConfig";
import { testSheetConnection } from "@/lib/sheetSyncClient";

interface SheetLinkCardProps {
  config: SheetConfig;
  onConfigChange: (config: SheetConfig) => void;
  pendingCount: number;
  failedCount: number;
  syncing: boolean;
  onSyncNow: () => void;
  defaultExpanded?: boolean;
}

export default function SheetLinkCard({
  config,
  onConfigChange,
  pendingCount,
  failedCount,
  syncing,
  onSyncNow,
  defaultExpanded = false,
}: SheetLinkCardProps) {
  const [expanded, setExpanded] = useState(
    defaultExpanded || isSheetLinked(config)
  );
  const [draftUrl, setDraftUrl] = useState(config.sheetUrl || config.sheetId);
  const [draftTab, setDraftTab] = useState(config.tabName || DEFAULT_SHEET_TAB);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const linked = isSheetLinked(config);
  const openUrl = buildSheetOpenUrl(config);

  const handleSaveAndTest = async () => {
    setFeedback(null);
    const sheetId = parseSheetIdFromUrl(draftUrl);
    if (!isValidSheetId(sheetId)) {
      setFeedback({
        type: "error",
        text: "Paste a valid Google Sheet URL (containing /spreadsheets/d/...).",
      });
      return;
    }
    const tabName = draftTab.trim() || DEFAULT_SHEET_TAB;

    setTesting(true);
    const res = await testSheetConnection({ sheetId, tabName });
    setTesting(false);

    if (!res.ok) {
      setFeedback({
        type: "error",
        text: res.error || "Could not connect to Google Sheet.",
      });
      return;
    }

    const saved = saveSheetConfig({
      sheetUrl: draftUrl.trim(),
      sheetId,
      tabName,
      enabled: true,
      lastSyncedAt: config.lastSyncedAt,
      lastSyncError: null,
    });
    onConfigChange(saved);
    setFeedback({
      type: "ok",
      text: `Linked to "${res.sheetTitle}" (${res.tabName}, ${res.existingRowCount ?? 0} rows).`,
    });
  };

  const handleToggleEnabled = () => {
    if (!isValidSheetId(config.sheetId)) {
      setExpanded(true);
      return;
    }
    const saved = saveSheetConfig({
      ...config,
      enabled: !config.enabled,
    });
    onConfigChange(saved);
  };

  const handleUnlink = () => {
    const cleared = clearSheetConfig();
    setDraftUrl("");
    setDraftTab(DEFAULT_SHEET_TAB);
    setFeedback(null);
    onConfigChange(cleared);
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ring-1 ${
              linked
                ? "bg-emerald-500/15 text-emerald-400 ring-emerald-500/30"
                : "bg-slate-800 text-slate-400 ring-slate-700"
            }`}
          >
            {linked ? <Cloud className="h-4 w-4" /> : <CloudOff className="h-4 w-4" />}
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-bold text-slate-100">
              {linked
                ? `Google Sheet Linked (${config.tabName})`
                : "Google Sheet Link (Optional)"}
            </p>
            <p className="truncate text-[11px] text-slate-400">
              {linked
                ? pendingCount > 0 || failedCount > 0
                  ? `${pendingCount} pending • ${failedCount} failed`
                  : config.lastSyncedAt
                    ? `Synced ${new Date(config.lastSyncedAt).toLocaleTimeString()}`
                    : "Ready to sync — local Excel fallback always active"
                : "Unlinked mode — scans stay in localStorage & Excel"}
            </p>
          </div>
        </button>

        {linked && (
          <button
            type="button"
            onClick={handleToggleEnabled}
            disabled={testing || syncing}
            className="shrink-0 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10px] font-bold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
          >
            ON
          </button>
        )}
        {!linked && isValidSheetId(config.sheetId) && (
          <button
            type="button"
            onClick={handleToggleEnabled}
            disabled={testing || syncing}
            className="shrink-0 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] font-bold text-slate-300 transition hover:border-emerald-500/40 disabled:opacity-50"
          >
            OFF
          </button>
        )}
      </div>

      {linked && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onSyncNow}
            disabled={syncing}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            {syncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {syncing
              ? "Syncing..."
              : pendingCount + failedCount > 0
                ? `Sync Now (${pendingCount + failedCount})`
                : "Sync Now"}
          </button>

          {openUrl && (
            <a
              href={openUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open Sheet
            </a>
          )}
        </div>
      )}

      {config.lastSyncError && (
        <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-red-500/40 bg-red-950/50 px-2.5 py-2 text-[11px] text-red-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
          <span>{config.lastSyncError}</span>
        </p>
      )}

      {expanded && (
        <div className="mt-3 flex flex-col gap-2.5 border-t border-slate-800 pt-3">
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-300">
              Google Sheet URL
            </label>
            <input
              type="text"
              value={draftUrl}
              onChange={(e) => setDraftUrl(e.target.value)}
              placeholder="https://docs.google.com/spreadsheets/d/..."
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder:font-sans placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-300">
              Tab Name
            </label>
            <input
              type="text"
              value={draftTab}
              onChange={(e) => setDraftTab(e.target.value)}
              placeholder={DEFAULT_SHEET_TAB}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {feedback && (
            <p
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-[11px] ${
                feedback.type === "ok"
                  ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-200"
                  : "border-red-500/40 bg-red-950/40 text-red-200"
              }`}
            >
              {feedback.type === "ok" ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
              )}
              <span>{feedback.text}</span>
            </p>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSaveAndTest()}
              disabled={testing || syncing || !draftUrl.trim()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-3 py-2 text-xs font-bold text-slate-950 transition hover:bg-sky-400 disabled:opacity-40"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Link2 className="h-3.5 w-3.5" />
              )}
              {testing ? "Testing..." : "Test & Link Sheet"}
            </button>

            {(config.sheetId || draftUrl) && (
              <button
                type="button"
                onClick={handleUnlink}
                disabled={testing || syncing}
                className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:border-red-500/50 hover:text-red-300 disabled:opacity-40"
              >
                <Unlink className="h-3.5 w-3.5" />
                Unlink
              </button>
            )}
          </div>
          <p className="text-[10px] text-slate-500">
            Share the Sheet as <strong>Editor</strong> with your Service Account email from{" "}
            <span className="font-mono">.env.local</span>. Local Excel export always stays available.
          </p>
        </div>
      )}
    </section>
  );
}
