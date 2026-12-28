"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  FileSpreadsheet,
  ScanBarcode,
  Settings,
  ShieldCheck,
  X,
} from "lucide-react";
import CompareTab from "@/components/CompareTab";
import ScannerTab from "@/components/ScannerTab";
import SheetLinkCard from "@/components/SheetLinkCard";
import {
  getDefaultSheetConfig,
  getSheetConfig,
  isSheetLinked,
  saveSheetConfig,
  SheetConfig,
} from "@/lib/sheetConfig";
import { syncPendingItems } from "@/lib/sheetSyncClient";
import { getActiveBatchName, getScannedItems, ScannedItem } from "@/lib/storage";

type ActiveTab = "scan" | "compare";
type ScannerStep = "setup" | "scanning";

export default function Home() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("scan");
  const [scannerStep, setScannerStep] = useState<ScannerStep>("setup");
  const [items, setItems] = useState<ScannedItem[]>([]);
  const [sheetConfig, setSheetConfig] = useState<SheetConfig>(
    getDefaultSheetConfig()
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [modalNotice, setModalNotice] = useState<string | null>(null);

  useEffect(() => {
    setItems(getScannedItems());
    setSheetConfig(getSheetConfig());
  }, []);

  const linked = isSheetLinked(sheetConfig);
  const pendingCount = items.filter(
    (i) => i.syncStatus === "PENDING" || (linked && i.syncStatus === "LOCAL")
  ).length;
  const failedCount = items.filter((i) => i.syncStatus === "FAILED").length;
  const unsyncedCount = pendingCount + failedCount;

  const runSync = useCallback(
    async (
      latestItems: ScannedItem[],
      includeFailed = true,
      silent = false
    ): Promise<{ ok: boolean; message: string; skipped?: boolean }> => {
      if (!isSheetLinked(sheetConfig)) {
        return { ok: false, message: "No Google Sheet linked." };
      }

      setSyncing(true);
      const res = await syncPendingItems({
        config: sheetConfig,
        batchName: getActiveBatchName(),
        items: latestItems,
        includeFailed,
      });
      setSyncing(false);

      if (res.skippedInFlight) {
        return { ok: true, message: "Sync already in progress.", skipped: true };
      }

      setItems(res.items);

      if (res.ok) {
        const savedCfg = saveSheetConfig({
          ...sheetConfig,
          lastSyncedAt: res.syncedAt || sheetConfig.lastSyncedAt,
          lastSyncError: null,
        });
        setSheetConfig(savedCfg);
        const message =
          res.appendedCount > 0 || res.duplicateCount > 0
            ? `Synced ${res.appendedCount} new${
                res.duplicateCount
                  ? `, ${res.duplicateCount} already in Sheet`
                  : ""
              }.`
            : "All scans are already synced.";
        if (!silent) setModalNotice(message);
        return { ok: true, message };
      }

      const errMsg = res.error || "Sheet sync failed. Local scans preserved.";
      const savedCfg = saveSheetConfig({
        ...sheetConfig,
        lastSyncError: errMsg,
      });
      setSheetConfig(savedCfg);
      if (!silent) setModalNotice(errMsg);
      return { ok: false, message: errMsg };
    },
    [sheetConfig]
  );

  return (
    <div className="mx-auto flex min-h-dvh max-w-lg flex-col bg-[#0f172a]">
      {/* Top App Bar */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-slate-800/90 bg-[#0f172a]/95 px-4 py-3 backdrop-blur">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 ring-1 ring-emerald-500/40">
            <ShieldCheck className="h-5 w-5 text-emerald-400" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-base font-bold tracking-tight text-slate-100">
              RTO Guard
            </h1>
            <p className="truncate text-[11px] text-slate-400">
              {linked
                ? `Sheet Linked • ${sheetConfig.tabName}`
                : "Local Mode"}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {linked && unsyncedCount > 0 && (
            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] font-bold text-amber-300">
              {unsyncedCount}
            </span>
          )}
          <div className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-300">
            {items.length}
          </div>
          <button
            type="button"
            onClick={() => {
              setModalNotice(null);
              setSettingsOpen(true);
            }}
            aria-label="Google Sheet Settings"
            title="Google Sheet Settings"
            className={`relative inline-flex h-9 w-9 items-center justify-center rounded-xl border transition ${
              linked
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                : "border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300"
            }`}
          >
            <Settings className="h-4 w-4" />
            {failedCount > 0 && (
              <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-400" />
            )}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 px-4 pb-24 pt-4">
        {activeTab === "scan" ? (
          <ScannerTab
            items={items}
            step={scannerStep}
            sheetConfig={sheetConfig}
            syncing={syncing}
            onRunSync={runSync}
            onStepChange={setScannerStep}
            onItemsChange={setItems}
            onProceedToCompare={() => setActiveTab("compare")}
          />
        ) : (
          <CompareTab
            items={items}
            sheetConfig={sheetConfig}
            onOpenSettings={() => {
              setModalNotice(null);
              setSettingsOpen(true);
            }}
          />
        )}
      </main>

      {/* Sheet Settings Modal */}
      {settingsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Google Sheet Settings"
          onClick={() => setSettingsOpen(false)}
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 p-4 pt-16 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-950 p-4 shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Settings className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-bold text-slate-100">
                  Sheet Link Settings
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                aria-label="Close Settings"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <SheetLinkCard
              config={sheetConfig}
              onConfigChange={setSheetConfig}
              pendingCount={pendingCount}
              failedCount={failedCount}
              syncing={syncing}
              onSyncNow={() => void runSync(items, true, false)}
              defaultExpanded={true}
            />

            {modalNotice && (
              <p className="mt-2.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-[11px] text-slate-200">
                {modalNotice}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Fixed 2-Tab Mobile Bottom Navigation */}
      <nav
        aria-label="Primary Navigation"
        className="fixed bottom-0 left-0 right-0 z-30 mx-auto max-w-lg border-t border-slate-800 bg-[#0f172a]/95 px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur"
      >
        <div className="grid grid-cols-2 gap-1.5 py-1.5">
          <button
            type="button"
            onClick={() => setActiveTab("scan")}
            className={`flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-xs font-semibold transition ${
              activeTab === "scan"
                ? "bg-emerald-500/15 text-emerald-400"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <ScanBarcode className="h-5 w-5" />
            <span>Scan &amp; Manage</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("compare")}
            className={`flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-xs font-semibold transition ${
              activeTab === "compare"
                ? "bg-emerald-500/15 text-emerald-400"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <FileSpreadsheet className="h-5 w-5" />
            <span>Compare &amp; Dispute</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
