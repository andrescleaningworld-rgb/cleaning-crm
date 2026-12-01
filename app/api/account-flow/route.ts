// The New Account flow (lib/pg/account-flow.ts). Staff only: this path falls
// through to proxy.ts's default admin gate.
//
// GET  ?accountId=X                         the flow (null for an account that has none)
// GET  ?list=1                              every new account still in the flow (Accounts Center)
// POST { action: "create", ... }            Add account with its switch on (app/accounts/new/page.tsx);
//                                            markateEstimateId: made from that Markate estimate (once only; it leaves From Markate)
// POST { action: "previewOffer", accountId, subId }                  step 2: what the sub will get (nothing sent)
// POST { action: "offer", accountId, subId, days, start, minutes }   step 2
// POST { action: "takeBack", accountId }    step 3: pick someone else
// POST { action: "done", accountId, step }  steps 4 and 6
// POST { action: "markDone", accountId, step }  any step: "Mark done" (a later step is done ahead)
// POST { action: "undo", accountId, step }  a step marked done by mistake
// POST { action: "subNo", accountId }       step 3 from the office: the sub said no, back to step 2
// POST { action: "startDate", accountId, startDate }                 step 7
// POST { action: "followUp", accountId, note }                       step 8
// POST { action: "note", accountId, note }  why the current step is stuck
// POST { action: "schedule", accountId, step: "survey" | "walkthrough", date, time }
//      the day and time of the site survey / walkthrough: its to-do, on the calendar (lib/pg/flow-todos.ts)
//
// After every change, the account's step to-dos follow (First cleaning, the
// follow-up, Done / Undo), and the GET brings them in line too (a start date
// changed on the account page).

import { after, NextRequest, NextResponse } from "next/server";
import { getAdminIdentity } from "@/lib/adminSession";
import { accountEmailProblem } from "@/lib/emailAddress";
import { invalidateAccountLists } from "@/app/api/accounts/route";
import { notifyBoardSquare } from "@/lib/pg/board-sms";
import { markateEstimateState, markStarted } from "@/lib/pg/markate";
import {
  FlowError,
  confirmStartDate,
  createAcceptedAccount,
  flowsReady,
  followUpDone,
  getFlowDetail,
  listOpenFlows,
  markStepDone,
  markSubSaidNo,
  previewOffer,
  sendOffer,
  setStuckNote,
  syncAutoSteps,
  takeOfferBack,
  tapDone,
  undoStep,
} from "@/lib/pg/account-flow";
import { isFlowStep } from "@/lib/accountFlow";
import { FlowScheduleError, flowSchedule, scheduleFlowStep, syncFlowToDos } from "@/lib/pg/flow-todos";

