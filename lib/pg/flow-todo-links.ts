// New-account steps <-> their to-dos, and the quick ways to finish step 8
// ("First-clean follow-up"). Server only.
//
// Step 8, three ways (app/components/follow-up-box.tsx):
//   - Log follow-up visit: the normal Add visit form, filled in; after Save,
//     followUpByVisit finishes the step with the visit as its note.
//   - Done by phone: followUpByPhone, the note also goes to the account's
//     Updates (no email). No visit.
//   - "Visited on <date>": a visit (or a Bouncie stop waiting for review) at
//     the account on or after its start date; one tap = followUpFromVisit.
// Each one: the step is done -> the account goes Live (lib/pg/account-flow.ts).
//
// Steps and to-dos, both ways (migration 110 adds todos.flow_step):
//   - A step done: its to-dos are Done (the four the steps make themselves via
//     lib/pg/flow-todos.ts; hand-made ones linked with flow_step here), and
//     their calendar events are marked Done (never deleted).
//   - Live: every open onboarding to-do of the account is Done: linked ones and
//     hand-made "New Account Onboarding" ones, linked or not.
//   - A linked to-do marked Done (To-Do page, a to-do pin's Done): its step is
//     done once it was that step's last open to-do (afterToDoDone).
// Owner cleanups (preview first, nothing changes until the owner taps):
//   stuckAtFollowUp + markLive, onboardingToDosToClose + closeToDos.

import { getSql } from "@/lib/db";
import { FLOW_STEPS, doneStepsOf, flowIndex, isFlowStep, type FlowStep } from "@/lib/accountFlow";
import { FlowError, followUpDone, markStepDone } from "@/lib/pg/account-flow";
import { syncFlowToDos } from "@/lib/pg/flow-todos";
import { updateToDoStatus, setToDoCalendarFields } from "@/lib/pg/todos";
import { updateCalendarEventForToDo } from "@/lib/googleCalendar";
import { addAccountUpdate } from "@/lib/pg/account-updates";
import { COUNTED_VISIT } from "@/lib/pg/visit-counted";

export const ONBOARDING_TYPE = "New Account Onboarding";
export const FOLLOW_UP_VISIT_TYPE = "Follow-up";
/** The steps a hand-made to-do can belong to (not Sub OK: the sub answers that; not Live). */
export const LINKABLE_STEPS = FLOW_STEPS.filter((step) => step.key !== "live" && step.key !== "subOk").map((step) => ({ key: step.key, label: step.action }));

/** The automatic step to-dos (flow_key '<account>:<key>') and the step whose "done" finishes them. */
const FLOW_KEY_STEP: Record<string, FlowStep | null> = { survey: "survey", walkthrough: "walkthrough", followUp: "followUp", firstClean: null };

const clean = (value: unknown) => String(value ?? "").trim();
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const isOpen = (status: string) => !["done", "cancelled", "canceled"].includes(status.trim().toLowerCase());
const day = (value: string | Date | null | undefined) => (value instanceof Date ? value.toISOString().slice(0, 10) : clean(value).slice(0, 10));

let stepColumn: boolean | null = null;
/** Migration 110 is in (todos.flow_step). */
export async function flowStepReady(): Promise<boolean> {
  if (stepColumn) return true;
  try {
    const rows = (await getSql()`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'todos' AND column_name = 'flow_step') AS ok`) as { ok: boolean }[];
    stepColumn = rows[0]?.ok === true;
  } catch {
    stepColumn = false;
  }
  return stepColumn;
}

/** The account's flow: its step, start date and name. null = no flow. */
async function flowOf(accountId: string): Promise<{ step: FlowStep; startDate: string; accountName: string; manager: string } | null> {
  const rows = (await getSql()`
    SELECT f.step, a.start_date, COALESCE(NULLIF(btrim(a.account_name), ''), f.account_name) AS account_name, f.manager
    FROM account_flows f LEFT JOIN accounts a ON a.id = f.account_id WHERE f.account_id = ${accountId} LIMIT 1
  `) as { step: string; start_date: string | Date | null; account_name: string; manager: string }[];
  const row = rows[0];
  if (!row) return null;
  return { step: isFlowStep(row.step) ? row.step : "packet", startDate: day(row.start_date), accountName: clean(row.account_name), manager: clean(row.manager) };
}

