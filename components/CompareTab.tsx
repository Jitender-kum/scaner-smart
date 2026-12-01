"use client";

import React, { useMemo, useState } from "react";
import * as XLSX from "xlsx";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileUp,
  HelpCircle,
  PackageCheck,
  Search,
  Upload,
} from "lucide-react";
import {
  formatDateDDMMYYYY,
  normalizeAwb,
  ScannedItem,
} from "@/lib/storage";

interface CompareTabProps {
  items: ScannedItem[];
}

type FilterView = "dispute" | "matched" | "extra";

interface ParsedSheet {
  fileName: string;
  headers: string[];
  rows: Record<string, unknown>[];
}

const AWB_KEYWORDS = [
  "awb",
  "waybill",
  "tracking",
  "airway",
  "cn no",
  "docket",
  "barcode",
];

const ORDER_ID_KEYWORDS = [
  "order id",
  "order_id",
  "order no",
  "order number",
  "orderid",
  "reference",
];

const STATUS_KEYWORDS = [
  "rto status",
  "shipment status",
  "current status",
  "status",
];

function cleanCourierAwb(raw: unknown): string {
  return normalizeAwb(String(raw ?? ""));
}

function detectColumn(
  headers: string[],
  keywords: string[],
  fallback = ""
): string {
  for (const kw of keywords) {
    const match = headers.find((h) => h.toLowerCase().includes(kw));
    if (match) return match;
  }
  return fallback;
}

function serializeRowInfo(row: Record<string, unknown>): string {
  return Object.entries(row)
    .filter(([, val]) => String(val ?? "").trim() !== "")
    .map(([key, val]) => `${key}: ${String(val).trim()}`)
    .join(" | ");
}

