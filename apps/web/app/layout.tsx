import type { Metadata, Viewport } from "next";
import "./globals.css";
import { AppShell } from "@/components/app-shell";
import { isNeonConfigured, isApifyConfigured, isMoltsetsConfigured, isTregConfigured } from "@/lib/config";

export const metadata: Metadata = {
  title: "Pyro — PyrexxAI Lead Engine",
  description: "High-intent healthcare lead sourcing, deduplication, and scoring platform.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0369a1",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full">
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
