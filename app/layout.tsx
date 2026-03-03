import type { Metadata } from "next";
import "./globals.css";
import { Inter } from "next/font/google";

const inter = Inter({ subsets: ["latin"] });

export const metadata: Metadata = {
  title: "PDF Enhancer – Mejora tu PDF para imprimir",
  description:
    "Sube tu PDF escaneado o fotografiado y recíbelo mejorado: fondo blanco, texto nítido, listo para imprimir. Procesamiento local y privado.",
  keywords: ["PDF", "mejorar PDF", "imprimir", "scanner", "CamScanner"],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" className={inter.className}>
      <body>{children}</body>
    </html>
  );
}