/* ---------- step 8 ---------- */

export type FollowUpVisit = { visitId: string; date: string; type: string; who: string; vehicleStop: boolean };

/** Visits at the account on or after its start date, newest first (Bouncie stops waiting for review too, marked). */
export async function followUpVisits(accountId: string): Promise<FollowUpVisit[]> {
  const flow = await flowOf(accountId);
  if (!flow || flow.step !== "followUp") return [];
  const rows = (await getSql().query(
    `SELECT v.visit_id, v.visit_date, v.visit_type, v.completed_by, COALESCE(to_jsonb(v)->>'review_status', '') AS review
     FROM visits v
     WHERE (v.account_ref = $1 OR lower(btrim(v.account_id_raw)) = lower($1))
       AND v.visit_date >= COALESCE($2::date, '1900-01-01'::date)
       AND (${COUNTED_VISIT("v")} OR COALESCE(to_jsonb(v)->>'review_status', '') = 'pending') AND (to_jsonb(v)->>'deleted_at') IS NULL
     ORDER BY v.visit_date DESC, v.id DESC LIMIT 5`,
    [accountId, flow.startDate || null]
  )) as { visit_id: string; visit_date: string | Date | null; visit_type: string; completed_by: string; review: string }[];
  return rows.map((r) => ({ visitId: clean(r.visit_id), date: day(r.visit_date), type: clean(r.visit_type), who: clean(r.completed_by), vehicleStop: r.review === "pending" }));
}

/** Finishes step 8 with this note, then the to-dos follow (Live closes them all). */
async function finishFollowUp(accountId: string, note: string, by: string, origin = ""): Promise<void> {
  await followUpDone(accountId, note, by);
  await syncFlowToDos(accountId, { origin });
  await closeLinkedToDos(accountId);
}

/** "Log follow-up visit" saved: that visit finishes step 8. */
export async function followUpByVisit(accountId: string, visitId: string, by: string, origin = ""): Promise<void> {
  const visit = (await followUpVisits(accountId)).find((v) => v.visitId === visitId.trim());
  if (!visit) throw new FlowError("That visit was not found at this account after its start date.");
  const rows = (await getSql()`SELECT notes FROM visits WHERE btrim(visit_id) = ${visit.visitId} LIMIT 1`) as { notes: string }[];
  const notes = clean(rows[0]?.notes).slice(0, 500);
  await finishFollowUp(accountId, `Follow-up visit ${visit.date} by ${visit.who || by}${notes ? `: ${notes}` : "."}`, by, origin);
}

/** "Visited on <date> — mark follow-up done?": one tap. */
export async function followUpFromVisit(accountId: string, visitId: string, by: string, origin = ""): Promise<void> {
  const visit = (await followUpVisits(accountId)).find((v) => v.visitId === visitId.trim());
  if (!visit) throw new FlowError("That visit was not found at this account after its start date.");
  await finishFollowUp(accountId, `Visited on ${visit.date} (${visit.vehicleStop ? "vehicle stop" : visit.type || "visit"}${visit.who ? `, ${visit.who}` : ""}). Follow-up marked done by ${by}.`, by, origin);
}

/** "Done by phone": the note finishes step 8 and goes to the account's Updates (no email). */
export async function followUpByPhone(accountId: string, note: string, by: string, origin = ""): Promise<void> {
  const words = note.trim();
  if (!words) throw new FlowError("Write a few words about the call.");
  const flow = await flowOf(accountId);
  if (!flow) throw new FlowError("This account has no new-account steps.");
  await finishFollowUp(accountId, `Follow-up call: ${words}`, by, origin);
  try {
    await addAccountUpdate({ date: today(), accountName: flow.accountName, accountId, updateType: "Follow-up call", manager: by, notes: words, notifyEmail: "" });
  } catch (error) {
    // The step is already done; the Updates note is best effort.
    console.error("[follow-up by phone] the Updates note did not save:", error instanceof Error ? error.message : error);
  }
}

