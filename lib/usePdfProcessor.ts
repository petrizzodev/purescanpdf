/**
 * usePdfProcessor.ts – Custom hook that orchestrates the entire pipeline:
 *  1. Load PDF with pdf.js
 *  2. Render each page to canvas (at selected DPI)
 *  3. Send ImageData to the Web Worker for OpenCV processing
 *  4. Collect processed pages
 *  5. Assemble final PDF with pdf-lib
 *  6. Upload to R2 via signed URL
 *  7. Return the 1-hour download URL
 *
 * QA Fixes applied:
 *  C1 – Object URL revoked on reset (no memory leak)
 *  C2 – Worker terminated on reset + useEffect cleanup
 *  C3 – Promise resolved via Map<pageIndex,{resolve,reject}> (no handler race condition)
 *  C5 – ImageData.data.buffer transferred (not copied) to worker
 *  A3 – ensureWorker timeout is cleared on resolution
 *  A4 – reset() reads mode/dpi from a ref (stable callback identity)
 *  M2 – ensureWorker uses an initializing flag to prevent double-worker creation
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppState, ProcessingMode, PageState } from "@/lib/types";
import { MODE_DEFAULTS, MAX_FILE_SIZE_MB, MAX_PAGES } from "@/lib/types";
import { assemblePDF } from "@/lib/pdf-assembler";

const pdfjsVersion = "4.4.168";
const PDFJS_CDN = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsVersion}`;

function initPdfJs() {
    // @ts-expect-error Global pdfjsLib injected via script tag
    const pdfjsLib = window.pdfjsLib;
    if (!pdfjsLib) throw new Error("pdf.js not loaded");
    pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS_CDN}/pdf.worker.min.mjs`;
    return pdfjsLib;
}

export function usePdfProcessor() {
    const [state, setState] = useState<AppState>({
        phase: "idle",
        fileName: "",
        pageCount: 0,
        pages: [],
        mode: "bw",
        dpi: 200,
        progress: 0,
    });

    const workerRef = useRef<Worker | null>(null);
    const workerReadyRef = useRef(false);
    const workerInitializingRef = useRef(false); // M2: prevent double-worker
    const workerInitResolvers = useRef<{ resolve: (w: Worker) => void; reject: (e: Error) => void }[]>([]);

    // C3: Map from pageIndex → {resolve, reject} for clean promise handling
    const pendingPages = useRef<Map<number, { resolve: (r: { dataUrl: string; width: number; height: number }) => void; reject: (e: Error) => void }>>(new Map());

    // A4: Ref for mode/dpi so reset() callback never changes reference
    const modeRef = useRef(state.mode);
    const dpiRef = useRef(state.dpi);
    modeRef.current = state.mode;
    dpiRef.current = state.dpi;

    // Shared worker message handler – routes page results to the right promise
    const setupWorkerMessageHandler = useCallback((w: Worker) => {
        w.onmessage = (e) => {
            const msg = e.data;
            if (msg.type === "OPENCV_READY") {
                workerReadyRef.current = true;
                workerInitializingRef.current = false;
                for (const r of workerInitResolvers.current) r.resolve(w);
                workerInitResolvers.current = [];
                return;
            }
            // C3: Route page results directly from the map
            if (msg.type === "PAGE_DONE" || msg.type === "PAGE_ERROR") {
                const pending = pendingPages.current.get(msg.pageIndex);
                if (!pending) return;
                pendingPages.current.delete(msg.pageIndex);
                if (msg.type === "PAGE_DONE") {
                    pending.resolve({ dataUrl: msg.dataUrl, width: msg.width, height: msg.height });
                } else {
                    pending.reject(new Error(msg.error));
                }
            }
        };
        w.onerror = (err) => {
            for (const r of workerInitResolvers.current) r.reject(new Error(err.message));
            workerInitResolvers.current = [];
            workerReadyRef.current = false;
            workerInitializingRef.current = false;
        };
    }, []);

    /** Initialize the CV worker (lazy, safe against double-init) */
    const ensureWorker = useCallback((): Promise<Worker> => {
        return new Promise((resolve, reject) => {
            // Already ready
            if (workerRef.current && workerReadyRef.current) {
                resolve(workerRef.current);
                return;
            }
            // M2: Already initializing, queue up
            if (workerInitializingRef.current) {
                workerInitResolvers.current.push({ resolve, reject });
                return;
            }
            // Start initialization
            workerInitializingRef.current = true;
            workerInitResolvers.current.push({ resolve, reject });

            const w = new Worker("/workers/cv-worker.js");
            workerRef.current = w;
            setupWorkerMessageHandler(w);

            // A3: Store timeout ID so we can clear it on success
            const timeoutId = setTimeout(() => {
                reject(new Error("OpenCV worker timed out"));
                workerInitializingRef.current = false;
            }, 40000);

            // Override the resolve to clear timeout when worker is ready
            const origResolvers = workerInitResolvers.current;
            workerInitResolvers.current = origResolvers.map(r => ({
                resolve: (w: Worker) => { clearTimeout(timeoutId); r.resolve(w); },
                reject: r.reject,
            }));
        });
    }, [setupWorkerMessageHandler]);

    /** C2: Cleanup worker on unmount */
    useEffect(() => {
        return () => {
            workerRef.current?.terminate();
            workerRef.current = null;
            workerReadyRef.current = false;
        };
    }, []);

    const setMode = useCallback((mode: ProcessingMode) => {
        setState((s) => ({ ...s, mode, dpi: MODE_DEFAULTS[mode].dpi }));
    }, []);

    const setDpi = useCallback((dpi: number) => {
        setState((s) => ({ ...s, dpi }));
    }, []);

    // A4: Uses refs so this callback never changes reference and never causes re-renders
    const reset = useCallback(() => {
        setState((s) => {
            // C1: Revoke the Object URL to free blob memory before clearing state
            if (s.downloadUrl && s.downloadUrl.startsWith("blob:")) {
                URL.revokeObjectURL(s.downloadUrl);
            }
            return {
                phase: "idle",
                fileName: "",
                pageCount: 0,
                pages: [],
                mode: modeRef.current,
                dpi: dpiRef.current,
                progress: 0,
            };
        });
        // C2: Terminate the worker so OpenCV WASM memory is freed
        workerRef.current?.terminate();
        workerRef.current = null;
        workerReadyRef.current = false;
        workerInitializingRef.current = false;
        workerInitResolvers.current = [];
        pendingPages.current.clear();
    }, []); // A4: stable – no dependency on state.*

    /** Main processing function */
    const processFile = useCallback(
        async (file: File) => {
            // ── Validation ──────────────────────────────────────────────────────────
            if (file.type !== "application/pdf") {
                setState((s) => ({ ...s, phase: "error", error: "El archivo debe ser un PDF." }));
                return;
            }
            const sizeMB = file.size / (1024 * 1024);
            if (sizeMB > MAX_FILE_SIZE_MB) {
                setState((s) => ({
                    ...s, phase: "error",
                    error: `El archivo supera el límite de ${MAX_FILE_SIZE_MB} MB (actual: ${sizeMB.toFixed(1)} MB).`,
                }));
                return;
            }

            setState((s) => ({ ...s, phase: "loading", fileName: file.name, progress: 0 }));

            try {
                // ── Load pdf.js ──────────────────────────────────────────────────────
                const pdfjsLib = initPdfJs();
                const arrayBuffer = await file.arrayBuffer();
                const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;

                const numPages: number = pdf.numPages;
                if (numPages > MAX_PAGES) {
                    setState((s) => ({
                        ...s, phase: "error",
                        error: `El PDF tiene ${numPages} páginas, el límite es ${MAX_PAGES}.`,
                    }));
                    return;
                }

                // ── Initialize pages ─────────────────────────────────────────────────
                const initialPages: PageState[] = Array.from({ length: numPages }, (_, i) => ({
                    index: i,
                    status: "pending",
                }));
                setState((s) => ({
                    ...s,
                    phase: "processing",
                    pageCount: numPages,
                    pages: initialPages,
                    progress: 0,
                }));

                // ── Ensure OpenCV worker is ready ─────────────────────────────────────
                const worker = await ensureWorker();
                const config = { ...MODE_DEFAULTS[modeRef.current], dpi: dpiRef.current };

                // ── Render pages & process sequentially to limit memory usage ─────────
                const processedPages: { dataUrl: string; width: number; height: number }[] = [];

                for (let i = 0; i < numPages; i++) {
                    // Update status: rendering
                    setState((s) => ({
                        ...s,
                        pages: s.pages.map((p) =>
                            p.index === i ? { ...p, status: "rendering" } : p
                        ),
                    }));

                    // Render page to canvas
                    const pdfPage = await pdf.getPage(i + 1);
                    const scale = dpiRef.current / 72; // 72 pts/inch → DPI
                    const viewport = pdfPage.getViewport({ scale });
                    const canvas = new OffscreenCanvas(viewport.width, viewport.height);
                    const ctx = canvas.getContext("2d")!;
                    await pdfPage.render({ canvasContext: ctx, viewport }).promise;
                    const imageData = ctx.getImageData(0, 0, viewport.width, viewport.height);

                    // A1: Generate original thumbnail from OffscreenCanvas directly
                    let originalDataUrl: string | undefined;
                    if (i < 2) {
                        const thumbCanvas = new OffscreenCanvas(viewport.width, viewport.height);
                        thumbCanvas.getContext("2d")!.putImageData(imageData, 0, 0);
                        const thumbBlob = await thumbCanvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
                        originalDataUrl = await new Promise<string>((res) => {
                            const reader = new FileReader();
                            reader.onload = () => res(reader.result as string);
                            reader.readAsDataURL(thumbBlob);
                        });
                    }

                    // Update status: processing by worker
                    setState((s) => ({
                        ...s,
                        pages: s.pages.map((p) =>
                            p.index === i ? { ...p, status: "processing", originalDataUrl } : p
                        ),
                    }));

                    // C5: Transfer the ArrayBuffer to avoid copying it (zero-copy)
                    const transferBuffer = imageData.data.buffer;
                    const result = await new Promise<{ dataUrl: string; width: number; height: number }>(
                        (resolve, reject) => {
                            // C3: Register in the map BEFORE posting the message
                            pendingPages.current.set(i, { resolve, reject });
                            worker.postMessage(
                                { type: "PROCESS_PAGE", pageIndex: i, imageData, config },
                                [transferBuffer] // C5: zero-copy transfer
                            );
                        }
                    );

                    processedPages.push(result);

                    // Update page state: done
                    setState((s) => ({
                        ...s,
                        pages: s.pages.map((p) =>
                            p.index === i
                                ? { ...p, status: "done", processedDataUrl: result.dataUrl, width: result.width, height: result.height }
                                : p
                        ),
                        progress: Math.round(((i + 1) / numPages) * 90), // 90% for processing
                    }));
                }

                // ── Assemble PDF ──────────────────────────────────────────────────────
                setState((s) => ({ ...s, phase: "assembling", progress: 90 }));

                const assemblyInput = processedPages.map((p) => ({
                    dataUrl: p.dataUrl,
                    width: p.width,
                    height: p.height,
                    dpi: dpiRef.current,
                }));
                const pdfBytes = await assemblePDF(assemblyInput);

                // ── Upload to R2 or Local Fallback ────────────────────────────────────
                setState((s) => ({ ...s, progress: 95 }));

                const pdfBlob = new Blob([pdfBytes.buffer as ArrayBuffer], { type: "application/pdf" });
                let finalDownloadUrl = "";

                try {
                    // Try to get signed upload URL
                    const storageRes = await fetch("/api/storage", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ action: "upload" }),
                    });

                    if (!storageRes.ok) {
                        throw new Error(`Storage API error: ${storageRes.status}`);
                    }

                    const { uploadUrl, key } = await storageRes.json();

                    // Upload directly to R2
                    const uploadRes = await fetch(uploadUrl, {
                        method: "PUT",
                        headers: { "Content-Type": "application/pdf" },
                        body: pdfBlob,
                    });
                    if (!uploadRes.ok) throw new Error("Error al subir el PDF a storage.");

                    // Get signed download URL (1h)
                    const downloadRes = await fetch("/api/storage", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ action: "download", key, fileName: `enhanced-${file.name}` }),
                    });
                    if (!downloadRes.ok) throw new Error("No se pudo obtener la URL de descarga.");
                    const { downloadUrl } = await downloadRes.json();
                    finalDownloadUrl = downloadUrl;
                } catch {
                    // Fallback to local Object URL if R2 is not configured
                    finalDownloadUrl = URL.createObjectURL(pdfBlob);
                }

                setState((s) => ({
                    ...s,
                    phase: "done",
                    progress: 100,
                    downloadUrl: finalDownloadUrl,
                }));
            } catch (err) {
                setState((s) => ({
                    ...s,
                    phase: "error",
                    error: err instanceof Error ? err.message : "Error desconocido.",
                }));
            }
        },
        [ensureWorker] // A4: no longer depends on state.mode or state.dpi
    );

    return { state, processFile, setMode, setDpi, reset };
}
