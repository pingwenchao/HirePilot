import type { Metadata } from "next";
import { AppHeader } from "@/components/AppHeader";
import { ToastProvider } from "@/components/ToastProvider";
import { LanguageProvider } from "@/lib/i18n";
import { ThemeProvider } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: "HirePilot — Technical Resume Screening Workbench",
  description:
    "Evidence-first multi-agent technical resume evaluation powered by LangGraph, Hybrid BM25+pgvector RAG, SSRF-hardened GitHub MCP verification, and Calibration Memory.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen font-sans antialiased selection:bg-teal-500/20">
        <ThemeProvider>
          <LanguageProvider>
            <ToastProvider>
              <AppHeader />
              <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
            </ToastProvider>
          </LanguageProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
