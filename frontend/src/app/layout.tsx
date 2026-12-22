import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { AppHeader } from "@/components/AppHeader";
import { ToastProvider } from "@/components/ToastProvider";
import { AuthProvider } from "@/lib/auth";
import { LanguageProvider } from "@/lib/i18n";
import { ThemeProvider } from "@/lib/theme";
import { WorkspaceProvider } from "@/lib/workspace";
import "./globals.css";

export const metadata: Metadata = {
  title: "HirePilot — Technical Screening Workbench",
  description:
    "Evidence-first multi-agent technical resume screening powered by LangGraph, Hybrid BM25+pgvector RAG, SSRF-hardened GitHub MCP verification, and Calibration Memory.",
  icons: {
    icon: "/icon.svg",
  },
  openGraph: {
    title: "HirePilot — Technical Screening Workbench",
    description:
      "Multi-agent technical resume screening, Hybrid RAG, Team Workspaces, and anti-inflation verification.",
    type: "website",
  },
  twitter: {
    card: "summary",
    title: "HirePilot — Technical Screening Workbench",
  },
};

const THEME_INIT_SCRIPT = `(function(){try{var k='hirepilot_theme';var t=localStorage.getItem(k);var d=t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('dark');else document.documentElement.classList.remove('dark');}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen font-sans text-[14px] leading-[1.5] antialiased selection:bg-[#4F46E5]/15 dark:selection:bg-[#818CF8]/25">
        <ThemeProvider>
          <LanguageProvider>
            <ToastProvider>
              <AuthProvider>
                <WorkspaceProvider>
                  <AppHeader />
                  <main className="mx-auto max-w-[1232px] px-4 py-7 sm:px-8 sm:py-9">{children}</main>
                </WorkspaceProvider>
              </AuthProvider>
            </ToastProvider>
          </LanguageProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
