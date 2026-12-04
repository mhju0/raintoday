import type { Metadata, Viewport } from "next";
import { Instrument_Serif } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";
import { RainShell } from "@/components/rain/RainShell";
import { SiteAnalytics } from "@/components/SiteAnalytics";
import { SITE_ORIGIN, isPublicDeployment } from "@/lib/siteMetadata";

// Hangul text face: Wanted Sans Variable, self-hosted (OFL 1.1, app/fonts/OFL-WantedSans.txt).
// Not preloaded: the complete variable file is 1.3 MB, and the system Korean face covers the first paint.
const wantedSans = localFont({
  src: "./fonts/WantedSansVariable.woff2",
  variable: "--font-wanted",
  weight: "400 1000",
  display: "swap",
  preload: false,
});

// The big numerals only: an italic serif against the sans body gives the answer its own voice.
const instrumentSerif = Instrument_Serif({
  variable: "--font-serif",
  subsets: ["latin"],
  weight: "400",
  style: "italic",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_ORIGIN),
  applicationName: "오늘비",
  ...(!isPublicDeployment ? { robots: { index: false } } : {}),
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f8fc" },
    { media: "(prefers-color-scheme: dark)", color: "#06111c" },
  ],
  colorScheme: "light dark",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko" className={`${wantedSans.variable} ${instrumentSerif.variable}`}>
      <body>
        <RainShell>{children}</RainShell>
        {/* Only Vercel serves the analytics script; elsewhere the request fails. */}
        {process.env.VERCEL === "1" && <SiteAnalytics />}
      </body>
    </html>
  );
}