/* ---------- to-dos <-> steps ---------- */

type ToDoRow = { todo_id: string; status: string; notes: string; flow_key: string | null; flow_step: string; task_type: string; account_name: string; why: string; calendar_event_id: string; due_date_raw: string; assigned_to: string; account_key: string };

const toDoColumns = async () =>
  `t.todo_id, t.status, t.notes, t.flow_key, ${(await flowStepReady()) ? "t.flow_step" : "''::text AS flow_step"}, t.task_type, t.account_name, t.why, t.calendar_event_id, t.due_date_raw, t.assigned_to,
   COALESCE(NULLIF(btrim(t.account_ref), ''), NULLIF(btrim(t.account_id_raw), ''), '') AS account_key`;

/** The step a to-do belongs to (null = none). */
function stepOfToDo(row: Pick<ToDoRow, "flow_key" | "flow_step">): FlowStep | null {
  if (row.flow_key) {
    const key = row.flow_key.slice(row.flow_key.lastIndexOf(":") + 1);
    return FLOW_KEY_STEP[key] ?? null;
  }
  return isFlowStep(row.flow_step) && row.flow_step !== "live" ? row.flow_step : null;
}

/** Marks a to-do Done, its calendar event too (✓, reminders off; never deleted). */
async function closeToDo(row: Pick<ToDoRow, "todo_id" | "notes">): Promise<void> {
  const { accountName, why, calendarEventId } = await updateToDoStatus(row.todo_id, "Done", row.notes ?? "");
  if (calendarEventId) {
    const result = await updateCalendarEventForToDo({ eventId: calendarEventId, accountName, why, status: "Done" });
    await setToDoCalendarFields(row.todo_id, { calendarSyncFailed: result.failed });
  }
}

/** The account's open onboarding to-dos: linked ones, and hand-made "New Account Onboarding" ones (by account id, or by name when they have no id). */
async function openOnboardingToDos(accountId: string, accountName: string): Promise<ToDoRow[]> {
  const linked = (await flowStepReady()) ? `OR t.flow_step <> ''` : "";
  return (await getSql().query(
    `SELECT ${await toDoColumns()} FROM todos t
     WHERE lower(btrim(t.status)) NOT IN ('done', 'cancelled', 'canceled')
       AND (t.flow_key LIKE $1 || ':%' OR t.task_type = $3 ${linked})
       AND (t.flow_key LIKE $1 || ':%' OR btrim(COALESCE(t.account_ref, '')) = $1 OR lower(btrim(t.account_id_raw)) = lower($1)
            OR (btrim(COALESCE(t.account_ref, '')) = '' AND btrim(t.account_id_raw) = '' AND $2 <> '' AND lower(btrim(t.account_name)) = lower($2)))`,
    [accountId, accountName, ONBOARDING_TYPE]
  )) as ToDoRow[];
}

/** Which steps are done for the account. */
async function doneSteps(accountId: string): Promise<{ live: boolean; isDone: (step: FlowStep) => boolean } | null> {
  const flow = await flowOf(accountId);
  if (!flow) return null;
  const events = (await getSql()`SELECT step, action FROM account_flow_events WHERE account_id = ${accountId} ORDER BY at, id`) as { step: string; action: string }[];
  // The same rule as the tracker (lib/pg/flow-todos.ts flowFacts): before the current step, or marked done ahead of it.
  const marked = doneStepsOf(events);
  return { live: flow.step === "live", isDone: (step) => flow.step === "live" || flowIndex(step) < flowIndex(flow.step) || marked.includes(step) };
}

/**
 * Closes the account's onboarding to-dos that are finished: linked to a done
 * step, or every one once the account is Live. Best effort, never throws.
 */
