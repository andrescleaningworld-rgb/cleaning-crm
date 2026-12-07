// Markate extra work -> Extra Jobs + Sales (lib/pg/markate-extra-work.ts).
// Staff login (proxy.ts's admin gate); the settings and the Dry run are owner only.
// Read-only against Markate: every Markate call here is a GET.
//
// GET  ?view=settings                 owner: switch, start day, last run, Needs a match, the log
// GET  ?subPay=<extra job id>          staff: the job + the sub list, for the paper's sub pay box
// POST { action: "save", importOn, startDate }      owner (start day never before 2027-01-01)
// POST { action: "dryRun", from, to }               owner: reads Markate, writes nothing
// POST { action: "pick", logId, accountId }         staff: Needs a match -> this account
// POST { action: "dismiss", logId }                 staff: Needs a match -> skip it
// POST { action: "subPay", jobId, subId, subPay }   staff: the paper's Fill in sub pay
// POST { action: "inHouse", jobId }                 staff: the paper's In-house, no sub pay
import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { markateReady, markateStatus } from "@/lib/pg/markate";
import {
  dismissMatch,
  extraWorkReady,
  extraWorkSettings,
  listExtraWorkLog,
  markInHouse,
  pickAccount,
  runExtraWork,
  saveExtraWorkSettings,
  setSubPay,
  subPayChoices,
} from "@/lib/pg/markate-extra-work";

// The Dry run can wait on Markate's call limit; it stops reading after about 4 minutes.
export const maxDuration = 300;

const clean = (value: unknown) => String(value ?? "").trim();
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });
const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity) return refuse("Log in first.", 401);
    if (!(await markateReady()) || !(await extraWorkReady())) return NextResponse.json({ success: true, ready: false }, noStore);
    const params = request.nextUrl.searchParams;
    const jobId = clean(params.get("subPay"));
    if (jobId) {
      if (!/^\d+$/.test(jobId)) return refuse("That extra job was not found.", 404);
      const choices = await subPayChoices(jobId);
      if (!choices) return refuse("That extra job was not found.", 404);
      return NextResponse.json({ success: true, ready: true, ...choices }, noStore);
    }
    if (params.get("view") === "settings") {
      if (identity.role !== "owner") return refuse("Only the owner can see this.", 403);
      const [settings, needsMatch, log, status] = await Promise.all([extraWorkSettings(), listExtraWorkLog("needs_match"), listExtraWorkLog("recent"), markateStatus()]);
      return NextResponse.json({ success: true, ready: true, connected: status.connected, settings, needsMatch, log }, noStore);
    }
    return refuse("Nothing asked for.");
  } catch (error) {
    console.error("[markate extra-work GET]", error instanceof Error ? error.message : error);
    return refuse("That did not load. Try again.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const identity = await getAdminIdentity(request);
    if (!identity) return refuse("Log in first.", 401);
    if (!(await markateReady()) || !(await extraWorkReady())) return refuse("Markate extra work is not set up in this database yet.", 409);
    const by = clean(identity.name) || "Staff";
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = clean(body.action);
    const owner = identity.role === "owner";

    if (action === "save") {
      if (!owner) return refuse("Only the owner can change this.", 403);
      const problem = await saveExtraWorkSettings({ importOn: body.importOn === true, startDate: clean(body.startDate) }, by);
      if (problem) return refuse(problem);
      return NextResponse.json({ success: true, settings: await extraWorkSettings() });
    }

    if (action === "dryRun") {
      if (!owner) return refuse("Only the owner can run this.", 403);
      const result = await runExtraWork({ dryRun: true, from: clean(body.from), to: clean(body.to) });
      if (result.error) return refuse(result.error);
      return NextResponse.json({ success: true, result });
    }

    const logId = clean(body.logId);
    if (action === "pick") {
      if (!/^\d+$/.test(logId)) return refuse("Pick one from the list.");
      const accountId = clean(body.accountId);
      if (!accountId) return refuse("Pick the account.");
      const picked = await pickAccount(logId, accountId, by);
      if ("error" in picked) return refuse(picked.error, 409);
      return NextResponse.json({ success: true, done: picked.done });
    }
    if (action === "dismiss") {
      if (!/^\d+$/.test(logId)) return refuse("Pick one from the list.");
      if (!(await dismissMatch(logId, by))) return refuse("That one was already decided.", 409);
      return NextResponse.json({ success: true });
    }

    const jobId = clean(body.jobId);
    if (action === "subPay" || action === "inHouse") {
      if (!/^\d+$/.test(jobId)) return refuse("That extra job was not found.", 404);
      if (action === "inHouse") {
        if ((await markInHouse(jobId, by)) === "not-found") return refuse("That Markate extra job was not found.", 404);
        return NextResponse.json({ success: true });
      }
      const pay = Math.round(Number(body.subPay) * 100) / 100;
      if (clean(body.subPay) === "" || !Number.isFinite(pay) || pay < 0) return refuse("Enter the sub pay.");
      const saved = await setSubPay(jobId, clean(body.subId), pay, by);
      if (saved === "no-sub") return refuse("Pick the sub.");
      if (saved === "not-found") return refuse("That Markate extra job was not found.", 404);
      return NextResponse.json({ success: true });
    }

    return refuse("Unknown action.");
  } catch (error) {
    console.error("[markate extra-work POST]", error instanceof Error ? error.message : error);
    return refuse("That did not work. Try again.", 500);
  }
}
