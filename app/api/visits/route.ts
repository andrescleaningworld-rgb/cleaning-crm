import { NextRequest, NextResponse } from "next/server";
import { fetchAppsScript, AppsScriptFetchError } from "@/lib/appsScriptFetch";
import { addVisit, getVisitsAppsScriptShape, visitsOnPostgres } from "@/lib/data/visits";
import { getAdminIdentity } from "@/lib/adminSession";
import { lastVisitByAccount, visitFilterLists } from "@/lib/pg/visits";
import { visitTimesById } from "@/lib/pg/bouncie";
import { confirmVehicleVisit } from "@/lib/pg/visit-review";
import { listDeletedVisits, sameDayMessage, sameDayVisit } from "@/lib/pg/visit-delete";

const SCRIPT_URL = process.env.GOOGLE_SCRIPT_URL;

// Apps Script latency has been measured spiking to ~14s on a single call;
// this must comfortably exceed the per-attempt timeout in fetchAppsScript
// (18s) plus its one retry plus backoff, or Vercel would kill the function
// before our own retry/error-handling logic gets a chance to run. Matches
// the budget used by /api/accounts and /api/subcontractor-portal for the
// same upstream.
export const maxDuration = 45;

type ScriptResponse = {
  success?: boolean;
  error?: string;
  message?: string;
  id?: string;
  visits?: unknown[];
  data?: unknown[];
};

type VisitRequestBody = {
  accountId?: string;
  accountName?: string;
  date?: string;
  visitType?: string;
  manager?: string;
  completedBy?: string;
  subcontractor?: string;
  condition?: string;
  followUpNeeded?: string;
  followUpDate?: string;
  notes?: string;
  /** "Fill in details" on a vehicle stop: fill in THIS auto visit instead of adding one (lib/pg/visit-review.ts). */
  reviewVisitId?: string;
  /** "Save anyway": the person saw the same-day warning and still wants this visit. */
  saveAnyway?: boolean;
};

function clean(value: unknown): string {
  return String(value ?? "").trim();
}

const LIST_HEADERS = { "Cache-Control": "public, max-age=30, stale-while-revalidate=60" };

