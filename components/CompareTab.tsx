"use client";

import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileUp,
  HelpCircle,
  PackageCheck,
  Play,
  RotateCcw,
  Search,
  Truck,
  UploadCloud,
} from "lucide-react";
import {
  AWB_COLUMN_KEYWORDS,
  detectColumn,
  exportDisputeReport,
  extractScannedItemsFromSheet,
  ORDER_ID_KEYWORDS,
  ParsedSpreadsheet,
  parseSpreadsheetFile,
  reconcileAwbs,
  ReconciliationResult,
  STATUS_KEYWORDS,
} from "@/lib/reconcile";
import { normalizeAwb, ScannedItem } from "@/lib/storage";

interface CompareTabProps {
  items: ScannedItem[];
}

type FilterView = "dispute" | "matched" | "extra";

interface ProgressState {
  active: boolean;
  percent: number;
  label: string;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export default function CompareTab({ items }: CompareTabProps) {
  const [historicalScans, setHistoricalScans] = useState<{
    fileName: string;
    items: ScannedItem[];
  } | null>(null);

  const [courierSheet, setCourierSheet] = useState<ParsedSpreadsheet | null>(
    null
  );
  const [selectedAwbCol, setSelectedAwbCol] = useState<string>("");
  const [orderIdCol, setOrderIdCol] = useState<string>("");
  const [statusCol, setStatusCol] = useState<string>("");
  const [isDraggingCourier, setIsDraggingCourier] = useState(false);

  const [progress, setProgress] = useState<ProgressState>({
    active: false,
    percent: 0,
    label: "",
  });
  const [result, setResult] = useState<ReconciliationResult | null>(null);
  const [filterView, setFilterView] = useState<FilterView>("dispute");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [parseError, setParseError] = useState<string | null>(null);

  const activeScannedItems = useMemo(
    () => (historicalScans ? historicalScans.items : items),
    [historicalScans, items]
  );

  const handleScannedOverrideFile = async (file: File) => {
    setParseError(null);
    try {
      const parsed = await parseSpreadsheetFile(file);
      const extracted = extractScannedItemsFromSheet(parsed);
      if (extracted.length === 0) {
        throw new Error("No valid AWBs found in the scanned Excel file.");
      }
      setHistoricalScans({ fileName: file.name, items: extracted });
      setResult(null);
    } catch (err) {
      setParseError(
        err instanceof Error
          ? err.message
          : "Failed to parse scanned Excel file."
      );
    }
  };

  const handleCourierFile = async (file: File) => {
    setParseError(null);
    try {
      const parsed = await parseSpreadsheetFile(file);
      setCourierSheet(parsed);
      setSelectedAwbCol(
        detectColumn(parsed.headers, AWB_COLUMN_KEYWORDS, parsed.headers[0] || "")
      );
      setOrderIdCol(detectColumn(parsed.headers, ORDER_ID_KEYWORDS, ""));
      setStatusCol(detectColumn(parsed.headers, STATUS_KEYWORDS, ""));
      setResult(null);
      setSearchQuery("");
    } catch (err) {
      setParseError(
        err instanceof Error
          ? err.message
          : "Failed to parse courier Excel/CSV file."
      );
    }
  };

  const handleRunComparison = async () => {
    if (!courierSheet || !selectedAwbCol || progress.active) return;

    setParseError(null);
    setProgress({
      active: true,
      percent: 25,
      label: "Parsing courier sheet...",
    });
    await sleep(180);

    setProgress({
      active: true,
      percent: 65,
      label: "Matching AWBs...",
    });
    await sleep(180);

    const computed = reconcileAwbs({
      scannedItems: activeScannedItems,
      courierRows: courierSheet.rows,
      awbCol: selectedAwbCol,
      orderIdCol,
      statusCol,
    });

    setProgress({
      active: true,
      percent: 100,
      label: "Generating dispute report...",
    });
    await sleep(220);

    setResult(computed);
    setFilterView("dispute");
    setProgress({ active: false, percent: 0, label: "" });
  };

  const normalizedQuery = normalizeAwb(searchQuery);

  const filteredDispute = useMemo(() => {
    if (!result) return [];
    if (!normalizedQuery) return result.dispute;
    return result.dispute.filter(
      (d) =>
        d.awb.includes(normalizedQuery) ||
        d.orderId.toUpperCase().includes(normalizedQuery)
    );
  }, [result, normalizedQuery]);

  const filteredMatched = useMemo(() => {
    if (!result) return [];
    if (!normalizedQuery) return result.matched;
    return result.matched.filter(
      (m) =>
        m.awb.includes(normalizedQuery) ||
        m.orderId.toUpperCase().includes(normalizedQuery)
    );
  }, [result, normalizedQuery]);

  const filteredExtra = useMemo(() => {
    if (!result) return [];
    if (!normalizedQuery) return result.extra;
    return result.extra.filter((e) => e.awb.includes(normalizedQuery));
  }, [result, normalizedQuery]);

  return (
    <div className="flex flex-col gap-4">
      {/* Parallel Modern Upload Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {/* Card 1: Physically Scanned Source */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900 p-4 shadow-lg">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
                  <PackageCheck className="h-4 w-4" />
                </div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  1. Scanned Source
                </h2>
              </div>
              {historicalScans && (
                <button
                  type="button"
                  onClick={() => {
                    setHistoricalScans(null);
                    setResult(null);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-emerald-300"
                >
                  <RotateCcw className="h-3 w-3" />
                  Live
                </button>
              )}
            </div>

            <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <p className="text-[11px] text-slate-400">
                {historicalScans ? historicalScans.fileName : "Live Scan Session"}
              </p>
              <p className="mt-0.5 text-2xl font-extrabold text-emerald-300">
                {activeScannedItems.length}{" "}
                <span className="text-xs font-medium text-slate-400">
                  packet(s)
                </span>
              </p>
            </div>
          </div>

          <label className="mt-3 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950/80 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300">
            <FileUp className="h-3.5 w-3.5 text-emerald-400" />
            Override with Excel (.xlsx)
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleScannedOverrideFile(f);
                e.target.value = "";
              }}
              className="hidden"
            />
          </label>
        </section>

        {/* Card 2: Courier RTO Sheet Upload */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900 p-4 shadow-lg">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
                <Truck className="h-4 w-4" />
              </div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                2. Courier RTO Sheet
              </h2>
            </div>
            <FileSpreadsheet className="h-4 w-4 text-slate-500" />
          </div>

          <label
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingCourier(true);
            }}
            onDragLeave={() => setIsDraggingCourier(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingCourier(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void handleCourierFile(f);
            }}
            className={`mt-3 flex flex-1 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-3 py-4 text-center transition ${
              isDraggingCourier
                ? "border-emerald-400 bg-emerald-950/30"
                : "border-slate-700 bg-slate-950/60 hover:border-emerald-500/60"
            }`}
          >
            <UploadCloud className="h-6 w-6 text-emerald-400" />
            <span className="max-w-full truncate text-xs font-semibold text-slate-200">
              {courierSheet
                ? courierSheet.fileName
                : "Drop or Tap Courier Sheet"}
            </span>
            <span className="text-[10px] text-slate-500">
              {courierSheet
                ? `${courierSheet.rows.length} rows • Tap to replace`
                : "Delhivery, NimbusPost (.xlsx, .xls, .csv)"}
            </span>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleCourierFile(f);
                e.target.value = "";
              }}
              className="hidden"
            />
          </label>
        </section>
      </div>

      {parseError && (
        <p className="rounded-xl border border-red-500/40 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
          {parseError}
        </p>
      )}

      {/* Column Mapping + Run Comparison CTA */}
      {courierSheet && (
        <section className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="courier-awb-col"
              className="text-xs font-semibold text-slate-300"
            >
              Detected AWB Column:
            </label>
            <select
              id="courier-awb-col"
              value={selectedAwbCol}
              onChange={(e) => {
                setSelectedAwbCol(e.target.value);
                setResult(null);
              }}
              className="max-w-[60%] rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {courierSheet.headers.map((header) => (
                <option key={header} value={header}>
                  {header}
                </option>
              ))}
            </select>
          </div>

