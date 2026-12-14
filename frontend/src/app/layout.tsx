import type { Metadata } from "next";
import { AppHeader } from "@/components/AppHeader";
import { LanguageProvider } from "@/lib/i18n";
import "./globals.css";

export const metadata: Metadata = {
  title: "HirePilot — Multi-Agent Technical Resume Screening",
  description:
    "Batch async resume evaluation with LangGraph, Hybrid BM25+pgvector RAG, SSRF-hardened GitHub MCP verification, and Calibration Memory.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen antialiased selection:bg-indigo-500/30">
        <LanguageProvider>
          <AppHeader />
          <main className="mx-auto max-w-7xl px-6 py-8">{children}</main>
        </LanguageProvider>
      </body>
    </html>
  );
}
