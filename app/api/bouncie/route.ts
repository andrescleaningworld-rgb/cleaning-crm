// Settings -> Bouncie (lib/pg/bouncie.ts). Owner or manager only: this path
// falls through to proxy.ts's admin gate, and each call checks the role too.
// Subs and customers never reach it.
//
// GET                                              connection, radius / minimum stop, vehicles, staff (with their vehicle)
// POST { action: "saveSettings", radiusFt, minStopMin }
// POST { action: "syncVehicles" }                  read the vehicle list from Bouncie again (also fills Equipment -> Vehicles)
// POST { action: "saveDriver", staffId, imei, trackVisits }   one employee: their vehicle and Track visits
// POST { action: "checkNow" }                      the same check the 15-minute cron runs
// POST { action: "saveOffice", address, radiusFt } Ignored places: the office (looked up on the map)
// POST { action: "findOffice" }                     "Find on map": the saved office address looked up now (one Google lookup), its point saved
// POST { action: "ignoreAccount", accountId }      Ignored places: never detect stops at this account
// POST { action: "unignoreAccount", accountId }
// POST { action: "disconnect" }

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { bouncieConfigured, webhookKeySet } from "@/lib/bouncie";
import {
  bouncieReady,
  bouncieStatus,
  disconnect,
  driverList,
  getSettings,
  listVehicles,
  runCheck,
  saveSettings,
  saveDriver,
  syncVehicles,
} from "@/lib/pg/bouncie";
import { checkReminderPins } from "@/lib/pg/vehicle-maintenance";
import { addIgnoredAccounts, bouncieIgnoreReady, findOfficeOnMap, getOffice, listIgnoredAccounts, removeIgnoredAccount, saveOffice } from "@/lib/pg/bouncie-ignore";

/** After a Bouncie sync moved mileages: the reminder papers (lib/pg/vehicle-maintenance.ts). Never stops the answer. */
const oilPinsAfterSync = () => checkReminderPins().catch((error) => console.error("[bouncie] reminder pins:", error instanceof Error ? error.message : "failed"));

export const maxDuration = 300;

const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });
const noStore = { headers: { "Cache-Control": "no-store" } };

async function staffName(request: NextRequest): Promise<string | null> {
  const identity = await getAdminIdentity(request);
  if (identity?.role !== "owner" && identity?.role !== "manager") return null;
  return String(identity.name ?? "").trim() || (identity.role === "owner" ? "Owner" : "Manager");
}

/** Ignored places (migration 105): the office and the accounts never picked up. ready false before 105. */
async function ignoreInfo() {
  const ready = await bouncieIgnoreReady();
  if (!ready) return { ignore: { ready: false, office: null, accounts: [] } };
  const [office, accounts] = await Promise.all([getOffice(), listIgnoredAccounts()]);
  return {
    ignore: {
      ready: true,
      office: office ? { address: office.address, radiusFt: office.radiusFt, found: office.lat !== null && office.lon !== null } : null,
      accounts,
    },
  };
}

async function everything() {
  const [status, settings, vehicles, drivers, ignore] = await Promise.all([bouncieStatus(), getSettings(), listVehicles(), driverList(), ignoreInfo()]);
  return { status, settings, vehicles, drivers, ...ignore };
}

export async function GET(request: NextRequest) {
  if ((await staffName(request)) === null) return refuse("Only the owner or a manager can open this.", 403);
  try {
    if (!(await bouncieReady())) return NextResponse.json({ success: true, ready: false }, noStore);
    return NextResponse.json({ success: true, ready: true, configured: bouncieConfigured(), webhookKeySet: webhookKeySet(), ...(await everything()) }, noStore);
  } catch (error) {
    console.error("[bouncie GET]", error instanceof Error ? error.message : "failed");
    return refuse("Bouncie settings did not load.", 500);
  }
}

export async function POST(request: NextRequest) {
  const by = await staffName(request);
  if (by === null) return refuse("Only the owner or a manager can change this.", 403);
  if (!(await bouncieReady())) return refuse("Bouncie is not turned on here yet (migration 101).");
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    switch (body.action) {
      case "saveSettings": {
        const settings = await saveSettings({ radiusFt: Number(body.radiusFt), minStopMin: Number(body.minStopMin) }, by);
        return NextResponse.json({ success: true, settings });
      }
      case "syncVehicles": {
        const count = await syncVehicles();
        await oilPinsAfterSync();
        return NextResponse.json({ success: true, count, ...(await everything()) });
      }
      case "saveDriver": {
        await saveDriver({ staffId: String(body.staffId ?? ""), imei: String(body.imei ?? ""), trackVisits: body.trackVisits === true }, by);
        const [vehicles, drivers] = await Promise.all([listVehicles(), driverList()]);
        return NextResponse.json({ success: true, vehicles, drivers });
      }
      case "checkNow": {
        const result = await runCheck();
        await oilPinsAfterSync();
        if (result.busy) return refuse("A check is already running. Try again in a minute.");
        if (result.error) return NextResponse.json({ success: false, error: result.error, result, ...(await everything()) });
        return NextResponse.json({ success: true, result, ...(await everything()) });
      }
      case "saveOffice": {
        await saveOffice({ address: String(body.address ?? ""), radiusFt: Number(body.radiusFt) }, by);
        return NextResponse.json({ success: true, ...(await ignoreInfo()) });
      }
      case "findOffice": {
        await findOfficeOnMap(by);
        return NextResponse.json({ success: true, ...(await ignoreInfo()) });
      }
      case "ignoreAccount": {
        await addIgnoredAccounts([String(body.accountId ?? "")], by);
        return NextResponse.json({ success: true, ...(await ignoreInfo()) });
      }
      case "unignoreAccount": {
        await removeIgnoredAccount(String(body.accountId ?? ""));
        return NextResponse.json({ success: true, ...(await ignoreInfo()) });
      }
      case "disconnect": {
        await disconnect();
        return NextResponse.json({ success: true, ...(await everything()) });
      }
      default:
        return refuse("Unknown action.");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "That did not save. Try again.";
    console.error("[bouncie POST]", message);
    return refuse(message);
  }
}
