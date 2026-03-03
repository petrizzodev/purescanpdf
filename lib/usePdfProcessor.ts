/**
 * usePdfProcessor.ts – Custom hook that orchestrates the entire pipeline:
 *  1. Load PDF with pdf.js
 *  2. Render each page to canvas (at selected DPI)
 *  3. Send ImageData to the Web Worker for OpenCV processing
 *  4. Collect processed pages
 *  5. Assemble final PDF with pdf-lib
 *  6. Upload to R2 via signed URL
 *  7. Return the 1-hour download URL
 */

"use client";

import { useCallback, useRef, useState } from "react";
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

    /** Initialize the CV worker (lazy) */
    const ensureWorker = useCallback((): Promise<Worker> => {
        return new Promise((resolve, reject) => {
            if (workerRef.current && workerReadyRef.current) {
                resolve(workerRef.current);
                return;
            }
            const w = new Worker("/workers/cv-worker.js");
            workerRef.current = w;
            w.onmessage = (e) => {
                if (e.data.type === "OPENCV_READY") {
                    workerReadyRef.current = true;
                    resolve(w);
                }
            };
            w.onerror = (err) => reject(new Error(err.message));
            // 40s timeout for WASM to load
            setTimeout(() => reject(new Error("OpenCV worker timed out")), 40000);
        });
    }, []);

    const setMode = useCallback((mode: ProcessingMode) => {
        setState((s) => ({ ...s, mode, dpi: MODE_DEFAULTS[mode].dpi }));
    }, []);

    const setDpi = useCallback((dpi: number) => {
        setState((s) => ({ ...s, dpi }));
    }, []);

    const reset = useCallback(() => {
        setState({
            phase: "idle",
            fileName: "",
            pageCount: 0,
            pages: [],
            mode: state.mode,
            dpi: state.dpi,
            progress: 0,
        });
    }, [state.mode, state.dpi]);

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
                const config = { ...MODE_DEFAULTS[state.mode], dpi: state.dpi };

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
                    const scale = state.dpi / 72; // 72 pts/inch → DPI
                    const viewport = pdfPage.getViewport({ scale });
                    const canvas = new OffscreenCanvas(viewport.width, viewport.height);
                    const ctx = canvas.getContext("2d")!;
                    await pdfPage.render({ canvasContext: ctx, viewport }).promise;
                    const imageData = ctx.getImageData(0, 0, viewport.width, viewport.height);

                    // Save original thumbnail (only for first 2 pages for preview)
                    let originalDataUrl: string | undefined;
                    if (i < 2) {
                        const tmpCanvas = document.createElement("canvas");
                        tmpCanvas.width = imageData.width;
                        tmpCanvas.height = imageData.height;
                        tmpCanvas.getContext("2d")!.putImageData(imageData, 0, 0);
                        originalDataUrl = tmpCanvas.toDataURL("image/jpeg", 0.7);
                    }

                    // Update status: processing by worker
                    setState((s) => ({
                        ...s,
                        pages: s.pages.map((p) =>
                            p.index === i ? { ...p, status: "processing", originalDataUrl } : p
                        ),
                    }));

                    // Send to worker, wait for result
                    const result = await new Promise<{ dataUrl: string; width: number; height: number }>(
                        (resolve, reject) => {
                            const handler = (e: MessageEvent) => {
                                const msg = e.data;
                                if (msg.pageIndex === i) {
                                    worker.removeEventListener("message", handler);
                                    if (msg.type === "PAGE_DONE") {
                                        resolve({ dataUrl: msg.dataUrl, width: msg.width, height: msg.height });
                                    } else if (msg.type === "PAGE_ERROR") {
                                        reject(new Error(msg.error));
                                    }
                                }
                            };
                            worker.addEventListener("message", handler);
                            worker.postMessage({ type: "PROCESS_PAGE", pageIndex: i, imageData, config });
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
                    dpi: state.dpi,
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
                } catch (uploadErr) {
                    console.warn("Storage no configurado o falló, usando descarga local:", uploadErr);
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
        [state.mode, state.dpi, ensureWorker]
    );

    return { state, processFile, setMode, setDpi, reset };
}
