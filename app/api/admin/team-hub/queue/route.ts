// Admin-only (proxy.ts default admin gate). The staff queue behind the
// Accounts center "CW Now" tab: open CW Now problems + open crew supply
// orders across every account. (The address still says team-hub: these
// come from tables the old Team Hub app started.) Account names are
// resolved through lib/teamHubAccountLookup.ts.
import { NextResponse } from "next/server";
import { listOpenTeamHubIssuesAcrossSites, listOpenTeamHubSupplyOrdersAcrossSites } from "@/lib/teamHubDb";
import { lookupAccountSummaries } from "@/lib/teamHubAccountLookup";

export async function GET() {
  try {
    const [issues, orders] = await Promise.all([listOpenTeamHubIssuesAcrossSites(), listOpenTeamHubSupplyOrdersAcrossSites()]);

    const accountIds = Array.from(new Set([...issues.map((i) => i.accountId), ...orders.map((o) => o.accountId)]));
    const accounts = await lookupAccountSummaries(accountIds);

    const accountNamesById: Record<string, string> = {};
    for (const accountId of accountIds) {
      accountNamesById[accountId] = accounts.get(accountId)?.accountName ?? accountId;
    }

    return NextResponse.json({ success: true, issues, orders, accountNamesById });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : "Failed to load the Team Hub queue." },
      { status: 500 }
    );
  }
}
