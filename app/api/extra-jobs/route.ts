// Extra Jobs API (/extra-jobs). Staff only (proxy.ts default gate).
// Postgres only; see lib/pg/extra-jobs.ts. Where the tables are not in the
// database yet, GET answers { ready: false } and the pages say so.

import { NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { sendExtraJobCancelled, sendExtraJobDone, sendExtraJobSetUp } from "@/lib/extraJobEmail";
import { SOURCES, checkNewExtraJob, isDay, type ExtraJob, type ExtraJobSource, type NewExtraJob } from "@/lib/extraJobs";
import { extraJobPrefill, markateReady, type ExtraJobPrefill } from "@/lib/pg/markate";
import {
  addJobEstimate,
  cancelExtraJob,
  createExtraJob,
  estimatesReady,
  extraJobsReady,
  finishExtraJob,
  getExtraJob,
  getFormChoices,
  getJobAccount,
  getPayReport,
  inHouseReady,
  commissionTypeReady,
  listExtraJobs,
  noChargeReady,
  subPayBlankReady,
  stampEmailed,
  updateExtraJob,
} from "@/lib/pg/extra-jobs";

const clean = (value: unknown) => String(value ?? "").trim();
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });
const noStore = { headers: { "Cache-Control": "no-store" } };

/** Tells the office. A failed email never undoes the save; the screen says the email did not go out. */
async function tellOffice(job: ExtraJob, which: "setup" | "done" | "cancel", origin: string): Promise<boolean> {
  try {
    const sent = which === "setup" ? await sendExtraJobSetUp(job, origin) : which === "done" ? await sendExtraJobDone(job, origin) : await sendExtraJobCancelled(job, origin);
    if (sent) await stampEmailed(job.id, which);
    return sent;
  } catch (error) {
    console.error(`[extra-jobs] ${which} email failed:`, error instanceof Error ? error.message : error);
    return false;
  }
}

