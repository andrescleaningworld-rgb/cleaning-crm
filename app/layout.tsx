import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import ServiceWorkerRegister from "./components/ServiceWorkerRegister";
import OneSignalInit from "./components/OneSignalInit";
import CWHeader from "./components/CWHeader";
import { NavHistoryTracker } from "./components/BackButton";
import VersionCheckBanner from "./components/VersionCheckBanner";
import IdleLogout from "./components/IdleLogout";
import { ToastRegion } from "./ui/toast";
import DateInputs from "./components/DateInputs";
import MuseFloat from "./components/MuseFloat";
import "./globals.css";

export const metadata: Metadata = {
  title: "Cleaning World",
  description: "Cleaning World Service Portal & Operations",
  manifest: "/manifest.json",
  applicationName: "Cleaning World",
  appleWebApp: {
    capable: true,
    title: "Cleaning World",
    statusBarStyle: "default",
  },
  // Square icons. (The wide "CLEANING WORLD INC." wordmark was used here
  // before and came out squeezed into the tab's square.)
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#003b7a",
  width: "device-width",
  initialScale: 1,
};

// Vercel System Environment Variable, injected automatically for
// git-connected deployments — same value for every request served by this
// deployment, so reading it here doesn't reintroduce the per-request
// blocking behavior the layout was recently changed to avoid (it's a sync
// env var read, not a fetch). Falls back to a constant in local dev, where
// it's unset.
const BUILD_VERSION = process.env.VERCEL_GIT_COMMIT_SHA || "dev";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <VersionCheckBanner initialVersion={BUILD_VERSION} />
        <ServiceWorkerRegister />
        <OneSignalInit />
        <NavHistoryTracker />
        <IdleLogout />

        <div className="cw-app-shell">
          <div className="cw-app-container">
            <CWHeader />

            <main className="cw-page-card">{children}</main>
            {/* One place for every "Saved ✓" and Undo message, on every page. */}
            <ToastRegion />
            <DateInputs />
            {/* Muse: account summary, Ask Muse and the Recorder, bottom corner of every staff page. */}
            <MuseFloat />
          </div>
        </div>
      </body>
    </html>
  );
}