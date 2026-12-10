// Which AI the CRM's assistant buttons use: Settings → Assistants (owner only),
// feature_settings "assistantEngine". "claude" (default, Dec 10 2026) = Ask
// Claude (/claude); "muse" = the old Muse chat and Drive mode, kept for rollback.
// Server only.

import { getFeatureSetting } from "@/lib/pg/feature-settings";

export type AssistantEngine = "claude" | "muse";

/** A database hiccup: Claude (the default). */
export async function assistantEngine(): Promise<AssistantEngine> {
  const saved = await getFeatureSetting("assistantEngine").catch(() => null);
  return saved?.engine === "muse" ? "muse" : "claude";
}
