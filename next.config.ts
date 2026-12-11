import type { NextConfig } from "next";

// A Vercel Preview must run on the practice database. Vercel does not allow
// DATABASE_URL to be overridden for previews, so the app reads
// MIGRATION_DATABASE_URL there (lib/db.ts). If it is missing, stop the
// build here: a preview that cannot reach the practice database must not
// come up at all, rather than come up pointed at production.
if (process.env.VERCEL_ENV === "preview") {
  const practice = process.env.MIGRATION_DATABASE_URL?.trim() ?? "";
  if (!practice) {
    throw new Error(
      "Preview build stopped: MIGRATION_DATABASE_URL is not set for the Preview environment. Add it in Vercel → Settings → Environment Variables (Preview) with the practice database (migration-dev) URL."
    );
  }
  // The value must be the connection string itself. A preview once came up
  // with the branch name typed here instead, and every page that needs the
  // database failed.
  if (!/^postgres(ql)?:\/\/[^\s/]+\/\S+/.test(practice)) {
    throw new Error(
      "Preview build stopped: MIGRATION_DATABASE_URL is not a database address. It must be the full connection string of the practice database, starting with postgresql://, not the branch name."
    );
  }
  // A preview must not hold the production database's address in either of
  // the two settings the app can open a database from. Vercel's Neon
  // connection puts production's address in DATABASE_URL for every
  // environment, so a new branch has it until DATABASE_URL is added for
  // Preview on that branch with the practice database. Until then its
  // preview does not build. The same list and the same check are in
  // lib/db.ts (PRODUCTION_ENDPOINTS), for a preview that is already running.
  const PRODUCTION_ENDPOINTS = ["ep-old-unit-auedho5y"];
  for (const name of ["MIGRATION_DATABASE_URL", "DATABASE_URL"]) {
    const value = (process.env[name] ?? "").toLowerCase();
    if (PRODUCTION_ENDPOINTS.some((endpoint) => value.includes(endpoint))) {
      throw new Error(
        `Preview build stopped: ${name} holds the PRODUCTION database address. A preview must only know the practice database. In Vercel → Settings → Environment Variables, add ${name} for Preview on this branch (${process.env.VERCEL_GIT_COMMIT_REF ?? "this branch"}) with the practice database (migration-dev), then redeploy.`
      );
    }
  }
}

// The same stop for the three branches of October 12, 2026 (kept apart from
// the list below so the branches merge without a conflict on that line).
const SWITCH_ON_PREVIEW_BRANCHES = ["feature/switch-on-prep", "feature/customer-portal-merge", "feature/office-extras"];
if (process.env.VERCEL_ENV === "preview" && SWITCH_ON_PREVIEW_BRANCHES.includes(process.env.VERCEL_GIT_COMMIT_REF ?? "")) {
  const missing = [
    process.env.SHEETS_READ_ONLY === "1" ? "" : "SHEETS_READ_ONLY=1",
    process.env.OUTBOUND_DRY_RUN === "1" ? "" : "OUTBOUND_DRY_RUN=1",
    process.env.DATA_SOURCE_ACCOUNTS === "postgres" ? "" : "DATA_SOURCE_*=postgres",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`Preview build stopped: the ${process.env.VERCEL_GIT_COMMIT_REF} preview needs ${missing.join(", ")} set for Preview on this branch.`);
  }
}

// The redesign branch's preview is for looking at screens with practice data
// only. Vercel cannot hold branch settings before the branch exists, so the
// very first push would otherwise build a preview that reads and writes the
// live Sheets and can send real texts and emails. Stop the build instead
// until the safety settings are there.
const SAFE_PREVIEW_BRANCHES = ["redesign/simple", "feature/photos", "feature/pin-to-board", "feature/no-apps-script", "feature/board-fixes", "feature/board-add-print", "feature/finish", "feature/supply-control", "feature/sub-transfers", "feature/customer-portal-redesign"];
if (process.env.VERCEL_ENV === "preview" && SAFE_PREVIEW_BRANCHES.includes(process.env.VERCEL_GIT_COMMIT_REF ?? "")) {
  const missing = [
    process.env.SHEETS_READ_ONLY === "1" ? "" : "SHEETS_READ_ONLY=1",
    process.env.OUTBOUND_DRY_RUN === "1" ? "" : "OUTBOUND_DRY_RUN=1",
    process.env.DATA_SOURCE_ACCOUNTS === "postgres" ? "" : "DATA_SOURCE_*=postgres",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`Preview build stopped: the ${process.env.VERCEL_GIT_COMMIT_REF} preview needs ${missing.join(", ")} set for Preview on this branch.`);
  }
}

const nextConfig: NextConfig = {
  // Short and old addresses. "/tv" is what gets typed on the office TV's remote.
  async redirects() {
    return [
      { source: "/tv", destination: "/board/tv", permanent: false },
      // One customer portal. The older phone-only pages are gone; their addresses open the login.
      { source: "/customer-portal", destination: "/portal/login", permanent: false },
      { source: "/customer-portal/:path*", destination: "/portal/login", permanent: false },
      // Team Hub (the old crew app) was removed in Dec 2026; CW Now replaced it.
      // Old crew links and home-screen icons land on the home page, not an error.
      { source: "/team-hub", destination: "/", permanent: false },
      { source: "/team-hub/:path*", destination: "/", permanent: false },
    ];
  },
  // Ask Muse reads docs/muse-guide.md at run time (lib/askMuse.ts museGuide):
  // ship that one file with its route.
  outputFileTracingIncludes: {
    "/api/ask-muse": ["./docs/muse-guide.md"],
    // Ava's guide (lib/claude/guide.ts).
    "/api/claude": ["./docs/crm-guide.md"],
  },
  // The Photos page asks Next's image resizer for small thumbnails of files
  // kept in Blob storage.
  images: {
    remotePatterns: [{ protocol: "https", hostname: "**.public.blob.vercel-storage.com" }],
  },
};

export default nextConfig;