export async function GET(request: NextRequest) {
  try {
    if (!(await extraJobsReady())) return NextResponse.json({ success: true, ready: false }, noStore);
    const params = request.nextUrl.searchParams;
    const view = params.get("view");

    if (view === "form") {
      const identity = await getAdminIdentity(request);
      // estimatesOn: the Estimate # and the estimate upload are on the form (migration 061).
      return NextResponse.json({ success: true, ready: true, estimatesOn: await estimatesReady(), ...(await getFormChoices(clean(identity?.name))) }, noStore);
    }

    if (view === "pay") {
      const from = clean(params.get("from"));
      const to = clean(params.get("to"));
      if (!isDay(from) || !isDay(to) || to < from) return refuse("Pick the first and the last day of the pay period.");
      return NextResponse.json({ success: true, ready: true, from, to, rows: await getPayReport(from, to) }, noStore);
    }

    const id = clean(params.get("id"));
    if (id) {
      const job = await getExtraJob(id);
      if (!job) return refuse("That extra job was not found.", 404);
      return NextResponse.json({ success: true, ready: true, job, account: await getJobAccount(job.accountId) }, noStore);
    }

    return NextResponse.json({ success: true, ready: true, jobs: await listExtraJobs() }, noStore);
  } catch (error) {
    console.error("[extra-jobs GET]", error instanceof Error ? error.message : error);
    return refuse("The extra jobs did not load.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!(await extraJobsReady())) return refuse("Extra Jobs is not set up in this database yet.", 409);
    const identity = await getAdminIdentity(request);
    if (!identity) return refuse("Log in first.", 401);
    const by = clean(identity.name) || "Staff";
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = clean(body.action);
    const origin = request.nextUrl.origin;

    // Step 2: the manager sets it up. Also creates the one-time Sale, then tells the office (step 3).
    // "update" is the same form again, for a job that is still on Set up.
    if (action === "create" || action === "update") {
      const source = clean(body.source) as ExtraJobSource;
      // "From Markate" is never picked; a job the import made keeps it when edited.
      const keepsMarkate = source === "markate" && action === "update" && (await getExtraJob(clean(body.id)))?.source === "markate";
      if (!keepsMarkate && !SOURCES.some((option) => option.value === source)) return refuse("Pick how it came in.");
      // In-house: our own crew did it. No sub, no sub pay (migration 067).
      const inHouse = body.inHouse === true;
      if (inHouse && !(await inHouseReady())) return refuse("In-house is not set up in this database yet. Pick the sub.", 409);
      // No charge to customer (migration 098): no price, no Who sold it, no Sale. The sub pay is still needed.
      const noCharge = body.noCharge === true;
      if (noCharge && !(await noChargeReady())) return refuse("No charge is not set up in this database yet. Enter the customer price.", 409);
      const blankPay = body.subPay === null || body.subPay === undefined || clean(body.subPay) === "";
      // Customer pays: the sub pay is required (a blank never becomes $0).
      if (!inHouse && blankPay && !noCharge) return refuse("Enter the sub pay.");
      if (noCharge && blankPay && !inHouse && !(await subPayBlankReady())) return refuse("Enter the sub pay. Leaving it blank works once database update 099 is in.", 409);
      // One-time 10% / Recurring 4% (migration 078). Left out = One-time. Never Recurring with No charge.
      const commissionType = !noCharge && clean(body.commissionType) === "recurring" ? "recurring" : "one_time";
      if (commissionType === "recurring" && !(await commissionTypeReady())) return refuse("Recurring is not set up in this database yet. Pick One-time.", 409);
      const input: NewExtraJob = {
        accountId: clean(body.accountId),
        accountName: clean(body.accountName),
        source,
        description: clean(body.description),
        jobDate: clean(body.jobDate),
        customerPrice: noCharge ? 0 : Math.round(Number(body.customerPrice) * 100) / 100,
        subId: inHouse ? "" : clean(body.subId),
        subName: inHouse ? "" : clean(body.subName),
        // No charge: the Sub pay box may be left blank (kept empty, not $0; migration 099).
        subPay: inHouse ? 0 : noCharge && blankPay ? null : Math.round(Number(body.subPay) * 100) / 100,
        inHouse,
        crewNames: inHouse ? clean(body.crewNames) : "",
        noCharge,
        soldBy: noCharge ? "" : clean(body.soldBy),
        woNumber: clean(body.woNumber),
        // Optional (migration 061). Left out = left as it is.
        estimateNumber: body.estimateNumber === undefined ? undefined : clean(body.estimateNumber),
        commissionType,
        recurringStartDate: commissionType === "recurring" ? clean(body.recurringStartDate) : "",
        recurringEndDate: commissionType === "recurring" ? clean(body.recurringEndDate) : "",
      };
      const problem = checkNewExtraJob(input);
      if (problem) return refuse(problem);
      if (action === "update") {
        const changed = await updateExtraJob(clean(body.id), input, by);
        if (changed === "not-found") return refuse("That extra job was not found.", 404);
        if (changed === "locked") return refuse("This job is done or cancelled, so it cannot be changed.", 409);
        return NextResponse.json({ success: true, job: changed });
      }
      // Made from a Markate estimate: never twice, and its number is the one on file.
      let fromMarkate: ExtraJobPrefill | null = null;
      const markateId = clean(body.markateId);
      if (markateId) {
        fromMarkate = (await markateReady()) ? await extraJobPrefill(markateId) : null;
        if (!fromMarkate) return refuse("That estimate cannot be made into an extra job.", 404);
        if (fromMarkate.extraJob) return refuse(`Extra job ${fromMarkate.extraJob.number} was already made from this estimate.`, 409);
        input.estimateNumber = fromMarkate.estimateNumber;
      }
      let job = await createExtraJob(input, by);
      // The estimate's Markate link goes on the job. If it fails, the job is still saved.
      if (fromMarkate?.estimateUrl) {
        try {
          await addJobEstimate(job.id, { url: fromMarkate.estimateUrl, fileName: `Markate estimate ${fromMarkate.estimateNumber}`, contentType: "text/html" }, by);
          job = (await getExtraJob(job.id)) ?? job;
        } catch (error) {
          console.error("[extra-jobs] Markate link:", error instanceof Error ? error.message : error);
        }
      }
      const emailed = await tellOffice(job, "setup", origin);
      return NextResponse.json({ success: true, job: { ...job, setupEmailed: emailed }, emailed });
    }

    // Step 4: the manager taps Done (with an after photo if there is one), which tells the office it is ready to invoice (step 5).
    if (action === "done") {
      const result = await finishExtraJob(clean(body.id), by, clean(body.note));
      if (result === "not-found") return refuse("That extra job was not found.", 404);
      if (result === "already") return refuse("This job was already marked done.", 409);
      if (result === "cancelled") return refuse("This job was cancelled.", 409);
      const emailed = await tellOffice(result, "done", origin);
      return NextResponse.json({ success: true, job: { ...result, doneEmailed: emailed }, emailed });
    }

    // Cancel: only while it is on Set up, and only with a reason. The Sale is cancelled with it and the office is told.
    if (action === "cancel") {
      const reason = clean(body.reason);
      if (!reason) return refuse("Write why it is cancelled.");
      const result = await cancelExtraJob(clean(body.id), by, reason);
      if (result === "not-found") return refuse("That extra job was not found.", 404);
      if (result === "locked") return refuse("This job is done or already cancelled, so it cannot be cancelled here.", 409);
      const emailed = await tellOffice(result, "cancel", origin);
      return NextResponse.json({ success: true, job: { ...result, cancelEmailed: emailed }, emailed });
    }

    // An email that did not go out can be sent again from the job's page.
    if (action === "resendEmail") {
      const job = await getExtraJob(clean(body.id));
      if (!job) return refuse("That extra job was not found.", 404);
      const emailed = await tellOffice(job, job.status === "done" ? "done" : job.status === "cancelled" ? "cancel" : "setup", origin);
      if (!emailed) return refuse("The email did not go out. Tell the office yourself for now.", 502);
      return NextResponse.json({ success: true, emailed });
    }

    return refuse("Unknown action.");
  } catch (error) {
    console.error("[extra-jobs POST]", error instanceof Error ? error.message : error);
    return refuse("That did not save. Try again.", 500);
  }
}
