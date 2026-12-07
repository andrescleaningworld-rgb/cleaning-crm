// CW Now to-dos for Muse, Andres's voice agent (outside this app): list, add
// and cancel. Nothing else.
//
// Not a staff page: proxy.ts lets /api/muse through with no login, and this
// route checks its own key instead (Authorization: Bearer <MUSE_API_TOKEN>),
// the same self-gating as /api/cron with CRON_SECRET. With no MUSE_API_TOKEN
// in Vercel, or one shorter than 32 characters, every call is refused.
//
// GET  ?action=list (default) [&subId=&accountId=&status=&from=&to=]  the to-dos, never the sub's private link
// GET  ?action=subs                                                   the subs
// GET  ?action=resolve&accountName=...                                one account by name, with its assigned sub
// POST {action:"create", accountId, subId, task, dueDate, dueTime?, urgent?}  the sub is told, like the office's Save and send; 20 an hour at most (429)
// POST {action:"cancel", id, confirm:true}                            voice "delete": the to-do is cancelled, never deleted

import { timingSafeEqual } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { getSql } from "@/lib/db";
import { isTaskListStatus } from "@/lib/cwNowTasks";
import { CwNowTaskError, assignedSubId, cancelTask, createTask, cwNowTasksReady, deliverNewTask, listStaffTasks, listTaskSubs } from "@/lib/pg/cw-now-tasks";

const MUSE_BY = "Muse (voice)";
/** Muse may add at most this many to-dos in a rolling hour (counted in the database, so it holds across Vercel instances). */
const MUSE_CREATES_PER_HOUR = 20;
const clean = (value: unknown) => String(value ?? "").trim();
const noStore = { headers: { "Cache-Control": "no-store" } };
const refuse = (error: string, status = 400, extra: Record<string, unknown> = {}) => NextResponse.json({ success: false, error, ...extra }, { status, ...noStore });

/** The caller sent the right key. Never logs either key. */
function allowed(request: NextRequest): boolean {
  const key = clean(process.env.MUSE_API_TOKEN);
  if (key.length < 32) return false;
  const expected = Buffer.from(key);
  const given = Buffer.from((request.headers.get("authorization") ?? "").trim().replace(/^Bearer\s+/i, ""));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** One line per Muse change in Vercel's logs: when, what, which task, which account. No task text, no key. */
const logChange = (action: "create" | "cancel", taskId: number, accountId: string) =>
  console.log(`[muse] ${new Date().toISOString()} action=${action} task=${taskId} account=${accountId}`);

const day = (value: string | null) => (/^\d{4}-\d{2}-\d{2}$/.test(clean(value)) ? clean(value) : "");

export async function GET(request: NextRequest) {
  try {
    if (!allowed(request)) return refuse("Not allowed.", 401);
    if (!(await cwNowTasksReady())) return refuse("CW Now to-dos are not turned on here yet.", 409);
    const params = request.nextUrl.searchParams;
    const action = clean(params.get("action")) || "list";

    if (action === "list") {
      const status = params.get("status");
      const tasks = await listStaffTasks({
        subId: clean(params.get("subId")),
        accountId: clean(params.get("accountId")),
        status: isTaskListStatus(status) ? status : "all",
        from: day(params.get("from")),
        to: day(params.get("to")),
      });
      return NextResponse.json({ success: true, tasks }, noStore);
    }

    if (action === "subs") return NextResponse.json({ success: true, subs: await listTaskSubs() }, noStore);

    // Exactly one account, or Muse asks instead of guessing.
    if (action === "resolve") {
      const name = clean(params.get("accountName")).slice(0, 120);
      if (!name) return refuse("Say the account name.");
      const pattern = `%${name.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const rows = (await getSql()`
        SELECT id, account_name FROM accounts
        WHERE account_name ILIKE ${pattern} AND (to_jsonb(accounts)->>'deleted_at') IS NULL
        ORDER BY account_name LIMIT 11
      `) as { id: string; account_name: string }[];
      if (rows.length === 0) return refuse(`No account matches "${name}". Ask which account.`, 409, { matches: [] });
      if (rows.length > 1) {
        const matches = rows.slice(0, 10).map((row) => ({ id: row.id, name: clean(row.account_name) }));
        return refuse(`${rows.length > 10 ? "More than 10" : rows.length} accounts match "${name}". Ask which one.`, 409, { matches });
      }
      const account = rows[0];
      return NextResponse.json({ success: true, account: { id: account.id, name: clean(account.account_name), assignedSubId: (await assignedSubId(account.id)) || null } }, noStore);
    }

    return refuse("Unknown action.");
  } catch (error) {
    console.error("[muse cw-now-tasks GET]", error instanceof Error ? error.message : error);
    return refuse("It did not load. Try again.", 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!allowed(request)) return refuse("Not allowed.", 401);
    if (!(await cwNowTasksReady())) return refuse("CW Now to-dos are not turned on here yet.", 409);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = clean(body.action);

    if (action === "create") {
      const accountId = clean(body.accountId);
      const subId = clean(body.subId);
      const task = clean(body.task);
      const dueDate = clean(body.dueDate);
      if (!accountId || !subId || !task || !dueDate) return refuse("A to-do needs accountId, subId, task and dueDate.");
      const recent = (await getSql()`SELECT count(*)::int AS n FROM cw_now_tasks WHERE created_by = ${MUSE_BY} AND created_at > now() - interval '1 hour'`) as { n: number }[];
      if (Number(recent[0]?.n ?? 0) >= MUSE_CREATES_PER_HOUR) return refuse("Too many tasks. Try later.", 429);
      const id = await createTask({ accountId, subId, task, dueDate, dueTime: clean(body.dueTime), urgent: body.urgent === true, files: [], by: MUSE_BY, byStaffId: "" });
      logChange("create", id, accountId);
      // The sub is told, exactly as when the office saves one.
      after(() => deliverNewTask(id, request.nextUrl.origin));
      return NextResponse.json({ success: true, id }, noStore);
    }

    // Voice "delete". A to-do is never deleted, only cancelled, and only once Muse has confirmed it.
    if (action === "cancel") {
      if (body.confirm !== true) return refuse("Confirm the cancel first.", 409);
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) return refuse("Which task?");
      const owner = (await getSql()`SELECT account_id FROM cw_now_tasks WHERE id = ${id} LIMIT 1`) as { account_id: string }[];
      const follow = await cancelTask(id, MUSE_BY);
      if (!follow) return refuse("This task is already closed.", 409);
      logChange("cancel", id, clean(owner[0]?.account_id));
      after(follow);
      return NextResponse.json({ success: true, cancelled: true }, noStore);
    }

    return refuse("Unknown action.");
  } catch (error) {
    if (error instanceof CwNowTaskError) return refuse(error.message);
    console.error("[muse cw-now-tasks POST]", error instanceof Error ? error.message : error);
    return refuse("That did not save. Try again.", 500);
  }
}
