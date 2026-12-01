"use client";

import React, { useEffect, useState } from "react";
import { FileSpreadsheet, ScanBarcode, ShieldCheck } from "lucide-react";
import CompareTab from "@/components/CompareTab";
import ScannerTab from "@/components/ScannerTab";
import { getScannedItems, ScannedItem } from "@/lib/storage";

type ActiveTab = "scan" | "compare";
type ScannerStep = "setup" | "scanning";

export default function Home() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("scan");
  const [scannerStep, setScannerStep] = useState<ScannerStep>("setup");
  const [items, setItems] = useState<ScannedItem[]>([]);

  useEffect(() => {
    setItems(getScannedItems());
  }, []);

  return (
    <div className="mx-auto flex min-h-dvh max-w-lg flex-col bg-[#0f172a]">
      {/* Top App Bar */}
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-slate-800/90 bg-[#0f172a]/95 px-4 py-3 backdrop-blur">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 ring-1 ring-emerald-500/40">
            <ShieldCheck className="h-5 w-5 text-emerald-400" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight text-slate-100">
              RTO Guard
            </h1>
            <p className="text-[11px] text-slate-400">
              Excel-First Warehouse RTO Scanner
            </p>
          </div>
        </div>

        <div className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300">
          Scanned: {items.length}
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 px-4 pb-24 pt-4">
        {activeTab === "scan" ? (
          <ScannerTab
            items={items}
            step={scannerStep}
            onStepChange={setScannerStep}
            onItemsChange={setItems}
            onProceedToCompare={() => setActiveTab("compare")}
          />
        ) : (
          <CompareTab items={items} />
        )}
      </main>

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
