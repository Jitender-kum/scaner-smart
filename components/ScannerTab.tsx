"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  CameraOff,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FolderPlus,
  History,
  Keyboard,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { playDuplicateBuzz, playSuccessBeep } from "@/lib/audio";
import {
  buildSheetOpenUrl,
  isSheetLinked,
  SheetConfig,
} from "@/lib/sheetConfig";
import { ingestScanToLocalCache } from "@/lib/sheetSyncClient";
import {
  addScannedItem,
  clearScannedItems,
  deleteScannedItem,
  exportScansToExcel,
  generateDefaultBatchName,
  getActiveBatchName,
  normalizeAwb,
  saveActiveBatchName,
  ScannedItem,
  SyncStatus,
} from "@/lib/storage";

interface ScannerTabProps {
  items: ScannedItem[];
  step: "setup" | "scanning";
  sheetConfig: SheetConfig;
  syncing: boolean;
  onRunSync: (
    latestItems: ScannedItem[],
    includeFailed?: boolean,
    silent?: boolean
  ) => Promise<{ ok: boolean; message: string; skipped?: boolean }>;
  onStepChange: (step: "setup" | "scanning") => void;
  onItemsChange: (items: ScannedItem[]) => void;
  onProceedToCompare: () => void;
}

type ToastState =
  | { type: "success"; message: string }
  | { type: "warning"; message: string }
  | { type: "duplicate"; awb: string; time: string }
  | { type: "error"; message: string }
  | null;

const READER_ELEMENT_ID = "rto-barcode-reader";

function SyncBadge({ status }: { status: SyncStatus }) {
  if (status === "SYNCED") {
    return (
      <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
        SYNCED
      </span>
    );
  }
  if (status === "PENDING") {
    return (
      <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-300">
        PENDING
      </span>
    );
  }
  if (status === "FAILED") {
    return (
      <span className="rounded-md bg-red-500/20 px-1.5 py-0.5 text-[9px] font-bold text-red-300">
        FAILED
      </span>
    );
  }
  return (
    <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[9px] font-bold text-slate-400">
      LOCAL
    </span>
  );
}