export async function closeLinkedToDos(accountId: string): Promise<number> {
  try {
    const steps = await doneSteps(accountId);
    const flow = await flowOf(accountId);
    if (!steps || !flow) return 0;
    let closed = 0;
    for (const row of await openOnboardingToDos(accountId, flow.accountName)) {
      const step = stepOfToDo(row);
      if (steps.live || (step && steps.isDone(step))) {
        await closeToDo(row);
        closed += 1;
      }
    }
    return closed;
  } catch (error) {
    console.error("[flow to-do links] close:", accountId, error instanceof Error ? error.message : error);
    return 0;
  }
}

/**
 * A to-do was just marked Done by a person. When it is linked to a step and
 * was that step's last open to-do, the step is done too (step 8 with the
 * to-do's notes, the account goes Live). Best effort, never throws.
 */
export async function afterToDoDone(toDoId: string, by: string, origin = ""): Promise<void> {
  try {
    const rows = (await getSql().query(`SELECT ${await toDoColumns()} FROM todos t WHERE btrim(t.todo_id) = $1 LIMIT 1`, [toDoId.trim()])) as ToDoRow[];
    const row = rows[0];
    if (!row || isOpen(row.status)) return;
    const step = stepOfToDo(row);
    const accountId = row.flow_key ? row.flow_key.slice(0, row.flow_key.lastIndexOf(":")) : row.account_key;
    if (!step || !accountId) return;
    const steps = await doneSteps(accountId);
    if (!steps || steps.live || steps.isDone(step)) return;
    const flow = await flowOf(accountId);
    const others = (await openOnboardingToDos(accountId, flow?.accountName ?? "")).filter((other) => other.todo_id !== row.todo_id && stepOfToDo(other) === step);
    if (others.length) return;
    if (step === "followUp" && flow?.step === "followUp") {
      await followUpDone(accountId, `${clean(row.notes) || `Follow-up to-do done by ${by}.`}`, by);
    } else {
      await markStepDone(accountId, step, by);
    }
    await syncFlowToDos(accountId, { origin });
    await closeLinkedToDos(accountId);
  } catch (error) {
    if (!(error instanceof FlowError)) console.error("[flow to-do links] to-do done:", toDoId, error instanceof Error ? error.message : error);
  }
}

/** Links a hand-made onboarding to-do to a step ('' = none). Needs migration 110. */
export async function setToDoStep(toDoId: string, step: string): Promise<void> {
  if (!(await flowStepReady())) return;
  const value = LINKABLE_STEPS.some((s) => s.key === step) ? step : "";
  await getSql()`UPDATE todos SET flow_step = ${value} WHERE btrim(todo_id) = ${toDoId.trim()} AND flow_key IS NULL`;
}

/** Accounts still setting up, for the to-do forms' "Which step?" (id -> current step). */
export async function openFlowSteps(): Promise<Record<string, FlowStep>> {
  const rows = (await getSql()`SELECT account_id, step FROM account_flows WHERE step <> 'live'`) as { account_id: string; step: string }[];
  return Object.fromEntries(rows.filter((r) => isFlowStep(r.step)).map((r) => [r.account_id, r.step as FlowStep]));
}

/* ---------- owner cleanups ---------- */

export type StuckAccount = { accountId: string; accountName: string; manager: string; startDate: string; stepSince: string; visits: FollowUpVisit[] };

/** Accounts stuck at step 8, with any visit after their start date. */
export async function stuckAtFollowUp(): Promise<StuckAccount[]> {
  const rows = (await getSql()`
    SELECT f.account_id, COALESCE(NULLIF(btrim(a.account_name), ''), f.account_name) AS account_name, f.manager, a.start_date, f.step_since
    FROM account_flows f JOIN accounts a ON a.id = f.account_id
    WHERE f.step = 'followUp' AND NOT a.is_test AND (to_jsonb(a)->>'deleted_at') IS NULL
    ORDER BY a.start_date NULLS LAST, lower(a.account_name)
  `) as { account_id: string; account_name: string; manager: string; start_date: string | Date | null; step_since: string | Date | null }[];
  const out: StuckAccount[] = [];
  for (const r of rows) out.push({ accountId: r.account_id, accountName: clean(r.account_name), manager: clean(r.manager), startDate: day(r.start_date), stepSince: day(r.step_since), visits: await followUpVisits(r.account_id) });
  return out;
}