          {(orderIdCol || statusCol) && (
            <div className="flex flex-wrap gap-2 text-[11px] text-slate-400">
              {orderIdCol && (
                <span className="rounded-md bg-slate-800 px-2 py-0.5">
                  Order ID:{" "}
                  <strong className="text-slate-200">{orderIdCol}</strong>
                </span>
              )}
              {statusCol && (
                <span className="rounded-md bg-slate-800 px-2 py-0.5">
                  Status: <strong className="text-slate-200">{statusCol}</strong>
                </span>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleRunComparison()}
            disabled={progress.active || !selectedAwbCol}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-bold text-slate-950 shadow-md transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Play className="h-4 w-4 fill-current" />
            {progress.active ? "Running Comparison..." : "Run Comparison"}
          </button>

          {/* Animated Progress Bar */}
          {progress.active && (
            <div className="flex flex-col gap-1.5 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-emerald-300">
                  {progress.label}
                </span>
                <span className="font-mono text-slate-400">
                  {progress.percent}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-950">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-300 transition-all duration-200"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
            </div>
          )}
        </section>
      )}

      {/* Detailed Discrepancy Breakdown */}
      {result && !progress.active && (
        <>
          {/* 4 Summary Metric Badges */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-3">
              <span className="text-[11px] font-semibold text-slate-400">
                Courier AWBs
              </span>
              <p className="mt-1 text-2xl font-extrabold text-slate-100">
                {result.courierTotal}
              </p>
              <p className="text-[10px] text-slate-500">Total in sheet</p>
            </div>

            <button
              type="button"
              onClick={() => setFilterView("matched")}
              className={`rounded-2xl border p-3 text-left transition ${
                filterView === "matched"
                  ? "border-emerald-500 bg-emerald-950/50 ring-1 ring-emerald-500/40"
                  : "border-slate-800 bg-slate-900 hover:border-slate-700"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-emerald-300">
                  Matched
                </span>
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              </div>
              <p className="mt-1 text-2xl font-extrabold text-slate-100">
                {result.matched.length}
              </p>
              <p className="text-[10px] text-slate-400">Verified RTO</p>
            </button>

            <button
              type="button"
              onClick={() => setFilterView("dispute")}
              className={`rounded-2xl border p-3 text-left transition ${
                filterView === "dispute"
                  ? "border-red-500 bg-red-950/50 ring-1 ring-red-500/40"
                  : "border-slate-800 bg-slate-900 hover:border-slate-700"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-red-300">
                  Dispute
                </span>
                <AlertCircle className="h-3.5 w-3.5 text-red-400" />
              </div>
              <p className="mt-1 text-2xl font-extrabold text-slate-100">
                {result.dispute.length}
              </p>
              <p className="text-[10px] text-red-300/80">Not scanned</p>
            </button>

            <button
              type="button"
              onClick={() => setFilterView("extra")}
              className={`rounded-2xl border p-3 text-left transition ${
                filterView === "extra"
                  ? "border-amber-500 bg-amber-950/50 ring-1 ring-amber-500/40"
                  : "border-slate-800 bg-slate-900 hover:border-slate-700"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-amber-300">
                  Extra Scans
                </span>
                <HelpCircle className="h-3.5 w-3.5 text-amber-400" />
              </div>
              <p className="mt-1 text-2xl font-extrabold text-slate-100">
                {result.extra.length}
              </p>
              <p className="text-[10px] text-slate-400">Not in courier</p>
            </button>
          </div>

          {/* Search & Dedicated Dispute Export */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center gap-2 rounded-2xl border border-slate-800 bg-slate-900 px-3 py-2.5">
              <Search className="h-4 w-4 shrink-0 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search AWB or Order ID..."
                className="min-w-0 flex-1 bg-transparent font-mono text-xs text-slate-100 placeholder:font-sans placeholder:text-slate-500 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  exportDisputeReport(result.dispute, {
                    orderIdCol,
                    statusCol,
                    format: "xlsx",
                  })
                }
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-3 text-xs font-bold text-white shadow-md transition hover:bg-red-500"
              >
                <Download className="h-4 w-4" />
                Download Dispute Report (.xlsx)
              </button>
              <button
                type="button"
                onClick={() =>
                  exportDisputeReport(result.dispute, {
                    orderIdCol,
                    statusCol,
                    format: "csv",
                  })
                }
                className="inline-flex items-center justify-center rounded-xl border border-red-500/40 bg-red-950/40 px-3.5 py-3 text-xs font-semibold text-red-200 transition hover:bg-red-950/70"
              >
                .csv
              </button>
            </div>
          </div>

          {/* Filtered Breakdown Table */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <h3 className="text-sm font-semibold text-slate-100">
                {filterView === "dispute" &&
                  `Missing / Dispute (${filteredDispute.length})`}
                {filterView === "matched" &&
                  `Matched Scans (${filteredMatched.length})`}
                {filterView === "extra" &&
                  `Extra Scans (${filteredExtra.length})`}
              </h3>
              <span className="text-[11px] text-slate-400">
                Courier: {result.courierTotal}
              </span>
            </div>

            <ul className="max-h-80 divide-y divide-slate-800/80 overflow-y-auto">
              {filterView === "dispute" &&
                (filteredDispute.length === 0 ? (
                  <li className="px-4 py-8 text-center text-xs text-slate-400">
                    {normalizedQuery
                      ? "No matching dispute AWBs."
                      : `Zero disputes! All ${result.courierTotal} courier AWBs were physically received.`}
                  </li>
                ) : (
                  filteredDispute.map((d) => (
                    <li
                      key={d.awb}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-sm font-bold text-red-200">
                          {d.awb}
                        </p>
                        {(d.orderId || d.courierStatus) && (
                          <p className="mt-0.5 truncate text-[11px] text-slate-400">
                            {d.orderId ? `Order: ${d.orderId}` : ""}
                            {d.orderId && d.courierStatus ? " • " : ""}
                            {d.courierStatus
                              ? `Status: ${d.courierStatus}`
                              : ""}
                          </p>
                        )}
                      </div>
                      <span className="shrink-0 rounded-full bg-red-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-red-300 ring-1 ring-red-500/30">
                        Not Received
                      </span>
                    </li>
                  ))
                ))}

              {filterView === "matched" &&
                (filteredMatched.length === 0 ? (
                  <li className="px-4 py-8 text-center text-xs text-slate-400">
                    No matched packets found.
                  </li>
                ) : (
                  filteredMatched.map((m) => (
                    <li
                      key={m.awb}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-sm font-semibold text-emerald-200">
                          {m.awb}
                        </p>
                        {m.orderId && (
                          <p className="mt-0.5 truncate text-[11px] text-slate-400">
                            Order: {m.orderId}
                          </p>
                        )}
                      </div>
                      <span className="shrink-0 text-xs text-slate-400">
                        {m.scannedAt}
                      </span>
                    </li>
                  ))
                ))}

              {filterView === "extra" &&
                (filteredExtra.length === 0 ? (
                  <li className="px-4 py-8 text-center text-xs text-slate-400">
                    No extra unlisted scans.
                  </li>
                ) : (
                  filteredExtra.map((e) => (
                    <li
                      key={e.id || e.awb}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <span className="truncate font-mono text-sm font-semibold text-amber-200">
                        {e.awb}
                      </span>
                      <span className="shrink-0 text-xs text-slate-400">
                        {e.dateFormatted || "Scanned"}
                      </span>
                    </li>
                  ))
                ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