export default function ScannerTab({
  items,
  step,
  sheetConfig,
  syncing,
  onRunSync,
  onStepChange,
  onItemsChange,
  onProceedToCompare,
}: ScannerTabProps) {
  const [activeBatchName, setActiveBatchName] = useState("");
  const [manualAwb, setManualAwb] = useState("");
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState>(null);
  const [toastVisible, setToastVisible] = useState(false);

  // Explicit end-of-batch confirmation & filename modals
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [confirmPushOpen, setConfirmPushOpen] = useState(false);
  const [backupPromptOpen, setBackupPromptOpen] = useState(false);
  const [backupSummary, setBackupSummary] = useState("");
  const [downloadPromptOpen, setDownloadPromptOpen] = useState(false);
  const [downloadFileName, setDownloadFileName] = useState("");

  const scannerRef = useRef<{
    stop: () => Promise<void>;
    clear: () => void;
  } | null>(null);
  const startingRef = useRef(false);
  const stoppingRef = useRef(false);
  const toastFadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScanTimestampsRef = useRef<Map<string, number>>(new Map());
  const deletingIdsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  const linked = isSheetLinked(sheetConfig);
  const pendingCount = items.filter(
    (i) => i.syncStatus === "PENDING" || (linked && i.syncStatus === "LOCAL")
  ).length;
  const failedCount = items.filter((i) => i.syncStatus === "FAILED").length;
  const unsyncedCount = pendingCount + failedCount;
  const openSheetUrl = buildSheetOpenUrl(sheetConfig);

  useEffect(() => {
    setActiveBatchName(getActiveBatchName());
  }, [step]);

  // Accidental exit / tab close protection while unsaved scans exist
  useEffect(() => {
    if (items.length === 0) return;

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [items.length]);

  const showToast = useCallback((nextToast: ToastState) => {
    if (toastFadeTimerRef.current) clearTimeout(toastFadeTimerRef.current);
    if (toastClearTimerRef.current) clearTimeout(toastClearTimerRef.current);

    setToast(nextToast);
    setToastVisible(true);

    toastFadeTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setToastVisible(false);
    }, 2400);

    toastClearTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setToast(null);
    }, 2700);
  }, []);

  const triggerHaptic = useCallback((pattern: number | number[]) => {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      try {
        navigator.vibrate(pattern);
      } catch {
        // Ignore unsupported vibration
      }
    }
  }, []);

  // Explicit push/retry only — NO automatic background debounced sync during scanning
  const runExplicitSync = useCallback(
    async (openBackupOnSuccess: boolean) => {
      if (!isSheetLinked(sheetConfig)) {
        showToast({
          type: "warning",
          message: "Link a Google Sheet from the Settings gear icon first.",
        });
        return;
      }
      const res = await onRunSync(items, true, false);
      if (res.skipped) return;

      if (res.ok) {
        showToast({ type: "success", message: res.message });
        if (openBackupOnSuccess && mountedRef.current) {
          setBackupSummary(res.message);
          setDownloadFileName(activeBatchName || generateDefaultBatchName());
          setBackupPromptOpen(true);
        }
      } else {
        showToast({ type: "error", message: res.message });
      }
    },
    [activeBatchName, items, onRunSync, sheetConfig, showToast]
  );

  const handleAwbDetected = useCallback(
    (rawValue: string, fromCamera = false) => {
      const awb = normalizeAwb(rawValue);
      if (!awb) return;

      if (fromCamera) {
        const now = Date.now();
        const lastSeen = lastScanTimestampsRef.current.get(awb) ?? 0;
        if (now - lastSeen < 2000) {
          return;
        }
        lastScanTimestampsRef.current.set(awb, now);
      }

      // Keep all scans in localStorage as PENDING (linked) or LOCAL (unlinked)
      const initialStatus: SyncStatus = isSheetLinked(sheetConfig)
        ? "PENDING"
        : "LOCAL";
      const result = addScannedItem(awb, initialStatus);

      if (result.status === "invalid") {
        playDuplicateBuzz();
        triggerHaptic([80, 40, 80]);
        showToast({ type: "warning", message: result.reason });
        return;
      }

      if (result.status === "duplicate") {
        playDuplicateBuzz();
        triggerHaptic([50, 50, 50]);
        showToast({
          type: "duplicate",
          awb,
          time: result.existing.scanTime,
        });
        return;
      }

      playSuccessBeep();
      triggerHaptic(120);

      onItemsChange(result.items);
      // Opt-in Part 1 backend ingest (no-op unless NEXT_PUBLIC_ENABLE_PART1_CACHE=true)
      void ingestScanToLocalCache({
        id: result.item.id,
        awb: result.item.awb,
        scannedAt: result.item.scannedAt,
      });
      showToast({
        type: "success",
        message: `Scanned: ${result.item.awb} at ${result.item.scanTime}`,
      });
    },
    [onItemsChange, sheetConfig, showToast, triggerHaptic]
  );

  const onScanDetectedRef = useRef(handleAwbDetected);
  useEffect(() => {
    onScanDetectedRef.current = handleAwbDetected;
  }, [handleAwbDetected]);

  const stopCamera = useCallback(async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    const instance = scannerRef.current;
    scannerRef.current = null;
    if (instance) {
      try {
        await instance.stop();
      } catch {
        // Ignore if already stopped
      }
      try {
        instance.clear();
      } catch {
        // Ignore clear errors
      }
    }
    stoppingRef.current = false;
    if (mountedRef.current) {
      setCameraActive(false);
      setCameraStarting(false);
    }
  }, []);

  const startCamera = useCallback(async () => {
    if (scannerRef.current || startingRef.current || stoppingRef.current) return;
    startingRef.current = true;
    setCameraStarting(true);
    setCameraError(null);

    try {
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import(
        "html5-qrcode"
      );

      if (!mountedRef.current) {
        startingRef.current = false;
        return;
      }

      const html5QrCode = new Html5Qrcode(READER_ELEMENT_ID, {
        formatsToSupport: [
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.EAN_13,
        ],
        verbose: false,
      });

      scannerRef.current = html5QrCode;

      const isPortrait =
        typeof window !== "undefined" &&
        window.innerHeight > window.innerWidth;

      await html5QrCode.start(
        { facingMode: "environment" },
        {
          fps: 20,
          qrbox: (viewfinderWidth, viewfinderHeight) => ({
            width: Math.min(320, Math.floor(viewfinderWidth * 0.85)),
            height: Math.min(140, Math.floor(viewfinderHeight * 0.48)),
          }),
          aspectRatio: isPortrait ? 4 / 3 : 16 / 9,
          videoConstraints: {
            facingMode: { ideal: "environment" },
          },
        },
        (decodedText) => {
          onScanDetectedRef.current(decodedText, true);
        },
        () => {
          // Per-frame decode miss is expected; ignore
        }
      );

      if (!mountedRef.current) {
        scannerRef.current = null;
        await html5QrCode.stop().catch(() => {});
        try {
          html5QrCode.clear();
        } catch {
          // Ignore clear errors after unmount
        }
        startingRef.current = false;
        return;
      }

      startingRef.current = false;
      setCameraActive(true);
      setCameraStarting(false);
    } catch (err) {
      scannerRef.current = null;
      startingRef.current = false;
      if (mountedRef.current) {
        setCameraActive(false);
        setCameraStarting(false);
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to access rear camera. Use manual input below.";
        setCameraError(msg);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (step === "scanning") {
      void startCamera();
    } else {
      void stopCamera();
    }

    return () => {
      mountedRef.current = false;
      if (toastFadeTimerRef.current) clearTimeout(toastFadeTimerRef.current);
      if (toastClearTimerRef.current) clearTimeout(toastClearTimerRef.current);
      void stopCamera();
    };
  }, [step, startCamera, stopCamera]);

  const handleStartNewBatch = () => {
    if (unsyncedCount > 0) {
      const ok = window.confirm(
        `Starting a fresh batch will clear ${unsyncedCount} unsynced scan(s) from this device. Tap Cancel and use "Resume Current Batch" to keep them.`
      );
      if (!ok) return;
    } else if (items.length > 0) {
      const ok = window.confirm(
        `Clear the current ${items.length} scanned item(s) and start a new batch?`
      );
      if (!ok) return;
    }

    const freshName = generateDefaultBatchName();
    clearScannedItems();
    onItemsChange([]);
    lastScanTimestampsRef.current.clear();
    saveActiveBatchName(freshName);
    setActiveBatchName(freshName);
    onStepChange("scanning");
  };

  const handleResumeBatch = () => {
    const currentName = getActiveBatchName();
    setActiveBatchName(currentName);
    onStepChange("scanning");
  };

  const handleSwitchToSetup = async () => {
    await stopCamera();
    onStepChange("setup");
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualAwb.trim()) return;
    handleAwbDetected(manualAwb, false);
    setManualAwb("");
  };

  const handleDeleteScan = (item: ScannedItem) => {
    const key = item.id || item.awb;
    if (deletingIdsRef.current.has(key)) return;
    deletingIdsRef.current.add(key);

    const normalized = normalizeAwb(item.awb);
    const updated = deleteScannedItem(normalized, item.id);
    lastScanTimestampsRef.current.delete(normalized);
    onItemsChange(updated);
    showToast({
      type: "warning",
      message: `Removed: ${normalized}`,
    });

    setTimeout(() => {
      deletingIdsRef.current.delete(key);
    }, 300);
  };

  const openDownloadPrompt = () => {
    setDownloadFileName(activeBatchName || generateDefaultBatchName());
    setDownloadPromptOpen(true);
  };

  // Non-destructive Excel export with explicit user-confirmed filename
  const executeExcelDownload = (rawName: string) => {
    const finalName = rawName.trim() || activeBatchName || generateDefaultBatchName();
    try {
      const exported = exportScansToExcel(items, finalName);
      if (!exported) return;
      saveActiveBatchName(finalName);
      setActiveBatchName(finalName);
      setDownloadPromptOpen(false);
      setBackupPromptOpen(false);
      showToast({
        type: "success",
        message: `Downloaded ${finalName}_scans.xlsx (local batch kept safe).`,
      });
    } catch (err) {
      showToast({
        type: "error",
        message:
          err instanceof Error
            ? err.message
            : "Excel export failed. Local scans preserved.",
      });
    }
  };

  const handleConfirmPush = async () => {
    setConfirmPushOpen(false);
    await runExplicitSync(true);
  };

  const handleConfirmedClearBatch = () => {
    clearScannedItems();
    lastScanTimestampsRef.current.clear();
    onItemsChange([]);
    setConfirmClearOpen(false);
    showToast({
      type: "warning",
      message: "Batch cleared from local storage.",
    });
  };

  const rollingPreview = items.slice(0, 4);

  return (
    <div className="flex flex-col gap-4">
      {/* Non-blocking Duplicate / Success / Error Toast Banner */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`flex items-center gap-3 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg transition-all duration-300 ${
            toastVisible
              ? "translate-y-0 opacity-100"
              : "-translate-y-1 opacity-0"
          } ${
            toast.type === "duplicate" || toast.type === "error"
              ? "border-red-500/70 bg-red-950/85 text-red-100"
              : toast.type === "warning"
                ? "border-amber-500/70 bg-amber-950/85 text-amber-100"
                : "border-emerald-500/70 bg-emerald-950/85 text-emerald-100"
          }`}
        >
          {toast.type === "duplicate" || toast.type === "error" ? (
            <AlertTriangle className="h-5 w-5 shrink-0 text-red-400" />
          ) : toast.type === "warning" ? (
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />
          ) : (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
          )}
          <div className="min-w-0 flex-1">
            {toast.type === "duplicate" ? (
              <p className="truncate">
                <span className="font-bold text-red-300">
                  Already Scanned at {toast.time}
                </span>{" "}
                <span className="font-mono text-xs text-red-200/80">
                  ({toast.awb})
                </span>
              </p>
            ) : (
              <p className="truncate font-medium">{toast.message}</p>
            )}
          </div>
        </div>
      )}

      {/* STEP 1: SIMPLE BATCH START SCREEN */}
      {step === "setup" && (
        <div className="flex flex-col gap-4 pt-2">
          {linked && (
            <section className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/20 px-3 py-2">
              <div className="min-w-0 text-[11px]">
                <span className="font-semibold text-emerald-300">
                  Sheet: {sheetConfig.tabName}
                </span>
                <span className="ml-2 text-slate-400">
                  {pendingCount > 0 ? `${pendingCount} pending` : ""}
                  {pendingCount > 0 && failedCount > 0 ? " • " : ""}
                  {failedCount > 0 ? `${failedCount} failed` : ""}
                  {pendingCount === 0 && failedCount === 0 ? "All synced" : ""}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void runExplicitSync(false)}
                  disabled={syncing || unsyncedCount === 0}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/20 px-2.5 py-1 text-[10px] font-bold text-emerald-300 transition hover:bg-emerald-500/30 disabled:opacity-50"
                >
                  {syncing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  Sync
                </button>
                {openSheetUrl && (
                  <a
                    href={openSheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open Linked Sheet"
                    className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </section>
          )}

          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-xl">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
                <FolderPlus className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-100">
                  Start RTO Scanning
                </h2>
                <p className="text-xs text-slate-400">
                  {linked
                    ? "Scans stay safe locally until you tap Push to Sheet."
                    : "Scans save locally — download Excel anytime."}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleStartNewBatch}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3.5 text-sm font-bold text-slate-950 shadow-lg transition hover:bg-emerald-400"
            >
              Start New Batch
              <ArrowRight className="h-4 w-4" />
            </button>
          </section>

          {items.length > 0 && (
            <button
              type="button"
              onClick={handleResumeBatch}
              className="flex items-center justify-between gap-3 rounded-2xl border border-amber-500/45 bg-amber-950/30 px-4 py-4 text-left shadow-lg transition hover:bg-amber-950/50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-300">
                  <History className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-amber-200">
                    Resume Current Batch ({items.length} packets
                    {unsyncedCount > 0 ? `, ${unsyncedCount} unsynced` : ""})
                  </p>
                  <p className="truncate font-mono text-[11px] text-amber-300/80">
                    {activeBatchName}
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-amber-300" />
            </button>
          )}
        </div>
      )}

      {/* STEP 2: FOCUSED SCANNER SCREEN */}
      {step === "scanning" && (
        <>
          {/* Compact Active Batch Header Bar */}
          <section className="flex items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-900 px-3.5 py-2.5 shadow-sm">
            <div className="flex min-w-0 items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 shrink-0 text-emerald-400" />
              <span className="truncate font-mono text-xs font-bold text-slate-100">
                Active Batch
              </span>
              <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                {items.length}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void handleSwitchToSetup()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300"
            >
              <ArrowLeft className="h-3 w-3" />
              Back
            </button>
          </section>

          {/* Compact Linked Sheet Sync Strip (manual retry / open only) */}
          {linked && (
            <section className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/20 px-3 py-2">
              <div className="min-w-0 text-[11px]">
                <span className="font-semibold text-emerald-300">
                  Sheet: {sheetConfig.tabName}
                </span>
                <span className="ml-2 text-slate-400">
                  {pendingCount > 0 ? `${pendingCount} pending` : ""}
                  {pendingCount > 0 && failedCount > 0 ? " • " : ""}
                  {failedCount > 0 ? `${failedCount} failed` : ""}
                  {pendingCount === 0 && failedCount === 0 ? "All synced" : ""}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void runExplicitSync(false)}
                  disabled={syncing || unsyncedCount === 0}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/20 px-2.5 py-1 text-[10px] font-bold text-emerald-300 transition hover:bg-emerald-500/30 disabled:opacity-50"
                >
                  {syncing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  Retry Sync
                </button>
                {openSheetUrl && (
                  <a
                    href={openSheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open Linked Sheet"
                    className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </section>
          )}

          {/* Camera Viewfinder Card */}
          <section className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2.5 w-2.5 rounded-full ${
                    cameraActive
                      ? "animate-pulse bg-emerald-400"
                      : "bg-slate-500"
                  }`}
                />
                <span className="text-xs font-semibold text-slate-100">
                  {cameraStarting
                    ? "Starting Rear Camera..."
                    : cameraActive
                      ? "Live 1D Barcode Scanner"
                      : "Camera Paused"}
                </span>
              </div>

              <button
                type="button"
                onClick={() =>
                  cameraActive ? void stopCamera() : void startCamera()
                }
                disabled={cameraStarting}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  cameraActive
                    ? "bg-slate-800 text-slate-200 hover:bg-slate-700"
                    : "bg-emerald-500 text-slate-950 hover:bg-emerald-400"
                } disabled:opacity-50`}
              >
                {cameraActive ? (
                  <>
                    <CameraOff className="h-3.5 w-3.5" />
                    Pause
                  </>
                ) : (
                  <>
                    <Camera className="h-3.5 w-3.5" />
                    Start Camera
                  </>
                )}
              </button>
            </div>

            <div className="relative aspect-video w-full bg-slate-950">
              <div id={READER_ELEMENT_ID} className="h-full w-full" />

              {cameraActive && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="relative h-28 w-4/5 max-w-xs rounded-lg border border-emerald-400/30">
                    <span className="absolute -left-0.5 -top-0.5 h-5 w-5 rounded-tl-md border-l-2 border-t-2 border-emerald-400" />
                    <span className="absolute -right-0.5 -top-0.5 h-5 w-5 rounded-tr-md border-r-2 border-t-2 border-emerald-400" />
                    <span className="absolute -bottom-0.5 -left-0.5 h-5 w-5 rounded-bl-md border-b-2 border-l-2 border-emerald-400" />
                    <span className="absolute -bottom-0.5 -right-0.5 h-5 w-5 rounded-br-md border-b-2 border-r-2 border-emerald-400" />
                    <div className="absolute inset-x-3 top-1/2 h-0.5 -translate-y-1/2 bg-emerald-400/80 shadow-[0_0_8px_#10b981]" />
                  </div>
                </div>
              )}

              {!cameraActive && !cameraStarting && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center">
                  <CameraOff className="h-8 w-8 text-slate-500" />
                  <p className="text-xs text-slate-400">
                    {cameraError
                      ? cameraError
                      : "Camera is paused. Tap Start Camera or enter AWB manually."}
                  </p>
                </div>
              )}
            </div>
            <div className="bg-slate-900/90 px-4 py-1.5 text-[11px] text-slate-400">
              Code 128, Code 39 &amp; EAN-13 • Manual end-of-batch push
            </div>
          </section>

          {/* Manual AWB Entry */}
          <form
            onSubmit={handleManualSubmit}
            className="flex items-center gap-2 rounded-2xl border border-slate-800 bg-slate-900 p-3 shadow-sm"
          >
            <Keyboard className="h-5 w-5 shrink-0 text-slate-400" />
            <input
              type="text"
              value={manualAwb}
              onChange={(e) => setManualAwb(e.target.value.toUpperCase())}
              placeholder="Manual AWB / Tracking ID..."
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent font-mono text-sm text-slate-100 placeholder:font-sans placeholder:text-slate-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!manualAwb.trim()}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
              Add
            </button>
          </form>

          {/* Live Scan Feed (Last 4) */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/90 p-3.5 shadow-lg">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-emerald-400" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Live Scan Feed (Last 4)
                </h2>
              </div>
              <span className="text-[11px] text-slate-400">
                Total:{" "}
                <strong className="text-emerald-300">{items.length}</strong>
              </span>
            </div>

            {rollingPreview.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/60 px-3 py-4 text-center text-xs text-slate-500">
                Ready to scan. Recent 4 packets will appear here.
              </div>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {rollingPreview.map((item, idx) => (
                  <li
                    key={item.id || item.awb}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 transition-all duration-300 ${
                      idx === 0
                        ? "border-emerald-500/60 bg-emerald-950/40 shadow-[0_0_12px_rgba(16,185,129,0.12)]"
                        : "border-slate-800/90 bg-slate-950/70 opacity-85"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {idx === 0 && (
                        <span className="shrink-0 rounded-md bg-emerald-500 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-slate-950">
                          Latest
                        </span>
                      )}
                      <span className="truncate font-mono text-xs font-bold text-slate-100">
                        {item.awb}
                      </span>
                      <SyncBadge status={item.syncStatus} />
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="font-mono text-[11px] text-slate-400">
                        {item.scanTime}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteScan(item);
                        }}
                        aria-label={`Delete ${item.awb}`}
                        title={`Delete ${item.awb}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-red-500/15 hover:text-red-400 active:scale-95"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* End-of-Batch Action Bar: Push to Sheet + Download Excel */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => {
                if (!linked) {
                  showToast({
                    type: "warning",
                    message: "Link a Google Sheet from the Settings gear icon first.",
                  });
                  return;
                }
                setConfirmPushOpen(true);
              }}
              disabled={items.length === 0 || syncing}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-3 text-xs font-bold text-slate-950 shadow-md transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {syncing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CloudUpload className="h-4 w-4" />
              )}
              {syncing ? "Pushing..." : "Push to Sheet"}
            </button>

              <button
                type="button"
                onClick={openDownloadPrompt}
                disabled={items.length === 0}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-800 px-3 py-3 text-xs font-semibold text-emerald-300 ring-1 ring-emerald-500/40 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Download className="h-4 w-4" />
                Download Excel
              </button>
            </div>

          {items.length === 0 && (
            <p className="text-center text-[11px] text-slate-500">
              Scan or add at least 1 AWB to enable Push to Sheet &amp; Download Excel.
            </p>
          )}

          <div className="flex items-center justify-between gap-2">
            {items.length > 0 ? (
              <button
                type="button"
                onClick={() => setConfirmClearOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-950/20 px-3.5 py-2 text-xs font-semibold text-red-300 transition hover:bg-red-950/40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Batch ({items.length})
              </button>
            ) : (
              <span />
            )}

            <button
              type="button"
              onClick={onProceedToCompare}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-300"
            >
              Compare
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </>
      )}

      {/* Confirm Push to Sheet Modal */}
      {confirmPushOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
            <div className="flex items-center gap-2.5 text-emerald-300">
              <CloudUpload className="h-5 w-5 shrink-0" />
              <h3 className="text-base font-bold">Push to Google Sheet?</h3>
            </div>
            <p className="mt-2 text-xs text-slate-300">
              Push{" "}
              <strong>
                {unsyncedCount > 0 ? unsyncedCount : items.length}
              </strong>{" "}
              scan(s) to linked tab{" "}
              <span className="font-mono text-emerald-300">
                {sheetConfig.tabName}
              </span>
              ? Existing AWBs are deduped safely and local scans are never
              cleared.
            </p>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmPushOpen(false)}
                className="flex-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmPush()}
                disabled={syncing}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {syncing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {syncing ? "Pushing..." : "Push Now"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Post-Push Optional Excel Backup Prompt */}
      {backupPromptOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-sm rounded-2xl border border-emerald-500/40 bg-slate-900 p-5 shadow-2xl">
            <div className="flex items-center gap-2.5 text-emerald-300">
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <h3 className="text-base font-bold">Sheet Push Complete</h3>
            </div>
            <p className="mt-1.5 text-xs text-slate-300">{backupSummary}</p>
            <p className="mt-3 text-xs font-semibold text-slate-200">
              Also download an Excel backup copy?
            </p>
            <input
              type="text"
              value={downloadFileName}
              onChange={(e) => setDownloadFileName(e.target.value)}
              placeholder="RTO_Batch_DDMMYYYY_HHMM"
              className="mt-2 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setBackupPromptOpen(false)}
                className="flex-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                No, Done
              </button>
              <button
                type="button"
                onClick={() => executeExcelDownload(downloadFileName)}
                className="flex-1 rounded-xl bg-emerald-500 px-3 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
              >
                Download .xlsx
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Download Excel Filename Prompt (Non-destructive) */}
      {downloadPromptOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
            <div className="flex items-center gap-2.5 text-emerald-300">
              <Download className="h-5 w-5 shrink-0" />
              <h3 className="text-base font-bold">Download Excel Backup</h3>
            </div>
            <p className="mt-1.5 text-xs text-slate-400">
              Saves as <span className="font-mono text-slate-200">{downloadFileName.trim() || "RTO_Batch"}_scans.xlsx</span> without clearing local scans.
            </p>
            <input
              type="text"
              value={downloadFileName}
              onChange={(e) => setDownloadFileName(e.target.value)}
              placeholder="RTO_Batch_DDMMYYYY_HHMM"
              className="mt-3 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDownloadPromptOpen(false)}
                className="flex-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => executeExcelDownload(downloadFileName)}
                className="flex-1 rounded-xl bg-emerald-500 px-3 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
              >
                Download
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Clear Batch Modal */}
      {confirmClearOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
            <div className="flex items-center gap-2.5 text-red-300">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h3 className="text-base font-bold">Clear Current Batch?</h3>
            </div>
            <p className="mt-2 text-xs text-slate-300">
              This will permanently remove <strong>{items.length}</strong>{" "}
              scanned packet(s) from this device&apos;s local storage.
            </p>
            {unsyncedCount > 0 && (
              <p className="mt-2 rounded-lg border border-amber-500/40 bg-amber-950/50 px-3 py-2 text-xs font-semibold text-amber-200">
                Warning: {unsyncedCount} scan(s) are NOT yet synced to Google
                Sheets. Download Excel first if you need a backup.
              </p>
            )}
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmClearOpen(false)}
                className="flex-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmedClearBatch}
                className="flex-1 rounded-xl bg-red-600 px-3 py-2.5 text-xs font-bold text-white hover:bg-red-500"
              >
                Yes, Clear Batch
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