/** "Mark selected live": step 8 done for each (with its latest visit, when there is one). */
export async function markLive(accountIds: string[], by: string): Promise<{ done: string[]; failed: { accountId: string; error: string }[] }> {
  const done: string[] = [];
  const failed: { accountId: string; error: string }[] = [];
  for (const accountId of accountIds) {
    try {
      const visit = (await followUpVisits(accountId))[0];
      await finishFollowUp(accountId, `Marked live in the step 8 cleanup by ${by}${visit ? `. Visited on ${visit.date}${visit.vehicleStop ? " (vehicle stop)" : ""}` : ""}.`, by);
      done.push(accountId);
    } catch (error) {
      failed.push({ accountId, error: error instanceof Error ? error.message : "failed" });
    }
  }
  return { done, failed };
}

export type ToDoToClose = { toDoId: string; accountId: string; accountName: string; why: string; dueDate: string; assignedTo: string; step: string; reason: string };

/** Open onboarding to-dos whose step is already done, or whose account is already Live. */
export async function onboardingToDosToClose(): Promise<ToDoToClose[]> {
  const linked = (await flowStepReady()) ? `OR t.flow_step <> ''` : "";
  const rows = (await getSql().query(
    `SELECT ${await toDoColumns()},
            COALESCE(f1.account_id, f2.account_id, f3.account_id) AS flow_account
     FROM todos t
     LEFT JOIN account_flows f1 ON t.flow_key LIKE f1.account_id || ':%'
     LEFT JOIN account_flows f2 ON f1.account_id IS NULL AND f2.account_id = COALESCE(NULLIF(btrim(t.account_ref), ''), NULLIF(btrim(t.account_id_raw), ''))
     LEFT JOIN accounts a3 ON f1.account_id IS NULL AND f2.account_id IS NULL AND btrim(COALESCE(t.account_ref, '')) = '' AND btrim(t.account_id_raw) = '' AND lower(btrim(a3.account_name)) = lower(btrim(t.account_name))
     LEFT JOIN account_flows f3 ON f3.account_id = a3.id
     WHERE lower(btrim(t.status)) NOT IN ('done', 'cancelled', 'canceled') AND (t.flow_key IS NOT NULL OR t.task_type = $1 ${linked})
     ORDER BY t.due_date NULLS LAST`,
    [ONBOARDING_TYPE]
  )) as (ToDoRow & { flow_account: string | null })[];
  const out: ToDoToClose[] = [];
  const cache = new Map<string, Awaited<ReturnType<typeof doneSteps>>>();
  for (const row of rows) {
    if (!row.flow_account) continue;
    if (!cache.has(row.flow_account)) cache.set(row.flow_account, await doneSteps(row.flow_account));
    const steps = cache.get(row.flow_account);
    if (!steps) continue;
    const step = stepOfToDo(row);
    const reason = steps.live ? "The account is Live" : step && steps.isDone(step) ? `Its step is done (${FLOW_STEPS.find((s) => s.key === step)?.action ?? step})` : "";
    if (!reason) continue;
    out.push({ toDoId: row.todo_id, accountId: row.flow_account, accountName: clean(row.account_name), why: clean(row.why), dueDate: clean(row.due_date_raw), assignedTo: clean(row.assigned_to), step: step ?? "", reason });
  }
  return out;
}

/** "Close selected": only to-dos that are still on the list above. */
export async function closeToDos(toDoIds: string[]): Promise<number> {
  const allowed = new Map((await onboardingToDosToClose()).map((row) => [row.toDoId.trim(), row]));
  let closed = 0;
  for (const id of toDoIds) {
    if (!allowed.has(id.trim())) continue;
    const rows = (await getSql()`SELECT todo_id, notes FROM todos WHERE btrim(todo_id) = ${id.trim()} LIMIT 1`) as { todo_id: string; notes: string }[];
    if (!rows[0]) continue;
    await closeToDo(rows[0]);
    closed += 1;
  }
  return closed;
}
