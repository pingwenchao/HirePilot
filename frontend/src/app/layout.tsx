import type { Metadata } from "next";
import Link from "next/link";
import { API_BASE } from "@/lib/api";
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
    <html lang="en">
      <body className="min-h-screen antialiased selection:bg-indigo-500/30">
        <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950/85 backdrop-blur">
          <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-3.5">
            <Link href="/" className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 font-bold text-white shadow-sm">
                HP
              </div>
              <div>
                <div className="text-sm font-semibold tracking-tight text-white">
                  HirePilot
                </div>
                <div className="text-[11px] text-slate-400">
                  LangGraph · Hybrid RAG · Redis Streams · MCP
                </div>
              </div>
            </Link>
            <nav className="flex items-center gap-4 text-xs font-medium text-slate-300">
              <Link
                href="/"
                className="rounded-md px-3 py-1.5 transition hover:bg-slate-800 hover:text-white"
              >
                Batch Console
              </Link>
              <a
                href={`${API_BASE}/docs`}
                target="_blank"
                rel="noreferrer"
                className="rounded-md border border-slate-700 px-3 py-1.5 text-slate-300 transition hover:border-indigo-500 hover:text-white"
              >
                API Docs
              </a>
            </nav>
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-6 py-8">{children}</main>
      </body>
    </html>
  );
}
