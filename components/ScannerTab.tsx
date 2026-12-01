"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  CameraOff,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileUp,
  FolderPlus,
  History,
  Keyboard,
  Layers,
  Plus,
  Trash2,
} from "lucide-react";
import { playDuplicateBuzz, playSuccessBeep } from "@/lib/audio";
import {
  addScannedItem,
  clearScannedItems,
  deleteScannedItem,
  exportScansToExcel,
  generateDefaultBatchName,
  getActiveBatchName,
  importScansFromExcel,
  normalizeAwb,
  saveActiveBatchName,
  ScannedItem,
} from "@/lib/storage";

interface ScannerTabProps {
  items: ScannedItem[];
  step: "setup" | "scanning";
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

export default function ScannerTab({
  items,
  step,
  onStepChange,
  onItemsChange,
  onProceedToCompare,
}: ScannerTabProps) {
  const [draftBatchName, setDraftBatchName] = useState("");
  const [activeBatchName, setActiveBatchName] = useState("");
  const [previousBatchName, setPreviousBatchName] = useState("");
  const [importedInSetup, setImportedInSetup] = useState(false);

  const [manualAwb, setManualAwb] = useState("");
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState>(null);
  const [toastVisible, setToastVisible] = useState(false);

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

  useEffect(() => {
    const storedBatch = getActiveBatchName();
    setPreviousBatchName(storedBatch);
    setActiveBatchName(storedBatch);
    setDraftBatchName(
      step === "setup" ? generateDefaultBatchName() : storedBatch
    );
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
    }, 2200);

    toastClearTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setToast(null);
    }, 2500);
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

      const result = addScannedItem(awb);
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
      showToast({
        type: "success",
        message: `Scanned: ${result.item.awb} at ${result.item.scanTime}`,
      });
    },
    [onItemsChange, showToast, triggerHaptic]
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

  const handleImportInSetup = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      clearScannedItems();
      const res = await importScansFromExcel(file);
      onItemsChange(res.items);
      setImportedInSetup(true);
      showToast({
        type: "success",
        message: `Loaded ${res.added} AWB(s) into new batch.`,
      });
    } catch (err) {
      showToast({
        type: "error",
        message:
          err instanceof Error
            ? err.message
            : "Failed to import Excel/CSV file.",
      });
    } finally {
      e.target.value = "";
    }
  };

  const handleCreateAndStart = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftBatchName.trim();
    if (!trimmed) {
      showToast({
        type: "error",
        message: "Please enter a Batch / File Name first.",
      });
      return;
    }

    if (!importedInSetup) {
      clearScannedItems();
      onItemsChange([]);
    }
    lastScanTimestampsRef.current.clear();
    saveActiveBatchName(trimmed);
    setActiveBatchName(trimmed);
    setPreviousBatchName(trimmed);
    setImportedInSetup(false);
    onStepChange("scanning");
  };

  const handleResumePrevious = () => {
    const resumedName = previousBatchName.trim() || generateDefaultBatchName();
    saveActiveBatchName(resumedName);
    setActiveBatchName(resumedName);
    setImportedInSetup(false);
    onStepChange("scanning");
  };

  const handleSwitchToSetup = async () => {
    await stopCamera();
    setImportedInSetup(false);
    setDraftBatchName(generateDefaultBatchName());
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

  const handleDownloadExcel = () => {
    try {
      const exported = exportScansToExcel(items, activeBatchName);
      if (!exported) return;
      lastScanTimestampsRef.current.clear();
      onItemsChange([]);
      showToast({
        type: "success",
        message: `Downloaded ${activeBatchName}_scans.xlsx & cleared session.`,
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

      {/* STEP 1: BATCH SETUP SCREEN */}
      {step === "setup" && (
        <div className="flex flex-col gap-4 pt-2">
          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-xl">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
                <FolderPlus className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-100">
                  New RTO Scan Batch
                </h2>
                <p className="text-xs text-slate-400">
                  Name your Excel batch file before starting the camera
                </p>
              </div>
            </div>

            <form
              onSubmit={handleCreateAndStart}
              className="mt-5 flex flex-col gap-4"
            >
              <div>
                <label
                  htmlFor="setup-batch-name"
                  className="mb-1.5 block text-xs font-semibold text-slate-300"
                >
                  File / Batch Name
                </label>
                <input
                  id="setup-batch-name"
                  type="text"
                  value={draftBatchName}
                  onChange={(e) => setDraftBatchName(e.target.value)}
                  placeholder="RTO_Batch_DDMMYYYY_HHMM"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-3 font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Exports as{" "}
                  <span className="font-mono text-slate-300">
                    {draftBatchName.trim() || "RTO_Batch"}_scans.xlsx
                  </span>
                </p>
              </div>

              <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-slate-950/60 px-4 py-3 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300">
                <FileUp className="h-4 w-4 text-emerald-400" />
                {importedInSetup
                  ? `Imported ${items.length} AWB(s) — Tap to Replace`
                  : "Import Existing Scanned Excel (.xlsx / .csv)"}
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={(e) => void handleImportInSetup(e)}
                  className="hidden"
                />
              </label>

              <button
                type="submit"
                disabled={!draftBatchName.trim()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3.5 text-sm font-bold text-slate-950 shadow-lg transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Create File &amp; Start Scanning
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>
          </section>

          {items.length > 0 && !importedInSetup && (
            <button
              type="button"
              onClick={handleResumePrevious}
              className="flex items-center justify-between gap-3 rounded-2xl border border-amber-500/45 bg-amber-950/30 px-4 py-4 text-left shadow-lg transition hover:bg-amber-950/50"
            >
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-300">
                  <History className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-amber-200">
                    Resume Previous Unsaved Session ({items.length} packets)
                  </p>
                  <p className="truncate font-mono text-[11px] text-amber-300/80">
                    Batch: {previousBatchName}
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
                {activeBatchName}.xlsx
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
              New Batch
            </button>
          </section>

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
              Code 128, Code 39 &amp; EAN-13 • 2s debounce &amp; duplicate guard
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
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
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

          {/* Bottom Focused Action Bar */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleDownloadExcel}
              disabled={items.length === 0}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-800 px-3 py-3 text-xs font-semibold text-emerald-300 ring-1 ring-emerald-500/40 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Download className="h-4 w-4" />
              Download Excel (.xlsx)
            </button>

            <button
              type="button"
              onClick={onProceedToCompare}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-3 text-xs font-bold text-slate-950 shadow-md transition hover:bg-emerald-400"
            >
              Proceed to Compare
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
