/**
 * Main page – PDF Print Enhancer
 *
 * Full client-side UI:
 * - Drag & Drop upload zone
 * - Mode selector (B&W / Gray / Color)
 * - DPI selector
 * - Per-page progress with thumbnails
 * - Before/After preview for first 2 pages
 * - Download button with 1h countdown
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Script from "next/script";
import { usePdfProcessor } from "@/lib/usePdfProcessor";
import type { ProcessingMode } from "@/lib/types";
import { MAX_FILE_SIZE_MB, MAX_PAGES } from "@/lib/types";

// ── Mode descriptor ────────────────────────────────────────────────────────────
const MODES: { id: ProcessingMode; label: string; desc: string; emoji: string }[] = [
  {
    id: "bw",
    label: "B/N Impresión",
    desc: "Fondo blanco puro, texto negro. Máximo contraste, mínimo uso de tinta.",
    emoji: "⚫",
  },
  {
    id: "gray",
    label: "Grises Limpio",
    desc: "Fondo claro, conserva detalles suaves y firmas. Menos agresivo.",
    emoji: "🩶",
  },
  {
    id: "color",
    label: "Color Corregido",
    desc: "Corrige iluminación y sombras preservando el color original.",
    emoji: "🎨",
  },
];

// ── Countdown hook ────────────────────────────────────────────────────────────
// Uses a ref for the start time so re-renders never reset the counter.
function useCountdown(totalSeconds: number) {
  const startedAt = useRef<number>(Date.now());
  const [remaining, setRemaining] = useState(totalSeconds);
  useEffect(() => {
    startedAt.current = Date.now();
    const id = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt.current) / 1000);
      const left = Math.max(0, totalSeconds - elapsed);
      setRemaining(left);
      if (left === 0) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // intentional: run only once on mount, startedAt ref handles resets
  const m = Math.floor(remaining / 60).toString().padStart(2, "0");
  const s = (remaining % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

// ── Download section ────────────────────────────────────────────────────────────
function DownloadSection({ url, fileName }: { url: string; fileName: string }) {
  const countdown = useCountdown(3600);
  return (
    <div
      style={{
        background: "linear-gradient(135deg, rgba(16,185,129,0.12), rgba(99,102,241,0.12))",
        border: "1px solid rgba(16,185,129,0.4)",
        borderRadius: "1rem",
        padding: "2rem",
        textAlign: "center",
        marginTop: "1.5rem",
      }}
    >
      <div style={{ fontSize: "2.5rem", marginBottom: "0.5rem" }}>✅</div>
      <h2 style={{ margin: "0 0 0.5rem", color: "#10b981", fontSize: "1.3rem" }}>
        ¡PDF mejorado listo!
      </h2>
      <p style={{ color: "#94a3b8", marginBottom: "1.5rem", fontSize: "0.9rem" }}>
        El enlace expira en:{" "}
        <span style={{ color: "#f59e0b", fontWeight: "700", fontFamily: "monospace", fontSize: "1.1rem" }}>
          {countdown}
        </span>
      </p>
      <a
        href={url}
        download={`enhanced-${fileName}`}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "0.5rem",
          background: "linear-gradient(135deg, #10b981, #059669)",
          color: "#fff",
          padding: "0.85rem 2.5rem",
          borderRadius: "0.75rem",
          textDecoration: "none",
          fontWeight: "700",
          fontSize: "1rem",
          boxShadow: "0 0 25px rgba(16,185,129,0.4)",
          transition: "all 0.25s",
        }}
      >
        ⬇️ Descargar PDF mejorado
      </a>
    </div>
  );
}

// ── Page thumbnail card ────────────────────────────────────────────────────────
function PageCard({ page, index }: { page: ReturnType<typeof usePdfProcessor>["state"]["pages"][0]; index: number }) {
  const statusColor = {
    pending: "#475569",
    rendering: "#6366f1",
    processing: "#f59e0b",
    done: "#10b981",
    error: "#ef4444",
  }[page.status];
  const statusLabel = {
    pending: "Pendiente",
    rendering: "Renderizando…",
    processing: "Procesando…",
    done: "Listo",
    error: "Error",
  }[page.status];
  return (
    <div
      style={{
        border: `1px solid ${statusColor}`,
        borderRadius: "0.5rem",
        padding: "0.5rem",
        background: "rgba(17,24,39,0.6)",
        transition: "border-color 0.3s",
      }}
    >
      {page.processedDataUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={page.processedDataUrl}
          alt={`Página ${index + 1}`}
          style={{ width: "100%", borderRadius: "0.25rem", display: "block" }}
        />
      ) : (
        <div
          style={{
            aspectRatio: "210/297",
            background: "#1f2d45",
            borderRadius: "0.25rem",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {page.status === "rendering" || page.status === "processing" ? (
            <div className="spinner" />
          ) : (
            <span style={{ color: "#475569", fontSize: "0.75rem" }}>Pág. {index + 1}</span>
          )}
        </div>
      )}
      <div
        style={{
          marginTop: "0.35rem",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span style={{ fontSize: "0.7rem", color: "#94a3b8" }}>Pág. {index + 1}</span>
        <span style={{ fontSize: "0.65rem", color: statusColor, fontWeight: "600" }}>
          {statusLabel}
        </span>
      </div>
      {page.error && (
        <p style={{ color: "#ef4444", fontSize: "0.6rem", margin: "0.2rem 0 0" }}>
          {page.error}
        </p>
      )}
    </div>
  );
}

// ── Before/After preview ────────────────────────────────────────────────────────
function BeforeAfterPreview({
  before,
  after,
  pageNum,
}: {
  before?: string;
  after?: string;
  pageNum: number;
}) {
  if (!before && !after) return null;
  return (
    <div style={{ marginBottom: "1rem" }}>
      <p
        style={{
          color: "#94a3b8",
          fontSize: "0.75rem",
          marginBottom: "0.5rem",
          fontWeight: "600",
          textTransform: "uppercase",
          letterSpacing: "0.05em",
        }}
      >
        Página {pageNum}
      </p>
      <div className="preview-panel">
        {before && (
          <div>
            <p style={{ fontSize: "0.7rem", color: "#64748b", marginBottom: "0.25rem" }}>
              📄 Original
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={before}
              alt="Original"
              style={{ width: "100%", borderRadius: "0.4rem", border: "1px solid #1f2d45" }}
            />
          </div>
        )}
        {after && (
          <div>
            <p style={{ fontSize: "0.7rem", color: "#10b981", marginBottom: "0.25rem" }}>
              ✨ Mejorado
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={after}
              alt="Mejorado"
              style={{ width: "100%", borderRadius: "0.4rem", border: "1px solid #10b981" }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main page ────────────────────────────────────────────────────────────────────
export default function Home() {
  const { state, processFile, setMode, setDpi, reset } = usePdfProcessor();

  // Drag and drop
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFiles = useCallback(
    (files: FileList | null) => {
      if (!files || files.length === 0) return;
      processFile(files[0]);
    },
    [processFile]
  );

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      handleFiles(e.dataTransfer.files);
    },
    [handleFiles]
  );

  const previewPages = state.pages.filter((p) => p.index < 2);
  const isProcessing = state.phase === "processing" || state.phase === "assembling" || state.phase === "loading";

  return (
    <>
      {/* Load pdf.js from CDN */}
      <Script
        src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs"
        strategy="beforeInteractive"
        type="module"
      />

      <main
        style={{
          minHeight: "100vh",
          padding: "2rem 1rem",
          background: "radial-gradient(ellipse at 20% 20%, rgba(99,102,241,0.15) 0%, transparent 60%), radial-gradient(ellipse at 80% 80%, rgba(139,92,246,0.1) 0%, transparent 60%), #0a0f1e",
        }}
      >
        <div style={{ maxWidth: "820px", margin: "0 auto" }}>
          {/* Header */}
          <div style={{ textAlign: "center", marginBottom: "2.5rem" }}>
            <div style={{ fontSize: "3rem", marginBottom: "0.5rem" }}>🖨️</div>
            <h1
              style={{
                fontSize: "clamp(1.5rem, 4vw, 2.2rem)",
                fontWeight: "800",
                margin: "0 0 0.5rem",
                background: "linear-gradient(135deg, #e2e8f0, #6366f1)",
                WebkitBackgroundClip: "text",
                WebkitTextFillColor: "transparent",
              }}
            >
              Mejorador de PDF para Impresión
            </h1>
            <p style={{ color: "#94a3b8", maxWidth: "520px", margin: "0 auto", fontSize: "0.95rem" }}>
              Sube tu PDF escaneado o fotografiado. Lo mejoramos en tu navegador (100% privado) y recibes un enlace de descarga válido por 1 hora.
            </p>
            <div
              style={{
                display: "inline-flex",
                gap: "1rem",
                marginTop: "0.75rem",
                fontSize: "0.75rem",
                color: "#64748b",
              }}
            >
              <span>📁 Max {MAX_FILE_SIZE_MB} MB</span>
              <span>·</span>
              <span>📄 Max {MAX_PAGES} páginas</span>
              <span>·</span>
              <span>🔒 Procesado local</span>
            </div>
          </div>

          {/* Mode selector */}
          {state.phase === "idle" || state.phase === "error" ? (
            <div className="glass" style={{ padding: "1.25rem", marginBottom: "1.25rem" }}>
              <p
                style={{
                  margin: "0 0 0.75rem",
                  fontSize: "0.8rem",
                  color: "#94a3b8",
                  textTransform: "uppercase",
                  letterSpacing: "0.08em",
                  fontWeight: "600",
                }}
              >
                Modo de procesamiento
              </p>
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                {MODES.map((m) => (
                  <button
                    key={m.id}
                    className={`mode-btn ${state.mode === m.id ? "selected" : ""}`}
                    onClick={() => setMode(m.id)}
                    title={m.desc}
                  >
                    {m.emoji} {m.label}
                  </button>
                ))}
              </div>
              <p style={{ margin: "0.5rem 0 0", fontSize: "0.8rem", color: "#64748b" }}>
                {MODES.find((m) => m.id === state.mode)?.desc}
              </p>

              {/* DPI Selector */}
              <div style={{ marginTop: "1rem", display: "flex", alignItems: "center", gap: "1rem" }}>
                <label style={{ fontSize: "0.8rem", color: "#94a3b8", fontWeight: "600" }}>
                  DPI:{" "}
                  <span style={{ color: "#e2e8f0" }}>{state.dpi}</span>
                </label>
                <input
                  type="range"
                  min={120}
                  max={250}
                  step={10}
                  value={state.dpi}
                  onChange={(e) => setDpi(Number(e.target.value))}
                  style={{ flex: 1, accentColor: "#6366f1" }}
                />
                <span style={{ fontSize: "0.75rem", color: "#64748b" }}>120→250</span>
              </div>
            </div>
          ) : null}

          {/* Drop Zone */}
          {(state.phase === "idle" || state.phase === "error") && (
            <div
              className={`drop-zone ${dragging ? "active" : ""}`}
              style={{ padding: "3rem 2rem", textAlign: "center", marginBottom: "1.5rem" }}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              aria-label="Zona de carga: arrastra tu PDF aquí"
              tabIndex={0}
              onKeyDown={(e) => e.key === "Enter" && fileInputRef.current?.click()}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf"
                style={{ display: "none" }}
                onChange={(e) => handleFiles(e.target.files)}
                aria-label="Seleccionar archivo PDF"
              />
              <div style={{ fontSize: "3rem", marginBottom: "1rem" }}>
                {dragging ? "📂" : "📄"}
              </div>
              <p style={{ margin: "0 0 0.5rem", fontSize: "1.1rem", fontWeight: "600", color: "#e2e8f0" }}>
                {dragging ? "Suelta el PDF aquí" : "Arrastra tu PDF o haz clic para seleccionar"}
              </p>
              <p style={{ margin: 0, fontSize: "0.85rem", color: "#64748b" }}>
                Compatible con PDFs de fotos, escáner, CamScanner, etc.
              </p>
            </div>
          )}

          {/* Error */}
          {state.phase === "error" && state.error && (
            <div
              style={{
                background: "rgba(239,68,68,0.1)",
                border: "1px solid rgba(239,68,68,0.4)",
                borderRadius: "0.75rem",
                padding: "1rem 1.25rem",
                marginBottom: "1rem",
                display: "flex",
                gap: "0.75rem",
                alignItems: "flex-start",
              }}
            >
              <span style={{ fontSize: "1.25rem" }}>⚠️</span>
              <div>
                <p style={{ margin: "0 0 0.35rem", fontWeight: "600", color: "#ef4444" }}>Error</p>
                <p style={{ margin: 0, color: "#fca5a5", fontSize: "0.9rem" }}>{state.error}</p>
              </div>
            </div>
          )}

          {/* Processing UI */}
          {(state.phase === "loading" || state.phase === "processing" || state.phase === "assembling") && (
            <div className="glass" style={{ padding: "1.5rem", marginBottom: "1.5rem" }}>
              {/* Header */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
                <div>
                  <p style={{ margin: 0, fontWeight: "700", fontSize: "0.95rem" }}>
                    {state.phase === "loading" && "⏳ Cargando PDF…"}
                    {state.phase === "processing" && `🔧 Procesando páginas… (${state.pages.filter(p => p.status === "done").length}/${state.pageCount})`}
                    {state.phase === "assembling" && "📦 Ensamblando PDF final…"}
                  </p>
                  <p style={{ margin: "0.25rem 0 0", fontSize: "0.8rem", color: "#94a3b8" }}>
                    {state.fileName}
                  </p>
                </div>
                <span style={{ color: "#6366f1", fontWeight: "700", fontSize: "1.1rem" }}>
                  {state.progress}%
                </span>
              </div>

              {/* Progress bar */}
              <div className="progress-bar" style={{ marginBottom: "1.25rem" }}>
                <div className="progress-bar-fill" style={{ width: `${state.progress}%` }} />
              </div>

              {/* Before/After preview for first 2 pages */}
              {previewPages.some(p => p.originalDataUrl || p.processedDataUrl) && (
                <div style={{ marginBottom: "1.25rem" }}>
                  <p style={{ margin: "0 0 0.75rem", fontSize: "0.8rem", color: "#6366f1", fontWeight: "700", textTransform: "uppercase", letterSpacing: "0.08em" }}>
                    Vista previa (antes / después)
                  </p>
                  {previewPages.map((p) => (
                    <BeforeAfterPreview
                      key={p.index}
                      before={p.originalDataUrl}
                      after={p.processedDataUrl}
                      pageNum={p.index + 1}
                    />
                  ))}
                </div>
              )}

              {/* Page grid */}
              {state.pages.length > 0 && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(90px, 1fr))",
                    gap: "0.5rem",
                  }}
                >
                  {state.pages.map((p) => (
                    <PageCard key={p.index} page={p} index={p.index} />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Done – download section */}
          {state.phase === "done" && state.downloadUrl && (
            <>
              {/* Show before/after of first 2 pages */}
              {previewPages.some(p => p.originalDataUrl || p.processedDataUrl) && (
                <div className="glass" style={{ padding: "1.5rem", marginBottom: "1.5rem" }}>
                  <p style={{ margin: "0 0 0.75rem", fontSize: "0.8rem", color: "#6366f1", fontWeight: "700", textTransform: "uppercase", letterSpacing: "0.08em" }}>
                    Comparación antes / después
                  </p>
                  {previewPages.map((p) => (
                    <BeforeAfterPreview
                      key={p.index}
                      before={p.originalDataUrl}
                      after={p.processedDataUrl}
                      pageNum={p.index + 1}
                    />
                  ))}
                </div>
              )}
              <DownloadSection url={state.downloadUrl} fileName={state.fileName} />
              <div style={{ textAlign: "center", marginTop: "1rem" }}>
                <button className="mode-btn" onClick={reset}>
                  ↩ Procesar otro PDF
                </button>
              </div>
            </>
          )}

          {/* Footer */}
          <footer
            style={{
              marginTop: "3rem",
              textAlign: "center",
              fontSize: "0.75rem",
              color: "#334155",
              borderTop: "1px solid #1f2d45",
              paddingTop: "1.5rem",
            }}
          >
            <p style={{ margin: 0 }}>
              Procesamiento 100% en tu navegador · Tu PDF nunca sale de tu dispositivo hasta la descarga ·{" "}
              <a href="https://github.com" style={{ color: "#475569" }} target="_blank" rel="noopener noreferrer">
                Código abierto
              </a>
            </p>
          </footer>
        </div>
      </main>
    </>
  );
}
