"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Download, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { apiHeaders, apiUrl } from "@/lib/apiClient";

interface BatchSummary {
  batch_date: string;
  report_status: "REPORT_PENDING" | "PARTIAL_READY" | "REPORT_READY";
  total_scans: number;
  matched_ok: number;
  grace_wait: number;
  conflict_count: number;
  expired_unmatched: number;
  unsynced_sheet_count: number;
  last_updated_at: string;
}

function statusBadgeClass(status: BatchSummary["report_status"]): string {
  if (status === "REPORT_READY") {
    return "border-emerald-500/35 bg-emerald-500/10 text-emerald-300";
  }
  if (status === "PARTIAL_READY") {
    return "border-amber-500/35 bg-amber-500/10 text-amber-300";
  }
  return "border-slate-700 bg-slate-800/80 text-slate-300";
}

export default function BatchReportsCard() {
  const [batches, setBatches] = useState<BatchSummary[]>([]);
  const [panelBlockers, setPanelBlockers] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [deletingDate, setDeletingDate] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(apiUrl("/api/reports/batches"));
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        batches?: BatchSummary[];
        panelBlockers?: string[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || `Failed (${res.status}).`);
        return;
      }
      setBatches(Array.isArray(data.batches) ? data.batches : []);
      setPanelBlockers(Array.isArray(data.panelBlockers) ? data.panelBlockers : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const handleRunReconcile = async (force = false) => {
    if (running) return;
    setRunning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(apiUrl("/api/reconcile/run"), {
        method: "POST",
        headers: apiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(force ? { limit: 25, force: true } : { limit: 25 }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        checked?: number;
        matchedOk?: number;
        graceWait?: number;
        stillPending?: number;
        conflictStatus?: number;
        expiredUnmatched?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || `Reconcile failed (${res.status}).`);
        return;
      }
      const checked = data.checked ?? 0;
      if (checked > 0) {
        const pending = data.stillPending ?? data.graceWait ?? 0;
        setNotice(
          `${checked} checked · ${data.matchedOk ?? 0} ok · ${pending} pending · ${data.conflictStatus ?? 0} conflict`
        );
      }
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error.");
    } finally {
      setRunning(false);
    }
  };

  const handleClearBatch = async (batch: BatchSummary) => {
    if (deletingDate || batch.conflict_count > 0 || batch.report_status !== "REPORT_READY") {
      return;
    }
    const ok = window.confirm(
      `Clear settled batch ${batch.batch_date} (${batch.total_scans} scan(s)) from local scan_logs? Download CSV first if needed.`
    );
    if (!ok) return;

    setDeletingDate(batch.batch_date);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(apiUrl(`/api/reports/batches/${encodeURIComponent(batch.batch_date)}`), {
        method: "DELETE",
        headers: apiHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        deletedCount?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || `Delete failed (${res.status}).`);
        return;
      }
      setNotice(`Cleared ${data.deletedCount ?? 0} row(s) from ${batch.batch_date}.`);
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error.");
    } finally {
      setDeletingDate(null);
    }
  };

  return (
    <section className="rounded-xl border border-emerald-500/25 bg-emerald-950/15 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[11px] font-semibold text-emerald-300">
            Batch Reports
          </span>
          {panelBlockers.map((b) => (
            <span
              key={b}
              title={b}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300"
            >
              <AlertTriangle className="h-2.5 w-2.5" />
              {b}
            </span>
          ))}
          {batches.length === 0 && !loading && !error && (
            <span className="truncate text-[11px] text-slate-500">
              No batches yet
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleRunReconcile(false)}
            disabled={running || loading}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/80 px-2 py-1 text-[10px] font-semibold text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-50"
          >
            {running && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
            Reconcile (48h+)
          </button>
          <button
            type="button"
            onClick={() => void handleRunReconcile(true)}
            disabled={running || loading}
            title="Bypass the 48h grace window to check late-scanned packets now"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/70 px-2 py-1 text-[10px] font-medium text-slate-400 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-50"
          >
            Check Now
          </button>
          <a
            href={batches.length > 0 ? apiUrl("/api/reports/export") : undefined}
            aria-disabled={batches.length === 0}
            title={batches.length === 0 ? "No batches to export" : "Download CSV report"}
            className={`inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/80 px-2 py-1 text-[10px] font-semibold transition ${
              batches.length === 0
                ? "pointer-events-none text-slate-500 opacity-50"
                : "text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300"
            }`}
          >
            <Download className="h-2.5 w-2.5" />
            CSV
          </a>
          {batches.length > 0 && (
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              aria-label="Toggle Batch History"
              className="inline-flex h-6 w-6 items-center justify-center rounded-lg border border-slate-700 bg-slate-900/80 text-slate-400 transition hover:border-emerald-500/40 hover:text-emerald-300"
            >
              {historyOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadReports()}
            disabled={loading || running}
            aria-label="Refresh Batch Reports"
            className="inline-flex h-6 w-6 items-center justify-center rounded-lg border border-slate-700 bg-slate-900/80 text-slate-400 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {error && (
        <p className="mt-1.5 text-[11px] text-red-300">{error}</p>
      )}

      {notice && !error && (
        <p className="mt-1.5 text-[11px] text-emerald-300/90">{notice}</p>
      )}

      {batches.length > 0 && historyOpen && (
        <ul className="mt-2 flex flex-col gap-1.5 border-t border-slate-800/80 pt-2">
          {batches.map((b) => {
            const canClear = b.conflict_count === 0 && b.report_status === "REPORT_READY";
            return (
              <li
                key={b.batch_date}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/70 bg-slate-950/60 px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-2 font-mono text-slate-300">
                  <span className="font-semibold text-slate-100">{b.batch_date}</span>
                  <span className="text-slate-400">
                    {b.total_scans} total ·{" "}
                    <strong className="text-emerald-300">{b.matched_ok}</strong> ok ·{" "}
                    <strong className="text-amber-300">{b.conflict_count}</strong> conf ·{" "}
                    <strong className="text-red-300">{b.expired_unmatched}</strong> exp
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    className={`rounded-full border px-1.5 py-0.5 text-[9px] font-bold ${statusBadgeClass(
                      b.report_status
                    )}`}
                  >
                    {b.report_status}
                  </span>
                  <a
                    href={apiUrl(`/api/reports/export?date=${encodeURIComponent(b.batch_date)}`)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[9px] font-semibold text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300"
                  >
                    <Download className="h-2.5 w-2.5" />
                    CSV
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleClearBatch(b)}
                    disabled={!canClear || deletingDate === b.batch_date}
                    title={
                      canClear
                        ? `Clear settled batch ${b.batch_date}`
                        : "Only REPORT_READY batches with 0 conflicts can be cleared"
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-red-500/30 bg-red-950/20 px-1.5 py-0.5 text-[9px] font-semibold text-red-300 transition hover:bg-red-950/40 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {deletingDate === b.batch_date ? (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-2.5 w-2.5" />
                    )}
                    Clear Batch
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