export default function CompareTab({ items }: CompareTabProps) {
  const [sheet, setSheet] = useState<ParsedSheet | null>(null);
  const [selectedAwbCol, setSelectedAwbCol] = useState<string>("");
  const [orderIdCol, setOrderIdCol] = useState<string>("");
  const [statusCol, setStatusCol] = useState<string>("");
  const [filterView, setFilterView] = useState<FilterView>("dispute");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [parseError, setParseError] = useState<string | null>(null);

  const [historicalScans, setHistoricalScans] = useState<{
    fileName: string;
    items: ScannedItem[];
  } | null>(null);

  // Use either optional uploaded historical scanned sheet or live localStorage session
  const scannedMap = useMemo(() => {
    const source = historicalScans ? historicalScans.items : items;
    const map = new Map<string, ScannedItem>();
    for (const item of source) {
      const key = cleanCourierAwb(item.awb);
      if (key && !map.has(key)) {
        map.set(key, { ...item, awb: key });
      }
    }
    return map;
  }, [items, historicalScans]);

  const handleHistoricalScannedUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: "array" });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) throw new Error("No sheets found in file.");
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
        workbook.Sheets[firstSheetName],
        { defval: "" }
      );
      if (rows.length === 0) throw new Error("Uploaded scanned file is empty.");

      const headers = Object.keys(rows[0]);
      const awbCol = detectColumn(headers, AWB_KEYWORDS, headers[0] || "");
      const dateCol = detectColumn(headers, ["scan date", "date"], "");
      const timeCol = detectColumn(headers, ["scan time", "time"], "");

      const parsed: ScannedItem[] = [];
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const awb = cleanCourierAwb(row[awbCol]);
        if (!awb) continue;
        const scanDate = dateCol ? String(row[dateCol] ?? "").trim() : "";
        const scanTime = timeCol ? String(row[timeCol] ?? "").trim() : "";
        parsed.push({
          id: `${awb}-${i}`,
          awb,
          scannedAt: "",
          scanDate,
          scanTime,
          dateFormatted: `${scanDate} ${scanTime}`.trim() || "Imported",
          status: "RECEIVED",
        });
      }
      setHistoricalScans({ fileName: file.name, items: parsed });
    } catch (err) {
      setParseError(
        err instanceof Error
          ? err.message
          : "Failed to parse historical scanned Excel file."
      );
    } finally {
      e.target.value = "";
    }
  };

  const handleCourierFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: "array" });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        setParseError("No sheets found in uploaded file.");
        return;
      }

      const worksheet = workbook.Sheets[firstSheetName];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(worksheet, {
        defval: "",
      });

      if (rows.length === 0) {
        setParseError("The uploaded courier sheet is empty.");
        return;
      }

      const headers = Object.keys(rows[0]);
      setSheet({ fileName: file.name, headers, rows });
      setSelectedAwbCol(detectColumn(headers, AWB_KEYWORDS, headers[0] || ""));
      setOrderIdCol(detectColumn(headers, ORDER_ID_KEYWORDS, ""));
      setStatusCol(detectColumn(headers, STATUS_KEYWORDS, ""));
      setFilterView("dispute");
      setSearchQuery("");
    } catch (err) {
      setParseError(
        err instanceof Error ? err.message : "Failed to parse Excel/CSV file."
      );
    } finally {
      e.target.value = "";
    }
  };

  const comparison = useMemo(() => {
    if (!sheet || !selectedAwbCol) return null;

    const courierMap = new Map<string, Record<string, unknown>>();
    for (const row of sheet.rows) {
      const awb = cleanCourierAwb(row[selectedAwbCol]);
      if (awb && !courierMap.has(awb)) {
        courierMap.set(awb, row);
      }
    }

    const dispute: {
      awb: string;
      orderId: string;
      courierStatus: string;
      row: Record<string, unknown>;
    }[] = [];
    const matched: {
      awb: string;
      orderId: string;
      courierStatus: string;
      scannedAt: string;
    }[] = [];
    const extra: ScannedItem[] = [];

    for (const [awb, row] of courierMap.entries()) {
      const orderId = orderIdCol ? String(row[orderIdCol] ?? "").trim() : "";
      const courierStatus = statusCol ? String(row[statusCol] ?? "").trim() : "";
      const scan = scannedMap.get(awb);

      if (scan) {
        matched.push({
          awb,
          orderId,
          courierStatus,
          scannedAt: scan.dateFormatted || "Scanned",
        });
      } else {
        dispute.push({ awb, orderId, courierStatus, row });
      }
    }

    for (const [awb, scan] of scannedMap.entries()) {
      if (!courierMap.has(awb)) {
        extra.push(scan);
      }
    }

    return { dispute, matched, extra, courierTotal: courierMap.size };
  }, [sheet, selectedAwbCol, orderIdCol, statusCol, scannedMap]);

  const normalizedQuery = cleanCourierAwb(searchQuery);

  const filteredDispute = useMemo(() => {
    if (!comparison) return [];
    if (!normalizedQuery) return comparison.dispute;
    return comparison.dispute.filter(
      (d) =>
        d.awb.includes(normalizedQuery) ||
        d.orderId.toUpperCase().includes(normalizedQuery)
    );
  }, [comparison, normalizedQuery]);

  const filteredMatched = useMemo(() => {
    if (!comparison) return [];
    if (!normalizedQuery) return comparison.matched;
    return comparison.matched.filter(
      (m) =>
        m.awb.includes(normalizedQuery) ||
        m.orderId.toUpperCase().includes(normalizedQuery)
    );
  }, [comparison, normalizedQuery]);

  const filteredExtra = useMemo(() => {
    if (!comparison) return [];
    if (!normalizedQuery) return comparison.extra;
    return comparison.extra.filter((e) => e.awb.includes(normalizedQuery));
  }, [comparison, normalizedQuery]);

  const exportDisputeSheet = (format: "xlsx" | "csv") => {
    if (!comparison) return;
    const checkedDate = formatDateDDMMYYYY(new Date());

    const disputeRows = comparison.dispute.map((d, idx) => ({
      "#": idx + 1,
      "AWB Number": d.awb,
      ...(orderIdCol ? { "Order ID": d.orderId } : {}),
      ...(statusCol ? { "Courier Status": d.courierStatus } : {}),
      "Courier Sheet Row Info": serializeRowInfo(d.row),
      "Dispute Reason": "Marked RTO by Courier - Not Physically Received",
      "Checked Date": checkedDate,
    }));

    const ws = XLSX.utils.json_to_sheet(
      disputeRows.length
        ? disputeRows
        : [
            {
              "AWB Number": "NONE",
              "Dispute Reason":
                "All courier RTO packets were physically received",
              "Checked Date": checkedDate,
            },
          ]
    );
    ws["!cols"] = [
      { wch: 6 },
      { wch: 24 },
      ...(orderIdCol ? [{ wch: 18 }] : []),
      ...(statusCol ? [{ wch: 18 }] : []),
      { wch: 48 },
      { wch: 46 },
      { wch: 22 },
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "RTO_Disputes");

    const today = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `rto-dispute-sheet-${today}.${format}`, {
      bookType: format,
    });
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Physically Scanned Source Card */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 px-4 py-3 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <PackageCheck className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xs font-medium text-slate-400">
              Physically Scanned Source
            </p>
            <p className="text-base font-bold text-slate-100">
              {scannedMap.size} packet(s){" "}
              <span className="text-xs font-normal text-slate-400">
                {historicalScans
                  ? `(${historicalScans.fileName})`
                  : "(Live Session)"}
              </span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {historicalScans && (
            <button
              type="button"
              onClick={() => setHistoricalScans(null)}
              className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Use Live
            </button>
          )}
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300">
            <FileUp className="h-3.5 w-3.5 text-emerald-400" />
            Upload Scanned (.xlsx)
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => void handleHistoricalScannedUpload(e)}
              className="hidden"
            />
          </label>
        </div>
      </section>

      {/* Courier RTO File Uploader */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4 shadow-lg">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Courier RTO Sheet Upload
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Delhivery, NimbusPost, Shiprocket, Shadowfax (.csv, .xlsx, .xls)
            </p>
          </div>
          <FileSpreadsheet className="h-5 w-5 shrink-0 text-emerald-400" />
        </div>

        <label className="mt-3 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-700 bg-slate-950/60 px-4 py-5 text-center transition hover:border-emerald-500/60 hover:bg-slate-950">
          <Upload className="h-6 w-6 text-emerald-400" />
          <span className="text-xs font-semibold text-slate-200">
            {sheet
              ? `Loaded: ${sheet.fileName} (${sheet.rows.length} rows)`
              : "Tap to Upload Courier RTO Sheet"}
          </span>
          <span className="text-[11px] text-slate-500">
            Smart-detects AWB, Waybill, Tracking, Order ID &amp; Status columns
          </span>
          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={(e) => void handleCourierFileChange(e)}
            className="hidden"
          />
        </label>

        {parseError && (
          <p className="mt-3 rounded-lg border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs text-red-200">
            {parseError}
          </p>
        )}

        {sheet && (
          <div className="mt-4 flex flex-col gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-slate-300">
                AWB Column:
              </label>
              <select
                value={selectedAwbCol}
                onChange={(e) => setSelectedAwbCol(e.target.value)}
                className="max-w-[60%] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {sheet.headers.map((header) => (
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
                    Status:{" "}
                    <strong className="text-slate-200">{statusCol}</strong>
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 3-Way Comparison KPIs & Tabs */}
      {comparison && (
        <>
          <div className="grid grid-cols-3 gap-2.5">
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
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              </div>
              <p className="mt-1 text-2xl font-extrabold text-slate-100">
                {comparison.matched.length}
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
                <AlertCircle className="h-4 w-4 text-red-400" />
              </div>
              <p className="mt-1 text-2xl font-extrabold text-slate-100">
                {comparison.dispute.length}
              </p>
              <p className="text-[10px] text-red-300/80">Missing in WH</p>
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
                <HelpCircle className="h-4 w-4 text-amber-400" />
              </div>
              <p className="mt-1 text-2xl font-extrabold text-slate-100">
                {comparison.extra.length}
              </p>
              <p className="text-[10px] text-slate-400">Not in sheet</p>
            </button>
          </div>

          {/* Search Filter + Prominent Dispute Export */}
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

            {filterView === "dispute" && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => exportDisputeSheet("xlsx")}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-xs font-bold text-white shadow-md transition hover:bg-red-500"
                >
                  <Download className="h-4 w-4" />
                  Export Dispute Sheet (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={() => exportDisputeSheet("csv")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/40 bg-red-950/40 px-3.5 py-2.5 text-xs font-semibold text-red-200 transition hover:bg-red-950/70"
                >
                  .csv
                </button>
              </div>
            )}
          </div>

          {/* Detailed List */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <h3 className="text-sm font-semibold text-slate-100">
                {filterView === "dispute" &&
                  `Missing / Dispute Packets (${filteredDispute.length})`}
                {filterView === "matched" &&
                  `Matched Packets (${filteredMatched.length})`}
                {filterView === "extra" &&
                  `Extra / Unlisted Scans (${filteredExtra.length})`}
              </h3>
              <span className="text-[11px] text-slate-400">
                Courier Total: {comparison.courierTotal}
              </span>
            </div>

            <ul className="max-h-80 divide-y divide-slate-800/80 overflow-y-auto">
              {filterView === "dispute" &&
                (filteredDispute.length === 0 ? (
                  <li className="px-4 py-8 text-center text-xs text-slate-400">
                    {normalizedQuery
                      ? "No matching dispute AWBs."
                      : `Zero disputes! All ${comparison.courierTotal} courier AWBs were physically received.`}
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
                      key={`${e.awb}-${e.dateFormatted}`}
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
