import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // COOP/COEP headers required for SharedArrayBuffer (pdf.js, OpenCV WASM)
  headers: async () => [
    {
      source: "/(.*)",
      headers: [
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
      ],
    },
  ],
  // Empty turbopack config silences the Turbopack/webpack mismatch warning
  // Turbopack handles WASM natively — no webpack config needed
  turbopack: {},
};

export default nextConfig;
