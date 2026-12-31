import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { AppShell } from "@/components/app-shell";
import { isNeonConfigured, isApifyConfigured, isMoltsetsConfigured, isTregConfigured } from "@/lib/config";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.PYRO_PUBLIC_URL ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000")
  ),
  title: "Pyro — PyrexxAI Lead Engine",
  description: "High-intent healthcare lead sourcing, deduplication, and scoring platform.",
  applicationName: "Pyro",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0369a1",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} h-full`}>
      <body className="min-h-screen bg-[var(--bg)] font-sans text-[var(--text)] antialiased">
        <AppShell
          dbConfigured={isNeonConfigured()}
          apifyConfigured={isApifyConfigured()}
          moltsetsConfigured={isMoltsetsConfigured()}
          tregConfigured={isTregConfigured()}
        >
          {children}
        </AppShell>
      </body>
    </html>
  );
}
