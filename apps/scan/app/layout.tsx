import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Appca Scan — Escáner de Caja",
  description:
    "Portal móvil de caja para empleados de Appca Loyalty. Escanea tarjetas QR, acredita visitas o puntos y canjea recompensas.",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Appca Scan",
  },
};

export const viewport: Viewport = {
  themeColor: "#17171d",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export default function ScanRootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="es"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body
        suppressHydrationWarning
        className="min-h-full bg-[#f5f1f3] text-[#17171d]"
      >
        {children}
      </body>
    </html>
  );
}