const clean = (value: unknown) => String(value ?? "").trim();
const refuse = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });
const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: NextRequest) {
  try {
    if (!(await flowsReady())) return NextResponse.json({ success: true, ready: false, flow: null, flows: [] }, noStore);
    // Accounts Center → New accounts: every new account still in the flow.
    if (request.nextUrl.searchParams.get("list") === "1") {
      const identity = await getAdminIdentity(request);
      await syncAutoSteps().catch((error) => console.error("[account-flow list] sync:", error instanceof Error ? error.message : error));
      return NextResponse.json({ success: true, ready: true, flows: await listOpenFlows(clean(identity?.name)) }, noStore);
    }
    const accountId = clean(request.nextUrl.searchParams.get("accountId"));
    if (!accountId) return refuse("accountId is required.");
    const flow = await getFlowDetail(accountId);
    if (flow) await syncFlowToDos(accountId, { origin: new URL(request.url).origin });
    return NextResponse.json({ success: true, ready: true, flow: flow ? { ...flow, schedule: await flowSchedule(accountId) } : null }, noStore);
  } catch (error) {
    console.error("[account-flow GET]", error instanceof Error ? error.message : error);
    return refuse("The new-account steps did not load.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!(await flowsReady())) return refuse("New-account steps are not turned on here yet.", 409);
    const identity = await getAdminIdentity(request);
    if (!identity) return refuse("Log in first.", 401);
    const by = clean(identity.name) || "Staff";
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = clean(body.action);
    const accountId = clean(body.accountId);
    const origin = new URL(request.url).origin;
    // The step to-dos follow each change (never fails the step; see lib/pg/flow-todos.ts).
    const followToDos = (reopen = false) => syncFlowToDos(accountId, { origin, reopen });

    if (action === "schedule") {
      const step = clean(body.step);
      if (step !== "survey" && step !== "walkthrough") return refuse("Only the site survey and the walkthrough get a day and time.");
      await scheduleFlowStep(accountId, step, clean(body.date), clean(body.time), origin);
      return NextResponse.json({ success: true });
    }

    if (action === "create") {
      const accountName = clean(body.accountName);
      const manager = clean(body.manager);
      if (!accountName) return refuse("Type the customer name.");
      if (!manager) return refuse("Pick the account manager.");
      // One plain address: the welcome packet, check-ins and the portal login go to exactly it.
      const emailProblem = accountEmailProblem(body.email);
      if (emailProblem) return refuse(emailProblem);
      // Made from a Markate estimate: only once. A second Save is refused before a second account is made.
      const markateId = clean(body.markateEstimateId);
      if (markateId) {
        const state = await markateEstimateState(markateId);
        if (state?.outcome === "started") {
          return refuse(state.accountId ? `This Markate estimate was already started as account ${state.accountId}. Open that account instead.` : "This Markate estimate was already started.", 409);
        }
      }
      const saved = await createAcceptedAccount(
        {
          accountName,
          address: clean(body.address),
          city: clean(body.city),
          state: clean(body.state),
          zip: clean(body.zip),
          latitude: clean(body.latitude),
          longitude: clean(body.longitude),
          monthlyRevenue: clean(body.monthlyRevenue).replace(/[^0-9.]/g, ""),
          contactName: clean(body.contactName),
          phone: clean(body.phone),
          frequency: clean(body.frequency),
          monthlySubcontractorPay: clean(body.monthlySubcontractorPay).replace(/[^0-9.]/g, ""),
          subPricePerCleaning: clean(body.subPricePerCleaning).replace(/[^0-9.]/g, ""),
          email: clean(body.email),
          manager,
          estimateUrl: clean(body.estimateUrl),
          estimateName: clean(body.estimateName),
          // Optional details from Add account (switch on), kept on the account.
          cleaningDays: clean(body.cleaningDays),
          cleaningTime: clean(body.cleaningTime),
          scopeOfWork: clean(body.scopeOfWork),
          hasKey: clean(body.hasKey),
          alarmCode: clean(body.alarmCode),
          keyAlarmAccessInfo: clean(body.keyAlarmAccessInfo),
          notes: clean(body.notes).slice(0, 4000),
          billingAddress: clean(body.billingAddress),
          estimateNumber: clean(body.estimateNumber).slice(0, 60),
          estimateDate: /^\d{4}-\d{2}-\d{2}$/.test(clean(body.estimateDate)) ? clean(body.estimateDate) : "",
        },
        by
      );
      // Off the From Markate list (and its Board paper down), linked to the new account.
      if (markateId) {
        await markStarted(markateId, saved.accountId, by).catch((error) => console.error("[account-flow markate started]", error instanceof Error ? error.message : error));
      }
      await invalidateAccountLists();
      // The usual board text: the manager hears about the paper in their square (not when they made it themselves).
      if (saved.square) {
        const origin = new URL(request.url).origin;
        const byStaffId = clean(identity.staffId);
        after(() => notifyBoardSquare({ square: saved.square, byStaffId, paperId: saved.accountId, title: accountName, accountName, notes: "New accepted account", origin, routeContext: "account-flow/create" }));
      }
      return NextResponse.json({ success: true, accountId: saved.accountId });
    }

    if (!accountId) return refuse("accountId is required.");

    // "Preview before sending": who the offer goes to and the exact text. Nothing is sent or saved.
    if (action === "previewOffer") {
      const subId = clean(body.subId);
      if (!subId) return refuse("Pick a subcontractor.");
      return NextResponse.json({ success: true, preview: await previewOffer(accountId, subId) });
    }

    if (action === "offer") {
      const subId = clean(body.subId);
      if (!subId) return refuse("Pick a subcontractor.");
      const minutes = Math.round(Number(body.minutes));
      const { subName } = await sendOffer(accountId, { subId, days: clean(body.days), start: clean(body.start), minutes: Number.isFinite(minutes) ? minutes : 0 }, by);
      return NextResponse.json({ success: true, subName });
    }

    if (action === "takeBack") {
      await takeOfferBack(accountId, by);
      return NextResponse.json({ success: true });
    }

    if (action === "done") {
      const step = clean(body.step);
      if (step !== "call" && step !== "walkthrough") return refuse("That step is not finished with a Done button.");
      await tapDone(accountId, step, by);
      await followToDos();
      return NextResponse.json({ success: true });
    }

    if (action === "markDone" || action === "undo") {
      const step = clean(body.step);
      if (!isFlowStep(step)) return refuse("Unknown step.");
      if (action === "markDone") await markStepDone(accountId, step, by);
      else await undoStep(accountId, step, by);
      await followToDos(action === "undo");
      // Step 3's Yes sets the account's Subcontractor; the last step makes it Active.
      await invalidateAccountLists();
      return NextResponse.json({ success: true });
    }

    if (action === "subNo") {
      await markSubSaidNo(accountId, by);
      await followToDos(true);
      return NextResponse.json({ success: true });
    }

    if (action === "startDate") {
      await confirmStartDate(accountId, clean(body.startDate), by);
      await followToDos();
      await invalidateAccountLists();
      return NextResponse.json({ success: true });
    }

    if (action === "followUp") {
      await followUpDone(accountId, clean(body.note), by);
      await followToDos();
      await invalidateAccountLists();
      return NextResponse.json({ success: true });
    }

    if (action === "note") {
      await setStuckNote(accountId, clean(body.note), by);
      return NextResponse.json({ success: true });
    }

    return refuse("Unknown action.");
  } catch (error) {
    if (error instanceof FlowError || error instanceof FlowScheduleError) return refuse(error.message, 409);
    console.error("[account-flow POST]", error instanceof Error ? error.message : error);
    return refuse(error instanceof Error && error.message.startsWith("The start date") ? error.message : "That did not save. Try again.", 500);
  }
}