export async function GET(request: NextRequest) {
  try {
    // ?last=1: each account's last visit date, read from Postgres (the
    // Accounts list's "Last visited" filter, sort and Print column).
    // Managers and the owner only.
    if (request.nextUrl.searchParams.get("last") === "1") {
      const noStore = { "Cache-Control": "no-store" };
      const identity = await getAdminIdentity(request);
      if (identity?.role !== "manager" && identity?.role !== "owner") {
        return NextResponse.json({ success: false, error: "Only managers and the owner can see last visits." }, { status: 403, headers: noStore });
      }
      // from / to (Visits -> "Not visited"): only visits in those dates count.
      const range = { from: request.nextUrl.searchParams.get("from") ?? "", to: request.nextUrl.searchParams.get("to") ?? "" };
      return NextResponse.json({ success: true, lastVisits: await lastVisitByAccount(range) }, { headers: noStore });
    }

    // ?filters=1: Visits -> Filter and sort's Subcontractor list and the
    // active accounts with their sub (by ID) and manager. Staff only.
    if (request.nextUrl.searchParams.get("filters") === "1") {
      const noStore = { "Cache-Control": "no-store" };
      if (!(await getAdminIdentity(request))) {
        return NextResponse.json({ success: false, error: "Log in first." }, { status: 401, headers: noStore });
      }
      return NextResponse.json({ success: true, ...(await visitFilterLists()) }, { headers: noStore });
    }

    // ?deleted=1: Visits -> Deleted visits (owner only): visits removed with
    // Delete visit (migration 116), newest first, to open and restore.
    if (request.nextUrl.searchParams.get("deleted") === "1") {
      const noStore = { "Cache-Control": "no-store" };
      const identity = await getAdminIdentity(request);
      if (identity?.role !== "owner") {
        return NextResponse.json({ success: false, error: "Only the owner can see deleted visits." }, { status: 403, headers: noStore });
      }
      return NextResponse.json({ success: true, deleted: await listDeletedVisits() }, { headers: noStore });
    }

    // DATA_SOURCE_VISITS=postgres: the same list, in the same shape, without
    // Apps Script.
    if (visitsOnPostgres()) {
      // Staff only (proxy.ts admin gate): Bouncie arrival / departure / time on
      // site and where the visit came from (Auto = Bouncie, Manual = typed in).
      const [visits, times] = await Promise.all([getVisitsAppsScriptShape(), visitTimesById()]);
      const withTimes = visits.map((visit) => {
        const t = times.get(visit.id);
        return {
          ...visit,
          employee: visit.completedBy,
          source: t?.source === "bouncie" ? "Auto" : "Manual",
          // Linked to a Bouncie stop (made by one, or a stop joined it): the 🚗 "From vehicle" tag.
          fromVehicle: Boolean(t),
          arrivedAt: t?.arrivedAt ?? "",
          departedAt: t?.departedAt ?? "",
          minutesOnSite: t?.minutesOnSite ?? null,
          vehicle: t?.vehicle ?? "",
        };
      });
      return NextResponse.json({ success: true, visits: withTimes }, { headers: LIST_HEADERS });
    }

    if (!SCRIPT_URL) {
      return NextResponse.json(
        {
          success: false,
          error: "Missing GOOGLE_SCRIPT_URL in .env.local",
        },
        { status: 500 }
      );
    }

    let response: Response;
    try {
      // Read-only action — safe to retry after a throw (timeout/network
      // failure), unlike addVisit in POST below.
      response = await fetchAppsScript(
        `${SCRIPT_URL}?action=getVisits`,
        { method: "GET", cache: "no-store" },
        undefined,
        { retryOn5xx: true, retryOnThrow: true }
      );
    } catch (error) {
      if (error instanceof AppsScriptFetchError) {
        console.error("[visits] Apps Script call failed:", error.message);
        return NextResponse.json(
          { success: false, error: error.message },
          { status: error.status }
        );
      }
      throw error;
    }

    const text = await response.text();

    let data: ScriptResponse;

    try {
      data = JSON.parse(text) as ScriptResponse;
    } catch {
      console.error(
        `[visits] Apps Script did not return valid JSON (status=${response.status}):`,
        text.slice(0, 500)
      );
      return NextResponse.json(
        {
          success: false,
          error: "Google Script did not return valid JSON while loading visits.",
          rawResponse: text,
        },
        { status: 500 }
      );
    }

    if (!response.ok || data.success === false) {
      console.error(
        `[visits] Apps Script returned a failure (status=${response.status}):`,
        data.error || data
      );
      return NextResponse.json(
        {
          success: false,
          error: data.error || "Failed to load visits from Google Script.",
          rawResponse: data,
        },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        visits: Array.isArray(data.visits)
          ? data.visits
          : Array.isArray(data.data)
            ? data.data
            : [],
      },
      { headers: LIST_HEADERS }
    );
  } catch (error) {
    console.error(
      "[visits] unexpected error loading visits:",
      error instanceof Error ? error.message : error
    );
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Unknown error loading visits.",
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!visitsOnPostgres() && !SCRIPT_URL) {
      return NextResponse.json(
        {
          success: false,
          error: "Missing GOOGLE_SCRIPT_URL in .env.local",
        },
        { status: 500 }
      );
    }

    const body = (await request.json()) as VisitRequestBody;

    const payload = {
      action: "addVisit",

      accountId: clean(body.accountId),
      accountName: clean(body.accountName),

      date: clean(body.date),
      visitDate: clean(body.date),

      visitType: clean(body.visitType),

      manager: clean(body.manager),
      completedBy: clean(body.manager || body.completedBy),

      subcontractor: clean(body.subcontractor),

      condition: clean(body.condition),
      conditionScore: clean(body.condition),

      followUpNeeded: clean(body.followUpNeeded),
      followUpDate: clean(body.followUpDate),

      notes: clean(body.notes),
    };

    console.log("Saving visit payload:", payload);

    // "Fill in details" on a vehicle stop: the same auto visit is filled in and
    // counts from now on. No new visit is made.
    const reviewVisitId = clean(body.reviewVisitId);

    // Same account, same person, same day already saved: ask first
    // ("Greg already logged a visit here today at 3:42 PM. Save anyway?").
    // The form sends saveAnyway: true when they tap Save anyway. Never blocks a
    // save when the check itself fails.
    if (!body.saveAnyway && (visitsOnPostgres() || reviewVisitId)) {
      try {
        const found = await sameDayVisit({
          accountId: payload.accountId,
          accountName: payload.accountName,
          date: payload.visitDate,
          person: payload.completedBy,
          except: reviewVisitId,
        });
        if (found) {
          return NextResponse.json(
            { success: false, duplicate: { visitId: found.visitId, completedBy: found.completedBy, savedAt: found.savedAt }, error: sameDayMessage(found, payload.visitDate) },
            { status: 409 }
          );
        }
      } catch (error) {
        console.error("[visits] same-day check:", error instanceof Error ? error.message : error);
      }
    }
    if (reviewVisitId) {
      const identity = await getAdminIdentity(request);
      if (!identity) return NextResponse.json({ success: false, error: "Log in first." }, { status: 401 });
      const saved = await confirmVehicleVisit(
        reviewVisitId,
        {
          accountId: payload.accountId,
          accountName: payload.accountName,
          visitDate: payload.visitDate,
          visitType: payload.visitType,
          completedBy: payload.completedBy,
          condition: payload.conditionScore,
          followUpNeeded: payload.followUpNeeded,
          followUpDate: payload.followUpDate,
          notes: payload.notes,
        },
        String(identity.name ?? "").trim() || "Staff"
      );
      return NextResponse.json({ success: true, id: saved.id, message: "Visit saved. The vehicle stop is reviewed." });
    }

    // DATA_SOURCE_VISITS=postgres: saved directly, same answer shape.
    if (visitsOnPostgres()) {
      const saved = await addVisit({
        accountId: payload.accountId,
        accountName: payload.accountName,
        visitDate: payload.visitDate,
        visitType: payload.visitType,
        completedBy: payload.completedBy,
        condition: payload.conditionScore,
        followUpNeeded: payload.followUpNeeded,
        followUpDate: payload.followUpDate,
        notes: payload.notes,
      });
      return NextResponse.json({
        success: true,
        id: saved.id,
        message: "Visit saved successfully.",
        sentPayload: payload,
        scriptResponse: { success: true, id: saved.id },
      });
    }

    if (!SCRIPT_URL) throw new Error("Missing GOOGLE_SCRIPT_URL in .env.local");

    let response: Response;
    try {
      response = await fetchAppsScript(
        SCRIPT_URL,
        {
          method: "POST",
          headers: {
            "Content-Type": "text/plain;charset=utf-8",
          },
          body: JSON.stringify(payload),
          cache: "no-store",
        },
        undefined,
        {
          retryOn5xx: true,
          // addVisit's Apps Script handler isn't in this repo to confirm it
          // upserts rather than appending a row — same reasoning
          // app/api/accounts/route.ts uses to withhold retryOnThrow from
          // addAccount. A blind retry on an ambiguous timeout risks a
          // duplicate visit row.
          retryOnThrow: false,
        }
      );
    } catch (error) {
      if (error instanceof AppsScriptFetchError) {
        console.error(
          "[visits] Apps Script addVisit call failed:",
          error.message,
          "payload:",
          payload
        );
        return NextResponse.json(
          { success: false, error: error.message, sentPayload: payload },
          { status: error.status }
        );
      }
      throw error;
    }

    const text = await response.text();

    let data: ScriptResponse;

    try {
      data = JSON.parse(text) as ScriptResponse;
    } catch {
      console.error(
        `[visits] Apps Script did not return valid JSON on save (status=${response.status}):`,
        text.slice(0, 500)
      );
      return NextResponse.json(
        {
          success: false,
          error: "Google Script did not return valid JSON while saving visit.",
          sentPayload: payload,
          rawResponse: text,
        },
        { status: 500 }
      );
    }

    if (!response.ok || data.success === false) {
      console.error(
        `[visits] Apps Script rejected addVisit (status=${response.status}):`,
        data.error || data
      );
      return NextResponse.json(
        {
          success: false,
          error: data.error || "Failed to save visit to Google Script.",
          sentPayload: payload,
          rawResponse: data,
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      id: data.id || "",
      message: data.message || "Visit saved successfully.",
      sentPayload: payload,
      scriptResponse: data,
    });
  } catch (error) {
    console.error(
      "[visits] unexpected error saving visit:",
      error instanceof Error ? error.message : error
    );
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Unknown error saving visit.",
      },
      { status: 500 }
    );
  }
}